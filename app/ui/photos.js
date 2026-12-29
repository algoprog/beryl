// SPDX-License-Identifier: AGPL-3.0
// Pictures that are no videos: photos, screenshots, drawings. One is shown as it was and as it becomes, with a line between the two, and
// is made again when something else is chosen. Several go to the list. The networks are those for videos: engine/src/photo.cpp.
import { cleanPart, dialog, field } from './dialogs.js';
import { choice, clamp, errorText, fileName, h, lada } from './lib.js';
import { cleanOf } from './own.js';
import { MEMORY, onePicture, TOO_SMALL, work } from './redraw.js';
import { PLACES } from './save.js';

export const isPicture = (file) => /\.(jpe?g|png|webp|hei[cf]|avif|tiff?|bmp)$/i.test(file);
const size = (w, h_) => `${w} × ${h_}`, some = (n, one) => `${n.toLocaleString('en')} ${one}${n === 1 ? '' : 's'}`;

/**
 * A picture before and after in one place: left of a line that follows the mouse it is as it was. A click goes close to it, there where the
 * mouse is, and it can be moved then; the next one shows all of it again.
 */
class Stage {
  #size = [1, 1]; #at = 0.5; #mid = [0.5, 0.5] /* what of it is in the middle */; #close = 0 /* how large one of its pixels is then; 0 when all of it is seen */; #box = null; #held = null;
  constructor() {
    const img = () => h('img', { alt: '', draggable: false }); this.was = img(); this.now = img(); this.now.hidden = true; this.sides = ['Before', 'After'].map((t) => h('span', { class: 'side' }, t)); this.near = h('button', { type: 'button', class: 'near', onclick: () => this.#turn() });
    this.line = h('div', { class: 'divider', role: 'slider', tabindex: 0, 'aria-label': 'Divider between before and after', 'aria-valuemin': 0, 'aria-valuemax': 100, onkeydown: (e) => { const d = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key]; if (d) { e.preventDefault(); this.#at = clamp(this.#at + d, 0, 1); this.lay(); } } }, h('i'));
    const el = this.el = h('div', { class: 'stage' }, this.was, this.now, this.line, this.sides, this.near), at = (e) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }; new ResizeObserver(() => this.lay()).observe(el);
    el.addEventListener('pointerdown', (e) => { if (e.button || e.target === this.near) return; this.#held = { from: at(e), mid: [...this.#mid], moved: false }; el.setPointerCapture(e.pointerId); });
    el.addEventListener('pointermove', (e) => {
      const [x, y] = at(e), held = this.#held, b = this.#box; if (!b) return; if (held && Math.hypot(x - held.from[0], y - held.from[1]) > 4) held.moved = true;
      if (held && this.#close) { if (held.moved) { el.classList.add('moving'); this.#mid = [held.mid[0] - (x - held.from[0]) / b.w, held.mid[1] - (y - held.from[1]) / b.h]; } } else this.#at = clamp((x - b.left) / (b.right - b.left), 0, 1); this.lay();
    });
    const over = (e) => { const held = this.#held; this.#held = null; el.classList.remove('moving'); if (held && !held.moved && e.type === 'pointerup') this.#turn(at(e)); }; el.addEventListener('pointerup', over); el.addEventListener('pointercancel', over);
    el.addEventListener('wheel', (e) => { e.preventDefault(); const b = this.#box; if (!b) return; if (e.ctrlKey) /* two fingers that part */ this.#zoom(b.k * Math.exp(-e.deltaY * 0.012), at(e)); else if (this.#close) { this.#mid = [this.#mid[0] + e.deltaX / b.w, this.#mid[1] + e.deltaY / b.h]; this.lay(); } }, { passive: false }); this.lay();
  }
  /** Close to it, or away from it again. */
  #turn(at = [this.el.clientWidth / 2, this.el.clientHeight / 2]) { this.#zoom(this.#close ? 0 : Math.max(1, 2.5 * this.#box.fit), at); }
  /** What is at `x`, `y` stays there. */
  #zoom(k, [x, y]) { const { left, top, w, h: tall, fit } = this.#box, [W, H] = this.#size, u = clamp((x - left) / w, 0, 1), v = clamp((y - top) / tall, 0, 1); this.#close = k > fit * 1.02 ? Math.min(k, 16) : 0; if (this.#close) this.#mid = [u + (this.el.clientWidth / 2 - x) / (W * k), v + (this.el.clientHeight / 2 - y) / (H * k)]; this.lay(); }
  lay() {
    const { clientWidth: W, clientHeight: H } = this.el, [w0, h0] = this.#size; if (!W || !H) return; const fit = Math.min(W / w0, H / h0, 3), k = this.#close || fit, w = w0 * k, tall = h0 * k;
    const [left, top] = [[w, W, 0], [tall, H, 1]].map(([all, room, i]) => { if (all <= room) { this.#mid[i] = 0.5; return (room - all) / 2; } const p = clamp(room / 2 - this.#mid[i] * all, room - all, 0); this.#mid[i] = (room / 2 - p) / all; return p; });
    const from = Math.max(0, left), to = Math.min(W, left + w), both = !this.now.hidden, cut = both ? from + this.#at * (to - from) : to, up = Math.max(0, top); this.#box = { left: from, right: to, top, w, h: tall, k, fit }; for (const i of [this.was, this.now]) { i.style.width = `${w}px`; i.style.height = `${tall}px`; i.style.transform = `translate(${left}px, ${top}px)`; }
    this.was.style.clipPath = both ? `inset(0 ${left + w - cut}px 0 0)` : ''; this.now.style.clipPath = `inset(0 0 0 ${cut - left}px)`; Object.assign(this.line.style, { left: `${cut}px`, top: `${up}px`, height: `${Math.min(H, top + tall) - up}px` }); this.line.setAttribute('aria-valuenow', Math.round(this.#at * 100)); this.line.hidden = !both;
    for (const [i, s] of this.sides.entries()) { s.style.top = `${up + 12}px`; s.style[i ? 'left' : 'right'] = i ? `${cut + 14}px` : `${W - cut + 14}px`; s.hidden = !both || (i ? to - cut : cut - from) < 80; } this.el.classList.toggle('close', !!this.#close); this.near.textContent = this.#close ? 'All of It' : 'Closer';
  }
  /** Shows the picture as it was. One of a kind that this window can't show comes from `other()` instead. */
  async before(url, w, h_, other) { this.#size = [w, h_]; this.was.src = url; await this.was.decode().catch(async () => { this.was.src = await other(); await this.was.decode(); }); this.lay(); }
  /** And as it is now: nothing when that is the same. */
  async after(url, w, h_) { if (url) { const next = new Image(); next.src = url; await next.decode(); next.draggable = false; next.alt = ''; this.now.replaceWith(next); this.now = next; } else this.now.hidden = true; const k = w / this.#size[0]; if (this.#close) this.#close /= k; this.#size = [w, h_]; this.lay(); }
}

/** What can be done with pictures, to choose from. `o`: what is chosen, which is changed; `most`: how many times as large they can get; `flash`: whether FlashVSR is among it. */
function wishes(o, most, flash, change) {
  const restore = h('div', { class: 'parts' }, h('label', { class: 'part' }, h('input', { type: 'checkbox', checked: o.restore, onchange: (e) => { o.restore = e.target.checked; change(); } }), 'Restore'));
  return { restore, clean: cleanPart(o, change, true), times: choice('Size', [...[[1, 'As it is'], [2, '2×'], [4, '4×']].filter(([k]) => k <= most), ...(flash ? [['flash', 'FlashVSR']] : [])], o.times, (v) => { o.times = v; change(); }) };
}
/** The same for the engine. */
const asked = (o) => { const clean = cleanOf(o); return { restore: o.restore, upscale: o.times > 1, times: o.times > 1 ? o.times : undefined, look: clean && { turn: 0, mirror: false, shape: 0, clean } }; };
const kept = ({ restore, times, noise, blocks }, had) => ({ ...had, restore, times: times === 'flash' ? had.times : times, noise, blocks });

/**
 * One picture. `settings`, `save(settings)`: what was chosen the last time; `flash`: { memory: of this computer }, or null where there is no FlashVSR; `say(text, action, run)`. Over when
 * it is there; fails when the picture can't be read.
 */
export async function photoDialog(file, { settings, save, flash, say }) {
  const info = await lada.infoOf(file), o = { ...settings.photos }, stage = new Stage(), making = work(), told = h('p', { class: 'note', role: 'status' }), wrong = h('p', { class: 'wrong', role: 'alert' }); o.times = Math.min(o.times, info.times); let turn = 0, timer = 0, there = true, made = null;
  const sizes = flash ? onePicture(info) : null, small = flash && flash.memory < MEMORY, go = h('button', { type: 'button', class: 'primary', onclick: () => make() }, 'Draw Picture'), again = h('div', { class: 'again', hidden: true }, small ? h('p', {}, TOO_SMALL) : sizes?.any ? [h('p', {}, 'It is drawn again, with details that fit. They are made up, so small writing can come out wrong.'), sizes.el, sizes.note, go] : h('p', {}, 'It can’t make pictures larger than Full HD, and this one is larger already.'));
  const what = wishes(o, info.times, !!flash, () => { save({ photos: kept(o, settings.photos) }); change(); }), last = localStorage.photoTo || 'beside', places = PLACES.map(([where, i, text]) => h('button', { type: 'button', icon: i, 'data-where': where, onclick: () => put(where) }, where === 'beside' ? 'Next to It' : text));
  const ready = (r) => { made = r; for (const b of places) b.disabled = !r || r.nothing; }, d = dialog(stage.el, h('div', { class: 'beside' }, h('h1', { title: file }, fileName(file)), h('p', {}, size(info.width, info.height)), field('Picture', what.restore), field('Size', what.times), again, field('Clean up', what.clean.el), what.clean.note, making.el, told, wrong, h('span', { class: 'rest' }), h('h2', {}, 'Save'), h('div', { class: 'places' }, places), h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => d.close() }, 'Close'))));
  d.classList.add('photo'); d.addEventListener('close', () => { there = false; clearTimeout(timer); lada.drawStop(); });
  /** Something else is chosen. FlashVSR begins only when it is told to: it takes a while. */
  function change() { const flashing = o.times === 'flash'; turn++; clearTimeout(timer); ready(null); told.textContent = wrong.textContent = ''; again.hidden = !flashing; if (!flashing) { timer = setTimeout(make, 150); return; } lada.drawStop(); go.disabled = false; if (!small && sizes.any) sizes.learn().catch((e) => { wrong.textContent = errorText(e); }); }
  async function make() {
    const now = ++turn, flashing = o.times === 'flash', how = asked(o), none = !flashing && !how.restore && !how.upscale && !how.look; go.disabled = true; wrong.textContent = told.textContent = ''; try {
      if (none) { await lada.drawStop(); await stage.after('', info.width, info.height); if (now === turn) told.textContent = 'It stays as it is: nothing is chosen.'; return; }
      const r = await making.run('photo', { path: file, ...how, redraw: flashing ? sizes.of() : undefined }, flashing ? 'Drawing' : 'Working'); if (now !== turn || !there) return; await stage.after(r.nothing ? '' : r.url, r.width || info.width, r.height || info.height); if (now !== turn || !there) return; ready({ ...r, flashing });
      told.textContent = [r.nothing ? '' : `${size(r.width, r.height)}.`, o.restore && (r.restored ? `${some(r.restored, 'pixelated place')} restored.` : r.nothing ? 'There is nothing pixelated in it.' : 'There was nothing pixelated in it.'), flashing && 'Look at faces and small writing: what FlashVSR adds is made up.'].filter(Boolean).join(' '); if (!there) return; const to = places.find((b) => b.dataset.where === last); if (!r.nothing && document.activeElement === document.body) to?.focus({ focusVisible: false });
    } catch (e) { if (now === turn && there) { wrong.textContent = `It didn’t work: ${errorText(e)}`; go.disabled = false; } }
  }
  async function put(where) {
    const { restored, flashing } = made; for (const b of places) b.disabled = true; wrong.textContent = ''; try {
      const r = await lada.savePhoto({ path: file, what: flashing ? '(FlashVSR)' : restored ? '(restored)' : '(enhanced)', where }); if (r) { localStorage.photoTo = where; d.close(); if (r.copied) say('Copied'); else say(`Saved as “${fileName(r.file)}”`, 'Show', () => lada.reveal(r.file)); return; }
    } catch (e) { wrong.textContent = `Not saved: ${errorText(e)}`; } ready(made);
  }
  ready(null); try { await stage.before(await lada.addressOf(file), info.width, info.height, async () => { const { url } = await lada.draw('photo', { path: file, restore: false }); return URL.createObjectURL(await (await fetch(url)).blob()); }); if (there) change(); } catch (e) { d.close(); throw e; }
}

const formats = [['', 'As they are', 'A JPEG stays one, and one from an iPhone (HEIC) becomes one. All others become PNG.'], ['jpg', 'JPEG', 'Small files. Nothing in them can be transparent.'], ['png', 'PNG', 'Nothing gets lost, but the files are large.']];
/** Several pictures. `made`, `more`: see "photosIn" in app/main/main.js; `added()`: they are in the list. */
export function photosDialog(files, { settings, save, flash, made, more, added }) {
  const o = { ...settings.photos }, start = h('button', { class: 'primary', value: 'go', autofocus: true }), hint = h('small'), format = h('select', { onchange: (e) => { o.format = e.target.value; show(); } }, formats.map(([v, t]) => h('option', { value: v, selected: v === o.format }, t))), what = wishes(o, 4, false, () => show());
  const place = h('div', { class: 'path' }), folder = h('div', { class: 'saves' }, place, h('div', { class: 'row' }, h('button', { type: 'button', onclick: async () => { const f = await lada.folderDialog(); if (f) { o.folder = f; show(); } } }, 'Choose…'), h('button', { type: 'button', class: 'quiet', onclick: () => { o.folder = ''; show(); } }, 'Next to the originals'))), first = h('small');
  const show = () => { const { look, upscale } = asked(o); start.disabled = !o.restore && !look && !upscale; start.textContent = `Enhance ${some(files.length, 'Picture')}`; hint.textContent = formats.find((f) => f[0] === o.format)[2]; place.textContent = o.folder || 'Next to the originals'; folder.querySelector('.quiet').hidden = !o.folder; first.textContent = o.restore && !look && !upscale ? 'Those with nothing pixelated in them get no copy.' : 'Restore is for what is pixelated.'; };
  const d = dialog(h('h1', {}, `Enhance ${some(files.length, 'picture')}`), h('p', {}, ['The originals stay as they are; new files are made.', made > 0 && `${some(made, 'copy').replace('copys', 'copies')} that Beryl has made ${made > 1 ? 'are' : 'is'} left out.`, more && 'Beryl takes no more than these at once.'].filter(Boolean).join(' ')), field('Picture', what.restore), h('div', { class: 'field', style: 'margin-top:4px' }, first), field('Size', what.times, `At most 100 megapixels.${flash ? ' FlashVSR is there for single pictures.' : ''}`), field('Clean up', what.clean.el), h('div', { class: 'field', style: 'margin-top:4px' }, what.clean.note), field('Format', format), h('div', { class: 'field', style: 'margin-top:4px' }, hint), field('Save', folder),
    h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => d.close() }, 'Cancel'), start)); d.classList.add('fields'); show();
  d.querySelector('form').addEventListener('submit', async () => { save({ photos: { ...kept(o, settings.photos), format: o.format, folder: o.folder } }); const how = asked(o); await lada.convertPhotos(files, { ...how, format: o.format, folder: o.folder, quality: 0.85, suffix: how.look || how.upscale ? ' (enhanced)' : ' (restored)' }); added(); });
}
