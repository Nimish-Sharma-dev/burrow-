// Cosmetics: hats, glasses, neck items and held props are small SVG drawings attached to anchor points
// that each pet pack defines per pose (head, eyes, neck, side). Skins recolour the body.
const INK = '#4a2f1c';
const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none" stroke="${INK}" stroke-width="3.2" stroke-linejoin="round" stroke-linecap="round">${inner}</svg>`;

export const SLOTS = [
  { id: 'hat', label: 'Hat', anchor: 'head' },
  { id: 'glasses', label: 'Glasses', anchor: 'eyes' },
  { id: 'neck', label: 'Neck', anchor: 'neck' },
  { id: 'held', label: 'Held', anchor: 'side' },
];

// origin = the point of the drawing that sits on the anchor (fraction of its box). dx/dy shift in anchor widths.
export const ITEMS = {
  beanie: { slot: 'hat', name: 'Beanie', starter: true, origin: [0.5, 0.88], scale: 1.0,
    art: svg('<path d="M12 72Q12 24 50 24Q88 24 88 72Z" fill="#e0645c"/><path d="M30 30v40M50 25v45M70 30v40" stroke="#b9453f" stroke-width="2.6"/><rect x="8" y="66" width="84" height="18" rx="9" fill="#f4e3c6"/><circle cx="50" cy="17" r="11" fill="#fff"/>') },
  partyhat: { slot: 'hat', name: 'Party hat', origin: [0.5, 0.92], scale: 0.85,
    art: svg('<path d="M50 6L84 86H16Z" fill="#9a6fd1"/><path d="M30 52l40 14M24 70l54 12M38 34l26 8" stroke="#fff" stroke-width="3.6"/><circle cx="50" cy="8" r="7" fill="#f2c14e"/>') },
  crown: { slot: 'hat', name: 'Crown', origin: [0.5, 0.95], scale: 0.8,
    art: svg('<path d="M14 80L14 36L34 56L50 26L66 56L86 36L86 80Z" fill="#f2c14e"/><rect x="14" y="70" width="72" height="12" rx="3" fill="#e0a62f"/><circle cx="50" cy="48" r="5" fill="#e0645c"/><circle cx="28" cy="62" r="3.6" fill="#4f8fd6"/><circle cx="72" cy="62" r="3.6" fill="#4fae7b"/>') },
  bow: { slot: 'hat', name: 'Ribbon bow', origin: [0.5, 0.5], scale: 0.55, dx: 0.34, dy: -0.04, rot: 14,
    art: svg('<path d="M50 50L10 26V74Z" fill="#f0908a"/><path d="M50 50L90 26V74Z" fill="#f0908a"/><circle cx="50" cy="50" r="10" fill="#e0645c"/>') },
  nightcap: { slot: 'hat', name: 'Night cap', auto: true, origin: [0.45, 0.9], scale: 0.95,
    art: svg('<path d="M16 80C14 40 34 24 56 24C74 24 84 36 86 50C88 62 92 70 94 76L84 78C80 66 74 58 64 58C54 58 50 68 50 80Z" fill="#5b7fd6"/><rect x="10" y="72" width="44" height="14" rx="7" fill="#f4e3c6"/><circle cx="92" cy="80" r="9" fill="#fff"/><path d="M30 40l22-6M26 54l30-6" stroke="#fff" stroke-width="3" opacity=".7"/>') },

  roundglasses: { slot: 'glasses', name: 'Round glasses', starter: true, origin: [0.5, 0.5], scale: 1.0,
    art: svg('<circle cx="27" cy="50" r="20" fill="#ffffff55" stroke-width="4.2"/><circle cx="73" cy="50" r="20" fill="#ffffff55" stroke-width="4.2"/><path d="M47 48Q50 44 53 48" stroke-width="4"/><path d="M7 46L1 40M93 46L99 40" stroke-width="3.4"/>') },
  sunglasses: { slot: 'glasses', name: 'Sunglasses', origin: [0.5, 0.5], scale: 1.0,
    art: svg('<rect x="6" y="34" width="38" height="28" rx="12" fill="#2b2b3a"/><rect x="56" y="34" width="38" height="28" rx="12" fill="#2b2b3a"/><path d="M44 42H56" stroke-width="4"/><path d="M13 42l9-3M63 42l9-3" stroke="#fff" stroke-width="2.6"/>') },
  heartglasses: { slot: 'glasses', name: 'Heart glasses', origin: [0.5, 0.5], scale: 1.0,
    art: svg('<path d="M27 70C10 58 8 44 18 38C23 35 27 38 27 42C27 38 31 35 36 38C46 44 44 58 27 70Z" fill="#f0908a"/><path d="M73 70C56 58 54 44 64 38C69 35 73 38 73 42C73 38 77 35 82 38C92 44 90 58 73 70Z" fill="#f0908a"/><path d="M42 48Q50 42 58 48" stroke-width="3.6"/>') },

  scarf: { slot: 'neck', name: 'Red scarf', starter: true, origin: [0.5, 0.3], scale: 1.0,
    art: svg('<path d="M8 28Q50 58 92 28L92 52Q50 82 8 52Z" fill="#e0645c"/><path d="M26 38v22M44 45v22M62 45v22M80 38v22" stroke="#f4e3c6" stroke-width="3.2"/><path d="M66 62L86 60L92 98L70 94Z" fill="#e0645c"/><path d="M72 76l17-2" stroke="#f4e3c6" stroke-width="3.2"/>') },
  bowtie: { slot: 'neck', name: 'Bow tie', origin: [0.5, 0.35], scale: 0.62,
    art: svg('<path d="M50 50L10 28V72Z" fill="#2f3a5f"/><path d="M50 50L90 28V72Z" fill="#2f3a5f"/><rect x="42" y="38" width="16" height="24" rx="5" fill="#4f5d8f"/>') },
  bandana: { slot: 'neck', name: 'Bandana', origin: [0.5, 0.2], scale: 0.95,
    art: svg('<path d="M8 22Q50 40 92 22L50 92Z" fill="#4f8fd6"/><circle cx="34" cy="38" r="3" fill="#fff" stroke="none"/><circle cx="50" cy="48" r="3" fill="#fff" stroke="none"/><circle cx="66" cy="38" r="3" fill="#fff" stroke="none"/><circle cx="50" cy="66" r="3" fill="#fff" stroke="none"/>') },

  balloon: { slot: 'held', name: 'Balloon', origin: [0.5, 0.98], scale: 1.0,
    art: svg('<path d="M50 96Q42 84 52 76Q60 68 50 60" stroke-width="2.4"/><ellipse cx="50" cy="32" rx="23" ry="29" fill="#e0645c"/><path d="M45 61l5 7 5-7z" fill="#b9453f"/><path d="M38 20Q42 12 50 11" stroke="#fff" stroke-width="3.2"/>') },
  flower: { slot: 'held', name: 'Daisy', origin: [0.5, 0.98], scale: 0.7,
    art: svg('<path d="M50 96V50" stroke="#4fae7b" stroke-width="4.2"/><path d="M50 78Q70 70 78 82Q62 90 50 78Z" fill="#7bc88f"/><g fill="#fff"><ellipse cx="50" cy="22" rx="9" ry="14"/><ellipse cx="50" cy="52" rx="9" ry="14"/><ellipse cx="35" cy="37" rx="14" ry="9"/><ellipse cx="65" cy="37" rx="14" ry="9"/></g><circle cx="50" cy="37" r="9" fill="#f2c14e"/>') },
  mug: { slot: 'held', name: 'Warm mug', origin: [0.5, 0.97], scale: 0.62,
    art: svg('<path d="M30 40H70V80Q70 92 58 92H42Q30 92 30 80Z" fill="#f4e3c6"/><path d="M70 50H80Q88 50 88 60Q88 72 70 72" /><path d="M42 30Q38 22 44 16M54 30Q50 22 56 14" stroke="#b9a58c" stroke-width="3"/><path d="M30 52H70" stroke="#e0645c" stroke-width="5"/>') },
};

