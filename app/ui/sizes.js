// SPDX-License-Identifier: AGPL-3.0
// How large FlashVSR can make a picture, and how much work that is. For the window (redraw.js), and for a terminal (app/main/command.js).
const LARGEST = 135 /* pieces of 128 x 128 pixels. That is Full HD, for which 16 GB of memory are enough */, MOST = 4.7 /* it has learned to enlarge four times */;
export const SIZES = [['As it is', 0, 0], ['HD', 1280, 720], ['Full HD', 1920, 1080]];
/** Memory that a computer has to have for it, in bytes. */
export const MEMORY = 15e9;
export const TOO_SMALL = 'FlashVSR needs a computer with 16 GB of memory.';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** Width and height of the pictures that come out, from what the engine says of a video and what was set for its picture (own.js: lookOf), worked out as in engine/src/look.cpp. */
function seen({ width, height, rotation }, look) {
  if (!look || !(look.turn || look.mirror || look.seen)) return [width, height]; const across = ((rotation + look.turn) / 90) % 2, part = (size, all) => { const a = all - all % 2; return clamp(Math.round(size * a / 2) * 2, Math.min(64, a), a); }, [, , w, h] = look.seen || [0, 0, 1, 1]; return [part(w, across ? height : width), part(h, across ? width : height)];
}
/** How much work so many pieces of 128 x 128 pixels are. In a larger picture each takes a little longer: in Full HD a quarter more than in 480p, which has 28. */
const effortOf = (pieces) => pieces * (1 + Math.max(0, pieces - 28) / 430);
/** What a video can become, the smallest first: [{ name, longer, shorter: how long its sides can be, width, height, pieces, effort }]. */
export function sizesOf(info, look) {
  const [w, h] = seen(info, look); return SIZES.map(([name, longer, shorter]) => { const k = longer ? Math.min(longer / Math.max(w, h), shorter / Math.min(w, h)) : 1, [width, height] = [w, h].map((v) => Math.max(16, Math.round(v * k / 2) * 2)), pieces = Math.ceil(width / 128) * Math.ceil(height / 128); return { name, longer, shorter, width, height, k, pieces, effort: effortOf(pieces) }; }).filter((s, i) => s.pieces <= LARGEST && (!i || s.k >= 1.15) && (i < 2 || s.k <= MOST));
}
/** The size with this name out of those, or the next smaller one that there is, or the first. */
export function sizeFor(sizes, name) { const at = (n) => SIZES.findIndex((s) => s[0] === n); return sizes.findLast((s) => at(s.name) <= at(name)) || sizes[0]; }
/** How many seconds it takes for so many pictures: 16 at a time, and a little to get going. `pace`: see Network in app/main/redraw.js. */
export const takes = (size, pictures, pace) => Math.ceil((pictures + 3) / 16) * size.effort * pace + 10;
/** What the engine has to know of a size, see Jobs.add. */
export const forJob = ({ longer, shorter, effort }) => ({ longer, shorter, effort });
