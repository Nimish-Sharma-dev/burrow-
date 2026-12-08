import { getCurrentWindow, availableMonitors, primaryMonitor, cursorPosition } from '@tauri-apps/api/window';
import { PhysicalPosition } from '@tauri-apps/api/dpi';
import { emit, listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { loadSettings, saveSettings, onSettings } from '../shared/settings.js';
import { loadPack } from '../shared/petpack.js';
import { PetSprite } from '../shared/sprite.js';
import { cleanOutfit } from '../shared/cosmetics.js';
import { isDnd, mirrorState, comeTarget } from '../shared/petlogic.js';

const win = getCurrentWindow();
const stageEl = document.getElementById('stage');
const menuEl = document.getElementById('menu');
const bubbleEl = document.getElementById('bubble');
const sprite = new PetSprite(stageEl);
sprite.footY = 300 / 340;

// ---------------------------------------------------------------- behaviour tuning
const rand = (a, b) => a + Math.random() * (b - a);
const LEVELS = {
  calm:   { wait: [10, 22], sleep: [20, 50], range: 0,   speed: 0,   mix: { idle: 50, sleep: 45, wave: 5 } },
  normal: { wait: [6, 14],  sleep: [12, 25], range: 260, speed: 110, mix: { idle: 30, walk: 35, snack: 15, wave: 10, sleep: 10 } },
  lively: { wait: [2, 5],   sleep: [6, 12],  range: 650, speed: 200, mix: { idle: 10, walk: 45, snack: 15, wave: 12, celebrate: 18 } },
};
const HOLD_MS = { wave: 3500, typing: 6000, listening: 6000, celebrate: 3500, confused: 5000, snack: 5000, sleep: 30000, nudge: 10 * 60 * 1000 };

// ---------------------------------------------------------------- state
let settings = loadSettings();
let sf = 1;
let pos = { x: 0, y: 0 };
let home = { x: 0, y: 0 };       // where the pet hangs around (moves when your partner calls it over)
let userHome = { x: 0, y: 0 };   // where you last put it yourself ("send home" goes here)
let winSize = { w: 320, h: 340 };
let autoTimer = null, holdTimer = null, dragEndTimer = null, bubbleTimer = null;
let walkToken = 0;
let dragging = false, menuOpen = false, mainVisible = false, stickyNudge = false;
let lastCenterEmit = 0;
let partner = { active: false, online: true, typing: false };

const level = () => LEVELS[settings.activity] || LEVELS.normal;
const frame = () => new Promise((r) => requestAnimationFrame(r));

// ---------------------------------------------------------------- monitors
async function monitors() { try { return await availableMonitors(); } catch { return []; } }
function areaOf(m) {
  if (m.workArea) return { x: m.workArea.position.x, y: m.workArea.position.y, w: m.workArea.size.width, h: m.workArea.size.height };
  return { x: m.position.x, y: m.position.y, w: m.size.width, h: m.size.height - Math.round(48 * (m.scaleFactor || 1)) };
}
async function monitorAt(x, y) {
  const list = await monitors();
  return list.find((m) => x >= m.position.x && x < m.position.x + m.size.width && y >= m.position.y && y < m.position.y + m.size.height) || (await primaryMonitor()) || list[0];
}
const monitorAtWindow = () => monitorAt(pos.x + winSize.w / 2, pos.y + winSize.h / 2);
function clampToArea(x, y, a) {
  const mx = 60 * sf, my = 40 * sf;
  return { x: Math.min(Math.max(x, a.x - mx), a.x + a.w - winSize.w + mx), y: Math.min(Math.max(y, a.y - my), a.y + a.h - winSize.h + my) };
}

// ---------------------------------------------------------------- window position
async function movePet(x, y) {
  pos = { x, y };
  await win.setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
  emitCenter();
}
function emitCenter(force = false) {
  const now = performance.now();
  if (!force && now - lastCenterEmit < 80) return;
  lastCenterEmit = now;
  const r = sprite.hitRect();
  emit('pet-center', { cx: pos.x + (r.x + r.w / 2) * sf, cy: pos.y + (r.y + r.h / 2) * sf });
}
async function savePosition() {
  const mon = await monitorAtWindow(); if (!mon) return;
  try { localStorage.setItem('burrow.petpos', JSON.stringify({ monitor: mon.name, dx: pos.x - mon.position.x, dy: pos.y - mon.position.y })); } catch {}
}
async function restorePosition() {
  const list = await monitors();
  let saved = null; try { saved = JSON.parse(localStorage.getItem('burrow.petpos') || 'null'); } catch {}
  const savedMon = saved && list.find((m) => m.name === saved.monitor);
  const mon = savedMon || (await primaryMonitor()) || list[0];
  let x = 100, y = 100;
  if (mon) {
    const a = areaOf(mon);
    if (savedMon && Number.isFinite(saved.dx) && Number.isFinite(saved.dy)) {
      x = mon.position.x + saved.dx;
      y = mon.position.y + saved.dy;
    } else {
      x = a.x + a.w - winSize.w - 24 * sf;
      y = a.y + a.h - winSize.h + 20 * sf;
    }
    ({ x, y } = clampToArea(x, y, a));
  }
  await movePet(x, y);
  home = { x, y }; userHome = { x, y };
}

// ---------------------------------------------------------------- speech bubble
function placeBubble() {
  if (bubbleEl.hidden) return;
  const r = sprite.hitRect();
  const w = bubbleEl.offsetWidth, h = bubbleEl.offsetHeight;
  let left = r.x + r.w / 2 - w / 2, top = r.y - h - 12;
  left = Math.max(4, Math.min(left, innerWidth - w - 4));
  if (top < 4) top = 4;
  bubbleEl.style.left = left + 'px'; bubbleEl.style.top = top + 'px';
}
function showBubble(text, ms = 0) {
  clearTimeout(bubbleTimer);
  bubbleEl.textContent = text; bubbleEl.hidden = false;
  bubbleEl.classList.remove('pop'); void bubbleEl.offsetWidth; bubbleEl.classList.add('pop');
  placeBubble();
  if (ms) bubbleTimer = setTimeout(hideBubble, ms);
}
function hideBubble() { clearTimeout(bubbleTimer); bubbleEl.hidden = true; }
const hitBoxes = () => {
  const r = sprite.hitRect(), out = [r];
  if (!bubbleEl.hidden) { const b = bubbleEl.getBoundingClientRect(); out.push({ x: b.left, y: b.top, w: b.width, h: b.height }); }
  return out;
};
const inBoxes = (x, y, pad = 0) => hitBoxes().some((r) => x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad);

// ---------------------------------------------------------------- state control
function setState(name) { sprite.render(name); placeBubble(); }
function clearTimers() { clearTimeout(autoTimer); clearTimeout(holdTimer); walkToken++; }

const mirror = () => mirrorState(partner, settings);

function resume() {
  stickyNudge = false;
  clearTimers();
  hideBubble();
  sprite.setFlip(false);
  if (mirror() === 'offline') { setState('sleep'); return; }   // your partner is away: the pet naps until they are back
  setState('idle');
  schedule();
}

/** Show a state for a while (remote command, greeting, reaction), then go back to normal behaviour. */
function hold(name, ms, sticky = false, say = '') {
  if (dragging) return;
  clearTimers();
  sprite.setFlip(false);
  setState(name);
  stickyNudge = sticky && name === 'nudge';
  if (say) showBubble(say); else hideBubble();
  holdTimer = setTimeout(resume, ms ?? HOLD_MS[name] ?? 4000);
}

function schedule() {
  clearTimeout(autoTimer);
  const L = level();
  autoTimer = setTimeout(pickAction, rand(L.wait[0], L.wait[1]) * 1000);
}

function pickAction() {
  if (dragging || menuOpen || stickyNudge) return schedule();
  const L = level();
  const mix = { ...L.mix };
  if (settings.reduceMotion || !L.range || !sprite.has('walk')) delete mix.walk;
  for (const k of Object.keys(mix)) if (k !== 'idle' && k !== 'walk' && !sprite.has(k)) delete mix[k];
  const total = Object.values(mix).reduce((a, b) => a + b, 0);
  let roll = Math.random() * total, pick = 'idle';
  for (const [k, w] of Object.entries(mix)) { if ((roll -= w) <= 0) { pick = k; break; } }
  if (pick === 'idle') return schedule();
  if (pick === 'walk') return startWander(L.range, L.speed);
  hold(pick, pick === 'sleep' ? rand(L.sleep[0], L.sleep[1]) * 1000 : HOLD_MS[pick]);
}

/** Walk in a straight line to a window position (physical px). Returns true if it arrived. */
async function walkTo(tx, ty, speedCss, token) {
  const dx0 = tx - pos.x;
  if (Math.abs(dx0) > 4) sprite.setFlip(dx0 < 0);
  setState('walk');
  const pxPerSec = speedCss * sf;
  let last = performance.now();
  while (token === walkToken) {
    const dx = tx - pos.x, dy = ty - pos.y, dist = Math.hypot(dx, dy);
    if (dist <= 1.5) return true;
    await frame();
    if (token !== walkToken) return false;
    const now = performance.now(), dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    const step = Math.min(pxPerSec * dt, dist);
    await movePet(pos.x + (dx / dist) * step, pos.y + (dy / dist) * step);
  }
  return false;
}

async function startWander(range, speed) {
  clearTimers();
  const token = walkToken;
  const mon = await monitorAtWindow();
  const a = mon ? areaOf(mon) : { x: -1e6, y: -1e6, w: 2e6, h: 2e6 };
  const tx = clampToArea(home.x + rand(-range, range) * sf, pos.y, a).x;
  if (Math.abs(tx - pos.x) < 50 * sf) return resume();
  if (await walkTo(tx, pos.y, speed, token)) resume();
}

/** Your partner calls the pet over: it walks to your cursor and stays there. */
async function comeToCursor() {
  clearTimers(); const token = walkToken; hideBubble();
  try {
    const c = await cursorPosition();
    const mon = await monitorAt(c.x, c.y);
    const a = mon ? areaOf(mon) : { x: -1e6, y: -1e6, w: 2e6, h: 2e6 };
    const t = comeTarget(c, winSize, sf, a);
    if (await walkTo(t.x, t.y, settings.reduceMotion ? 900 : 260, token)) { home = { x: pos.x, y: pos.y }; hold('wave', 3200); }
  } catch (e) { console.warn(e); resume(); }
}
async function goHome() {
  clearTimers(); const token = walkToken; hideBubble();
  home = { ...userHome };
  if (await walkTo(userHome.x, userHome.y, settings.reduceMotion ? 900 : 260, token)) hold('wave', 2200);
}

// ---------------------------------------------------------------- dragging & clicking
let press = null;
stageEl.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || menuOpen) return;
  if (!inBoxes(e.clientX, e.clientY)) return;
  press = { x: e.clientX, y: e.clientY, moved: false, onBubble: e.target === bubbleEl };
});
bubbleEl.addEventListener('mousedown', (e) => { if (e.button === 0 && !menuOpen) press = { x: e.clientX, y: e.clientY, moved: false, onBubble: true }; });
window.addEventListener('mousemove', async (e) => {
  if (!press || press.moved || press.onBubble) return;
  if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < 4) return;
  press.moved = true;
  beginDrag();
  try { await win.startDragging(); } catch (err) { console.warn(err); }
  clearTimeout(dragEndTimer);
  dragEndTimer = setTimeout(finishDrag, 400);
});
window.addEventListener('mouseup', () => { const p = press; press = null; if (p && !p.moved) onPetClick(); });

