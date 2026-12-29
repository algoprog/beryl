// SPDX-License-Identifier: AGPL-3.0
// FlashVSR, which draws the pictures of a video again (engine/src/redraw). Here: its network, a large file that is fetched when it is first
// needed, how fast it is on this computer, and what somebody tries with it before the long work, or wants of a single picture. A photo is
// tried in the same way, with FlashVSR or without.
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const FIRST = 0.38, CORES = 16; // seconds for 16 pictures of 128 x 128 pixels on an M2 Pro with so many graphics cores: this is expected until it was measured

export class Network {
  #under = null;
  /** `kept`: { get(), set(seconds) } of the speed that was measured here. `cores()`: how many the graphics chip has, or 0. */
  constructor(models, kept, cores) { Object.assign(this, { models, kept, cores }); }
  /** How many seconds 16 pictures of 128 x 128 pixels are expected to take. Larger ones take that times their `effort` (app/ui/redraw.js). */
  get pace() { return this.kept.get() || FIRST * CORES / (this.cores() || 10); }
  took(effort, seconds) { if (effort > 0 && seconds > 0) this.kept.set(seconds / effort); }
  async missing() { return (await this.models.missing(['redraw'])).bytes; }
  /** Where the file is. When it is not there it is fetched first: all who wait for it hear how far it is, `told(bytes, all)`, and the download goes on until nobody wants it any more. */
  async file(told, signal) {
    const file = this.models.path('redraw'); while (this.#under?.stop.signal.aborted) await this.#under.done.catch(() => {}); if (!(await this.models.missing(['redraw'])).names.length) return file; signal.throwIfAborted(); const u = this.#under ||= this.#fetch(); u.heard.add(told); let left;
    try { await Promise.race([u.done, new Promise((_, no) => { left = () => no(signal.reason); signal.addEventListener('abort', left, { once: true }); })]); return file; } finally { signal.removeEventListener('abort', left); u.heard.delete(told); if (!u.heard.size) u.stop.abort(); }
  }
  #fetch() { const u = { heard: new Set(), stop: new AbortController() }; let last = 0; u.done = this.models.get(['redraw'], (got, all) => { const t = Date.now(); if (t - last < 250 && got < all) return; last = t; for (const f of u.heard) f(got, all); }, u.stop.signal).finally(() => { this.#under = null; }); u.done.catch(() => {}); return u; }
}

/** One at a time. Conversions wait for it (Jobs.hold): there is memory for one of them. */
export class Trial {
  #now = null; #n = 0;
  /** `dir`: a folder of its own for what was made. */
  constructor({ engine, network, jobs, dir }) {
    Object.assign(this, { engine, network, jobs, dir }); engine.on('crash', () => this.#now?.over?.({ error: 'The engine stopped. Try it again.' }));
    engine.on('event', (m) => { const t = this.#now; if (!t?.over || m.job !== t.job) return; if (m.event === 'progress') { if (m.pace > 0) network.took(t.effort, m.pace); t.told({ done: m.done, left: m.left }); } if (m.event === 'converted') t.over(m); });
  }
  /**
   * `kind`: "sample", about two seconds from `start`, twice as high as they are: above as the quick super-resolution makes them, below as FlashVSR does; or "picture",
   * the one that is shown at `start`; or "photo", for a picture that is no video: the file for it ends in `ext`. `redraw`: see Jobs.add; only a photo can do without.
   * `told`: { got, all } in bytes while the network is fetched, then { done, left }. Gives { file, width, height, restored, nothing }, all but the first as the engine
   * says it of a photo. The file is there until stop() or the next one.
   */
  async make(kind, o, told) { while (this.#now) await this.stop(); const t = this.#now = { job: `try ${++this.#n}`, stop: new AbortController(), told, effort: o.redraw?.effort, over: null }; t.work = this.#make(kind, o, t); return t.work; }
  async #make(kind, { input, start, restore, fields, look, redraw, upscale, times, ext }, t) {
    const { signal } = t.stop; let held = false; try {
      const model = redraw && await this.network.file((got, all) => t.told({ got, all }), signal), { longer, shorter, effort } = redraw || {}; await this.engine.ready(); signal.throwIfAborted(); this.jobs.hold(held = true); mkdirSync(this.dir, { recursive: true, mode: 0o700 }); const file = path.join(this.dir, `${this.#n}.${ext || (kind === 'picture' ? 'png' : 'mp4')}`);
      const { width, height, restored, nothing } = await this.#ask(t, { input, output: file, start, end: 0, codec: 'h264', restore, fields, look, upscale, times, redraw: model ? { model, longer, shorter, pace: this.network.pace * effort, compare: kind === 'sample' } : undefined }); signal.throwIfAborted(); t.file = file; return { file, width, height, restored, nothing };
    } finally { if (held) this.jobs.hold(false); }
  }
  async #ask(t, o) { const over = new Promise((done) => { t.over = done; }); try { await this.engine.request('convert', { job: t.job, quality: 0.85, ...o }); const m = await over; if (!m.ok) throw new Error(m.error || 'It was stopped.'); return m; } finally { t.over = null; } }
  /** The file that was made. */
  get file() { const f = this.#now?.file; if (!f) throw new Error('It isn’t there any more.'); return f; }
  /** Puts a photo that was made into a file of another kind. */
  async as(to) { await this.#ask(this.#now, { input: this.file, output: to, restore: false }); }
  /** Ends it, and takes away what it has made. */
  async stop() { const t = this.#now; if (!t) return; t.stop.abort(); if (t.over) this.engine.send('cancel', { job: t.job }); const late = setTimeout(() => t.over?.({}), 4000); await t.work.catch(() => {}); clearTimeout(late); if (this.#now === t) this.#now = null; this.clear(); }
  clear() { try { rmSync(this.dir, { recursive: true, force: true }); } catch { /* it goes at the next start */ } }
}
