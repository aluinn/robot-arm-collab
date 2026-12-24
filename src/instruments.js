// Small canvas instruments for the panels. Each draws real state: nothing here is decoration only.
import { STRUCTURES } from './structures.js';

const MONO = '500 9px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const TAU = Math.PI * 2;
const LINE = 'rgba(255,255,255,0.09)', DIM = 'rgba(255,255,255,0.38)', INK = 'rgba(255,255,255,0.92)';

/** A canvas with a fixed CSS size, sharp on high-density screens. */
export function instrument(w, h) {
  const c = document.createElement('canvas'), k = Math.min(3, window.devicePixelRatio || 1);
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.style.width = `${w}px`; c.style.height = `${h}px`;
  const g = c.getContext('2d');
  g.scale(k, k);
  return { c, g, w, h };
}

const line = (g, x0, y0, x1, y1) => { g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };

/** Plan view: base angle, gripper and blocks. Front of the arm points down, as in the Top camera. */
export function drawRadar({ g, w, h }, arm, tcp, blocks) {
  g.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2, R = w / 2 - 1, k = (R - 9) / 1.1;
  g.lineWidth = 1;
  for (let i = 0; i < 72; i++) {
    const a = i / 72 * TAU, major = i % 6 === 0;
    g.strokeStyle = major ? 'rgba(255,255,255,0.7)' : 'rgba(255,255,255,0.2)';
    const r0 = R - (major ? 6 : 4);
    line(g, cx + Math.sin(a) * r0, cy + Math.cos(a) * r0, cx + Math.sin(a) * R, cy + Math.cos(a) * R);
  }
  g.strokeStyle = LINE;
  for (const r of [0.35, 0.7, 1.05]) { g.beginPath(); g.arc(cx, cy, r * k, 0, TAU); g.stroke(); }
  for (const b of blocks) {
    const p = b.body.position;
    if (Math.hypot(p.x, p.z) > 1.1) continue;
    g.fillStyle = `#${b.spec.color.toString(16).padStart(6, '0')}`;
    g.fillRect(cx + p.x * k - 2.5, cy + p.z * k - 2.5, 5, 5);
  }
  const x = cx + tcp.x * k, y = cy + tcp.z * k;
  g.strokeStyle = INK;
  line(g, cx, cy, x, y);
  g.fillStyle = INK;
  g.beginPath(); g.arc(cx, cy, 2.5, 0, TAU); g.fill();
  g.strokeStyle = '#ff7a30';
  g.lineWidth = 1.5;
  g.beginPath(); g.arc(x, y, 4.5, 0, TAU); g.stroke();
}

/** Tool height over the last seconds. `buf` is a ring buffer, `head` the next write position. */
export function drawTrace({ g, w, h }, buf, head, max) {
  g.clearRect(0, 0, w, h);
  const top = 4, bottom = h - 13, n = buf.length;
  g.lineWidth = 1;
  g.strokeStyle = LINE;
  for (let i = 0; i <= 24; i++) { const x = 0.5 + i * (w - 1) / 24; line(g, x, top, x, bottom); }
  const at = (i) => bottom - Math.min(1, buf[(head + i) % n] / max) * (bottom - top - 3);
  g.beginPath();
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * (w - 5); if (i) g.lineTo(x, at(i)); else g.moveTo(x, at(i)); }
  g.strokeStyle = '#4a9dff';
  g.lineWidth = 1.5;
  g.stroke();
  g.lineTo(w - 5, bottom); g.lineTo(0, bottom);
  const fill = g.createLinearGradient(0, top, 0, bottom);
  fill.addColorStop(0, 'rgba(74,157,255,0.3)'); fill.addColorStop(1, 'rgba(74,157,255,0)');
  g.fillStyle = fill; g.fill();
  g.fillStyle = '#fff';
  g.beginPath(); g.arc(w - 5, at(n - 1), 2.5, 0, TAU); g.fill();
  g.font = MONO; g.textBaseline = 'alphabetic';
  g.fillStyle = DIM; g.textAlign = 'left'; g.fillText('12 S AGO', 0, h - 1);
  g.fillStyle = INK; g.textAlign = 'right'; g.fillText('NOW', w, h - 1);
}

const CHANNELS = [['BASE', 1], ['SHLD', 2], ['ELBW', 3], ['WRST', 4], ['GRIP', 6]];   // label, index in a recorded event
const COLS = 36;

