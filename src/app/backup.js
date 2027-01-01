// Backups: one zip with your notes and files, your chat, feed and pet history, and the photos and voice
// messages you have on this computer. It is also how a new phone or computer gets the old history,
// because the server only keeps things until every device has them.
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { api } from './vault/api.js';
import { store, isMd } from './vault/store.js';
import { sync } from './sync/index.js';
import * as idb from './sync/idb.js';

const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const pad = (n) => String(n).padStart(2, '0');

function mediaHashes() {
  const set = new Set();
  const add = (a) => { if (!a) return; if (a.hash) set.add(a.hash); if (a.thumb) set.add(a.thumb); };
  for (const m of sync.chat.msgs.values()) { (m.att || []).forEach(add); if (m.preview?.image) add(m.preview.image); if (m.story?.hash) set.add(m.story.hash); }
  for (const p of sync.feed.posts.values()) (p.att || []).forEach(add);
  for (const s of sync.feed.stories.values()) (s.att || []).forEach(add);
  return set;
}

export async function exportBackup({ includeMedia = true } = {}) {
  const files = {};
  let notes = 0, others = 0;
  for (const e of store.entries) {
    if (e.is_dir) continue;
    try {
      if (isMd(e.path)) { files['vault/' + e.path] = strToU8(await api.read(store.root, e.path)); notes++; }
      else { files['vault/' + e.path] = unb64((await api.dataUrl(store.root, e.path)).split(',')[1]); others++; }
    } catch { /* unreadable file: skip it rather than fail the whole backup */ }
  }
  let messages = 0, media = 0;
  if (sync.enabled) {
    files['chat.json'] = strToU8(JSON.stringify({ msgs: [...sync.chat.msgs.values()], reads: sync.chat.reads }));
    files['feed.json'] = strToU8(JSON.stringify({ posts: [...sync.feed.posts.values()], comments: [...sync.feed.comments.values()], stories: [...sync.feed.stories.values()] }));
    files['pet.json'] = strToU8(JSON.stringify({ outfits: sync.pet.outfits, gifts: [...sync.pet.gifts.values()], nudges: [...sync.pet.nudges.values()] }));
    messages = sync.chat.msgs.size;
    if (includeMedia) for (const h of mediaHashes()) {
      const bytes = await idb.get(sync.chat.k('blob:' + h)).catch(() => null);   // only what is already on this computer
      if (bytes) { files['media/' + h] = bytes; media++; }
    }
  }
  files['manifest.json'] = strToU8(JSON.stringify({ app: 'burrow', format: 1, created: new Date().toISOString(), vault: store.root.split(/[\\/]/).pop(), notes, files: others, messages, media }));
  const zip = zipSync(files, { level: 1 });
  const d = new Date();
  const name = `burrow-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.zip`;
  const path = await api.backupWrite(store.root, name, b64(zip));
  return { name, path, bytes: zip.length, notes, files: others, messages, media };
}

/** Adds what is missing. Nothing you already have is overwritten. */
export async function restoreBackup(file) {
  const z = unzipSync(new Uint8Array(await file.arrayBuffer()));
  let manifest; try { manifest = JSON.parse(strFromU8(z['manifest.json'])); } catch { manifest = null; }
  if (!manifest || manifest.app !== 'burrow') throw new Error('This is not a Burrow backup.');
  const added = { notes: 0, files: 0, messages: 0, posts: 0, media: 0 };
  const newNotes = [], newFiles = [];
  for (const [name, bytes] of Object.entries(z)) {
    if (!name.startsWith('vault/')) continue;
    const rel = name.slice(6);
    if (!rel || store.entries.some((e) => e.path === rel)) continue;
    if (isMd(rel)) { await api.write(store.root, rel, strFromU8(bytes)); newNotes.push(rel); added.notes++; }
    else { await api.writeBinary(store.root, rel, b64(bytes), false); newFiles.push(rel); added.files++; }
  }
  if (newNotes.length || newFiles.length) await store.refresh();
  for (const p of newNotes) await store.hooks?.created?.(p, store.notes.get(p)?.text ?? '');
  for (const p of newFiles) store.hooks?.blob?.(p);

  let skippedHistory = false;
  if (sync.enabled) {
    const j = (n) => { try { return JSON.parse(strFromU8(z[n])); } catch { return null; } };
    const chat = j('chat.json'), feed = j('feed.json'), pet = j('pet.json');
    if (chat) {
      for (const m of chat.msgs || []) if (!sync.chat.msgs.has(m.id)) { sync.chat.msgs.set(m.id, m); added.messages++; }
      for (const [u, v] of Object.entries(chat.reads || {})) sync.chat.reads[u] = Math.max(sync.chat.reads[u] || 0, v);
      sync.chat.sorted = null; sync.chat.persistSoon(); sync.chat.emit('change', { kind: 'restore' });
    }
    if (feed) {
      for (const p of feed.posts || []) if (!sync.feed.posts.has(p.id)) { sync.feed.posts.set(p.id, p); added.posts++; }
      for (const c of feed.comments || []) if (!sync.feed.comments.has(c.id)) sync.feed.comments.set(c.id, c);
      for (const s of feed.stories || []) if (!sync.feed.stories.has(s.id)) sync.feed.stories.set(s.id, s);
      sync.feed.persistSoon(); sync.feed.emit('change', { kind: 'restore' });
    }
    if (pet) {
      for (const [u, o] of Object.entries(pet.outfits || {})) if (!sync.pet.outfits[u]) sync.pet.outfits[u] = o;
      for (const g of pet.gifts || []) if (!sync.pet.gifts.has(g.id)) sync.pet.gifts.set(g.id, g);
      for (const n of pet.nudges || []) if (!sync.pet.nudges.has(n.id)) sync.pet.nudges.set(n.id, n);
      sync.pet.persistSoon();
    }
    for (const [name, bytes] of Object.entries(z)) if (name.startsWith('media/')) { await sync.chat.cacheBytes(name.slice(6), bytes); added.media++; }
  } else if (z['chat.json']) skippedHistory = true;
  // Make sure it is all on disk before we say it is done (closing the app right away must not lose it).
  if (sync.enabled) await Promise.all([sync.chat.persist(), sync.feed.persist(), sync.pet.persist()]);
  return { ...added, skippedHistory, manifest };
}
