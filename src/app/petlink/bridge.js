// Runs in the main window (which holds the connection) and talks to the pet window.
// It applies your consent rules, delivers nudges and gifts, and tells the pet what your partner is doing.
import { emit, listen } from '@tauri-apps/api/event';
import { sync } from '../sync/index.js';
import { loadSettings, onSettings } from '../../shared/settings.js';
import { authorize, isDnd, RateLimiter, clampMs, describeDelivery } from '../../shared/petlogic.js';

export function startPetBridge({ navigate }) {
  let settings = loadSettings();
  const limiter = new RateLimiter(1500);
  const listeners = new Set();
  const fire = (k, d) => listeners.forEach((f) => { try { f(k, d); } catch (e) { console.error(e); } });
  let partnerPerms = null;
  const pending = []; let showing = null;
  let lastState = '';

  const name = (id) => sync.chat.nameOf(id);

  // ---------------------------------------------------------------- what your partner is doing
  function partnerState() {
    if (!sync.enabled) return { active: false };
    const p = sync.partner;
    const writing = Date.now() - (sync.lastPartnerWrite || 0) < 4000;
    return { active: sync.status === 'online' && !!p, online: !!p?.online, typing: !!p?.online && (sync.chat.partnerTyping || writing), name: p?.name || '' };
  }
  function pushPartnerState(force = false) {
    const st = partnerState(), j = JSON.stringify(st);
    if (!force && j === lastState) return;
    lastState = j; emit('partner-state', st); fire('partner', st);
  }
  setInterval(() => pushPartnerState(), 1500);   // lets "typing" fall back to "online" once they stop
  listen('request-partner-state', () => pushPartnerState(true));

  // ---------------------------------------------------------------- telling your partner what you allow
  let permTimer = null;
  function announcePerms() {
    clearTimeout(permTimer);
    permTimer = setTimeout(() => {
      if (sync.enabled && sync.caughtUp && sync.partner?.online) sync.sendPetCmd({ kind: 'perm', anim: !!settings.remoteControl, move: !!settings.remoteMove, dnd: isDnd(settings) });
    }, 300);
  }
  onSettings((s) => { settings = s; announcePerms(); pushPartnerState(true); });
  setInterval(announcePerms, 30000);

  // ---------------------------------------------------------------- live commands from your partner
  function onCmd({ cmd }) {
    if (!cmd) return;
    if (cmd.kind === 'perm') { partnerPerms = { anim: !!cmd.anim, move: !!cmd.move, dnd: !!cmd.dnd }; fire('perms'); return; }
    if (cmd.kind === 'event') {
      if (cmd.event === 'task-done' && settings.presenceMirror && !isDnd(settings) && limiter.allow()) emit('pet-command', { state: 'celebrate', ms: 3500 });
      return;
    }
    if (!authorize(cmd, settings).ok || !limiter.allow()) return;      // do not disturb always wins
    emit('pet-command', { state: cmd.state, ms: clampMs(cmd.ms) });
    fire('received', { cmd });
  }

  /** Send a command to your partner's pet, if they allow it. */
  function sendCommand(state) {
    if (!sync.enabled || !sync.partner) return { ok: false, reason: 'Connect to your partner first.' };
    if (sync.status !== 'online') return { ok: false, reason: 'You are offline.' };
    if (!sync.partner.online) return { ok: false, reason: `${sync.partner.name} is offline right now.` };
    const who = sync.partner.name;
    if (partnerPerms?.dnd) return { ok: false, reason: `${who} has Do Not Disturb on.` };
    if ((state === 'come' || state === 'home') && partnerPerms && !partnerPerms.move) return { ok: false, reason: `${who} has not allowed moving their pet.` };
    if (state !== 'come' && state !== 'home' && partnerPerms && !partnerPerms.anim) return { ok: false, reason: `${who} has paused remote control.` };
    return sync.sendPetCmd({ state }) ? { ok: true } : { ok: false, reason: 'Could not send. Try again in a moment.' };
  }

  // ---------------------------------------------------------------- nudges, gifts and reminders delivered by the pet
  function showNext() {
    if (showing || !pending.length) return;
    showing = pending[0];
    emit('pet-command', { state: 'nudge', sticky: true, ms: 10 * 60 * 1000, say: describeDelivery(showing) });
  }
  function deliver(item) {
    if (item.type !== 'reminder' && isDnd(settings)) { fire('inbox'); return; }   // kept in the inbox, but the pet stays quiet
    pending.push(item); fire('inbox'); showNext();
  }
  sync.pet.on((kind, d) => { if (kind === 'incoming') deliver({ ...d, fromName: name(d.from) }); else fire('inbox'); });
  listen('nudge-clicked', () => {
    if (!showing) return;
    const it = pending.shift(); showing = null;
    sync.pet.markRead();
    navigate(it);
    if (pending.length) setTimeout(showNext, 1200);
  });

  sync.on((kind, d) => {
    if (kind === 'petcmd') onCmd(d);
    else if (kind === 'presence' || kind === 'status' || kind === 'config' || kind === 'partner-active') { pushPartnerState(); if (kind !== 'partner-active') announcePerms(); }
  });
  sync.chat.on((k) => { if (k === 'typing') pushPartnerState(); });

  return {
    on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    partnerPerms: () => partnerPerms,
    sendCommand, deliverLocal: deliver, pushPartnerState,
    pendingCount: () => pending.length,
  };
}