function beginDrag() {
  dragging = true; clearTimers(); sprite.setFlip(false); setState('idle');
  sprite.mover.dataset.motion = 'lifted';
}
async function finishDrag() {
  if (!dragging) return;
  dragging = false; press = null;
  const mon = await monitorAtWindow();
  if (mon) { const c = clampToArea(pos.x, pos.y, areaOf(mon)); if (c.x !== pos.x || c.y !== pos.y) await movePet(c.x, c.y); }
  home = { ...pos }; userHome = { ...pos };
  savePosition(); emitCenter(true);
  sprite.render('idle', true);
  resume();
}
win.onMoved(({ payload }) => {
  if (!dragging) return;
  pos = { x: payload.x, y: payload.y };
  clearTimeout(dragEndTimer); dragEndTimer = setTimeout(finishDrag, 300);
  emitCenter(); placeBubble();
});

function onPetClick() {
  hideBubble();
  if (stickyNudge) { stickyNudge = false; emit('nudge-clicked', {}); }
  if (mainVisible) { emit('main-focus', {}); return; }
  openMain();
}
function openMain() {
  const delay = settings.reduceMotion ? 0 : 380;
  hold(sprite.has('wave') ? 'wave' : 'idle', 1500);
  setTimeout(() => { const r = sprite.hitRect(); emit('main-open', { cx: pos.x + (r.x + r.w / 2) * sf, cy: pos.y + (r.y + r.h / 2) * sf }); }, delay);
}

