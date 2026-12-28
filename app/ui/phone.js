// SPDX-License-Identifier: AGPL-3.0
// A phone as the remote: what this window tells it, and what is done here for it. And "Phone as Remote…", with the code that lets a phone in. How the two
// find each other and talk is in main/phone.js, the page that the phone shows in phone/.
import { dialog } from './dialogs.js';
import { $, clamp, errorText, h, lada } from './lib.js';
import { keyOf } from './playlist.js';
import { code } from './qr.js';

const MOST = 500, OFF = 0.7, LATER = 25000; // so many videos of a playlist it shows; seconds that its own clock may be wrong; milliseconds after which the dialog says what may be the matter

export class Phone {
  #here = false; #ready = false; #told = {}; #time = null /* what it was told of the time last: { now, at } */; #lists = null; #recent = null; #numbers = new Map(); #soon = 0; #people = []; #dialog = null;
  /** `recent()`: the videos of the history. `play(path)`, `playOne(item)`, `go(1 | -1)`; `watch(video, quality)` and `watchAll(list, step)`: what was looked up from there. `before()`: called when it opens something. */
  constructor(app) {
    Object.assign(this, app); const { player, list } = app; player.addEventListener('change', () => this.#beat()); list.addEventListener('change', () => { this.#lists = null; this.#beat(); }); setInterval(() => this.#tell(), 250);
    lada.on('phones', ({ list: l, here, came }) => { this.#people = l; const anew = here && !this.#here; this.#here = here; if (anew) this.#anew(); this.#dialog?.(came); }); lada.on('phone', (m) => this.#do(m));
  }
  /** The window has everything there is to tell. */
  begin() { this.#ready = true; this.#anew(); }
  /** Beryl was hidden, and is there again. */
  back() { this.#anew(); }

  // ---- what it is told ----
  /** Which video that is, for the phone: a number. Where it lies on this computer stays here. */
  #number(kind, key) { const k = kind + key, n = this.#numbers.get(k) || `${kind}${this.#numbers.size}`; this.#numbers.set(k, n); return n; }
  #all() {
    const { player: p, list, recent, controls } = this, open = !!p.file, long = (x) => Math.round(x || 0), l = recent(); if (!this.#lists) this.#lists = list.line.slice(0, MOST).map((x) => [this.#number('l', keyOf(x)), x.name, long(x.duration)]); if (this.#recent?.of !== l) this.#recent = { of: l, rows: l.map((r) => [this.#number('r', r.path), r.name, long(r.time), long(r.duration)]) };
    const { level, muted } = controls.sound, state = p.error ? 'This video can’t be played' : p.loading ? 'Opening…' : p.tv ? `On ${p.tv.name}${p.playing ? '' : ', paused'}` : p.playing ? 'Playing' : p.ended ? 'At its end' : 'Paused';
    return { view: open ? 'player' : 'home', list: this.#lists, at: open && !list.off ? this.#number('l', list.at) : '', recent: this.#recent.rows, ...(open && { title: $('#title').textContent, note: state, bad: !!p.error, length: p.file.info && !p.error ? p.duration : 0, beside: [!!list.previous, !!list.next], sound: { level: level === null ? null : Math.round(level * 100) / 100, muted: !!muted } }) };
  }
  get #now() { const { player: p } = this; return { playing: p.playing, waiting: p.held || p.loading, time: Math.round(p.time * 100) / 100, rate: p.rate }; }
  #anew() { if (!this.#here || !this.#ready) return; const all = this.#all(), now = this.#now; this.#told = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, JSON.stringify(v)])); this.#time = { now, at: Date.now() }; lada.phone('anew', { ...all, ...(this.player.file && { now }) }); }
  /** Only what has changed. The time goes on by itself there, so it is told when it does not go on as expected. */
  #tell() {
    if (!this.#here || !this.#ready) return; const all = this.#all(), part = {}, now = this.#now, { now: was, at } = this.#time; for (const [k, v] of Object.entries(all)) { const t = JSON.stringify(v); if (this.#told[k] !== t) { this.#told[k] = t; part[k] = v; } }
    if (this.player.file) { const there = was.time + (was.playing && !was.waiting ? ((Date.now() - at) / 1000) * was.rate : 0); if (part.view || now.playing !== was.playing || now.waiting !== was.waiting || now.rate !== was.rate || Math.abs(there - now.time) > OFF) { part.now = now; this.#time = { now, at: Date.now() }; } } if (Object.keys(part).length) lada.phone('show', part);
  }
  #beat() { if (this.#here && !this.#soon) this.#soon = setTimeout(() => { this.#soon = 0; this.#tell(); }, 40); }

  // ---- what it wants ----
  #do(m) {
    const { player: p, controls, list, recent, before } = this, open = (fn) => { before(); fn(); }, num = (v) => Number.isFinite(v);
    ({
      play: () => p.play(), pause: () => p.pause(), next: () => this.go(1), previous: () => this.go(-1), seek: () => { if (num(m.time)) p.seek(m.time); }, volume: () => { if (num(m.level)) controls.level(clamp(m.level, 0, 1)); }, mute: () => { const { level, muted } = controls.sound; if (!m.on && !muted && !level) controls.level(p.tv ? 0.1 : 0.5); else if (!!muted !== !!m.on) controls.mute(); },
      open: () => { const x = list.items.find((i) => this.#number('l', keyOf(i)) === m.key), r = recent().find((i) => this.#number('r', i.path) === m.key); if (x) open(() => this.playOne(x)); else if (r) open(() => (p.file?.path === r.path && !p.error ? p.play() : this.play(r.path))); },
      watch: () => open(() => this.watch(m.video, m.quality)), watchAll: () => open(() => this.watchAll(m.list, m.step)),
    })[m.do]?.();
  }

  // ---- letting one in ----
  open() {
    if (this.#dialog) return; const box = h('div', { class: 'code' }), note = h('span'), state = h('div', { class: 'link', role: 'status' }, h('i'), note), people = h('ul', { class: 'phones' }), more = h('button', { type: 'button', onclick: () => show() }, 'Add Another Phone'), text = h('p'); let coded = false, late = 0, stale = false;
    const say = (t, how = '') => { note.textContent = t; state.className = `link ${how}`; state.hidden = !t; }, done = h('button', { class: 'primary', autofocus: true }, 'Done');
    const rows = () => { people.hidden = !this.#people.length; people.replaceChildren(...this.#people.map((x) => h('li', {}, h('span', {}, x.name), h('small', { class: x.here ? 'on' : null }, x.here ? 'Connected' : 'Not here now'), h('button', { type: 'button', class: 'quiet', 'aria-label': `Remove ${x.name}`, onclick: () => lada.phone('remove', x.id) }, 'Remove')))); more.hidden = coded || !this.#people.length; if (!coded && !this.#people.length && !stale) show(); };
    const plain = () => { coded = false; clearTimeout(late); box.hidden = true; box.replaceChildren(); text.textContent = 'These phones can play and pause, jump, change the volume, choose videos and send links, in a browser and from the same Wi-Fi.'; };
    const show = async () => {
      coded = true; more.hidden = true; text.textContent = 'Scan this code once with your phone’s camera. The phone has to be in the same Wi-Fi as this computer.'; say('Getting the code…'); let address; try { address = await lada.phone('invite'); } catch (e) { say(errorText(e), 'bad'); return; } if (stale) return;
      const l = code(address), n = l.length + 8, path = l.flatMap((row, y) => row.map((on, x) => (on ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join(''); box.innerHTML = `<svg viewBox="0 0 ${n} ${n}" role="img" aria-label="The code for your phone" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${n}v${n}H0z"/><path d="${path}"/></svg>`; box.hidden = false; say('Waiting for your phone…');
      clearTimeout(late); late = setTimeout(() => say(`Nothing so far. Is the phone in the same Wi-Fi, and not in one for guests?${lada.platform === 'win32' ? ' If Windows asks, let Beryl into your private network.' : ''}`), LATER);
    };
    const d = dialog(h('h1', {}, 'Phone as Remote'), text, box, state, people, h('p', { class: 'note' }, 'There is nothing to install. What the phone and Beryl tell each other stays in your home network and is encrypted.'), h('div', { class: 'row end' }, more, done)); d.classList.add('remote');
    this.#dialog = (came) => { const x = this.#people.find((y) => y.id === came); if (coded && x) { plain(); say(`${x.name} is connected`, 'good'); } rows(); }; d.addEventListener('close', () => { stale = true; clearTimeout(late); this.#dialog = null; lada.phone('enough'); }); if (this.#people.length) { plain(); say(''); } rows();
  }
}
