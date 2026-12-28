// SPDX-License-Identifier: AGPL-3.0
// The tab "Picture" of the panel: how this one video looks.
import { revived } from './faded.js';
import { h, lada } from './lib.js';
import { DIRTY, SHAPES, signed } from './own.js';
import { flip, head, menu, segments, slider } from './panel.js';

const COLOURS = { light: 0, contrast: 0, colour: 0, warmth: 0, tint: 0 }, OLD = { ...DIRTY, stripes: 'auto' }, LEVELS = [['', 'Off'], ['normal', 'Normal'], ['strong', 'Strong']], LOOKS = 12 /* at so many moments of a video */, FRAME = { zoom: 1, fill: false, x: 0, y: 0, turn: 0, mirror: false, shape: '' }, KNOWN = { '4:3': 'old television', '16:9': 'television', '1.85:1': 'cinema', '2.39:1': 'wide cinema', '1:1': 'square', '9:16': 'phone' };
/** Some small pictures of a video, from all over it: see faded.js. */
async function moments({ path, info }) {
  const l = []; for (let k = 0; k < LOOKS; k++) {
    const b = await lada.thumb(path, (info.startTime || 0) + (k + 0.5) * info.duration / LOOKS, 128).catch(() => null); if (!b) continue;
    const i = await createImageBitmap(new Blob([b], { type: 'image/jpeg' })), c = new OffscreenCanvas(i.width, i.height).getContext('2d', { willReadFrequently: true }); c.drawImage(i, 0, 0); l.push(c.getImageData(0, 0, i.width, i.height)); i.close();
  } return l;
}

/** `controls`: { spin(degrees), flip(), zoom(times) }, as the menu has them. */
export function pictureTab(player, { button, controls }) {
  const { own } = player, set = (change) => own.set('picture', change), back = (to) => h('button', { class: 'quiet', onclick: () => set(to) }, 'Reset'), moved = (of) => Object.keys(of).some((k) => own.picture[k] !== of[k]);
  const colours = [['light', 'Brightness'], ['contrast', 'Contrast'], ['colour', 'Colour'], ['warmth', 'Warmth'], ['tint', 'Tint']].map(([key, label]) => ({ key, ...slider(label, { min: -100, max: 100, normal: 0, middle: true, text: signed }, (v) => set({ [key]: v })) })), again = back(COLOURS), whole = back(FRAME), mended = back(OLD);
  const faded = h('button', { class: 'whole', onclick: () => revive() }, 'Bring Back Faded Colours'), told = h('p', { class: 'note', role: 'status' }); let of = null; // the video that this is said about
  const noise = segments('Noise', LEVELS, (v) => set({ noise: v })), blocks = segments('Blocks', LEVELS, (v) => set({ blocks: v })), tape = flip('Tape: flicker and smeared colours', (on) => set({ tape: on })), cleaned = h('p', { class: 'note' });
  const zoom = slider('Zoom', { min: 100, max: 400, step: 5, normal: 100, text: (v) => `${v}%` }, (v) => controls.zoom(v / 100)), fill = flip('Fill the window', (on) => set({ fill: on, zoom: 1, x: 0, y: 0 })), mirror = h('button', { 'aria-pressed': 'false', onclick: () => controls.flip() }, 'Mirror'), hint = h('p', { class: 'note' }, 'Drag the picture to move it. Two fingers work, too.');
  const shape = menu('Shape', (v) => set({ shape: v })), shapes = [['', 'As in the file'], null, ...Object.keys(SHAPES).map((k) => [k, `${k}, ${KNOWN[k]}`])], stripes = segments('Stripes', [['auto', 'Automatic'], ['on', 'Remove'], ['off', 'Leave']], (v) => set({ stripes: v })), old = h('p', { class: 'note' });
  async function revive() {
    const { file } = player; if (!file?.info) return; of = file; faded.disabled = true; told.textContent = 'Looking through the video…'; const found = revived(await moments(file)); faded.disabled = false; if (player.file !== file) return;
    if (found) set({ ...COLOURS, ...found }); told.textContent = found ? 'Set as black, white and the colours in this video need it. The sliders go on from there.' : 'Nothing looks faded: there is real black and white in this video.'; update();
  }
  /** What there is to know about what is switched on. */
  function about({ noise, blocks, tape }) {
    const { can } = player.file?.info || {}; if ((noise || blocks || tape) && can && !can.clean) return 'This video is too large to be cleaned while it plays here. Copies get it.';
    return player.unlined ? `More of the blocks goes away. Fine lines can’t be drawn here: ${player.unlined}` : blocks === 'strong' ? 'Small files have lost their fine lines. Strong draws them again, as they might have been.' : 'Noise comes from dark scenes. Blocks and smears come from small files.';
  }

  function update() {
    if (!el.isConnected || el.closest('[hidden]')) return; const { picture: p } = own, { file, halves } = player; for (const c of colours) c.set(p[c.key]); again.hidden = !moved(COLOURS); whole.hidden = !moved(FRAME); zoom.set(Math.round((controls.zoomed || 1) * 100)); fill.set(p.fill); mirror.setAttribute('aria-pressed', p.mirror); mirror.classList.toggle('on', p.mirror); hint.hidden = !p.seen; shape.set(p.shape, shapes); stripes.set(p.stripes);
    noise.set(p.noise); blocks.set(p.blocks); tape.set(p.tape); mended.hidden = !moved(OLD); cleaned.textContent = about(p); if (of && of !== file) { of = null; told.textContent = ''; } told.hidden = !told.textContent;
    old.textContent = halves ? `Beryl makes two pictures out of each one here, so it moves more smoothly: ${Math.round(player.fps)} a second.` : file?.info?.interlaced ? 'This recording has stripes where something moves.' : 'Recordings from television and camcorders can have fine stripes where something moves.';
  }
  const el = h('div', {}, h('p', { class: 'note' }, 'For this video only.'), head('Colours', again), colours.map((c) => c.el), faded, told, head('Old videos and small files', mended), noise.el, blocks.el, cleaned, tape.el, stripes.el, old, head('Frame', whole), zoom.el, fill.el, hint, h('div', { class: 'two' }, h('button', { onclick: () => controls.spin(-90) }, 'Turn Left'), h('button', { onclick: () => controls.spin(90) }, 'Turn Right'), mirror), shape.el);
  player.addEventListener('change', update); return { id: 'picture', name: 'Picture', button, el, update };
}