// ---------------------------------------------------------------- context menu
function syncMenu() {
  menuEl.querySelectorAll('[data-act="activity"]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.value === settings.activity)));
  menuEl.querySelector('[data-act="ontop"]').setAttribute('aria-checked', String(settings.alwaysOnTop));
  menuEl.querySelector('[data-act="dnd"]').setAttribute('aria-checked', String(!!settings.dnd));
  menuEl.querySelector('[data-act="dnd1h"]').setAttribute('aria-checked', String((settings.dndUntil || 0) > Date.now()));
}
function openMenu(x, y) {
  syncMenu(); menuEl.hidden = false; menuOpen = true;
  const w = menuEl.offsetWidth, h = menuEl.offsetHeight;
  menuEl.style.left = Math.max(4, Math.min(x, innerWidth - w - 4)) + 'px';
  menuEl.style.top = Math.max(4, Math.min(y, innerHeight - h - 4)) + 'px';
}
function closeMenu() { menuEl.hidden = true; menuOpen = false; }
window.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu(e.clientX, e.clientY); });
window.addEventListener('mousedown', (e) => { if (menuOpen && !menuEl.contains(e.target)) closeMenu(); }, true);
window.addEventListener('blur', closeMenu);
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
menuEl.addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const act = b.dataset.act;
  closeMenu();
  if (act === 'open') { if (mainVisible) emit('main-focus', {}); else openMain(); }
  if (act === 'nap') hold('sleep', 120000);
  if (act === 'activity') await saveSettings({ activity: b.dataset.value });
  if (act === 'ontop') await saveSettings({ alwaysOnTop: !settings.alwaysOnTop });
  if (act === 'dnd') await saveSettings({ dnd: !settings.dnd });
  if (act === 'dnd1h') await saveSettings({ dndUntil: (settings.dndUntil || 0) > Date.now() ? 0 : Date.now() + 3600000 });
  if (act === 'quit') await invoke('quit_app');
});

