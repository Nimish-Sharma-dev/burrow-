// Feed state: posts, comments, likes and 24-hour stories, folded from operations in the shared log.
import * as idb from '../sync/idb.js';
import { uuid, hashesInOp } from '../chat/store.js';

const dec = new TextDecoder();
const fromB64 = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
export const STORY_MS = 24 * 3600 * 1000;
export const STORY_COLORS = ['#e7a548', '#e0645c', '#4f8fd6', '#4fae7b', '#9a6fd1', '#2f3a5f'];

export class FeedStore {
  constructor(eng, chat) {
    this.eng = eng; this.chat = chat;
    this.listeners = new Set();
    this.reset();
  }
  reset() {
    this.posts = new Map(); this.comments = new Map(); this.stories = new Map();
    this.outbox = []; this.inflight = new Set(); this.flushing = false;
    this.appliedSeq = 0; this.persistTimer = null;
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind, detail) { for (const fn of this.listeners) { try { fn(kind, detail); } catch (e) { console.error(e); } } }
  get me() { return this.eng.cfg?.userId || ''; }
  k(s) { return this.eng.k(s); }
  nameOf(id) { return this.chat.nameOf(id); }
  colorOf(id) { return this.chat.colorOf(id); }

  // ------------------------------------------------------------ persistence
  async load() {
    this.reset();
    const st = await idb.get(this.k('feed')).catch(() => null);
    if (st) {
      this.posts = new Map((st.posts || []).map((p) => [p.id, p]));
      this.comments = new Map((st.comments || []).map((c) => [c.id, c]));
      this.stories = new Map((st.stories || []).map((s) => [s.id, s]));
      this.outbox = st.outbox || []; this.appliedSeq = st.appliedSeq || 0;
    }
    this.emit('change', { kind: 'load' });
    return this.appliedSeq;
  }
  persist() {
    if (!this.eng.cfg || !this.eng.meta) return undefined;
    return idb.set(this.k('feed'), {
      posts: [...this.posts.values()], comments: [...this.comments.values()], stories: [...this.stories.values()],
      outbox: this.outbox, appliedSeq: this.eng.meta.lastSeq,
    });
  }
  persistSoon() { clearTimeout(this.persistTimer); this.persistTimer = setTimeout(() => this.persist()?.catch(() => {}), 600); }

  // ------------------------------------------------------------ applying operations
  applyEvent(ev, live) {
    let op; try { op = JSON.parse(dec.decode(fromB64(ev.data))); } catch { return; }
    const isNew = (op.op === 'post' && !this.posts.has(op.id)) || (op.op === 'story' && !this.stories.has(op.id)) || (op.op === 'comment' && !this.comments.has(op.id));
    this.applyOp(op, ev.author, ev.seq);
    if (ev.author !== this.me) this.eng.needMedia(hashesInOp(op), ev.seq);
    if (live && isNew && ev.author !== this.me) this.emit('incoming', { kind: op.op, id: op.id });
  }

  applyOp(op, author, seq) {
    switch (op.op) {
      case 'post':
        if (this.posts.has(op.id)) { const p = this.posts.get(op.id); if (seq && !p.seq) p.seq = seq; break; }
        this.posts.set(op.id, { id: op.id, from: author, ts: op.ts || Date.now(), caption: String(op.caption || '').slice(0, 4000), att: (op.att || []).slice(0, 10), likes: [], deleted: false, edited: 0, seq: seq || 0 });
        break;
      case 'pedit': { const p = this.posts.get(op.id); if (p && p.from === author && !p.deleted) { p.caption = String(op.caption || '').slice(0, 4000); p.edited = op.ts || Date.now(); } break; }
      case 'pdel': { const p = this.posts.get(op.id); if (p && p.from === author) { p.deleted = true; p.caption = ''; p.att = []; } break; }
      case 'comment': {
        if (this.comments.has(op.id)) break;
        const p = this.posts.get(op.post); if (!p || p.deleted) break;
        this.comments.set(op.id, { id: op.id, seq: seq || 0, post: op.post, from: author, ts: op.ts || Date.now(), text: String(op.text || '').slice(0, 2000), likes: [], deleted: false });
        break;
      }
      case 'cdel': { const c = this.comments.get(op.id); const p = c && this.posts.get(c.post); if (c && (c.from === author || p?.from === author)) c.deleted = true; break; }
      case 'like': {
        const t = this.posts.get(op.id) || this.comments.get(op.id); if (!t || t.deleted) break;
        const i = t.likes.indexOf(author);
        if (op.on && i < 0) t.likes.push(author);
        if (!op.on && i >= 0) t.likes.splice(i, 1);
        break;
      }
      case 'story':
        if (this.stories.has(op.id)) break;
        this.stories.set(op.id, { id: op.id, seq: seq || 0, from: author, ts: op.ts || Date.now(), kind: op.kind || 'image', att: op.att || [], text: op.text || '', bg: op.bg || STORY_COLORS[0], caption: op.caption || '', views: {}, deleted: false });
        break;
      case 'sdel': { const s = this.stories.get(op.id); if (s && s.from === author) s.deleted = true; break; }
      case 'sview': { const s = this.stories.get(op.id); if (s && !s.views[author]) s.views[author] = op.ts || Date.now(); break; }
      default: return;
    }
    this.persistSoon();
    this.emit('change', { kind: op.op, id: op.id });
  }

