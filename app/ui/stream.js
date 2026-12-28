// SPDX-License-Identifier: AGPL-3.0
// Feeds a <video> element with a stream the engine makes: finished video, and files the browser cannot open itself (AVI, WMV,
// AC-3 sound...). The app's player and the extension for Chrome both use it.
let next = Math.floor(Math.random() * 2e7) * 100; // numbers of streams, different everywhere
/** Whether HEVC plays here, also with 10 bits. Outside of Macs that takes a graphics chip that can; where it does not, the engine makes H.264. */
export const hevc = () => MediaSource.isTypeSupported('video/mp4; codecs="hvc1.2.4.L153.B0"');
export class StreamSource {
  /** `of`: { engine(command, arguments), path, offset: container time of the video's second 0, duration, place: which of the engine's streams, options: what else it is asked for }. `on`: { failed(error), info(stream), grown(), cut(): whether the end that came is none }. */
  constructor(video, of, on) { Object.assign(this, { video, offset: 0, place: '', options: {}, ...of, on, chunks: [], id: 0, ended: false, sb: null, closed: false }); this.ms = new MediaSource(); this.url = URL.createObjectURL(this.ms); this.opened = new Promise((r) => this.ms.addEventListener('sourceopen', r, { once: true })); video.src = this.url; }
  /** Has the video from `t` on made. `keep`: what is there stays, until something newer comes for the same time. `exact`: not with the picture that is on screen at `t`, but with the first one from there on. */
  start(t, keep = false, exact = false) { this.#begin(t, keep, exact).catch((e) => { if (!this.closed) this.on.failed(e); }); }
  async #begin(t, keep, exact) { if (!keep) { this.from = t; this.chunks = []; this.fresh = true; } this.keep = keep; this.ended = false; this.id = ++next; const id = this.id; await this.opened; if (!this.closed && id === this.id) await this.engine('stream', { path: this.path, time: t + this.offset, stream: id, place: this.place, exact, hevc: hevc(), ...this.options }); }
  /** The part around `t` that is there without a gap: [from, to]. */
  span(t) { if (!this.fresh) { const b = this.video.buffered; for (let i = 0; i < b.length; i++) if (t >= b.start(i) - 1e-3 && t < b.end(i)) return [b.start(i), b.end(i)]; } return [t, t]; }
  end(t) { return this.span(t)[1]; }
  /** How far it has been made, wherever that is. */
  get made() { const b = this.video.buffered; return this.fresh || !b.length ? this.from : Math.max(this.from, b.end(b.length - 1)); }
  /** Everything up to the end of the video is there. */
  complete(t) { return this.ms.readyState === 'ended' && this.end(t) > t; }
  /** Has the video from `t` on made if it is neither there nor on its way. Returns where to go: the first picture may come a little later than asked. */
  seek(t) {
    if (this.fresh ? Math.abs(t - this.from) < 0.05 : this.end(t) - t > (this.ended ? 0 : 0.1)) return t; const b = this.video.buffered, n = b.length;
    if (!this.fresh && n) { if (t >= this.from - 1e-3 && t < b.start(0)) return b.start(0) + 0.001; if (!this.ended && t >= b.end(n - 1) - 0.1 && t < b.end(n - 1) + 0.4) return t; } this.start(t); return t;
  }
  /** The engine was started anew: ask again for what is still missing. */
  again() { if (!this.ended) this.start(this.video.currentTime); }

  event(m) {
    if (m.stream !== this.id || this.closed) return; if (m.event === 'streamWithout') this.on.without?.(m.error); else if (m.event === 'streamInfo') { this.on.info?.(m); this.chunks.push({ ...m, clear: !this.keep }); this.#pump(); } else if (m.event === 'streamFailed') this.on.failed(new Error(m.error));
    else if (m.event === 'streamEnd') { if (m.more) this.start(m.time - this.offset, true, true); else if (!this.on.cut?.()) { this.ended = true; this.#pump(); } } // more: a video in the browser went on in another quality
  }
  data(buffer) { if (new DataView(buffer).getUint32(0, true) !== this.id || this.closed) return; this.chunks.push(new Uint8Array(buffer, 4)); this.#pump(); }

  /** Before the data of another stream. True when that takes a moment. */
  #turn(m) {
    const { ms } = this; if (!MediaSource.isTypeSupported(m.mime)) throw new Error(`This video can't be played here (${m.mime}).`); this.fresh = false;
    if (!this.sb) { const sb = this.sb = ms.addSourceBuffer(m.mime); sb.addEventListener('updateend', () => { this.#pump(); if (!this.closed) this.on.grown?.(); }); sb.addEventListener('error', () => this.on.failed(new Error('The video data could not be read.'))); if (this.duration > 0) ms.duration = this.duration; }
    else { if (ms.readyState === 'open') this.sb.abort(); if (this.mime !== m.mime) this.sb.changeType(m.mime); }
    this.mime = m.mime; this.sb.timestampOffset = -this.offset - m.lead; if (m.clear && this.sb.buffered.length) { this.sb.remove(0, Infinity); return true; } return false;
  }
  #pump() {
    const { ms, video, chunks } = this; if (this.closed || ms.readyState === 'closed' || this.sb?.updating) return;
    try {
      while (chunks[0]?.mime) if (this.#turn(chunks.shift())) return; const { sb } = this; if (!sb || this.fresh) return;
      if (chunks.length) {
        let n = 0, k = 0; while (k < chunks.length && !chunks[k].mime && (k === 0 || n + chunks[k].length < 4 << 20)) n += chunks[k++].length; // join small pieces
        const all = k === 1 ? chunks[0] : new Uint8Array(n); if (k > 1) { let at = 0; for (let i = 0; i < k; i++) { all.set(chunks[i], at); at += chunks[i].length; } }
        try { sb.appendBuffer(all); chunks.splice(0, k); } catch (e) { if (e.name !== 'QuotaExceededError') throw e; const old = video.currentTime - 8; if (sb.buffered.length && sb.buffered.start(0) < old) sb.remove(0, old); else setTimeout(() => this.#pump(), 500); }
      } else if (this.ended && ms.readyState === 'open') ms.endOfStream();
      if (video.readyState < 3 && sb.buffered.length && video.currentTime < sb.buffered.start(0)) { video.currentTime = sb.buffered.start(0) + 0.001; return; } // the first picture comes a little later than asked: go there
      if (chunks.length || this.ended || sb.updating) return;
      if (sb.buffered.length && sb.buffered.start(0) < video.currentTime - 60) sb.remove(0, video.currentTime - 45);
    } catch (e) { this.on.failed(e); }
  }
  close() { this.closed = true; this.chunks = []; URL.revokeObjectURL(this.url); this.engine('streamStop', { place: this.place }).catch(() => {}); }
}
