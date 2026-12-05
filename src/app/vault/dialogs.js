// Small UI helpers: modal text prompt, confirm, toast, context menu, filterable list (switcher/palette).
const host = () => document.getElementById('window');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export { esc };

function overlay(cls = '') {
  const o = document.createElement('div');
  o.className = 'ov ' + cls;
  host().appendChild(o);
  return o;
}

export function askText({ title, value = '', placeholder = '', confirmLabel = 'OK', note = '' }) {
  return new Promise((resolve) => {
    const o = overlay();
    o.innerHTML = `<form class="dlg" role="dialog" aria-label="${esc(title)}">
      <h3>${esc(title)}</h3>${note ? `<p class="dn">${esc(note)}</p>` : ''}
      <input type="text" value="${esc(value)}" placeholder="${esc(placeholder)}" spellcheck="false">
      <div class="dbtns"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary">${esc(confirmLabel)}</button></div></form>`;
    const input = o.querySelector('input');
    input.focus(); input.select();
    const done = (v) => { o.remove(); resolve(v); };
    o.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); done(input.value.trim() || null); });
    o.querySelector('[data-x]').addEventListener('click', () => done(null));
    o.addEventListener('mousedown', (e) => { if (e.target === o) done(null); });
    o.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } });
  });
}

export function confirmBox({ title, message = '', confirmLabel = 'OK', danger = false }) {
  return new Promise((resolve) => {
    const o = overlay();
    o.innerHTML = `<div class="dlg" role="alertdialog" aria-label="${esc(title)}"><h3>${esc(title)}</h3><p class="dn">${esc(message)}</p>
      <div class="dbtns"><button class="btn" data-x>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(confirmLabel)}</button></div></div>`;
    const done = (v) => { o.remove(); resolve(v); };
    o.querySelector('[data-ok]').focus();
    o.querySelector('[data-ok]').addEventListener('click', () => done(true));
    o.querySelector('[data-x]').addEventListener('click', () => done(false));
    o.addEventListener('mousedown', (e) => { if (e.target === o) done(false); });
    o.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } });
  });
}

let toastTimer = null;
export function toast(message, kind = '') {
  let t = host().querySelector('.toast');
  if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); host().appendChild(t); }
  t.textContent = message; t.className = 'toast show ' + kind;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

export function contextMenu(x, y, items) {
  document.querySelectorAll('.ctx').forEach((n) => n.remove());
  const m = document.createElement('div');
  m.className = 'ctx'; m.setAttribute('role', 'menu');
  for (const it of items) {
    if (it === '-') { m.appendChild(Object.assign(document.createElement('hr'))); continue; }
    const b = document.createElement('button');
    b.textContent = it.label; b.setAttribute('role', 'menuitem');
    if (it.danger) b.className = 'danger';
    b.addEventListener('click', () => { m.remove(); it.action(); });
    m.appendChild(b);
  }
  host().appendChild(m);
  const hr = host().getBoundingClientRect();
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(4, Math.min(x - hr.left, hr.width - w - 4)) + 'px';
  m.style.top = Math.max(4, Math.min(y - hr.top, hr.height - h - 4)) + 'px';
  const off = (e) => { if (!m.contains(e.target)) { m.remove(); window.removeEventListener('mousedown', off, true); } };
  setTimeout(() => window.addEventListener('mousedown', off, true), 0);
  window.addEventListener('keydown', function esc2(e) { if (e.key === 'Escape') { m.remove(); window.removeEventListener('keydown', esc2); } });
  return m;
}

/** Quick switcher / command palette: type to filter, arrows to move, Enter to choose. */
export function pickList({ placeholder, items, onChoose, emptyText = 'No matches' }) {
  const o = overlay('top');
  o.innerHTML = `<div class="pick" role="dialog"><input type="text" placeholder="${esc(placeholder)}" spellcheck="false" aria-label="${esc(placeholder)}"><div class="plist" role="listbox"></div></div>`;
  const input = o.querySelector('input'), list = o.querySelector('.plist');
  let shown = [], sel = 0;
  const close = () => o.remove();
  const render = () => {
    shown = items(input.value.trim());
    sel = Math.min(sel, Math.max(shown.length - 1, 0));
    list.innerHTML = shown.length ? shown.map((it, i) =>
      `<div class="pitem${i === sel ? ' sel' : ''}" role="option" data-i="${i}"><span class="pl">${esc(it.label)}</span>${it.detail ? `<span class="pd">${esc(it.detail)}</span>` : ''}${it.hint ? `<kbd>${esc(it.hint)}</kbd>` : ''}</div>`).join('')
      : `<div class="pempty">${esc(emptyText)}</div>`;
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  };
  const choose = (i) => { const it = shown[i]; if (!it) return; close(); onChoose(it); };
  input.addEventListener('input', () => { sel = 0; render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, shown.length - 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); render(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
    else if (e.key === 'Escape') { e.stopPropagation(); close(); }
  });
  list.addEventListener('mousemove', (e) => { const el = e.target.closest('.pitem'); if (el && Number(el.dataset.i) !== sel) { sel = Number(el.dataset.i); render(); } });
  list.addEventListener('mousedown', (e) => { const el = e.target.closest('.pitem'); if (el) { e.preventDefault(); choose(Number(el.dataset.i)); } });
  o.addEventListener('mousedown', (e) => { if (e.target === o) close(); });
  render(); input.focus();
  return close;
}

/** Subsequence fuzzy score: higher is better, -1 means no match. */
export function fuzzy(query, text) {
  if (!query) return 0;
  const q = query.toLowerCase(), s = text.toLowerCase();
  const idx = s.indexOf(q);
  if (idx >= 0) return 1000 - idx - s.length * 0.1 + (idx === 0 ? 50 : 0);
  let qi = 0, score = 0, last = -2;
  for (let i = 0; i < s.length && qi < q.length; i++) {
    if (s[i] === q[qi]) { score += (i === last + 1 ? 8 : 2) + (i === 0 || /[\s\-_/]/.test(s[i - 1]) ? 5 : 0); last = i; qi++; }
  }
  return qi === q.length ? score : -1;
}
