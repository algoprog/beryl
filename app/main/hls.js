// SPDX-License-Identifier: AGPL-3.0
// What a TV fetches while it shows a video of Beryl: lists and small pieces (HLS), from this computer, over the home network. The engine makes
// the pieces shortly before they are needed (engine/src/tv.h). Nothing listens here unless a TV is in use. The addresses contain a long random
// word that only this TV is told, and no name of a file; only devices in the home network get an answer; and all of it is gone with the TV.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';

export const PIECE = 2, LEAD = 5; // seconds of a piece, and how many of them the engine makes in advance (tv.h)
const KEEP = 160e6, SPOKEN = 10, PATIENCE = 30000, STREAMS = 2.1e9; // bytes of pieces that stay in memory; seconds of a piece of subtitles; how long a request may wait; our numbers for the engine begin here (those of the window are smaller)
const TYPES = { m3u8: 'application/vnd.apple.mpegurl', mp4: 'video/mp4', m4s: 'video/mp4', vtt: 'text/vtt; charset=utf-8' };
const OPEN = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Accept-Encoding, Range', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges', 'Access-Control-Allow-Private-Network': 'true', 'Cache-Control': 'no-store' }; // the player of a Chromecast is a web page
let streams = 0;

// ---- where the TV can reach this computer ----
const plain = (ip) => (ip || '').replace(/^::ffff:/, '');
export const atHome = (ip) => /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(plain(ip));
const NOT = /^(lo|utun|tun|tap|ppp|ipsec|wg|gif|stf|bridge|br-|virbr|lxc|podman|docker|veth|vmnet|vnic|awdl|llw|ap\d|anpi|tailscale|zt|proton|nord)|vEthernet|VirtualBox|VMware|Hyper-V|Loopback|TAP-|WireGuard|Tailscale|ZeroTier|VPN|NordLynx/i; // no TV is behind these
/** The addresses of this computer in the home network: [{ name, address }], first the one it usually takes. */
export async function addresses() {
  const all = Object.entries(networkInterfaces()).filter(([name]) => !NOT.test(name)).flatMap(([name, l]) => l.filter((a) => a.family === 'IPv4' && !a.internal && atHome(a.address)).map((a) => ({ name, address: a.address }))), usual = await way();
  const rank = (a) => (a.address === usual ? 0 : a.address.startsWith('169.254.') ? 2 : 1); return all.sort((a, b) => rank(a) - rank(b));
}
/** Asks the system which way is taken to the internet. Nothing is sent. */
const way = () => new Promise((ok) => { const s = createSocket('udp4'), end = (a) => { try { s.close(); } catch { /* closed already */ } ok(a); }; s.once('error', () => end('')); try { s.connect(9, '192.0.2.1', () => end(s.address().address)); } catch { end(''); } });

