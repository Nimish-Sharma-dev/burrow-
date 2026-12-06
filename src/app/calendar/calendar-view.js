import { sync } from '../sync/index.js';
import { store, noteName, dirOf } from '../vault/store.js';
import { pickList, toast, esc, fuzzy } from '../vault/dialogs.js';
import { dateKey, parseKey, longDate, noteDay, ensureDaily, dailyPath, pinNoteToDate, toggleTaskAt, addReminder, pad } from '../notes-api.js';
import { allTasks, dueTime } from './reminders.js';

const ICON = {
  prev: '<path d="M14.5 6L8.5 12l6 6"/>', next: '<path d="M9.5 6l6 6-6 6"/>',
  pin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>',
};
const svg = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;
const MONTH = (d) => d.toLocaleDateString([], { month: 'long', year: 'numeric' });

function firstDayOfWeek() {
  try { const wi = new Intl.Locale(navigator.language).weekInfo || new Intl.Locale(navigator.language).getWeekInfo?.(); if (wi?.firstDay) return wi.firstDay % 7; } catch {}
  return 0;
}

export function createCalendar({ onOpenNote }) {
  const el = document.createElement('div');
  el.className = 'cal';
  el.innerHTML = `
    <header class="cal-head">
      <h1 id="cal-title"></h1>
      <div class="cal-nav" id="cal-nav">
        <button class="ib" id="cal-prev" aria-label="Previous month">${svg('prev')}</button>
        <button class="btn" id="cal-today">Today</button>
        <button class="ib" id="cal-next" aria-label="Next month">${svg('next')}</button>
      </div>
      <span class="grow"></span>
      <div class="seg" role="tablist" aria-label="Calendar view"><button role="tab" data-v="month" aria-selected="true">Month</button><button role="tab" data-v="timeline" aria-selected="false">Timeline</button></div>
    </header>
    <div class="cal-body"><div class="cal-main" id="cal-main"></div><aside class="cal-day" id="cal-day" aria-label="Selected day"></aside></div>`;
  const $ = (s) => el.querySelector(s);
  const FDOW = firstDayOfWeek();
  let view = 'month', cursor = new Date(); cursor.setDate(1);
  let selected = dateKey(new Date());
  const tl = { q: '', tag: '', author: '' };
  const visible = () => el.isConnected && el.offsetParent !== null;

  // ---------------------------------------------------------------- data
  function authorOfNote(path) {
    const id = store.authorOf(path);
    if (!id || !sync.enabled) return null;
    return { id, name: sync.chat.nameOf(id), color: sync.chat.colorOf(id), mine: id === sync.chat.me };
  }
  function collect() {
    const days = new Map();
    const day = (k) => days.get(k) || days.set(k, { notes: [], tasks: [], daily: false }).get(k);
    for (const n of store.notes.values()) {
      const d = noteDay(n.path); if (!d.key) continue;
      const isDaily = n.path === dailyPath(parseKey(d.key));
      const rec = day(d.key);
      if (isDaily) rec.daily = true; else rec.notes.push({ path: n.path, pinned: d.pinned });
      if (d.pinned && isDaily) rec.notes.push({ path: n.path, pinned: true });
    }
    for (const t of allTasks()) day(t.date).tasks.push(t);
    for (const rec of days.values()) rec.tasks.sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
    return days;
  }

  // ---------------------------------------------------------------- month
  function renderMonth(days) {
    const y = cursor.getFullYear(), m = cursor.getMonth();
    const start = new Date(y, m, 1);
    const lead = (start.getDay() - FDOW + 7) % 7;
    const first = new Date(y, m, 1 - lead);
    const todayK = dateKey(new Date());
    const names = [...Array(7)].map((_, i) => new Date(2023, 0, 1 + ((i + FDOW) % 7)).toLocaleDateString([], { weekday: 'short' }));
    let html = `<div class="cal-grid" role="grid" aria-label="${esc(MONTH(cursor))}"><div class="cal-dow" role="row">${names.map((n) => `<div role="columnheader">${esc(n)}</div>`).join('')}</div><div class="cal-cells">`;
    for (let i = 0; i < 42; i++) {
      const d = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
      const k = dateKey(d), rec = days.get(k);
      const cls = ['cd', d.getMonth() !== m ? 'other' : '', k === todayK ? 'today' : '', k === selected ? 'sel' : ''].filter(Boolean).join(' ');
      const open = rec ? rec.tasks.filter((t) => !t.done).length : 0;
      const titles = rec ? rec.notes.slice(0, 2).map((x) => `<span class="cd-n${x.pinned ? ' pin' : ''}">${esc(noteName(x.path))}</span>`).join('') : '';
      const more = rec && rec.notes.length > 2 ? `<span class="cd-more">+${rec.notes.length - 2} more</span>` : '';
      html += `<button type="button" class="${cls}" role="gridcell" data-date="${k}" aria-selected="${k === selected}" aria-label="${esc(longDate(d))}${rec?.daily ? ', has a daily note' : ''}${rec?.notes.length ? ', ' + rec.notes.length + ' notes' : ''}${open ? ', ' + open + ' reminders' : ''}" tabindex="${k === selected ? 0 : -1}">
        <span class="cd-top"><span class="cd-num">${d.getDate()}</span>${rec?.daily ? '<i class="cd-daily" title="Daily note"></i>' : ''}${open ? `<span class="cd-rem" title="${open} reminders">${open}</span>` : ''}</span>${titles}${more}</button>`;
    }
    $('#cal-main').innerHTML = html + '</div></div>';
  }

  // ---------------------------------------------------------------- day panel
  function renderDay(days) {
    const d = parseKey(selected), rec = days.get(selected) || { notes: [], tasks: [], daily: false };
    const todayK = dateKey(new Date());
    const overdue = selected === todayK ? allTasks().filter((t) => !t.done && t.date < todayK).sort((a, b) => dueTime(a) - dueTime(b)).slice(0, 8) : [];
    const taskRow = (t) => `<label class="cd-task${t.done ? ' done' : ''}"><input type="checkbox" data-task="${esc(t.path)}|${t.index}" ${t.done ? 'checked' : ''}><span class="tt">${esc(t.text)}</span><small>${t.time ? esc(t.time) + ' \u00B7 ' : ''}<a href="#" data-open="${esc(t.path)}">${esc(noteName(t.path))}</a></small></label>`;
    const author = (p) => { const a = authorOfNote(p); return a ? `<i class="pcol" style="background:${esc(a.color)}" title="${esc(a.name)}"></i>` : ''; };
    $('#cal-day').innerHTML = `
      <h2>${esc(d.toLocaleDateString([], { weekday: 'long' }))}</h2><div class="cal-sub">${esc(d.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' }))}${selected === todayK ? ' \u00B7 Today' : ''}</div>
      <button class="btn primary" id="d-daily">${rec.daily ? 'Open daily note' : 'Create daily note'}</button>
      <section><h3>Reminders</h3>
        ${rec.tasks.length ? rec.tasks.map(taskRow).join('') : '<p class="muted">Nothing due.</p>'}
        ${overdue.length ? `<h4>Overdue</h4>${overdue.map(taskRow).join('')}` : ''}
        <form class="cd-add" id="d-add"><input type="text" id="d-text" placeholder="Add a reminder" aria-label="Reminder text" maxlength="200"><input type="time" id="d-time" aria-label="Time (optional)"><button class="btn" type="submit">Add</button></form>
        <p class="hint">Reminders are checklist items with an @date in a note, so they work in any note. When one is due your pet nudges you.</p></section>
      <section><h3>Notes <button class="btn sm" id="d-pin" title="Show an existing note on this day">${svg('pin')} Pin a note here</button></h3>
        ${rec.notes.length ? rec.notes.map((x) => `<button class="cd-note" data-open="${esc(x.path)}">${author(x.path)}<span>${esc(noteName(x.path))}</span>${x.pinned ? '<small>pinned</small>' : ''}</button>`).join('') : '<p class="muted">No notes were created on this day.</p>'}</section>`;
  }

  // ---------------------------------------------------------------- timeline
  function renderTimeline() {
    const rows = [];
    for (const n of store.notes.values()) {
      const d = noteDay(n.path); if (!d.key) continue;
      const a = authorOfNote(n.path);
      rows.push({ n, key: d.key, pinned: d.pinned, ts: store.createdOf(n.path), a });
    }
    const tags = [...new Set(rows.flatMap((r) => [...r.n.tags]))].sort();
    const q = tl.q.toLowerCase();
    const mineId = sync.enabled ? sync.chat.me : '';
    const list = rows.filter((r) => (!tl.tag || r.n.tags.has(tl.tag)) && (!tl.author || (tl.author === 'me' ? r.a?.mine : r.a && !r.a.mine)) && (!q || noteName(r.n.path).toLowerCase().includes(q) || r.n.text.toLowerCase().includes(q)))
      .sort((a, b) => (a.key === b.key ? b.ts - a.ts : a.key < b.key ? 1 : -1));
    const now = new Date(), todayK = dateKey(now), yK = dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() - FDOW + 7) % 7));
    const weekK = dateKey(weekStart), monthK = dateKey(new Date(now.getFullYear(), now.getMonth(), 1));
    const label = (k) => k === todayK ? 'Today' : k === yK ? 'Yesterday' : k >= weekK ? 'This week' : k >= monthK ? 'This month' : MONTH(parseKey(k));
    const snippet = (t) => t.replace(/^---[\s\S]*?\n---\s*\n?/, '').replace(/^#+\s.*\n?/gm, '').replace(/[#>*_`\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 130);
    let html = `<div class="tl-filters">
      <input type="search" id="tl-q" placeholder="Filter notes" aria-label="Filter notes" value="${esc(tl.q)}">
      <label>Tag<select id="tl-tag"><option value="">Any</option>${tags.map((t) => `<option${t === tl.tag ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
      ${sync.enabled ? `<label>By<select id="tl-author"><option value="">Anyone</option><option value="me"${tl.author === 'me' ? ' selected' : ''}>Me</option><option value="them"${tl.author === 'them' ? ' selected' : ''}>${esc(sync.partner?.name || 'Them')}</option></select></label>` : ''}</div>`;
    let last = '';
    for (const r of list) {
      const g = label(r.key);
      if (g !== last) { html += `<h3 class="tl-g">${esc(g)}</h3>`; last = g; }
      const when = r.key === todayK || r.key === yK ? new Date(r.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : parseKey(r.key).toLocaleDateString([], { month: 'short', day: 'numeric' });
      html += `<button class="tl-row" data-open="${esc(r.n.path)}">${r.a ? `<i class="pcol" style="background:${esc(r.a.color)}" title="${esc(r.a.name)}"></i>` : '<i class="pcol none"></i>'}
        <span class="tl-t"><b>${esc(noteName(r.n.path))}</b>${r.pinned ? ' <small class="pin">pinned</small>' : ''}<span class="tl-s">${esc(snippet(r.n.text))}</span><span class="tl-tags">${[...r.n.tags].slice(0, 4).map((t) => `<em>#${esc(t)}</em>`).join('')}</span></span><small class="tl-w">${esc(when)}</small></button>`;
    }
    if (!list.length) html += '<p class="muted" style="padding:20px">No notes match.</p>';
    $('#cal-main').innerHTML = `<div class="tl">${html}</div>`;
  }

  // ---------------------------------------------------------------- render
  function render() {
    $('#cal-title').textContent = view === 'month' ? MONTH(cursor) : 'Timeline';
    $('#cal-nav').hidden = view !== 'month';
    el.querySelectorAll('[data-v]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.v === view)));
    el.classList.toggle('is-timeline', view === 'timeline');
    const keep = document.activeElement?.id;
    if (view === 'month') { const days = collect(); renderMonth(days); renderDay(days); }
    else { renderTimeline(); }
    if (keep && keep.startsWith('tl-')) { const f = el.querySelector('#' + keep); if (f) { f.focus(); if (f.type === 'search') f.setSelectionRange(f.value.length, f.value.length); } }
  }
  let raf = 0;
  const schedule = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; if (visible()) render(); }); };
  store.on((k) => { if (['reset', 'note', 'remote-text'].includes(k)) schedule(); });
  sync.on((k) => { if (k === 'config' || k === 'presence') schedule(); });

  // ---------------------------------------------------------------- interactions
  function select(k, focus) {
    selected = k;
    const d = parseKey(k);
    if (d.getMonth() !== cursor.getMonth() || d.getFullYear() !== cursor.getFullYear()) { cursor = new Date(d.getFullYear(), d.getMonth(), 1); }
    render();
    if (focus) el.querySelector(`.cd[data-date="${k}"]`)?.focus();
  }
  const go = (delta) => { cursor = new Date(cursor.getFullYear(), cursor.getMonth() + delta, 1); render(); };
  $('#cal-prev').onclick = () => go(-1); $('#cal-next').onclick = () => go(1);
  $('#cal-today').onclick = () => { const n = new Date(); cursor = new Date(n.getFullYear(), n.getMonth(), 1); select(dateKey(n)); };
  el.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => { view = b.dataset.v; render(); }));

  el.addEventListener('click', async (e) => {
    const cd = e.target.closest('.cd'); if (cd) { select(cd.dataset.date); return; }
    const open = e.target.closest('[data-open]'); if (open) { e.preventDefault(); onOpenNote?.(open.dataset.open); return; }
    if (e.target.closest('#d-daily')) { try { onOpenNote?.(await ensureDaily(parseKey(selected))); } catch (er) { toast(String(er), 'err'); } return; }
    if (e.target.closest('#d-pin')) {
      pickList({
        placeholder: `Choose a note to show on ${selected}`,
        items: (q) => [...store.notes.values()].map((n) => ({ n, s: fuzzy(q, noteName(n.path)) })).filter((r) => r.s >= 0).sort((a, b) => b.s - a.s).slice(0, 30).map((r) => ({ label: noteName(r.n.path), detail: dirOf(r.n.path), path: r.n.path })),
        onChoose: async (it) => { try { await pinNoteToDate(it.path, selected); toast(`"${noteName(it.path)}" is pinned to ${selected}`); render(); } catch (er) { toast(String(er), 'err'); } },
      });
    }
  });
  el.addEventListener('dblclick', async (e) => { const cd = e.target.closest('.cd'); if (cd) { try { onOpenNote?.(await ensureDaily(parseKey(cd.dataset.date))); } catch (er) { toast(String(er), 'err'); } } });
  el.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset?.task) { const i = t.dataset.task.lastIndexOf('|'); await toggleTaskAt(t.dataset.task.slice(0, i), Number(t.dataset.task.slice(i + 1))); render(); }
    else if (t.id === 'tl-tag') { tl.tag = t.value; render(); } else if (t.id === 'tl-author') { tl.author = t.value; render(); }
  });
  el.addEventListener('input', (e) => { if (e.target.id === 'tl-q') { tl.q = e.target.value; render(); } });
  el.addEventListener('submit', async (e) => {
    if (e.target.id !== 'd-add') return; e.preventDefault();
    const text = $('#d-text').value.trim(); if (!text) return;
    try { await addReminder(text, selected, $('#d-time').value); render(); toast('Reminder added'); } catch (er) { toast(String(er), 'err'); }
  });
  el.addEventListener('keydown', (e) => {
    const cd = e.target.closest?.('.cd'); if (!cd) return;
    const d = parseKey(cd.dataset.date); const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step) { e.preventDefault(); select(dateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + step)), true); }
    else if (e.key === 'Enter') { e.preventDefault(); ensureDaily(d).then((p) => onOpenNote?.(p)).catch((er) => toast(String(er), 'err')); }
  });

  return {
    el,
    onShow() { render(); },
    openDate(k) { view = 'month'; const d = parseKey(k); cursor = new Date(d.getFullYear(), d.getMonth(), 1); selected = k; render(); },
  };
}
