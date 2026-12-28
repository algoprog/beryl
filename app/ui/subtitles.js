// SPDX-License-Identifier: AGPL-3.0
// Subtitles: those in the video, files of their own and those made here, which of them are shown (two at once if wanted), and how they look.
// The engine reads them (engine/src/subtitles.h) and sends what it finds bit by bit; those made here come from main/speech.js in the same
// way. Text is shown here; styled ones (ASS) are drawn by ass.js; those that are pictures (DVD, Blu-ray) are shown as they are.
import { Styled } from './ass.js';
import { besides, fromName, nameOf, same, tagOf } from './language.js';
import { clamp, errorText, fileName, h, lada } from './lib.js';

export const LOOK = { size: 1, height: 4, colour: 'white', behind: 'shadow', own: true }; // height: in hundredths of the picture's, from its lower edge; own: ASS as its maker styled it
export const COLOURS = { white: '#fff', yellow: '#ffe08a', blue: '#9fe7ff', green: '#a9f0b5' };
export const isSubtitle = (path) => /\.(srt|ass|ssa|vtt|sub|idx|sup|smi|sami)$/i.test(path); // the same as in main/files.js
const PLACES = { 1: 1, 2: 2, 3: 3, 5: 7, 6: 8, 7: 9, 9: 4, 10: 5, 11: 6 }; // the old way of saying where, \a, in the new one, \an
let numbers = Math.floor(Math.random() * 1e6) * 1000; // of what the engine reads, others after a reload

