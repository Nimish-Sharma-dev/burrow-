// The vault's in-memory index: notes, links, tags, headings, backlinks.
// Files on disk are the source of truth; this is rebuilt from them.
import { api } from './api.js';

export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'];
export const isMd = (p) => /\.md$/i.test(p);
export const extOf = (p) => (p.match(/\.([^./]+)$/) || [, ''])[1].toLowerCase();
export const baseName = (p) => p.split('/').pop();
export const noteName = (p) => baseName(p).replace(/\.md$/i, '');
export const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const joinPath = (d, n) => (d ? `${d}/${n}` : n);

const ROOT_KEY = 'burrow.vault.root';

export const SEED_NOTES = {
  'Welcome.md':
`# Welcome to your vault

This is a folder of plain Markdown notes. Open it in any editor, or in Obsidian, at any time.

## Try it
- Link notes with double brackets: [[Linking notes]]
- Add tags anywhere: #welcome #first-note
- Paste or drop an image and it is saved next to your notes
- [ ] Press **Ctrl+O** to jump to a note
- [ ] Press **Ctrl+P** for every command
- [x] Open this note

> Everything saves as you type. Press **Ctrl+E** to switch between live preview and the raw Markdown.
`,
  'Linking notes.md':
`# Linking notes

Type \`[[\` and pick a note to link to it. Links work both ways: open the **Backlinks** panel on the right to see which notes point here.

Go back to [[Welcome]].

You can also link to a heading: [[Welcome#Try it]], or show different text: [[Welcome|the start page]].
`,
};

