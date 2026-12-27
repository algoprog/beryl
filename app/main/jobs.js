// SPDX-License-Identifier: AGPL-3.0
// The conversion queue: one video at a time, so each gets the whole machine.
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';

export class Jobs {
  constructor(engine, changed, finished) { this.engine = engine; this.changed = changed; this.finished = finished; this.list = []; this.next = 1; engine.on('event', (m) => this.event(m)); engine.on('crash', () => { const j = this.running(); if (j) { rmSync(`${j.output}.part${path.extname(j.output)}`, { force: true }); j.state = 'failed'; j.error = 'The engine stopped while converting.'; this.finished(j); this.pump(); } }); }
  running() { return this.list.find((j) => j.state === 'working' || j.state === 'paused'); }
  /** Whether there is still something to do. */
  busy() { return this.list.some((j) => ['waiting', 'working', 'paused'].includes(j.state)); }

  /** A free name next to the original or in the chosen folder. */
  output(input, o) {
    const dir = o.folder || path.dirname(input), base = path.basename(input, path.extname(input)) + (o.suffix || ''), ext = '.' + (o.format || 'mp4'); let f = path.join(dir, base + ext);
    for (let i = 2; existsSync(f) || this.list.some((j) => j.output === f && (j.state === 'waiting' || j === this.running())); i++) f = path.join(dir, `${base} ${i}${ext}`); return f;
  }
  add(files, o) {
    for (const f of files) this.list.push({ id: String(this.next++), input: f.path, name: path.basename(f.path), output: this.output(f.path, o), codec: o.codec, quality: o.quality, format: o.format, restore: o.restore !== false, upscale: !!o.upscale, smooth: !!o.smooth, fields: f.fields, look: f.look, sound: f.sound /* what was set for this video only, in the engine's words */, start: f.start || 0, end: f.end || 0, duration: f.duration || 0, state: 'waiting', done: 0, fps: 0, left: 0 }); this.pump();
  }
  async pump() {
    this.changed(this.list); if (this.running()) return; const j = this.list.find((x) => x.state === 'waiting'); if (!j) return; j.state = 'working'; j.began = Date.now(); this.changed(this.list);
    try { await this.engine.ready(); await this.engine.request('convert', { job: j.id, input: j.input, output: j.output, codec: j.codec, quality: j.quality, restore: j.restore, upscale: j.upscale, smooth: j.smooth, fields: j.fields, look: j.look, sound: j.sound, start: j.start, end: j.end }); } catch (e) { j.state = 'failed'; j.error = e.message; this.pump(); }
  }
  event(m) {
    const j = this.list.find((x) => x.id === m.job); if (!j) return;
    if (m.event === 'progress') { const t = Date.now(); if (j.last) { const v = (m.done - j.last.done) / Math.max(1, t - j.last.t); if (t - j.last.t > 900) { j.speed = j.speed ? j.speed * 0.7 + v * 0.3 : v; j.last = { t, done: m.done }; } } else j.last = { t, done: m.done }; j.done = m.done; j.fps = m.fps; j.scenes = m.scenes; j.left = j.speed > 0 ? (1 - m.done) / j.speed / 1000 : 0; this.changed(this.list); }
    if (m.event === 'converted') { j.state = m.ok ? 'done' : m.cancelled ? 'cancelled' : 'failed'; j.error = m.cancelled ? '' : m.error; j.took = (Date.now() - j.began) / 1000; if (m.ok) j.done = 1; this.finished(j); this.pump(); }
  }
  act(id, what) {
    const j = this.list.find((x) => x.id === id);
    if (what === 'clear') this.list = this.list.filter((x) => ['waiting', 'working', 'paused'].includes(x.state)); else if (what === 'halt') this.list = this.list.filter((x) => x.state !== 'waiting');
    else if (!j) return;
    else if (what === 'cancel') { if (j.state === 'waiting') j.state = 'cancelled'; else this.engine.send('cancel', { job: id }); }
    else if (what === 'pause' && j.state === 'working') { j.state = 'paused'; this.engine.send('pause', { job: id }); }
    else if (what === 'resume' && j.state === 'paused') { j.state = 'working'; j.last = null; this.engine.send('resume', { job: id }); }
    else if (what === 'retry') { Object.assign(j, { state: 'waiting', done: 0, error: '', last: null, speed: 0 }); this.pump(); return; }
    else if (what === 'remove' && !['working', 'paused'].includes(j.state)) this.list = this.list.filter((x) => x !== j);
    this.changed(this.list);
  }
}