/** What a line says and how: { at, parts, text }. `at`: its place, as on the keys of a number pad (2: below, 8: above). Null for nothing, and for signs and drawings that only make sense in their own style. */
function written(line, styled) {
  const text = line.replace(/^(?:[^,]*,){8}/, '').replace(/^(\\[Nnh]|\s)+|(\\[Nnh]|\s)+$/g, ''), parts = []; let at = 2, now = {}; if (styled && /\\(?:pos|move|i?clip|p[1-9])/.test(text)) return null;
  for (const [all, codes, sign] of text.matchAll(/\{([^}]*)\}|\\([Nnh{}])|[^{\\]+|[{\\]/g)) {
    if (codes === undefined) { parts.push({ ...now, text: { h: '\u00a0', N: '\n', n: styled ? ' ' : '\n' }[sign] || sign || all }); continue; }
    for (const [, k, v] of codes.matchAll(/\\(?:(an|a|i|b|u|s|1?c)(?![a-z])(&H[0-9a-f]+&?|\d*)|r[^\\]*)/gi)) {
      if (!k) now = {}; else if (k === 'an') at = +v || 2; else if (k === 'a') at = PLACES[v] || 2; else if (!k.endsWith('c')) now = { ...now, [k]: +v > 0 }; else if (!styled) { const c = v.replace(/[&H]/gi, '').padStart(6, '0').slice(-6); now = { ...now, c: v && `#${c.slice(4)}${c.slice(2, 4)}${c.slice(0, 2)}` }; }
    }
  }
  const said = parts.map((p) => p.text).join(''); return said.trim() ? { at, parts, text: said } : null;
}
const elements = (parts) => parts.map((p) => { const bits = p.text.split('\n').flatMap((x, i) => (i ? [h('br'), x] : [x])), s = [p.i && 'font-style:italic', p.b && 'font-weight:800', (p.u || p.s) && `text-decoration:${p.u ? 'underline ' : ''}${p.s ? 'line-through' : ''}`, p.c && `color:${p.c}`].filter(Boolean).join(';'); return s ? h('span', { style: s }, bits) : bits; });

// A track: { key, kind, language, title, part (only signs, songs or foreign parts), deaf, index }, and for files { path, file, near (it has the video's name), added (by the person) }.
const inVideo = (s) => ({ key: `#${s.index}`, index: s.index, kind: s.kind, language: tagOf(s.language), title: s.title, part: s.forced || /\b(forced|signs?|songs?|comment\w*)\b/i.test(s.title), deaf: s.deaf || /\b(sdh|cc)\b/i.test(s.title) });
/** The one in a file, or each of the languages in it. */
function inFile({ path, name, rest, same: near, streams }) {
  const kind = /\.(idx|sup)$/i.test(name) ? 'picture' : /\.(ass|ssa)$/i.test(name) ? 'ass' : 'text', of = { path, kind, title: '', file: name, near }; if (streams.length > 1) return streams.map((l, i) => ({ ...of, key: `${path}#${i}`, index: i, language: tagOf(l) }));
  const { language, forced, deaf } = fromName(rest, !near); return [{ ...of, key: path, index: -1, language: tagOf(streams[0]) || language, part: forced, deaf }];
}

/** One that was made here, or is being made: see `of` in main/speech.js. */
const madeHere = (m) => ({ key: `made:${m.source}:${m.into}`, made: true, kind: 'text', title: '', part: false, deaf: false, ...m });
/** Those that have the clock of a file of their own: it counts from the first picture. */
const apart = (t) => !!t.path || (t.made && t.source !== 'speech' && !t.source.startsWith('#'));
const over = (m) => !m || ['done', 'stopped', 'failed'].includes(m.phase);

const SIGNS = { '&': '&amp;', '<': '‹', '>': '›' }; // (a Chromecast reads it twice: then what is between &lt; and &gt; would be a style)
/** What a line says, as a TV reads it (WebVTT): slanted, bold and underlined are left of its style. Empty lines would end it. */
const plainly = (parts) => parts.map((p) => ['i', 'b', 'u'].reduce((s, k) => (p[k] && s.trim() ? `<${k}>${s}</${k}>` : s), p.text.replace(/[&<>]/g, (c) => SIGNS[c]))).join('').replace(/\s*\n\s*/g, '\n').trim();
/** Two languages at once as one: [[from, to, text]], the second one below the first. */
function together(a, b) {
  const times = [...new Set([...a, ...b].flatMap((l) => l.slice(0, 2)))].sort((x, y) => x - y), at = (list, t) => list.filter((l) => l[0] <= t && l[1] > t).map((l) => l[2]), out = []; for (const [i, t] of times.slice(0, -1).entries()) { const text = [...at(a, t), ...at(b, t)].join('\n'), last = out.at(-1); if (last && last[1] === t && last[2] === text) last[1] = times[i + 1]; else if (text) out.push([t, times[i + 1], text]); } return out;
}

export class Subtitles extends EventTarget {
  /** `root`: where they appear, over the picture. `save(settings)`; `say(text, action, run)`: a short message; `chosen()`: the person changed something for this video; `offer()`: asks whether to make some. */
  constructor(player, root, { save, say, chosen, offer }) {
    super(); this.settled = null; /* a promise: once a video is open, that those are chosen which it begins with */ Object.assign(this, { player, root, save, say, chosen, offer }); this.languages = ['en']; this.wants = { show: 'auto', language: '', second: '', into: 'en', ...LOOK }; this.making = null; this.known = null; this.reading = new Map(); this.styled = this.drawn = null;
    this.pictures = h('div', { class: 'pictures' }); this.places = { high: h('div', { class: 'lines high' }), middle: h('div', { class: 'lines middle' }), low: h('div', { class: 'lines low' }) }; root.append(this.pictures, ...Object.values(this.places)); this.#reset();
    player.addEventListener('opened', () => { this.settled = this.#open(); }); player.addEventListener('closed', () => { lada.leaveMade(); this.#reset(); this.#styled(); this.#show([], []); this.changed(); }); // the engine stops reading by itself then
  }
  /** `subtitles`: the settings. `languages`: what the person reads, the first one best. It stays English for a system that names none (Linux with "C"). */
  set({ subtitles, languages }) { Object.assign(this.wants, subtitles); const read = [...new Set((languages || []).map(tagOf).filter(Boolean))]; if (read.length) this.languages = read; this.#dress(); }
  #reset() { this.file = null; this.making = this.ticket = this.asked = null; clearInterval(this.pacer); this.pacer = 0; this.tracks = []; this.main = this.second = this.last = null; this.delay = 0; this.mine = this.acted = false; this.at = -1; this.key = ''; this.stale = true; this.trying = false; this.fonts = null; this.reading.clear(); }

  // ---- which ones there are ----
  /** `known`: how this video was left (see `kept`). */
  async #open() {
    const { file } = this.player, { known } = this; this.file = file; this.tracks = file.info.subtitles.filter((s) => s.kind).map(inVideo); this.#order(); this.changed(); const pick = () => { if (this.file === file && !this.acted && !this.main) this.#pick(known); }, there = (f) => this.tracks.some((t) => t.key === f.key);
    const near = lada.subtitlesNear(file.path).then((l) => l.flatMap(inFile), () => []), here = lada.made(file.path).then((l) => l.map(madeHere), () => []), added = (known?.files || []).map((f) => lada.subtitleFile(f).then((x) => inFile(x).map((t) => ({ ...t, added: true })), () => []));
    const found = Promise.all([near, here, ...added]).then((l) => { if (this.file !== file) return; for (const t of l.flat()) if (!there(t)) this.tracks.push(t); this.#order(); pick(); this.changed(); });
    await Promise.race([found, new Promise((r) => setTimeout(r, 400))]); pick(); // the folder may need a permission first; that is not waited for
  }
  /** The person's languages first, and whole ones before those for a few words only. */
  #order() { const mine = [this.wants.language, ...this.languages], rank = (t) => { const i = mine.findIndex((l) => same(l, t.language)); return (i >= 0 ? i * 4 + 4 : t.near && !t.language ? 0 : 400) + (t.part ? 2 : 0) + (t.deaf ? 1 : 0); }; this.tracks.sort((a, b) => rank(a) - rank(b) || (a.language || '~').localeCompare(b.language || '~')); }
  /** What to begin with: as this video was left, or as the last choice suggests, or what is likely wanted. */
  #pick(known) {
    const { show, language, second } = this.wants, whole = this.tracks.filter((t) => !t.part), of = (l, list) => list.find((t) => same(l, t.language)), best = (list) => this.languages.map((l) => of(l, list)).find(Boolean), unnamed = (list) => list.find((t) => !t.language), key = (k) => this.tracks.find((t) => t.key === k) || null;
    if (known) { this.mine = true; this.delay = known.delay || 0; this.main = key(known.main); this.second = key(known.second); }
    else if (show !== 'off') {
      const { audio } = this.file.info, sound = tagOf((audio.find((a) => a.best) || audio[0])?.language), foreign = sound && !this.languages.some((l) => same(l, sound)), files = whole.filter((t) => t.near), parts = this.tracks.filter((t) => t.part);
      this.main = (show === 'on' ? of(language, whole) || unnamed(files) || ((foreign || !language) && best(whole)) || unnamed(whole) : of(this.languages[0], files) || unnamed(files) || best(files) || (foreign ? best(whole) : sound && (of(sound, parts) || best(parts)))) || null;
      this.second = (this.main && second && whole.find((t) => t !== this.main && t.kind !== 'picture' && same(second, t.language))) || null;
    }
    for (const t of [this.main, this.second]) if (t) this.#read(t); this.stale = true; this.#styled(); this.changed();
  }
  /** { name, note } of a track, for the person. */
  label(t) {
    const name = t.language ? nameOf(t.language) : t.made ? 'As it is spoken' : t.path ? 'Subtitles' : t.title || 'Unknown language';
    if (t.made) return { name, note: this.#makes(t) ? 'Being made' : !t.whole ? 'Not finished' : t.source !== 'speech' ? `Translated${t.of ? ` from ${nameOf(t.of)}` : ''}` : t.into === '*' && t.language ? 'As it is spoken' : 'Made from speech' };
    return { name, note: t.error ? 'Can’t be read' : t.path ? t.file : (t.title !== name && besides(t.title, t.language)) || (t.part ? 'Only foreign parts' : t.deaf ? 'With sounds' : 'In the video') };
  }

  // ---- choosing ----
  choose(t) { this.last = t || this.main || this.last; this.main = t; if (t && this.second === t) this.second = null; this.#now({ show: !t ? 'off' : t.part ? 'auto' : 'on', ...(t?.language ? { language: t.language } : {}) }); }
  /** Another one below it, for two languages at once. It rests while there is no first one. */
  chooseSecond(t) { this.second = t; this.#now({ second: t?.language || '' }); }
  #now(wants) { this.mine = this.acted = true; for (const t of [this.main, this.second]) if (t) this.#read(t); this.#tidy(); this.#styled(); this.stale = true; this.#keep(wants); this.chosen(); this.changed(); }
  toggle() { if (!this.file?.info) return; if (!this.tracks.length) { this.say('This video has no subtitles', this.heard && 'Make Them…', this.offer); return; } const t = this.main ? null : this.last || this.tracks.find((x) => !x.part) || this.tracks[0]; this.choose(t); this.say(t ? `Subtitles: ${this.label(t).name}` : 'Subtitles off'); }
  /** Shows them `by` seconds later, or earlier when it is below 0; 0 puts them back. For this video. */
  shift(by) { this.delay = by ? clamp(Math.round((this.delay + by) * 10) / 10, -600, 600) : 0; this.mine = true; this.stale = true; this.chosen(); this.changed(); }
  get timing() { const d = this.delay; return d ? `${Math.abs(d).toFixed(1)} s ${d > 0 ? 'later' : 'earlier'}` : 'on time'; }
  /** A file from anywhere. */
  async add(path) {
    const { file } = this; if (!file) return; const list = await lada.subtitleFile(path).then(inFile, () => []); if (this.file !== file) return; if (!list.length) { this.say('This file can’t be read'); return; }
    const all = list.map((t) => this.tracks.find((x) => x.key === t.key) || { ...t, added: true }); this.tracks = [...all.filter((t) => !this.tracks.includes(t)), ...this.tracks]; this.choose(this.languages.map((l) => all.find((t) => same(l, t.language))).find(Boolean) || all[0]);
  }
  look(change) { this.#keep(change); this.#dress(); this.#styled(); this.stale = true; this.key = ''; this.changed(); }
  /** While the look is being changed and nothing is said, there is an example to look at. */
  example(on) { this.trying = on; this.stale = true; }
  /** For the list of recent videos: what the person chose for this one. */
  get kept() { return this.mine ? { main: this.main?.key || '', second: this.second?.key || '', delay: this.delay, files: [...new Set(this.tracks.filter((t) => t.added).map((t) => t.path))] } : undefined; }
  #keep(change) { Object.assign(this.wants, change); clearTimeout(this.timer); this.timer = setTimeout(() => this.save({ subtitles: { ...this.wants } }), 300); }
  changed() { if (this.queued) return; this.queued = true; queueMicrotask(() => { this.queued = false; this.dispatchEvent(new Event('change')); }); }

  // ---- making ----
  /** Whether some are being made; whether there is something to listen to, and in which language, if the video says so. */
  get busy() { return !over(this.making); }
  get heard() { return !!this.file?.info?.audio.length; }
  get sound() { const a = this.file?.info?.audio || []; return tagOf((a.find((x) => x.best) || a[0])?.language); }
  /** Those that can be translated. */
  get readable() { return this.tracks.filter((t) => !t.made && t.kind !== 'picture' && !t.error); }
  #makes(t) { const m = this.making; return !over(m) && t.source === m.source && (t.into === m.into || (t.into === '*' && !t.whole)); }
  /** Makes subtitles in the language `into` ("*": as it is spoken) from what is said, or from another track (`from`: "speech" or its key). `language`: what is spoken, if the person knows it. */
  async make({ from, language = '', into }) {
    const { file } = this, ticket = this.ticket = {}; if (!file?.info) return; this.asked = { from, language, into }; if (into !== '*') this.#keep({ into }); const of = this.tracks.find((t) => t.key === from), key = `made:${from}:${into}`; this.making = { path: file.path, source: from, into, phase: 'loading', done: 0 }; this.changed();
    const list = from === 'speech' ? undefined : of ? await this.#all(of) : []; if (this.ticket !== ticket || this.file !== file) return; if (list && !list.length) { this.making = null; this.say('There is nothing in these subtitles'); this.changed(); return; }
    let t = this.tracks.find((x) => x.key === key); if (!t) { t = madeHere({ source: from, into, language: into === '*' ? '' : into, of: of?.language || language, whole: false }); this.tracks.push(t); this.#order(); } t.whole = t.halted = false; if (t.data) t.data.done = false; this.#start(t, { list, language: of ? of.language : language }); this.choose(t);
  }
  #start(t, more) { const { file, player } = this; this.asked ||= { from: t.source, language: '', into: t.into }; lada.make({ path: file.path, source: t.source, into: t.into, likely: this.sound, time: player.time + player.offset, ahead: player.ease, ...more }).catch(() => {}); }
  makeAgain() { if (this.asked) this.make(this.asked); }
  stopMaking() { this.ticket = null; if (this.making?.phase === 'loading') this.making = null; lada.stopMaking(true); this.changed(); }
  /** Puts the made ones that are shown into a file of their own next to the video, for other players. */
  async saveFile() {
    const { file, main: t } = this; if (!t?.made || !t.whole) return; let f = ''; try { f = await lada.saveMade({ path: file.path, name: file.name, source: t.source, into: t.into, start: apart(t) ? 0 : file.info.startTime || 0 }); } catch (e) { this.say(`Not saved: ${errorText(e)}`); }
    if (f) this.say(`Saved as “${fileName(f)}”`, 'Show', () => lada.reveal(f));
  }
  /** What is said about it while it is being made. */
  get makingName() { const { source, into, language } = this.making, of = source === 'speech' ? language : this.tracks.find((t) => t.key === source)?.language; return into === '*' ? (of ? nameOf(of) : 'As it is spoken') : of && !same(of, into) ? `${nameOf(of)} → ${nameOf(into)}` : nameOf(into); }
  /** All lines of a track, [[from, to, text]] in their order. */
  async #all(t) {
    t.wanted = true; this.#read(t); while (t.data && !t.data.done) await new Promise((r) => setTimeout(r, 50)); t.wanted = false; const out = [];
    for (const l of [...(t.data?.lines || [])].sort((a, b) => a.from - b.from || a.n - b.n)) { const text = l.text && written(l.text, t.kind === 'ass')?.text, last = out.at(-1); if (text && last && last[2] === text && l.from - last[1] < 0.05) last[1] = Math.max(last[1], l.to); else if (text) out.push([l.from, l.to, text]); } this.#tidy(); return out;
  }
  /** How far the making is, as main/speech.js tells it. */
  made(m) {
    const { file } = this, before = this.making; if (!file || m.path !== file.path) return; this.making = m; if (over(m) || m.language !== before?.language) this.#madeNow(file); this.changed(); if (m.phase === 'failed') this.say(`No subtitles: ${m.error}`);
    if (over(m)) { clearInterval(this.pacer); this.pacer = 0; } else this.pacer ||= setInterval(() => lada.makingAt(this.player.time + this.player.offset, this.player.ease), 500);
  }
  async #madeNow(file) {
    const list = await lada.made(file.path).then((l) => l.map(madeHere), () => null); if (this.file !== file || !list) return; for (const m of list) { const t = this.tracks.find((x) => x.key === m.key); if (t) Object.assign(t, m); else this.tracks.push(m); }
    this.tracks = this.tracks.filter((t) => !t.made || t === this.main || t === this.second || list.some((m) => m.key === t.key)); this.#order(); this.changed();
  }

  // ---- reading ----
  #read(t) {
    if (t.data) return; const { file, player } = this, d = t.data = { id: ++numbers, lines: [], longest: 0, sorted: true, header: '', done: false, begun: t.path ? 0 : player.time + player.offset - (player.tv ? 11 : 0) /* a TV fetches them in parts of ten seconds */, last: -Infinity, round: 1 }; t.error = ''; this.reading.set(d.id, t);
    if (t.made) { if (!t.whole && !t.halted && over(this.making)) this.#start(t); lada.readMade({ path: file.path, source: t.source, into: t.into, track: d.id }).catch(() => {}); return; } // what was not finished when the video was closed goes on
    lada.engine('subtitles', { track: d.id, path: t.path || file.path, own: !!t.path, index: t.index, from: d.begun, fps: file.info.fps }).catch(() => {}); // if the engine stopped, see engineState
  }
  #drop(t) { this.reading.delete(t.data.id); t.data = null; }
  /** Lets go of what is not shown any more, if it was not read to its end or is large. */
  #tidy() { for (const t of this.tracks) if (t.data && t !== this.main && t !== this.second && !t.made && !t.wanted && (!t.data.done || t.kind === 'picture')) { if (!t.data.done) lada.engine('subtitlesStop', { track: t.data.id }).catch(() => {}); this.#drop(t); } }
  /** What the engine sends: `kind` "subtitle" is a picture with its place and time, everything else an event. */
  take(kind, m) {
    const b = kind === 'subtitle' ? new DataView(m) : null, t = this.reading.get(b ? b.getUint32(0, true) : m.track), d = t?.data; if (!t) return;
    if (b) { const n = (i) => b.getInt32(24 + 4 * i, true); this.#line(d, { from: b.getFloat64(8, true), to: b.getFloat64(16, true), picture: { canvas: [n(0), n(1)], x: n(2), y: n(3), w: n(4), h: n(5), png: new Uint8Array(m, 48) } }); }
    else if (m.event === 'subtitleHead') { t.kind = m.kind; d.header = m.header || ''; if (t === this.second && t.kind === 'picture') this.second = null; this.#styled(); this.changed(); }
    else if (m.event === 'subtitleLines') { for (const [from, to, text] of m.lines) this.#line(d, { from, to, text }); if (t === this.drawn) this.styled.add(m.lines); }
    else if (m.event === 'subtitleAgain') { d.lines = []; d.longest = 0; d.sorted = true; d.last = -Infinity; this.key = ''; } else if (m.event === 'subtitleEnd') this.#ended(t, d, m);
    this.stale = true;
  }
  #line(d, l) { const last = d.lines.at(-1); l.n = d.lines.length; if (last && last.from > l.from) d.sorted = false; if (l.from < d.begun - 30) d.round = 2; /* what comes before the place where it was begun is read last */ d.last = l.from; d.lines.push(l); d.longest = Math.max(d.longest, l.to - l.from); }
  #ended(t, d, { error, language }) {
    d.done = true; if (!t.language && language) { t.language = tagOf(language); if (t === this.main && this.acted) this.#keep({ language: t.language }); }
    if (!d.lines.length) { t.error = error || (t.made ? '' : 'There is nothing in these subtitles'); this.#drop(t); if (this.acted && t.error) this.say(t.error); if (t.added || t.made) this.tracks = this.tracks.filter((x) => x !== t); for (const k of ['main', 'second', 'last']) if (this[k] === t) this[k] = null; this.#styled(); } this.changed();
  }
  /** After the engine had to be started again, what was not there yet is asked for once more. */
  engineState({ phase }) {
    if (phase !== 'ready') { this.lost ||= this.phase === 'ready'; this.phase = phase; return; } this.phase = phase; if (!this.lost) return; this.lost = false;
    for (const t of this.tracks) if (t.data && !t.data.done && !t.made) { this.#drop(t); if (t === this.main || t === this.second) this.#read(t); } if (this.drawn && !this.drawn.data?.header) { this.#styled(); this.stale = true; }
  }

  // ---- on a TV (tv.js) ----
  /** All that a TV can show: [{ id, name, language }]. Their names are seen there, so they say nothing but the language. Those that are pictures are not among them. */
  get texts() { const { main: a, second: b, text } = this, called = (t) => (t.language ? nameOf(t.language) : 'Subtitles'), all = this.tracks.filter((t) => t.kind !== 'picture' && !t.error).map((t) => ({ id: t.key, name: called(t) + (t.part ? ', only parts' : ''), language: t.language || '' })); return text?.includes('\n') ? [...all, { id: text, name: `${called(a)} + ${called(b)}`, language: a.language || '' }] : all; }
  /** Which of them is on, or null. Two languages at once are one of their own. */
  get text() { const { main: a, second: b } = this, l = a ? [a, b].filter((t) => t && t.kind !== 'picture').map((t) => t.key) : []; return l.length ? l.join('\n') : null; }
  /** The lines of one of them between two moments of the video, whose first picture is at 0: { lines: [[from, to, text, place]], whole: whether that is all of them }. A line that goes on beyond one of these moments is the same in the next part. */
  part(id, from, to) {
    const all = id.split('\n').map((key) => this.tracks.find((t) => t.key === key)).map((t) => (t ? this.#told(t, from, to) : { lines: [], whole: true })), lines = all.length > 1 ? together(...all.map((x) => x.lines)) : all[0].lines; return { lines: lines.filter((l) => l[0] < to && l[1] > from), whole: all.every((x) => x.whole) };
  }
  /** `lines` has some more on both sides, so that lines which are put together are the same in every part. */
  #told(t, from, to) {
    if (!t.data) { if (t.error) return { lines: [], whole: true }; t.wanted = true; this.#read(t); } const d = t.data, l = this.#sorted(d), by = this.delay - (apart(t) ? 0 : this.file.info.startTime || 0), spoken = t.made && t.source === 'speech', out = [], start = from - by, end = to - by; let i = 0;
    for (const x of l) { const next = l[++i], a = x.from + by, b = (spoken && next ? Math.min(x.to, next.from) : x.to) + by; if (a >= to + 20) break; if (b <= from - 20 || b <= a || !x.text) continue; const w = x.written ??= written(x.text, t.kind === 'ass'), text = w && plainly(w.parts); if (!text) continue; const place = w.at > 6 ? 'line:5%' : w.at > 3 ? 'line:45%' : '', same = out.findLast((o) => o[2] === text && a - o[1] < 0.05); if (same) same[1] = Math.max(same[1], b); /* drawn twice, for its shadow or letter by letter */ else out.push(place ? [a, b, text, place] : [a, b, text]); }
    return { lines: out, whole: d.done || (t.made ? l.some((x) => x.from >= end && x.from < end + 60) /* so this part has been listened to */ : start < d.begun - 0.5 ? d.round > 1 && d.last >= Math.min(end, d.begun - 1) : d.round > 1 || d.last >= end) };
  }

  // ---- showing ----
  /** Switches the drawing of styled ones on or off, as needed. */
  #styled() {
    const t = this.main, need = t?.kind === 'ass' && this.wants.own && !t.broken && t.data?.header ? t : null; if (need === this.drawn) return; this.styled?.close(); this.styled = null; this.drawn = need; if (!need) return;
    const { info, path } = this.file, get = (f) => lada.engine('attachment', { path, index: f.index }).then((b) => new Uint8Array(b), () => null); this.fonts ||= Promise.all(info.fonts.slice(0, 80).map(get)).then((l) => l.filter(Boolean));
    this.styled = new Styled(this.root, { header: t.data.header, size: [info.width, info.height], colour: `BT.${info.matrix} ${info.full ? 'PC' : 'TV'}`, fonts: this.fonts, find: lada.fonts, failed: (e) => { if (this.drawn !== t) return; console.warn('styled subtitles:', e); t.broken = true; this.#styled(); this.stale = true; this.changed(); } }); // then they are shown as plain text
    if (this.box) this.styled.layout(this.box); if (t.data.lines.length) this.styled.add(t.data.lines.map((l) => [l.from, l.to, l.text]));
  }
  /** Second `shown` of the video in the times of a track. */
  #time(t, shown) { return shown + this.player.offset - (apart(t) ? this.file.info.startTime || 0 : 0) - this.delay + 2e-3; }
  #sorted(d) { if (!d.sorted) { d.lines.sort((x, y) => x.from - y.from || x.n - y.n); d.sorted = true; } return d.lines; }
  /** The lines of a track that belong to second `shown`. */
  #lines(t, shown) {
    const d = t?.data; if (!d?.lines.length || shown < 0) return []; const l = this.#sorted(d), at = this.#time(t, shown);
    let a = 0, b = l.length; while (a < b) { const m = (a + b) >> 1; if (l[m].from <= at) a = m + 1; else b = m; } const out = []; for (let i = a - 1; i >= 0 && l[i].from > at - d.longest - 1e-3; i--) if (l[i].to > at) out.unshift(l[i]); return t.made && t.source === 'speech' ? out.slice(-1) : out; // what is said next takes the place of what was said
  }
  /** Shows what belongs to the picture on screen. Called all the time. */
  tick() {
    const { shown } = this.player, { main } = this; if (!this.file || (shown === this.at && !this.stale)) return; this.at = shown; this.stale = false; if (this.styled && shown >= 0) this.styled.draw(this.#time(main, shown));
    this.#show(this.styled ? [] : this.#lines(main, shown), main ? this.#lines(this.second, shown) : []);
  }
  #show(first, second) {
    const { main } = this, key = [main?.key, ...first.map((l) => l.n), '|', this.second?.key, ...second.map((l) => l.n), this.trying].join(); if (key === this.key) return; this.key = key; const places = { high: [], middle: [], low: [] }, said = new Set(), above = this.styled || main?.kind === 'picture' ? 8 : 0; // the first one has its own place below then
    const put = (l, name, styled, at) => { l.written ??= written(l.text, styled); const w = l.written, k = at || w?.at; if (!w || said.has(name + w.text)) return; said.add(name + w.text); places[k > 6 ? 'high' : k > 3 ? 'middle' : 'low'].push(h('p', { class: name, dir: 'auto', 'data-side': ['right', 'left', 'middle'][k % 3] }, h('span', {}, elements(w.parts)))); };
    for (const l of first) if (l.text) put(l, 'main', main.kind === 'ass'); for (const l of second) if (l.text) put(l, 'second', this.second.kind === 'ass', above);
    if (this.trying && !first.length && !second.length) { const line = (text) => ({ text: `,,,,,,,,${text}` }); if (!above) put(line('This is how they look.'), 'main'); if (main && this.second) put(line('And this is the second line.'), 'second', false, above); }
    for (const k in places) this.places[k].replaceChildren(...places[k]); this.#pictures(first.filter((l) => l.picture));
  }
  /** Puts pictures where they belong: they lie on a canvas that has the video's shape before it was cropped. */
  #pictures(list) {
    for (const e of this.pictures.children) URL.revokeObjectURL(e.src); const b = this.box; if (!list.length || !b) { this.pictures.replaceChildren(); return; }
    const { info } = this.file, { size, height } = this.wants, [W, H] = list[0].picture.canvas.map((n, i) => n || [720, 576][i]), kx = b.w / W, ky = H >= 720 ? kx : W === info.width && H === info.height ? b.h / H : b.w / (b.w / b.h > 1.5 ? 16 / 9 : 4 / 3) / H; // the pixels of small ones are not square
    const all = list.map(({ picture: p }) => ({ p, x: b.x + p.x * kx, y: b.y + b.h / 2 + (p.y - H / 2) * ky, w: p.w * kx, h: p.h * ky })), left = Math.min(...all.map((r) => r.x)), right = Math.max(...all.map((r) => r.x + r.w)), top = Math.min(...all.map((r) => r.y)), bottom = Math.max(...all.map((r) => r.y + r.h)), low = (top + bottom) / 2 > b.y + b.h / 2;
    const cx = (left + right) / 2, cy = low ? bottom : top, up = low ? b.h * (height - LOOK.height) / 100 : 0, over = (room) => `${Math.min(0, this.#place.innerHeight - room - cy + up)}px`; this.pictures.style.setProperty('--rest', low ? over(8) : '0px'); this.pictures.style.setProperty('--lift', low ? over(this.#place === window ? 112 : 44) : '0px'); // the second one while the buttons are there
    this.pictures.replaceChildren(...all.map((r) => h('img', { alt: '', src: URL.createObjectURL(new Blob([r.p.png], { type: 'image/png' })), style: `left:${cx + (r.x - cx) * size}px;top:${cy + (r.y - cy) * size - up}px;width:${r.w * size}px;height:${r.h * size}px` })));
  }
  /** The window they are in: the small player has one of its own. */
  get #place() { return this.root.ownerDocument.defaultView; }
  /** `box`: where the picture is in the window. */
  layout(box) { this.box = box; this.#dress(); this.styled?.layout(box); if (this.pictures.childElementCount) { this.key = ''; this.stale = true; } }
  #dress() {
    const { size, height, colour, behind } = this.wants, s = this.root.style, b = this.box, { innerWidth, innerHeight } = this.#place, [part, least] = this.#place === window ? [0.055, 0] : [0.07, 12]; this.root.dataset.behind = behind; s.setProperty('--first', COLOURS[colour] || COLOURS.white); s.setProperty('--other', colour === 'yellow' ? COLOURS.white : COLOURS.yellow); if (!b) return;
    s.setProperty('--font', `${Math.max(least, part * Math.min(b.h, innerWidth / 2)) * size}px`); s.setProperty('--low', `${clamp(innerHeight - b.y - b.h + b.h * height / 100, 8, innerHeight * 0.92)}px`); s.setProperty('--high', `${Math.max(0, b.y) + b.h * 0.04}px`);
  }
}
