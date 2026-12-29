// SPDX-License-Identifier: AGPL-3.0
// Which videos of a folder belong together: the episodes of a series, the parts of a course, the takes of a camera.
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { pictureExtensions, videoExtensions } from './files.js';

const is = (extensions) => (name) => !/^\.|\.part\.\w+$/.test(name) && extensions.includes(path.extname(name).slice(1).toLowerCase());
/** Whether a file with this name is a video, or a picture, and a finished one. */
export const isVideo = is(videoExtensions), isPicture = is(pictureExtensions), order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export const MADE = /\((restored|enhanced|edited|FlashVSR)\)( \d+)?\s*$/i; // what Beryl adds to the name of a video that it converts
/** What a name says besides its number and title: how large the picture is, who made it. It says nothing about which episode it is. */
const NOISE = [MADE, /\[[^\]]*\]/g, /\b(19|20)\d\d\b(?=\)|$)/g, /\b\d{3,4}[pi]\b/gi, /\b[24]k\b/gi, /\b[xh][ .]?26[45]\b/gi, /\b(hevc|avc|av1|vp9|xvid|divx|hdr(10)?\+?|sdr|dv|web(-?dl|-?rip)?|b[dr]rip|blu-?ray|dvd(rip)?|hdtv|remux|proper|repack)\b/gi, /\b(aac|e?ac-?3|ddp?|dts(-?hd)?|flac|opus|truehd|atmos)[ .]?\d?([ .]\d)?\b/gi, /\b\d+[ -]?(bits?|fps)\b/gi];
/** "Show.S01E02.Title.1080p.mkv" -> "show s01e02 title" */
export function plainName(name) { let t = path.basename(name, path.extname(name)).normalize('NFC'); for (const re of NOISE) t = t.replace(re, ' '); return t.replace(/[\s._()-]+/g, ' ').trim().toLowerCase() || name.toLowerCase(); }
/** "show s01e02" -> { words: ["show s", "e", ""], numbers: [1, 2] } */
const partsOf = (key) => ({ words: key.split(/\d+/), numbers: (key.match(/\d+/g) || []).map(Number) });
/** How far apart two names are in the first number after the same words. 0: they share that one, whatever comes after it. NaN: they have nothing to do with each other. */
function apart(a, b) {
  const x = partsOf(a), y = partsOf(b), first = (p) => p.numbers.length ? p : { words: [`${p.words[0]} `, ''], numbers: [1] }; // "Film" comes before "Film 2"
  if (x.numbers.length !== y.numbers.length && !(x.numbers.length && y.numbers.length)) return apart(...[first(x), first(y)].map((p) => p.words.map((w, i) => w + (p.numbers[i] ?? '')).join('')));
  if (!x.numbers.length || x.words[0] !== y.words[0]) return NaN; return y.numbers[0] - x.numbers[0];
}

/**
 * The names out of `names` that come before and after `name`, and itself, in their order. What only begins with a number ("01 Welcome")
 * belongs together where there is hardly a gap: "12 Monkeys" and "2001" do not.
 */
export function seriesOf(name, names) {
  const mine = plainName(name), bare = /^\d/.test(mine), made = MADE.test(path.basename(name, path.extname(name))), all = new Map(), fits = (n) => (MADE.test(path.basename(n, path.extname(n))) === made ? 0 : 2) + (path.extname(n) === path.extname(name) ? 0 : 1);
  for (const n of names) { const k = plainName(n), had = all.get(k); if (n === name || (had !== name && (!had || fits(n) < fits(had) || (fits(n) === fits(had) && order.compare(n, had) < 0)))) all.set(k, n); } all.set(mine, name); // of an episode that is there twice, the one like this
  const keys = [...all.keys()].sort(order.compare), at = keys.indexOf(mine), way = (step) => { const out = []; let last = mine; for (let i = at + step; i >= 0 && i < keys.length; i += step) { const d = Math.abs(apart(bare ? last : mine, keys[i])); if (bare && !(d <= 2)) break; if (Number.isNaN(d)) continue; out.push(all.get(keys[i])); last = keys[i]; } return out; };
  return [...way(-1).reverse(), name, ...way(1)];
}

const item = (file) => ({ path: file, name: path.basename(file) });
/** The episodes next to a video, and itself: [{ path, name }]. */
export async function episodes(file) { const dir = path.dirname(file), here = await readdir(dir, { withFileTypes: true }).catch(() => []), names = here.filter((e) => !e.isDirectory() && isVideo(e.name)).map((e) => e.name); return seriesOf(path.basename(file), names).map((n) => item(path.join(dir, n))); }
/** What was chosen or dropped for the playlist: videos, and those in the folders among it. */
export async function videosIn(files) {
  const out = []; for (const f of files) try { if (!(await stat(f)).isDirectory()) { if (isVideo(path.basename(f)) || files.length === 1) out.push(item(f)); continue; } const here = await readdir(f, { withFileTypes: true }); out.push(...here.filter((e) => !e.isDirectory() && isVideo(e.name)).map((e) => e.name).sort(order.compare).map((n) => item(path.join(f, n)))); } catch { /* not there, or not to be read */ } return out;
}
