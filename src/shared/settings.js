// Settings shared by the pet window and the main window.
// Stored in localStorage (same origin for both windows) and broadcast with a Tauri event.
import { emit, listen } from '@tauri-apps/api/event';

const KEY = 'burrow.settings.v1';

export const DEFAULTS = {
  activity: 'normal',      // 'calm' | 'normal' | 'lively'
  alwaysOnTop: true,
  petSize: 170,            // CSS px height of the idle pose
  reduceMotion: false,
  petPack: 'hamster',      // bundled pack id, or a folder name in the pets folder
  remoteControl: true,     // let your partner trigger animations on your pet
  remoteMove: false,       // let your partner call your pet over to your cursor, or send it home
  dnd: false,              // do not disturb: no commands, nudges or gifts reach your pet
  dndUntil: 0,             // do not disturb until this time (ms), 0 = off
  presenceMirror: true,    // your pet reflects whether your partner is online or typing
  outfit: { hat: '', glasses: '', neck: '', held: '', skin: 'classic', mood: true },
};

export function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { ...DEFAULTS, ...raw };
  } catch {
    return { ...DEFAULTS };
  }
}

export async function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch {}
  await emit('settings-changed', next);
  return next;
}

export function onSettings(cb) {
  return listen('settings-changed', (e) => cb(e.payload));
}

export const ACTIVITY = {
  calm:   { label: 'Calm',   blurb: 'Stays put. Mostly sits and naps.' },
  normal: { label: 'Normal', blurb: 'Short walks and the odd snack.' },
  lively: { label: 'Lively', blurb: 'Wanders a lot, cheers and snacks often.' },
};
