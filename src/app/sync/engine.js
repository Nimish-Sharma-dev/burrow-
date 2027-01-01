// Sync engine: keeps one Yjs document per note, talks to the relay server, mirrors text into
// the vault's .md files, and queues renames/deletes/attachments while offline.
import * as Y from 'yjs';
import { Awareness, encodeAwarenessUpdate, applyAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import { yCollab } from 'y-codemirror.next';
import { api } from '../vault/api.js';
import { isMd, noteName, dirOf, baseName, SEED_NOTES } from '../vault/store.js';
import * as idb from './idb.js';
import { ChatStore, hashesInOp } from '../chat/store.js';
import { FeedStore } from '../feed/store.js';
import { PetStore } from '../petlink/store.js';

/** A random id for this install, so the server can tell your computer from your phone. */
export const deviceId = () => {
  let d = localStorage.getItem('burrow.device');
  if (!d || !/^[A-Za-z0-9_-]{6,64}$/.test(d)) { d = 'd' + [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('burrow.device', d); }
  return d;
};
const cfgKey = (root) => 'burrow.sync.' + root;
export const loadConfig = (root) => { try { return JSON.parse(localStorage.getItem(cfgKey(root)) || 'null'); } catch { return null; } };
export const saveConfig = (root, cfg) => { if (cfg) localStorage.setItem(cfgKey(root), JSON.stringify(cfg)); else localStorage.removeItem(cfgKey(root)); };

export const COLORS = ['#e7a548', '#e0645c', '#4f8fd6', '#4fae7b', '#9a6fd1', '#d6709b'];

const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha256 = async (buf) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');

// ---------------------------------------------------------------- HTTP (pairing)
const baseUrl = (u) => String(u || '').trim().replace(/\/+$/, '').replace(/^(?!https?:\/\/)/, 'http://');
async function http(server, path, { method = 'GET', body, token, raw, asResponse } = {}) {
  let res;
  try {
    res = await fetch(baseUrl(server) + path, {
      method,
      headers: { ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: raw ? raw : body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new Error('Could not reach the server. Check the address and that it is running.'); }
  if (!res.ok) {
    let msg = `Server error (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch {}
    const e = new Error(msg); e.status = res.status; throw e;
  }
  return asResponse ? res : res.json();
}
export const createSpace = (server, b) => http(server, '/api/spaces', { method: 'POST', body: b });
export const joinSpace = (server, b) => http(server, '/api/join', { method: 'POST', body: b });
export const fetchUsage = (cfg) => http(cfg.serverUrl, '/api/usage', { token: cfg.token });
export const fetchMe = (cfg) => http(cfg.serverUrl, '/api/me', { token: cfg.token });
export const renewInvite = (cfg) => http(cfg.serverUrl, '/api/invite/new', { method: 'POST', token: cfg.token });

// ---------------------------------------------------------------- engine
export class SyncEngine {
  constructor(store) {
    this.store = store;
    this.cfg = null; this.meta = null;
    this.docs = new Map();
    this.status = 'off';           // off | connecting | online | offline | error
    this.statusMsg = '';
    this.members = []; this.you = '';
    this.listeners = new Set();
    this.ws = null; this.queue = Promise.resolve();
    this.caughtUp = false; this.curPath = '';
    this.msgId = 0; this.outstanding = new Map();
    this.failures = 0; this.retryTimer = null; this.pingTimer = null; this.metaTimer = null;
    this.remoteAware = new Map();  // userId -> Map(path -> Set(clientId))
    this.gen = 0;
    this.chat = new ChatStore(this);
    this.feed = new FeedStore(this, this.chat);
    this.pet = new PetStore(this);
    this.lastPartnerWrite = 0;
    this.lastAcked = 0;
    this.mediaPending = new Map();   // attachment hash -> seq of the event that mentions it, not yet saved on this device
    this.mediaBusy = false;
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind, detail) { for (const fn of this.listeners) { try { fn(kind, detail); } catch (e) { console.error(e); } } }
  get enabled() { return !!this.cfg; }
  get partner() { return this.members.find((m) => m.id !== this.you) || null; }
  k(s) { return `${this.cfg.spaceId}:${s}`; }
  setStatus(s, msg = '') { this.status = s; this.statusMsg = msg; this.emit('status', s); }

  // ------------------------------------------------------------ lifecycle
  /** Call after the vault is loaded. Starts syncing if this vault is connected to a space. */
  async attachVault() {
    await this.stop(true);
    const cfg = loadConfig(this.store.root);
    if (!cfg) { this.emit('config'); return; }
    await this.configure(cfg);
  }

  async configure(cfg) {
    await this.stop(true);
    this.cfg = cfg; this.gen++;
    saveConfig(this.store.root, cfg);
    this.meta = (await idb.get(this.k('meta'))) || { lastSeq: 0, known: [], dirty: [], ops: [], blobs: {} };
    this.meta.known ||= []; this.meta.dirty ||= []; this.meta.ops ||= []; this.meta.blobs ||= {}; this.meta.acked ||= 0;
    // Chat state is saved next to lastSeq. If it is behind, replay the log from where chat last was complete.
    const chatSeq = await this.chat.load();
    if (chatSeq < this.meta.lastSeq) this.meta.lastSeq = chatSeq;
    const feedSeq = await this.feed.load();
    if (feedSeq < this.meta.lastSeq) this.meta.lastSeq = feedSeq;
    const petSeq = await this.pet.load();
    if (petSeq < this.meta.lastSeq) this.meta.lastSeq = petSeq;
    await this.rebuildMediaQueue();
    this.store.hooks = {
      created: (p, t) => this.fileCreated(p, t),
      renamed: (f, t, d) => this.fileRenamed(f, t, d),
      deleted: (p, d) => this.fileDeleted(p, d),
      saved: (p, t) => this.noteSaved(p, t),
      blob: (p) => this.blobAdded(p),
      createdOf: (p) => this.docs.get(p)?.ydoc.getMap('m').get('created'),
      authorOf: (p) => this.docs.get(p)?.ydoc.getMap('m').get('author'),
    };
    // Reload every known note's CRDT state and notice edits made outside Burrow while it was closed.
    for (const p of [...this.meta.known]) {
      try { const d = await this.getDoc(p); this.externalCheck(d); } catch (e) { console.warn('sync: could not load', p, e); }
    }
    this.connect();
    this.emit('config');
  }

  async stop(keepConfig = false) {
    clearTimeout(this.retryTimer); clearInterval(this.pingTimer); clearTimeout(this.metaTimer);
    if (this.ws) { this.ws.onclose = null; try { this.ws.close(); } catch {} this.ws = null; }
    for (const d of this.docs.values()) { clearTimeout(d.persistTimer); clearTimeout(d.mirrorTimer); d.awareness.destroy(); d.ydoc.destroy(); }
    this.docs.clear(); this.outstanding.clear(); this.remoteAware.clear(); this.chat.reset(); this.feed.reset(); this.pet.reset();
    this.caughtUp = false; this.members = []; this.lastAcked = 0; this.mediaPending.clear();
    if (this.store.hooks) this.store.hooks = null;
    this.queue = Promise.resolve();
    if (!keepConfig && this.cfg) { saveConfig(this.store.root, null); }
    this.cfg = null; this.meta = null;
    this.setStatus('off');
  }

  /** Disconnect this vault from the space. Files stay; local sync state is dropped. */
  async disconnect() {
    const cfg = this.cfg;
    await this.stop(false);
    if (cfg) {
      const ks = await idb.keys(cfg.spaceId + ':').catch(() => []);
      await Promise.all(ks.map((k) => idb.del(k)));
    }
    this.emit('config');
  }

  // ------------------------------------------------------------ connection
  connect() {
    if (!this.cfg) return;
    const gen = this.gen;
    this.setStatus('connecting');
    let opened = false;
    const url = baseUrl(this.cfg.serverUrl).replace(/^http/, 'ws') + '/ws?token=' + encodeURIComponent(this.cfg.token);
    let ws;
    try { ws = new WebSocket(url); } catch (e) { this.scheduleRetry(false); return; }
    this.ws = ws;
    ws.onopen = () => {
      opened = true; this.failures = 0;
      this.raw({ t: 'hello', since: this.meta.lastSeq, device: deviceId() });
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.raw({ t: 'ping' }), 25000);
    };
    ws.onmessage = (e) => { if (gen === this.gen) { try { this.onMessage(JSON.parse(e.data)); } catch (err) { console.error(err); } } };
    ws.onclose = () => {
      if (gen !== this.gen) return;
      clearInterval(this.pingTimer);
      this.caughtUp = false; this.ws = null;
      this.outstanding.clear(); this.chat.inflight.clear(); this.feed.inflight.clear(); this.pet.inflight.clear();
      this.setStatus('offline');
      this.scheduleRetry(opened);
    };
    ws.onerror = () => {};
  }
  needsFull = new Set();

  async scheduleRetry(opened) {
    if (!this.cfg) return;
    if (!opened) this.failures++;
    if (this.failures >= 3) {
      try { await fetchMe(this.cfg); } catch (e) {
        if (e.status === 401) { this.setStatus('error', 'This device is no longer signed in to the shared space. Disconnect and join again.'); return; }
      }
    }
    const delay = Math.min(30000, 1000 * 2 ** Math.min(this.failures, 5));
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  reconnectNow() { if (!this.cfg) return; this.failures = 0; clearTimeout(this.retryTimer); if (this.ws) { this.ws.onclose = null; try { this.ws.close(); } catch {} } this.caughtUp = false; this.connect(); }

  raw(msg) { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(msg)); return true; } return false; }
  sendTracked(msg, info) { const id = ++this.msgId; if (this.raw({ ...msg, id })) { this.outstanding.set(id, info || {}); return id; } return 0; }

  onMessage(m) {
    switch (m.t) {
      case 'welcome': this.you = m.you; this.members = m.members; if (m.resync) this.emit('resync'); this.emit('presence'); break;
      case 'event': this.enqueue(() => this.applyEvent(m)); break;
      case 'caught_up': this.enqueue(() => this.afterCatchUp(m.seq)); break;
      case 'ack':
        // Handled in order with the incoming events: once the server has confirmed my own event N, every earlier
        // event has already been delivered to me and processed, so this device really has everything up to N.
        this.enqueue(async () => { this.onAck(m.id, m.seq); if (m.seq && this.meta && m.seq > this.meta.lastSeq) { this.meta.lastSeq = m.seq; this.saveMetaSoon(); } });
        break;
      case 'typing': this.chat.onTyping(m.from, m.on); break;
      case 'petcmd': this.emit('petcmd', { from: m.from, cmd: m.cmd }); break;
      case 'presence': this.members = m.members; this.emit('presence'); break;
      case 'aware': this.onAware(m); break;
      case 'aware_gone': this.dropRemoteAware(m.from); break;
      case 'error': console.warn('sync server:', m.message); this.emit('error', m.message); break;
      default: break;
    }
  }

  enqueue(fn) { this.queue = this.queue.then(fn).catch((e) => console.error('sync error', e)); return this.queue; }

  onAck(id, seq) {
    const info = this.outstanding.get(id); if (!info) return;
    this.outstanding.delete(id);
    if (info.chat) this.chat.onAck(info.chat, seq);
    if (info.feed) this.feed.onAck(info.feed, seq);
    if (info.pet) this.pet.onAck(info.pet);
    if (info.op) { this.meta.ops = this.meta.ops.filter((o) => o.opId !== info.op); }
    if (info.doc) {
      const still = [...this.outstanding.values()].some((x) => x.doc === info.doc);
      if (!still && !this.needsFull.has(info.doc)) { this.meta.dirty = this.meta.dirty.filter((p) => p !== info.doc); this.emit('pending'); }
    }
    this.saveMetaSoon();
  }

  // ------------------------------------------------------------ meta persistence
  saveMetaSoon() {
    clearTimeout(this.metaTimer);
    this.metaTimer = setTimeout(() => this.flushMeta(), 400);
  }
  /** Save everything, and only then tell the server how far this device has safely got. */
  async flushMeta() {
    if (!this.cfg || !this.meta) return;
    // Confirm only up to the first event whose photos or files are not yet saved here.
    const limit = this.mediaPending.size ? Math.min(...this.mediaPending.values()) - 1 : Infinity;
    const seq = Math.min(this.meta.lastSeq, limit), cfg = this.cfg;
    try {
      await Promise.all([this.chat.persist(), this.feed.persist(), this.pet.persist(), idb.set(this.k('meta'), this.meta)]);
      if (this.cfg === cfg && this.caughtUp && seq > this.lastAcked && this.raw({ t: 'ack_seq', seq, device: deviceId() })) { this.lastAcked = seq; this.meta.acked = seq; }
    } catch (e) { console.warn('sync: could not save, so not confirming to the server', e); }
  }
  markKnown(path) { if (!this.meta.known.includes(path)) { this.meta.known.push(path); this.saveMetaSoon(); } }
  markDirty(path) { if (!this.meta.dirty.includes(path)) { this.meta.dirty.push(path); this.saveMetaSoon(); this.emit('pending'); } }
  /** Notes with changes that have not reached the server yet. */
  pendingPaths() { return new Set([...(this.meta?.dirty || []), ...(this.needsFull || []), ...((this.meta?.ops || []).flatMap((o) => [o.path, o.from, o.to].filter(Boolean)))]); }

  // ------------------------------------------------------------ documents
  getDoc(path) {
    const have = this.docs.get(path);
    if (have) return have.ready;
    const d = {
      path, ydoc: new Y.Doc(), fresh: true, localSeed: undefined, lastMirrored: undefined, touchedRemote: false,
      updatesSinceCompact: 0, watching: false, seeded: false, undo: null,
    };
    d.ytext = d.ydoc.getText('c');
    d.awareness = new Awareness(d.ydoc);
    d.ready = (async () => {
      const saved = await idb.get(this.k('doc:' + path));
      if (saved) { Y.applyUpdate(d.ydoc, saved.u, 'load'); d.lastMirrored = saved.m; d.fresh = false; d.seeded = true; }
      else d.localSeed = this.store.notes.get(path)?.text;
      d.ydoc.on('update', (u, origin) => this.onDocUpdate(d, u, origin));
      d.awareness.on('update', (ch, origin) => this.onLocalAware(d, ch, origin));
      return d;
    })();
    this.docs.set(path, d);
    return d.ready;
  }

  onDocUpdate(d, u, origin) {
    if (origin === 'load') return;
    d.updatesSinceCompact++;
    this.schedulePersist(d);
    if (origin === 'remote') { d.touchedRemote = true; if (!d.fresh) this.scheduleMirror(d); if (this.caughtUp) this.notePartnerWrite(); return; }
    this.markKnown(d.path); this.markDirty(d.path);
    if (this.caughtUp) this.sendTracked({ t: 'doc', path: d.path, data: toB64(u) }, { doc: d.path });
    else this.needsFull.add(d.path);
    this.maybeCompact(d);
  }

  schedulePersist(d) {
    clearTimeout(d.persistTimer);
    d.persistTimer = setTimeout(() => this.persistDoc(d), 500);
  }
  persistDoc(d) {
    if (!this.cfg || this.docs.get(d.path) !== d) return;
    this.markKnown(d.path);
    idb.set(this.k('doc:' + d.path), { u: Y.encodeStateAsUpdate(d.ydoc), m: d.lastMirrored }).catch(() => {});
  }

  scheduleMirror(d) { clearTimeout(d.mirrorTimer); d.mirrorTimer = setTimeout(() => this.mirrorNow(d), 250); }
  async mirrorNow(d) {
    if (!this.cfg || this.docs.get(d.path) !== d) return;
    const text = d.ytext.toString();
    const cur = this.store.notes.get(d.path);
    if (!cur || cur.text !== text) {
      try { await this.store.applyRemoteWrite(d.path, text); } catch (e) { console.warn('sync: could not write', d.path, e); return; }
    }
    d.lastMirrored = text;
    this.schedulePersist(d);
  }

  noteSaved(path, text) {
    const d = this.docs.get(path); if (!d) return;
    d.lastMirrored = text; this.schedulePersist(d);
  }

  maybeCompact(d) {
    if (d.updatesSinceCompact < 250 || !this.caughtUp) return;
    d.updatesSinceCompact = 0;
    this.raw({ t: 'compact', path: d.path, data: toB64(Y.encodeStateAsUpdate(d.ydoc)), upto: this.meta.lastSeq });
  }

  /** Common-prefix/suffix diff, applied as a CRDT edit. */
  applyDiff(d, text) {
    const cur = d.ytext.toString();
    let p = 0; const max = Math.min(cur.length, text.length);
    while (p < max && cur[p] === text[p]) p++;
    let s = 0;
    while (s < max - p && cur[cur.length - 1 - s] === text[text.length - 1 - s]) s++;
    d.ydoc.transact(() => {
      if (cur.length - p - s > 0) d.ytext.delete(p, cur.length - p - s);
      if (text.length - p - s > 0) d.ytext.insert(p, text.slice(p, text.length - s));
    }, 'external');
  }

  /** A note was changed outside Burrow (Explorer, Obsidian, ...). */
  externalCheck(d) {
    const note = this.store.notes.get(d.path);
    if (!note) { if (d.lastMirrored !== undefined) this.mirrorNow(d); return; }  // file missing: restore it, never propagate deletes
    if (d.lastMirrored === undefined || note.text === d.lastMirrored) return;
    if (d.ytext.toString() === d.lastMirrored) { this.applyDiff(d, note.text); d.lastMirrored = note.text; this.schedulePersist(d); }
    else this.makeConflictCopy(d.path, note.text, 'your edit');
  }

  async externalEdit(path) {
    if (!this.cfg || !isMd(path)) return;
    const d = this.docs.get(path);
    if (d) { await d.ready; this.externalCheck(d); }
    else if (this.store.notes.has(path)) await this.fileCreated(path, this.store.notes.get(path).text);
  }

  async makeConflictCopy(path, text, why) {
    if (SEED_NOTES[path] === text) return;   // untouched starter note: nothing worth keeping
    const dir = dirOf(path);
    const name = `${noteName(path)} (conflict ${this.cfg?.name || 'copy'})`;
    const np = this.store.uniqueName(dir, name);
    try { await this.store.createNote(np, text); this.emit('conflict', { path, copy: np, why }); } catch (e) { console.warn(e); }
  }

  // ------------------------------------------------------------ remote events
  async applyEvent(ev) {
    const own = ev.author === this.cfg.userId;
    switch (ev.kind) {
      case 'doc': {
        if (!isMd(ev.path)) break;
        const d = await this.getDoc(ev.path);
        Y.applyUpdate(d.ydoc, fromB64(ev.data), 'remote');
        if (this.caughtUp && d.fresh) await this.reconcileFresh(d);
        break;
      }
      case 'rename': case 'renamedir': if (!own) await this.applyRename(ev.path, ev.extra, ev.kind === 'renamedir'); break;
      case 'delete': case 'deletedir': if (!own) await this.applyDelete(ev.path, ev.kind === 'deletedir'); break;
      case 'blob': await this.applyBlob(ev.path, ev.extra); break;
      case 'chat': this.chat.applyEvent(ev, this.caughtUp); break;
      case 'feed': this.feed.applyEvent(ev, this.caughtUp); break;
      case 'petop': this.pet.applyEvent(ev, this.caughtUp); break;
      default: break;
    }
    if (ev.seq > this.meta.lastSeq) { this.meta.lastSeq = ev.seq; this.saveMetaSoon(); }
  }

  moveDocs(from, to, isDir) {
    const moved = [];
    for (const [p, d] of [...this.docs.entries()]) {
      const np = isDir ? (p.startsWith(from + '/') ? to + p.slice(from.length) : null) : (p === from ? to : null);
      if (!np) continue;
      this.docs.delete(p); d.path = np; this.docs.set(np, d); moved.push([p, np]);
    }
    this.meta.known = this.meta.known.map((p) => moved.find((m) => m[0] === p)?.[1] ?? p);
    this.meta.dirty = this.meta.dirty.map((p) => moved.find((m) => m[0] === p)?.[1] ?? p);
    for (const [p, h] of Object.entries(this.meta.blobs)) {
      const np = isDir ? (p.startsWith(from + '/') ? to + p.slice(from.length) : null) : (p === from ? to : null);
      if (np) { delete this.meta.blobs[p]; this.meta.blobs[np] = h; }
    }
    for (const [p, np] of moved) { const d = this.docs.get(np); idb.del(this.k('doc:' + p)).catch(() => {}); this.persistDoc(d); }
    this.saveMetaSoon();
  }

  async applyRename(from, to, isDir) {
    this.moveDocs(from, to, isDir);
    await this.store.applyRemoteRename(from, to, isDir);
  }

  dropDocs(path, isDir) {
    for (const [p, d] of [...this.docs.entries()]) {
      if (p === path || (isDir && p.startsWith(path + '/'))) {
        clearTimeout(d.persistTimer); clearTimeout(d.mirrorTimer);
        d.awareness.destroy(); d.ydoc.destroy(); this.docs.delete(p);
        idb.del(this.k('doc:' + p)).catch(() => {});
        this.meta.known = this.meta.known.filter((x) => x !== p);
        this.meta.dirty = this.meta.dirty.filter((x) => x !== p);
      }
    }
    for (const p of Object.keys(this.meta.blobs)) if (p === path || (isDir && p.startsWith(path + '/'))) delete this.meta.blobs[p];
    this.saveMetaSoon();
  }

  async applyDelete(path, isDir) {
    this.dropDocs(path, isDir);
    await this.store.applyRemoteDelete(path, isDir);
  }

  async applyBlob(path, hash) {
    if (this.meta.blobs[path] === hash && this.store.files.has(baseName(path).toLowerCase())) return;
    try {
      const local = this.store.entries.find((e) => e.path === path);
      if (local) {
        const url = await api.dataUrl(this.store.root, path).catch(() => null);
        if (url) {
          const buf = fromB64(url.split(',')[1]);
          if ((await sha256(buf)) === hash) { this.meta.blobs[path] = hash; this.saveMetaSoon(); return; }
          if (!this.meta.blobs[path]) {   // never synced and different: keep the local one as a copy
            const ext = (path.match(/\.[^./]+$/) || [''])[0];
            await api.writeBinary(this.store.root, path.slice(0, path.length - ext.length) + ' (local copy)' + ext, url.split(',')[1], false);
          }
        }
      }
      const res = await http(this.cfg.serverUrl, '/api/blob/' + hash, { token: this.cfg.token, asResponse: true });
      const buf = new Uint8Array(await res.arrayBuffer());
      await this.store.applyRemoteBlob(path, toB64(buf));
      this.meta.blobs[path] = hash; this.saveMetaSoon();
    } catch (e) { console.warn('sync: attachment failed', path, e); }
  }

  // ------------------------------------------------------------ after catching up
  /** A note that exists on the server and, separately, in this vault with no shared history. */
  async reconcileFresh(d) {
    if (!d.fresh) return;
    const remote = d.ytext.toString();
    if (d.touchedRemote && d.localSeed !== undefined && d.localSeed !== remote) await this.makeConflictCopy(d.path, d.localSeed, 'same name on both sides');
    d.fresh = false; d.seeded = true; d.localSeed = undefined;
    if (d.touchedRemote) { d.lastMirrored = undefined; await this.mirrorNow(d); }
  }

  async afterCatchUp(seq) {
    // 1. Notes that existed on both sides before this device had any sync state.
    for (const d of this.docs.values()) {
      await d.ready;
      if (d.fresh) await this.reconcileFresh(d);
      else if (d.touchedRemote) this.scheduleMirror(d);
    }
    // 2. Local notes the server has never seen: seed them from their files.
    for (const n of this.store.notes.values()) {
      if (!this.docs.has(n.path)) await this.seedDoc(n.path, n.text);
    }
    // 3. Mark connected before sending so live edits flow.
    if (seq > this.meta.lastSeq) this.meta.lastSeq = seq;
    this.caughtUp = true;
    this.setStatus('online');
    // 4. Resend anything that was not acknowledged (offline edits, interrupted sends).
    for (const p of new Set([...this.meta.dirty, ...this.needsFull])) {
      const d = this.docs.get(p); if (!d) continue;
      this.sendTracked({ t: 'doc', path: p, data: toB64(Y.encodeStateAsUpdate(d.ydoc)) }, { doc: p });
    }
    this.needsFull.clear();
    await this.flushOps();
    await this.uploadMissingBlobs();
    this.chat.flush(); this.chat.sendPendingRead(); this.feed.flush(); this.pet.flush();
    this.pumpMedia();
    for (const d of this.docs.values()) if (d.watching) { this.raw({ t: 'watch', path: d.path }); this.sendAwareness(d, [d.ydoc.clientID]); }
    if (this.curPath) this.raw({ t: 'presence', path: this.curPath });
    this.saveMetaSoon();
    this.emit('synced');
  }

  async seedDoc(path, text) {
    const d = await this.getDoc(path);
    if (!d.seeded && d.ytext.length === 0) {
      const meta = d.ydoc.getMap('m');
      if (!meta.has('created')) {
        const hint = this.store.entries.find((e) => e.path === path)?.created || Date.now();
        d.ydoc.transact(() => { meta.set('created', hint); meta.set('author', this.cfg.userId); }, 'seed');
      }
      if (text) d.ydoc.transact(() => d.ytext.insert(0, text), 'seed');
      else { this.markKnown(path); this.markDirty(path); this.needsFull.add(path); }
    }
    d.seeded = true; d.fresh = false; d.lastMirrored = text; d.localSeed = undefined;
    this.markKnown(path); this.markDirty(path);
    if (this.caughtUp) this.sendTracked({ t: 'doc', path, data: toB64(Y.encodeStateAsUpdate(d.ydoc)) }, { doc: path });
    else this.needsFull.add(path);
    this.schedulePersist(d);
    return d;
  }

  // ------------------------------------------------------------ local file operations (hooks from the store)
  async fileCreated(path, text) { if (this.cfg && isMd(path)) await this.seedDoc(path, text); }

  fileRenamed(from, to, isDir) {
    if (!this.cfg) return;
    this.moveDocs(from, to, isDir);
    this.pushOp({ t: 'rename', from, to, dir: !!isDir });
  }
  fileDeleted(path, isDir) {
    if (!this.cfg) return;
    this.dropDocs(path, isDir);
    this.pushOp({ t: 'delete', path, dir: !!isDir });
  }
  blobAdded(path) { if (this.cfg && !isMd(path)) this.pushOp({ t: 'blob', path }); }

  pushOp(op) {
    op.opId = ++this.msgId + '-' + Date.now();
    this.meta.ops.push(op); this.saveMetaSoon();
    if (this.caughtUp) this.flushOps();
  }

  async flushOps() {
    if (this.flushing) { this.flushAgain = true; return; }
    this.flushing = true;
    try { do { this.flushAgain = false; await this.flushOpsOnce(); } while (this.flushAgain); } finally { this.flushing = false; }
  }

  async flushOpsOnce() {
    for (const op of [...this.meta.ops]) {
      if (op.sent && this.outstanding.size && [...this.outstanding.values()].some((x) => x.op === op.opId)) continue;
      if (!this.caughtUp) return;
      try {
        if (op.t === 'blob') {
          const url = await api.dataUrl(this.store.root, op.path).catch(() => null);
          if (!url) { this.meta.ops = this.meta.ops.filter((o) => o !== op); continue; }
          const buf = fromB64(url.split(',')[1]); const hash = await sha256(buf);
          await http(this.cfg.serverUrl, '/api/blob/' + hash, { method: 'PUT', token: this.cfg.token, raw: buf });
          this.meta.blobs[op.path] = hash;
          this.sendTracked({ t: 'blob', path: op.path, hash }, { op: op.opId });
        } else {
          this.sendTracked({ ...op }, { op: op.opId });
        }
        op.sent = true;
      } catch (e) { console.warn('sync: could not send', op.t, e.message); return; }
    }
  }

  async uploadMissingBlobs() {
    for (const e of this.store.entries) {
      if (e.is_dir || isMd(e.path) || this.meta.blobs[e.path]) continue;
      if (this.meta.ops.some((o) => o.t === 'blob' && o.path === e.path)) continue;
      this.pushOp({ t: 'blob', path: e.path });
    }
  }

  /** Replace a note's text from code (not from the editor), as a normal collaborative edit. */
  async setNoteText(path, text) {
    if (!this.cfg || !isMd(path)) return;
    const d = await this.getDoc(path);
    if (!d.seeded && d.ytext.length === 0) await this.seedDoc(path, text); else this.applyDiff(d, text);
    d.lastMirrored = text; this.schedulePersist(d);
  }

  // ------------------------------------------------------------ keeping a copy of the media you are sent
  /** The server forgets media once every device has it, so fetch it now and confirm only after. */
  needMedia(hashes, seq) {
    let added = false;
    for (const h of hashes) if (!this.mediaPending.has(h)) { this.mediaPending.set(h, seq); added = true; }
    if (added) this.pumpMedia();
  }
  async rebuildMediaQueue() {
    const me = this.cfg.userId, floor = this.meta.acked || 0;
    const want = new Map();
    const add = (v, seq) => { if (seq > floor) for (const h of hashesInOp(v)) if (!want.has(h)) want.set(h, seq); };
    for (const m of this.chat.msgs.values()) if (m.from !== me) add([m.att, m.preview, m.story], m.seq);
    for (const p of this.feed.posts.values()) if (p.from !== me) add(p.att, p.seq);
    for (const s of this.feed.stories.values()) if (s.from !== me) add(s.att, s.seq);
    for (const [h, seq] of want) if (!(await idb.get(this.k('blob:' + h)).catch(() => null))) this.mediaPending.set(h, seq);
  }
  async pumpMedia() {
    if (this.mediaBusy || !this.cfg) return;
    this.mediaBusy = true;
    try {
      for (const [h] of [...this.mediaPending]) {
        if (!this.cfg || !this.caughtUp) break;
        const have = await idb.get(this.k('blob:' + h)).catch(() => null);
        if (!have) {
          try { await this.chat.cacheBytes(h, await this.getBlobHttp(h)); }
          catch (e) {
            if (e.status !== 404) { clearTimeout(this.mediaRetry); this.mediaRetry = setTimeout(() => this.pumpMedia(), 5000); continue; }
            // 404: the server no longer has it, so there is nothing more to fetch (restore a backup to recover it).
          }
        }
        this.mediaPending.delete(h); this.saveMetaSoon();
      }
    } finally { this.mediaBusy = false; }
  }

  /** Live pet command for your partner (never stored). */
  sendPetCmd(cmd) { return this.caughtUp ? this.raw({ t: 'petcmd', cmd }) : false; }
  notePartnerWrite() {
    const now = Date.now(); this.lastPartnerWrite = now;
    if (now - (this._pwEmit || 0) > 1000) { this._pwEmit = now; this.emit('partner-active'); }
  }

  // ------------------------------------------------------------ attachments for chat
  async putBlobHttp(hash, bytes) { await http(this.cfg.serverUrl, '/api/blob/' + hash, { method: 'PUT', token: this.cfg.token, raw: bytes }); }
  async getBlobHttp(hash) {
    const res = await http(this.cfg.serverUrl, '/api/blob/' + hash, { token: this.cfg.token, asResponse: true });
    return new Uint8Array(await res.arrayBuffer());
  }

  // ------------------------------------------------------------ editor binding
  async whenCaughtUp(ms) {
    const t0 = Date.now();
    while (this.cfg && !this.caughtUp && (this.status === 'connecting' || this.status === 'off') && Date.now() - t0 < ms) await sleep(60);
  }

  /** Called when a note is shown in an editor. Returns the document to bind. */
  async attach(path) {
    await this.whenCaughtUp(8000);
    const d = await this.getDoc(path);
    // A device that has never finished a first sync cannot know what the server holds for this note.
    // Seeding now would insert a second copy of the text when the server's version arrives.
    if (!this.caughtUp && d.fresh && this.meta.lastSeq === 0) throw new Error('waiting for the first sync');
    if (!d.seeded && d.ytext.length === 0 && !d.touchedRemote) await this.seedDoc(path, this.store.notes.get(path)?.text ?? '');
    d.watching = true;
    d.awareness.setLocalStateField('user', { name: this.cfg.name, color: this.cfg.color, colorLight: this.cfg.color + '33' });
    this.raw({ t: 'watch', path });
    this.sendAwareness(d, [d.ydoc.clientID]);
    return d;
  }

  detach(path) {
    const d = this.docs.get(path); if (!d || !d.watching) return;
    d.awareness.setLocalState(null);
    d.watching = false;
    this.persistDoc(d);
  }

  cmExtension(d) {
    if (!d.undo) d.undo = new Y.UndoManager(d.ytext);
    return yCollab(d.ytext, d.awareness, { undoManager: d.undo });
  }

  // ------------------------------------------------------------ awareness (cursors) and presence
  sendAwareness(d, ids) {
    if (!this.caughtUp || !d.watching) return;
    this.raw({ t: 'aware', path: d.path, data: toB64(encodeAwarenessUpdate(d.awareness, ids)) });
  }
  onLocalAware(d, { added, updated, removed }, origin) {
    if (typeof origin === 'string' && origin.startsWith('remote:')) return;
    const ids = [...added, ...updated, ...removed].filter((id) => id === d.ydoc.clientID);
    if (ids.length) {
      if (!this.caughtUp) return;
      if (!d.watching && removed.length === 0) return;
      this.raw({ t: 'aware', path: d.path, data: toB64(encodeAwarenessUpdate(d.awareness, ids)) });
    }
  }
  onAware(m) {
    const d = this.docs.get(m.path); if (!d) return;
    const origin = 'remote:' + m.from;
    const track = ({ added, updated }, o) => {
      if (o !== origin) return;
      const byUser = this.remoteAware.get(m.from) || this.remoteAware.set(m.from, new Map()).get(m.from);
      const set = byUser.get(m.path) || byUser.set(m.path, new Set()).get(m.path);
      [...added, ...updated].forEach((id) => set.add(id));
    };
    d.awareness.on('update', track);
    try { applyAwarenessUpdate(d.awareness, fromB64(m.data), origin); } catch (e) { console.warn(e); }
    d.awareness.off('update', track);
  }
  dropRemoteAware(user) {
    const byUser = this.remoteAware.get(user); if (!byUser) return;
    for (const [path, ids] of byUser) { const d = this.docs.get(path); if (d) removeAwarenessStates(d.awareness, [...ids], 'remote:' + user); }
    this.remoteAware.delete(user);
  }

  setPresence(path) { this.curPath = path || ''; if (this.caughtUp) this.raw({ t: 'presence', path: this.curPath }); }
  partnersOn(path) { const p = this.partner; return p && p.online && p.path === path ? p : null; }
}
