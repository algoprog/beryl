// SPDX-License-Identifier: AGPL-3.0
// What is made of videos. Conversions go one at a time, so each gets the whole machine. Parts that are cut out or become a GIF take
// seconds: they go beside those, one at a time as well. With FlashVSR a conversion can take hours. What is finished of it is kept in a
// folder of its own, and it goes on from there: after a pause, after something went wrong, and the next time Beryl is open.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const OPEN = ['waiting', 'working', 'paused'], AT = ['working', 'paused'], NOTE = 'job.json';
/** What has to be known of a conversion to go on with it some other day. */
const KEPT = ['input', 'name', 'output', 'codec', 'quality', 'format', 'restore', 'smooth', 'fields', 'look', 'sound', 'start', 'end', 'duration', 'redraw', 'done', 'added', 'error'];
/** Paused, one with FlashVSR takes nothing of the computer: others can go on, and nothing is lost when Beryl is closed. */
const idle = (j) => !!j.redraw && j.state === 'paused';

export class Jobs {
  #fetches = new Map();
  /** `dir`: where the folders for FlashVSR are; `network`: see redraw.js. */
  constructor(engine, changed, finished, { dir, network } = {}) {
    Object.assign(this, { engine, changed, finished, dir, network, list: [], next: 1, held: false, resting: false }); engine.on('event', (m) => this.event(m));
    engine.on('crash', () => {
      for (const j of this.list.filter((x) => x.begun && (x.ending || AT.includes(x.state)))) if (j.ending) j.ending = j.begun = false; else if (j.redraw) this.#fell(j, 'The engine stopped while converting.'); else { rmSync(`${j.output}.part${path.extname(j.output)}`, { force: true }); j.state = 'failed'; j.error = `The engine stopped while ${j.kind ? 'saving it' : 'converting'}.`; this.finished(j); } this.pump();
    });
  }
  /** The conversion that is at work, or with `quick` the part of a video. */
  running(quick = false) { return this.list.find((j) => AT.includes(j.state) && !idle(j) && !!j.kind === quick); }
  /** Whether there is still something to do. */
  busy() { return this.list.some((j) => OPEN.includes(j.state) && !idle(j)); }

