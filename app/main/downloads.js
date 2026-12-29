// SPDX-License-Identifier: AGPL-3.0
// Downloads videos from websites, or only their sound: yt-dlp fetches the picture and the sound (program.js), the engine puts them into one file.
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, rename, rm, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { containerOf } from './formats.js';
import { explain } from './look.js';

const AT_ONCE = 2, OPEN = ['waiting', 'working', 'paused'], PLAIN = /^https?$/; // how many at a time; the others wait
const LINE = '@%(info.format_id)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.fragment_index)s|%(progress.fragment_count)s';

/** A title as the name of a file. */
export function nameOf(title) { let t = String(title).normalize('NFC').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, '').replace(/\s*[:/\\|]\s*/g, ' - ').replace(/[?*"<>]/g, '').replace(/\s+/g, ' ').replace(/^[.\s-]+|[.\s]+$/g, ''); while (Buffer.byteLength(t) > 200) t = t.slice(0, -1).trimEnd(); return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(t) ? `${t.replace(/\./g, ' ')} video` : t || 'Video'; } // (the first ones Windows keeps for itself)

export class Downloads {
  #running = new Map(); #next = 1;
  /** `folder()`: where they go; `temp`: where they are put together, emptied first; `changed()`: something in `list` did; `finished(d)`. */
  constructor({ program, look, engine, folder, temp, changed, finished }) {
    Object.assign(this, { program, look, engine, folder, temp, changed, finished, list: [] }); this.clean = rm(temp, { recursive: true, force: true }).catch(() => {});
    engine.on('event', (m) => { const d = m.event === 'joining' && this.list.find((x) => x.id === m.download); if (d && d.state === 'working') { d.done = 0.97 + 0.03 * m.done; d.joining = true; this.#say(d); } });
  }
  busy() { return this.list.some((d) => OPEN.includes(d.state)); }
  working() { return this.list.filter((d) => d.state === 'working'); }

  /** `id`, `quality`: what look.js found; "sound" is only its sound. `as`: what the file is to be called, if not like the video. Returns the new entry. */
  add(id, quality, as = '') {
    const f = this.look.get(id), q = quality === 'sound' ? f.sound : f.qualities.find((x) => x.id === quality); if (!q) throw new Error('This quality is not there.'); const again = this.list.find((d) => d.address === f.address && d.item === (f.info.id || '') && d.quality === q.id && OPEN.includes(d.state)); if (again) return again;
    const d = this.#entry(f.info.title || 'Video'); d.as = as; this.#choose(d, f, q); this.#pump(); return d;
  }
  /** All of a list, each in the best quality up to `step`, or only the sound. What each of them is made of is looked up when it is its turn. `only`: the numbers of those that are wanted, from 0. */
  addAll(id, { step, sound, only }) { for (const [n, x] of this.look.all(id).entries()) { if (only && !only.includes(n)) continue; const d = this.#entry(x.title); d.label = sound ? 'Sound' : ''; d.later = { ...x, pick: (f) => sound ? f.sound : f.qualities.find((q) => q.step && q.step <= step) || f.qualities.at(-1) }; } this.#pump(); }
  #entry(name) { const d = { id: `d${this.#next++}`, kind: 'download', name, address: '', item: '', quality: '', label: '', output: '', state: 'waiting', done: 0, bytes: 0, left: 0, speed: 0, error: '' }; for (const k of ['of', 'later', 'as']) Object.defineProperty(d, k, { value: null, writable: true }); /* these are not for the window */ this.list.push(d); return d; }
  #choose(d, f, q) { Object.assign(d, { name: f.info.title || d.name, address: f.address, item: f.info.id || '', quality: q.id, label: q.label, bytes: q.bytes }); d.of = { found: f, q, at: Date.now() }; }
  #pump() { while (this.#running.size < AT_ONCE) { const d = this.list.find((x) => x.state === 'waiting'); if (!d) break; this.#start(d); } this.changed(); }
  #say(d, now = false) { const t = Date.now(); if (now || t - (this.said || 0) > 200) { this.said = t; this.changed(); } }

  async #start(d) {
    const stop = new AbortController(), dir = path.join(this.temp, d.id); this.#running.set(d.id, stop); Object.assign(d, { state: 'working', error: '', joining: false, began: Date.now(), left: 0, speed: 0 }); const from = d.done;
    try {
      if (!d.of) { const a = await d.later.get({ signal: stop.signal }); stop.signal.throwIfAborted(); if (a.kind !== 'video') throw new Error('There are several videos at this address. Open its link to choose one.'); const f = this.look.get(a.id), q = d.later.pick(f); if (!q) throw new Error(a.sound ? 'There is only sound at this address, no video.' : 'This video has no sound.'); this.#choose(d, f, q); this.#say(d, true); } const { q } = d.of, parts = [q.picture, q.sound].filter(Boolean);
      await this.clean; await mkdir(dir, { recursive: true }); const to = this.folder(); await mkdir(to, { recursive: true }); const { bavail, bsize } = await statfs(to), need = d.bytes * (this.#alone(q) ? 1 : 2); if (need && bavail * bsize < need + 2e8) throw new Error(`There is not enough free space on this disk. ${((need + 2e8) / 1e9).toFixed(1)} GB are needed.`);
      await this.#fetch(d, dir, parts, stop.signal); const files = await readdir(dir), inputs = parts.map((f) => files.find((n) => n.startsWith(`${f.format_id}.`) && !/\.(part|ytdl|txt|json)$/.test(n))).map((n) => { if (!n) throw new Error('The website sent nothing.'); return path.join(dir, n); });
      d.left = 0; if (q.only) await this.#sound(d, inputs[0], dir, to, stop.signal); else if (this.#alone(q)) { await this.#move(d, inputs[0], to, path.extname(inputs[0]).slice(1) || 'mp4'); } else await this.#join(d, inputs, to, containerOf(q), stop.signal);
      Object.assign(d, { state: 'done', done: 1, took: (Date.now() - d.began) / 1000 }); await rm(dir, { recursive: true, force: true });
    } catch (e) { d.speed = d.left = 0; if (stop.signal.aborted) { d.state = stop.signal.reason === 'pause' ? 'paused' : 'cancelled'; if (d.state === 'paused') d.done = Math.max(from, d.done); else { d.done = 0; await rm(dir, { recursive: true, force: true }).catch(() => {}); } } else Object.assign(d, { state: 'failed', error: e.said === undefined ? e.message : explain(e.said).message }); }
    this.#running.delete(d.id); if (d.state === 'done' || d.state === 'failed') this.finished(d); this.#pump();
  }
  async #move(d, file, to, ext) { d.output = this.#free(to, d.as || d.name, ext); await rename(file, d.output).catch(async (e) => { if (e.code !== 'EXDEV') throw e; await copyFile(file, d.output); }); }
  /** One file with everything in it stays as the website has it. */
  #alone(q) { return !q.sound && PLAIN.test(q.picture.protocol || 'https') && !q.picture.fragments; }
  async #fetch(d, dir, parts, signal) {
    const { found, at } = d.of, info = path.join(dir, 'info.json'), jar = path.join(dir, 'cookies.txt'), sizes = parts.map((f) => f.filesize || f.filesize_approx || (f.tbr && found.info.duration ? f.tbr * 125 * found.info.duration : 0)), all = sizes.every(Boolean) ? sizes.reduce((a, b) => a + b, 0) : 0, share = parts.map((_, i) => all ? sizes[i] / all : parts.length === 1 ? 1 : i ? 0.06 : 0.94), far = parts.map(() => 0), marks = [];
    const line = (l) => {
      if (l[0] !== '@') return; const [id, had, whole, about, k, n] = l.slice(1).split('|'), i = parts.findIndex((f) => f.format_id === id); if (i < 0) return; const size = +whole || sizes[i] || +about || 0; far[i] = Math.max(far[i], Math.min(1, +n > 1 ? (+k || 0) / +n : size ? (+had || 0) / size : 0)); const done = 0.97 * far.reduce((s, x, j) => s + x * share[j], 0), now = Date.now(); d.done = Math.max(d.done, done);
      marks.push([now, done]); while (marks.length > 2 && now - marks[0][0] > 8000) marks.shift(); const t = (now - marks[0][0]) / 1000, more = done - marks[0][1]; if (t > 1.5) { d.left = more > 0 ? (0.97 - done) * t / more : 0; d.speed = more > 0 && d.bytes ? more / 0.97 * d.bytes / t : 0; } this.#say(d);
    };
    const args = (from) => ['-f', parts.map((f) => f.format_id).join(','), '-P', dir, '-o', '%(format_id)s.%(ext)s', '--no-playlist', '--no-mtime', '--fixup', 'never', '--no-warnings', '--newline', '--progress', '--progress-delta', '0.25', '--progress-template', `download:${LINE}`, '-N', '4', '--retries', '10', '--fragment-retries', '10', '--abort-on-unavailable-fragments', ...(found.options.referer ? ['--add-headers', `Referer:${found.options.referer}`] : []), ...(found.options.cookies ? ['--cookies', jar] : []), ...from];
    const known = found.info.plain ? { ...found.info, extractor: 'generic', extractor_key: 'Generic', _type: 'video' } : found.info; await writeFile(info, JSON.stringify(known), { mode: 0o600 }); if (found.options.cookies) await writeFile(jar, found.options.cookies, { mode: 0o600 });
    try {
      // With what is known already, unless that is old: then, and when it does not work, it looks at the page again.
      try { if (Date.now() - at > 36e5 && found.ask) throw new Error('old'); await this.program.start(args(['--load-info-json', info]), { signal, line }); }
      catch (e) { signal.throwIfAborted(); if (!found.ask) throw e; const again = () => this.program.start(args(['--', found.ask]), { signal, line }); try { await again(); } catch (x) { signal.throwIfAborted(); if (!await this.program.newer(true).catch(() => false)) throw x; await again(); } }
    } finally { await rm(jar, { force: true }); await rm(info, { force: true }); }
  }
  /** The engine writes the last file. */
  async #engine(d, signal, run) {
    if (this.engine.state.phase === 'off') this.engine.start(this.engine.detector); d.joining = true; this.#say(d, true); const quit = () => this.engine.send('joinStop', { job: d.id }); signal.addEventListener('abort', quit, { once: true });
    try { await run((more) => this.engine.request('join', { title: d.name, job: d.id, ...more })); } finally { signal.removeEventListener('abort', quit); }
  }
  #join(d, inputs, to, ext, signal) { return this.#engine(d, signal, async (join) => { for (const e of [...new Set([ext, 'mkv'])]) { d.output = this.#free(to, d.as || d.name, e); try { await join({ inputs, output: d.output }); return; } catch (x) { signal.throwIfAborted(); if (e === 'mkv') throw x; } } }); }
  /** A sound file that plays everywhere: .m4a, or .mp3 where the website has that. */
  #sound(d, input, dir, to, signal) { return this.#engine(d, signal, async (join) => { const { output } = await join({ inputs: [input], output: path.join(dir, 'only the sound'), sound: true }); await this.#move(d, output, to, path.extname(output).slice(1)); }); }
  #free(dir, title, ext) { const base = nameOf(title); let f = path.join(dir, `${base}.${ext}`); for (let i = 2; existsSync(f) || this.list.some((x) => x.output === f && x.state === 'working' && x.joining); i++) f = path.join(dir, `${base} ${i}.${ext}`); return f; }

  act(id, what) {
    const d = this.list.find((x) => x.id === id), run = d && this.#running.get(id); if (what === 'clear') { for (const x of this.list) if (!OPEN.includes(x.state)) this.#drop(x); this.list = this.list.filter((x) => OPEN.includes(x.state)); } else if (what === 'halt') this.list = this.list.filter((x) => x.state !== 'waiting' || x.done > 0); else if (!d) return;
    else if (what === 'cancel') { if (run) run.abort('cancel'); else { d.state = 'cancelled'; d.done = 0; this.#drop(d); } } else if (what === 'pause' && run) run.abort('pause'); else if ((what === 'resume' && d.state === 'paused') || (what === 'retry' && /failed|cancelled/.test(d.state))) { d.state = 'waiting'; d.error = ''; this.#pump(); return; }
    else if (what === 'remove' && !run) { this.#drop(d); this.list = this.list.filter((x) => x !== d); } this.changed();
  }
  #drop(d) { if (d.state !== 'done') rm(path.join(this.temp, d.id), { recursive: true, force: true }).catch(() => {}); }
  stop() { for (const c of this.#running.values()) c.abort('cancel'); }
}
