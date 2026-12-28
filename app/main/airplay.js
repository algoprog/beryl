// SPDX-License-Identifier: AGPL-3.0
// A TV with AirPlay (also the Apple TV box), from a Mac: Apple's own player gives it the address of the video and is its remote; the Mac's own
// list chooses which one (engine/src/airplay). It has the same shape as a Chromecast (chromecast.js), so that both are used alike (tv.js).
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { trouble } from './chromecast.js';

const LOOK = 250, LOST = 3000, CHANGES = 12000, WAITS = 60000, ROUND = 8; // milliseconds between two looks at the player; how long the TV may be away, and while it gets another video; how long after the list has closed a TV may still come (it may ask for a code first); seconds that play unseen until then

/** What there is for it on this computer: null if there is nothing. */
export function library(file) { if (process.platform !== 'darwin' || !existsSync(file)) return null; try { return createRequire(import.meta.url)(file); } catch (e) { console.error('AirPlay:', e.message); return null; } }

/** Tells the same as Cast; and "closed" when the list of TVs has closed without one. */
export class Air extends EventEmitter {
  #lib; #timer = null; #over = false; #from = 0; #length = 0; #paused = false; #at = null /* where a jump goes */; #owed = false /* and the player has not been told yet */; #last = null; #seen = 0; #loaded = 0; #rate = 1; #text = ''; #off = 0 /* the subtitles, for a moment: see renew */;
  constructor(lib) { super(); this.#lib = lib; this.volume = { level: 1, muted: false, fixed: true }; }

  /**
   * Opens the Mac's list above our button. Only a video that plays can be given to a TV, so it plays meanwhile, unseen and silent, always the
   * same seconds. Resolves when it is on a TV. Rejects with "none" when no TV has come.
   */
  choose({ view, rect, url, from, length }) {
    const lib = this.#lib; lib.begin(); lib.load(url, 1); this.#from = from; this.#length = length; if (!lib.choose(view, rect.x, rect.y, rect.width, rect.height)) { lib.end(); throw trouble('list', 'the list did not open'); }
    return new Promise((ok, no) => {
      const begun = Date.now(); let open = false, closed = 0; const done = (f, v) => { clearInterval(this.#timer); this.#timer = null; this.off('stop', quit); f(v); }, quit = () => done(no, trouble('over', 'over')); this.on('stop', quit);
      this.#timer = setInterval(() => {
        const s = lib.state(), now = Date.now(); if (s.away) { done(ok); this.#watch(); return; } if (s.open) { open = true; closed = 0; } else if (!closed && (open || now - begun > 4000)) { closed = now; this.emit('closed'); }
        if (s.error || (closed && now - closed > WAITS)) { done(no, s.error ? new Error(s.error) : trouble('none', 'no TV was chosen')); return; } if (s.time > from + ROUND || s.ended) { lib.seek(from); lib.rate(1); }
      }, LOOK);
    });
  }
  #watch() { this.#seen = this.#loaded = Date.now(); clearInterval(this.#timer); this.#timer = setInterval(() => this.#look(), LOOK); }
  #look() {
    const s = this.#lib.state(), now = Date.now(), was = this.#last; this.#last = s; if (s.away) this.#seen = now; else if (now - this.#seen > (now - this.#loaded < CHANGES ? CHANGES : LOST)) { this.#end('stopped'); return; }
    if (s.error) { this.#tell({ phase: 'ended', time: this.time, rate: 0, error: true }); return; } if (this.#owed && s.ready) this.#go(); else if (this.#at !== null && !this.#owed && !s.seeking && Math.abs(s.time - this.#at) < 3) this.#at = null; const moved = was && s.time > was.time + 0.02 && s.time < was.time + 5, time = this.#at ?? s.time, loading = now - this.#loaded < CHANGES && !moved && !s.ended && s.time < 0.05 && this.#from > 0.1;
    if (loading) { this.#tell({ phase: 'loading', time: this.#from, rate: 0 }); return; } if (this.#at === null && (s.ended || (!this.#paused && s.rate === 0 && this.#length && s.time >= this.#length - 1))) { this.#tell({ phase: 'ended', time: this.#length, rate: 0 }); return; }
    const phase = s.rate === 0 ? 'paused' : this.#at === null && (moved || s.moving === 2) ? 'playing' : 'waiting'; if (phase === 'playing') this.#paused = false; this.#tell({ phase, time, rate: phase === 'playing' ? s.rate : 0 }); // (the TV's own remote pauses it as well)
  }
  /** Only what is news. */
  #tell(s) { const o = this.status; if (o && o.phase === s.phase && o.rate === s.rate && !!o.error === !!s.error && Math.abs(this.time - s.time) < 0.3 && Date.now() - o.at < 3000) return; this.status = { ...s, at: Date.now() }; this.emit('status', this.status); }
  get time() { const s = this.status; return s ? s.time + (s.rate * (Date.now() - s.at)) / 1000 : this.#from; }
  #end(why) { if (this.#over) return; this.#quiet(); this.emit('over', why); }
  #quiet() { this.#over = true; clearTimeout(this.#off); clearInterval(this.#timer); this.#timer = null; this.#lib.end(); }

  /** `again`: the last one was refused; the TV needs a moment without any then. */
  async load({ url, from = 0, length, rate = 1, paused = false, text = '', again = false }) {
    if (this.#over) throw trouble('over', 'over'); this.#from = from; this.#length = length; this.#paused = paused; this.#rate = rate; this.#at = null; this.#owed = false; this.#last = null; this.#loaded = Date.now(); this.status = null; this.#tell({ phase: 'loading', time: from, rate: 0 });
    if (again) { this.#lib.unload(); await new Promise((ok) => { setTimeout(ok, 1500); }); if (this.#over) throw trouble('over', 'over'); } this.show(text); this.#lib.load(url, paused ? 0 : rate);
  }
  async play() { this.#paused = false; this.#lib.rate(this.#rate); }
  async pause() { this.#paused = true; this.#lib.rate(0); }
  async speed(r) { this.#rate = r; if (!this.#paused) this.#lib.rate(r); }
  async seek(t) { this.#at = t; this.#owed = true; if (this.#lib.state().ready) this.#go(); this.#tell({ phase: 'waiting', time: t, rate: 0 }); }
  #go() { this.#owed = false; this.#lib.seek(this.#at); if (!this.#paused) this.#lib.rate(this.#rate); }
  async show(name) { clearTimeout(this.#off); this.#off = 0; this.#lib.text(this.#text = name || ''); }
  /** Fetches the subtitles again: more of them are there now. Its player does that when they were off for a moment. */
  async renew() { if (!this.#text || this.#off) return; this.#lib.text(''); this.#off = setTimeout(() => this.show(this.#text), 600); }
  loud() { /* only the TV's own remote does that */ }
  async stop() { this.emit('stop'); if (!this.#over) this.#quiet(); this.removeAllListeners(); }
}
