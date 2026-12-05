// Search across everything: notes, chat messages and file names. One query language:
//   words           from:me|name   has:photo|voice|link|file|note|pin   before:2026-12-01   after:2026-01-01   in:notes|chat|files
import { sync } from './sync/index.js';
import { store, noteName, baseName, isMd } from './vault/store.js';
import { ChatStore } from './chat/store.js';
import { esc } from './vault/dialogs.js';

const ALIAS = { photo: 'image', photos: 'image', picture: 'image', image: 'image', audio: 'voice', voice: 'voice', link: 'link', links: 'link', file: 'file', note: 'note', pin: 'pin', pinned: 'pin' };

export function searchAll(raw) {
  let scope = '';
  const q = (raw || '').replace(/\bin:(notes|chat|files|feed)\b/gi, (m, s) => { scope = s.toLowerCase(); return ''; }).trim();
  const f = ChatStore.parseQuery(q);
  if (f.has) f.has = ALIAS[f.has] || f.has;
  const chatOnly = !!(f.from || f.has || f.before || f.after);
  const out = { notes: [], chat: [], files: [], feed: [], terms: f.terms };
  if (!q) return out;

  if ((!scope || scope === 'notes') && !chatOnly && f.terms.length) {
    for (const n of store.notes.values()) {
      const low = n.text.toLowerCase(), nm = noteName(n.path).toLowerCase();
      const ok = f.terms.every((t) => (t.startsWith('#') ? [...n.tags].some((x) => x.toLowerCase() === t.slice(1)) : low.includes(t) || nm.includes(t)));
      if (!ok) continue;
      const snips = [];
      const first = f.terms.find((t) => !t.startsWith('#')) || '';
      let from = 0;
      while (first && snips.length < 2) {
        const i = low.indexOf(first, from); if (i < 0) break;
        const ls = n.text.lastIndexOf('\n', i - 1) + 1; let le = n.text.indexOf('\n', i); if (le < 0) le = n.text.length;
        snips.push({ at: i, text: n.text.slice(Math.max(ls, i - 30), Math.min(le, i + 90)) });
        from = le + 1;
      }
      out.notes.push({ path: n.path, name: noteName(n.path), snips, rank: f.terms.some((t) => nm.includes(t)) ? 0 : 1 });
    }
    out.notes.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name)); out.notes = out.notes.slice(0, 25);
  }
  if ((!scope || scope === 'files') && !chatOnly && f.terms.length) {
    out.files = store.entries.filter((e) => !e.is_dir && !isMd(e.path) && f.terms.every((t) => baseName(e.path).toLowerCase().includes(t))).slice(0, 10);
  }
  if ((!scope || scope === 'chat') && sync.enabled) {
    out.chat = sync.chat.search(f).slice(-40).reverse();
  }
  if ((!scope || scope === 'feed') && sync.enabled && !f.has && !f.before && !f.after) out.feed = sync.feed.search(f).slice(0, 15);
  return out;
}

export function openGlobalSearch({ onNote, onChat, onFile, onFeed, initial = '' }) {
  const host = document.getElementById('window');
  const o = document.createElement('div'); o.className = 'ov top';
  o.innerHTML = `<div class="pick wide" role="dialog" aria-label="Search">
    <input type="text" placeholder="Search notes, chat and files" aria-label="Search notes, chat and files" spellcheck="false">
    <div class="phint">Filters: <code>from:me</code> <code>has:photo</code> <code>has:voice</code> <code>has:link</code> <code>before:2026-12-01</code> <code>in:chat</code> <code>in:feed</code></div>
    <div class="plist" role="listbox"></div></div>`;
  host.appendChild(o);
  const input = o.querySelector('input'), list = o.querySelector('.plist');
  let items = [], sel = 0;
  const close = () => o.remove();
  const hl = (text, terms) => { let h = esc(text); for (const t of terms) if (t && !t.startsWith('#')) h = h.replace(new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (x) => `<mark>${x}</mark>`); return h; };
  const snip = (m) => m.text || (m.att[0] ? (m.att[0].kind === 'image' ? 'Photo' : m.att[0].kind === 'voice' ? 'Voice message' : m.att[0].name) : m.card ? 'Note: ' + m.card.title : '');
  function draw() {
    const r = searchAll(input.value);
    items = []; let html = '';
    const group = (title) => { html += `<div class="pgroup">${title}</div>`; };
    const add = (it, inner) => { html += `<div class="pitem${items.length === sel ? ' sel' : ''}" role="option" data-i="${items.length}">${inner}</div>`; items.push(it); };
    if (r.notes.length) { group('Notes'); r.notes.forEach((n) => add({ type: 'note', n }, `<span class="pl">${esc(n.name)}</span><span class="pd">${n.snips[0] ? hl(n.snips[0].text, r.terms) : esc(n.path)}</span>`)); }
    if (r.chat.length) { group('Chat'); r.chat.forEach((m) => add({ type: 'chat', m }, `<span class="pl">${esc(sync.chat.nameOf(m.from))}</span><span class="pd">${hl(snip(m), r.terms)}</span><kbd>${esc(new Date(m.ts).toLocaleDateString())}</kbd>`)); }
    if (r.feed.length) { group('Feed'); r.feed.forEach((x) => add({ type: 'feed', x }, `<span class="pl">${esc(sync.feed.nameOf(x.from))}${x.kind === 'comment' ? ' (comment)' : ''}</span><span class="pd">${hl(x.text, r.terms)}</span><kbd>${esc(new Date(x.ts).toLocaleDateString())}</kbd>`)); }
    if (r.files.length) { group('Files'); r.files.forEach((f) => add({ type: 'file', f }, `<span class="pl">${esc(baseName(f.path))}</span><span class="pd">${esc(f.path)}</span>`)); }
    list.innerHTML = items.length ? html : `<div class="pempty">${input.value.trim() ? 'Nothing found.' : 'Start typing to search everything.'}</div>`;
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }
  const choose = (i) => {
    const it = items[i]; if (!it) return; close();
    if (it.type === 'note') onNote(it.n.path, it.n.snips[0]?.at);
    else if (it.type === 'chat') onChat(it.m.id);
    else if (it.type === 'feed') onFeed?.(it.x.post);
    else onFile(it.f.path);
  };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, items.length - 1); draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
    else if (e.key === 'Escape') { e.stopPropagation(); close(); }
  });
  list.addEventListener('mousemove', (e) => { const el = e.target.closest('.pitem'); if (el && Number(el.dataset.i) !== sel) { sel = Number(el.dataset.i); draw(); } });
  list.addEventListener('mousedown', (e) => { const el = e.target.closest('.pitem'); if (el) { e.preventDefault(); choose(Number(el.dataset.i)); } });
  o.addEventListener('mousedown', (e) => { if (e.target === o) close(); });
  input.value = initial; draw(); input.focus(); input.setSelectionRange(input.value.length, input.value.length);
}
