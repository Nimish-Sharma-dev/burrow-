// Renders one pet state into an element: pose image + effect layers + shadow,
// with motion handled by CSS classes (see pet.css).
import { cosmeticsHtml, SKINS } from './cosmetics.js';

export class PetSprite {
  constructor(root) {
    this.root = root;
    root.classList.add('pet-stage');
    root.innerHTML = `
      <div class="pet-shadow"></div>
      <div class="pet-mover"><div class="pet-body"></div></div>`;
    this.shadow = root.querySelector('.pet-shadow');
    this.mover = root.querySelector('.pet-mover');
    this.body = root.querySelector('.pet-body');
    this.pack = null;
    this.state = null;
    this.size = 170;
    this.flip = false;
    this.outfit = null;
    this.footX = 0.5;   // feet position inside the stage (fraction of width)
    this.footY = 0.88;  // fraction of height
  }

  setPack(pack) { this.pack = pack; if (this.state) this.render(this.state, true); }
  setSize(px) { this.size = px; if (this.state) this.render(this.state, true); }
  setOutfit(o) { this.outfit = o; if (this.state) this.render(this.state, true); }
  setFlip(f) { this.flip = f; this.mover.classList.toggle('flip', f); }

  has(state) { return !!(this.pack && this.pack.states[state]); }

  render(name, force = false) {
    if (!this.pack) return;
    const def = this.pack.states[name] || this.pack.states.idle;
    const key = this.pack.states[name] ? name : 'idle';
    if (!force && key === this.state) return;
    const missing = !this.pack.states[name];
    this.state = name;

    const s = this.size / this.pack.referenceHeight;
    const w = def.w * s, h = def.h * s;
    const rect = this.root.getBoundingClientRect();
    const sw = rect.width || this.root.clientWidth || window.innerWidth || 320;
    const sh = rect.height || this.root.clientHeight || window.innerHeight || 340;
    const fx = sw * this.footX, fy = sh * this.footY;
    const left = fx - def.feet[0] * s, top = fy - def.feet[1] * s;

    this.body.style.cssText = `left:${left}px;top:${top}px;width:${w}px;height:${h}px;`;
    this.mover.style.transformOrigin = `${fx}px ${fy}px`;
    this.mover.className = 'pet-mover' + (this.flip ? ' flip' : '');
    // Pack-defined motion, otherwise a gentle bounce for a missing state.
    const motion = missing ? 'bounce' : (def.motion || 'breathe');
    this.mover.dataset.motion = motion;
    this.mover.dataset.state = name;

    const skin = SKINS[this.outfit?.skin]?.filter || '';
    let html = `<img class="pet-img" draggable="false" alt="" src="${def.image}" style="width:100%;height:100%${skin ? ';filter:' + skin : ''}">`;
    html += cosmeticsHtml(name, def, this.outfit, s);
    for (const e of def.effects) {
      html += `<img class="pet-fx fx-${e.anim}" draggable="false" alt="" src="${e.image}"
        style="left:${e.x * s}px;top:${e.y * s}px;width:${e.w * s}px;height:${e.h * s}px;animation-delay:${e.delay}s">`;
    }
    this.body.innerHTML = html;

    // Shadow sits under the feet and scales with the pose width.
    const sw2 = Math.max(w * 0.8, 40);
    this.shadow.style.cssText = `left:${fx - sw2 / 2}px;top:${fy - 6}px;width:${sw2}px;height:14px;`;

    // Short pop when the pose changes, so swaps feel soft instead of snapping.
    this.body.classList.remove('swap'); void this.body.offsetWidth; this.body.classList.add('swap');
  }

  /** Union rectangle of the visible pet in viewport CSS px (for click-through hit testing). */
  hitRect() {
    const r = this.body.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }
}
