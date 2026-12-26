// SPDX-License-Identifier: AGPL-3.0
// Videos from the web while they are being watched. The engine reads them like files, from an address on this computer that only it is
// told. What it asks for is fetched here in pieces, a little in advance, and stays on disk until the video is closed, so that nothing is
// loaded twice however often it is read: to show it, to look ahead for what has to be restored, after a jump.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, open, rm, statfs } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';

const PIECE = 2 << 20, AHEAD = [4 << 20, 24 << 20], SECONDS = 20; // bytes of a piece of a file; what is fetched in advance: that many seconds, but not less and not more than so many bytes
const AT_ONCE = 6, EACH = 3, KEEP = 4e9, WAITS = [300, 700, 1500, 3000, 6000, 12000, 20000]; // requests at a time, and for one file; bytes kept on disk; pauses before trying again
const wait = (ms, signal) => new Promise((ok) => { const t = setTimeout(ok, ms); signal.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true }); });

/** A list of small files (HLS): what they are, and the same list with names of our own. `whole`: it is no live stream, whatever the list says. */
export function readList(text, base, whole = true) {
  const out = [], pieces = [], keys = new Map(); let range = '', last = {}, seconds = 0, ended = false, locked = false; if (/#EXT-X-STREAM-INF/.test(text)) throw new Error('This list names other lists.'); if (!/^\uFEFF?\s*#EXTM3U/.test(text)) throw new Error('This is not a list of video files.');
  const add = (uri, bytes, end, s = 0) => { const url = /^data:/.test(uri) ? uri : new URL(uri, base).href; let from = 0, to = -1; if (bytes) { const [n, o] = bytes.split('@').map(Number); from = o ?? (last.url === url ? last.to + 1 : 0); to = from + n - 1; last = { url, to }; } pieces.push({ url, from, to, size: to < 0 ? -1 : to - from + 1, seconds: s }); return `${pieces.length - 1}.${end}`; };
  for (const line of text.split(/\r?\n/)) {
    const l = line.trim(), attr = (k) => { const m = new RegExp(`[:,]\\s*${k}=(?:"([^"]*)"|([^,]*))`).exec(l); return m ? m[1] ?? m[2] : ''; }; if (!l) continue;
    if (l.startsWith('#EXT-X-KEY:')) { const how = attr('METHOD'), uri = attr('URI'); if (how === 'NONE') out.push(l); else if (how === 'AES-128' && /^(identity)?$/.test(attr('KEYFORMAT'))) { if (!keys.has(uri)) keys.set(uri, add(uri, '', 'key')); out.push(`#EXT-X-KEY:METHOD=AES-128,URI="${keys.get(uri)}"${attr('IV') ? `,IV=${attr('IV')}` : ''}`); } else locked = true; }
    else if (l.startsWith('#EXT-X-MAP:')) out.push(`#EXT-X-MAP:URI="${add(attr('URI'), attr('BYTERANGE'), 'mp4')}"`); else if (l.startsWith('#EXT-X-BYTERANGE:')) range = l.slice(17); else if (l.startsWith('#EXTINF:')) { seconds = parseFloat(l.slice(8)) || 0; out.push(`#EXTINF:${seconds},`); }
    else if (l === '#EXT-X-ENDLIST') ended = true; else if (/^#EXT(M3U|-X-(VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY|DISCONTINUITY-SEQUENCE))(:|$)/.test(l)) out.push(l); else if (l[0] !== '#') { out.push(add(l, range, /\.(mp4|m4s|m4v|m4a|cmfv|cmfa|aac|mp3|vtt)(\?|$)/i.exec(l)?.[1].toLowerCase() || 'ts', seconds)); range = ''; }
  }
  if (ended || whole) out.push('#EXT-X-ENDLIST'); return { text: `${out.join('\n')}\n`, pieces, locked, live: !ended };
}
/** The same for a list that comes as fragments (DASH): what has no length is the beginning of the others. */
function writeList(fragments) {
  const pieces = fragments.map((f) => ({ url: f.url, from: 0, to: -1, size: -1, seconds: f.seconds })), out = ['#EXTM3U', '#EXT-X-VERSION:7', `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(1, ...fragments.map((f) => f.seconds)))}`, '#EXT-X-MEDIA-SEQUENCE:0'];
  fragments.forEach((f, i) => out.push(...(i === 0 && !f.seconds ? ['#EXT-X-MAP:URI="0.mp4"'] : [`#EXTINF:${f.seconds},`, `${i}.mp4`]))); return { text: `${[...out, '#EXT-X-ENDLIST'].join('\n')}\n`, pieces };
}

/** Tells "trouble": { id, error } when a website sends no more of a video. */
export class Web extends EventEmitter {
  #videos = new Map(); #readers = new Set(); #loading = new Set(); #next = 1; #bytes = 0; #server = null; #token = randomBytes(24).toString('hex');
  /** `request(url, { headers, signal })`: as fetch. `folder`: where the pieces are kept meanwhile; it is emptied. */
  constructor({ request, folder }) { super(); this.request = request; this.folder = folder; }

  async #listen() {
    await rm(this.folder, { recursive: true, force: true }); await mkdir(this.folder, { recursive: true }); const { bavail, bsize } = await statfs(this.folder); this.keep = Math.max(3e8, Math.min(KEEP, bavail * bsize * 0.4)); const s = createServer((q, a) => this.#serve(q, a).catch(() => a.destroy())); s.keepAliveTimeout = 20000;
    await new Promise((ok, no) => { s.once('error', no); s.listen(0, '127.0.0.1', ok); }); s.unref(); this.port = s.address().port;
  }
  /**
   * Makes a video readable. `sources`: its pictures, and its sound where that is a file of its own (formats.js, sourceOf); `renew()` gives them
   * anew when their addresses have run out. `length`: of the video in seconds, if it is known. Returns { id, path }: what the engine is given.
   */
  async open(sources, { renew, length } = {}) {
    await (this.#server ??= this.#listen().catch((e) => { this.#server = null; throw e; })); const id = String(this.#next++), v = { id, renew, stop: new AbortController(), parts: [] }; this.#videos.set(id, v);
    try {
      v.parts = sources.map((s, n) => ({ ...s, v, n, most: EACH, pieces: [], folder: path.join(this.folder, id, String(n)) })); for (const p of v.parts) await mkdir(p.folder, { recursive: true }); await Promise.all(v.parts.map((p) => this.#begin(p))); for (const p of v.parts) p.rate = p.size > 0 && length > 0 ? p.size / length : 0;
      return { id, path: v.parts.map((p) => `http://127.0.0.1:${this.port}/${this.#token}/${id}/${p.n}/${p.list ? 'list.m3u8' : 'video.mp4'}`).join('\n') };
    } catch (e) { this.close(id); throw e; }
  }
  /** Finds out how long it is, and what it consists of. */
  async #begin(p) {
    const known = p.kind === 'list' ? writeList(p.fragments) : p.kind === 'hls' ? await this.#list(p) : null; if (known) { p.list = known.text; p.pieces = known.pieces.map((x, n) => this.#piece(p, { ...x, n })); return; }
    const first = await this.#ask(p, p.url, { Range: `bytes=0-${PIECE - 1}` }), all = first.status === 206 ? +/\/(\d+)\s*$/.exec(first.headers.get('content-range') || '')?.[1] : 0; if (/^text\/html/.test(first.headers.get('content-type') || '')) { first.body?.cancel(); throw new Error('There is a page at this address, not a video.'); }
    if (all > 0) { p.size = all; for (let at = 0, n = 0; at < all; at += PIECE, n++) p.pieces.push(this.#piece(p, { n, from: at, to: Math.min(all, at + PIECE) - 1, size: Math.min(PIECE, all - at), seconds: 0 })); } else { p.size = +first.headers.get('content-length') || -1; p.pieces.push(this.#piece(p, { n: 0, from: 0, to: -1, size: p.size, seconds: 0 })); } // it can only be read from its beginning
    this.#load(p.pieces[0], first);
  }
  #piece(p, x) { return { ...x, part: p, have: 0, state: 'none', users: 0, used: 0, waiting: new Set(), file: path.join(p.folder, String(x.n)) }; }
  async #list(p) { const r = p.text ? null : await this.#ask(p, p.url), l = readList(p.text || await r.text(), p.url); if (l.locked) throw Object.assign(new Error('This video is copy-protected.'), { code: 'locked' }); return l; }
  async #ask(p, url, more = {}, signal = p.v.stop.signal) {
    for (let n = 0; ; n++) {
      let r, why; try { r = await this.request(url, { headers: { ...p.headers, ...more }, signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]) }); if (r.ok) return r; r.body?.cancel(); why = Object.assign(new Error(`The website did not send the video (answer ${r.status}).`), { status: r.status }); } catch (e) { why = e; } signal.throwIfAborted();
      if (n >= 2 || (r && r.status < 500 && r.status !== 429)) throw why; await wait(WAITS[n + 1], signal); signal.throwIfAborted();
    }
  }
  close(id) {
    const v = this.#videos.get(id); if (!v) return; this.#videos.delete(id); v.stop.abort(); for (const r of [...this.#readers]) if (r.part.v === v) r.end(); for (const p of v.parts) for (const x of p.pieces) { if (x.state === 'done') this.#bytes -= x.have; this.#wake(x); } rm(path.join(this.folder, id), { recursive: true, force: true }).catch(() => {});
  }
  get busy() { return this.#videos.size > 0; }
  stop() { for (const k of [...this.#videos.keys()]) this.close(k); }

  // ---- giving ----
  async #serve(q, a) {
    const [, token = '', id, n, name = ''] = q.url.split('/'), t = Buffer.from(token), own = Buffer.from(this.#token), p = t.length === own.length && timingSafeEqual(t, own) && q.headers.host === `127.0.0.1:${this.port}` && /^(GET|HEAD)$/.test(q.method) ? this.#videos.get(id)?.parts[+n] : null; if (!p) { a.writeHead(404).end(); return; }
    if (p.list && name === 'list.m3u8') { a.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(p.list) }).end(q.method === 'HEAD' ? '' : p.list); return; }
    const small = p.list ? p.pieces[parseInt(name, 10)] : null; if (p.list && !small) { a.writeHead(404).end(); return; } const size = small ? small.size : p.size, m = size > 0 && !(p.pieces.length === 1 && !small && p.pieces[0].to < 0) ? /^bytes=(\d+)-(\d*)$/.exec(q.headers.range || '') : null; let at = m ? +m[1] : 0; const end = m && m[2] ? Math.min(+m[2] + 1, size) : size > 0 ? size : Infinity;
    if (m && at >= size) { a.writeHead(416, { 'Content-Range': `bytes */${size}` }).end(); return; }
    a.writeHead(m ? 206 : 200, { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': size > 0 ? 'bytes' : 'none', ...(m && { 'Content-Range': `bytes ${at}-${end - 1}/${size}` }), ...(Number.isFinite(end) && { 'Content-Length': end - at }) }); if (q.method === 'HEAD') { a.end(); return; }
    let quit; const gone = new Promise((ok) => { quit = ok; }), reader = { part: p, piece: null, over: false, end() { if (this.over) return; this.over = true; quit(); a.destroy(); } }; a.on('close', () => reader.end()); this.#readers.add(reader);
    try { while (at < end && !reader.over) { const x = small || p.pieces[p.pieces.length === 1 ? 0 : Math.floor(at / PIECE)], base = small || p.pieces.length === 1 ? 0 : x.from; const to = await this.#pour(x, at - base, Math.min(end, x.size < 0 ? Infinity : base + x.size) - base, a, reader, gone); if (to === at - base) break; at = base + to; if (small || p.pieces.length === 1) break; } if (!reader.over) a.end(); } finally { this.#readers.delete(reader); this.#plan(); }
  }
  /** Gives a piece from `at` on, as far as it is there, and then as it comes. Returns how far it came. */
  async #pour(x, at, end, a, reader, gone) {
    let f = null; x.users++; x.used = Date.now(); reader.piece = x; reader.waits = x.have <= at; this.#plan();
    try {
      while (at < end && !reader.over) {
        if (x.have <= at) { if (x.state === 'done') break; if (x.error) throw x.error; reader.waits = true; if (x.state === 'none') this.#plan(); await Promise.race([new Promise((ok) => x.waiting.add(ok)), gone]); reader.waits = false; continue; }
        f ??= await open(x.file, 'r'); const b = Buffer.allocUnsafe(Math.min(1 << 18, Math.min(end, x.have) - at)), { bytesRead } = await f.read(b, 0, b.length, at); if (!bytesRead) throw new Error('A piece is missing.'); at += bytesRead;
        if (!a.write(bytesRead < b.length ? b.subarray(0, bytesRead) : b) && !reader.over) await Promise.race([new Promise((ok) => a.once('drain', ok)), gone]);
      } return at;
    } finally { x.users--; x.used = Date.now(); await f?.close(); }
  }
  #wake(x) { const l = [...x.waiting]; x.waiting.clear(); for (const ok of l) ok(); }

  // ---- fetching ----
  /** Decides what is fetched: first what a reader waits for, then what comes after it. */
  #plan() {
    const list = [], needed = new Set(); for (const r of this.#readers) {
      if (!r.piece || r.over) continue; const all = r.part.pieces, most = Math.min(AHEAD[1], Math.max(AHEAD[0], (r.part.rate || 0) * SECONDS)); let bytes = 0, seconds = 0;
      for (let i = r.piece.n, k = 0; i < all.length && (k < 2 || (bytes < most && seconds < SECONDS)); i++, k++) { const x = all[i]; needed.add(x); if (x.state === 'none' && !x.error) list.push([k === 0 && r.waits ? 0 : k + 1, x]); bytes += x.size > 0 ? x.size : 1 << 20; seconds += x.seconds; }
    }
    list.sort((a, b) => a[0] - b[0]); for (const [rank, x] of list) {
      if (x.state !== 'none') continue; const busy = [...this.#loading].filter((l) => !l.stop.signal.aborted), mine = busy.filter((l) => l.x.part === x.part); if (!rank) for (const l of mine) if (!needed.has(l.x)) l.stop.abort(); // after a jump, what was begun for the place before is of no use now
      const full = mine.filter((l) => !l.stop.signal.aborted).length >= x.part.most; if (full || busy.length >= AT_ONCE) { if (rank) continue; const idle = (full ? mine : busy).find((l) => !l.x.waiting.size && !l.stop.signal.aborted); if (!idle) continue; idle.stop.abort(); } this.#load(x); // and what nobody waits for makes room
    }
  }
  async #load(x, first) {
    const p = x.part, l = { x, stop: new AbortController() }, signal = AbortSignal.any([l.stop.signal, p.v.stop.signal]); this.#loading.add(l); x.state = 'loading'; let f = null, tries = 0;
    try {
      f = await open(x.file, x.have ? 'r+' : 'w'); if (/^data:/.test(x.url || '')) { const [, how, body] = /^data:([^,]*),(.*)$/s.exec(x.url), b = /;base64$/i.test(how) ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body), 'latin1'); await f.write(b, 0, b.length, 0); x.have = x.size = b.length; }
      else while (true) {
        const had = x.have; try { await this.#get(x, f, signal, first); break; } catch (e) {
          first = null; if (signal.aborted) throw e; if (x.have > had) tries = 0; if (e.status === 429 || e.status === 503) p.most = 1; if ([401, 403, 404, 410].includes(e.status) && await this.#renewed(p)) { if (tries++ < 3) continue; }
          if (tries >= WAITS.length || (e.status && e.status < 500 && e.status !== 429 && tries > 1)) throw e; await wait(WAITS[tries++], signal); signal.throwIfAborted();
        }
      }
      x.state = 'done'; this.#bytes += x.have;
    } catch (e) {
      x.state = 'none'; if (!signal.aborted) { x.error = e; setTimeout(() => { x.error = null; }, 3000).unref(); if (x.waiting.size) { console.error('from the web:', e.message); this.emit('trouble', { id: p.v.id, error: e.status ? `The website sends no more of this video (answer ${e.status}).` : 'The website sends no more of this video. Is this computer online?' }); } }
    } finally { first?.body?.cancel().catch(() => {}); await f?.close(); this.#loading.delete(l); this.#wake(x); if (this.#videos.has(p.v.id)) { this.#tidy(); this.#plan(); } }
  }
  /** Fetches what is still missing of a piece. */
  async #get(x, f, signal, r) {
    const p = x.part, from = x.from + x.have, quiet = new AbortController(); let timer = setTimeout(() => quiet.abort(), 25000); const both = AbortSignal.any([signal, quiet.signal]);
    try {
      const range = x.to >= 0 ? `bytes=${from}-${x.to}` : from ? `bytes=${from}-` : ''; r ??= await this.request(x.url || p.url, { headers: { ...p.headers, ...(range && { Range: range }) }, signal: both }); if (!r.ok) { r.body?.cancel().catch(() => {}); throw Object.assign(new Error(`answer ${r.status}`), { status: r.status }); }
      let skip = range && r.status === 200 ? from : 0; const want = x.size > 0 ? x.size : Infinity; if (x.size < 0 && x.to < 0 && !from && +r.headers.get('content-length') > 0 && !r.headers.get('content-encoding')) x.size = +r.headers.get('content-length');
      for await (let b of r.body) { both.throwIfAborted(); clearTimeout(timer); timer = setTimeout(() => quiet.abort(), 25000); if (skip) { const n = Math.min(skip, b.length); skip -= n; b = b.subarray(n); } if (x.have + b.length > want) b = b.subarray(0, want - x.have); if (!b.length) { if (x.have >= want) break; continue; } await f.write(b, 0, b.length, x.have); x.have += b.length; this.#wake(x); if (x.have >= want) break; }
      if (x.size > 0 && x.have < x.size) throw new Error('cut off'); if (x.size < 0) x.size = x.have;
    } finally { clearTimeout(timer); }
  }
  /** The addresses of many websites are good for some hours only. Returns whether there are new ones. */
  #renewed(p) {
    const v = p.v; if (!v.renew || Date.now() - (v.renewedAt || 0) < 60000) return v.renewing || false; v.renewedAt = Date.now();
    return v.renewing = (async () => {
      try {
        const sources = await v.renew(); if (sources?.length !== v.parts.length) return false; for (const [i, s] of sources.entries()) { const part = v.parts[i]; if (s.kind !== part.kind) return false; Object.assign(part, { url: s.url, headers: s.headers, text: s.text }); if (!part.list) continue; const now = s.kind === 'hls' ? (await this.#list(part)).pieces : s.fragments; if (now.length !== part.pieces.length) return false; now.forEach((n, k) => { part.pieces[k].url = n.url; }); } return true;
      } catch { return false; } finally { v.renewing = null; }
    })();
  }
  /** Lets go of what was used longest ago when there is too much. */
  #tidy() { if (this.#bytes <= this.keep) return; const old = [...this.#videos.values()].flatMap((v) => v.parts.flatMap((p) => p.pieces)).filter((x) => x.state === 'done' && !x.users).sort((a, b) => a.used - b.used); for (const x of old) { if (this.#bytes <= this.keep * 0.9) break; this.#bytes -= x.have; x.have = 0; x.state = 'none'; if (x.to < 0 && !x.part.list) continue; rm(x.file, { force: true }).catch(() => {}); } }
}
