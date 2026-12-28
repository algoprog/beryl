// SPDX-License-Identifier: AGPL-3.0
// Films and tapes fade: black turns grey, white too, colours get pale, and all of it takes on one colour, mostly red. This looks at some pictures of a
// video and says where the sliders of the picture have to be to bring it back (tone.js). The constants were chosen with 14 videos made of
// known scenes, faded in six ways, and checked with 14 others: the colours come about twice as near to what they were.
import { tone } from './tone.js';

const RED = 0.2126, GREEN = 0.7152, BLUE = 0.0722;
const FEW = 0.002;                 // so many pixels are left out as the darkest and the brightest
const BLACK = 0.01, WHITE = 0.975; // where the others should end,
const NEAR = 0.065;                // and how near to it nothing has faded yet
const SURE = 0.77, DOUBT = 9;      // so much of the contrast is brought back, and brightness only beyond that many steps: a video may just have no black or no white
const OVER = 1.15;                 // how much of the colour that lies over everything is taken away: more than was found, as that is always too little
const FULL = 0.3;                  // how colourful videos are where they are most so: below that they are pale,
const GREY = 0.02;                 // and below this black and white
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), bright = (c) => RED * c[0] + GREEN * c[1] + BLUE * c[2];

/** The part of a picture without bars at its sides: [left, top, right, bottom]. */
function inside({ data, width: w, height: h }) {
  const same = (n, at) => { let a = 255, b = 0; for (let i = 0; i < n; i++) { const k = at(i) * 4, l = RED * data[k] + GREEN * data[k + 1] + BLUE * data[k + 2]; if (l < a) a = l; if (l > b) b = l; } return b - a < 9; }, row = (y) => same(w, (x) => y * w + x), column = (x) => same(h, (y) => y * w + x);
  let t = 0, b = h, l = 0, r = w; while (t < h * 0.4 && row(t)) t++; while (b > h * 0.6 && row(b - 1)) b--; while (l < w * 0.4 && column(l)) l++; while (r > w * 0.6 && column(r - 1)) r--; return [l, t, r, b];
}

/** `pictures`: [{ data: red, green, blue and one more for each pixel, 0 to 255, width, height }]. Returns { light, contrast, colour, warmth, tint }, or null when nothing has faded. */
export function revived(pictures) {
  const px = []; for (const p of pictures) { // all of them together, as scenes are light or dark in themselves
    const [l, t, r, b] = inside(p), had = px.length; let a = 1, z = 0; for (let y = t; y < b; y++) for (let x = l; x < r; x++) { const k = (y * p.width + x) * 4, c = [p.data[k] / 255, p.data[k + 1] / 255, p.data[k + 2] / 255], v = bright(c); if (v < a) a = v; if (v > z) z = v; px.push(c); } if (z - a < 0.08) px.length = had; // nothing is in it
  }
  if (px.length < 1000) return null; const order = px.map(bright).sort((a, b) => a - b), at = (k) => order[Math.min(order.length - 1, Math.floor(k * order.length))], a = at(FEW), b = at(1 - FEW);
  if (a <= BLACK + NEAR && b >= WHITE - NEAR) return null; // black and white are there: if a colour lies over them, it was meant so

  // To black and to white again: gain * x ** power + lift, where 1/2 stays 1/2.
  const down = 0.5 - BLACK, up = WHITE - 0.5; let from = 0.5, to = 2.4; for (let i = 0; i < 40; i++) { const p = (from + to) / 2; if ((0.5 - a ** p) / down < (b ** p - 0.5) / up) from = p; else to = p; }
  const gain = (up + down) / Math.max(0.05, b ** from - a ** from), more = (from < 1 ? -100 : -77) * Math.log2(from), light = clamp(Math.round(Math.sign(more) * Math.max(0, Math.abs(more) - DOUBT)), -60, 60), contrast = clamp(Math.round(SURE * 125 * Math.log2(gain)), 0, 80);

  // The colour that lies over everything: what the dark and the bright parts have in common, as black and white have none. Red and blue, for how bright a part is.
  const curve = tone({ light, contrast }), seen = curve ? px.map((c) => c.map((v) => clamp(curve.gain * v ** curve.power + curve.lift, 0, 1))) : px;
  const [dark, high] = [[0.02, 0.15], [0.85, 0.98]].map(([from, to]) => { const lo = at(from), hi = at(to); let r = 0, d = 0, l = 0; px.forEach((p, i) => { const v = bright(p); if (v < lo || v > hi) return; const c = seen[i], y = bright(c); r += c[0] - y; d += c[2] - y; l += y; }); return [r / l, d / l]; }), size = (v) => Math.hypot(...v);
  const alike = (dark[0] * high[0] + dark[1] * high[1]) / (size(dark) * size(high)), over = alike > 0 ? high.map((v) => v * Math.min(1, size(dark) / size(high)) * alike * OVER) : [0, 0]; let warmth = 0, tint = 0;
  if (size(over) > 0.012) { const r = 1 / (1 + over[0]), b = 1 / (1 + over[1]), g = 1 / (1 - (RED * over[0] + BLUE * over[1]) / GREEN), w = (r / b - 1) / (0.18 + 0.28 * r / b); warmth = clamp(Math.round(100 * w), -80, 80); tint = clamp(Math.round(500 * (r / bright([r, g, b]) / (1 + 0.18 * w) - 1)), -80, 80); }

  // How colourful it is then, where it is most so. The more black and white have faded, the more colours may have: others may be few because it is so.
  const mix = tone({ warmth, tint })?.mix || [1, 0, 0, 0, 1, 0, 0, 0, 1], full = seen.map((c) => { const p = [0, 3, 6].map((i) => mix[i] * c[0] + mix[i + 1] * c[1] + mix[i + 2] * c[2]), l = bright(p); return Math.sqrt(((p[0] - l) ** 2 + (p[1] - l) ** 2 + (p[2] - l) ** 2) / 3); }).sort((a, b) => a - b)[Math.floor(seen.length * 0.97)];
  const found = { light, contrast, ...(full < GREY ? { colour: 0, warmth: 0, tint: 0 } : { colour: clamp(Math.round(80 * Math.min(2 ** (contrast / 125) - 1, FULL / full - 1)), 0, 80), warmth, tint }) }; return Object.values(found).some((v) => Math.abs(v) > 3) ? found : null;
}