  // ------------------------------------------------------------ sending
  act(op) {
    op.oid = uuid();
    this.applyOp(op, this.me, 0);
    this.outbox.push(op); this.persistSoon(); this.flush();
    return op;
  }
  post({ caption = '', att = [] }) { if (!caption.trim() && !att.length) return null; return this.act({ op: 'post', id: uuid(), ts: Date.now(), caption: caption.trim(), att }); }
  editPost(id, caption) { this.act({ op: 'pedit', id, caption: caption.trim(), ts: Date.now() }); }
  deletePost(id) { this.act({ op: 'pdel', id }); }
  like(id) { const t = this.posts.get(id) || this.comments.get(id); if (t) this.act({ op: 'like', id, on: !t.likes.includes(this.me) }); }
  comment(post, text) { if (text.trim()) this.act({ op: 'comment', id: uuid(), post, ts: Date.now(), text: text.trim() }); }
  deleteComment(id) { this.act({ op: 'cdel', id }); }
  addStory({ kind, att = [], text = '', bg, caption = '' }) { return this.act({ op: 'story', id: uuid(), ts: Date.now(), kind, att, text, bg, caption }); }
  deleteStory(id) { this.act({ op: 'sdel', id }); }
  viewStory(id) { const s = this.stories.get(id); if (s && s.from !== this.me && !s.views[this.me]) this.act({ op: 'sview', id, ts: Date.now() }); }

  async flush() {
    if (!this.eng.caughtUp) return;
    if (this.flushing) { this.flushAgain = true; return; }   // something was added during an upload: go round again
    this.flushing = true;
    try { do { this.flushAgain = false; await this.flushOnce(); } while (this.flushAgain && this.eng.caughtUp); }
    finally { this.flushing = false; }
  }

  async flushOnce() {
    {
      for (const op of [...this.outbox]) {
        if (!this.eng.caughtUp) break;
        if (this.inflight.has(op.oid)) continue;
        this.inflight.add(op.oid);
        try { for (const a of op.att || []) for (const h of [a.hash, a.thumb].filter(Boolean)) await this.chat.ensureUploaded(h); }
        catch (e) { console.warn('feed: upload failed', e); this.inflight.delete(op.oid); break; }
        if (!this.eng.sendTracked({ t: 'feed', op }, { feed: op.oid })) { this.inflight.delete(op.oid); break; }
      }
    }
  }
  onAck(oid, seq) {
    const op = this.outbox.find((o) => o.oid === oid);
    this.outbox = this.outbox.filter((o) => o.oid !== oid); this.inflight.delete(oid);
    if (op?.op === 'post') { const p = this.posts.get(op.id); if (p && !p.seq) p.seq = seq; }
    this.persistSoon(); this.emit('change', { kind: 'ack', id: op?.id });
  }

  // ------------------------------------------------------------ queries
  feedPosts() { return [...this.posts.values()].filter((p) => !p.deleted).sort((a, b) => b.ts - a.ts); }
  postsOf(user) { return this.feedPosts().filter((p) => p.from === user); }
  commentsFor(post) { return [...this.comments.values()].filter((c) => c.post === post && !c.deleted).sort((a, b) => a.ts - b.ts); }
  activeStories(user, now = Date.now()) { return [...this.stories.values()].filter((s) => s.from === user && !s.deleted && now - s.ts < STORY_MS).sort((a, b) => a.ts - b.ts); }
  archive(user, now = Date.now()) { return [...this.stories.values()].filter((s) => s.from === user && !s.deleted && now - s.ts >= STORY_MS).sort((a, b) => b.ts - a.ts); }
  hasUnseen(user) { return user !== this.me && this.activeStories(user).some((s) => !s.views[this.me]); }
  get lastVisit() { return Number(localStorage.getItem('burrow.feed.visit.' + (this.eng.cfg?.spaceId || ''))) || 0; }
  markVisited() { localStorage.setItem('burrow.feed.visit.' + (this.eng.cfg?.spaceId || ''), String(Date.now())); this.emit('change', { kind: 'visit' }); }
  /** New things from your partner since you last looked at the feed. */
  unseenCount() {
    const lv = this.lastVisit; let n = 0;
    for (const p of this.posts.values()) if (!p.deleted && p.from !== this.me && p.ts > lv) n++;
    for (const u of new Set([...this.stories.values()].map((s) => s.from))) if (this.hasUnseen(u)) n++;
    return n;
  }
  search(f) {
    const out = [];
    const terms = f.terms || [];
    if (!terms.length) return out;
    const ok = (t) => terms.every((x) => t.toLowerCase().includes(x));
    for (const p of this.feedPosts()) {
      if (f.from && !(f.from === 'me' ? p.from === this.me : this.nameOf(p.from).toLowerCase() === f.from)) continue;
      if (ok(p.caption)) out.push({ kind: 'post', id: p.id, post: p.id, ts: p.ts, from: p.from, text: p.caption });
    }
    for (const c of this.comments.values()) {
      if (c.deleted || !this.posts.get(c.post) || this.posts.get(c.post).deleted) continue;
      if (f.from && !(f.from === 'me' ? c.from === this.me : this.nameOf(c.from).toLowerCase() === f.from)) continue;
      if (ok(c.text)) out.push({ kind: 'comment', id: c.id, post: c.post, ts: c.ts, from: c.from, text: c.text });
    }
    return out.sort((a, b) => b.ts - a.ts);
  }
}