  #free(dir, base, ext) { let f = path.join(dir, base + ext); for (let i = 2; existsSync(f) || this.list.some((j) => j.output === f && OPEN.includes(j.state)); i++) f = path.join(dir, `${base} ${i}${ext}`); return f; }
  /** A free name next to the original or in the chosen folder. `what`: which part of it that is. */
  output(input, o, what = '') { return this.#free(o.folder || path.dirname(input), path.basename(input, path.extname(input)) + (what && ` ${what}`) + (o.suffix || ''), '.' + (o.format || 'mp4')); }
  /** `files`: [{ path, duration, start, end, parts, what, label, fields, look, sound, redraw }]. `parts`: [[start, end], …], which become one; `what`: as in output(). `redraw`: with FlashVSR, { longer, shorter: how long the sides can be, 0 for as they are, effort: how many times the work for 128 x 128 pixels that is }. */
  add(files, o) {
    for (const f of files) {
      const j = { id: String(this.next++), input: f.path, name: path.basename(f.path), label: f.label, output: this.output(f.path, o, f.what), codec: o.codec, quality: o.quality, format: o.format, restore: o.restore !== false, upscale: !!o.upscale && !f.redraw, smooth: !!o.smooth, fields: f.fields, look: f.look, sound: f.sound /* what was set for this video only, in the engine's words */, start: f.start || 0, end: f.end || 0, parts: f.parts, duration: f.duration || 0, state: 'waiting', done: 0, fps: 0, left: 0 };
      if (f.redraw) { Object.assign(j, { redraw: f.redraw, added: Date.now(), dir: path.join(this.dir, `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`) }); this.#write(j); } this.list.push(j);
    } this.pump();
  }
  /** A part of a video. `kind`: "cut", as it is, or "gif". `o`: { input, source: what the engine reads, name, label, output, start, end, parts } and for a GIF { size, restore, fields, look }. Returns its number. */
  take(kind, o) { if (this.list.some((j) => j.output === o.output && OPEN.includes(j.state))) throw new Error('This file is being saved already.'); const id = String(this.next++); this.list.push({ ...o, id, kind, state: 'waiting', done: 0, left: 0 }); this.pump(); return id; }

  // ---- with FlashVSR ----
  /** Notes what is to be done, so that it is gone on with. */
  #write(j) { const file = path.join(j.dir, NOTE); try { mkdirSync(j.dir, { recursive: true, mode: 0o700 }); writeFileSync(`${file}.part`, JSON.stringify({ ...Object.fromEntries(KEPT.map((k) => [k, j[k]])), paused: j.state === 'paused' }), { mode: 0o600 }); renameSync(`${file}.part`, file); } catch (e) { console.error('conversion not noted:', e.message); } }
  #drop(j, all = true) { if (j.redraw) try { rmSync(all ? j.dir : path.join(j.dir, NOTE), { recursive: true, force: true }); } catch { /* it goes at the next start */ } }
  /** Those that were not finished when Beryl was closed. They go on, unless somebody had paused them. */
  again() {
    let names = []; try { names = readdirSync(this.dir); } catch { return; } /* there never was one */ const found = []; for (const name of names) {
      const dir = path.join(this.dir, name); try { found.push({ ...JSON.parse(readFileSync(path.join(dir, NOTE), 'utf8')), dir }); } catch (e) { if (e.code === 'ENOENT' || e instanceof SyntaxError) rmSync(dir, { recursive: true, force: true }); } // one that was cancelled
    }
    for (const { paused, ...j } of found.sort((a, b) => a.added - b.added)) { if (existsSync(j.output)) { const e = path.extname(j.output); j.output = this.#free(path.dirname(j.output), path.basename(j.output, e), e); } this.list.push({ ...j, id: String(this.next++), state: j.error ? 'failed' : paused ? 'paused' : 'waiting', fps: 0, left: 0 }); } this.pump();
  }
  /** Ends the work on it, for now or for good. What is finished stays in its folder. */
  #halt(j, state) { Object.assign(j, { state, left: 0 }); this.#fetches.get(j)?.abort(); if (j.begun && !j.ending) { j.ending = true; this.engine.send('cancel', { job: j.id }); } }
  /** It ended before it was done. When it got somewhere it goes on by itself: hours of work are not to stand still over one mishap. */
  #fell(j, why) { j.begun = false; if (j.fresh) j.state = 'waiting'; else { j.state = 'failed'; j.error = why; this.#write(j); this.finished(j); } }
  async #network(j) { const { withoutRedraw } = this.engine.state; if (withoutRedraw) throw new Error(withoutRedraw); const stop = new AbortController(); this.#fetches.set(j, stop); try { return await this.network.file((got, all) => { Object.assign(j, { got, all }); this.changed(this.list); }, stop.signal); } finally { this.#fetches.delete(j); j.got = j.all = 0; } }
  /** Somebody waits for something short that needs the whole machine: conversions stand still until it is over. One with FlashVSR gives back its memory for that. */
  hold(on) {
    if (on === this.held) return; this.held = on; const j = this.running(); if (j?.redraw) { if (on && j.begun) { this.#halt(j, 'waiting'); this.changed(this.list); } } else if (j?.state === 'working' && j.begun) this.engine.send(on ? 'pause' : 'resume', { job: j.id }); if (!on) this.pump();
  }
  /** A video that is watched needs the graphics chip: FlashVSR rests for so long. */
  rest(on) { if (on === this.resting) return; this.resting = on; this.engine.send('rest', { on }); const j = this.running(); if (j?.redraw) { j.resting = on; this.changed(this.list); } }

  // ---- one after the other ----
  pump() { this.changed(this.list); this.#start(false); this.#start(true); }
  async #start(quick) {
    if (this.running(quick) || (this.held && !quick)) return; const j = this.list.find((x) => x.state === 'waiting' && !x.ending && !!x.kind === quick); if (!j) return; const turn = (j.turn || 0) + 1; Object.assign(j, { state: 'working', began: Date.now(), begun: false, turn, fresh: false, first: undefined }); this.changed(this.list);
    const on = () => j.turn === turn && (j.redraw ? j.state === 'working' : AT.includes(j.state)); /* somebody may have changed their mind */ try {
      if (j.kind !== 'cut') await this.engine.ready(); const model = j.redraw && on() && await this.#network(j); if (model) await this.engine.ready(); if (!on()) return this.pump(); if (this.held && j.redraw) { j.state = 'waiting'; this.changed(this.list); return; } j.begun = true; const { id: job, output, start, end, parts } = j;
      if (j.redraw) { j.resting = this.resting; this.engine.send('rest', { on: this.resting }); } const { longer, shorter, effort } = j.redraw || {}, redraw = model ? { model, folder: j.dir, longer, shorter, pace: this.network.pace * effort } : undefined;
      if (j.kind === 'cut') await this.engine.request('cut', { job, input: j.source, output, start, end, parts }); else await this.engine.request('convert', { job, input: j.source || j.input, output, start, end, parts, codec: j.codec, quality: j.quality, size: j.size, restore: j.restore, upscale: j.upscale, smooth: j.smooth, fields: j.fields, look: j.look, sound: j.sound, redraw }); if (!j.redraw && (j.state === 'paused' || (this.held && !quick))) this.engine.send('pause', { job });
    } catch (e) { if (!on()) return this.pump(); j.begun = false; j.state = 'failed'; j.error = e.message; if (j.redraw) { this.#write(j); this.finished(j); } this.pump(); }
  }
  event(m) {
    const j = this.list.find((x) => x.id === m.job); if (!j) return;
    if (m.event === 'progress' && j.redraw) { if (j.ending) return; j.first ??= m.frames; if (m.frames - j.first >= 64) j.fresh = true; /* at least one piece was put into the folder */ if (m.pace > 0) this.network.took(j.redraw.effort, m.pace); Object.assign(j, { done: m.done, fps: m.fps, left: m.left, scenes: m.scenes }); if (m.done - (j.noted || 0) >= 0.01) { j.noted = m.done; this.#write(j); } this.changed(this.list); return; }
    if (m.event === 'progress') { const t = Date.now(); if (j.last) { const v = (m.done - j.last.done) / Math.max(1, t - j.last.t); if (t - j.last.t > 900) { j.speed = j.speed ? j.speed * 0.7 + v * 0.3 : v; j.last = { t, done: m.done }; } } else j.last = { t, done: m.done }; j.done = m.done; j.fps = m.fps; j.scenes = m.scenes; j.left = j.speed > 0 ? (1 - m.done) / j.speed / 1000 : 0; this.changed(this.list); }
    if (m.event === 'converted') {
      const meant = j.ending || m.cancelled; j.ending = false; if (j.redraw && !m.ok) { if (meant) j.begun = false; /* `state` says what becomes of it */ else this.#fell(j, m.error); this.pump(); return; }
      j.state = m.ok ? 'done' : m.cancelled ? 'cancelled' : 'failed'; j.error = m.cancelled ? '' : m.error; j.took = (Date.now() - j.began) / 1000; j.early = Math.max(0, ...(m.early || [])); if (m.ok) { j.done = 1; this.#drop(j); try { j.bytes = statSync(j.output).size; } catch { /* it was put elsewhere already */ } } this.finished(j); this.pump();
    }
  }
  act(id, what) {
    const j = this.list.find((x) => x.id === id), away = (gone) => { const l = this.list.filter(gone); this.list = this.list.filter((x) => !l.includes(x)); for (const x of l) this.#drop(x); };
    if (what === 'clear') away((x) => !OPEN.includes(x.state)); else if (what === 'halt') away((x) => x.state === 'waiting' && !(x.redraw && x.done)); /* what has begun stays */
    else if (!j) return;
    else if (j.redraw && /^(cancel|pause|resume|retry)$/.test(what)) {
      if (what === 'pause' && j.state === 'working') this.#halt(j, 'paused'); else if (what === 'cancel' && OPEN.includes(j.state)) this.#halt(j, 'cancelled'); else if ((what === 'resume' && j.state === 'paused') || (what === 'retry' && !OPEN.includes(j.state))) Object.assign(j, { state: 'waiting', error: '' }); else return;
      if (j.state === 'cancelled') this.#drop(j, false); /* what is finished is there as long as it is in the list, should they think again */ else this.#write(j); this.pump(); return;
    }
    else if (what === 'cancel') { if (!AT.includes(j.state) || !j.begun) j.state = 'cancelled'; else this.engine.send(j.kind === 'cut' ? 'cutStop' : 'cancel', { job: id }); }
    else if (what === 'pause' && j.state === 'working') { j.state = 'paused'; if (j.begun) this.engine.send('pause', { job: id }); }
    else if (what === 'resume' && j.state === 'paused') { j.state = 'working'; j.last = null; if (j.begun && !this.held) this.engine.send('resume', { job: id }); }
    else if (what === 'retry') { Object.assign(j, { state: 'waiting', done: 0, error: '', last: null, speed: 0 }); this.pump(); return; }
    else if (what === 'remove' && !AT.includes(j.state)) away((x) => x === j);
    this.changed(this.list);
  }
}