export const SKINS = {
  classic: { name: 'Classic', swatch: '#d9a066', filter: '' },
  cocoa: { name: 'Cocoa', swatch: '#8a5a3a', filter: 'brightness(.8) saturate(1.1) hue-rotate(-6deg)' },
  snow: { name: 'Snow', swatch: '#f1e9df', filter: 'saturate(.22) brightness(1.17)' },
  rose: { name: 'Rose', swatch: '#e79aa0', filter: 'hue-rotate(-32deg) saturate(1.05) brightness(1.04)' },
  mint: { name: 'Mint', swatch: '#8fcfae', filter: 'hue-rotate(78deg) saturate(.85) brightness(1.03)' },
  blueberry: { name: 'Blueberry', swatch: '#8296e0', filter: 'hue-rotate(158deg) saturate(.85) brightness(.98)' },
};
export const STARTER_SKINS = ['classic', 'cocoa', 'snow'];

/** Mood items shown automatically when the slot is empty. */
export const MOOD_HATS = { sleep: 'nightcap', celebrate: 'partyhat' };

export const DEFAULT_OUTFIT = { hat: '', glasses: '', neck: '', held: '', skin: 'classic', mood: true };
export const STARTER_ITEMS = Object.entries(ITEMS).filter(([, v]) => v.starter).map(([k]) => k);
export const GIFTABLE = Object.entries(ITEMS).filter(([, v]) => !v.auto).map(([k]) => k);

const urls = new Map();
export function artUrl(id) {
  if (!urls.has(id)) urls.set(id, 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(ITEMS[id].art));
  return urls.get(id);
}
export const itemName = (id) => ITEMS[id]?.name || SKINS[id]?.name || id;

export function cleanOutfit(o) {
  const out = { ...DEFAULT_OUTFIT };
  if (o && typeof o === 'object') {
    for (const s of SLOTS) if (o[s.id] && ITEMS[o[s.id]]?.slot === s.id && !ITEMS[o[s.id]].auto) out[s.id] = o[s.id];
    if (SKINS[o.skin]) out.skin = o.skin;
    out.mood = o.mood !== false;
  }
  return out;
}

/** Positioned <img> markup for every worn item on one pose. `scale` = display px per pose px. */
export function cosmeticsHtml(stateName, def, outfit, scale) {
  if (!outfit || !def.anchors) return '';
  let html = '';
  for (const slot of ['held', 'neck', 'glasses', 'hat']) {
    let id = outfit[slot];
    if (slot === 'hat' && !id && outfit.mood !== false) id = MOOD_HATS[stateName];
    if (!id || !ITEMS[id] || (def.hide || []).includes(slot)) continue;
    const item = ITEMS[id], a = def.anchors[SLOTS.find((x) => x.id === slot).anchor];
    if (!a) continue;
    const w = a.w * (item.scale || 1);
    const left = (a.x + (item.dx || 0) * a.w - item.origin[0] * w) * scale, top = (a.y + (item.dy || 0) * a.w - item.origin[1] * w) * scale;
    const rot = (a.rot || 0) + (item.rot || 0);
    html += `<img class="pet-cos cos-${slot}" draggable="false" alt="" src="${artUrl(id)}" style="left:${left}px;top:${top}px;width:${w * scale}px;height:${w * scale}px;transform-origin:${item.origin[0] * 100}% ${item.origin[1] * 100}%;transform:rotate(${rot}deg)">`;
  }
  return html;
}