// ---------------------------------------------------------------- click-through for transparent areas
let ignoring = false;
async function setIgnore(v) { if (v !== ignoring) { ignoring = v; try { await win.setIgnoreCursorEvents(v); } catch { ignoring = !v; } } }
setInterval(async () => {
  try {
    if (dragging || menuOpen || press) return setIgnore(false);
    const c = await cursorPosition();
    await setIgnore(!inBoxes((c.x - pos.x) / sf, (c.y - pos.y) / sf, 6));
  } catch { await setIgnore(false); }
}, 60);

// ---------------------------------------------------------------- settings & commands
let loadedPack = null, wasDnd = false;
async function applySettings(next, first = false) {
  const prev = settings;
  settings = next;
  document.body.classList.toggle('reduce-motion', !!settings.reduceMotion);
  sprite.setSize(settings.petSize);
  sprite.setOutfit(cleanOutfit(settings.outfit));
  if (first || prev.alwaysOnTop !== next.alwaysOnTop) { try { await win.setAlwaysOnTop(!!next.alwaysOnTop); } catch {} }
  if (first || loadedPack !== next.petPack) {
    loadedPack = next.petPack;
    try { sprite.setPack(await loadPack(next.petPack)); } catch (e) { console.error(e); }
    if (!first) sprite.render('idle', true);
  }
  if (!first && (prev.activity !== next.activity || isDnd(prev) !== isDnd(next) || prev.presenceMirror !== next.presenceMirror)) resume();
  wasDnd = isDnd(settings);
  syncMenu(); placeBubble();
}
onSettings((s) => applySettings(s));
setInterval(() => { if (isDnd(settings) !== wasDnd) { wasDnd = isDnd(settings); resume(); } syncMenu(); }, 15000);   // a timed do-not-disturb ended

