import { EditorView } from '@codemirror/view';
import { api } from './api.js';
import { store, isMd, extOf, baseName, noteName, dirOf, joinPath, IMAGE_EXT } from './store.js';
import { makeState, setMode, toggleBold, toggleItalic, toggleTask, refreshEffect } from './editor.js';
import { askText, confirmBox, toast, contextMenu, pickList, fuzzy, esc } from './dialogs.js';
import { mountGraph } from './graph.js';
import { sync } from '../sync/index.js';
import { ensureDaily, pinNoteToDate, dateKey } from '../notes-api.js';

const WS_KEY = 'burrow.vault.ws';
const ICON = {
  note: '<path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4M9 12h6M9 16h6"/>',
  folder: '<path d="M3.5 6.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5h5"/>',
  collapse: '<path d="M7 9l5-5 5 5M7 15l5 5 5-5"/>',
  split: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M12 4.5v15"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  left: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M9.5 4.5v15"/>',
  right: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/>',
  graph: '<circle cx="6" cy="7" r="2.3"/><circle cx="18" cy="9" r="2.3"/><circle cx="10" cy="18" r="2.3"/><path d="M8 7.7l8 1M7.2 9l2 6.8M16.8 11l-5.2 5.5"/>',
};
const svg = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;
const clampN = (v, a, b) => Math.min(Math.max(v, a), b);

