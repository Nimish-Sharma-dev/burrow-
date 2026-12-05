import { EditorState, Compartment, Facet, StateEffect, StateField } from '@codemirror/state';
import {
  EditorView, Decoration, ViewPlugin, WidgetType, keymap, drawSelection, dropCursor,
  highlightActiveLine, placeholder,
} from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree, syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching } from '@codemirror/language';
import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { tags as t } from '@lezer/highlight';
import { yUndoManagerKeymap } from 'y-codemirror.next';
import { IMAGE_EXT, extOf, parseFrontmatter } from './store.js';

// Handlers are supplied once by the vault view (open links, resolve images, ...).
export const handlersFacet = Facet.define({ combine: (v) => v[0] || {} });
export const modeFacet = Facet.define({ combine: (v) => v[0] || 'live' });
export const modeCompartment = new Compartment();
export const refreshEffect = StateEffect.define();

const WIKI = /(!?)\[\[([^\[\]|#]*?)(?:#([^\[\]|]*))?(?:\|([^\[\]]*))?\]\]/g;
const TAG = /(^|[\s(])#([\p{L}\p{N}_\-/]+)/gu;

// ------------------------------------------------------------------ widgets
class Bullet extends WidgetType {
  toDOM() { const s = document.createElement('span'); s.className = 'cm-bullet'; s.textContent = '\u2022'; return s; }
  eq() { return true; }
}
class Hr extends WidgetType {
  toDOM() { const s = document.createElement('span'); s.className = 'cm-hr'; return s; }
  eq() { return true; }
}
class Checkbox extends WidgetType {
  constructor(checked, from, to) { super(); this.checked = checked; this.from = from; this.to = to; }
  eq(o) { return o.checked === this.checked && o.from === this.from; }
  toDOM(view) {
    const box = document.createElement('input');
    box.type = 'checkbox'; box.checked = this.checked; box.className = 'cm-task';
    box.setAttribute('aria-label', 'Task');
    box.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ changes: { from: this.from, to: this.to, insert: this.checked ? '[ ]' : '[x]' } });
    });
    return box;
  }
  ignoreEvent() { return false; }
}
class Img extends WidgetType {
  constructor(kind, ref, alt, width) { super(); this.kind = kind; this.ref = ref; this.alt = alt; this.width = width; }
  eq(o) { return o.kind === this.kind && o.ref === this.ref && o.width === this.width && o.alt === this.alt; }
  toDOM(view) {
    const wrap = document.createElement('span');
    wrap.className = 'cm-embed';
    const img = document.createElement('img');
    img.alt = this.alt || ''; img.draggable = false;
    if (this.width) img.style.width = this.width + 'px';
    wrap.appendChild(img);
    if (this.kind === 'web') img.src = this.ref;
    else {
      const h = view.state.facet(handlersFacet);
      Promise.resolve(h.imageUrl?.(this.ref)).then((u) => {
        if (u) img.src = u; else { wrap.className = 'cm-embed missing'; wrap.textContent = `Image not found: ${this.ref}`; }
      }).catch(() => { wrap.className = 'cm-embed missing'; wrap.textContent = `Could not load: ${this.ref}`; });
    }
    return wrap;
  }
}

// ------------------------------------------------------------------ live preview
const HIDE = Decoration.replace({});

function buildDecorations(view) {
  const state = view.state;
  const mode = state.facet(modeFacet);
  const h = state.facet(handlersFacet);
  const doc = state.doc;
  const sel = state.selection.ranges;
  const touches = (a, b) => sel.some((r) => r.from <= b && r.to >= a);
  const lineTouches = (pos) => { const l = doc.lineAt(pos); return touches(l.from, l.to); };
  const decos = [], atomic = [];
  const hide = (a, b) => { if (b > a) { const d = HIDE.range(a, b); decos.push(d); atomic.push(d); } };
  const lineDeco = (pos, cls) => decos.push(Decoration.line({ class: cls }).range(doc.lineAt(pos).from));
  const inCode = (pos) => {
    for (let n = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
      if (n.name === 'FencedCode' || n.name === 'InlineCode' || n.name === 'CodeBlock') return true;
    }
    return false;
  };

  if (mode === 'live') {
    for (const { from, to } of view.visibleRanges) {
      syntaxTree(state).iterate({
        from, to,
        enter(node) {
          const name = node.name;
          let m;
          if ((m = /^ATXHeading([1-6])$/.exec(name))) lineDeco(node.from, 'cm-h' + m[1]);
          else if (name === 'SetextHeading1' || name === 'SetextHeading2') lineDeco(node.from, 'cm-h' + name.slice(-1));
          else if (name === 'HeaderMark') {
            if (!lineTouches(node.from)) {
              const after = doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0;
              hide(node.from, node.to + after);
            }
          } else if (name === 'EmphasisMark' || name === 'StrikethroughMark') {
            const p = node.node.parent;
            if (p && !touches(p.from, p.to)) hide(node.from, node.to);
          } else if (name === 'InlineCode') {
            decos.push(Decoration.mark({ class: 'cm-inline-code' }).range(node.from, node.to));
          } else if (name === 'CodeMark') {
            const p = node.node.parent;
            if (p && p.name === 'InlineCode' && !touches(p.from, p.to)) hide(node.from, node.to);
          } else if (name === 'FencedCode') {
            const a = doc.lineAt(node.from).number, b = doc.lineAt(node.to).number;
            for (let n = a; n <= b; n++) {
              const cls = 'cm-codeblock' + (n === a ? ' cm-code-first' : '') + (n === b ? ' cm-code-last' : '');
              decos.push(Decoration.line({ class: cls }).range(doc.line(n).from));
            }
          } else if (name === 'Blockquote') {
            const a = doc.lineAt(node.from).number, b = doc.lineAt(node.to).number;
            for (let n = a; n <= b; n++) decos.push(Decoration.line({ class: 'cm-quote' }).range(doc.line(n).from));
          } else if (name === 'QuoteMark') {
            if (!lineTouches(node.from)) hide(node.from, node.to + (doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0));
          } else if (name === 'ListMark') {
            const li = node.node.parent;
            const text = doc.sliceString(node.from, node.to);
            const isTask = li && li.getChild('Task');
            if (!lineTouches(node.from)) {
              if (isTask) hide(node.from, node.to + 1);
              else if (/^[-*+]$/.test(text)) { const d = Decoration.replace({ widget: new Bullet() }).range(node.from, node.to); decos.push(d); atomic.push(d); }
            }
          } else if (name === 'TaskMarker') {
            const txt = doc.sliceString(node.from, node.to);
            const inside = sel.some((r) => r.to > node.from && r.from < node.to);
            if (!inside) {
              const d = Decoration.replace({ widget: new Checkbox(/x/i.test(txt), node.from, node.to) }).range(node.from, node.to);
              decos.push(d); atomic.push(d);
            }
          } else if (name === 'HorizontalRule') {
            if (!lineTouches(node.from)) { const d = Decoration.replace({ widget: new Hr() }).range(node.from, node.to); decos.push(d); atomic.push(d); }
          } else if (name === 'Link') {
            const n = node.node, marks = n.getChildren('LinkMark'), url = n.getChild('URL');
            if (marks.length >= 2) {
              const href = url ? doc.sliceString(url.from, url.to) : '';
              decos.push(Decoration.mark({ class: 'cm-md-link', attributes: { 'data-url': href } }).range(marks[0].to, marks[1].from));
              if (!touches(n.from, n.to)) { hide(marks[0].from, marks[0].to); hide(marks[1].from, n.to); }
            }
            return false;
          } else if (name === 'Image') {
            const n = node.node;
            if (!touches(n.from, n.to)) {
              const url = n.getChild('URL');
              const marks = n.getChildren('LinkMark');
              const ref = url ? doc.sliceString(url.from, url.to) : '';
              const alt = marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : '';
              if (ref) {
                const web = /^https?:\/\//i.test(ref);
                const d = Decoration.replace({ widget: new Img(web ? 'web' : 'vault', web ? ref : decodeURI(ref), alt) }).range(n.from, n.to);
                decos.push(d); atomic.push(d);
              }
            }
            return false;
          }
          return undefined;
        },
      });
    }
  }

  // [[wiki links]], ![[embeds]] and #tags are not in the Markdown grammar, so they are matched per line.
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = doc.lineAt(pos);
      const text = line.text;
      if (text.includes('[[') || text.includes('#')) {
        for (const m of text.matchAll(WIKI)) {
          const s = line.from + m.index, e = s + m[0].length;
          if (inCode(s)) continue;
          const embed = m[1] === '!', target = (m[2] || '').trim(), heading = m[3] || '', alias = m[4];
          const live = mode === 'live' && !touches(s, e);
          if (embed) {
            const ext = extOf(target);
            if (live && IMAGE_EXT.includes(ext)) {
              const size = alias && /^\d+$/.test(alias.trim()) ? Number(alias) : 0;
              const d = Decoration.replace({ widget: new Img('vault', target, target, size) }).range(s, e);
              decos.push(d); atomic.push(d);
              continue;
            }
          }
          const resolved = h.isResolved ? h.isResolved(target) : true;
          const cls = 'cm-wikilink' + (resolved ? '' : ' unresolved') + (live ? '' : ' src');
          const attrs = { 'data-target': target, 'data-heading': heading };
          if (!live) { decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(s, e)); continue; }
          const open = s + (embed ? 3 : 2), close = e - 2;
          if (alias !== undefined && alias !== '' && !(embed && /^\d+$/.test(alias.trim()))) {
            const aliasStart = e - 2 - alias.length;
            hide(s, aliasStart); decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(aliasStart, close)); hide(close, e);
          } else {
            hide(s, open); decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(open, close)); hide(close, e);
          }
        }
        for (const m of text.matchAll(TAG)) {
          const s = line.from + m.index + m[1].length;
          if (/^\d+$/.test(m[2]) || inCode(s)) continue;
          decos.push(Decoration.mark({ class: 'cm-tag', attributes: { 'data-tag': m[2] } }).range(s, s + m[2].length + 1));
        }
      }
      pos = line.to + 1;
    }
  }
  return { decos: Decoration.set(decos, true), atomic: Decoration.set(atomic, true) };
}

