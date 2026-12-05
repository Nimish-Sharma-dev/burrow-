// Graph view: every note is a dot, every link a line. Hover to highlight, click to open.
import { store, noteName } from './store.js';

export function mountGraph(host, { onOpen, activePath }) {
  host.innerHTML = '<canvas class="graph" aria-label="Graph of linked notes"></canvas><div class="graph-hint">Scroll to zoom, drag to move. Click a note to open it.</div>';
  const cv = host.querySelector('canvas');
  const ctx = cv.getContext('2d');
  const css = getComputedStyle(document.documentElement);
  const col = (n, fb) => (css.getPropertyValue(n).trim() || fb);

  const notes = store.noteList();
  const idx = new Map(notes.map((n, i) => [n.path, i]));
  const nodes = notes.map((n) => ({ path: n.path, name: noteName(n.path), x: (Math.random() - .5) * 400, y: (Math.random() - .5) * 400, vx: 0, vy: 0, deg: 0 }));
  const edges = [];
  for (const n of notes) for (const l of n.links) {
    const t = store.resolve(l.target); if (!t || !idx.has(t) || t === n.path) continue;
    const a = idx.get(n.path), b = idx.get(t);
    if (!edges.some((e) => (e[0] === a && e[1] === b) || (e[0] === b && e[1] === a))) { edges.push([a, b]); nodes[a].deg++; nodes[b].deg++; }
  }

  let view = { x: 0, y: 0, k: 1 }, hover = -1, drag = null, alpha = 1, raf = 0, w = 0, h = 0, dpr = 1;
  const resize = () => {
    dpr = window.devicePixelRatio || 1;
    const r = host.getBoundingClientRect(); w = r.width; h = r.height;
    cv.width = w * dpr; cv.height = h * dpr; cv.style.width = w + 'px'; cv.style.height = h + 'px';
  };
  const ro = new ResizeObserver(resize); ro.observe(host); resize();

  function step() {
    if (alpha > 0.02) {
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy + 0.01;
        if (d2 > 90000) continue;
        const f = 2600 / d2 * alpha, d = Math.sqrt(d2);
        dx /= d; dy /= d; a.vx += dx * f; a.vy += dy * f; b.vx -= dx * f; b.vy -= dy * f;
      }
      for (const [i, j] of edges) {
        const a = nodes[i], b = nodes[j];
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = (d - 90) * 0.02 * alpha;
        a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f;
      }
      for (const n of nodes) {
        n.vx -= n.x * 0.004 * alpha; n.vy -= n.y * 0.004 * alpha;
        if (n === drag?.node) continue;
        n.x += n.vx; n.y += n.vy; n.vx *= 0.82; n.vy *= 0.82;
      }
      alpha *= 0.985;
    }
    draw();
    raf = requestAnimationFrame(step);
  }

  const toScreen = (n) => [w / 2 + (n.x + view.x) * view.k, h / 2 + (n.y + view.y) * view.k];
  const radius = (n) => 4 + Math.min(n.deg, 8) * 0.9;
  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const lines = col('--line', '#ccc'), ink = col('--ink', '#333'), accent = col('--accent', '#34406b'), muted = col('--muted', '#888');
    const near = new Set();
    if (hover >= 0) { near.add(hover); for (const [a, b] of edges) { if (a === hover) near.add(b); if (b === hover) near.add(a); } }
    ctx.lineWidth = 1;
    for (const [i, j] of edges) {
      const [x1, y1] = toScreen(nodes[i]), [x2, y2] = toScreen(nodes[j]);
      ctx.strokeStyle = hover >= 0 && (i === hover || j === hover) ? accent : lines;
      ctx.globalAlpha = hover >= 0 && !(i === hover || j === hover) ? 0.35 : 1;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    }
    ctx.globalAlpha = 1; ctx.font = '12px "Segoe UI", sans-serif'; ctx.textAlign = 'center';
    nodes.forEach((n, i) => {
      const [x, y] = toScreen(n);
      const dim = hover >= 0 && !near.has(i);
      ctx.globalAlpha = dim ? 0.3 : 1;
      ctx.fillStyle = n.path === activePath ? col('--honey', '#e7a548') : i === hover ? accent : muted;
      ctx.beginPath(); ctx.arc(x, y, radius(n) * Math.max(view.k, 0.6), 0, Math.PI * 2); ctx.fill();
      if (view.k > 0.55 || i === hover) { ctx.fillStyle = ink; ctx.fillText(n.name, x, y + radius(n) * view.k + 14); }
    });
    ctx.globalAlpha = 1;
  }

  const pick = (e) => {
    const r = cv.getBoundingClientRect(); const mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = -1, bd = 1e9;
    nodes.forEach((n, i) => { const [x, y] = toScreen(n); const d = Math.hypot(x - mx, y - my); if (d < Math.max(radius(n) * view.k, 8) + 4 && d < bd) { best = i; bd = d; } });
    return best;
  };
  let moved = false;
  cv.addEventListener('mousemove', (e) => {
    if (drag) {
      moved = true;
      if (drag.node) { drag.node.x += e.movementX / view.k; drag.node.y += e.movementY / view.k; alpha = Math.max(alpha, 0.3); }
      else { view.x += e.movementX / view.k; view.y += e.movementY / view.k; }
      return;
    }
    hover = pick(e); cv.style.cursor = hover >= 0 ? 'pointer' : 'grab';
  });
  cv.addEventListener('mousedown', (e) => { moved = false; const i = pick(e); drag = { node: i >= 0 ? nodes[i] : null, i }; });
  const up = () => {
    if (drag && !moved && drag.node) onOpen(drag.node.path);
    drag = null;
  };
  window.addEventListener('mouseup', up);
  cv.addEventListener('wheel', (e) => { e.preventDefault(); view.k = Math.min(3, Math.max(0.25, view.k * (e.deltaY < 0 ? 1.1 : 0.9))); }, { passive: false });

  raf = requestAnimationFrame(step);
  return () => { cancelAnimationFrame(raf); ro.disconnect(); window.removeEventListener('mouseup', up); };
}
