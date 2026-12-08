// Loads pet packs (the bundled hamster, or packs from the user's pets folder).
// A pack = manifest.json + images. See docs/PET_PACKS.md.
import { invoke } from '@tauri-apps/api/core';

export const BUNDLED_ID = 'hamster';

// The fixed state names the app understands. A pack may implement any subset.
export const STATES = [
  'idle', 'wave', 'sleep', 'walk', 'typing',
  'nudge', 'listening', 'celebrate', 'confused', 'snack',
];

export const STATE_LABELS = {
  idle: 'Idle', wave: 'Wave', sleep: 'Sleep', walk: 'Walk', typing: 'Typing',
  nudge: 'Nudge', listening: 'Listening', celebrate: 'Celebrate', confused: 'Confused', snack: 'Snack',
};

export async function listPacks() {
  const bundled = { id: BUNDLED_ID, name: 'Hamster', author: 'Burrow', bundled: true, error: null };
  let user = [];
  try { user = await invoke('list_pet_packs'); } catch (e) { console.warn('list_pet_packs failed', e); }
  return [bundled, ...user.filter((p) => p.id !== BUNDLED_ID)];
}

export async function loadPack(id) {
  try {
    if (id === BUNDLED_ID) {
      const base = '/pets/hamster/';
      const manifest = await (await fetch(base + 'manifest.json')).json();
      return normalise(manifest, (rel) => base + rel);
    }
    const { manifest, files } = await invoke('read_pet_pack', { id });
    return normalise(manifest, (rel) => files[rel.replace(/\\/g, '/')] || '');
  } catch (e) {
    console.warn(`Pack "${id}" failed to load, using the default pet.`, e);
    if (id !== BUNDLED_ID) return loadPack(BUNDLED_ID);
    throw e;
  }
}

function num(v, d) { return Number.isFinite(v) ? v : d; }

// Validates a manifest and resolves image paths. Never throws for missing states:
// anything absent falls back to the idle pose.
function normalise(m, resolve) {
  if (!m || typeof m !== 'object' || !m.states || !m.states.idle) {
    throw new Error('Pack needs at least an "idle" state');
  }
  const states = {};
  const missing = [];
  for (const name of STATES) {
    const s = m.states[name];
    if (!s || !s.image) { missing.push(name); continue; }
    const [w, h] = s.size || [0, 0];
    states[name] = {
      image: resolve(s.image),
      w: num(w, 0), h: num(h, 0),
      feet: Array.isArray(s.feet) ? s.feet : [w / 2, h],
      motion: s.motion || null,
      anchors: s.anchors && typeof s.anchors === 'object' ? s.anchors : null,
      hide: Array.isArray(s.hide) ? s.hide : [],
      facing: s.facing || 'right',
      // Sprite strip support: frames laid out left-to-right in one image.
      frames: num(s.frames, 1), fps: num(s.fps, 8),
      effects: (s.effects || []).filter((f) => f && f.image).map((f) => ({
        image: resolve(f.image), x: num(f.x, 0), y: num(f.y, 0), w: num(f.w, 0), h: num(f.h, 0),
        anim: f.anim || 'pop', delay: num(f.delay, 0),
      })),
    };
  }
  return {
    id: m.id || 'pack',
    name: m.name || 'Pet',
    author: m.author || '',
    referenceHeight: num(m.referenceHeight, states.idle.h || 300),
    states,
    missing,
  };
}
