// Chat state: messages, reactions, pins, read markers, an outbox for offline sending, and queries.
// Everything is folded from operations that travel through the same ordered log as notes.
import * as idb from '../sync/idb.js';

const dec = new TextDecoder();
const fromB64 = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2));
export const URL_RE = /https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g;
export const urlsIn = (t) => (t || '').match(URL_RE) || [];
export const MAX_FILE = 25 * 1024 * 1024;
/** Every attachment hash mentioned anywhere in an operation (photos, voice, thumbnails, link images, story pictures). */
export function hashesInOp(v, out = new Set()) {
  if (typeof v === 'string') { if (/^[0-9a-f]{64}$/.test(v)) out.add(v); }
  else if (Array.isArray(v)) v.forEach((x) => hashesInOp(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => hashesInOp(x, out));
  return out;
}

export class ChatStore {
  constructor(eng) {
    this.eng = eng;
    this.listeners = new Set();
    this.urls = new Map();
    this.typing = new Map();
    this.reset();
  }
  reset() {
    this.msgs = new Map(); this.reads = {}; this.outbox = []; this.uploaded = new Set();
    this.appliedSeq = 0; this.inflight = new Set(); this.sorted = null; this.pendingRead = 0; this.lastReadSent = 0;
    this.persistTimer = null; this.flushing = false;
    for (const t of this.typing.values()) clearTimeout(t.timer);
    this.typing.clear();
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind, detail) { for (const fn of this.listeners) { try { fn(kind, detail); } catch (e) { console.error(e); } } }
  get me() { return this.eng.cfg?.userId || ''; }
  get partnerId() { return this.eng.partner?.id || ''; }
  k(s) { return this.eng.k(s); }

  // ------------------------------------------------------------ persistence
  async load() {
    this.reset();
    const st = await idb.get(this.k('chat')).catch(() => null);
    if (st) {
      this.msgs = new Map((st.msgs || []).map((m) => [m.id, m]));
      this.reads = st.reads || {}; this.outbox = st.outbox || []; this.uploaded = new Set(st.uploaded || []);
      this.appliedSeq = st.appliedSeq || 0;
    }
    this.sorted = null; this.emit('change', { kind: 'load' });
    return this.appliedSeq;
  }
  persist() {
    if (!this.eng.cfg || !this.eng.meta) return undefined;
    return idb.set(this.k('chat'), {
      msgs: [...this.msgs.values()], reads: this.reads, outbox: this.outbox, uploaded: [...this.uploaded],
      appliedSeq: this.eng.meta.lastSeq,
    });
  }
  persistSoon() { clearTimeout(this.persistTimer); this.persistTimer = setTimeout(() => this.persist()?.catch(() => {}), 600); }

  // ------------------------------------------------------------ applying operations
  applyEvent(ev, live) {
    let op;
    try { op = JSON.parse(dec.decode(fromB64(ev.data))); } catch { return; }
    const isNew = op.op === 'msg' && !this.msgs.has(op.id);
    this.applyOp(op, ev.author, ev.seq);
    if (ev.author !== this.me) this.eng.needMedia(hashesInOp(op), ev.seq);   // keep a copy before the server may forget it
    if (live && isNew && ev.author !== this.me) this.emit('incoming', { msg: this.msgs.get(op.id) });
  }

  applyOp(op, author, seq) {
    const m = op.id ? this.msgs.get(op.id) : null;
    switch (op.op) {
      case 'msg':
        if (m) { if (seq && !m.seq) m.seq = seq; break; }
        this.msgs.set(op.id, {
          id: op.id, from: author, ts: op.ts || Date.now(), text: String(op.text || '').slice(0, 8000), reply: op.reply || null,
          att: Array.isArray(op.att) ? op.att.slice(0, 12) : [], card: op.card || null, preview: op.preview || null, story: op.story || null,
          seq: seq || 0, edited: 0, deleted: false, pinned: false, reactions: {},
        });
        break;
      case 'edit': if (m && m.from === author && !m.deleted) { m.text = String(op.text || '').slice(0, 8000); m.edited = op.ts || Date.now(); } break;
      case 'del': if (m && m.from === author) { m.deleted = true; m.text = ''; m.att = []; m.card = null; m.preview = null; m.story = null; m.reactions = {}; m.pinned = false; } break;
      case 'react': if (m && !m.deleted && op.emoji) {
        const list = m.reactions[op.emoji] || (m.reactions[op.emoji] = []);
        const i = list.indexOf(author);
        if (op.on && i < 0) list.push(author);
        if (!op.on && i >= 0) list.splice(i, 1);
        if (!list.length) delete m.reactions[op.emoji];
      } break;
      case 'pin': if (m && !m.deleted) m.pinned = !!op.on; break;
      case 'read': this.reads[author] = Math.max(this.reads[author] || 0, op.upto || 0); break;
      default: return;
    }
    this.sorted = null;
    this.persistSoon();
    this.emit('change', { kind: op.op, id: op.id, author });
  }

  // ------------------------------------------------------------ sending
  act(op) {
    op.oid = uuid();
    this.applyOp(op, this.me, 0);
    this.outbox.push(op);
    this.persistSoon();
    this.flush();
    return op;
  }

  send({ text = '', reply = null, att = [], card = null, preview = null, story = null }) {
    text = text.trim();
    if (!text && !att.length && !card) return null;
    return this.act({ op: 'msg', id: uuid(), ts: Date.now(), text, reply, att, card, preview, story });
  }
  edit(id, text) { const m = this.msgs.get(id); if (m && m.from === this.me && text.trim()) this.act({ op: 'edit', id, text: text.trim(), ts: Date.now() }); }
  remove(id) { const m = this.msgs.get(id); if (m && m.from === this.me) this.act({ op: 'del', id }); }
  react(id, emoji) { const m = this.msgs.get(id); if (!m) return; this.act({ op: 'react', id, emoji, on: !(m.reactions[emoji] || []).includes(this.me) }); }
  pin(id, on) { this.act({ op: 'pin', id, on }); }

  markRead() {
    const upto = Math.max(0, ...this.sortedList().filter((m) => m.from !== this.me && m.seq).map((m) => m.seq));
    if (!upto || upto <= (this.reads[this.me] || 0)) return;
    this.applyOp({ op: 'read', upto }, this.me, 0);
    this.pendingRead = upto;
    this.sendPendingRead();
  }
  sendPendingRead() {
    if (!this.pendingRead || !this.eng.caughtUp || this.pendingRead <= this.lastReadSent) return;
    if (this.eng.sendTracked({ t: 'chat', op: { op: 'read', oid: uuid(), upto: this.pendingRead } }, {})) this.lastReadSent = this.pendingRead;
  }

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
        try {
          const hashes = [...(op.att || []).flatMap((a) => [a.hash, a.thumb]), op.preview?.image?.hash].filter(Boolean);
          for (const h of hashes) await this.ensureUploaded(h);
        } catch (e) { console.warn('chat: upload failed', e); this.inflight.delete(op.oid); break; }
        if (!this.eng.sendTracked({ t: 'chat', op }, { chat: op.oid })) { this.inflight.delete(op.oid); break; }
      }
    }
  }

  onAck(oid, seq) {
    const op = this.outbox.find((o) => o.oid === oid);
    this.outbox = this.outbox.filter((o) => o.oid !== oid);
    this.inflight.delete(oid);
    if (op?.op === 'msg') { const m = this.msgs.get(op.id); if (m && !m.seq) { m.seq = seq; this.sorted = null; } }
    this.persistSoon();
    this.emit('change', { kind: 'ack', id: op?.id });
  }

  // ------------------------------------------------------------ typing
  setTyping(on) {
    const now = Date.now();
    if (on && now - (this._lastTyping || 0) < 2500) return;
    if (!on && !this._lastTyping) return;
    this._lastTyping = on ? now : 0;
    this.eng.raw({ t: 'typing', on });
  }
  onTyping(from, on) {
    const cur = this.typing.get(from); if (cur) clearTimeout(cur.timer);
    if (on) this.typing.set(from, { timer: setTimeout(() => { this.typing.delete(from); this.emit('typing'); }, 6000) });
    else this.typing.delete(from);
    this.emit('typing');
  }
  get partnerTyping() { return this.typing.size > 0; }

  // ------------------------------------------------------------ attachments
  async cacheBytes(hash, bytes) { await idb.set(this.k('blob:' + hash), bytes); }
  async bytes(hash) {
    let b = await idb.get(this.k('blob:' + hash)).catch(() => null);
    if (b) return b;
    b = await this.eng.getBlobHttp(hash);
    await this.cacheBytes(hash, b);
    return b;
  }
  url(hash, mime) {
    if (!this.urls.has(hash)) {
      const p = this.bytes(hash).then((b) => URL.createObjectURL(new Blob([b], { type: mime || 'application/octet-stream' })));
      p.catch(() => this.urls.delete(hash));
      this.urls.set(hash, p);
    }
    return this.urls.get(hash);
  }
  async ensureUploaded(hash) {
    if (this.uploaded.has(hash)) return;
    const bytes = await idb.get(this.k('blob:' + hash));
    if (!bytes) return;            // nothing local to upload (it came from the server)
    await this.eng.putBlobHttp(hash, bytes);
    this.uploaded.add(hash); this.persistSoon();
  }
  async hashAndCache(bytes) {
    const { sha256 } = await import('../sync/engine.js');
    const hash = await sha256(bytes);
    await this.cacheBytes(hash, bytes);
    return hash;
  }

  async prepareFile(file) {
    if (file.size > MAX_FILE) throw new Error(`${file.name || 'That file'} is larger than 25 MB`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const hash = await this.hashAndCache(bytes);
    const base = { hash, name: file.name || 'file', mime: file.type || 'application/octet-stream', size: file.size };
    if (!base.mime.startsWith('image/') || base.mime === 'image/svg+xml') return { kind: 'file', ...base };
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 520 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(bmp.width * scale)); cv.height = Math.max(1, Math.round(bmp.height * scale));
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.82));
      const thumb = await this.hashAndCache(new Uint8Array(await blob.arrayBuffer()));
      const out = { kind: 'image', ...base, thumb, w: bmp.width, h: bmp.height };
      bmp.close?.();
      return out;
    } catch { return { kind: 'file', ...base }; }
  }
  async prepareVoice({ blob, duration, wave }) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const hash = await this.hashAndCache(bytes);
    return { kind: 'voice', hash, name: 'Voice message', mime: (blob.type || 'audio/webm').split(';')[0], size: bytes.length, dur: Math.round(duration * 10) / 10, wave };
  }
  async prepareImageBase64(b64, mime) {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return { hash: await this.hashAndCache(bytes), mime };
  }

  // ------------------------------------------------------------ queries
  sortedList() {
    if (!this.sorted) this.sorted = [...this.msgs.values()].sort((a, b) => (a.seq && b.seq ? a.seq - b.seq : a.seq ? -1 : b.seq ? 1 : a.ts - b.ts));
    return this.sorted;
  }
  get(id) { return this.msgs.get(id); }
  pinned() { return this.sortedList().filter((m) => m.pinned && !m.deleted); }
  unread() { const r = this.reads[this.me] || 0; return this.sortedList().filter((m) => m.from !== this.me && m.seq > r && !m.deleted).length; }
  seenByPartner(m) { return m.seq && (this.reads[this.partnerId] || 0) >= m.seq; }
  nameOf(id) { if (id === this.me) return this.eng.cfg?.name || 'You'; return this.eng.members.find((x) => x.id === id)?.name || 'Partner'; }
  colorOf(id) { return (id === this.me ? this.eng.cfg?.color : this.eng.members.find((x) => x.id === id)?.color) || '#e7a548'; }

  /** Query language shared with the global search: words, from:me|name, has:image|voice|link|file|note, before:/after: YYYY-MM-DD. */
  static parseQuery(q) {
    const f = { terms: [], from: '', has: '', before: 0, after: 0 };
    for (const tok of (q || '').split(/\s+/).filter(Boolean)) {
      const m = /^(from|has|before|after):(.+)$/i.exec(tok);
      if (!m) { f.terms.push(tok.toLowerCase()); continue; }
      const k = m[1].toLowerCase(), v = m[2];
      if (k === 'from') f.from = v.toLowerCase();
      else if (k === 'has') f.has = v.toLowerCase();
      else { const t = Date.parse(v); if (!Number.isNaN(t)) f[k] = k === 'before' ? t : t; }
    }
    return f;
  }
  search(q) {
    const f = typeof q === 'string' ? ChatStore.parseQuery(q) : q;
    const out = [];
    for (const m of this.sortedList()) {
      if (m.deleted) continue;
      if (f.from) {
        const who = m.from === this.me ? 'me' : 'them';
        const nm = this.nameOf(m.from).toLowerCase();
        if (!(f.from === who || f.from === nm || (f.from === 'me' && m.from === this.me))) continue;
      }
      if (f.after && m.ts < f.after) continue;
      if (f.before && m.ts >= f.before + 86400000) continue;
      if (f.has) {
        const has = { image: m.att.some((a) => a.kind === 'image'), voice: m.att.some((a) => a.kind === 'voice'), file: m.att.some((a) => a.kind === 'file'), link: !!m.preview || urlsIn(m.text).length > 0, note: !!m.card, pin: m.pinned };
        if (!has[f.has]) continue;
      }
      const hay = (m.text + ' ' + m.att.map((a) => a.name).join(' ') + ' ' + (m.card?.title || '') + ' ' + (m.preview?.title || '')).toLowerCase();
      if (!f.terms.every((t) => hay.includes(t))) continue;
      if (!f.terms.length && !f.from && !f.has && !f.after && !f.before) continue;
      out.push(m);
    }
    return out;
  }
  media(kind) {
    const out = [];
    for (const m of this.sortedList()) {
      if (m.deleted) continue;
      if (kind === 'links') { const urls = m.preview ? [m.preview.url] : urlsIn(m.text); urls.forEach((u) => out.push({ m, url: u, preview: m.preview })); continue; }
      for (const a of m.att) if ((kind === 'photos' && a.kind === 'image') || (kind === 'voice' && a.kind === 'voice') || (kind === 'files' && a.kind === 'file')) out.push({ m, a });
    }
    return out;
  }
}
