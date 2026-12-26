// SPDX-License-Identifier: AGPL-3.0
// Subtitles this app makes itself: from what is said in a video, and translated ones. Two programs do the work, one listens and one
// translates (engine/src/speech/), with models that are fetched when they are first needed (models.js). All of it happens on this computer.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { open, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { inEnglish } from '../ui/language.js';
import { Helper } from './helper.js';
import { lines, Pieces, piecesOf, srt, unwanted } from './lines.js';

const EXE = process.platform === 'win32' ? '.exe' : '', LANES = 4, KEPT = 300; // how many pieces are translated at a time; for how many videos what was made is kept
export const SPOKEN = '*'; // instead of a language: as it is spoken
const NOBODY = 'Nobody speaks in this video', HEARD_AS = { jv: 'jw', fil: 'tl', nb: 'no' }; // what the speech model calls some languages
const tag = (l) => Intl.getCanonicalLocales(l)[0], short = (l) => l.split('-')[0], same = (a, b) => !!a && !!b && short(a) === short(b);
const own = (s, into) => into === SPOKEN || same(into, s.language), key = (p) => String(p.from), plain = (s) => s.replace(/\\/g, '').replace(/[{}]/g, '');
const ask = (language, text) => `Translate the following text into ${inEnglish(language)}. Output the translation directly, without any explanation:\n\n${text}`;

/** What makes a video file this one, wherever it lies and whatever it is called. A video on a website is its page. */
async function identity(file) {
  if (/^https?:/.test(file)) return createHash('sha256').update(file).digest('hex').slice(0, 32);
  const f = await open(file, 'r'); try { const { size } = await f.stat(), h = createHash('sha256').update(String(size)), b = Buffer.alloc(65536); for (const at of [0, Math.max(0, size - b.length)]) { const { bytesRead } = await f.read(b, 0, b.length, at); h.update(b.subarray(0, bytesRead)); } return h.digest('hex').slice(0, 32); } finally { await f.close(); }
}
/** Adds [a, b] to stretches that do not touch each other. */
function cover(list, a, b) { const out = []; for (const x of [...list, [a, b]].sort((p, q) => p[0] - q[0])) { const l = out.at(-1); if (l && x[0] <= l[1] + 0.06) l[1] = Math.max(l[1], x[1]); else out.push([...x]); } return out; }
const without = (list, a, b) => list.flatMap(([x, y]) => [[x, Math.min(y, a)], [Math.max(x, b), y]].filter(([p, q]) => q - p > 0.05));

/** Tells "event" (for the window, as the engine does about subtitles) and "state" (how far it is). */
export class Speech extends EventEmitter {
  #videos = new Map(); #readers = new Map(); #job = null; #ids = 0;
  /** `dir`: where the programs are. `folder(always)`: where what was made is kept, or nothing if it is not to be kept. `input(file)`: what the program that listens is given for it. */
  constructor({ dir, models, folder, input }) { super(); Object.assign(this, { dir, models, folder, input }); }

