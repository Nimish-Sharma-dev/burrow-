import { getCurrentWindow, availableMonitors, primaryMonitor } from '@tauri-apps/api/window';
import { LogicalSize, PhysicalPosition } from '@tauri-apps/api/dpi';
import { emit, listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { loadSettings, saveSettings, onSettings, ACTIVITY } from '../shared/settings.js';
import { listPacks, loadPack, STATES, STATE_LABELS } from '../shared/petpack.js';
import { PetSprite } from '../shared/sprite.js';
import { createVault } from './vault/vault-view.js';
import { renderConnectPage } from './sync/ui.js';
import { createChat } from './chat/chat-view.js';
import { createCalendar } from './calendar/calendar-view.js';
import { createFeed } from './feed/feed-view.js';
import { startReminders } from './calendar/reminders.js';
import { toast } from './vault/dialogs.js';
import { startPetBridge } from './petlink/bridge.js';
import { mountPetLink } from './petlink/pet-ui.js';
import { cleanOutfit } from '../shared/cosmetics.js';
import { openGlobalSearch } from './search.js';
import { sync } from './sync/index.js';

const vault = createVault({ onConnect: () => go('connect') });
const chatView = createChat({ onOpenNote: (p) => openNote(p), onOpenConnect: () => go('connect') });

const calendarView = createCalendar({ onOpenNote: (p) => openNote(p) });
const feedView = createFeed({ onSearch: (q) => openSearch(q), onOpenUrl: (u) => invoke('open_url', { url: u }).catch(() => {}) });
feedView.el.addEventListener('connect', () => go('connect'));

function openNote(path, at, len) { go('vault'); vault.openPath(path, at !== undefined ? { at, len } : {}); }

// Where a nudge, gift or reminder takes you when you click the pet.
function navigateItem(it) {
  if (it.type === 'reminder') { go('calendar'); calendarView.openDate(it.date); }
  else if (it.type === 'gift') go('pet');
  else if (it.ref?.type === 'chat') openChatMessage(it.ref.id);
  else if (it.ref?.type === 'note') { if (vault && it.ref.path) openNote(it.ref.path, it.ref.at, it.ref.len); }
  else go('pet');
}
const bridge = startPetBridge({ navigate: navigateItem });
function openChatMessage(id) { go('chat'); setTimeout(() => chatView.jumpTo(id), 60); }

const win = getCurrentWindow();
const stage = document.getElementById('stage');
const windowEl = document.getElementById('window');
const content = document.getElementById('content');
const ribbon = document.getElementById('ribbon');
const titleEl = document.getElementById('title');

let settings = loadSettings();
let petCenter = null;     // physical screen px, kept up to date by the pet window
let visible = false;
let busy = false;         // opening/closing animation running

// =====================================================================
// Opening and closing: the window grows out of the pet and folds back into it
// =====================================================================
const WIN_W = 1180, WIN_H = 780, MARGIN = 16;

function clamp(v, lo, hi) { return Math.min(Math.max(v, lo), hi); }

async function monitorFor(cx, cy) {
  const list = await availableMonitors();
  return list.find((m) => cx >= m.position.x && cx < m.position.x + m.size.width && cy >= m.position.y && cy < m.position.y + m.size.height)
    || (await primaryMonitor()) || list[0];
}
function areaOf(m) {
  if (m.workArea) return { x: m.workArea.position.x, y: m.workArea.position.y, w: m.workArea.size.width, h: m.workArea.size.height };
  return { x: m.position.x, y: m.position.y, w: m.size.width, h: m.size.height - Math.round(48 * (m.scaleFactor || 1)) };
}

/** Sets transform-origin so the animation scales around the pet (kept inside the window box). */
async function pointOrigin() {
  const p = await win.outerPosition();
  const sf = await win.scaleFactor();
  const size = await win.outerSize();
  const c = petCenter || { cx: p.x + size.width / 2, cy: p.y + size.height / 2 };
  const ox = clamp((c.cx - p.x) / sf, 24, size.width / sf - 24);
  const oy = clamp((c.cy - p.y) / sf, 24, size.height / sf - 24);
  stage.style.transformOrigin = `${ox}px ${oy}px`;
}

async function openFromPet(c) {
  if (busy) return;
  if (visible) { await win.setFocus(); return; }
  busy = true;
  if (c) petCenter = c;
  try {
    if (await win.isMaximized()) await win.unmaximize();
    const cx = petCenter?.cx ?? 0, cy = petCenter?.cy ?? 0;
    const mon = await monitorFor(cx, cy);
    const sf = mon.scaleFactor || 1;
    const a = areaOf(mon);
    const lw = Math.min(WIN_W + MARGIN * 2, a.w / sf - 24);
    const lh = Math.min(WIN_H + MARGIN * 2, a.h / sf - 24);
    const pw = Math.round(lw * sf), ph = Math.round(lh * sf);
    // Centre on the screen, but shift just enough that the pet sits inside the window,
    // so it genuinely looks like the window unfolds from the pet.
    const m = 90 * sf;
    let x = a.x + (a.w - pw) / 2, y = a.y + (a.h - ph) / 2;
    if (petCenter) { x = clamp(x, cx - pw + m, cx - m); y = clamp(y, cy - ph + m, cy - m); }
    x = clamp(x, a.x, a.x + a.w - pw); y = clamp(y, a.y, a.y + a.h - ph);

    stage.classList.add('pre');
    await win.setSize(new LogicalSize(lw, lh));
    await win.setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
    await pointOrigin();
    await win.show();
    await win.setFocus();
    visible = true;
    emit('main-visibility', { visible: true });

    if (settings.reduceMotion) {
      stage.classList.remove('pre');
    } else {
      const anim = stage.animate(
        [
          { transform: 'scale(.04)', opacity: 0 },
          { transform: 'scale(.55)', opacity: 1, offset: .4 },
          { transform: 'scale(1)', opacity: 1 },
        ],
        { duration: 480, easing: 'cubic-bezier(.16,.9,.22,1)', fill: 'backwards' },
      );
      stage.classList.remove('pre');
      await anim.finished.catch(() => {});
    }
  } catch (e) {
    console.error('open failed', e);
    stage.classList.remove('pre');
  } finally {
    busy = false;
  }
}

async function foldIntoPet() {
  if (busy || !visible) return;
  busy = true;
  try { await vault.flush(); } catch (e) { console.warn(e); }
  try {
    if (!settings.reduceMotion) {
      await pointOrigin();
      const anim = stage.animate(
        [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(.04)', opacity: 0 }],
        { duration: 300, easing: 'cubic-bezier(.5,0,.85,.45)', fill: 'forwards' },
      );
      await anim.finished.catch(() => {});
    }
    await win.hide();
    stage.getAnimations().forEach((a) => a.cancel());
    stage.classList.add('pre');
    visible = false;
    emit('main-visibility', { visible: false });
  } catch (e) {
    console.error('close failed', e);
  } finally {
    busy = false;
  }
}

listen('pet-center', (e) => { petCenter = e.payload; });
listen('main-open', (e) => openFromPet(e.payload));
listen('main-focus', () => { if (visible) win.setFocus(); });

// ---- the three dots ----
document.getElementById('btn-close').addEventListener('click', foldIntoPet);
document.getElementById('btn-min').addEventListener('click', foldIntoPet);
document.getElementById('btn-max').addEventListener('click', () => win.toggleMaximize());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented && e.ctrlKey) foldIntoPet(); });

