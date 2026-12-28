// SPDX-License-Identifier: AGPL-3.0
// The sleep timer: playing stops after some time, or at the end of the video. What comes then is chosen each time: nothing more, the computer
// goes to sleep, or Beryl quits.
import { h, lada } from './lib.js';

const NOTICE = 30, FADE = 20, LATE = 60, MORE = 15; // seconds before it is up in which it says so, and in which the sound fades; seconds after that in which it still counts, because the computer may have been asleep itself; minutes more that it offers
const DOES = { pause: 'Beryl pauses', sleep: `${lada.platform === 'darwin' ? 'Your Mac' : 'This computer'} goes to sleep`, quit: 'Beryl quits' };
export const timeOf = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Tells of every change with "change". */
export class Sleep extends EventTarget {
  #timer = 0; #full = null /* the volume before it began to fade */; #last = 0; #left = false /* somebody has changed it since */;
  /** `say(text, action, run, seconds)`: a message. `stamp()`: notes where the video is. `stop()`: if a TV shows it, that is over. */
  constructor(player, { say, stamp, stop }) {
    super(); Object.assign(this, { player, say, stamp, stop, at: 0 /* when it is up */, end: false /* it is, or was, the end of the video that is waited for */, then: 'pause', resting: false, words: h('span') });
    player.addEventListener('change', () => { if (this.resting && player.playing) { this.resting = false; lada.rest(''); } }); // somebody goes on watching
  }
  get on() { return this.end || this.at > 0; }
  /** Whether the volume is not the one that somebody has chosen. */
  get fading() { return this.#full !== null; }
  /** What happens, in words. */
  get does() { return DOES[this.then]; }

  /** "end": at the end of the video that is on. A number: so many minutes from now on. "": not at all. */
  set(how) { this.end = how === 'end'; this.at = how && !this.end ? Date.now() + how * 60000 : 0; if (!how) this.then = 'pause'; this.#begin(); }
  choose(then) { this.then = then; this.#begin(); }
  more() { if (!this.at) return; this.at += MORE * 60000; this.end = false; this.#begin(); this.say(`${this.does} at ${timeOf(this.at)}`); }
  #begin() { this.#loud(); this.told = false; clearInterval(this.#timer); if (this.at) this.#timer = setInterval(() => this.#tick(), 200); this.player.last = this.end && !this.at; this.dispatchEvent(new Event('change')); }

  /** The video has come to its end. Returns whether that is what was waited for. */
  over() { if (!this.end || this.at) return false; if (this.then === 'pause') this.set(''); else { this.at = Date.now() + NOTICE * 1000; this.#begin(); } return true; }
  #tick() {
    const left = (this.at - Date.now()) / 1000, { player, then } = this; if (this.end && player.playing) { this.set(''); return; } if (left <= 0) { this.#up(left > -LATE); return; }
    if (left <= NOTICE && (then !== 'pause' || player.playing)) { this.words.textContent = `${this.does} in ${Math.ceil(left)} s`; if (!this.told) { this.told = true; this.say(this.words, this.end ? 'Not Now' : `${MORE} More Minutes`, () => { if (this.end) this.set(''); else this.more(); }, left); if (then !== 'pause') lada.rest('soon', `${this.does} in ${Math.ceil(left)} seconds`); } } if (left <= FADE && player.playing) this.#fade(left / FADE);
  }
  #up(now) { const { player, then } = this, sure = this.end || player.playing; player.pause(); this.stamp(); this.stop(); /* a TV does not go dark while it shows a picture that stands still */ this.set(''); if (then !== 'pause' && now) { this.resting = true; lada.rest(then, sure); } }

  #fade(k) { const v = this.player.video; if (this.#left || v.muted || this.player.tv) return; if (this.#full === null) this.#full = this.#last = v.volume; else if (Math.abs(v.volume - this.#last) > 0.004) { this.#full = null; this.#left = true; return; } v.volume = this.#last = this.#full * k ** 1.5; }
  #loud() { this.#left = false; if (this.#full !== null) { this.player.video.volume = this.#full; this.#full = null; } }
}
