// SPDX-License-Identifier: AGPL-3.0
// app://lada/...        the interface
// app://lada/media/ID   a video or picture the person opened, with byte ranges so the player can seek
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp' };
export const videoExtensions = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'wmv', 'asf', 'flv', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'vob', 'ogv', '3gp', 'mxf', 'divx', 'rmvb', 'f4v'];
export const pictureExtensions = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif', 'avif', 'tif', 'tiff', 'bmp'];
/** What the copy of a picture becomes: that of a photo a JPEG, as most of them are, and all others a PNG, which loses nothing. */
export const kindFor = (file) => /\.(jpe?g|hei[cf])$/i.test(file) ? 'jpg' : 'png';
export const subtitleExtensions = ['srt', 'ass', 'ssa', 'vtt', 'sub', 'idx', 'sup', 'smi', 'sami'];
const extension = (f) => path.extname(f).slice(1).toLowerCase();

/** What there is to know about a subtitle file before it is read. `rest`: what its name says besides the video's; `streams`: the languages in a file that holds several. */
async function about(file, rest, same) { return { path: file, name: path.basename(file), same, rest, streams: extension(file) === 'idx' ? [...(await readFile(file, 'latin1').catch(() => '')).matchAll(/^id: *(\w+)/gm)].map((m) => m[1]) : [] }; }
/** The same for one from anywhere. Of a pair from a DVD (.idx and .sub) either will do. */
export async function subtitleFile(file) { const idx = file.replace(/\.sub$/i, '.idx'); if (idx !== file && await stat(idx).then(() => true, () => false)) file = idx; await stat(file); return about(file, path.basename(file, path.extname(file)), false); }
/**
 * Subtitle files that belong to a video: those next to it that begin with its name, and those in a folder "Subs". Where it is the
 * only video in its folder, also those with other names.
 */
export async function subtitlesNear(file) {
  const dir = path.dirname(file), plain = (s) => s.normalize('NFC').toLowerCase(), base = plain(path.basename(file, path.extname(file))), list = (d) => readdir(d, { withFileTypes: true }).catch(() => []), found = [];
  const here = await list(dir), alone = here.filter((e) => !e.isDirectory() && !e.name.startsWith('.') && videoExtensions.includes(extension(e.name))).length === 1;
  const take = async (d, entries, all) => {
    for (const e of entries) {
      const ext = extension(e.name), name = path.basename(e.name, path.extname(e.name)), low = plain(name); if (e.isDirectory() || e.name.startsWith('.') || !subtitleExtensions.includes(ext) || found.length >= 200 || (ext === 'sub' && entries.some((x) => plain(x.name) === `${low}.idx`))) continue;
      const same = low.startsWith(base) && !/^[\p{L}\p{N}]/u.test(low.slice(base.length)); if (same || all) found.push(await about(path.join(d, e.name), same ? name.normalize('NFC').slice(base.length) : name, same));
    }
  };
  await take(dir, here, alone); for (const e of here) if (e.isDirectory() && /^(subs?|subtitles?|vobsubs?)$/i.test(e.name)) { const d = path.join(dir, e.name), inside = await list(d); await take(d, inside, alone); for (const x of inside) if (x.isDirectory() && plain(x.name) === base) await take(path.join(d, x.name), await list(path.join(d, x.name)), true); }
  return found;
}

const media = new Map(); let next = 1;

export function register(file) { for (const [id, p] of media) if (p === file) return id; const id = String(next++); media.set(id, file); return id; }

export function handler(uiDir) {
  return async (req) => {
    const url = new URL(req.url), name = decodeURIComponent(url.pathname);
    if (name.startsWith('/media/')) {
      const file = media.get(name.split('/')[2]); if (!file) return new Response('', { status: 404 });
      const { size } = await stat(file).catch(() => ({ size: -1 })); if (size < 0) return new Response('', { status: 404 });
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') || ''); let start = 0, end = size - 1;
      if (m && m[1]) { start = +m[1]; if (m[2]) end = Math.min(+m[2], end); } else if (m && m[2]) start = Math.max(0, size - +m[2]);
      const headers = { 'Accept-Ranges': 'bytes', 'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' };
      if (start > end) return new Response('', { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
      headers['Content-Length'] = String(end - start + 1); if (m) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      const stream = createReadStream(file, { start, end, highWaterMark: 1 << 19 }); return new Response(req.method === 'HEAD' ? null : Readable.toWeb(stream), { status: m ? 206 : 200, headers });
    }
    const file = path.normalize(path.join(uiDir, name === '/' ? 'index.html' : name)); if (!file.startsWith(uiDir + path.sep)) return new Response('', { status: 403 });
    try { return new Response(await readFile(file), { headers: { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' } }); } catch { return new Response('', { status: 404 }); }
  };
}
