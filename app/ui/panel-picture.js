// SPDX-License-Identifier: AGPL-3.0
// The tab "Picture" of the panel: how this one video looks.
import { h } from './lib.js';
import { SHAPES, signed } from './own.js';
import { flip, head, menu, segments, slider } from './panel.js';

const COLOURS = { light: 0, contrast: 0, colour: 0, warmth: 0 }, FRAME = { zoom: 1, fill: false, x: 0, y: 0, turn: 0, mirror: false, shape: '' }, KNOWN = { '4:3': 'old television', '16:9': 'television', '1.85:1': 'cinema', '2.39:1': 'wide cinema', '1:1': 'square', '9:16': 'phone' };
/** `controls`: { spin(degrees), flip(), zoom(times) }, as the menu has them. */
export function pictureTab(player, { button, controls }) {
  const { own } = player, set = (change) => own.set('picture', change), back = (to) => h('button', { class: 'quiet', onclick: () => set(to) }, 'Reset'), moved = (of) => Object.keys(of).some((k) => own.picture[k] !== of[k]);
  const colours = [['light', 'Brightness'], ['contrast', 'Contrast'], ['colour', 'Colour'], ['warmth', 'Warmth']].map(([key, label]) => ({ key, ...slider(label, { min: -100, max: 100, normal: 0, middle: true, text: signed }, (v) => set({ [key]: v })) })), again = back(COLOURS), whole = back(FRAME);
  const zoom = slider('Zoom', { min: 100, max: 400, step: 5, normal: 100, text: (v) => `${v}%` }, (v) => controls.zoom(v / 100)), fill = flip('Fill the window', (on) => set({ fill: on, zoom: 1, x: 0, y: 0 })), mirror = h('button', { 'aria-pressed': 'false', onclick: () => controls.flip() }, 'Mirror'), hint = h('p', { class: 'note' }, 'Drag the picture to move it. Two fingers work, too.');
  const shape = menu('Shape', (v) => set({ shape: v })), shapes = [['', 'As in the file'], null, ...Object.keys(SHAPES).map((k) => [k, `${k}, ${KNOWN[k]}`])], stripes = segments('Stripes', [['auto', 'Automatic'], ['on', 'Remove'], ['off', 'Leave']], (v) => set({ stripes: v })), old = h('p', { class: 'note' });

  function update() {
    if (!el.isConnected || el.closest('[hidden]')) return; const { picture: p } = own, { file, halves } = player; for (const c of colours) c.set(p[c.key]); again.hidden = !moved(COLOURS); whole.hidden = !moved(FRAME); zoom.set(Math.round((controls.zoomed || 1) * 100)); fill.set(p.fill); mirror.setAttribute('aria-pressed', p.mirror); mirror.classList.toggle('on', p.mirror); hint.hidden = !p.seen; shape.set(p.shape, shapes); stripes.set(p.stripes);
    old.textContent = halves ? `Beryl makes two pictures out of each one here, so it moves more smoothly: ${Math.round(player.fps)} a second.` : file?.info?.interlaced ? 'This recording has stripes where something moves.' : 'Recordings from television and camcorders can have fine stripes where something moves.';
  }
  const el = h('div', {}, h('p', { class: 'note' }, 'For this video only.'), head('Colours', again), colours.map((c) => c.el), head('Frame', whole), zoom.el, fill.el, hint, h('div', { class: 'two' }, h('button', { onclick: () => controls.spin(-90) }, 'Turn Left'), h('button', { onclick: () => controls.spin(90) }, 'Turn Right'), mirror), shape.el, head('Old recordings'), stripes.el, old);
  player.addEventListener('change', update); return { id: 'picture', name: 'Picture', button, el, update };
}
