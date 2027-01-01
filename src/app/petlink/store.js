// Pet link state: each person's outfit, gifts, and nudges, folded from operations in the shared log.
import * as idb from '../sync/idb.js';
import { uuid } from '../chat/store.js';
import { STARTER_ITEMS, STARTER_SKINS, ITEMS, SKINS, GIFTABLE, cleanOutfit, DEFAULT_OUTFIT } from '../../shared/cosmetics.js';

const dec = new TextDecoder();
const fromB64 = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
const FRESH_MS = 30 * 60 * 1000;   // a nudge older than this is not announced by the pet when replayed

export class PetStore {
  constructor(eng) { this.eng = eng; this.listeners = new Set(); this.reset(); }
  reset() {
    this.outfits = {}; this.gifts = new Map(); this.nudges = new Map(); this.delivered = new Set();
    this.outbox = []; this.inflight = new Set(); this.flushing = false; this.appliedSeq = 0; this.lastRead = 0; this.persistTimer = null;
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind, detail) { for (const fn of this.listeners) { try { fn(kind, detail); } catch (e) { console.error(e); } } }
  get me() { return this.eng.cfg?.userId || ''; }
  k(s) { return this.eng.k(s); }
  nameOf(id) { return this.eng.chat.nameOf(id); }

  // ------------------------------------------------------------ persistence
  async load() {
    this.reset();
    const st = await idb.get(this.k('pet')).catch(() => null);
    if (st) {
      this.outfits = st.outfits || {}; this.gifts = new Map((st.gifts || []).map((g) => [g.id, g]));
      this.nudges = new Map((st.nudges || []).map((n) => [n.id, n])); this.delivered = new Set(st.delivered || []);
      this.outbox = st.outbox || []; this.appliedSeq = st.appliedSeq || 0; this.lastRead = st.lastRead || 0;
    }
    return this.appliedSeq;
  }
  persist() {
    if (!this.eng.cfg || !this.eng.meta) return undefined;
    return idb.set(this.k('pet'), { outfits: this.outfits, gifts: [...this.gifts.values()], nudges: [...this.nudges.values()].slice(-300), delivered: [...this.delivered].slice(-300), outbox: this.outbox, appliedSeq: this.eng.meta.lastSeq, lastRead: this.lastRead });
  }
  persistSoon() { clearTimeout(this.persistTimer); this.persistTimer = setTimeout(() => this.persist()?.catch(() => {}), 600); }

  // ------------------------------------------------------------ applying operations
  applyEvent(ev, live) {
    let op; try { op = JSON.parse(dec.decode(fromB64(ev.data))); } catch { return; }
    const known = (op.op === 'nudge' && this.nudges.has(op.id)) || (op.op === 'gift' && this.gifts.has(op.id));
    this.applyOp(op, ev.author, ev.seq);
    if (ev.author === this.me || known) return;
    const fresh = Date.now() - (op.ts || 0) < FRESH_MS;
    if (op.op === 'nudge' && !this.delivered.has(op.id) && (live || fresh)) { this.delivered.add(op.id); this.emit('incoming', { type: 'nudge', ...this.nudges.get(op.id) }); }
    if (op.op === 'gift' && !this.delivered.has(op.id) && (live || fresh)) { this.delivered.add(op.id); this.emit('incoming', { type: 'gift', ...this.gifts.get(op.id) }); }
  }

  applyOp(op, author, seq) {
    switch (op.op) {
      case 'outfit': {
        const cur = this.outfits[author];
        if (!cur || (op.ts || 0) >= cur.ts) this.outfits[author] = { outfit: cleanOutfit(op.outfit), pack: String(op.pack || 'hamster'), ts: op.ts || Date.now() };
        break;
      }
      case 'gift':
        if (this.gifts.has(op.id) || !(GIFTABLE.includes(op.item) || String(op.item).startsWith('skin:'))) break;
        this.gifts.set(op.id, { id: op.id, from: author, item: op.item, note: String(op.note || '').slice(0, 140), ts: op.ts || Date.now(), status: 'pending', seq: seq || 0 });
        break;
      case 'gifta': { const g = this.gifts.get(op.id); if (g && g.from !== author && g.status === 'pending') g.status = op.accepted ? 'accepted' : 'declined'; break; }
      case 'nudge':
        if (this.nudges.has(op.id)) break;
        this.nudges.set(op.id, { id: op.id, from: author, ts: op.ts || Date.now(), kind: op.kind || 'ping', text: String(op.text || '').slice(0, 200), ref: op.ref || null, seq: seq || 0 });
        break;
      default: return;
    }
    this.persistSoon(); this.emit('change', { kind: op.op, id: op.id });
  }

  // ------------------------------------------------------------ sending
  act(op) { op.oid = uuid(); this.applyOp(op, this.me, 0); this.outbox.push(op); this.persistSoon(); this.flush(); return op; }
  setOutfit(outfit, pack = 'hamster') {
    const o = cleanOutfit(outfit);
    if (JSON.stringify(this.outfits[this.me]?.outfit) === JSON.stringify(o) && this.outfits[this.me]?.pack === pack) return;
    this.act({ op: 'outfit', outfit: o, pack, ts: Date.now() });
  }
  sendNudge({ kind = 'ping', text = '', ref = null }) { return this.act({ op: 'nudge', id: uuid(), ts: Date.now(), kind, text: text.trim(), ref }); }
  sendGift(item, note = '') { return this.act({ op: 'gift', id: uuid(), ts: Date.now(), item, note: note.trim() }); }
  answerGift(id, accepted) { const g = this.gifts.get(id); if (g && g.from !== this.me && g.status === 'pending') this.act({ op: 'gifta', id, accepted }); }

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
        if (!this.eng.sendTracked({ t: 'petop', op }, { pet: op.oid })) { this.inflight.delete(op.oid); break; }
      }
    }
  }
  onAck(oid) { this.outbox = this.outbox.filter((o) => o.oid !== oid); this.inflight.delete(oid); this.persistSoon(); }

  // ------------------------------------------------------------ queries
  /** Items you may wear: the starter set plus gifts you accepted. */
  ownedItems() { const s = new Set(STARTER_ITEMS); for (const g of this.gifts.values()) if (g.from !== this.me && g.status === 'accepted' && ITEMS[g.item]) s.add(g.item); return s; }
  ownedSkins() { const s = new Set(STARTER_SKINS); for (const g of this.gifts.values()) if (g.from !== this.me && g.status === 'accepted' && String(g.item).startsWith('skin:')) s.add(g.item.slice(5)); return s; }
  pendingGifts() { return [...this.gifts.values()].filter((g) => g.from !== this.me && g.status === 'pending').sort((a, b) => a.ts - b.ts); }
  sentGifts() { return [...this.gifts.values()].filter((g) => g.from === this.me).sort((a, b) => b.ts - a.ts); }
  partnerOutfit() { const id = this.eng.partner?.id; return (id && this.outfits[id]) || null; }
  inbox() { return [...this.nudges.values()].sort((a, b) => b.ts - a.ts); }
  unreadNudges() { return [...this.nudges.values()].filter((n) => n.from !== this.me && n.ts > this.lastRead).length; }
  markRead() { this.lastRead = Date.now(); this.persistSoon(); this.emit('change', { kind: 'read' }); }
  itemLabel(item) { return String(item).startsWith('skin:') ? `${SKINS[item.slice(5)]?.name || item.slice(5)} skin` : (ITEMS[item]?.name || item); }
}
export { DEFAULT_OUTFIT };
