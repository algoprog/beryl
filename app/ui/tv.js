// SPDX-License-Identifier: AGPL-3.0
// Videos on a TV: which TVs there are, and this window as the remote of the one that shows the video. The work is done in main/tv.js. Meanwhile
// the player (player.js) plays nothing here, and asks this for what it would have asked its <video>. All times are those of the TV: 0 is the
// first picture.
import { $, clamp, h, icon, lada, setIcon } from './lib.js';
import { DIRTY, lookOf, soundOf } from './own.js';
import { head, rows } from './panel.js';

const OURS = 2500, LOADS = 15000, CALM = 700, AGAIN = 4000, SOON = 2.5; // milliseconds: how long what was done here counts more than what the TV says, and while it gets another video; how long nothing more has to change before the TV is told; between two times that it fetches the subtitles again. Seconds before a line in which it has to have it
export const SPEEDS = [0.5, 2]; // no TV plays slower or faster
/** What is better than usual in the picture on the TV: " in 4K with HDR". */
const better = (p) => `${p && (p.width > 3800 || p.height > 2100) ? ' in 4K' : ''}${p?.hdr ? ' with HDR' : ''}`;

/** Tells of every change with "change". */
export class Tv extends EventTarget {
  #tvs = { tvs: [], rounds: 0, blocked: false, air: false }; #turn = 0 /* the number of what it was given last; it comes back with everything the TV says */; #sent = false; #said = null; #place = null /* where it is to go, until it is there */; #dragged = false; #until = 0; #soon = 0; #must = false; #later = 0; #moving = false /* to another TV */; #was = false /* it played here before the list was opened */; #speed = 1;
  #made = ''; #texts = new Set(); #text = null; #delay = 0; #given = new Map(); #asked = 0; #beats = 0; #pictures = null; #loud = { level: null, muted: false }; #loudly = 0;
  /** `say(text, action, run, seconds)`: a message. `before()`: called when the menu opens. */
  constructor({ player, controls, subs, say, before }) {
    super(); Object.assign(this, { player, controls, subs, say, before, on: null /* { kind: cast | air, name, phase } */, ended: false, button: $('#tvButton'), box: $('#tvs') }); setIcon(this.button, 'tv'); this.button.addEventListener('click', () => this.toggle());
    this.list = rows('TVs', (key) => this.#pick(key)); this.note = h('p', { class: 'note', role: 'status' }); this.off = h('button', { onclick: () => { this.toggle(false); this.stop(); } }, 'Stop Showing on the TV'); this.box.append(head('Show on a TV'), this.list.el, this.note, this.off);
    this.title = h('strong'); this.state = h('span', { role: 'status' }); const sign = h('i'); sign.innerHTML = icon('tv'); $('#away').append(sign, this.title, this.state, h('small', {}, 'The video comes from this computer, so it has to stay on. You can use it for other things meanwhile.'), h('button', { onclick: () => this.stop() }, 'Stop Showing on the TV'));
    lada.on('tv', (m) => { if (m.menu) { this.#tvs = m.menu; this.#menu(); } else if (m.on) this.#came(m.on); else if (m.now) this.#now(m.now); else if (m.ask) this.#ask(m.ask); else if (m.off) this.#off(m.off); });
    player.addEventListener('change', () => this.#draw()); subs.addEventListener('change', () => this.#subtitles()); addEventListener('click', (e) => { if (this.box.hidden || e.target.closest?.('#tvs, #tvButton')) return; this.toggle(false); if (e.target.id === 'canvas') e.stopImmediatePropagation(); /* a click beside it only closes it */ }, true);
  }
  /** Whether the TV has the video. */
  get has() { return this.player.tv === this; }
  /** What it is called, in a sentence. */
  get name() { return this.on?.name || 'the TV'; }
  #tell(what, v) { lada.tv(what, v).catch((e) => console.error('TV:', e.message)); }
  #changed() { this.#draw(); this.#menu(); this.controls.update(); this.subs.changed(); this.dispatchEvent(new Event('change')); }

  // ---- choosing one ----
  toggle(open = this.box.hidden) {
    const { box, button, player: p } = this; if (open === !box.hidden || (open && (!p.file?.info || p.error))) return; if (open) { this.before(); this.#tvs = { ...this.#tvs, tvs: [], rounds: 0, blocked: false }; } else if (box.contains(document.activeElement)) document.activeElement.blur(); box.hidden = !open; button.setAttribute('aria-expanded', open); this.#tell('look', open); this.#menu();
  }
  #menu() {
    if (this.box.hidden) return; const { tvs, rounds, blocked, air } = this.#tvs, { on } = this, here = (kind, name) => this.has && on?.kind === kind && (kind === 'air' || on.name === name); this.list.set([...(air ? [{ key: 'air', name: 'AirPlay…', note: 'Apple TV and others', on: here('air') }] : []), ...tvs.map((t) => ({ key: t.id, name: t.name, note: t.model, on: here('cast', t.name) }))]); this.off.hidden = !this.has;
    this.note.textContent = blocked ? `${lada.platform === 'darwin' ? 'macOS does not let Beryl look for TVs in your network. Allow it in System Settings → Privacy & Security → Local Network' : 'Beryl can’t reach the devices in your network'}.` : tvs.length ? '' : rounds < 3 ? `Looking for ${air ? 'a Chromecast or Google TV' : 'TVs'}…` : 'No Chromecast or Google TV found so far. Is it on, and in the same network as this computer?'; this.note.hidden = !this.note.textContent; const r = this.button.getBoundingClientRect(); this.box.style.right = `${clamp(innerWidth - r.right - 8, 14, Math.max(14, innerWidth - 344))}px`;
  }
  /** `key`: a Chromecast, or "air": then the Mac's own list opens, and nothing changes here until a TV was chosen in it. */
  #pick(key) {
    const { player: p, button } = this, { info } = p.file || {}; this.toggle(false); if (!info || p.error) return; if (!(info.duration > 0.5)) { this.say('A TV can’t show this video: nobody knows how long it is'); return; } const name = this.#tvs.tvs.find((t) => t.id === key)?.name; if (this.has && (key === 'air' ? this.on.kind === 'air' : this.on.name === name)) return;
    this.#was = p.playing; if (key === 'air') { const { x, y, width, height } = button.getBoundingClientRect(), t = this.has ? this.time : p.since(p.time); if (!this.has) p.pause(); this.#turn++; this.#tell('start', { rect: { x, y, width, height }, video: { ...this.#video(t), paused: false } }); return; }
    if (this.has) { this.#moving = true; this.#place = this.time; } else this.#take(); this.on = { kind: 'cast', name, phase: 'connecting' }; this.#begin(); this.#sent = true; this.#tell('start', { id: key, video: this.#video(this.time) }); this.#changed();
  }
  /** From here on the video is on the TV. */
  #take() { const { player: p } = this; this.#loud = { level: null, muted: false }; this.#speed = p.rate; this.#pictures = null; this.#place = p.give(this); p.rate = this.#speed; }
  /** The TV gets something new. */
  #begin() { clearTimeout(this.#soon); this.#must = this.#dragged = false; this.#said = null; this.#sent = false; this.ended = false; this.#until = Date.now() + LOADS; this.#given.clear(); return ++this.#turn; }
  #video(t) {
    const { player: p, subs } = this, { file: { path, info } } = p, { texts, text } = subs, make = this.#make; this.#made = JSON.stringify(make); this.#texts = new Set(texts.map((x) => x.id)); this.#text = text; this.#delay = subs.delay; this.#asked = Date.now();
    return { turn: this.#turn, path, zero: info.startTime || 0, length: info.duration, from: t, paused: !p.playing, rate: clamp(p.rate, ...SPEEDS), texts, text, make };
  }
  /** What is to be done to the picture and the sound, in the engine's words. What is seen of a larger picture goes by the shape of a TV. */
  get #make() { const { player: p, controls } = this, { picture, sound } = p.own; return { ...p.make, look: lookOf({ ...picture, ...(!p.plan.clean && DIRTY) /* it would not keep up */, seen: controls.seen(1920, 1080) }), sound: { ...soundOf(sound), track: p.track } }; }

  // ---- what becomes of it ----
  #came(m) {
    const { player: p } = this, before = this.on; this.on = m; if (m.phase === 'waiting' && this.#was && !this.has) { this.#was = false; p.play(); } // the list was closed, and nothing was chosen so far
    if (m.phase === 'taken') { if (!p.file?.info || p.error) { this.stop(); return; } const plays = p.playing || this.#was; this.#was = false; this.#take(); p.follow(plays, plays); this.load(this.#place); }
    if (before?.phase !== m.phase || before.name !== m.name) this.#changed();
  }
  #now(m) {
    const { player: p } = this; if (!this.has || m.turn !== this.#turn) return; const ours = Date.now() < this.#until, there = m.phase === 'playing' || m.phase === 'paused', plays = m.phase === 'playing'; this.#said = m; if (Date.now() > this.#loudly) this.#loud = { level: m.volume, muted: m.muted };
    if (m.phase === 'ended') { if (this.#place !== null && this.#place < p.duration - 1.5) this.load(this.#place); /* somebody has just gone back */ else if (!this.ended) { this.ended = true; this.#place = null; p.finish(); } return; }
    if (this.#place !== null && !this.#dragged && there && (!ours || Math.abs(m.time - this.#place) < 3)) this.#place = null; if (there && plays === p.playing) this.#until = 0; p.follow(there && !ours ? plays : p.playing, !there || (ours && plays !== p.playing)); this.#draw();
  }
  /** The TV does not show it any more: it is here again, and waits. */
  #off({ message, time, ready }) {
    const { player: p, on } = this; if (this.#moving) { this.#moving = false; return; } this.on = null; clearTimeout(this.#soon); clearTimeout(this.#later);
    if (this.has) { const t = ready && this.#sent && !this.ended ? time : this.time, fast = p.rate === clamp(this.#speed, ...SPEEDS); if (this.ended) message = ''; p.take(t); if (fast) p.rate = this.#speed; } else if (on?.phase === 'choosing' && this.#was) { this.#was = false; p.play(); } this.#sent = false; if (message) this.say(message, '', null, 9); this.#changed();
  }
  stop() { if (this.on) this.#tell('stop'); }

  // ---- the remote: the player asks and tells here ----
  get time() { const s = this.#said, t = this.#place ?? (s ? s.time + (s.rate * (Date.now() - s.at)) / 1000 : 0); return clamp(t, 0, this.player.duration || 0); }
  /** What is finished around here, or null. */
  get span() { return this.#said?.span || null; }
  /** How loud the TV is. `level` is null where only its own remote can change that. */
  get volume() { return this.#loud; }
  loud(change) { this.#loud = { ...this.#loud, ...change }; this.#loudly = Date.now() + 1200; this.#tell('volume', change); this.controls.update(); }
  #order(what, v) { this.#until = Date.now() + OURS; if (this.#sent) this.#tell(what, v); }
  play() { this.#order('play'); }
  pause() { this.#order('pause'); }
  /** While the knob is dragged (`done` is false) only this window goes along. */
  seek(t, done) { this.#place = t; this.#dragged = !done; if (!done) return; if (this.ended) this.load(t); else this.#order('seek', { time: t }); }
  pace(rate) { if (this.#sent) this.#tell('rate', { rate }); }
  /** The next video is being opened. */
  hold() { this.#begin(); this.#place = 0; this.#tell('hold'); }
  /** Shows the open video from `t` on. */
  async load(t) {
    const turn = this.#begin(); this.#place = t; this.#draw(); await null; /* the player tells of it at the end of this step */ await this.subs.settled; if (turn !== this.#turn || !this.has || !this.player.file?.info) return; if (!(this.player.duration > 0.5)) { this.say('A TV can’t show this video: nobody knows how long it is'); this.stop(); return; }
    this.#sent = true; this.#tell('load', this.#video(this.time)); this.#subtitles();
  }
  /** Something was set for this video. A moment later, when it is all done, the TV gets it. */
  adjusted() { this.#anew(CALM); }
  #anew(ms, sure) { this.#must ||= !!sure; clearTimeout(this.#soon); this.#soon = setTimeout(() => { if (this.has && this.#sent && (this.#must || JSON.stringify(this.#make) !== this.#made)) this.load(this.time); }, ms); }

  // ---- subtitles ----
  #subtitles() {
    if (!this.has || !this.#sent) return; const { subs } = this, { text, delay, main } = subs; if (main?.kind === 'picture' && main !== this.#pictures) this.say('These subtitles are pictures, and a TV can’t show those'); this.#pictures = main?.kind === 'picture' ? main : null;
    if (text !== this.#text) { this.#text = text; this.#given.clear(); if (text === null || this.#texts.has(text)) this.#tell('text', { id: text }); else this.#anew(300, true); /* it does not know them yet */ }
    if (delay !== this.#delay) { this.#delay = delay; clearTimeout(this.#later); this.#later = setTimeout(() => this.#again(), CALM); }
  }
  /** The TV wants the lines of a part. It waits a while for those that are still being read or made. */
  async #ask({ n, turn, id, from, to, wait }) {
    const { subs } = this, late = Date.now() + wait, there = () => turn === this.#turn && !!this.player.file?.info, get = () => there() ? subs.part(id, from, to) : { lines: [], whole: true }; let r = get(); while (!r.whole && Date.now() < late) { await new Promise((ok) => { setTimeout(ok, 100); }); r = get(); }
    if (there() && id === this.#text) this.#given.set(from, { id, to, lines: r.lines }); this.#tell('lines', { n, ...r });
  }
  /** Lines that came too late for the TV: it has to fetch them again. Best while there is nothing to read, because all of them go away for a moment. */
  #late() {
    const t = this.time; if (this.#text === null || Date.now() - this.#asked < AGAIN) return; let next = Infinity, read = false; for (const [from, g] of this.#given) { if (g.to < t) continue; const { lines } = this.subs.part(g.id, from, g.to), old = new Set(g.lines.map(String)), l = lines.find((x) => x[1] > t && !old.has(String(x))); if (l) next = Math.min(next, l[0]); read ||= g.lines.some(([a, b]) => a <= t && b > t); }
    if (next < Infinity && (!read || next - t < SOON)) this.#again();
  }
  #again() { this.#asked = Date.now(); this.#given.clear(); if (this.has && this.#sent) this.#tell('renew'); }
  /** Four times a second. */
  beat() { if (this.#sent && this.#beats++ % 4 === 0) this.#late(); }

  // ---- what is to be seen ----
  #draw() {
    const { has, on, player: p } = this; document.body.classList.toggle('on-tv', has); $('#away').hidden = !has; this.button.classList.toggle('on', has); if (!has) return; const title = on?.phase === 'connecting' ? `Connecting to ${this.name}…` : `On ${this.name}`, state = on?.phase === 'connecting' ? '' : p.loading ? 'Opening the video…' : p.held ? 'Loading…' : p.playing ? `Playing${better(this.#said?.picture)}` : this.ended ? 'At the end' : 'Paused';
    if (this.title.textContent !== title) this.title.textContent = title; if (this.state.textContent !== state) this.state.textContent = state;
  }
}