  // ---- what there is ----
  // A video has sets, one for each source ("speech", or the key of the subtitles that were translated):
  // { language, sound, known: stretches that were listened to, whole, halted: the person stopped it, pieces, into: { en: { [from]: text } }, asked: ['en'], far: { en: how much of it is done } }.
  #video(file) {
    let v = this.#videos.get(file); if (v) { this.#videos.delete(file); this.#videos.set(file, v); return v; }
    v = (async () => {
      const id = await identity(file), of = { file, id, sets: new Map() }, dir = this.folder(); if (!dir) return of;
      try { const { v: version, sets } = JSON.parse(await readFile(path.join(dir, `${id}.json`), 'utf8')); if (version === 1) for (const [k, s] of Object.entries(sets)) of.sets.set(k, { ...s, pieces: s.pieces.map(([from, to, text, words]) => ({ from, to, text, words: words.map(([a, b, t]) => ({ from: a, to: b, text: t })) })) }); } catch { /* nothing was made for it yet */ } return of;
    })(); this.#videos.set(file, v); v.catch(() => this.#videos.delete(file)); for (const k of this.#videos.keys()) if (this.#videos.size > 4 && k !== this.#job?.file) this.#videos.delete(k); return v;
  }
  #save(v) {
    const dir = this.folder(), sets = {}; for (const [k, s] of v.sets) if (s.pieces.length || s.whole) sets[k] = { ...s, pieces: s.pieces.map((p) => [p.from, p.to, p.text, p.words.map((w) => [w.from, w.to, w.text])]) }; if (!dir || !Object.keys(sets).length) return;
    const file = path.join(dir, `${v.id}.json`); try { mkdirSync(dir, { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify({ v: 1, sets }), { mode: 0o600 }); renameSync(`${file}.tmp`, file); tidy(dir).catch(() => {}); } catch (e) { console.error('subtitles not kept:', e.message); }
  }
  /** Forgets what was made, for one video or for all of them. The one that is being watched has it until it is closed. */
  async forget(file) {
    const dir = this.folder(true); if (!file) { const watched = new Set([...this.#readers.values()].map((r) => r.file)); for (const k of this.#videos.keys()) if (!watched.has(k) && k !== this.#job?.file) this.#videos.delete(k); await rm(dir, { recursive: true, force: true }).catch(() => {}); return; }
    const id = await identity(file).catch(() => ''); this.#videos.delete(file); if (id) await rm(path.join(dir, `${id}.json`), { force: true }).catch(() => {});
  }
  /** The subtitles that were made for a video: [{ source, into, language, of: the language they come from, said: they are what is spoken, whole, halted }]. */
  async of(file) {
    const v = await this.#video(file).catch(() => null), out = []; for (const [source, s] of v?.sets || []) {
      if (!s.pieces.length && !this.#working(file, source)) continue; const all = s.asked.filter((x, i, l) => !own(s, x) || l.findIndex((y) => own(s, y)) === i); if (source === 'speech' && s.language && !all.some((x) => own(s, x))) all.push(SPOKEN);
      for (const into of all) { const said = own(s, into), done = s.into[into] || {}; out.push({ source, into, language: said ? s.language : into, of: s.language, said, halted: !!s.halted, whole: s.whole && (said || s.pieces.every((p) => key(p) in done)) }); }
    } return out;
  }
  /** Sends one of them, and whatever is added to it from then on. */
  async read({ path: file, source, into, track }) {
    this.#readers.set(track, { file, source, into }); const v = await this.#video(file), s = v.sets.get(source); this.#tell({ event: 'subtitleHead', track, kind: 'text' });
    const all = s ? s.pieces.flatMap((p) => this.#lines(s, p, into)) : []; if (all.length) this.#tell({ event: 'subtitleLines', track, lines: all }); if (!this.#working(file, source)) this.#tell({ event: 'subtitleEnd', track, error: s?.whole && !s.pieces.length ? NOBODY : '' });
  }
  /** One of them as an .srt file: { language, text }. `start`: what its clock says at the first picture. */
  async text({ path: file, source, into, start = 0 }) {
    const s = (await this.#video(file)).sets.get(source); if (!s?.pieces.length) throw new Error('These subtitles are not there any more.');
    return { language: own(s, into) ? s.language : into, text: srt(s.pieces.flatMap((p) => this.#lines(s, p, into)).map(([a, b, t]) => [a - start, b - start, t.slice(8)]), source === 'speech') };
  }
  /** Nobody watches any more. What is to be kept is in its file by then. */
  close() { this.stop(); this.#readers.clear(); this.#videos.clear(); }
  #tell(m) { this.emit('event', m); }
  #working(file, source) { const j = this.#job; return !!j && j.file === file && j.source === source; }
  #lines(s, p, into) { const text = own(s, into) ? p.text : s.into[into]?.[key(p)]; return text ? lines(p, plain(text), !!s.exact).map(([a, b, t]) => [a, b, `,,,,,,,,${t}`]) : []; }
  /** A piece that is new, or its translation. */
  #show(j, p, translated) { for (const [track, r] of this.#readers) if (r.file === j.file && r.source === j.source && own(j.set, r.into) === !translated && (!translated || r.into === j.into)) { const l = this.#lines(j.set, p, r.into); if (l.length) this.#tell({ event: 'subtitleLines', track, lines: l }); } }
  #each(j, event, more) { for (const [track, r] of this.#readers) if (r.file === j.file && r.source === j.source) this.#tell({ event, track, ...more }); }

  // ---- making ----
  get state() { const j = this.#job; return j ? { ...j.state, path: j.file, source: j.source, into: j.into, language: j.set?.language || '' } : null; }
  #state(j, change) { Object.assign(j.state, change); if (this.#job === j) this.emit('state', this.state); }
  /**
   * Makes subtitles. `source`: "speech", or the key of others, whose lines are `list` ([[from, to, text]]) and whose language is `language`.
   * `sound`: which sound track. `language`: what is spoken, if the person said so; `likely`: what the file says. `into`: the language they are
   * wanted in, or "*" for the one that is spoken. What was begun before goes on where it stopped.
   */
  async make({ path: file, source = 'speech', sound = -1, list, language = '', likely = '', into = SPOKEN, time = 0, ahead = Infinity }) {
    this.stop(); const j = this.#job = { file, source, into, likely, time, ahead, rest: 0, asking: new Map(), alone: new Set(), stopped: new AbortController(), state: { phase: 'loading', done: 0, error: '' } }; this.#state(j, {});
    try {
      const v = j.video = await this.#video(file); if (this.#job !== j) return; let s = v.sets.get(source);
      if (!s || (source === 'speech' && (s.sound !== sound || (language && !same(language, s.language))))) { s = { language, sound, known: [], whole: false, pieces: [], into: {}, asked: [], far: {}, exact: source !== 'speech' }; v.sets.set(source, s); this.#each(j, 'subtitleAgain'); }
      j.set = s; s.halted = false; if (!s.asked.includes(into)) s.asked.push(into); if (list) { const now = piecesOf(list), text = (l) => l.map((p) => p.text).join('\n'); if (text(now) !== text(s.pieces)) Object.assign(s, { into: {}, pieces: now, far: {} }); s.language = language; s.whole = true; } else if (s.exact && !s.whole) throw new Error('The subtitles to translate are not there any more.'); this.#pace(j); this.#state(j, { done: s.far?.[into] || 0 });
      if (!s.whole) { await this.#fetch(j, ['voice', 'speech']); this.#listen(j); } this.#translate(j); this.#look(j);
    } catch (e) { this.#failed(j, e); }
  }
  /** Ends the work. What there is by then is kept. `halted`: the person wants no more of it, so it does not go on by itself later. */
  stop(halted = false) { const j = this.#job; if (!j) return; if (halted && j.set) j.set.halted = true; this.#end(j); this.#state(j, { phase: 'stopped' }); this.#job = null; }
  #end(j, error = '') { j.stopped.abort(); j.listener?.stop(); j.translator?.stop(); clearTimeout(j.timer); const s = j.set, open = j.pieces?.pending; if (s && open) s.known = without(s.known, ...open); if (j.video) this.#save(j.video); this.#each(j, 'subtitleEnd', { error }); }
  #failed(j, e) { if (this.#job !== j) return; this.#end(j); this.#state(j, { phase: 'failed', error: String(e?.message ?? e) }); this.#job = null; }
  /** Sees to it that the models are there, and tells how far their download is. */
  async #fetch(j, list) {
    if (!(await this.models.missing(list)).names.length) return; const was = j.state.phase, t0 = Date.now(); let last = 0, first = -1; j.fetching = true; this.#state(j, { phase: 'fetching', what: list.at(-1), got: 0, all: 0, left: 0 });
    try { await this.models.get(list, (got, all) => { const t = Date.now(); if (first < 0) first = got; if (t - last < 250 && got < all) return; last = t; const speed = (got - first) / Math.max(1, t - t0); this.#state(j, { got, all, left: t - t0 > 2500 && speed > 0 ? (all - got) / speed / 1000 : 0 }); }, j.stopped.signal); } finally { j.fetching = false; j.began = null; } if (this.#job === j) this.#state(j, { phase: was, left: 0 });
  }
  /** Where the person is, and for how many seconds from there on the picture is ready: that comes first. */
  at(time, ahead = Infinity) { const j = this.#job; if (!j) return; const far = Math.abs(time - (j.told ?? j.time)) > 1; j.time = time; j.ahead = ahead; if (far) { j.told = time; j.listener?.send({ cmd: 'at', time }); } this.#pace(j); }
  /** The graphics chip is shared with the engine: how long the programs rest, as a multiple of the time they worked. */
  #pace(j) {
    const s = j.set, now = Date.now(); if (!s) return; const next = s.known.find(([a, b]) => j.time >= a - 1 && j.time < b)?.[1] ?? j.time, enough = next - j.time > 90; // lines for the next minute and a half
    const short = j.ahead < (j.short ? 8 : 4); j.short = short ? j.short || now : 0; const rest = j.ahead > 30 ? 0 : short ? (now - j.short < 10000 ? -1 : 6) /* where the engine never gets ahead, a little is done all the same */ : enough ? 1.5 : 0.3; if (rest === j.rest) return; j.rest = rest; for (const h of [j.listener, j.translator]) h?.send({ cmd: 'rest', times: rest });
  }

  #listen(j) {
    if (this.#job !== j) return; const s = j.set, code = (l) => HEARD_AS[short(l)] || short(l), args = ['--speech', this.models.path('speech'), '--voice', this.models.path('voice'), '--input', this.input(j.file), '--from', String(j.time), '--sound', String(s.sound)];
    if (s.language) args.push('--language', code(s.language)); else if (j.likely) args.push('--likely', code(j.likely)); if (s.known.length) args.push('--known', s.known.map((x) => x.join('-')).join());
    const h = j.listener = new Helper(path.join(this.dir, 'listen', `beryl-listen${EXE}`), args); j.pieces = new Pieces(); if (j.rest) h.send({ cmd: 'rest', times: j.rest });
    h.on('message', (m) => {
      if (m.event === 'failed') this.#failed(j, m.error); else if (m.event === 'ready') { if (!j.fetching) this.#state(j, { phase: 'listening' }); } else if (m.event === 'language') this.#language(j, tag(m.language), m.again);
      else if (m.event === 'said') { s.known = cover(s.known, m.from, m.to); j.heard = m.done; this.#take(j, j.pieces.add(m)); } else if (m.event === 'done') { this.#take(j, j.pieces.rest()); s.whole = true; h.stop(); j.listener = null; this.#look(j); }
    });
    h.on('end', (why) => { if (why) console.error('listening:', why); if (j.listener === h) this.#failed(j, 'The program that listens stopped working.'); });
  }
  /** What is spoken is known now. `again`: it was taken for another language at first, and everything is listened to once more. */
  #language(j, language, again) {
    const s = j.set; if (again) { Object.assign(s, { known: [], pieces: [], into: {}, far: {} }); j.asking.clear(); j.pieces = new Pieces(); this.#each(j, 'subtitleAgain'); } s.language = language;
    if (j.translating) { if (own(s, j.into)) { j.translator?.stop(); j.translator = null; j.translating = !!j.fetching; } else { s.into[j.into] = {}; j.translator?.send({ cmd: 'forget' }); } } this.#state(j, {}); this.#translate(j);
  }
  #take(j, list) {
    const s = j.set; for (const p of list) { if (unwanted(p.text)) continue; const i = s.pieces.findIndex((x) => x.from > p.from); if (i < 0) s.pieces.push(p); else s.pieces.splice(i, 0, p); this.#show(j, p); } if (list.length) this.#more(j); this.#look(j);
  }
  /** Gets the translator going, if one is needed. */
  async #translate(j) {
    const s = j.set; if (j.translating || own(s, j.into) || (s.whole ? !s.pieces.length : !s.language)) return; j.translating = true; s.into[j.into] ??= {}; if (s.whole && s.pieces.every((p) => key(p) in s.into[j.into])) return;
    try { await this.#fetch(j, ['translate']); } catch (e) { this.#failed(j, e); return; } if (this.#job !== j) return; if (own(s, j.into)) { j.translating = false; return; }
    const h = j.translator = new Helper(path.join(this.dir, 'translate', `beryl-translate${EXE}`), ['--model', this.models.path('translate'), '--together', String(LANES)]); if (j.rest) h.send({ cmd: 'rest', times: j.rest });
    h.on('message', (m) => {
      if (m.event === 'failed') { this.#failed(j, m.error); return; } if (m.event === 'ready') { this.#more(j); return; } const p = j.asking.get(m.id); if (!p) return; j.asking.delete(m.id);
      if ((m.cut || m.error) && !j.alone.has(p)) j.alone.add(p); /* it did not come to an end, or was too long: once more, without the ones before */ else { s.into[j.into][key(p)] = m.error || m.cut ? '' : cleaned(m.text, p.text); this.#show(j, p, true); } this.#more(j); this.#look(j);
    });
    h.on('end', (why) => { if (why) console.error('translating:', why); if (j.translator === h) this.#failed(j, 'The program that translates stopped working.'); });
  }
  /**
   * Gives the translator the next pieces: first those that are seen next. Each goes with the three before it and their translations: only
   * so it gets right who is meant. So one waits for the other, and what is done side by side are different scenes.
   */
  #more(j) {
    const s = j.set, done = s.into[j.into], all = s.pieces; if (!j.translator || !done) return; const busy = new Set(j.asking.values()), open = [...all.keys()].filter((i) => !(key(all[i]) in done) && !busy.has(all[i])), n = open.findIndex((i) => all[i].to > j.time - 1), next = n > 0 ? [...open.slice(n), ...open.slice(0, n)] : open;
    for (const [k, i] of next.entries()) {
      if (j.asking.size >= LANES) return; const p = all[i], last = all[i - 1]; if (last && !(key(last) in done) && p.from - last.to < 4 && (k || busy.has(last))) continue;
      const turns = [ask(j.into, p.text)]; for (let b = i - 1; b >= 0 && turns.length < 7 && all[b + 1].from - all[b].to < 30 && done[key(all[b])] && !j.alone.has(p); b--) turns.unshift(ask(j.into, all[b].text), done[key(all[b])]); const id = ++this.#ids; j.asking.set(id, p); j.translator.send({ id, turns, most: Math.min(600, 60 + p.text.length * 3) });
    }
  }
  /** How far it is, and whether that was all. */
  #look(j) {
    if (this.#job !== j) return; const s = j.set, done = s.into[j.into] || {}, n = s.pieces.length, there = own(s, j.into) || !n ? 1 : s.pieces.filter((p) => key(p) in done).length / n; j.timer ||= setTimeout(() => { j.timer = 0; this.#save(j.video); }, 15000);
    if (s.whole && there === 1) { this.#end(j, n ? '' : NOBODY); this.#state(j, { phase: 'done', done: 1 }); this.#job = null; return; } if (j.fetching || (!s.whole && j.heard === undefined)) return;
    const far = s.far ??= {}, all = far[j.into] = Math.max(far[j.into] || 0, (s.whole ? 1 : j.heard) * there) /* never back: after a stop some is done once more */, now = Date.now(), [t0, had] = j.began ??= [now, all], left = now - t0 > 4000 && all > had + 0.02 ? (1 - all) * (now - t0) / (all - had) / 1000 : 0; this.#state(j, { phase: s.whole ? 'translating' : 'listening', done: all, left });
  }
}

/** The answer without what language models like to add to it. */
function cleaned(text, said) {
  let t = text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/\s*\n+\s*/g, ' ').trim(); for (const add of [/\s*\[\d+\]$/, /\s*\/\s*End\s*\/$/i]) if (!add.test(said)) t = t.replace(add, ''); const q = /^["“”«「](.*)["“”»」]$/su.exec(t); if (q && !/^["“”«「]/u.test(said)) t = q[1]; return t.trim();
}
/** Keeps what was used last. */
async function tidy(dir) { const all = (await readdir(dir)).filter((f) => f.endsWith('.json')); if (all.length <= KEPT) return; const old = await Promise.all(all.map(async (f) => [f, (await stat(path.join(dir, f))).mtimeMs])); for (const [f] of old.sort((a, b) => b[1] - a[1]).slice(KEPT)) await rm(path.join(dir, f), { force: true }); }