const livePlugin = ViewPlugin.fromClass(class {
  constructor(view) { ({ decos: this.decorations, atomic: this.atomic } = buildDecorations(view)); }
  update(u) {
    if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)
      || u.startState.facet(modeFacet) !== u.state.facet(modeFacet) || u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshEffect)))) {
      ({ decos: this.decorations, atomic: this.atomic } = buildDecorations(u.view));
    }
  }
}, {
  decorations: (v) => v.decorations,
  provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.atomic || Decoration.none),
});


// ------------------------------------------------------------------ tables as grids
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = []; let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; }
    else if (s[i] === '|') { cells.push(cur.trim()); cur = ''; }
    else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}
export function parseTable(src) {
  const lines = src.split('\n').filter((l) => l.trim());
  const head = splitRow(lines[0] || '');
  const aligns = splitRow(lines[1] || '').map((c) => (/^:-+:$/.test(c) ? 'center' : /^-+:$/.test(c) ? 'right' : /^:-+$/.test(c) ? 'left' : ''));
  const n = head.length;
  const rows = lines.slice(2).map(splitRow).map((r) => { r = r.slice(0, n); while (r.length < n) r.push(''); return r; });
  while (aligns.length < n) aligns.push('');
  return { head, aligns: aligns.slice(0, n), rows };
}
export function serializeTable(t) {
  const esc = (c) => String(c).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const row = (cells) => '| ' + cells.map(esc).join(' | ') + ' |';
  const d = t.aligns.map((a) => (a === 'center' ? ':---:' : a === 'right' ? '---:' : a === 'left' ? ':---' : '---'));
  return [row(t.head), '| ' + d.join(' | ') + ' |', ...t.rows.map(row)].join('\n');
}
const escHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function inlineHtml(text) {
  let h = escHtml(text);
  h = h.replace(/`([^`]+)`/g, '<code class="cm-inline-code">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/~~([^~]+)~~/g, '<s>$1</s>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/\[\[([^\]|#]*)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g, (m, a, hd, al) => `<span class="cm-wikilink" data-target="${a}" data-heading="${hd || ''}">${al || a}</span>`)
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<span class="cm-md-link" data-url="$2">$1</span>')
    .replace(/(^|\s)#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu, '$1<span class="cm-tag" data-tag="$2">#$2</span>');
  return h || '<br>';
}
let pendingCell = null;

function tableRangeAt(view, dom) {
  if (!dom.isConnected) return null;   // the grid was already replaced (its cell fires a last blur)
  const pos = view.posAtDOM(dom);
  for (let n = syntaxTree(view.state).resolveInner(pos, 1); n; n = n.parent) if (n.name === 'Table') return { from: n.from, to: n.to };
  return null;
}
function editTable(view, dom, fn, focus) {
  const r = tableRangeAt(view, dom); if (!r) return;
  dom.dataset.skipBlur = '1';   // the old cells are about to be removed; do not commit twice
  const t = parseTable(view.state.sliceDoc(r.from, r.to));
  const act = document.activeElement;   // keep text typed into a cell that has not lost focus yet
  if (act && dom.contains(act) && act.dataset.r !== undefined) {
    const cr = Number(act.dataset.r), cc = Number(act.dataset.c), val = act.textContent.replace(/\n/g, ' ').trim();
    if (cr < 0) t.head[cc] = val; else if (t.rows[cr]) t.rows[cr][cc] = val;
  }
  fn(t);
  pendingCell = focus || null;
  view.dispatch({ changes: { from: r.from, to: r.to, insert: serializeTable(t) } });
}

class TableWidget extends WidgetType {
  constructor(src) { super(); this.src = src; }
  eq(o) { return o.src === this.src; }
  toDOM(view) {
    const t = parseTable(this.src);
    const wrap = document.createElement('div');
    wrap.className = 'cm-table-wrap';
    const h = view.state.facet(handlersFacet);
    const tbl = document.createElement('table');
    const mk = (tag, text, r, c) => {
      const cell = document.createElement(tag);
      cell.contentEditable = 'plaintext-only';
      cell.spellcheck = false;
      cell.dataset.r = r; cell.dataset.c = c;
      if (t.aligns[c]) cell.style.textAlign = t.aligns[c];
      cell.innerHTML = inlineHtml(text);
      cell.dataset.raw = text;
      cell.addEventListener('focus', () => { cell.textContent = cell.dataset.raw; });
      cell.addEventListener('blur', () => {
        const val = cell.textContent.replace(/\n/g, ' ').trim();
        if (val === cell.dataset.raw) { cell.innerHTML = inlineHtml(val); return; }
        if (wrap.dataset.skipBlur) return;
        editTable(view, wrap, (tb) => { if (r < 0) tb.head[c] = val; else tb.rows[r][c] = val; });
      });
      cell.addEventListener('mousedown', (e) => {
        const link = e.target.closest?.('[data-target],[data-tag],[data-url]');
        if (link && document.activeElement !== cell) {
          e.preventDefault();
          if (link.dataset.target !== undefined) h.openLink?.(link.dataset.target, link.dataset.heading || '');
          else if (link.dataset.tag) h.openTag?.(link.dataset.tag);
          else if (link.dataset.url) h.openUrl?.(link.dataset.url);
        }
      });
      cell.addEventListener('keydown', (e) => {
        e.stopPropagation();   // keys typed in a cell belong to the cell, never to the note behind it
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
          e.preventDefault();
          const rg = document.createRange(); rg.selectNodeContents(cell);
          const sel = getSelection(); sel.removeAllRanges(); sel.addRange(rg);
          return;
        }
        const move = (dr, dc) => { e.preventDefault(); const val = cell.textContent.trim(); const target = { r: r + dr, c: c + dc };
          const rows = t.rows.length, cols = t.head.length;
          if (target.c >= cols) { target.c = 0; target.r++; } if (target.c < 0) { target.c = cols - 1; target.r--; }
          const grow = target.r >= rows;
          if (val !== cell.dataset.raw || grow) editTable(view, wrap, (tb) => { if (r < 0) tb.head[c] = val; else tb.rows[r][c] = val; if (grow) tb.rows.push(tb.head.map(() => '')); }, target);
          else wrap.querySelector(`[data-r="${target.r}"][data-c="${target.c}"]`)?.focus(); };
        if (e.key === 'Tab') move(0, e.shiftKey ? -1 : 1);
        else if (e.key === 'Enter') move(1, 0);
        else if (e.key === 'Escape') { cell.textContent = cell.dataset.raw; cell.blur(); view.focus(); }
      });
      return cell;
    };
    const thead = document.createElement('thead'), hr = document.createElement('tr');
    t.head.forEach((c, i) => {
      const th = mk('th', c, -1, i);
      hr.appendChild(th);
    });
    const ctl0 = document.createElement('th'); ctl0.className = 'ctl'; hr.appendChild(ctl0);
    thead.appendChild(hr); tbl.appendChild(thead);
    const tb = document.createElement('tbody');
    t.rows.forEach((row, r) => {
      const tr = document.createElement('tr');
      row.forEach((c, i) => tr.appendChild(mk('td', c, r, i)));
      const ctl = document.createElement('td'); ctl.className = 'ctl';
      const del = document.createElement('button'); del.type = 'button'; del.className = 'tbl-x'; del.textContent = '\u00D7'; del.title = 'Delete row'; del.setAttribute('aria-label', 'Delete row');
      del.addEventListener('mousedown', (e) => { e.preventDefault(); wrap.dataset.skipBlur = '1'; editTable(view, wrap, (tb2) => { tb2.rows.splice(r, 1); }); });
      ctl.appendChild(del); tr.appendChild(ctl); tb.appendChild(tr);
    });
    tbl.appendChild(tb); wrap.appendChild(tbl);

    const bar = document.createElement('div'); bar.className = 'tbl-bar';
    const btn = (label, title, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.title = title; b.addEventListener('mousedown', (e) => { e.preventDefault(); wrap.dataset.skipBlur = '1'; fn(); }); bar.appendChild(b); };
    btn('+ Row', 'Add a row', () => editTable(view, wrap, (x) => x.rows.push(x.head.map(() => '')), { r: t.rows.length, c: 0 }));
    btn('+ Column', 'Add a column', () => editTable(view, wrap, (x) => { x.head.push(''); x.aligns.push(''); x.rows.forEach((r) => r.push('')); }, { r: -1, c: t.head.length }));
    if (t.head.length > 1) btn('\u2212 Column', 'Delete the last column', () => editTable(view, wrap, (x) => { x.head.pop(); x.aligns.pop(); x.rows.forEach((r) => r.pop()); }));
    btn('Edit as text', 'Show the Markdown source', () => { const r = tableRangeAt(view, wrap); if (r) { view.dispatch({ selection: { anchor: r.from } }); view.focus(); } });
    wrap.appendChild(bar);

    if (pendingCell) {
      const want = pendingCell; pendingCell = null;
      requestAnimationFrame(() => { const el = wrap.querySelector(`[data-r="${want.r}"][data-c="${want.c}"]`); if (el) { el.focus(); const rg = document.createRange(); rg.selectNodeContents(el); rg.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(rg); } });
    }
    return wrap;
  }
  ignoreEvent() { return true; }
}

function buildTables(state) {
  if (state.facet(modeFacet) !== 'live') return Decoration.none;
  const out = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== 'Table') return undefined;
      const touched = state.selection.ranges.some((r) => r.from <= node.to && r.to >= node.from);
      if (!touched) out.push(Decoration.replace({ widget: new TableWidget(state.sliceDoc(node.from, node.to)), block: true }).range(node.from, node.to));
      return false;
    },
  });
  return Decoration.set(out, true);
}
const tableField = StateField.define({
  create: (state) => buildTables(state),
  update(deco, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state) || tr.startState.facet(modeFacet) !== tr.state.facet(modeFacet)) return buildTables(tr.state);
    return deco;
  },
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((v) => v.state.field(f))],
});

// ------------------------------------------------------------------ note properties (--- block)
class PropsWidget extends WidgetType {
  constructor(src) { super(); this.src = src; }
  eq(o) { return o.src === this.src; }
  toDOM(view) {
    const { fm } = parseFrontmatter(this.src + '\n');
    const wrap = document.createElement('div');
    wrap.className = 'cm-props'; wrap.tabIndex = 0;
    wrap.setAttribute('role', 'button'); wrap.setAttribute('aria-label', 'Note properties. Press Enter to edit.');
    const label = document.createElement('span'); label.className = 'pl'; label.textContent = 'Properties'; wrap.appendChild(label);
    for (const [k, v] of Object.entries(fm)) {
      const chip = document.createElement('span'); chip.className = 'pp';
      const kk = document.createElement('b'); kk.textContent = k;
      chip.append(kk, document.createTextNode(Array.isArray(v) ? v.join(', ') : String(v)));
      wrap.appendChild(chip);
    }
    const edit = () => { const pos = view.posAtDOM(wrap); view.dispatch({ selection: { anchor: Math.min(pos + 4, view.state.doc.length) } }); view.focus(); };
    wrap.addEventListener('mousedown', (e) => { e.preventDefault(); edit(); });
    wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); edit(); } });
    return wrap;
  }
  ignoreEvent() { return true; }
}
function buildFront(state) {
  if (state.facet(modeFacet) !== 'live') return Decoration.none;
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?=\r?\n|$)/.exec(state.doc.sliceString(0, Math.min(state.doc.length, 3000)));
  if (!m) return Decoration.none;
  const end = m[0].length;
  // A caret sitting at the very start (where notes open) does not count as editing the block.
  if (state.selection.ranges.some((r) => r.to > 0 && r.from <= end)) return Decoration.none;
  return Decoration.set([Decoration.replace({ widget: new PropsWidget(m[0]), block: true }).range(0, end)]);
}
const frontField = StateField.define({
  create: (state) => buildFront(state),
  update(deco, tr) { return tr.docChanged || tr.selection || tr.startState.facet(modeFacet) !== tr.state.facet(modeFacet) ? buildFront(tr.state) : deco; },
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((v) => v.state.field(f))],
});

// ------------------------------------------------------------------ styling
const highlight = HighlightStyle.define([
  { tag: t.heading, fontWeight: '700', color: 'var(--ink)' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--muted)' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: 'var(--muted)' },
  { tag: t.monospace, fontFamily: 'var(--mono)' },
  { tag: t.url, color: 'var(--muted)' },
  { tag: t.link, color: 'var(--accent)' },
  { tag: t.quote, color: 'var(--muted)' },
]);

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'transparent', color: 'var(--ink)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: "var(--read)", lineHeight: '1.7', overflow: 'auto' },
  '.cm-content': { maxWidth: '780px', margin: '0 auto', padding: '10px 44px 40vh', caretColor: 'var(--ink)' },
  '.cm-cursor': { borderLeftColor: 'var(--ink)' },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--accent) 30%, transparent) !important' },
  '.cm-h1': { fontSize: '1.9em', lineHeight: '1.3', paddingTop: '.35em' },
  '.cm-h2': { fontSize: '1.5em', lineHeight: '1.35', paddingTop: '.3em' },
  '.cm-h3': { fontSize: '1.25em', paddingTop: '.2em' },
  '.cm-h4': { fontSize: '1.1em' }, '.cm-h5': { fontSize: '1em' }, '.cm-h6': { fontSize: '1em', color: 'var(--muted)' },
  '.cm-inline-code': { fontFamily: 'var(--mono)', fontSize: '.9em', background: 'var(--panel-2)', borderRadius: '4px', padding: '1px 4px' },
  '.cm-codeblock': { fontFamily: 'var(--mono)', fontSize: '.9em', background: 'var(--panel-2)', padding: '0 12px !important' },
  '.cm-code-first': { borderTopLeftRadius: '8px', borderTopRightRadius: '8px', paddingTop: '4px !important' },
  '.cm-code-last': { borderBottomLeftRadius: '8px', borderBottomRightRadius: '8px', paddingBottom: '4px !important' },
  '.cm-quote': { borderLeft: '3px solid var(--honey)', paddingLeft: '14px !important', color: 'var(--muted)' },
  '.cm-bullet': { color: 'var(--muted)', display: 'inline-block', width: '1em' },
  '.cm-hr': { display: 'block', borderTop: '2px solid var(--line)', margin: '.7em 0', width: '100%' },
  '.cm-task': { margin: '0 6px 0 2px', verticalAlign: '-1px', accentColor: 'var(--accent)', width: '15px', height: '15px', cursor: 'pointer' },
  '.cm-md-link': { color: 'var(--accent)', textDecoration: 'underline', cursor: 'pointer' },
  '.cm-wikilink': { color: 'var(--accent)', textDecoration: 'underline', textDecorationColor: 'color-mix(in srgb, var(--accent) 45%, transparent)', cursor: 'pointer' },
  '.cm-wikilink.unresolved': { opacity: '.65', textDecorationStyle: 'dashed' },
  '.cm-wikilink.src': { textDecoration: 'none' },
  '.cm-tag': { color: 'var(--accent)', background: 'color-mix(in srgb, var(--accent) 14%, transparent)', borderRadius: '10px', padding: '0 6px', cursor: 'pointer' },
  '.cm-embed': { display: 'inline-block', maxWidth: '100%' },
  '.cm-embed img': { maxWidth: '100%', borderRadius: '6px', display: 'block' },
  '.cm-embed.missing': { color: 'var(--danger)', fontSize: '.85em', border: '1px dashed var(--line)', padding: '2px 8px', borderRadius: '6px' },
  '.cm-tooltip': { background: 'var(--panel)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: '8px', boxShadow: '0 8px 24px rgba(0,0,0,.25)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { background: 'var(--accent)', color: 'var(--accent-ink)' },
  '.cm-panels': { background: 'var(--panel)', color: 'var(--ink)', borderBottom: '1px solid var(--line)' },
  '.cm-panel input, .cm-panel button': { font: 'inherit', fontSize: '13px' },
  '.cm-searchMatch': { background: 'color-mix(in srgb, var(--honey) 40%, transparent)' },
  '.cm-placeholder': { color: 'var(--muted)' },
  '.cm-ySelectionInfo': { fontFamily: 'var(--read)', fontSize: '11px', padding: '1px 6px', borderRadius: '4px 4px 4px 0', color: '#fff', top: '-1.5em', opacity: '1' },
});

// ------------------------------------------------------------------ commands
function wrapSelection(mark) {
  return (view) => {
    const changes = view.state.changeByRange((r) => {
      const text = view.state.sliceDoc(r.from, r.to);
      const before = view.state.sliceDoc(r.from - mark.length, r.from), after = view.state.sliceDoc(r.to, r.to + mark.length);
      if (before === mark && after === mark) {
        return { changes: [{ from: r.from - mark.length, to: r.from }, { from: r.to, to: r.to + mark.length }], range: { anchor: r.from - mark.length, head: r.to - mark.length } };
      }
      return { changes: { from: r.from, to: r.to, insert: mark + text + mark }, range: { anchor: r.from + mark.length, head: r.to + mark.length } };
    });
    view.dispatch(changes, { userEvent: 'input' });
    return true;
  };
}
export const toggleBold = wrapSelection('**');
export const toggleItalic = wrapSelection('*');

export function toggleTask(view) {
  const changes = [];
  const seen = new Set();
  for (const r of view.state.selection.ranges) {
    for (let n = view.state.doc.lineAt(r.from).number; n <= view.state.doc.lineAt(r.to).number; n++) {
      if (seen.has(n)) continue; seen.add(n);
      const line = view.state.doc.line(n);
      const m = /^(\s*)(?:([-*+])\s+)?(\[[ xX]\]\s+)?/.exec(line.text);
      const indent = m[1].length;
      if (m[3]) changes.push({ from: line.from + indent, to: line.from + m[0].length, insert: '' });
      else if (m[2]) changes.push({ from: line.from + indent + 2, insert: '[ ] ' });
      else changes.push({ from: line.from + indent, insert: '- [ ] ' });
    }
  }
  view.dispatch({ changes });
  return true;
}

// ------------------------------------------------------------------ autocomplete
function wikiSource(ctx) {
  const m = ctx.matchBefore(/\[\[[^\]\[\n]*/);
  if (!m) return null;
  const h = ctx.state.facet(handlersFacet);
  const from = m.from + 2;
  return {
    from, filter: true,
    options: (h.noteChoices?.() || []).map((c) => ({
      label: c.name, detail: c.folder, type: 'text',
      apply: (view, _c, a, b) => {
        const after = view.state.sliceDoc(b, b + 2) === ']]';
        const insert = after ? c.name : c.name + ']]';
        view.dispatch({ changes: { from: a, to: b, insert }, selection: { anchor: a + insert.length + (after ? 2 : 0) } });
      },
    })),
  };
}
function tagSource(ctx) {
  const m = ctx.matchBefore(/(?:^|\s)#[\p{L}\p{N}_\-/]*/u);
  if (!m) return null;
  const hash = m.text.indexOf('#');
  const h = ctx.state.facet(handlersFacet);
  if (!ctx.explicit && m.text.length - hash < 2) return null;
  return { from: m.from + hash + 1, options: (h.tagChoices?.() || []).map((tg) => ({ label: tg, type: 'keyword' })) };
}

// ------------------------------------------------------------------ DOM events
const domEvents = EditorView.domEventHandlers({
  mousedown(e, view) {
    const el = e.target.closest?.('[data-target],[data-tag],[data-url]');
    if (!el) return false;
    const h = view.state.facet(handlersFacet);
    const live = view.state.facet(modeFacet) === 'live';
    const wants = e.ctrlKey || e.metaKey || (live && !el.classList.contains('src'));
    if (!wants || e.button !== 0) return false;
    e.preventDefault();
    if (el.dataset.target !== undefined) h.openLink?.(el.dataset.target, el.dataset.heading || '');
    else if (el.dataset.tag) h.openTag?.(el.dataset.tag);
    else if (el.dataset.url) h.openUrl?.(el.dataset.url);
    return true;
  },
  paste(e, view) {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return false;
    e.preventDefault();
    view.state.facet(handlersFacet).insertFiles?.(view, files);
    return true;
  },
  dragover(e) {
    if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); return true; }
    return false;
  },
  drop(e, view) {
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return false;
    e.preventDefault();
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    view.state.facet(handlersFacet).insertFiles?.(view, files, pos ?? undefined);
    return true;
  },
});

// ------------------------------------------------------------------ public
export function makeState(doc, { handlers, mode, onDocChange, collab = null }) {
  return EditorState.create({
    doc,
    extensions: [
      handlersFacet.of(handlers),
      modeCompartment.of(modeFacet.of(mode)),
      ...(collab ? collab : [history()]), tableField, frontField, drawSelection(), dropCursor(), indentOnInput(), bracketMatching(), closeBrackets(),
      highlightActiveLine(), highlightSelectionMatches(),
      markdown({ base: markdownLanguage }),
      syntaxHighlighting(highlight),
      livePlugin,
      autocompletion({ override: [wikiSource, tagSource], icons: false }),
      keymap.of([
        { key: 'Mod-b', run: toggleBold }, { key: 'Mod-i', run: toggleItalic }, { key: 'Mod-Enter', run: toggleTask },
        ...closeBracketsKeymap, ...completionKeymap, ...(collab ? yUndoManagerKeymap : historyKeymap), ...searchKeymap, indentWithTab, ...defaultKeymap,
      ]),
      EditorView.lineWrapping, theme, domEvents,
      placeholder('Start writing. Type [[ to link to a note.'),
      EditorView.updateListener.of((u) => { if (u.docChanged) onDocChange?.(u); }),
    ],
  });
}

export function setMode(view, mode) {
  view.dispatch({ effects: modeCompartment.reconfigure(modeFacet.of(mode)) });
}
