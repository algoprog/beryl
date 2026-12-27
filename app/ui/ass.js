// SPDX-License-Identifier: AGPL-3.0
// Styled subtitles (ASS) on a canvas over the picture. libass draws them in a worker (ass-worker.js), as their maker meant them to look.
import { h } from './lib.js';

export class Styled {
  /** `header`: their styles. `size`: of the video in its file. `colour`: how its colours are written, "BT.709 TV". `fonts`: a promise of the contents of the fonts in it. `find(name)`: the files of an installed font. */
  constructor(place, { header, size, colour, fonts, find, failed }) {
    this.canvas = h('canvas', { class: 'styled' }); place.prepend(this.canvas); this.busy = false; this.next = null; const canvas = this.canvas.transferControlToOffscreen(), worker = this.worker = new Worker('ass-worker.js', { type: 'module' });
    worker.onmessage = async ({ data }) => {
      if (data.drawn) { this.busy = false; if (this.next !== null) { const t = this.next; this.next = null; this.draw(t); } } else if (data.failed) failed(data.failed);
      else if (data.font) { const l = await find(data.font).catch(() => []); if (l.length) this.#post({ fonts: l, wide: data.wide }); }
    };
    worker.onerror = (e) => failed(e.message || 'They could not be drawn.'); worker.postMessage({ canvas, header, size, colour }, [canvas]);
    const names = new Set(['Arial']); this.ready = fonts.then(async (own) => { // the fonts first, so that nothing is seen in a wrong one
      if (!own.length) for (const [, n] of header.matchAll(/^Style:[^,]*,([^,]*),/gm)) if (n.trim()) names.add(n.trim().replace(/^@/, '')); const l = await Promise.all([...names].slice(0, 12).map((n) => find(n).catch(() => []))); this.worker?.postMessage({ names: [...names].slice(0, 12), fonts: [...own, ...l.flat()] });
    });
  }
  #post(m) { this.ready.then(() => this.worker?.postMessage(m)); }
  /** `box`: where the picture is in the window. */
  layout(box) { const { devicePixelRatio } = this.canvas.ownerDocument.defaultView, s = `${box.w}x${box.h}x${devicePixelRatio}`; Object.assign(this.canvas.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` }); if (s === this.size) return; this.size = s; const k = devicePixelRatio * Math.min(1, 2160 / (box.h * devicePixelRatio)); this.#post({ size: [Math.round(box.w * k), Math.round(box.h * k)] }); }
  add(lines) { this.#post({ lines }); }
  /** What belongs to second `time`. While the last one is still being drawn, only the newest waits. */
  draw(time) { if (this.busy) { this.next = time; return; } this.busy = true; this.#post({ time }); }
  close() { this.worker.terminate(); this.worker = null; this.canvas.remove(); }
}