// ---- the lists ----
const stamp = (t) => { const ms = Math.max(0, Math.round(t * 1000)), two = (n, l = 2) => String(Math.floor(n)).padStart(l, '0'); return `${two(ms / 3600000)}:${two((ms / 60000) % 60)}:${two((ms / 1000) % 60)}.${two(ms % 1000, 3)}`; };
/** Subtitles as every TV reads them (WebVTT). `lines`: [[from, to, text, place]]. `timed`: they belong to pieces, whose clock begins at zero. */
export const vtt = (lines, timed) => `WEBVTT\n${timed ? 'X-TIMESTAMP-MAP=MPEGTS:0,LOCAL:00:00:00.000\n' : ''}\n${lines.map(([a, b, text, how]) => `${stamp(a)} --> ${stamp(Math.max(b, a + 0.05))}${how ? ` ${how}` : ''}\n${text}\n\n`).join('')}`;
const list = (length, each, count, name, more = []) => ['#EXTM3U', '#EXT-X-VERSION:7', `#EXT-X-TARGETDURATION:${each}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD', ...more, ...Array.from({ length: count }, (_, i) => `#EXTINF:${(i < count - 1 ? each : Math.max(0.1, length - each * (count - 1))).toFixed(5)},\n${name(i)}`), '#EXT-X-ENDLIST', ''].join('\n');

/**
 * One video for the TV, with everything that is switched on. `v`: what the engine is to make: { path, zero, length, restore, upscale, … }
 * (engine/src/server.cpp, tv). `from`: where the TV begins, in seconds. `texts`: the subtitles there are, [{ id, name, language }], and
 * `lines(id, from, to, signal)` gives them: [[from, to, text, place]]. Tells "failed": why there is nothing to see.
 */
export class Show extends EventEmitter {
  #engine; #v; #lines; #from; #kept = new Map(); #bytes = 0; #waiting = new Map() /* piece → those who want it */; #run = null; #mine = new Set(); #off = []; #at; #tries = 0; #init = null; #begun = Promise.withResolvers(); #rests = false;
  constructor(engine, v, { from = 0, texts = [], lines } = {}) {
    super(); this.#engine = engine; this.#v = v; this.#lines = lines; this.#from = from; this.length = v.length; this.pieces = Math.max(1, Math.ceil((v.length - 0.1) / PIECE)); this.#at = Math.max(0, Math.min(this.pieces - 1, Math.floor(from / PIECE)));
    const names = new Set(), named = (n = 'Subtitles', k = 2) => { let t = String(n).replace(/["\\\r\n]/g, ' ').trim(); const one = t; while (names.has(t)) t = `${one} ${k++}`; names.add(t); return t; }; this.texts = texts.map((t) => ({ ...t, name: named(t.name) })); // (no two may have the same name)
    this.info = null; /* { codecs, width, height, fps } */ this.error = ''; this.asked = { list: 0, piece: 0, text: 0, last: 0 }; /* by the TV */ this.#begun.promise.catch(() => {});
    const on = (name, fn) => { engine.on(name, fn); this.#off.push(() => engine.off(name, fn)); }; on('piece', (b) => this.#piece(b)); on('event', (m) => this.#event(m)); on('crash', () => { this.#run = null; });
    on('state', (s) => { if (s.phase === 'failed') this.#fail(s.error); else if (!this.#run && engine.proc) this.#want(this.#at); }); this.#want(this.#at);
  }
  /** Where the video ends really, if that is earlier than it says. */
  get end() { return this.real === undefined ? this.length : Math.min(this.length, this.real * PIECE); }

  // ---- making the pieces ----
  /** The TV wants piece `n`, and then those after it. */
  #want(n) {
    if (this.#rests) return; this.#at = n; const end = Math.min(this.real ?? this.pieces, n + LEAD + 1); let i = n; while (i < end && this.#kept.has(i)) i++; const r = this.#run;
    if (i < end && !(r && !r.over && i >= r.next && i <= r.next + LEAD)) this.#begin(i); else if (r) this.#engine.send('tvWant', { piece: n });
  }
  #begin(first) { if (!this.#engine.proc) { this.#run = null; return; } const stream = STREAMS + (streams++ % 4e7); this.#mine.add(stream); this.#run = { stream, first, next: first, over: false }; this.#engine.send('tv', { ...this.#v, stream, first, pieces: this.pieces }); }
  #piece(b) {
    const v = new DataView(b), stream = v.getUint32(0, true), n = v.getInt32(4, true); if (!this.#mine.has(stream)) return; const body = Buffer.from(b, 8); if (n < 0) { this.#init ??= body; this.#ready(); return; }
    this.#bytes += body.length - (this.#kept.get(n)?.length || 0); this.#kept.set(n, body); if (this.#run?.stream === stream) { this.#run.next = n + 1; this.#tries = 0; } this.#answer(n, body); this.#tidy(); this.emit('piece', n); this.#others();
  }
  #event(m) {
    if (!this.#mine.has(m.stream)) return; if (m.event === 'streamInfo') { this.info ??= { codecs: m.codecs, width: m.width, height: m.height, fps: m.fps }; this.#ready(); return; } const r = this.#run; if (r?.stream !== m.stream) return;
    if (m.event === 'streamEnd') { r.over = true; if (m.pieces < this.pieces) { this.real = m.pieces; for (const n of [...this.#waiting.keys()]) if (n >= this.real) this.#answer(n, null); } this.#others(); }
    else if (m.event === 'streamFailed') { this.#run = null; if (r.next > r.first && this.#tries++ < 2) this.#want(this.#at); else this.#fail(m.error); }
  }
  #ready() { if (this.info && this.#init) this.#begun.resolve(); }
  #fail(why) { if (this.error || this.#rests) return; this.error = why || 'The engine could not make this video for the TV.'; this.#rests = true; this.#begun.reject(new Error(this.error)); for (const n of [...this.#waiting.keys()]) this.#answer(n, null); this.emit('failed', this.error); }
  #answer(n, body) { const w = this.#waiting.get(n); this.#waiting.delete(n); if (w) for (const ok of w) ok(body); }
  /** A request from before a jump may still be waiting for a piece that is not on the way. */
  #others() { const l = [...this.#waiting.keys()], r = this.#run; if (l.length && !(r && !r.over && l.some((n) => n >= r.next && n <= r.next + LEAD))) this.#want(l[0]); }
  /** When there is too much, those farthest away go. */
  #tidy(most = KEEP) { if (this.#bytes <= most) return; const at = this.#at, far = [...this.#kept.keys()].filter((n) => n < at || n > at + LEAD).sort((a, b) => Math.abs(b - at) - Math.abs(a - at)); for (const n of far) { if (this.#bytes <= most) break; this.#bytes -= this.#kept.get(n).length; this.#kept.delete(n); } }
  /** [from, to] in seconds: what is finished around `t`. */
  span(t) { let a = Math.max(0, Math.floor(t / PIECE)); if (!this.#kept.has(a)) return null; let b = a; while (this.#kept.has(a - 1)) a--; while (this.#kept.has(b + 1)) b++; return [a * PIECE, Math.min(this.length, (b + 1) * PIECE)]; }
  /** Another one takes over: what is there can still be fetched, but nothing new is made. */
  rest() { this.#rests = true; this.#tidy(0); }
  stop() { this.#rests = true; for (const f of this.#off.splice(0)) f(); for (const n of [...this.#waiting.keys()]) this.#answer(n, null); this.#kept.clear(); this.#bytes = 0; this.#begun.reject(new Error('over')); this.removeAllListeners(); }

  // ---- giving them ----
  /** A file by its name: text or bytes; null if there is none. */
  async file(name, signal) {
    if (name === 'video.m3u8') return list(this.length, PIECE, this.pieces, (i) => `${i}.m4s`, ['#EXT-X-MAP:URI="init.mp4"']); let m;
    if (name === 'main.m3u8' || name === 'init.mp4') { await this.#begun.promise; return name === 'init.mp4' ? this.#init : this.#main(); }
    if ((m = /^(\d{1,6})\.m4s$/.exec(name))) return this.#get(+m[1], signal);
    if ((m = /^s(\d{1,3})(?:-(\d{1,6}))?\.(m3u8|vtt)$/.exec(name)) && this.texts[+m[1]]) {
      const n = Math.max(1, Math.ceil(this.length / SPOKEN)), id = this.texts[+m[1]].id; if (m[3] === 'm3u8') return m[2] ? null : list(this.length, SPOKEN, n, (i) => `s${m[1]}-${i}.vtt`); if (!m[2]) return vtt(await this.#lines(id, 0, this.length, signal));
      return +m[2] < n ? vtt(await this.#lines(id, +m[2] * SPOKEN, (+m[2] + 1) * SPOKEN, signal), true) : null;
    }
    return null;
  }
  #get(n, signal) { if (n >= (this.real ?? this.pieces) || this.error) return null; this.#want(n); const b = this.#kept.get(n); if (b) return b; return new Promise((ok) => { const l = this.#waiting.get(n) || new Set(); this.#waiting.set(n, l); l.add(ok); signal.addEventListener('abort', () => { l.delete(ok); if (!l.size && this.#waiting.get(n) === l) this.#waiting.delete(n); ok(null); }, { once: true }); }); }
  #main() {
    const i = this.info, rate = Math.round(Math.min(25e6, Math.max(4e6, i.width * i.height * i.fps * 0.35)));
    return ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS', ...(this.#from > 0 ? [`#EXT-X-START:TIME-OFFSET=${this.#from.toFixed(3)},PRECISE=YES`] : []),
      ...this.texts.map((t, k) => `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="${t.name}"${/^[a-z]{2,3}(-[a-z0-9-]+)?$/i.test(t.language || '') ? `,LANGUAGE="${t.language}"` : ''},DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,URI="s${k}.m3u8"`),
      `#EXT-X-STREAM-INF:BANDWIDTH=${rate},AVERAGE-BANDWIDTH=${Math.round(rate * 0.6)},CODECS="${i.codecs}",RESOLUTION=${i.width}x${i.height},FRAME-RATE=${i.fps.toFixed(3)},CLOSED-CAPTIONS=NONE${this.texts.length ? ',SUBTITLES="s"' : ''}`, 'video.m3u8', ''].join('\n');
  }
}

/** The server. Tells "asked" (what: list, piece or text) when the TV has asked for something. */
export class Station extends EventEmitter {
  #engine; #server = null; #token = randomBytes(16).toString('hex'); #shows = new Map(); #next = 1;
  constructor(engine) { super(); this.#engine = engine; }
  /** Listens at this address of this computer only. */
  async open(address) {
    const s = this.#server = createServer((q, a) => this.#serve(q, a).catch(() => a.destroy())); s.keepAliveTimeout = 75000; await new Promise((ok, no) => { s.once('error', no); s.listen(0, address, ok); }); s.on('error', () => {}); s.unref(); this.address = address; this.port = s.address().port;
  }
  /** A video for the TV (see Show). The one before gets nothing new. */
  show(v, how) { for (const s of this.#shows.values()) s.rest(); const s = new Show(this.#engine, v, how); s.id = String(this.#next++); this.#shows.set(s.id, s); return s; }
  url(show, name = 'main.m3u8') { return `http://${this.address}:${this.port}/${this.#token}/${show.id}/${name}`; }
  /** The TV shows this one now, or none: the others can go. */
  only(show) { for (const [id, s] of this.#shows) if (s !== show) { s.stop(); this.#shows.delete(id); } }
  close() { this.only(null); this.#engine.send('tvStop'); this.#server?.close(); this.#server?.closeAllConnections(); this.#server = null; this.removeAllListeners(); }

  async #serve(q, a) {
    const who = plain(q.socket.remoteAddress); if (!atHome(who)) { q.socket.destroy(); return; } const [, token = '', id, name = ''] = q.url.split('?')[0].split('/'), t = Buffer.from(token), own = Buffer.from(this.#token), show = t.length === own.length && timingSafeEqual(t, own) ? this.#shows.get(id) : null;
    if (!show || !/^(GET|HEAD|OPTIONS)$/.test(q.method)) { a.writeHead(404, OPEN).end(); return; } if (q.method === 'OPTIONS') { a.writeHead(204, OPEN).end(); return; }
    const ending = name.split('.').pop(), what = ending === 'vtt' || /^s\d+\.m3u8$/.test(name) ? 'text' : ending === 'm3u8' ? 'list' : 'piece'; if (who !== this.address || who.startsWith('127.')) { this.peer = who; show.asked[what]++; show.asked.last = Date.now(); this.emit('asked', what, show); }
    const gone = new AbortController(), late = setTimeout(() => gone.abort(), PATIENCE); a.on('close', () => gone.abort()); let body; try { body = await show.file(name, gone.signal); } catch { body = null; } clearTimeout(late); if (a.destroyed || a.writableEnded) return;
    if (body === null) { a.writeHead(gone.signal.aborted ? 503 : 404, OPEN).end(); return; } if (typeof body === 'string') body = Buffer.from(body);
    const m = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range || ''), from = m ? +m[1] : 0, to = m && m[2] ? Math.min(+m[2], body.length - 1) : body.length - 1; if (m && from > to) { a.writeHead(416, { ...OPEN, 'Content-Range': `bytes */${body.length}` }).end(); return; }
    a.writeHead(m ? 206 : 200, { ...OPEN, 'Content-Type': TYPES[ending], 'Content-Length': to - from + 1, 'Accept-Ranges': 'bytes', ...(m && { 'Content-Range': `bytes ${from}-${to}/${body.length}` }) }); a.end(q.method === 'HEAD' ? undefined : m ? body.subarray(from, to + 1) : body);
  }
}