async function syncMaximized() {
  try { document.body.classList.toggle('maximized', await win.isMaximized()); } catch {}
}
win.onResized(syncMaximized);
win.onFocusChanged(({ payload: focused }) => document.body.classList.toggle('blurred', !focused));

// =====================================================================
// Ribbon + sections
// =====================================================================
const ICONS = {
  vault: '<path d="M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4z"/><path d="M8 4v13a3 3 0 0 0 3 3"/><path d="M11 8h4"/>',
  chat: '<path d="M4 6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-6l-5 4v-4H7a3 3 0 0 1-3-3V6z"/>',
  feed: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><circle cx="17" cy="17" r="3.5"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/>',
  connect: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  pet: '<ellipse cx="12" cy="16.5" rx="5" ry="4"/><circle cx="5.5" cy="11" r="2"/><circle cx="9.5" cy="6.5" r="2"/><circle cx="14.5" cy="6.5" r="2"/><circle cx="18.5" cy="11" r="2"/>',
};
const SECTIONS = [
  { id: 'vault', label: 'Vault', part: 2, note: '' },
  { id: 'chat', label: 'Chat', part: 4, note: '' },
  { id: 'feed', label: 'Feed', part: 5, note: '' },
  { id: 'calendar', label: 'Calendar', part: 5, note: '' },
  { id: 'connect', label: 'Connect', part: 3 },
  { id: 'pet', label: 'Pet', part: 1 },
];
let current = 'vault';

