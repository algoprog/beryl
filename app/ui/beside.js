// SPDX-License-Identifier: AGPL-3.0
// The untouched video next to finished video, for comparing. It plays silently in a second <video>, a few pictures in front of
// the first, and keeps those pictures until it is their turn: so both sides always show the same moment.
import { clamp, lada } from './lib.js';
import { StreamSource } from './stream.js';

const FRONT = 0.09, KEEP = 8; // seconds in front; pictures kept
export class Beside {
  /** `changed`: another picture is there. */
  constructor(video, changed) { this.video = video; this.changed = changed; this.pictures = []; this.on = false; video.addEventListener('seeking', () => this.#drop()); video.addEventListener('seeked', () => this.#take()); video.addEventListener('loadeddata', () => { if (!video.seeking) this.#take(); /* at the very beginning it has nowhere to go to */ }); video.addEventListener('error', () => { if (this.on && !this.stream) { const o = this.opened; this.close(); this.open(o[0], false, o[2], this.main); } }); }
  open(file, playable, offset, main) {
    if (this.on) return; const v = this.video; this.on = true; this.main = main; this.opened = [file, playable, offset]; v.muted = true; const t = main.currentTime;
    if (playable) v.src = file.url; else { this.stream = new StreamSource(v, { engine: lada.engine, path: file.path, offset, duration: file.info.duration, place: 'beside' }, { failed: () => this.close() }); this.stream.start(t); }
    v.currentTime = t; this.#next(); this.timer = setInterval(() => this.follow(), 100);
  }
  close() { if (!this.on) return; const v = this.video; this.on = false; clearInterval(this.timer); v.cancelVideoFrameCallback(this.callback); v.pause(); this.stream?.close(); this.stream = null; v.removeAttribute('src'); v.load(); this.#drop(); }
  #next() { this.video.cancelVideoFrameCallback(this.callback); this.callback = this.video.requestVideoFrameCallback(() => { this.#next(); this.#take(); }); }
  #drop() { for (const f of this.pictures) f.close(); this.pictures = []; }
  #take() {
    if (!this.on || this.video.readyState < 2) return; let f; try { f = new VideoFrame(this.video); } catch { return; } const l = this.pictures; if (l.at(-1)?.timestamp >= f.timestamp) { f.close(); return; }
    l.push(f); while (l.length > KEEP) l.shift().close(); if (l.length === 1 || this.main.paused) this.changed();
  }
  /** The picture that is on screen at `t`, if it is there. */
  at(t) { const l = this.pictures, v = this.video; while (l.length > 1 && l[1].timestamp / 1e6 <= t + 2e-3) l.shift().close(); if (!l.length || l[0].timestamp / 1e6 <= t + 2e-3) return l[0]; if (this.main.paused && v.currentTime > t + 1e-3) this.#go(t); /* it has begun already when the next picture here comes: at 60 a second they are not at the same moments */ return null; }
  /** Keeps it a little in front of the first player. */
  follow() {
    const v = this.video, m = this.main; if (!this.on || v.readyState < 1 || v.seeking) return; const off = v.currentTime - m.currentTime, front = FRONT * Math.max(1, m.playbackRate);
    if (m.paused || m.seeking) { if (!v.paused) v.pause(); if (off < -0.02 || off > 0.3) this.#go(m.currentTime); return; }
    if (Math.abs(off - front) > 0.3 * Math.max(1, m.playbackRate)) this.#go(m.currentTime + front); else v.playbackRate = m.playbackRate * clamp(1 - 2 * (off - front), 0.8, 1.25); if (v.paused && !v.ended) v.play().catch(() => {});
  }
  #go(t) { this.video.currentTime = this.stream ? this.stream.seek(t) : t; }
}