// Commands: from the Pet page, from your partner (already checked in the main window), and reminders.
listen('pet-command', (e) => {
  const c = e.payload || {};
  if (c.remote && (!settings.remoteControl || isDnd(settings))) return;
  if (c.state === 'idle') return resume();
  if (c.state === 'come') return comeToCursor();
  if (c.state === 'home') return goHome();
  if (c.state === 'walk') return startWander(Math.max(level().range, 220), Math.max(level().speed, 110));
  if (!sprite.has(c.state) && c.state !== 'nudge') return;
  hold(c.state, c.ms, !!c.sticky || c.state === 'nudge', c.say || '');
});

// What your partner is doing: asleep when they are offline, typing when they write.
let typingHold = false;
listen('partner-state', (e) => {
  const p = e.payload || {};
  const prev = partner;
  partner = { active: !!p.active, online: p.online !== false, typing: !!p.typing };
  if (dragging || menuOpen || stickyNudge) return;
  const m = mirror();
  if (m === 'offline') { if (!(prev.active && !prev.online)) hold('sleep', 6 * 3600e3); return; }
  if (prev.active && !prev.online && partner.online && settings.presenceMirror && !isDnd(settings)) { hold('wave', 3200); return; }   // welcome back
  if (m === 'typing') { typingHold = true; hold('typing', 5000); return; }
  if (typingHold) { typingHold = false; resume(); }
});
listen('main-visibility', (e) => {
  const visible = !!e.payload?.visible;
  if (visible === mainVisible) return;
  mainVisible = visible;
  if (!visible && !settings.reduceMotion) hold('wave', 1100);
});
listen('request-pet-center', () => emitCenter(true));

// ---------------------------------------------------------------- start
new ResizeObserver(() => {
  if (sprite.pack && sprite.state) sprite.render(sprite.state, true);
}).observe(stageEl);

(async function init() {
  try {
    sf = (await win.scaleFactor()) || 1;
    const sz = await win.outerSize();
    winSize = {
      w: sz.width > 0 ? sz.width : Math.round(320 * sf),
      h: sz.height > 0 ? sz.height : Math.round(340 * sf),
    };
    await applySettings(settings, true);
    await restorePosition();
    await win.show();
    if (settings.alwaysOnTop) { try { await win.setAlwaysOnTop(true); } catch {} }
    await frame();
    sprite.render('idle', true);
    hold('wave', 2200);
    emitCenter(true);
    emit('request-partner-state', {});
  } catch (e) {
    console.error('Pet failed to start', e);
    try { await win.show(); } catch {}
  }
})();
