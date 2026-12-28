// SPDX-License-Identifier: AGPL-3.0
// What the sliders for the picture do to its colours, in numbers. The player draws with them (render.js), copies are made with them
// (engine/src/look.h), and so does the extension for Chrome, which gets this file from the app.
/** Shapes that a picture can be given: width by height. */
export const SHAPES = { '4:3': 4 / 3, '16:9': 16 / 9, '1.85:1': 1.85, '2.39:1': 2.39, '1:1': 1, '9:16': 9 / 16 };
export const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`;
const RED = 0.2126, GREEN = 0.7152, BLUE = 0.0722; // how bright each of them looks

/**
 * `light`, `contrast`, `colour`, `warmth`, `tint` (from green to pink): -100 to 100, and 0 for as it is. Returns { gain, power, lift, mix }: red, green and blue each become
 * gain * x ** power + lift, kept between 0 and 1; then each row of `mix` makes one of all three. Null when nothing changes.
 */
export function tone({ light = 0, contrast = 0, colour = 0, warmth = 0, tint = 0 } = {}) {
  if (!light && !contrast && !colour && !warmth && !tint) return null; const gain = 2 ** (contrast / 125), k = colour > 0 ? 1 + colour / 80 : 1 + colour / 100, w = warmth / 100, pink = 1 + 0.2 * tint / 100, r = (1 + 0.18 * w) * pink, b = (1 - 0.28 * w) * pink, warm = [r, (1 - RED * r - BLUE * b) / GREEN, b]; // another colour, but as bright as before
  return { gain, power: 2 ** (light > 0 ? -light / 100 : -light / 77), lift: 0.5 - 0.5 * gain, mix: [0, 1, 2].flatMap((to) => [RED, GREEN, BLUE].map((part, from) => (part * (1 - k) + (to === from ? k : 0)) * warm[from])) };
}

const NS = 'http://www.w3.org/2000/svg';
/** The same as a filter for `filter: url(#id)`: { el, set(tone) }. */
export function filterFor(id) {
  const make = (name, attributes, ...kids) => { const e = document.createElementNS(NS, name); for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v); e.append(...kids); return e; };
  const curves = ['R', 'G', 'B'].map((c) => make(`feFunc${c}`, { type: 'gamma' })), mix = make('feColorMatrix', { type: 'matrix' }), el = make('svg', { width: 0, height: 0, 'aria-hidden': 'true' }, make('filter', { id, x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' }, make('feComponentTransfer', {}, ...curves), mix)); el.style.position = 'absolute';
  return { el, set(t) { const { gain, power, lift, mix: m } = t || { gain: 1, power: 1, lift: 0, mix: [1, 0, 0, 0, 1, 0, 0, 0, 1] }; for (const c of curves) { c.setAttribute('amplitude', gain); c.setAttribute('exponent', power); c.setAttribute('offset', lift); } mix.setAttribute('values', [0, 3, 6].map((i) => `${m[i]} ${m[i + 1]} ${m[i + 2]} 0 0`).join(' ') + ' 0 0 0 1 0'); } };
}