export function createVault(opts = {}) {
  const el = document.createElement('div');
  el.className = 'vault';
  el.innerHTML = `
    <aside class="v-left" aria-label="Vault sidebar">
      <div class="v-sbtabs" role="tablist"><button role="tab" data-lt="files" aria-selected="true">Files</button><button role="tab" data-lt="search" aria-selected="false">Search</button></div>
      <div class="v-ltools" data-for="files">
        <button class="ib" data-act="new-note" title="New note (Ctrl+N)" aria-label="New note">${svg('note')}</button>
        <button class="ib" data-act="new-folder" title="New folder" aria-label="New folder">${svg('folder')}</button>
        <button class="ib" data-act="collapse" title="Collapse all folders" aria-label="Collapse all folders">${svg('collapse')}</button>
      </div>
      <div class="v-lbody" id="v-files" role="tree"></div>
      <div class="v-lbody" id="v-search" hidden><input class="v-q" type="search" placeholder="Search notes, or #tag" aria-label="Search the vault" spellcheck="false"><div class="v-results"></div></div>
    </aside>
    <div class="v-center">
      <div class="v-panes"></div>
      <footer class="v-status"><button class="st-btn ib" id="tg-left" title="Toggle left sidebar" aria-label="Toggle left sidebar">${svg('left')}</button><span id="st-links"></span><button class="st-btn" id="st-sync" title="Sharing and sync"></button><span class="grow"></span><span id="st-count"></span><span id="st-save"></span><button class="st-btn" id="st-mode" title="Switch between live preview and source (Ctrl+E)"></button><button class="st-btn ib" id="tg-right" title="Toggle right sidebar" aria-label="Toggle right sidebar">${svg('right')}</button></footer>
    </div>
    <aside class="v-right" aria-label="Note details">
      <div class="v-sbtabs" role="tablist"><button role="tab" data-rt="backlinks" aria-selected="true">Backlinks</button><button role="tab" data-rt="outline" aria-selected="false">Outline</button><button role="tab" data-rt="tags" aria-selected="false">Tags</button></div>
      <div class="v-rbody"></div>
    </aside>`;

  const $ = (s) => el.querySelector(s);
  const panesEl = $('.v-panes');
  const S = { mode: localStorage.getItem('burrow.vault.mode') || 'live', leftTab: 'files', rightTab: 'backlinks', left: true, right: true, expanded: new Set(), ready: false };
  let panes = [], activePane = null, tabSeq = 0, paneSeq = 0, dragPath = null;

  // ================================================================ editor handlers
  const handlers = {
    isResolved: (t) => !t || !!store.resolve(t),
    imageUrl: (ref) => { const p = store.resolve(ref); return p ? store.imageUrl(p) : null; },
    openLink: (target, heading) => openLink(target, heading),
    openTag: (tag) => showSearch('#' + tag),
    openUrl: (u) => api.openUrl(u).catch((e) => toast(String(e), 'err')),
    noteChoices: () => store.noteList().map((n) => ({ name: noteName(n.path), folder: dirOf(n.path) })),
    tagChoices: () => store.allTags().map(([t]) => t),
    insertFiles: async (view, files, pos) => {
      try {
        const lines = [];
        for (const f of files) {
          const rel = await store.saveAttachment(f);
          lines.push(IMAGE_EXT.includes(extOf(rel)) ? `![[${baseName(rel)}]]` : `[[${baseName(rel)}]]`);
        }
        const at = pos ?? view.state.selection.main.head;
        const text = lines.join('\n');
        view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
        renderFiles();
      } catch (e) { toast(`Could not add the file: ${e}`, 'err'); }
    },
  };

  // ================================================================ panes & tabs
  function newPane() {
    const id = ++paneSeq;
    const p = { id, tabs: [], active: null, view: null, suppress: false, altCleanup: null };
    p.el = document.createElement('section');
    p.el.className = 'v-pane';
    p.el.innerHTML = `
      <div class="v-tabs" role="tablist"></div>
      <div class="v-head"><input class="v-title" aria-label="Note name" spellcheck="false"></div>
      <div class="v-actions">
        <button class="ib" data-pact="history" title="Version history" aria-label="Version history">${svg('clock')}</button>
        <button class="ib" data-pact="split" title="Split pane (Ctrl+\\)" aria-label="Split pane">${svg('split')}</button>
      </div>
      <div class="v-body"><div class="v-editor"></div><div class="v-alt" hidden></div></div>`;
    p.tabsEl = p.el.querySelector('.v-tabs'); p.titleEl = p.el.querySelector('.v-title');
    p.headEl = p.el.querySelector('.v-head'); p.editorEl = p.el.querySelector('.v-editor'); p.altEl = p.el.querySelector('.v-alt');
    p.el.addEventListener('mousedown', () => setActivePane(p), true);
    p.el.querySelector('[data-pact="history"]').addEventListener('click', showHistory);
    p.el.querySelector('[data-pact="split"]').addEventListener('click', splitRight);
    wireDrag(p);
    p.titleEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); p.titleEl.blur(); setTimeout(() => focusEditor(p), 60); }
      if (e.key === 'Escape') { p.titleEl.value = p.active ? noteName(p.active.path) : ''; focusEditor(p); }
    });
    p.titleEl.addEventListener('change', () => { if (p.active?.kind === 'note') renameNote(p.active, p.titleEl.value); });
    p.tabsEl.addEventListener('click', (e) => {
      const x = e.target.closest('[data-close]'); const t = e.target.closest('[data-tab]');
      if (x) { closeTab(p, tabById(p, x.dataset.close)); e.stopPropagation(); }
      else if (t) activate(p, tabById(p, t.dataset.tab));
    });
    p.tabsEl.addEventListener('auxclick', (e) => { const t = e.target.closest('[data-tab]'); if (t && e.button === 1) closeTab(p, tabById(p, t.dataset.tab)); });
    p.tabsEl.addEventListener('contextmenu', (e) => {
      const t = e.target.closest('[data-tab]'); if (!t) return; e.preventDefault();
      const tab = tabById(p, t.dataset.tab);
      contextMenu(e.clientX, e.clientY, [
        { label: 'Close', action: () => closeTab(p, tab) },
        { label: panes.length > 1 ? 'Move to other pane' : 'Move to a new pane on the right', action: () => moveToOtherPane(p, tab) },
        ...(tab.kind === 'note' ? ['-', { label: 'Reveal in Explorer', action: () => api.reveal(store.root, tab.path) }] : []),
      ]);
    });
    return p;
  }
  // ---------------------------------------------------------------- drag and drop: tabs and files
  let dragTab = null;
  const clearMarks = () => el.querySelectorAll('.drop-before, .drop-end, .drop-right, .drop-move').forEach((n) => n.classList.remove('drop-before', 'drop-end', 'drop-right', 'drop-move'));
  function tabIndexAt(p, x) {
    const tabs = [...p.tabsEl.querySelectorAll('[data-tab]')];
    for (let i = 0; i < tabs.length; i++) { const r = tabs[i].getBoundingClientRect(); if (x < r.left + r.width / 2) return i; }
    return tabs.length;
  }
  function wireDrag(p) {
    const strip = p.tabsEl, body = p.el.querySelector('.v-body');
    strip.addEventListener('dragstart', (e) => {
      const t = e.target.closest('[data-tab]'); if (!t) return;
      dragTab = { pane: p, tab: tabById(p, t.dataset.tab) };
      e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-burrow-tab', t.dataset.tab);
    });
    strip.addEventListener('dragend', () => { dragTab = null; clearMarks(); });
    strip.addEventListener('dragover', (e) => {
      if (!dragTab) return; e.preventDefault(); clearMarks();
      const i = tabIndexAt(p, e.clientX), tabs = strip.querySelectorAll('[data-tab]');
      if (i < tabs.length) tabs[i].classList.add('drop-before'); else strip.classList.add('drop-end');
    });
    strip.addEventListener('dragleave', (e) => { if (!strip.contains(e.relatedTarget)) clearMarks(); });
    strip.addEventListener('drop', (e) => {
      if (!dragTab) return; e.preventDefault();
      const d = dragTab; dragTab = null; const i = tabIndexAt(p, e.clientX); clearMarks();
      moveTab(d.pane, d.tab, p, i);
    });
    const zone = (e) => {
      if (dragTab) {
        const r = body.getBoundingClientRect();
        if (panes.length === 1 && e.clientX > r.left + r.width * 0.62) return 'right';
        if (dragTab.pane !== p) return 'move';
        return null;
      }
      if (dragPath && !e.target.closest('.cm-editor')) return 'open';
      return null;
    };
    body.addEventListener('dragover', (e) => {
      const z = zone(e); clearMarks(); if (!z) return;
      e.preventDefault();
      if (z === 'right') body.classList.add('drop-right'); else body.classList.add('drop-move');
    });
    body.addEventListener('dragleave', (e) => { if (!body.contains(e.relatedTarget)) clearMarks(); });
    body.addEventListener('drop', (e) => {
      const z = zone(e); clearMarks(); if (!z) return;
      e.preventDefault(); e.stopPropagation();
      if (z === 'open') { const path = dragPath; dragPath = null; setActivePane(p); openPath(path); return; }
      const d = dragTab; dragTab = null;
      if (z === 'right') moveTab(d.pane, d.tab, addPane()); else moveTab(d.pane, d.tab, p);
    });
  }

  const tabById = (p, id) => p.tabs.find((t) => t.id === id);
  function setActivePane(p) {
    if (activePane === p) return;
    activePane = p;
    sync.setPresence(p.active?.kind === 'note' ? p.active.path : '');
    panes.forEach((x) => x.el.classList.toggle('focus', x === p && panes.length > 1));
    renderRight(); renderStatus(); renderFiles();
  }
  function addPane() {
    const p = newPane(); panes.push(p); panesEl.appendChild(p.el);
    if (!activePane) activePane = p;
    panes.forEach((x) => x.el.classList.toggle('multi', panes.length > 1));
    return p;
  }
  function removePane(p) {
    if (panes.length < 2) return;
    flushPane(p);
    p.tabs.forEach((t) => { if (t.collab) sync.detach(t.path); });
    p.altCleanup?.(); p.view?.destroy(); p.el.remove();
    panes = panes.filter((x) => x !== p);
    if (activePane === p) activePane = panes[0];
    panes.forEach((x) => x.el.classList.toggle('multi', panes.length > 1));
    persist(); renderRight(); renderStatus(); renderFiles();
  }
  function splitRight() {
    if (panes.length < 2) addPane();
    setActivePane(panes[panes.length - 1]);
    renderPane(activePane);
  }
  function moveToOtherPane(p, tab) {
    if (panes.length < 2) addPane();
    moveTab(p, tab, panes.find((x) => x !== p));
  }

  /** Reorder within a pane, or move a tab to another pane (used by menus and drag and drop). */
  function moveTab(sp, tab, dp, index) {
    if (!tab) return;
    if (sp === dp) {
      const i = sp.tabs.indexOf(tab);
      if (index === undefined || index === i || index === i + 1) return;
      sp.tabs.splice(i, 1);
      sp.tabs.splice(clampN(index > i ? index - 1 : index, 0, sp.tabs.length), 0, tab);
      renderTabs(sp); persist(); return;
    }
    saveTabState(sp, tab);
    const wasActive = sp.active === tab;
    if (tab.kind === 'note' && tab.collab) sync.detach(tab.path);
    sp.tabs = sp.tabs.filter((t) => t !== tab);
    if (wasActive) {
      sp.active = null;
      const next = sp.tabs[sp.tabs.length - 1];
      if (next) activate(sp, next, { noFocus: true }); else { sp.altCleanup?.(); sp.altCleanup = null; renderTabs(sp); renderPane(sp); }
    } else renderTabs(sp);
    dp.tabs.splice(index === undefined ? dp.tabs.length : clampN(index, 0, dp.tabs.length), 0, tab);
    setActivePane(dp);
    activate(dp, tab);
    if (!sp.tabs.length && panes.length > 1) removePane(sp);
  }

  function kindOf(path) { return isMd(path) ? 'note' : IMAGE_EXT.includes(extOf(path)) ? 'image' : 'file'; }

  async function openPath(path, opts = {}) {
    if (!path) return;
    const kind = kindOf(path);
    if (kind === 'file') { api.openPath(store.root, path).catch((e) => toast(String(e), 'err')); return; }
    let pane = null, tab = null;
    for (const p of panes) { const t = p.tabs.find((x) => x.path === path); if (t) { pane = p; tab = t; break; } }
    if (!tab) {
      pane = activePane || addPane();
      tab = { id: 't' + ++tabSeq, path, kind, state: null, dirty: false, timer: null };
      pane.tabs.push(tab);
    }
    setActivePane(pane);
    activate(pane, tab, opts);
  }

  function openGraph() {
    for (const p of panes) { const t = p.tabs.find((x) => x.kind === 'graph'); if (t) { setActivePane(p); activate(p, t); return; } }
    const p = activePane || addPane();
    const tab = { id: 't' + ++tabSeq, path: '', kind: 'graph', title: 'Graph view', dirty: false };
    p.tabs.push(tab); setActivePane(p); activate(p, tab);
  }

  function saveTabState(p, tab) { if (tab?.kind === 'note' && p.view && p.active === tab) tab.state = tab.collab ? null : p.view.state; }

  function activate(p, tab, opts = {}) {
    if (p.active && p.active !== tab) { saveTabState(p, p.active); if (p.active.kind === 'note' && p.active.collab) sync.detach(p.active.path); }
    p.altCleanup?.(); p.altCleanup = null;
    p.active = tab;
    renderTabs(p);
    renderPane(p, opts);
    persist(); renderRight(); renderStatus(); renderFiles();
    if (p === activePane) sync.setPresence(tab.kind === 'note' ? tab.path : '');
  }

  function renderPane(p, opts = {}) {
    const tab = p.active;
    const empty = !tab;
    p.headEl.hidden = empty || tab.kind === 'graph';
    p.editorEl.hidden = empty || tab.kind !== 'note';
    p.altEl.hidden = empty ? false : tab.kind === 'note';
    p.el.querySelector('[data-pact="history"]').hidden = !tab || tab.kind !== 'note';
    if (empty) {
      p.altEl.innerHTML = `<div class="v-empty"><h2>No note open</h2><p>Create a note or jump to one.</p>
        <div class="btns"><button class="btn primary" data-e="new">New note</button><button class="btn" data-e="open">Open a note</button></div></div>`;
      p.altEl.querySelector('[data-e="new"]').onclick = () => { setActivePane(p); newNote(); };
      p.altEl.querySelector('[data-e="open"]').onclick = () => { setActivePane(p); quickSwitcher(); };
      return;
    }
    if (tab.kind === 'note') {
      store.markOpened(tab.path);
      p.titleEl.value = noteName(tab.path); p.titleEl.readOnly = false;
      const show = (state) => {
        if (p.active !== tab) return;
        if (!p.view) p.view = new EditorView({ parent: p.editorEl, state });
        else if (p.view.state !== state) p.view.setState(state);
        setMode(p.view, S.mode);
        if (opts.heading || opts.at !== undefined) jumpTo(p, opts);
        if (!opts.noFocus) setTimeout(() => p.view?.focus(), 0);
        renderStatus();
      };
      const text = store.notes.get(tab.path)?.text ?? '';
      if (sync.enabled) {
        tab.collab = true;
        const token = (p.bindToken = (p.bindToken || 0) + 1);
        sync.attach(tab.path).then((d) => {
          if (p.active !== tab || p.bindToken !== token) return;
          show(stateFor(p, d.ytext.toString(), sync.cmExtension(d)));
        }).catch((e) => { console.warn('sync attach failed', e); tab.collab = false; show(tab.state || stateFor(p, text)); });
      } else {
        tab.collab = false;
        show(tab.state || stateFor(p, text));
      }
    } else if (tab.kind === 'image') {
      p.titleEl.value = baseName(tab.path); p.titleEl.readOnly = true;
      p.altEl.innerHTML = '<div class="v-image"><img alt=""></div>';
      store.imageUrl(tab.path).then((u) => { const i = p.altEl.querySelector('img'); if (i) { i.src = u; i.alt = baseName(tab.path); } }).catch((e) => { p.altEl.innerHTML = `<div class="v-empty"><p>Could not open this image: ${esc(e)}</p></div>`; });
    } else if (tab.kind === 'graph') {
      p.altEl.innerHTML = '';
      p.altCleanup = mountGraph(p.altEl, { onOpen: (path) => openPath(path), activePath: otherActivePath(p) });
    }
  }
  const otherActivePath = (p) => { for (const x of panes) if (x !== p && x.active?.kind === 'note') return x.active.path; return activePane?.active?.path; };

  function stateFor(p, text, collab = null) {
    return makeState(text, {
      handlers, mode: S.mode, collab,
      onDocChange: (u) => onDocChange(p, u),
    });
  }

  function jumpTo(p, { heading, at, len }) {
    const view = p.view; const doc = view.state.doc;
    let pos = at;
    if (heading) {
      const hs = store.notes.get(p.active.path)?.headings || [];
      const h = hs.find((x) => x.text.toLowerCase() === heading.toLowerCase());
      if (h) pos = h.index;
    }
    if (pos === undefined) return;
    pos = clampN(pos, 0, doc.length);
    const end = len ? clampN(pos + len, pos, doc.length) : pos;   // a nudge selects the paragraph it points at
    view.dispatch({ selection: { anchor: pos, head: end }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 60 }) });
  }

  function focusEditor(p) { p.view?.focus(); }

  // ---------------------------------------------------------------- tab strip
  function renderTabs(p) {
    p.tabsEl.innerHTML = p.tabs.map((t) => {
      const label = t.kind === 'graph' ? 'Graph view' : t.kind === 'note' ? noteName(t.path) : baseName(t.path);
      return `<div class="vtab${t === p.active ? ' on' : ''}" role="tab" aria-selected="${t === p.active}" data-tab="${t.id}" draggable="true" title="${esc(t.path || label)}">
        <span class="vt-l">${esc(label)}</span>${(() => { const pr = sync.enabled && t.kind === 'note' ? sync.partnersOn(t.path) : null; return pr ? `<i class="dot-peer" style="background:${esc(pr.color)}" title="${esc(pr.name)} is here"></i>` : ''; })()}${t.dirty ? '<i class="dot-dirty" title="Unsaved"></i>' : ''}<button class="vt-x" data-close="${t.id}" aria-label="Close ${esc(label)}">&#215;</button></div>`;
    }).join('');
  }

  function closeTab(p, tab) {
    if (!tab) return;
    saveNow(p, tab);
    if (tab.kind === 'note' && tab.collab) sync.detach(tab.path);
    const i = p.tabs.indexOf(tab);
    p.tabs.splice(i, 1);
    if (p.active === tab) {
      p.active = null;
      const next = p.tabs[Math.min(i, p.tabs.length - 1)];
      if (next) activate(p, next);
      else { p.altCleanup?.(); p.altCleanup = null; renderTabs(p); renderPane(p); if (panes.length > 1) removePane(p); persist(); renderRight(); renderStatus(); renderFiles(); }
    } else renderTabs(p);
  }
  function closeActiveTab() { const p = activePane; if (p?.active) closeTab(p, p.active); }

  // ================================================================ saving
  let uiTimer = null;
  function onDocChange(p, u) {
    if (p.suppress) return;
    const tab = p.active; if (!tab || tab.kind !== 'note') return;
    store.setText(tab.path, u.state.doc.toString());
    if (!tab.dirty) { tab.dirty = true; renderTabs(p); }
    $('#st-save').textContent = 'Saving\u2026';
    clearTimeout(tab.timer);
    tab.timer = setTimeout(() => saveNow(p, tab), 700);
    clearTimeout(uiTimer); uiTimer = setTimeout(() => { renderRight(); renderStatus(); }, 250);
  }
  const tabText = (p, tab) => (p.active === tab && p.view ? p.view.state.doc.toString() : tab.state ? tab.state.doc.toString() : store.notes.get(tab.path)?.text ?? '');
  async function saveNow(p, tab) {
    clearTimeout(tab.timer);
    if (!tab.dirty || tab.kind !== 'note') return;
    tab.dirty = false;
    try {
      await store.save(tab.path, tabText(p, tab));
      $('#st-save').textContent = 'Saved';
    } catch (e) { tab.dirty = true; $('#st-save').textContent = 'Not saved'; toast(`Could not save ${noteName(tab.path)}: ${e}`, 'err'); }
    renderTabs(p);
  }
  const flushPane = (p) => Promise.all(p.tabs.map((t) => saveNow(p, t)));
  const flushAll = () => Promise.all(panes.map(flushPane));

  // ================================================================ note operations
  async function newNote(dir = '') {
    try {
      const path = store.uniqueName(dir, 'Untitled');
      await store.createNote(path, '');
      if (dir) S.expanded.add(dir);
      await openPath(path, { noFocus: true });
      renderFiles(); renderRight();
      const p = activePane; p.titleEl.focus(); p.titleEl.select();
    } catch (e) { toast(`Could not create the note: ${e}`, 'err'); }
  }

  async function newFolder(dir = '') {
    const name = await askText({ title: 'New folder', placeholder: 'Folder name', confirmLabel: 'Create' });
    if (!name) return;
    try { await store.createFolder(joinPath(dir, cleanName(name))); if (dir) S.expanded.add(dir); renderFiles(); }
    catch (e) { toast(String(e), 'err'); }
  }

  const cleanName = (n) => n.replace(/[\\/:*?"<>|]/g, '-').replace(/^\.+/, '').trim();

  async function renameNote(tab, value) {
    const name = cleanName(value || '');
    if (!name || name === noteName(tab.path)) { const p = panes.find((x) => x.active === tab); if (p) p.titleEl.value = noteName(tab.path); return; }
    await renamePath(tab.path, joinPath(dirOf(tab.path), name + '.md'));
  }

  async function renamePath(from, to) {
    try {
      await flushAll();
      const changed = await store.rename(from, to);
      retarget(from, to);
      for (const path of changed) reloadOpen(path);
      if (changed.length) toast(`Updated links in ${changed.length} note${changed.length > 1 ? 's' : ''}`);
      persist(); renderFiles(); renderRight(); renderStatus();
    } catch (e) {
      toast(String(e), 'err');
      for (const p of panes) if (p.active?.kind === 'note') p.titleEl.value = noteName(p.active.path);
    }
  }

  function retarget(from, to) {
    const prefix = from + '/';
    for (const p of panes) for (const t of p.tabs) {
      if (t.path === from) t.path = to;
      else if (t.path.startsWith(prefix)) t.path = to + '/' + t.path.slice(prefix.length);
    }
    for (const p of panes) { renderTabs(p); if (p.active?.kind === 'note') p.titleEl.value = noteName(p.active.path); }
    persist();
  }
  function closeTabsUnder(path) {
    for (const p of [...panes]) for (const t of [...p.tabs]) if (t.path === path || t.path.startsWith(path + '/')) { t.dirty = false; clearTimeout(t.timer); closeTab(p, t); }
  }

  async function renameEntry(path, isDir) {
    const cur = isDir ? baseName(path) : noteName(path);
    const name = await askText({ title: isDir ? 'Rename folder' : 'Rename note', value: cur, confirmLabel: 'Rename' });
    if (!name) return;
    const base = cleanName(name);
    if (!base || base === cur) return;
    const ext = isDir ? '' : isMd(path) ? '.md' : '.' + extOf(path);
    await renamePath(path, joinPath(dirOf(path), base + ext));
  }

  async function moveEntry(from, toDir) {
    if (dirOf(from) === toDir || toDir === from || toDir.startsWith(from + '/')) return;
    await renamePath(from, joinPath(toDir, baseName(from)));
    if (toDir) S.expanded.add(toDir); renderFiles();
  }

  async function deleteEntry(path, isDir) {
    const ok = await confirmBox({
      title: isDir ? 'Delete this folder?' : 'Delete this note?',
      message: `"${isDir ? baseName(path) : noteName(path)}" will be moved to the vault's .burrow/trash folder, so you can still get it back from Explorer.`,
      confirmLabel: 'Delete', danger: true,
    });
    if (!ok) return;
    try {
      await flushAll();
      for (const p of [...panes]) for (const t of [...p.tabs]) if (t.path === path || t.path.startsWith(path + '/')) { t.dirty = false; closeTab(p, t); }
      await store.trash(path);
      renderFiles(); renderRight();
    } catch (e) { toast(String(e), 'err'); }
  }

  function reloadOpen(path) {
    for (const p of panes) for (const t of p.tabs) {
      if (t.path !== path || t.kind !== 'note' || t.dirty || t.collab) continue;
      const text = store.notes.get(path)?.text ?? '';
      if (p.active === t && p.view) {
        if (p.view.state.doc.toString() === text) continue;
        p.suppress = true;
        const sel = clampN(p.view.state.selection.main.head, 0, text.length);
        p.view.dispatch({ changes: { from: 0, to: p.view.state.doc.length, insert: text }, selection: { anchor: sel } });
        p.suppress = false;
      } else t.state = null;
    }
  }

  async function openLink(target, heading) {
    const cur = activePane?.active;
    if (!target && heading && cur?.kind === 'note') { return jumpTo(activePane, { heading }); }
    const path = store.resolve(target);
    if (path) return openPath(path, { heading });
    const name = cleanName(target);
    if (!name) return;
    try {
      const p = store.uniqueName('', name);
      await store.createNote(p, '');
      renderFiles();
      await openPath(p);
      toast(`Created "${noteName(p)}"`);
    } catch (e) { toast(String(e), 'err'); }
  }

  // ================================================================ left sidebar
  function renderFiles() {
    const host = $('#v-files');
    if (!host || !S.ready) return;
    const kids = new Map();
    for (const e of store.entries) { const d = dirOf(e.path); (kids.get(d) || kids.set(d, []).get(d)).push(e); }
    const cur = activePane?.active?.path;
    const pend = sync.enabled ? sync.pendingPaths() : new Set();
    const out = [];
    const walk = (dir, depth) => {
      const list = (kids.get(dir) || []).sort((a, b) => (a.is_dir === b.is_dir ? baseName(a.path).localeCompare(baseName(b.path), undefined, { sensitivity: 'base' }) : a.is_dir ? -1 : 1));
      for (const e of list) {
        const open = S.expanded.has(e.path);
        const name = e.is_dir ? baseName(e.path) : isMd(e.path) ? noteName(e.path) : baseName(e.path);
        out.push(`<div class="ti${e.is_dir ? ' dir' : ''}${pend.has(e.path) ? ' pend' : ''}${e.path === cur ? ' on' : ''}${!e.is_dir && !isMd(e.path) ? ' att' : ''}" role="treeitem" ${e.is_dir ? `aria-expanded="${open}"` : ''} data-path="${esc(e.path)}" data-dir="${e.is_dir}" draggable="true" style="--d:${depth}" tabindex="-1">
          <span class="chev">${e.is_dir ? (open ? '\u25BE' : '\u25B8') : ''}</span><span class="tn">${esc(name)}</span></div>`);
        if (e.is_dir && open) walk(e.path, depth + 1);
      }
    };
    walk('', 0);
    host.innerHTML = out.join('') || '<div class="v-hint">This vault is empty. Create a note with the button above.</div>';
  }

  const files = $('#v-files');
  files.addEventListener('click', (e) => {
    const it = e.target.closest('.ti'); if (!it) return;
    const path = it.dataset.path;
    if (it.dataset.dir === 'true') { S.expanded.has(path) ? S.expanded.delete(path) : S.expanded.add(path); renderFiles(); persist(); }
    else openPath(path);
  });
  files.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const it = e.target.closest('.ti');
    const path = it?.dataset.path || '', isDir = it ? it.dataset.dir === 'true' : true;
    const dir = it ? (isDir ? path : dirOf(path)) : '';
    const items = [{ label: 'New note', action: () => newNote(dir) }, { label: 'New folder', action: () => newFolder(dir) }];
    if (it) items.push('-', { label: 'Rename', action: () => renameEntry(path, isDir) },
      { label: 'Reveal in Explorer', action: () => api.reveal(store.root, path) },
      { label: 'Delete', danger: true, action: () => deleteEntry(path, isDir) });
    contextMenu(e.clientX, e.clientY, items);
  });
  files.addEventListener('dragstart', (e) => {
    const it = e.target.closest('.ti'); if (!it) return;
    dragPath = it.dataset.path;
    e.dataTransfer.setData('application/x-burrow-path', dragPath);
    const isDir = it.dataset.dir === 'true';
    const link = isDir ? '' : isMd(dragPath) ? `[[${noteName(dragPath)}]]` : IMAGE_EXT.includes(extOf(dragPath)) ? `![[${baseName(dragPath)}]]` : `[[${baseName(dragPath)}]]`;
    if (link) e.dataTransfer.setData('text/plain', link);   // dropping on a note inserts the link
    e.dataTransfer.effectAllowed = 'copyMove';
  });
  files.addEventListener('dragover', (e) => { if (!dragPath && !e.dataTransfer?.types?.includes('Files')) return; e.preventDefault(); files.querySelectorAll('.drop').forEach((n) => n.classList.remove('drop')); const it = e.target.closest('.ti[data-dir="true"]'); (it || files).classList.add('drop'); });
  files.addEventListener('dragleave', (e) => { if (e.target === files) files.classList.remove('drop'); });
  async function importFiles(dir, list) {
    let n = 0;
    for (const f of list) { try { await store.importFile(dir, f); n++; } catch (err) { toast(`Could not add ${f.name}: ${err}`, 'err'); } }
    if (dir) S.expanded.add(dir);
    renderFiles(); persist();
    if (n) toast(`Added ${n} file${n > 1 ? 's' : ''}`);
  }
  files.addEventListener('drop', async (e) => {
    const os = [...(e.dataTransfer?.files || [])];
    if (!dragPath && os.length) {
      e.preventDefault();
      files.querySelectorAll('.drop').forEach((n) => n.classList.remove('drop')); files.classList.remove('drop');
      const hit = e.target.closest('.ti');
      await importFiles(hit ? (hit.dataset.dir === 'true' ? hit.dataset.path : dirOf(hit.dataset.path)) : '', os);
      return;
    }
    if (!dragPath) return; e.preventDefault();
    files.querySelectorAll('.drop').forEach((n) => n.classList.remove('drop')); files.classList.remove('drop');
    const it = e.target.closest('.ti'); const from = dragPath; dragPath = null;
    const toDir = it ? (it.dataset.dir === 'true' ? it.dataset.path : dirOf(it.dataset.path)) : '';
    await moveEntry(from, toDir);
  });
  files.addEventListener('dragend', () => { dragPath = null; });

  el.querySelectorAll('[data-lt]').forEach((b) => b.addEventListener('click', () => setLeftTab(b.dataset.lt)));
  function setLeftTab(t) {
    S.leftTab = t;
    el.querySelectorAll('[data-lt]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.lt === t)));
    $('#v-files').hidden = t !== 'files'; $('#v-search').hidden = t !== 'search';
    $('.v-ltools').hidden = t !== 'files';
    persist();
  }
  el.querySelectorAll('.v-ltools [data-act]').forEach((b) => b.addEventListener('click', () => {
    const a = b.dataset.act;
    if (a === 'new-note') newNote(); else if (a === 'new-folder') newFolder(); else if (a === 'collapse') { S.expanded.clear(); renderFiles(); persist(); }
  }));

  // ---------------------------------------------------------------- search
  const qInput = $('.v-q');
  function showSearch(q = '') { if (!S.left) toggleLeft(); setLeftTab('search'); qInput.value = q; runSearch(); qInput.focus(); }
  let sTimer = null;
  qInput.addEventListener('input', () => { clearTimeout(sTimer); sTimer = setTimeout(runSearch, 150); });
  qInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') { qInput.value = ''; runSearch(); } });
  function runSearch() {
    const q = qInput.value.trim();
    const out = $('.v-results');
    if (!q) { out.innerHTML = '<div class="v-hint">Search note names and text. Start with # to find a tag.</div>'; return; }
    let hits = [];
    if (q.startsWith('#')) {
      const tag = q.slice(1).toLowerCase();
      for (const n of store.notes.values()) if ([...n.tags].some((t) => t.toLowerCase() === tag || t.toLowerCase().startsWith(tag + '/'))) hits.push({ n, snips: [] });
    } else {
      const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
      for (const n of store.notes.values()) {
        const low = n.text.toLowerCase(), nm = noteName(n.path).toLowerCase();
        if (!terms.every((t) => low.includes(t) || nm.includes(t))) continue;
        const snips = [];
        const first = terms[0];
        let from = 0;
        while (snips.length < 3) {
          const i = low.indexOf(first, from); if (i < 0) break;
          const ls = n.text.lastIndexOf('\n', i - 1) + 1; let le = n.text.indexOf('\n', i); if (le < 0) le = n.text.length;
          snips.push({ at: i, text: n.text.slice(Math.max(ls, i - 40), Math.min(le, i + 90)) });
          from = le + 1;
        }
        hits.push({ n, snips });
      }
    }
    hits = hits.slice(0, 80);
    const re = q.startsWith('#') ? null : new RegExp(q.split(/\s+/).filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
    out.innerHTML = hits.length ? hits.map(({ n, snips }) => `<div class="sr"><button class="sr-t" data-open="${esc(n.path)}">${esc(noteName(n.path))}</button>${snips.map((s) => `<button class="sr-s" data-open="${esc(n.path)}" data-at="${s.at}">${esc(s.text).replace(re, (m) => `<mark>${m}</mark>`)}</button>`).join('')}</div>`).join('')
      : '<div class="v-hint">Nothing found.</div>';
  }
  $('.v-results').addEventListener('click', (e) => {
    const b = e.target.closest('[data-open]'); if (!b) return;
    openPath(b.dataset.open, b.dataset.at ? { at: Number(b.dataset.at) } : {});
  });

  // ================================================================ right sidebar
  el.querySelectorAll('[data-rt]').forEach((b) => b.addEventListener('click', () => setRightTab(b.dataset.rt)));
  function setRightTab(t) {
    S.rightTab = t;
    el.querySelectorAll('[data-rt]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.rt === t)));
    renderRight(); persist();
  }
  function lineAt(text, i) { const s = text.lastIndexOf('\n', i - 1) + 1; let e = text.indexOf('\n', i); if (e < 0) e = text.length; return text.slice(s, e).trim().slice(0, 140); }
  function renderRight() {
    if (!S.ready) return;
    const host = $('.v-rbody');
    const tab = activePane?.active;
    const note = tab?.kind === 'note' ? store.notes.get(tab.path) : null;
    if (S.rightTab === 'tags') {
      const tags = store.allTags();
      host.innerHTML = tags.length ? tags.map(([t, c]) => `<button class="tagrow" data-tag="${esc(t)}"><span>#${esc(t)}</span><em>${c}</em></button>`).join('') : '<div class="v-hint">No tags yet. Write #idea in any note.</div>';
    } else if (!note) {
      host.innerHTML = '<div class="v-hint">Open a note to see its details.</div>';
    } else if (S.rightTab === 'outline') {
      host.innerHTML = note.headings.length ? note.headings.map((h) => `<button class="ol" data-at="${h.index}" style="--l:${h.level - 1}">${esc(h.text)}</button>`).join('') : '<div class="v-hint">This note has no headings. Start a line with # to add one.</div>';
    } else {
      const bl = store.backlinks(tab.path);
      const out = [], seen = new Set();
      for (const l of note.links) { const k = l.target.toLowerCase(); if (!l.target || seen.has(k)) continue; seen.add(k); out.push(l); }
      host.innerHTML = `<h4>Linked to this note <em>${bl.length}</em></h4>` +
        (bl.length ? bl.map((b) => `<div class="bl"><button class="bl-t" data-open="${esc(b.path)}">${esc(noteName(b.path))}</button>${b.hits.slice(0, 2).map((h) => `<button class="bl-s" data-open="${esc(b.path)}" data-at="${h.index}">${esc(lineAt(store.notes.get(b.path).text, h.index))}</button>`).join('')}</div>`).join('') : '<div class="v-hint">No other note links here yet.</div>') +
        `<h4>Links from this note <em>${out.length}</em></h4>` +
        (out.length ? out.map((l) => `<button class="ol-link${store.resolve(l.target) ? '' : ' un'}" data-link="${esc(l.target)}">${esc(l.target)}${store.resolve(l.target) ? '' : ' <small>not created</small>'}</button>`).join('') : '<div class="v-hint">This note does not link to others.</div>');
    }
  }
  $('.v-rbody').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tag) showSearch('#' + b.dataset.tag);
    else if (b.dataset.link !== undefined) openLink(b.dataset.link, '');
    else if (b.dataset.open) openPath(b.dataset.open, b.dataset.at ? { at: Number(b.dataset.at) } : {});
    else if (b.dataset.at !== undefined && activePane?.view) jumpTo(activePane, { at: Number(b.dataset.at) }), activePane.view.focus();
  });

  // ================================================================ status bar
  function renderStatus() {
    const tab = activePane?.active;
    const modeBtn = $('#st-mode');
    modeBtn.textContent = S.mode === 'live' ? 'Live preview' : 'Source';
    if (tab?.kind === 'note' && activePane.view) {
      const text = activePane.view.state.doc.toString();
      const words = (text.match(/\S+/g) || []).length;
      $('#st-count').textContent = `${words} word${words === 1 ? '' : 's'}, ${text.length} characters`;
      const bl = store.backlinks(tab.path).length;
      $('#st-links').textContent = `${bl} backlink${bl === 1 ? '' : 's'}`;
    } else { $('#st-count').textContent = ''; $('#st-links').textContent = ''; $('#st-save').textContent = ''; }
  }
  $('#st-mode').addEventListener('click', toggleMode);
  $('#tg-left').addEventListener('click', () => toggleLeft());
  $('#tg-right').addEventListener('click', () => toggleRight());
  function toggleMode() {
    S.mode = S.mode === 'live' ? 'source' : 'live';
    localStorage.setItem('burrow.vault.mode', S.mode);
    for (const p of panes) if (p.view && p.active?.kind === 'note') setMode(p.view, S.mode);
    renderStatus();
  }

  function toggleLeft() { S.left = !S.left; el.classList.toggle('no-left', !S.left); persist(); }
  function toggleRight() { S.right = !S.right; el.classList.toggle('no-right', !S.right); persist(); }

  // ================================================================ history
  async function showHistory() {
    const p = activePane; const tab = p?.active;
    if (!tab || tab.kind !== 'note') return;
    await saveNow(p, tab);
    const items = await api.historyList(store.root, tab.path).catch(() => []);
    const o = document.createElement('div'); o.className = 'ov';
    o.innerHTML = `<div class="dlg wide" role="dialog" aria-label="Version history"><h3>Version history: ${esc(noteName(tab.path))}</h3>
      ${items.length ? `<div class="hist"><div class="hl" role="listbox"></div><pre class="hp" tabindex="0"></pre></div>` : '<p class="dn">No earlier versions yet. Burrow keeps a version of the previous text whenever you save, at most every 5 minutes.</p>'}
      <div class="dbtns"><button class="btn" data-x>Close</button>${items.length ? '<button class="btn primary" data-restore disabled>Restore this version</button>' : ''}</div></div>`;
    document.getElementById('window').appendChild(o);
    const close = () => o.remove();
    o.querySelector('[data-x]').onclick = close;
    o.addEventListener('mousedown', (e) => { if (e.target === o) close(); });
    o.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    if (!items.length) return;
    const hl = o.querySelector('.hl'), hp = o.querySelector('.hp'), rb = o.querySelector('[data-restore]');
    hl.innerHTML = items.map((it) => `<button role="option" data-id="${it.id}">${esc(new Date(it.id).toLocaleString())}<em>${it.size} B</em></button>`).join('');
    let chosen = null, chosenText = '';
    hl.addEventListener('click', async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      hl.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      chosen = Number(b.dataset.id);
      chosenText = await api.historyRead(store.root, tab.path, chosen).catch((err) => `Could not read this version: ${err}`);
      hp.textContent = chosenText; rb.disabled = false;
    });
    rb.onclick = async () => {
      const cur = tabText(p, tab);
      await api.historySave(store.root, tab.path, cur).catch(() => {});
      store.lastSnap.set(tab.path, Date.now());
      p.suppress = false;
      p.view.dispatch({ changes: { from: 0, to: p.view.state.doc.length, insert: chosenText } });
      close(); toast('Restored. The version you replaced is in the history too.');
    };
    hl.querySelector('button')?.click();
  }

  // ================================================================ switcher / palette / settings
  function quickSwitcher() {
    pickList({
      placeholder: 'Find or create a note',
      items: (q) => {
        const rows = store.noteList().map((n) => ({ n, s: Math.max(fuzzy(q, noteName(n.path)), fuzzy(q, n.path) - 20) })).filter((r) => r.s >= 0).sort((a, b) => b.s - a.s).slice(0, 40)
          .map((r) => ({ label: noteName(r.n.path), detail: dirOf(r.n.path), path: r.n.path }));
        if (q && !store.resolve(q)) rows.push({ label: `Create "${cleanName(q)}"`, create: q });
        return rows;
      },
      onChoose: (it) => (it.create ? openLink(it.create, '') : openPath(it.path)),
    });
  }

  function commands() {
    const view = () => activePane?.view;
    const hasNote = () => activePane?.active?.kind === 'note';
    return [
      { name: 'New note', hint: 'Ctrl+N', run: () => newNote() },
      { name: 'New folder', run: () => newFolder() },
      { name: "Open today's note", run: async () => { try { openPath(await ensureDaily()); } catch (e) { toast(String(e), 'err'); } } },
      { name: 'Pin note to a date on the calendar\u2026', run: async () => {
        if (!hasNote()) return;
        const k = await askText({ title: 'Pin to a date', value: dateKey(new Date()), confirmLabel: 'Pin', note: 'Use YYYY-MM-DD. The note then shows on that day of the calendar.' });
        if (k && /^\d{4}-\d{2}-\d{2}$/.test(k)) await pinNoteToDate(activePane.active.path, k); else if (k) toast('Please use the form YYYY-MM-DD', 'err');
      } },
      { name: 'Nudge my partner about this paragraph\u2026', run: async () => {
        if (!hasNote() || !view()) return;
        if (!sync.enabled || !sync.partner) { toast('Connect to your partner first', 'err'); return; }
        const doc = view().state.doc, head = view().state.selection.main.head;
        let a = doc.lineAt(head).number, b = a;
        while (a > 1 && doc.line(a - 1).text.trim()) a--;
        while (b < doc.lines && doc.line(b + 1).text.trim()) b++;
        const from = doc.line(a).from, to = doc.line(b).to;
        const msg = await askText({ title: `Nudge ${sync.partner.name}`, value: 'Take a look at this', confirmLabel: 'Send nudge', note: 'Their pet will point at this paragraph, and clicking it opens the note right here.' });
        if (!msg) return;
        sync.pet.sendNudge({ kind: 'note', text: msg, ref: { type: 'note', path: activePane.active.path, at: from, len: Math.min(to - from, 600), snippet: doc.sliceString(from, Math.min(to, from + 120)) } });
        toast('Nudge sent');
      } },
      { name: 'Remove the pinned date from this note', run: () => { if (hasNote()) pinNoteToDate(activePane.active.path, ''); } },
      { name: 'Open quick switcher', hint: 'Ctrl+O', run: quickSwitcher },
      { name: 'Search in vault', hint: 'Ctrl+Shift+F', run: () => showSearch(qInput.value) },
      { name: 'Switch between live preview and source', hint: 'Ctrl+E', run: toggleMode },
      { name: 'Split pane to the right', hint: 'Ctrl+\\', run: splitRight },
      { name: 'Close tab', hint: 'Ctrl+W', run: closeActiveTab },
      { name: 'Open graph view', run: openGraph },
      { name: 'Show version history', run: showHistory },
      { name: 'Rename note', hint: 'F2', run: () => { if (hasNote()) { activePane.titleEl.focus(); activePane.titleEl.select(); } } },
      { name: 'Delete note', run: () => { if (hasNote()) deleteEntry(activePane.active.path, false); } },
      { name: 'Reveal note in Explorer', run: () => { if (hasNote()) api.reveal(store.root, activePane.active.path); } },
      { name: 'Toggle left sidebar', run: toggleLeft },
      { name: 'Toggle right sidebar', run: toggleRight },
      { name: 'Show backlinks', run: () => { if (!S.right) toggleRight(); setRightTab('backlinks'); } },
      { name: 'Show outline', run: () => { if (!S.right) toggleRight(); setRightTab('outline'); } },
      { name: 'Show tags', run: () => { if (!S.right) toggleRight(); setRightTab('tags'); } },
      { name: 'Bold', hint: 'Ctrl+B', run: () => view() && toggleBold(view()) },
      { name: 'Italic', hint: 'Ctrl+I', run: () => view() && toggleItalic(view()) },
      { name: 'Toggle checklist item', hint: 'Ctrl+Enter', run: () => view() && toggleTask(view()) },
      { name: 'Reload vault from disk', run: reloadFromDisk },
      { name: 'Open vault folder in Explorer', run: () => api.openPath(store.root, '') },
      { name: 'Change vault folder', run: changeVault },
    ];
  }
  function commandPalette() {
    pickList({
      placeholder: 'Type a command',
      items: (q) => commands().map((c) => ({ label: c.name, hint: c.hint, run: c.run, s: fuzzy(q, c.name) })).filter((c) => c.s >= 0).sort((a, b) => b.s - a.s),
      onChoose: (c) => c.run(),
    });
  }

  async function changeVault() {
    const path = await askText({ title: 'Vault folder', value: store.root, confirmLabel: 'Open vault', note: 'Paste the full path of a folder. It is created if it does not exist. Your existing notes stay where they are.' });
    if (!path || path === store.root) return;
    await loadVault(path);
  }
  async function reloadFromDisk() {
    await flushAll();
    const changed = await store.refresh();
    changed.forEach(reloadOpen);
    await Promise.all(changed.map((p) => sync.externalEdit(p)));
    for (const p of panes) for (const t of [...p.tabs]) if (t.kind !== 'graph' && !store.entries.some((e) => e.path === t.path)) { t.dirty = false; closeTab(p, t); }
    renderFiles(); renderRight(); renderStatus();
  }

  // ================================================================ keyboard
  document.addEventListener('keydown', (e) => {
    if (!el.isConnected || !el.offsetParent || document.querySelector('#window .ov')) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    let handled = true;
    if (mod && !e.shiftKey && k === 'n') newNote();
    else if (mod && !e.shiftKey && k === 'o') quickSwitcher();
    else if (mod && !e.shiftKey && k === 'p') commandPalette();
    else if (mod && !e.shiftKey && k === 'e') toggleMode();
    else if (mod && !e.shiftKey && k === 'w') closeActiveTab();
    else if (mod && e.key === '\\') splitRight();
    else if (mod && e.shiftKey && k === 'f') showSearch(qInput.value);
    else if (e.key === 'F2') { if (activePane?.active?.kind === 'note') { activePane.titleEl.focus(); activePane.titleEl.select(); } else handled = false; }
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  // ================================================================ workspace persistence
  let pTimer = null;
  function persist() {
    if (!S.ready) return;
    clearTimeout(pTimer);
    pTimer = setTimeout(() => {
      const ws = {
        panes: panes.map((p) => ({ tabs: p.tabs.map((t) => (t.kind === 'graph' ? 'graph' : t.path)), active: p.active ? (p.active.kind === 'graph' ? 'graph' : p.active.path) : null })),
        activePane: panes.indexOf(activePane), left: S.left, right: S.right, leftTab: S.leftTab, rightTab: S.rightTab, expanded: [...S.expanded], root: store.root,
      };
      try { localStorage.setItem(WS_KEY, JSON.stringify(ws)); } catch {}
    }, 300);
  }

  function restoreWorkspace() {
    let ws = null;
    try { ws = JSON.parse(localStorage.getItem(WS_KEY) || 'null'); } catch {}
    if (ws && ws.root === store.root) {
      S.left = ws.left !== false; S.right = ws.right !== false; S.expanded = new Set(ws.expanded || []);
      el.classList.toggle('no-left', !S.left); el.classList.toggle('no-right', !S.right);
      setLeftTab(ws.leftTab || 'files'); S.rightTab = ws.rightTab || 'backlinks';
      el.querySelectorAll('[data-rt]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.rt === S.rightTab)));
      for (const pw of ws.panes || []) {
        const p = addPane();
        for (const path of pw.tabs) {
          if (path === 'graph') { p.tabs.push({ id: 't' + ++tabSeq, path: '', kind: 'graph', title: 'Graph view', dirty: false }); continue; }
          if (!store.entries.some((e) => e.path === path) || kindOf(path) === 'file') continue;
          p.tabs.push({ id: 't' + ++tabSeq, path, kind: kindOf(path), state: null, dirty: false });
        }
        const act = p.tabs.find((t) => (t.kind === 'graph' ? 'graph' : t.path) === pw.active) || p.tabs[p.tabs.length - 1];
        if (act) { p.active = act; renderTabs(p); renderPane(p, { noFocus: true }); } else renderPane(p);
      }
      activePane = panes[clampN(ws.activePane ?? 0, 0, panes.length - 1)] || panes[0];
    }
    if (!panes.length) addPane();
    panes.forEach((x) => x.el.classList.toggle('focus', x === activePane && panes.length > 1));
    if (!panes.some((p) => p.tabs.length)) {
      const w = store.resolve('Welcome');
      if (w) { activePane = panes[0]; openPath(w, { noFocus: true }); } else renderPane(panes[0]);
    }
    panes.filter((p) => !p.tabs.length).slice(1).forEach(removePane);
  }

  // ================================================================ lifecycle
  async function loadVault(root) {
    S.ready = false;
    await flushAll();
    panes.forEach((p) => { p.tabs.forEach((t) => { if (t.collab) sync.detach(t.path); }); p.altCleanup?.(); p.view?.destroy(); p.el.remove(); });
    panes = []; activePane = null;
    try {
      await store.init(root);
    } catch (e) {
      panesEl.innerHTML = `<div class="v-empty"><h2>Could not open the vault</h2><p>${esc(e)}</p><div class="btns"><button class="btn primary" id="v-choose">Choose a folder</button></div></div>`;
      $('#v-choose').onclick = changeVault;
      return;
    }
    panesEl.innerHTML = '';
    S.ready = true;
    renderFiles();
    await sync.attachVault();
    restoreWorkspace();
    renderRight(); renderStatus();
    $('#v-files').hidden = S.leftTab !== 'files';
  }

  store.on((kind, detail) => {
    if (kind === 'reset') { renderFiles(); for (const p of panes) if (p.view && p.active?.kind === 'note') p.view.dispatch({ effects: refreshEffect.of(null) }); }
    else if (kind === 'remote-rename') { retarget(detail.from, detail.to); renderFiles(); renderRight(); }
    else if (kind === 'remote-delete') { closeTabsUnder(detail.path); renderFiles(); renderRight(); }
    else if (kind === 'remote-text') { reloadOpen(detail); renderFiles(); renderRight(); renderStatus(); }
    else if (kind === 'remote-file') { renderFiles(); }
  });

  // ---------------------------------------------------------------- sharing status
  let pendTimer = null;
  function renderSync() {
    const btn = $('#st-sync');
    if (!sync.enabled) { btn.innerHTML = '<i class="sdot off"></i>Not shared'; btn.title = 'Connect this vault to share it'; return; }
    const st = sync.status, who = sync.partner;
    let label, cls;
    if (st === 'online') { cls = 'ok'; label = who ? `${who.name} is ${who.online ? 'online' : 'offline'}` : 'Waiting for your partner'; }
    else if (st === 'connecting') { cls = 'warn'; label = 'Connecting\u2026'; }
    else if (st === 'error') { cls = 'bad'; label = 'Sync problem'; }
    else { cls = 'warn'; label = 'Offline, changes are saved'; }
    btn.innerHTML = `<i class="sdot ${cls}"></i>${esc(label)}`;
    btn.title = sync.statusMsg || 'Open sharing settings';
  }
  $('#st-sync').addEventListener('click', () => opts.onConnect?.());
  sync.on((kind, detail) => {
    if (kind === 'pending' || kind === 'synced') { clearTimeout(pendTimer); pendTimer = setTimeout(renderFiles, 300); }
    if (kind === 'status' || kind === 'presence') { renderSync(); for (const p of panes) renderTabs(p); }
    else if (kind === 'config') {
      renderSync();
      for (const p of panes) if (p.active?.kind === 'note') { p.active.state = null; p.active.collab = false; renderPane(p, { noFocus: true }); }
    } else if (kind === 'conflict') { toast(`Two versions of "${noteName(detail.path)}" existed. Yours is kept as "${noteName(detail.copy)}".`); renderFiles(); }
    else if (kind === 'error') toast(String(detail), 'err');
    else if (kind === 'synced') {   // first sync finished: notes opened in the meantime can now be shared
      for (const p of panes) if (p.active?.kind === 'note' && !p.active.collab && !p.active.dirty) renderPane(p, { noFocus: true });
    }
  });
  renderSync();

  let focusBusy = false;
  async function onFocus() {
    if (!S.ready || !el.isConnected || !el.offsetParent || focusBusy) return;
    focusBusy = true;
    try { await reloadFromDisk(); } catch (e) { console.warn(e); } finally { focusBusy = false; }
  }
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', () => { if (S.ready) flushAll(); });

  async function start() {
    const root = store.constructor.savedRoot() || await api.defaultPath();
    await loadVault(root);
  }

  return {
    el, start, flush: flushAll,
    onShow() { panes.forEach((p) => p.view?.requestMeasure()); renderStatus(); },
    commandPalette, quickSwitcher, openPath,
  };
}
