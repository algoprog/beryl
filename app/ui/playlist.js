// SPDX-License-Identifier: AGPL-3.0
// What comes before and after the open video. The list is either made by itself, of the episodes in the video's folder, or it has
// been put together by the person: then it stays until they empty it. Nothing in here starts a video.
import { lada } from './lib.js';

/** What tells two videos apart: on a website one page can have several. */
export const keyOf = (x) => x.web?.item ? `${x.path}\n${x.web.item}` : x.path;
const isWeb = (path) => /^https?:/i.test(path), plain = ({ path, name, duration, web, picture }) => ({ path, name, ...(duration > 0 && { duration }), ...(web && { web: { step: web.step, item: web.item || '' } }), ...(picture && { picture }) });

/** Tells of every change with "change". */
export class Playlist extends EventTarget {
  #order = [];
  /** `keep(list)`: called with what should be there the next time, or null. */
  constructor(keep) { super(); this.keep = keep; this.items = []; this.at = ''; this.made = this.touched = this.off = this.shuffle = false; this.repeat = 'off'; }
  /** The list from the last time. */
  restore(saved) { if (!saved?.items?.length) return; this.items = saved.items.map(plain); this.at = saved.at || ''; this.made = true; this.shuffle = !!saved.shuffle; this.repeat = saved.repeat === 'all' ? 'all' : 'off'; this.#mix(); this.#changed(false); }

  get current() { return this.items.find((x) => keyOf(x) === this.at) || null; }
  /** In the order in which they come. */
  get line() { if (!this.shuffle) return this.items; const by = new Map(this.items.map((x) => [keyOf(x), x])); return this.#order.map((k) => by.get(k)); }
  get next() { return this.#beside(1); }
  get previous() { return this.#beside(-1); }
  #beside(n) { const l = this.line, i = l.findIndex((x) => keyOf(x) === this.at); if (this.off || !l.length) return null; return l[i + n] || (this.repeat === 'all' && l.length > 1 ? l[n > 0 ? 0 : l.length - 1] : null); }

  /** A video is being opened. One that is not in the list goes in after the last one that was, or gets a list of its own. */
  open(item) {
    this.off = false; const k = keyOf(item), there = this.items.some((x) => keyOf(x) === k); if (!there) { if (this.made) this.items.splice(this.#place(), 0, plain(item)); else { this.items = [plain(item)]; this.touched = false; } } this.at = k; this.#changed();
    if (!this.made && !this.touched && !isWeb(item.path)) lada.episodes(item.path).then((l) => { if (this.at !== k || this.made || this.touched || l.length < 2) return; const had = new Map(this.items.map((x) => [x.path, x])); this.items = l.map((x) => had.get(x.path) || x); this.#changed(); }, () => {});
  }
  #place() { const i = this.items.findIndex((x) => keyOf(x) === this.at); return i < 0 ? this.items.length : i + 1; }
  /** What was found out about a video since. */
  learn(key, what) { const x = this.items.find((y) => keyOf(y) === key); if (!x || Object.entries(what).every(([k, v]) => x[k] === v)) return; Object.assign(x, what); this.#changed(); }
  /** Adds videos at the end, or after the open one. Those that are there already stay where they are. Returns how many are new. */
  add(list, { next = false } = {}) { const had = new Set(this.items.map(keyOf)), fresh = list.filter((x) => !had.has(keyOf(x)) && had.add(keyOf(x))).map(plain); this.items.splice(next ? this.#place() : this.items.length, 0, ...fresh); this.made = true; this.#changed(); return fresh.length; }
  /** Many at once, to be played from the first one on. What the person has put together before stays. */
  take(list) { if (!this.made) { this.items = []; this.at = ''; } this.add(list, { next: true }); return this.items.find((x) => keyOf(x) === keyOf(list[0])); }
  remove(key) { if (key === this.at) return; this.items = this.items.filter((x) => keyOf(x) !== key); this.touched = true; this.#changed(); }
  /** Puts them in this order: a list of all their keys. */
  sort(keys) { const by = new Map(this.items.map((x) => [keyOf(x), x])), l = keys.map((k) => by.get(k)).filter(Boolean); if (l.length !== this.items.length || l.every((x, i) => x === this.items[i])) return; this.items = l; this.touched = true; this.#changed(); }
  /** Only `stay`, the video that is open, is left. */
  clear(stay = false) { this.items = stay && this.current ? [this.current] : []; if (!this.items.length) this.at = ''; this.made = false; this.touched = this.items.length > 0; this.shuffle = false; this.#changed(); }

  setShuffle(on) { this.shuffle = on; this.#mix(); this.#changed(); }
  /** "off", "one": this video again and again, "all": after the last one comes the first. */
  setRepeat(how) { this.repeat = how; this.#changed(); }
  #mix() { const l = this.items.map(keyOf).filter((k) => k !== this.at); for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; } this.#order = [...(this.current ? [this.at] : []), ...l]; }
  #changed(keep = true) {
    if (this.shuffle) { const all = new Set(this.items.map(keyOf)), order = this.#order.filter((k) => all.delete(k)); for (const k of all) { const from = order.indexOf(this.at) + 1; order.splice(from + Math.floor(Math.random() * (order.length - from + 1)), 0, k); } this.#order = order; } // new ones may come anywhere after this one
    if (keep) this.keep(this.made ? { items: this.items, at: this.at, shuffle: this.shuffle, repeat: this.repeat === 'all' ? 'all' : 'off' } : null); this.dispatchEvent(new Event('change'));
  }
}
