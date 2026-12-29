// SPDX-License-Identifier: AGPL-3.0
// Whole folders that are converted: which videos are in one, which of them have a copy already and where the copies go. A Folder is one
// of them in the list. Its conversions are in the list of jobs.js, like any others, and go on the next time Beryl is open.
import { mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { access, constants, readdir, stat, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { isVideo, MADE, order } from './series.js';

const DEEP = 20, MOST = 2000 /* videos */, NAMES = 300000 /* on a large disk, which takes seconds */, OPEN = ['waiting', 'working', 'paused'], AT = ['working', 'paused'];
/** Folders that a Mac shows as one file, because an app keeps its things in them, and those that a system keeps for itself. */
const CLOSED = /\.(app|bundle|framework|plugin|photos?library|aplibrary|migratedphotolibrary|imovielibrary|rcproject|tvlibrary|musiclibrary|theater|fcp(bundle|project|cache)|lr(data|library)|cocatalog|backupbundle|sparsebundle)$|^(\$RECYCLE\.BIN|System Volume Information|lost\+found)$/i;
const base = (f) => path.basename(f, path.extname(f)), plain = (s) => s.normalize('NFC').toLowerCase(), there = (f) => stat(f).then(() => true, () => false);

/**
 * The videos in folders and in the folders inside those: { videos: [{ path, size, root }], roots: [{ path, place }], folders: in how many they are, made: how many
 * more there are that Beryl made itself, more: whether there are more than it takes }. `place`: where a new folder for the copies goes, unless somebody says where.
 * Single files among `paths` count as well. Null when there is no folder among them. `fits`: what counts as a video; isPicture has it look for pictures instead.
 */
export async function walk(paths, fits = isVideo) {
  const kinds = await Promise.all(paths.map((p) => stat(p).catch(() => null))); if (!kinds.some((s) => s?.isDirectory())) return null;
  const found = { videos: [], roots: [], folders: 0, made: 0, more: false }, dirs = new Set(), taken = new Set(); let names = 0;
  const rootOf = async (p) => { let r = found.roots.find((x) => x.path === p); if (!r) { const up = path.dirname(p) /* on the top of a disk, or where nothing can be put, it goes into the folder itself */; found.roots.push(r = { path: p, place: up !== p && await access(up, constants.W_OK).then(() => true, () => false) ? up : p }); } return r; };
  const take = (file, root) => { if (taken.has(file)) return; taken.add(file); if (found.videos.length >= MOST) found.more = true; else { dirs.add(path.dirname(file)); found.videos.push({ path: file, size: 0, root }); } };
  const into = async (dir, root, deep) => {
    const here = await readdir(dir, { withFileTypes: true }).catch(() => []) /* nobody may read it */, inside = [], all = new Set(here.map((e) => plain(base(e.name)))); if ((names += here.length) > NAMES) found.more = true;
    const ours = (name) => { const b = base(name); return MADE.test(b) && (!/\(edited\)/i.test(b) /* others call theirs so, too */ || MADE.test(path.basename(dir)) || all.has(plain(b.replace(MADE, '').trim()))); };
    for (const e of here.sort((a, b) => order.compare(a.name, b.name))) { const f = path.join(dir, e.name); if (e.isDirectory()) { if (!e.name.startsWith('.') && !CLOSED.test(e.name) && f !== path.join(homedir(), 'Library')) inside.push(f); } else if (fits(e.name) && (!e.isSymbolicLink() || (await stat(f).catch(() => null))?.isFile())) { if (ours(e.name)) found.made++; else take(f, root); } }
    if (deep < DEEP) for (const d of inside) { if (found.more) return; await into(d, root, deep + 1); }
  };
  for (const [i, p] of paths.entries()) if (kinds[i]?.isDirectory()) await into(p, await rootOf(p), 0); else if (kinds[i] && fits(path.basename(p))) take(p, await rootOf(path.dirname(p)));
  for (let i = 0; i < found.videos.length; i += 64) await Promise.all(found.videos.slice(i, i + 64).map(async (v) => { v.size = (await stat(v.path).catch(() => null))?.size || 0; })); found.folders = dirs.size; return found;
}

/**
 * The folder that the copy of a video goes into. `to`: "beside" it; "new": one with the name of the folder that was chosen, sorted like it inside; or "into": `place` itself,
 * sorted like that.
 */
export function placeOf(v, { to, place, suffix }) { const inside = to !== 'beside' && path.relative(v.root.path, path.dirname(v.path)); return to === 'new' ? path.join(place || v.root.place, (path.basename(v.root.path) || 'Videos') + suffix, inside) : to === 'into' ? path.join(place, inside) : path.dirname(v.path); }

/** Those videos of which there is a copy of this kind already where it would go, as a Set. Of two with the same name ("Film.avi" and "Film.mkv") one copy is only one. `fits`: as in walk(). */
export async function withCopy(videos, how, fits = isVideo) {
  const dirs = new Map(), out = new Set(), end = plain(how.suffix); if (!end) return out;
  for (const v of videos) {
    const dir = placeOf(v, how); let copies = dirs.get(dir); if (!copies) { dirs.set(dir, copies = new Map()); for (const n of await readdir(dir).catch(() => [])) { const b = plain(base(n)), at = b.lastIndexOf(end); if (at > 0 && fits(n) && /^( \d+)?$/.test(b.slice(at + end.length))) copies.set(b.slice(0, at), (copies.get(b.slice(0, at)) || 0) + 1); } }
    const name = plain(base(v.path)), n = copies.get(name) || 0; if (n) { copies.set(name, n - 1); out.add(v); }
  }
  return out;
}

/** What is told when nobody looks at the window: [title, text]. `j`: a folder that has come to its end, or stands still (Folder.shown). */
export function news({ name, state, why, count: n, all }) { const some = (k, one, more) => k && `${k} ${k > 1 ? more : one}`; return state === 'paused' ? ['Converting a folder has stopped for now', `${name}: ${why}`] : [state === 'done' ? 'Folder converted' : 'The folder was not converted', `${name}: ${[some(n.done, 'video converted', 'videos converted') || (n.skipped < all && 'no video converted'), some(n.skipped, 'had nothing pixelated in it', 'had nothing pixelated in them'), some(n.failed, 'could not be converted', 'could not be converted')].filter(Boolean).join(', ')}`]; }

const NOTE = 'folder.json', KEPT = ['input', 'root', 'to', 'size', 'state', 'output', 'error', 'nothing', 'only', 'fields', 'look', 'sound', 'pixels', 'effort'];
/** Bits for each pixel of a copy, rather too many than too few. And what has to stay free on a disk besides. */
const BITS = { hevc: 0.16, h264: 0.26, prores: 2.6 }, ROOM = 1.5e9;

export class Folder {
  /** `o`: { name, path: what was chosen, dir: where its copies are, had: how many had one already, options: as in Jobs.add, kept: the folder for its note, added }. `jobs` are its conversions. */
  constructor(o) { Object.assign(this, { had: 0, spent: 0, stopped: '' /* "paused", or why it can't go on for now */, given: false /* it was given up */, turn: 0, jobs: [], made: new Set() }, o); }
  get open() { return this.jobs.some((j) => OPEN.includes(j.state)); }
  get now() { return this.jobs.find((j) => AT.includes(j.state)); }

  /** How much of the work is done, from 0 to 1, and how many seconds are left if the rest is like what was done so far. */
  #share() {
    const known = this.jobs.filter((j) => j.effort), usual = known.length ? known.reduce((s, j) => s + j.effort, 0) / known.length : 1; let all = 0, done = 0;
    for (const j of this.jobs) { const e = j.effort || usual; all += e; done += e * (j.state === 'waiting' ? 0 : !AT.includes(j.state) ? 1 : j.looking ? 0.05 * j.done : j.only ? 0.05 + 0.95 * j.done : j.done); } return { done: all ? done / all : 1, left: done && this.spent > 4 ? this.spent * (all - done) / done : 0 };
  }
  /** What the window shows of it: numbers, the one at work and what went wrong. All of its videos are in `list`. */
  get shown() {
    const n = { waiting: 0, working: 0, paused: 0, done: 0, skipped: 0, failed: 0, cancelled: 0 }; for (const j of this.jobs) n[j.state]++; const { now, stopped } = this;
    return { id: this.id, kind: 'folder', name: this.name, input: this.path, output: this.dir, state: now ? now.state : n.waiting ? stopped ? 'paused' : 'waiting' : this.given ? 'cancelled' : n.failed && !n.done && !n.skipped ? 'failed' : 'done', ...this.#share(), count: n, all: this.jobs.length, had: this.had, turn: this.turn, spent: this.spent, why: stopped === 'paused' ? '' : stopped, videos: [now, ...this.jobs.filter((j) => j.state === 'failed').slice(0, 5)].filter(Boolean).map((j) => this.#brief(j)) };
  }
  #brief({ id, name, input, root, output, state, done, fps, looking, nothing, error }) { return { id, name, where: path.relative(root, path.dirname(input)), output, state, done, fps, looking, nothing, error }; }
  get list() { return this.jobs.map((j) => this.#brief(j)); }

  /** Finds out how long each of its videos is, and how large: what is left can only be said then. */
  async measure(probe) { for (const j of [...this.jobs]) if (!j.effort && OPEN.includes(j.state)) try { const { duration, fps, width, height } = await probe(j.input), pictures = duration * Math.min(fps || 25, 240); Object.assign(j, { pixels: pictures * width * height, effort: pictures * (0.6e6 + width * height) }); } catch { /* it says why itself when its turn comes */ } }
  /** One of its videos is at work: that took so long since the last time. */
  tick(j) { const t = Date.now(); if (j.tick) this.spent += Math.min(3000, t - j.tick) / 1000; j.tick = t; }

  /** Makes the folder that a copy goes into, and sees whether there is room for it. Returns why it can't be made for now, or "". */
  async ready(j) {
    if (!await there(j.input) && !await there(j.root)) return `“${path.basename(j.root)}” isn’t there at the moment. Is its disk connected?`;
    try { const first = mkdirSync(j.to, { recursive: true }); if (first) this.made.add(first); } catch { return `Nothing can be put into “${path.basename(j.to)}”.`; }
    const { codec, upscale, smooth } = this.options, large = j.pixels ? j.pixels * (BITS[codec] || BITS.hevc) / 8 * (upscale ? 3 : 1) * (smooth ? 1.5 : 1) : 2 * j.size, { bavail, bsize } = await statfs(j.to).catch(() => ({ bavail: Infinity, bsize: 1 })), free = bavail * bsize; return free < large + ROOM ? `The disk is nearly full: only ${(free / 1e9).toFixed(1)} GB are free.` : '';
  }
  /** One has come to its end. Folders that were made for copies and stayed empty go away again. */
  over(j) { j.tick = 0; this.turn++; if (j.state !== 'done') for (let d = j.to; [...this.made].some((m) => d === m || d.startsWith(m + path.sep)); d = path.dirname(d)) try { rmdirSync(d); } catch { break; } this.note(); }

  /** Notes what is to be done, so that it is gone on with. Once nothing is left to do, nothing is kept. */
  note() {
    try {
      if (!this.open) { rmSync(this.kept, { recursive: true, force: true }); return; } const file = path.join(this.kept, NOTE), pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]])); mkdirSync(this.kept, { recursive: true, mode: 0o700 });
      writeFileSync(`${file}.part`, JSON.stringify({ ...pick(this, ['name', 'path', 'dir', 'had', 'options', 'added', 'spent']), stopped: this.stopped || (this.now?.state === 'paused' ? 'paused' : ''), jobs: this.jobs.map((j) => ({ ...pick(j, KEPT), state: AT.includes(j.state) ? 'waiting' : j.state })) }), { mode: 0o600 }); renameSync(`${file}.part`, file);
    } catch (e) { console.error('folder not noted:', e.message); }
  }
  /** What was noted in this folder, or null. */
  static read(kept) { try { return { ...JSON.parse(readFileSync(path.join(kept, NOTE), 'utf8')), kept }; } catch { return null; } }
}