function buildRibbon() {
  ribbon.innerHTML = '';
  for (const s of SECTIONS) {
    const b = document.createElement('button');
    b.className = 'rib';
    b.dataset.label = s.label;
    b.setAttribute('aria-label', s.label);
    if (s.id === current) b.setAttribute('aria-current', 'page');
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[s.id]}</svg>${s.id === 'chat' || s.id === 'feed' || s.id === 'pet' ? '<span class="badge" hidden></span>' : ''}`;
    b.addEventListener('click', () => go(s.id));
    ribbon.appendChild(b);
  }
}

// ---- unread badge on the Chat icon, and the pet's reaction to a voice message
function updateBadge() {
  const set = (label, n) => {
    const btn = ribbon.querySelector(`[data-label="${label}"]`); const b = btn?.querySelector('.badge'); if (!b) return;
    b.hidden = !n; b.textContent = n > 99 ? '99+' : String(n);
    btn.setAttribute('aria-label', n ? `${label}, ${n} new` : label);
  };
  set('Chat', sync.enabled && current !== 'chat' ? sync.chat.unread() : 0);
  set('Feed', sync.enabled && current !== 'feed' ? sync.feed.unseenCount() : 0);
  set('Pet', sync.enabled && current !== 'pet' ? sync.pet.unreadNudges() + sync.pet.pendingGifts().length : 0);
}
sync.feed.on(() => updateBadge());
sync.pet.on(() => updateBadge());
// Publish your outfit so your partner sees it, once connected.
sync.on((k) => { if (k === 'synced') sync.pet.setOutfit(loadSettings().outfit, loadSettings().petPack); });
sync.chat.on((kind, d) => {
  updateBadge();
  if (kind === 'incoming' && d.msg.att.some((a) => a.kind === 'voice')) emit('pet-command', { state: 'listening', ms: 6000, remote: true });
});
sync.on((k) => { if (k === 'config' || k === 'status') updateBadge(); });

// ---- Ctrl+K searches notes, chat, feed and files from any section
function openSearch(initial = '') {
  if (document.querySelector('#window .ov')) return;
  openGlobalSearch({
    initial,
    onNote: (path, at) => openNote(path, at), onChat: (id) => openChatMessage(id),
    onFeed: (id) => { go('feed'); feedView.openPost(id); },
    onFile: (path) => { go('vault'); vault.openPath(path); },
  });
}
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'k' || !visible || document.querySelector('#window .ov')) return;
  e.preventDefault(); openSearch();
});

// ---- reminders: a checklist item with an @date in any note nudges the pet when it is due
function fireReminders(list) {
  bridge.deliverLocal({ type: 'reminder', date: list[0].date, text: list[0].text + (list.length > 1 ? ` (+${list.length - 1} more)` : '') });
  if (visible) toast(`Reminder: ${list[0].text}${list.length > 1 ? ` (and ${list.length - 1} more)` : ''}`);
}

let previewSprite = null;
let petLinkUi = null;
function go(id) {
  if (current === 'chat' && id !== 'chat') chatView.onHide();
  current = id;
  const s = SECTIONS.find((x) => x.id === id);
  titleEl.textContent = `Burrow \u2013 ${s.label}`;
  buildRibbon();
  previewSprite = null;
  content.classList.toggle('flush', ['vault', 'chat', 'calendar', 'feed'].includes(id));
  if (id === 'vault') { content.replaceChildren(vault.el); vault.onShow(); return; }
  if (id === 'chat') { content.replaceChildren(chatView.el); chatView.onShow(); updateBadge(); return; }
  if (id === 'calendar') { content.replaceChildren(calendarView.el); calendarView.onShow(); return; }
  if (id === 'feed') { content.replaceChildren(feedView.el); feedView.onShow(); updateBadge(); return; }
  content.replaceChildren();
  if (id === 'pet') return renderPetPage();
  if (id === 'connect') return renderConnectPage(content);
  content.innerHTML = `
    <div class="soon"><div>
      <div id="soon-pet" style="margin:0 auto;width:200px;height:190px"></div>
      <h2>${s.label} arrives in part ${s.part}</h2>
      <p>${s.note}</p>
    </div></div>`;
  mountSoonPet();
}

async function mountSoonPet() {
  const el = document.getElementById('soon-pet');
  const sp = new PetSprite(el);
  sp.footY = 0.9; sp.size = 130;
  try { sp.setPack(await loadPack(settings.petPack)); sp.render('sleep'); } catch {}
}

// =====================================================================
// Pet page
// =====================================================================
function renderPetPage() {
  content.innerHTML = `
    <h1>Your pet</h1>
    <p class="lead">It lives on your desktop. Drag it anywhere, click it to open Burrow, right-click it for quick settings.</p>
    <div class="petpage">
      <section class="card preview" aria-label="Preview">
        <div class="box" id="pv-box"></div>
        <div class="chips" id="pv-chips" role="group" aria-label="Try an animation"></div>
        <p class="hint" style="margin:10px 0 0">Buttons play the animation here and on your desktop pet.</p>
      </section>
      <div>
        <section class="card">
          <h3>How active should it be?</h3>
          <p class="hint">Sets how often the pet walks, how far, and how long it sits still.</p>
          <div class="seg" id="act" role="radiogroup" aria-label="Activity level"></div>
          <p class="seg-note" id="act-note"></p>
        </section>
        <section class="card">
          <h3>On screen</h3>
          <div class="row"><div><div class="t">Pet size</div><div class="d">Height of the pet on your desktop.</div></div>
            <input type="range" id="size" min="120" max="220" step="5" aria-label="Pet size"></div>
          <div class="row"><div><div class="t">Keep on top of other windows</div><div class="d">Turn off and the pet hides behind windows, and shows when you reveal the desktop.</div></div>
            <label class="switch"><input type="checkbox" id="ontop"><i></i></label></div>
          <div class="row"><div><div class="t">Reduce motion</div><div class="d">No wandering and no window animation. The pet stays in place.</div></div>
            <label class="switch"><input type="checkbox" id="reduce"><i></i></label></div>
        </section>
        <section class="card">
          <h3>Choose a pet</h3>
          <p class="hint">Pets are folders you can add or remove at any time. No restart needed.</p>
          <div class="packs" id="packs" role="radiogroup" aria-label="Pet"></div>
          <div class="btns">
            <button class="btn" id="open-folder">Open pets folder</button>
            <button class="btn" id="reload">Reload</button>
          </div>
          <p class="coverage" id="coverage"></p>
        </section>
        <div id="pl-host"></div>
      </div>
    </div>`;
  wirePetPage();
}

function wirePetPage() {
  // preview sprite
  const box = document.getElementById('pv-box');
  const sp = new PetSprite(box);
  sp.footY = 0.84; sp.size = 190;
  previewSprite = sp;
  let revert = null;
  const chips = document.getElementById('pv-chips');

  async function mountPack() {
    try {
      const pack = await loadPack(settings.petPack);
      sp.setPack(pack); sp.setOutfit(cleanOutfit(settings.outfit)); sp.render('idle', true);
      chips.innerHTML = '';
      for (const st of STATES) {
        const b = document.createElement('button');
        b.className = 'chip'; b.textContent = STATE_LABELS[st];
        b.disabled = !pack.states[st] && st !== 'nudge';
        b.title = pack.states[st] ? '' : 'This pet does not have this animation yet';
        b.addEventListener('click', () => play(st, b));
        chips.appendChild(b);
      }
      const have = STATES.filter((s) => pack.states[s]).length;
      const miss = STATES.filter((s) => !pack.states[s]);
      document.getElementById('coverage').innerHTML =
        `<b>${pack.name}</b> has ${have} of ${STATES.length} animations.` +
        (miss.length ? ` Missing: ${miss.map((s) => STATE_LABELS[s]).join(', ')}. The pet bounces in place for those.` : '');
    } catch (e) {
      document.getElementById('coverage').textContent = `Could not load this pet: ${e.message || e}`;
    }
  }

  function play(st, btn) {
    clearTimeout(revert);
    chips.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c === btn)));
    sp.render(st, true);
    const ms = st === 'walk' ? 3000 : st === 'sleep' ? 4000 : 3200;
    revert = setTimeout(() => { sp.render('idle', true); chips.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', 'false')); }, ms);
    emit('pet-command', st === 'nudge' ? { state: 'nudge', sticky: true } : { state: st, ms: st === 'walk' ? undefined : ms + 1500 });
  }

  // activity
  const act = document.getElementById('act');
  for (const [k, v] of Object.entries(ACTIVITY)) {
    const b = document.createElement('button');
    b.textContent = v.label; b.dataset.k = k; b.setAttribute('role', 'radio');
    b.addEventListener('click', () => saveSettings({ activity: k }));
    act.appendChild(b);
  }

  document.getElementById('size').addEventListener('input', (e) => saveSettings({ petSize: Number(e.target.value) }));
  document.getElementById('ontop').addEventListener('change', (e) => saveSettings({ alwaysOnTop: e.target.checked }));
  document.getElementById('reduce').addEventListener('change', (e) => saveSettings({ reduceMotion: e.target.checked }));
  document.getElementById('open-folder').addEventListener('click', () => invoke('open_pets_folder').catch((e) => alert(e)));
  document.getElementById('reload').addEventListener('click', refreshPacks);

  async function refreshPacks() {
    const list = await listPacks();
    const wrap = document.getElementById('packs');
    wrap.innerHTML = '';
    for (const p of list) {
      const b = document.createElement('button');
      b.className = 'pack'; b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(p.id === settings.petPack));
      b.disabled = !!p.error;
      b.innerHTML = `<span class="radio"></span><span><div class="n">${esc(p.name)}${p.bundled ? ' (default)' : ''}</div>
        <div class="${p.error ? 'err' : 'a'}">${esc(p.error || (p.author ? 'by ' + p.author : 'Custom pet'))}</div></span>`;
      b.addEventListener('click', () => saveSettings({ petPack: p.id }));
      wrap.appendChild(b);
    }
  }

  function syncUI() {
    act.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.k === settings.activity)));
    document.getElementById('act-note').textContent = ACTIVITY[settings.activity].blurb;
    document.getElementById('size').value = settings.petSize;
    document.getElementById('ontop').checked = settings.alwaysOnTop;
    document.getElementById('reduce').checked = settings.reduceMotion;
    document.body.classList.toggle('reduce-motion', settings.reduceMotion);
  }

  syncUI();
  refreshPacks();
  mountPack();
  petLinkUi?.destroy?.();
  petLinkUi = mountPetLink(document.getElementById('pl-host'), { preview: sp, bridge, openItem: navigateItem });
  wirePetPage.sync = async (prev) => {
    syncUI();
    previewSprite?.setOutfit(cleanOutfit(settings.outfit));
    if (prev.petPack !== settings.petPack) { await refreshPacks(); await mountPack(); }
  };
}

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

onSettings((next) => {
  const prev = settings;
  settings = next;
  document.body.classList.toggle('reduce-motion', next.reduceMotion);
  if (current === 'pet' && wirePetPage.sync) wirePetPage.sync(prev);
});

// =====================================================================
// Dropping a file anywhere that is not a drop target must not navigate the window away.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

go('vault');
vault.start().then(() => startReminders({ onFire: fireReminders }));
syncMaximized();
emit('request-pet-center', {});
