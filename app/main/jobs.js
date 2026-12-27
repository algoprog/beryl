// SPDX-License-Identifier: AGPL-3.0
// What is made of videos. Conversions go one at a time, so each gets the whole machine. Parts that are cut out or become a GIF take
// seconds: they go beside those, one at a time as well.
import { existsSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

const OPEN = ['waiting', 'working', 'paused'], AT = ['working', 'paused'];
export class Jobs {
  constructor(engine, changed, finished) {
    Object.assign(this, { engine, changed, finished, list: [], next: 1 }); engine.on('event', (m) => this.event(m));
    engine.on('crash', () => { for (const j of this.list.filter((x) => AT.includes(x.state) && x.begun)) { rmSync(`${j.output}.part${path.extname(j.output)}`, { force: true }); j.state = 'failed'; j.error = `The engine stopped while ${j.kind ? 'saving it' : 'converting'}.`; this.finished(j); } this.pump(); });
  }
  /** The conversion that is at work, or with `quick` the part of a video. */
  running(quick = false) { return this.list.find((j) => AT.includes(j.state) && !!j.kind === quick); }
  /** Whether there is still something to do. */
  busy() { return this.list.some((j) => OPEN.includes(j.state)); }

  /** A free name next to the original or in the chosen folder. */
  output(input, o) {
    const dir = o.folder || path.dirname(input), base = path.basename(input, path.extname(input)) + (o.suffix || ''), ext = '.' + (o.format || 'mp4'); let f = path.join(dir, base + ext);
    for (let i = 2; existsSync(f) || this.list.some((j) => j.output === f && OPEN.includes(j.state)); i++) f = path.join(dir, `${base} ${i}${ext}`); return f;
  }
  add(files, o) {
    for (const f of files) this.list.push({ id: String(this.next++), input: f.path, name: path.basename(f.path), output: this.output(f.path, o), codec: o.codec, quality: o.quality, format: o.format, restore: o.restore !== false, upscale: !!o.upscale, smooth: !!o.smooth, fields: f.fields, look: f.look, sound: f.sound /* what was set for this video only, in the engine's words */, start: f.start || 0, end: f.end || 0, duration: f.duration || 0, state: 'waiting', done: 0, fps: 0, left: 0 }); this.pump();
  }
  /** A part of a video. `kind`: "cut", as it is, or "gif". `o`: { input, source: what the engine reads, name, label, output, start, end } and for a GIF { size, restore, fields, look }. Returns its number. */
  take(kind, o) { if (this.list.some((j) => j.output === o.output && OPEN.includes(j.state))) throw new Error('This file is being saved already.'); const id = String(this.next++); this.list.push({ ...o, id, kind, state: 'waiting', done: 0, left: 0 }); this.pump(); return id; }

  pump() { this.changed(this.list); this.#start(false); this.#start(true); }
  async #start(quick) {
    if (this.running(quick)) return; const j = this.list.find((x) => x.state === 'waiting' && !!x.kind === quick); if (!j) return; const turn = (j.turn || 0) + 1; Object.assign(j, { state: 'working', began: Date.now(), begun: false, turn }); this.changed(this.list);
    try {
      if (j.kind !== 'cut') await this.engine.ready(); if (!AT.includes(j.state) || j.turn !== turn) return this.pump(); j.begun = true; const { id: job, output, start, end } = j;
      if (j.kind === 'cut') await this.engine.request('cut', { job, input: j.source, output, start, end }); else await this.engine.request('convert', { job, input: j.source || j.input, output, start, end, codec: j.codec, quality: j.quality, size: j.size, restore: j.restore, upscale: j.upscale, smooth: j.smooth, fields: j.fields, look: j.look, sound: j.sound }); if (j.state === 'paused') this.engine.send('pause', { job });
    } catch (e) { if (!AT.includes(j.state) || j.turn !== turn) return; j.state = 'failed'; j.error = e.message; this.pump(); }
  }
  event(m) {
    const j = this.list.find((x) => x.id === m.job); if (!j) return;
    if (m.event === 'progress') { const t = Date.now(); if (j.last) { const v = (m.done - j.last.done) / Math.max(1, t - j.last.t); if (t - j.last.t > 900) { j.speed = j.speed ? j.speed * 0.7 + v * 0.3 : v; j.last = { t, done: m.done }; } } else j.last = { t, done: m.done }; j.done = m.done; j.fps = m.fps; j.scenes = m.scenes; j.left = j.speed > 0 ? (1 - m.done) / j.speed / 1000 : 0; this.changed(this.list); }
    if (m.event === 'converted') { j.state = m.ok ? 'done' : m.cancelled ? 'cancelled' : 'failed'; j.error = m.cancelled ? '' : m.error; j.took = (Date.now() - j.began) / 1000; j.early = m.early || 0; if (m.ok) { j.done = 1; try { j.bytes = statSync(j.output).size; } catch { /* it was put elsewhere already */ } } this.finished(j); this.pump(); }
  }
  act(id, what) {
    const j = this.list.find((x) => x.id === id);
    if (what === 'clear') this.list = this.list.filter((x) => OPEN.includes(x.state)); else if (what === 'halt') this.list = this.list.filter((x) => x.state !== 'waiting');
    else if (!j) return;
    else if (what === 'cancel') { if (!AT.includes(j.state) || !j.begun) j.state = 'cancelled'; else this.engine.send(j.kind === 'cut' ? 'cutStop' : 'cancel', { job: id }); }
    else if (what === 'pause' && j.state === 'working') { j.state = 'paused'; if (j.begun) this.engine.send('pause', { job: id }); }
    else if (what === 'resume' && j.state === 'paused') { j.state = 'working'; j.last = null; if (j.begun) this.engine.send('resume', { job: id }); }
    else if (what === 'retry') { Object.assign(j, { state: 'waiting', done: 0, error: '', last: null, speed: 0 }); this.pump(); return; }
    else if (what === 'remove' && !AT.includes(j.state)) this.list = this.list.filter((x) => x !== j);
    this.changed(this.list);
  }
}
