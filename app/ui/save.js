// SPDX-License-Identifier: AGPL-3.0
// Takes something out of a video to keep: the picture that is on the screen, a part of it, an overview. Where it goes is asked each time.
import { dialog } from './dialogs.js';
import { clock, errorText, fileName, h, lada } from './lib.js';

const PLACES = [['copy', 'copy', 'Copy'], ['pictures', 'image', 'In Pictures'], ['beside', 'folder', 'Next to the Video'], ['choose', 'more', 'Choose…']];
/** 62.5 as "1.02": file names can have no colon. */
export const dotted = (t, long) => clock(t, long).replaceAll(':', '.');

export class Saver {
  /** `small()`: the small player. */
  constructor({ player, controls, say, small }) { Object.assign(this, { player, controls, say, small }); }

  /** What is on the screen, as many pixels as the video has: with all that is improved and set, only what is seen of it, and without subtitles. */
  #take() {
    const { player: p, controls } = this, { canvas } = p.view, { width, height } = canvas, r = controls.ratio, k = r * height / width, [W, H] = Math.abs(k - 1) < 0.004 ? [width, height] : k > 1 ? [height * r, height] : [width, width / r], [x, y, w, h_] = p.own.picture.seen || [0, 0, 1, 1];
    const c = new OffscreenCanvas(Math.max(1, Math.round(W * w)), Math.max(1, Math.round(H * h_))), g = c.getContext('2d', { alpha: false }); g.imageSmoothingQuality = 'high'; p.view.draw(); /* it can only be read just after that */ g.drawImage(canvas, x * width, y * height, w * width, h_ * height, 0, 0, c.width, c.height); return c;
  }
  /** The picture of this moment. */
  async picture() {
    const p = this.player, { file } = p; if (!file?.info || p.error || this.busy) return; if (!(p.shown >= 0)) { this.say('There is no picture yet'); return; } const c = this.#take(), t = p.shown; await this.#keep(c, { type: 'image/png' }, { title: `Picture at ${clock(t)}`, what: `at ${dotted(t, p.duration >= 3600)}`, note: `${c.width} × ${c.height}` });
  }

  /** Asks where the picture on this canvas is to go, and puts it there. */
  async #keep(canvas, kind, { title, what, note }) {
    const p = this.player, { file } = p, blob = canvas.convertToBlob(kind), put = async (where) => { const r = await lada.savePicture(new Uint8Array(await (await blob).arrayBuffer()), { path: file.path, name: file.name, what, where }); if (r) this.#told(r); return !!r; }; this.busy = true; blob.catch(() => {});
    try {
      if (this.small().on) { await put('ask'); return; } const was = p.playing; p.pause(); const k = Math.min(1, 864 / canvas.width, 680 / canvas.height), seen = h('canvas', { width: Math.max(1, Math.round(canvas.width * k)), height: Math.max(1, Math.round(canvas.height * k)) }), g = seen.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(canvas, 0, 0, seen.width, seen.height);
      await new Promise((done) => {
        const wrong = h('p', { class: 'wrong', role: 'alert' }), last = localStorage.savedTo || 'pictures', buttons = PLACES.filter(([w]) => w !== 'beside' || !file.web).map(([w, i, text]) => h('button', { type: 'button', icon: i, autofocus: w === last, onclick: async () => { for (const b of buttons) b.disabled = true; wrong.textContent = ''; try { if (await put(w)) { localStorage.savedTo = w; d.close(); } } catch (e) { wrong.textContent = `Not saved: ${errorText(e)}`; } for (const b of buttons) b.disabled = false; } }, text));
        const d = dialog(h('h1', {}, title), h('div', { class: 'taken' }, seen), h('p', { class: 'note' }, note), h('div', { class: 'places' }, buttons), wrong, h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => d.close() }, 'Cancel'))); d.addEventListener('close', () => { if (was && p.file === file) p.play(); done(); });
      });
    } catch (e) { this.say(`Not saved: ${errorText(e)}`); } finally { this.busy = false; }
  }
  #told(r) { if (r.copied) this.say('Copied'); else this.say(`Saved as “${fileName(r.file)}”`, 'Show', () => lada.reveal(r.file)); }
}
