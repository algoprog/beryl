// SPDX-License-Identifier: AGPL-3.0
// Takes something out of a video to keep: the picture that is on the screen, a part of it, an overview. Where it goes is asked each time.
import { dialog } from './dialogs.js';
import { bytes, clock, errorText, fileName, h, lada } from './lib.js';
import { lookOf } from './own.js';
import { pictureDialog } from './redraw.js';
import { tone } from './tone.js';

export const PLACES = [['copy', 'copy', 'Copy'], ['pictures', 'image', 'In Pictures'], ['beside', 'folder', 'Next to the Video'], ['choose', 'more', 'Choose…']];
/** 62.5 as "1.02": file names can have no colon. */
export const dotted = (t, long) => clock(t, long).replaceAll(':', '.');

/** Seconds that a GIF can last. */
export const LONGEST = 30;
const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

export class Saver {
  /** `small()`: the small player. `queue`: the list that parts are in while they are saved. `mark()`: shows where the marks of a part are set. `cuts`: the parts that become one (join.js). */
  constructor({ player, controls, say, small, queue, mark, cuts }) { Object.assign(this, { player, controls, say, small, queue, mark, cuts, busy: false, parts: new Set() }); }

  /** What is on the screen, as many pixels as the video has: with all that is improved and set, only what is seen of it, and without subtitles. */
  #take() {
    const { player: p, controls } = this, { canvas } = p.view, { width, height } = canvas, r = controls.ratio, k = r * height / width, [W, H] = Math.abs(k - 1) < 0.004 ? [width, height] : k > 1 ? [height * r, height] : [width, width / r], [x, y, w, h_] = p.own.picture.seen || [0, 0, 1, 1];
    const c = new OffscreenCanvas(Math.max(1, Math.round(W * w)), Math.max(1, Math.round(H * h_))), g = c.getContext('2d', { alpha: false }); g.imageSmoothingQuality = 'high'; p.view.draw(); /* it can only be read just after that */ g.drawImage(canvas, x * width, y * height, w * width, h_ * height, 0, 0, c.width, c.height); return c;
  }
  /** Whether the picture of this moment is on the screen. After a jump it can take a while until it is. */
  async #ready() {
    const p = this.player, { file } = p; if (!file?.info || p.error || this.busy) return false; if (p.tv) { this.say('Not while the video is on a TV'); return false; } const there = () => p.shown >= 0 && !p.loading && !p.video.seeking && p.video.readyState >= 2, whole = () => there() && (p.original || p.engine.phase !== 'ready' || p.lead > 0) /* also what is restored in it */, rest = () => new Promise((r) => setTimeout(r, 30));
    if (!whole()) { /* after a jump, or when super-resolution begins, the old picture stays for a while */ this.busy = true; for (const t = Date.now(); !whole() && Date.now() - t < (there() ? 3000 : 6000) && p.file === file && !p.error;) await rest(); await rest(); this.busy = false; if (p.file !== file || p.error) return false; if (!there()) { this.say('There is no picture yet'); return false; } } return true;
  }
  /** The picture of this moment. */
  async picture() { if (!await this.#ready()) return; const p = this.player, c = this.#take(), t = p.shown; await this.#keep(c.convertToBlob({ type: 'image/png' }), c, { title: `Picture at ${clock(t)}`, what: `at ${dotted(t, p.duration >= 3600)}`, note: `${c.width} × ${c.height}` }); }
  /** The same, drawn again and larger by FlashVSR. */
  async drawn() {
    if (!await this.#ready()) return; const p = this.player, { file, own, shown: t, playing: was } = p, before = this.#take(); p.pause(); this.busy = true; const r = await pictureDialog({ path: file.path, start: p.since(t), time: t, info: file.info, before, restore: p.wants.restore && !p.original, fields: own.picture.stripes, look: lookOf(own.picture) }).finally(() => { this.busy = false; });
    if (r && p.file === file) await this.#keep(Promise.resolve(r.blob), r.el, { title: `Picture at ${clock(t)} with FlashVSR`, what: `at ${dotted(t, p.duration >= 3600)} FlashVSR`, note: r.note, was }); else if (was && p.file === file) p.play();
  }

  /** The part that is marked: "cut", as it is in the file, or "gif", as it is seen here, its longer side `size` pixels. */
  async part(kind, { size = 480 } = {}) {
    const p = this.player, { file, part, own, duration } = p; if (!file?.info || p.error) return; if (!part) { this.mark(); return; } const gif = kind === 'gif', open = !Number.isFinite(part.to) || part.to >= duration, to = Math.min(part.to, duration), long = duration >= 3600; if (gif && to - part.from > LONGEST + 0.05) { this.say(`A GIF can have at most ${LONGEST} seconds. Mark a shorter part.`); return; }
    const span = [part.from, to].map((t) => clock(t, long)); try {
      const id = await lada.savePart(kind, { path: file.path, name: file.name, what: span.join('-').replaceAll(':', '.'), label: `${gif ? 'GIF, ' : ''}${span.join(' to ')}`, codecs: this.codecs, start: p.since(part.from), end: open && !gif ? 0 : p.since(to), ...(gif && { size, restore: p.wants.restore && !p.engine.without, fields: own.picture.stripes, look: lookOf(own.picture) }) });
      this.#under(id, gif ? 'Making the GIF…' : 'Saving the part…');
    } catch (e) { this.say(`Not saved: ${errorText(e)}`); }
  }
  /** What the open video is made of: that decides which kinds of files can hold a part of it. */
  get codecs() { const { videoCodec: video, audio } = this.player.file.info; return { video, sounds: audio.map((a) => a.codec) }; }
  /** The parts in the list as one video, as they are in the file. */
  async join() {
    const { file } = this.player, { list, length } = this.cuts; try {
      this.#under(await lada.savePart('cut', { path: file.path, name: file.name, what: `${list.length} parts`, label: `${list.length} parts, ${clock(length)}`, codecs: this.codecs, parts: list.map((c) => [c.start, c.end]) }), 'Joining the parts…');
    } catch (e) { this.say(`Not saved: ${errorText(e)}`); }
  }
  /** It is being saved, with this number in the list. */
  #under(id, text) { if (!id) return; this.parts.add(id); this.say(text, 'Show', () => { this.small().back(); this.queue().toggle(true); }); this.jobs(this.queue().jobs); }
  /** Tells what has become of them. `list`: everything that is being saved. */
  jobs(list) { for (const j of list) if (this.parts.has(j.id) && ['done', 'failed', 'cancelled'].includes(j.state)) { this.parts.delete(j.id); if (j.state === 'done') this.#told({ file: j.output }); else if (j.state === 'failed') this.say(`Not saved: ${j.error}`); } }

  /** Many small pictures of the whole video on one, each with its time. `step(n, of)`: how far it is; without that it says so when it takes long. */
  async overview(step) {
    const p = this.player, { file } = p; if (!file?.info || p.error || this.busy) return; this.busy = true; const began = Date.now(); let told = !!step; try {
      const { info } = file, { picture: own } = p.own, ratio = this.controls.ratio, long = info.duration >= 3600, [columns, W, rows] = ratio > 1.2 ? [4, 480, 5] : ratio > 0.8 ? [5, 380, 4] : [7, 270, 3], H = Math.round(W / ratio), most = columns * rows, few = Math.max(1, Math.min(most, Math.floor(info.duration * 2))), n = few > columns ? few - few % columns : few, each = info.duration / n;
      const turn = ((info.rotation + own.turn) / 90) % 4, [w, h_] = turn % 2 ? [H, W] : [W, H], colour = painter(tone(own)), found = []; // w and h_: as the small pictures come
      for (let k = 0; k < n; k++) {
        step?.(k + 1, n); if (!told && Date.now() - began > 700) { told = true; } if (told && !step) this.say(`Making the overview… ${k + 1} of ${n}`); if (p.file !== file) return; const b = await lada.thumb(file.path, (info.startTime || 0) + (k + 0.5) * each, Math.min(1920, w), { stamp: true, near: each / 2, ...(p.wants.restore && !p.engine.without && { restore: true, fields: own.stripes }) }).catch(() => null); if (!b) continue;
        const at = new DataView(b.buffer, b.byteOffset, 8).getFloat64(0, true) - (info.startTime || 0); found.push([Math.max(0, at), await createImageBitmap(new Blob([b.subarray(8)], { type: 'image/jpeg' }))]);
      }
      if (p.file !== file) return; if (!found.length) throw new Error('no pictures could be read'); const across = Math.min(columns, found.length), pad = 30, gap = 10, top = 104, width = Math.max(760, 2 * pad + across * W + (across - 1) * gap), left = (width - across * W - (across - 1) * gap) / 2, down = Math.ceil(found.length / columns), c = new OffscreenCanvas(width, top + down * H + (down - 1) * gap + pad), g = c.getContext('2d', { alpha: false }), cell = new OffscreenCanvas(W, H), i = cell.getContext('2d', { alpha: false, willReadFrequently: !!colour });
      g.fillStyle = '#101216'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = i.imageSmoothingQuality = 'high'; g.textBaseline = 'alphabetic'; g.fillStyle = '#f2f3f5'; g.font = `600 27px ${FONT}`; g.fillText(fitting(g, file.name, width - 2 * left), left, 50); g.fillStyle = '#9aa1ac'; g.font = `500 19px ${FONT}`; g.fillText([clock(info.duration), `${info.width} × ${info.height}`, info.size > 0 && bytes(info.size)].filter(Boolean).join('  ·  '), left, 80); g.font = `600 17px ${FONT}`;
      for (const [k, [at, img]] of found.entries()) {
        i.setTransform(1, 0, 0, 1, W / 2, H / 2); if (own.mirror) i.scale(-1, 1); i.rotate(turn * Math.PI / 2); i.drawImage(img, -w / 2, -h_ / 2, w, h_); img.close(); if (colour) { const px = i.getImageData(0, 0, W, H); colour(px.data); i.putImageData(px, 0, 0); }
        const x = left + (k % columns) * (W + gap), y = top + Math.floor(k / columns) * (H + gap); g.save(); g.beginPath(); g.roundRect(x, y, W, H, 9); g.clip(); g.drawImage(cell, x, y); g.restore(); const text = clock(at, long), wide = Math.ceil(g.measureText(text).width) + 16; g.fillStyle = '#000000b0'; g.beginPath(); g.roundRect(x + W - wide - 9, y + H - 35, wide, 26, 6); g.fill(); g.fillStyle = '#fff'; g.fillText(text, x + W - wide - 1, y + H - 16);
      }
      this.busy = false; await this.#keep(c.convertToBlob({ type: 'image/jpeg', quality: 0.9 }), c, { title: 'Overview', what: 'overview', note: `${found.length} pictures, ${c.width} × ${c.height}` });
    } catch (e) { this.say(`No overview: ${errorText(e)}`); } finally { this.busy = false; }
  }

  /** Asks where a picture is to go, and puts it there. `blob`: a promise of its file; `seen`: a canvas with it, or an element that shows it; `was`: the video played before. Over when it has asked: nothing else can be done while the dialog is open. */
  async #keep(blob, seen, { title, what, note, was = this.player.playing }) {
    const p = this.player, { file } = p, put = async (where) => { const r = await lada.savePicture(new Uint8Array(await (await blob).arrayBuffer()), { path: file.path, name: file.name, what, where }); if (r) this.#told(r); return !!r; }; this.busy = true; blob.catch(() => {});
    try {
      if (this.small().on) { await put('ask'); return; } p.pause(); if (seen instanceof OffscreenCanvas) { const all = seen, k = Math.min(1, 864 / all.width, 680 / all.height); seen = h('canvas', { width: Math.max(1, Math.round(all.width * k)), height: Math.max(1, Math.round(all.height * k)) }); const g = seen.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(all, 0, 0, seen.width, seen.height); }
      const wrong = h('p', { class: 'wrong', role: 'alert' }), last = localStorage.savedTo || 'pictures', buttons = PLACES.filter(([w]) => w !== 'beside' || !file.web).map(([w, i, text]) => h('button', { type: 'button', icon: i, autofocus: w === last, onclick: async () => { for (const b of buttons) b.disabled = true; wrong.textContent = ''; try { if (await put(w)) { localStorage.savedTo = w; d.close(); } } catch (e) { wrong.textContent = `Not saved: ${errorText(e)}`; } for (const b of buttons) b.disabled = false; } }, text));
      const d = dialog(h('h1', {}, title), h('div', { class: 'taken' }, seen), h('p', { class: 'note' }, note), h('div', { class: 'places' }, buttons), wrong, h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => d.close() }, 'Cancel'))); d.classList.toggle('sample', seen.localName !== 'canvas'); d.addEventListener('close', () => { if (was && p.file === file) p.play(); });
    } catch (e) { this.say(`Not saved: ${errorText(e)}`); } finally { this.busy = false; }
  }
  #told(r) { if (r.copied) this.say('Copied'); else this.say(`Saved as “${fileName(r.file)}”`, 'Show', () => lada.reveal(r.file)); }
}

/** As much of a text as fits into this width. */
function fitting(g, text, width) { if (g.measureText(text).width <= width) return text; let n = text.length; while (n > 1 && g.measureText(`${text.slice(0, n)}…`).width > width) n--; return `${text.slice(0, n).trimEnd()}…`; }
/** Colours as they are set (tone.js), for the numbers of a picture; null when they stay as they are. */
function painter(t) {
  if (!t) return null; const curve = Float32Array.from({ length: 256 }, (_, v) => Math.min(1, Math.max(0, t.gain * (v / 255) ** t.power + t.lift)) * 255), m = t.mix;
  return (d) => { for (let i = 0; i < d.length; i += 4) { const r = curve[d[i]], g = curve[d[i + 1]], b = curve[d[i + 2]]; d[i] = m[0] * r + m[1] * g + m[2] * b; d[i + 1] = m[3] * r + m[4] * g + m[5] * b; d[i + 2] = m[6] * r + m[7] * g + m[8] * b; } };
}
