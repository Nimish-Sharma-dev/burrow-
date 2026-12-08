// Pure rules for the connected pet. No window or network code here, so they can be tested on their own.

export const ALLOWED_STATES = new Set(['wave', 'idle', 'sleep', 'walk', 'celebrate', 'snack', 'confused', 'listening', 'typing']);
export const MAX_REMOTE_MS = 20000;

/** Do not disturb is on (switched on, or switched on for a set time that has not passed). */
export const isDnd = (s, now = Date.now()) => !!s.dnd || (Number(s.dndUntil) || 0) > now;

/**
 * May a live command from your partner run on this pet?
 * Do not disturb always wins. Moving the pet needs its own permission.
 */
export function authorize(cmd, s, now = Date.now()) {
  if (!cmd || typeof cmd.state !== 'string') return { ok: false, reason: 'invalid' };
  if (isDnd(s, now)) return { ok: false, reason: 'dnd' };
  if (cmd.state === 'come' || cmd.state === 'home') return s.remoteMove ? { ok: true } : { ok: false, reason: 'move' };
  if (!s.remoteControl) return { ok: false, reason: 'control' };
  if (!ALLOWED_STATES.has(cmd.state)) return { ok: false, reason: 'unknown' };
  return { ok: true };
}

export const clampMs = (ms, fallback = 4000) => Math.min(Math.max(Number(ms) || fallback, 1000), MAX_REMOTE_MS);

/** Minimum gap between accepted commands, so a partner cannot flood your pet. */
export class RateLimiter {
  constructor(gapMs = 1500) { this.gap = gapMs; this.last = -Infinity; }
  allow(now = Date.now()) { if (now - this.last < this.gap) return false; this.last = now; return true; }
}

/**
 * What your pet should show about your partner: 'offline' (sleep), 'typing', 'online', or null when
 * mirroring is off, do-not-disturb is on, or you are not connected.
 */
export function mirrorState(partner, s, now = Date.now()) {
  if (!s.presenceMirror || isDnd(s, now) || !partner || !partner.active) return null;
  if (!partner.online) return 'offline';
  return partner.typing ? 'typing' : 'online';
}

/**
 * Where to put the pet window so the pet stands just beside the cursor.
 * All numbers are physical pixels. `feet` is where the pet touches the ground inside its window (CSS px).
 */
export function comeTarget(cursor, win, sf, area, feet = { x: 150, y: 300 }) {
  let x = cursor.x - feet.x * sf + 120 * sf;
  let y = cursor.y - feet.y * sf + 70 * sf;
  const mx = 60 * sf, my = 40 * sf;
  x = Math.min(Math.max(x, area.x - mx), area.x + area.w - win.w + mx);
  y = Math.min(Math.max(y, area.y - my), area.y + area.h - win.h + my);
  return { x, y };
}

/** Short text a pet bubble shows for a delivery. */
export function describeDelivery(item, nameOf = (id) => 'Your partner') {
  const who = item.fromName || 'Your partner';
  if (item.type === 'gift') return `${who} sent you a gift!`;
  if (item.type === 'reminder') return `Reminder: ${(item.text || '').slice(0, 60)}`;
  if (item.kind === 'ping') return item.text ? `${who}: ${item.text.slice(0, 70)}` : `${who} says hi!`;
  if (item.kind === 'note') return `${who} pointed at a note${item.text ? ': ' + item.text.slice(0, 60) : ''}`;
  return `${who}: ${(item.text || 'look at this').slice(0, 70)}`;
}