const WIKI = /(!?)\[\[([^\[\]|#]*?)(?:#([^\[\]|]*))?(?:\|([^\[\]]*))?\]\]/g;
const TAG = /(^|[\s(])#([\p{L}\p{N}_\-/]+)/gu;

/** Blanks out fenced and inline code so links/tags inside code are ignored (keeps offsets). */
function maskCode(text) {
  return text
    .replace(/(^|\n)(```|~~~)[\s\S]*?(\n\2[^\n]*|$)/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
}

const TASK = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;
const DATE_TOK = /@(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}))?/;

/** Reads a leading "---" properties block (date, tags, ...). */
export function parseFrontmatter(text) {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { fm: {}, end: 0, tags: [] };
  const fm = {}, tags = []; let listKey = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (kv) {
      listKey = null;
      const k = kv[1].toLowerCase(), v = kv[2].trim();
      if (v === '') { listKey = k; fm[k] = []; continue; }
      if (k === 'tags' || k === 'tag') v.replace(/^\[|\]$/g, '').split(/[,\s]+/).filter(Boolean).forEach((t) => tags.push(t.replace(/^#/, '')));
      else fm[k] = v.replace(/^["']|["']$/g, '');
    } else if (listKey) {
      const li = /^\s*-\s+(.+)$/.exec(line);
      if (li) { const v = li[1].trim().replace(/^["']|["']$/g, ''); if (listKey === 'tags' || listKey === 'tag') tags.push(v.replace(/^#/, '')); else fm[listKey].push(v); }
    }
  }
  return { fm, end: m[0].length, tags };
}

export function parseNote(text) {
  const front = parseFrontmatter(text);
  let masked = maskCode(text);
  if (front.end) masked = masked.slice(0, front.end).replace(/[^\n]/g, ' ') + masked.slice(front.end);
  const links = [];
  for (const m of masked.matchAll(WIKI)) {
    const target = (m[2] || '').trim();
    if (!target && !m[3]) continue;
    links.push({ target, heading: m[3] || '', alias: m[4] || '', embed: m[1] === '!', index: m.index });
  }
  const tags = new Set(front.tags);
  for (const m of masked.matchAll(TAG)) {
    if (/^\d+$/.test(m[2])) continue;
    tags.add(m[2]);
  }
  const headings = [];
  const re = /^(#{1,6})\s+(.+?)\s*#*\s*$/gm;
  for (const m of masked.matchAll(re)) headings.push({ level: m[1].length, text: m[2], index: m.index });
  // Checklist items with an @date (and optional time) are reminders.
  const tasks = []; let off = 0;
  for (const line of masked.split('\n')) {
    const tm = TASK.exec(line);
    if (tm) {
      const dm = DATE_TOK.exec(tm[2]);
      if (dm) tasks.push({ index: off, done: tm[1] !== ' ', text: tm[2].replace(DATE_TOK, '').replace(/\s+/g, ' ').trim(), date: dm[1], time: dm[2] ? dm[2].padStart(5, '0') : '' });
    }
    off += line.length + 1;
  }
  return { links, tags, headings, fm: front.fm, tasks };
}

class Store {
  constructor() {
    this.root = '';
    this.entries = [];          // raw list from disk
    this.notes = new Map();     // path -> { path, text, mtime, links, tags, headings }
    this.files = new Map();     // lowercase file name -> path (attachments)
    this.byName = new Map();    // lowercase note name -> [paths]
    this.listeners = new Set();
    this.imageCache = new Map();
    this.lastSnap = new Map();  // path -> time of last history snapshot
    this.hooks = null;          // set by the sync engine
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind, detail) { for (const fn of this.listeners) { try { fn(kind, detail); } catch (e) { console.error(e); } } }

  // ------------------------------------------------------------ loading
  async init(root) {
    this.root = root;
    localStorage.setItem(ROOT_KEY, root);
    const { created } = await api.open(root);
    api.trashPurge(root, 30).catch(() => {});   // deleted items are kept for 30 days, then really removed
    let entries = await api.list(root);
    if (created && !entries.some((e) => !e.is_dir)) {
      await this.seed();
      entries = await api.list(root);
    }
    this.entries = entries;
    this.notes.clear(); this.imageCache.clear();
    await Promise.all(entries.filter((e) => !e.is_dir && isMd(e.path)).map(async (e) => {
      const text = await api.read(root, e.path).catch(() => '');
      this.notes.set(e.path, { path: e.path, text, mtime: e.mtime, ...parseNote(text) });
    }));
    this.rebuildNames();
    this.emit('reset');
  }

  static savedRoot() { return localStorage.getItem(ROOT_KEY) || ''; }

  async seed() {
    for (const [p, text] of Object.entries(SEED_NOTES)) await api.write(this.root, p, text);
  }

  /** Re-scan the disk, re-reading only files that changed. Returns paths whose text changed. */
  async refresh() {
    const entries = await api.list(this.root);
    const seen = new Set();
    const changed = [];
    for (const e of entries) {
      if (e.is_dir || !isMd(e.path)) continue;
      seen.add(e.path);
      const prev = this.notes.get(e.path);
      if (!prev || prev.mtime !== e.mtime) {
        const text = await api.read(this.root, e.path).catch(() => prev?.text ?? '');
        if (!prev || prev.text !== text) changed.push(e.path);
        this.notes.set(e.path, { path: e.path, text, mtime: e.mtime, ...parseNote(text) });
      }
    }
    for (const p of [...this.notes.keys()]) if (!seen.has(p)) { this.notes.delete(p); changed.push(p); }
    this.entries = entries;
    this.rebuildNames();
    this.emit('reset');
    return changed;
  }

  rebuildNames() {
    this.byName.clear(); this.files.clear();
    for (const e of this.entries) {
      if (e.is_dir) continue;
      if (isMd(e.path)) {
        const k = noteName(e.path).toLowerCase();
        (this.byName.get(k) || this.byName.set(k, []).get(k)).push(e.path);
      } else {
        this.files.set(baseName(e.path).toLowerCase(), e.path);
      }
    }
  }

  // ------------------------------------------------------------ queries
  noteList() { return [...this.notes.values()].sort((a, b) => noteName(a.path).localeCompare(noteName(b.path))); }

  /** Resolve a link target ("Note", "folder/Note", "image.png") to a vault path, or null. */
  resolve(target) {
    const t = (target || '').trim();
    if (!t) return null;
    const ext = extOf(t);
    if (ext && ext !== 'md') return this.files.get(baseName(t).toLowerCase()) || null;
    const clean = t.replace(/\.md$/i, '');
    if (clean.includes('/')) {
      const want = (clean + '.md').toLowerCase();
      for (const p of this.notes.keys()) if (p.toLowerCase() === want || p.toLowerCase().endsWith('/' + want)) return p;
      return null;
    }
    const list = this.byName.get(clean.toLowerCase());
    if (!list || !list.length) return null;
    return [...list].sort((a, b) => a.length - b.length)[0];
  }

  backlinks(path) {
    const out = [];
    for (const n of this.notes.values()) {
      if (n.path === path) continue;
      const hits = n.links.filter((l) => !l.embed || true).filter((l) => this.resolve(l.target) === path);
      if (hits.length) out.push({ path: n.path, hits });
    }
    return out.sort((a, b) => noteName(a.path).localeCompare(noteName(b.path)));
  }

  allTags() {
    const map = new Map();
    for (const n of this.notes.values()) for (const t of n.tags) map.set(t, (map.get(t) || 0) + 1);
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }

  /** When a note was created: from its shared document if it has one, otherwise from the file. */
  createdOf(path) {
    const h = this.hooks?.createdOf?.(path);
    if (h) return h;
    const e = this.entries.find((x) => x.path === path);
    return e?.created || e?.mtime || 0;
  }
  /** Who created a note (a user id), or '' when unknown. */
  authorOf(path) { return this.hooks?.authorOf?.(path) || ''; }

  folders() { return this.entries.filter((e) => e.is_dir).map((e) => e.path).sort(); }

  uniqueName(dir, base, ext = '.md') {
    let name = base, i = 1;
    const taken = (n) => this.entries.some((e) => e.path.toLowerCase() === joinPath(dir, n + ext).toLowerCase());
    while (taken(name)) name = `${base} ${i++}`;
    return joinPath(dir, name + ext);
  }

  // ------------------------------------------------------------ writes
  /** Update the in-memory text while typing (no disk write). */
  setText(path, text) {
    const n = this.notes.get(path);
    if (!n) return;
    n.text = text; Object.assign(n, parseNote(text));
    this.emit('note', path);
  }

  async save(path, text) {
    const n = this.notes.get(path);
    // History: keep a snapshot of the previous version at most every 5 minutes.
    const last = this.lastSnap.get(path) || 0;
    if (n && n.savedText !== undefined && n.savedText !== text && Date.now() - last > 5 * 60 * 1000) {
      this.lastSnap.set(path, Date.now());
      api.historySave(this.root, path, n.savedText).catch(() => {});
    }
    const mtime = await api.write(this.root, path, text);
    const cur = this.notes.get(path);
    if (cur) { cur.mtime = mtime; cur.savedText = text; }
    const e = this.entries.find((x) => x.path === path);
    if (e) e.mtime = mtime;
    this.hooks?.saved?.(path, text);
  }

  /** Remember what is on disk when a note is opened, so history can snapshot the pre-edit text. */
  markOpened(path) {
    const n = this.notes.get(path);
    if (n && n.savedText === undefined) n.savedText = n.text;
  }

  async createNote(path, text = '') {
    await api.write(this.root, path, text);
    await this.refresh();
    await this.hooks?.created?.(path, text);
  }

  async createFolder(path) { await api.mkdir(this.root, path); await this.refresh(); }

  /** Rename or move. For a single note whose name changes, links in other notes are updated. */
  async rename(from, to) {
    const changedNotes = [];
    const wasNote = isMd(from) && this.notes.has(from);
    const oldName = noteName(from), newName = noteName(to);
    const nameChanged = wasNote && oldName.toLowerCase() !== newName.toLowerCase();
    const hadUnique = nameChanged && (this.byName.get(oldName.toLowerCase()) || []).length === 1;
    const isDir = !!this.entries.find((e) => e.path === from)?.is_dir;
    await api.rename(this.root, from, to);
    this.hooks?.renamed?.(from, to, isDir);
    if (nameChanged && hadUnique) {
      const esc = oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(\\[\\[)${esc}(?=[\\]|#])`, 'gi');
      for (const n of this.notes.values()) {
        if (n.path === from || !re.test(n.text)) { re.lastIndex = 0; continue; }
        re.lastIndex = 0;
        const next = n.text.replace(re, `$1${newName}`);
        await api.write(this.root, n.path, next);
        changedNotes.push(n.path);
      }
    }
    // Keep version history with the note.
    this.lastSnap.delete(from);
    await this.refresh();
    return changedNotes;
  }

  async trash(path) {
    const isDir = !!this.entries.find((e) => e.path === path)?.is_dir;
    await api.trash(this.root, path);
    this.hooks?.deleted?.(path, isDir);
    await this.refresh();
  }

  // ------------------------------------------------------------ changes that arrive from the other person
  async applyRemoteWrite(path, text) {
    const mtime = await api.write(this.root, path, text);
    this.notes.set(path, { path, text, mtime, savedText: text, ...parseNote(text) });
    if (!this.entries.some((e) => e.path === path)) { this.entries.push({ path, is_dir: false, mtime, size: text.length }); this.rebuildNames(); this.emit('reset'); }
    else { const e = this.entries.find((x) => x.path === path); e.mtime = mtime; this.emit('note', path); }
    this.emit('remote-text', path);
  }

  async applyRemoteRename(from, to, isDir) {
    try { await api.rename(this.root, from, to); } catch (e) { console.warn('remote rename skipped:', e); }
    await this.refresh();
    this.emit('remote-rename', { from, to, isDir });
  }

  async applyRemoteDelete(path, isDir) {
    try { await api.trash(this.root, path); } catch (e) { /* already gone */ }
    await this.refresh();
    this.emit('remote-delete', { path, isDir });
  }

  async applyRemoteBlob(path, base64) {
    await api.writeBinary(this.root, path, base64, true);
    this.imageCache.delete(path);
    await this.refresh();
    this.emit('remote-file', path);
  }

  /** Copy a file from outside the vault into a folder (drag and drop). */
  async importFile(dir, file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const name = (file.name || 'file').replace(/[\\/:*?"<>|]/g, '-').replace(/^\.+/, '') || 'file';
    const rel = await api.writeBinary(this.root, joinPath(dir, name), btoa(bin), false);
    await this.refresh();
    if (isMd(rel)) await this.hooks?.created?.(rel, this.notes.get(rel)?.text ?? '');
    else this.hooks?.blob?.(rel);
    return rel;
  }

  // ------------------------------------------------------------ images
  async imageUrl(path) {
    if (this.imageCache.has(path)) return this.imageCache.get(path);
    const url = await api.dataUrl(this.root, path);
    this.imageCache.set(path, url);
    return url;
  }

  async saveAttachment(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const ext = extOf(file.name || '') || (file.type.split('/')[1] || 'bin').replace('jpeg', 'jpg');
    const base = file.name && !/^image\.(png|jpe?g)$/i.test(file.name) ? file.name : `Pasted image ${stamp}.${ext}`;
    const rel = await api.writeBinary(this.root, `attachments/${base.replace(/[\\/:*?"<>|]/g, '-')}`, btoa(bin), false);
    await this.refresh();
    this.hooks?.blob?.(rel);
    return rel;
  }
}

export const store = new Store();
