// SPDX-License-Identifier: AGPL-3.0
// What the person sets for one video only: its picture and its sound. Other videos stay as they are, and this one has it again when it
// is opened the next time. Copies can get it too: `lookOf` and `soundOf` say it in the engine's words (engine/src/look.h, sound.h).
import { shaped, TONES } from './sound.js';
import { SHAPES, signed, tone } from './tone.js';

const PICTURE = { light: 0, contrast: 0, colour: 0, warmth: 0, zoom: 1, fill: false, x: 0, y: 0 /* what is in the middle, from the picture's own middle, in parts of its size */, turn: 0, mirror: false, shape: '', stripes: 'auto', seen: null /* [left, top, width, height] of what is in the window, when that is not all */ };
const SOUND = { track: -1 /* the usual one */, boost: 1, voices: false, tone: '', delay: 0 }, start = { picture: PICTURE, sound: SOUND };
export { SHAPES, signed };
export const seconds = (v) => v ? `${+Math.abs(v).toFixed(2)} s ${v > 0 ? 'later' : 'earlier'}` : 'As in the file';

/** Tells of every change with "change". */
export class Own extends EventTarget {
  constructor() { super(); this.open(); }
  /** Another video: `known` is what was kept for it. */
  open(known) { for (const kind in start) this[kind] = { ...start[kind], ...known?.[kind] }; }
  set(kind, change) { Object.assign(this[kind], change); this.dispatchEvent(new Event('change')); }
  reset(kind) { this.set(kind, start[kind]); }
  /** What is not as it was made, or undefined. */
  changed(kind) { const l = Object.entries(this[kind]).filter(([k, v]) => v !== start[kind][k]); return l.length ? Object.fromEntries(l) : undefined; }
  get kept() { const picture = this.changed('picture'), sound = this.changed('sound'); return picture || sound ? { ...(picture && { picture }), ...(sound && { sound }) } : undefined; }
}

/** For a copy, from what was kept of a video. Undefined when it would not change anything. */
export function lookOf(picture) { const p = { ...PICTURE, ...picture }, t = tone(p), shape = SHAPES[p.shape] || 0; return t || p.turn || p.mirror || shape || p.seen ? { ...t, turn: p.turn, mirror: p.mirror, shape, ...(p.seen && { seen: p.seen }) } : undefined; }
export function soundOf(sound) { const s = { ...SOUND, ...sound }, how = shaped(s); return how || s.track >= 0 || s.delay ? { ...how, track: s.track, delay: s.delay } : undefined; }
/** The same in words. */
export function inWords({ picture, sound } = {}) {
  const p = { ...PICTURE, ...picture }, s = { ...SOUND, ...sound }, slid = [['light', 'brightness'], ['contrast', 'contrast'], ['colour', 'colour'], ['warmth', 'warmth']].filter(([k]) => p[k]).map(([k, name]) => `${name} ${signed(p[k])}`);
  return { picture: [...slid, p.seen && (p.fill ? 'fills the window' : `zoom ${Math.round(p.zoom * 100)}%`), p.turn && (p.turn === 180 ? 'upside down' : `turned ${p.turn === 90 ? 'right' : 'left'}`), p.mirror && 'mirrored', p.shape && `shape ${p.shape}`].filter(Boolean).join(', '), sound: [s.boost > 1 && `${Math.round(s.boost * 100)}% loud`, s.voices && 'clearer voices', s.tone && `equaliser: ${TONES[s.tone]?.name.toLowerCase()}`, s.track >= 0 && 'the track you chose comes first', s.delay && `sound ${seconds(s.delay)}`].filter(Boolean).join(', ') };
}