/** How much each joint moves in each slice of a recording, as levels from 0 to 1. */
export function activity(events, steps) {
  const out = CHANNELS.map(() => new Float32Array(COLS));
  for (let i = 1; i < events.length; i++) {
    const col = Math.min(COLS - 1, Math.floor(events[i][0] / steps * COLS));
    for (let c = 0; c < CHANNELS.length; c++) out[c][col] += Math.abs(events[i][CHANNELS[c][1]] - events[i - 1][CHANNELS[c][1]]);
  }
  for (const row of out) {
    const top = Math.max(...row);
    if (top > 1e-6) for (let i = 0; i < COLS; i++) row[i] = row[i] > 1e-6 ? 0.25 + 0.75 * row[i] / top : 0;
  }
  return out;
}

/** Heat map of a recording: one row per joint, the played part bright. */
export function drawActivity({ g, w, h }, levels, progress) {
  g.clearRect(0, 0, w, h);
  const left = 34, cw = (w - left) / COLS, ch = h / CHANNELS.length;
  g.font = MONO; g.textAlign = 'left'; g.textBaseline = 'middle';
  for (let r = 0; r < CHANNELS.length; r++) {
    g.fillStyle = levels ? '#ff6a5e' : DIM;
    g.fillText(CHANNELS[r][0], 0, (r + 0.5) * ch);
    for (let i = 0; i < COLS; i++) {
      const v = levels ? levels[r][i] : 0, played = (i + 0.5) / COLS <= progress;
      g.fillStyle = v ? `rgba(255,106,94,${(v * (played ? 1 : 0.42)).toFixed(3)})` : `rgba(255,255,255,${played && levels ? 0.1 : 0.05})`;
      g.fillRect(left + i * cw, r * ch + 1, cw - 2, ch - 2);
    }
  }
}

/** Front elevation of a target shape; filled slots are solid. */
export function drawShape({ g, w, h }, slots, filled, current, color) {
  g.clearRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,255,255,0.13)';
  for (let y = 5; y < h; y += 11) for (let x = 5; x < w; x += 11) g.fillRect(x, y, 1, 1);
  if (!slots) {
    g.font = MONO; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#0a0b0d'; g.fillRect(w / 2 - 50, h / 2 - 9, 100, 18);
    g.fillStyle = DIM; g.fillText('PICK A SHAPE', w / 2, h / 2);
    return;
  }
  const top = Math.max(...slots.map((s) => s.y + s.h / 2)), k = Math.min(190, (h - 18) / top), base = h - 8;
  g.lineWidth = 1;
  g.strokeStyle = 'rgba(255,255,255,0.25)';
  line(g, 0, base + 0.5, w, base + 0.5);
  g.font = MONO; g.textAlign = 'center'; g.textBaseline = 'middle';
  slots.forEach((s, i) => {
    const bw = 0.1 * k - 2, bh = s.h * k - 2, x = Math.round(w / 2 + s.x * k - bw / 2) + 0.5, y = Math.round(base - (s.y + s.h / 2) * k + 1) + 0.5;
    g.fillStyle = '#0a0b0d'; g.fillRect(x, y, bw, bh);
    g.globalAlpha = filled && filled[i] ? 0.9 : 0.1;
    g.fillStyle = color; g.fillRect(x, y, bw, bh);
    g.globalAlpha = 1;
    g.strokeStyle = i === current ? '#fff' : color;
    g.strokeRect(x, y, bw, bh);
    if (bh > 11) { g.fillStyle = filled && filled[i] ? '#0a0b0d' : color; g.fillText(String(i + 1), x + bw / 2, y + bh / 2 + 0.5); }
  });
}

/** Tiny pictogram of a shape for the picker buttons. */
export function shapeIcon(slots) {
  const top = Math.max(...slots.map((s) => s.y + s.h / 2)), k = 24 / Math.max(top, 0.36);
  const rects = slots.map((s) => `<rect x="${(16 + (s.x - 0.05) * k + 0.5).toFixed(1)}" y="${(26 - (s.y + s.h / 2) * k).toFixed(1)}" width="${(0.1 * k - 1).toFixed(1)}" height="${(s.h * k - 1).toFixed(1)}"/>`).join('');
  return `<svg viewBox="0 0 32 28" width="32" height="28" fill="none" stroke="currentColor" aria-hidden="true">${rects}</svg>`;
}

export const shortLabel = (key) => STRUCTURES[key].label.replace(/ \(.*/, '');
