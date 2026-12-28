// SPDX-License-Identifier: AGPL-3.0
// What a TV fetches while it shows a video of Beryl: lists and small pieces (HLS), from this computer, over the home network. The engine makes
// the pieces shortly before they are needed, in up to three ways (engine/src/tv.h): the TV takes the best one that it can show. Nothing listens
// here unless a TV is in use. The addresses contain a long random word that only this TV is told, and no name of a file; only devices in the
// home network get an answer; and all of it is gone with the TV.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';

export const PIECE = 2, LEAD = 5; // seconds of a piece, and how many of them the engine makes in advance (tv.h)
const KEEP = 240e6, SPOKEN = 10, PATIENCE = 30000, STREAMS = 2.1e9; // bytes of pieces that stay in memory; seconds of a piece of subtitles; how long a request may wait; our numbers for the engine begin here (those of the window are smaller)
const HURRY = 250, NOTHING = Buffer.from([0, 0, 0, 8, 102, 114, 101, 101]); // Apple's player waits for a piece for a second, and then takes a lesser picture. So that it knows that the piece is on its way, it gets something every so many milliseconds that means nothing: an empty "free" box
const TYPES = { m3u8: 'application/vnd.apple.mpegurl', mp4: 'video/mp4', m4s: 'video/mp4', vtt: 'text/vtt; charset=utf-8' };
const NAME = /^(high|large|plain)(?:-(\d{1,6}))?\.(m3u8|mp4|m4s)$/; // of a list, of what comes before the first piece, and of a piece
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
 * One video for the TV, with everything that is switched on. `v`: what the engine is to make: { path, zero, length, restore, upscale, better, … }
 * (engine/src/server.cpp, tv). `from`: where the TV begins, in seconds. `way`: the one it took before, which it will probably take again. `texts`: the
 * subtitles there are, [{ id, name, language }], and `lines(id, from, to, signal)` gives them: [[from, to, text, place]]. Tells "failed": why there is
 * nothing to see; "pace": how many seconds of the video are made in one.
 */
export class Show extends EventEmitter {
  #engine; #v; #lines; #from; #wish; #ways = null /* name → { name, codecs, width, height, fps, range, init, kept: piece → bytes, waiting: piece → those who want it; -1 is what comes before the first one } */; #now = null /* the way of what was asked for last */; #bytes = 0; #run = null; #mine = new Map() /* our numbers for the engine → what it makes */; #off = []; #at; #tries = 0; #begun = Promise.withResolvers(); #rests = false;
  constructor(engine, v, { from = 0, way = '', texts = [], lines } = {}) {
    super(); this.#engine = engine; this.#v = v; this.#lines = lines; this.#from = from; this.#wish = way; this.length = v.length; this.pieces = Math.max(1, Math.ceil((v.length - 0.1) / PIECE)); this.#at = Math.max(0, Math.min(this.pieces - 1, Math.floor(from / PIECE)));
    const names = new Set(), named = (n = 'Subtitles', k = 2) => { let t = String(n).replace(/["\\\r\n]/g, ' ').trim(); const one = t; while (names.has(t)) t = `${one} ${k++}`; names.add(t); return t; }; this.texts = texts.map((t) => ({ ...t, name: named(t.name) })); // (no two may have the same name)
    this.error = ''; this.asked = { list: 0, piece: 0, text: 0, last: 0 }; /* by the TV */ this.taken = null; /* the way of the piece that it has asked for last */ this.#begun.promise.catch(() => {});
    const on = (name, fn) => { engine.on(name, fn); this.#off.push(() => engine.off(name, fn)); }; on('piece', (b) => this.#piece(b)); on('event', (m) => this.#event(m)); on('crash', () => { this.#run = null; });
    on('state', (s) => { if (s.phase === 'failed') this.#fail(s.error); else if (!this.#run && engine.proc) this.#want(this.#now, this.#at); }); this.#want(null, this.#at);
  }
  /** What is made: { name, codecs, width, height, fps, range }; null until that is known. */
  get info() { return this.#now; }
  /** Whether there is a better way than "plain", which every TV can play; what that one is; and what the TV has taken. */
  get better() { return !!this.#ways && this.#ways.size > 1; }
  get plain() { return this.#ways?.get('plain'); }
  get shown() { return this.#ways?.get(this.taken); }
  /** Where the video ends really, if that is earlier than it says. */
  get end() { return this.real === undefined ? this.length : Math.min(this.length, this.real * PIECE); }

  // ---- making the pieces ----
  /** The TV wants piece `n` made in this way, and then those after it. */
  #want(way, n) {
    if (this.#rests) return; this.#at = n; this.#now = way; const kept = way?.kept, end = Math.min(this.real ?? this.pieces, n + LEAD + 1); let i = n; while (i < end && kept?.has(i)) i++;
    if (i < end && !this.#coming(way, i)) this.#begin(way, i); else if (this.#run?.way === way) this.#engine.send('tvWant', { piece: n });
  }
  /** Whether a piece is on its way. One that comes after some that nobody waits for is there sooner when the engine begins with it. */
  #coming(way, n) { const r = this.#run; return !!r && !r.over && r.way === way && n >= r.next && (n <= r.next + 1 || (n <= r.next + LEAD && !!way && [...way.waiting.keys()].some((k) => k >= r.next && k < n))); }
  #begin(way, first) { if (!this.#engine.proc) { this.#run = null; return; } const stream = STREAMS + (streams++ % 4e7); this.#run = { stream, way, first, next: first, over: false }; this.#mine.set(stream, this.#run); this.#engine.send('tv', { ...this.#v, way: way?.name || this.#wish, stream, first, pieces: this.pieces }); }
  #piece(b) {
    const v = new DataView(b), r = this.#mine.get(v.getUint32(0, true)), n = v.getInt32(4, true), way = r?.way; if (!way) return; const body = Buffer.from(b, 8); if (n < 0) { way.init ??= body; this.#answer(way, -1, way.init); return; }
    this.#bytes += body.length - (way.kept.get(n)?.length || 0); way.kept.set(n, body); if (this.#run === r) { r.next = n + 1; this.#tries = 0; } this.#answer(way, n, body); this.#tidy(); this.emit('piece', n); this.#others();
  }
  #event(m) {
    const r = this.#mine.get(m.stream); if (!r) return; if (m.event === 'streamInfo') { this.#ways ??= new Map(m.ways.map((w) => [w.name, { ...w, init: null, kept: new Map(), waiting: new Map() }])); r.way ??= this.#ways.get(m.way); this.#now ??= r.way; this.#begun.resolve(); return; } if (this.#run !== r) return;
    if (m.event === 'streamPace') this.emit('pace', m.pace); else if (m.event === 'streamEnd') { r.over = true; if (m.pieces < this.pieces) { this.real = m.pieces; for (const [way, n] of this.#waits()) if (n >= this.real) this.#answer(way, n, null); } this.#others(); }
    else if (m.event === 'streamFailed') { this.#run = null; if (r.next > r.first && this.#tries++ < 2) this.#want(this.#now, this.#at); else this.#fail(m.error); }
  }
  #waits() { return [...(this.#ways?.values() || [])].flatMap((way) => [...way.waiting.keys()].map((n) => [way, n])); }
  #fail(why) { if (this.error || this.#rests) return; this.error = why || 'The engine could not make this video for the TV.'; this.#rests = true; this.#begun.reject(new Error(this.error)); for (const [way, n] of this.#waits()) this.#answer(way, n, null); this.emit('failed', this.error); }
  #answer(way, n, body) { const w = way.waiting.get(n); way.waiting.delete(n); if (w) for (const ok of w) ok(body); }
  /** A request from before a jump, or for another way, may still be waiting for a piece that is not on its way. */
  #others() { const l = this.#waits(); if (!this.#rests && l.length && !l.some(([way, n]) => this.#coming(way, n))) this.#want(l[0][0], l[0][1] < 0 ? this.#at : l[0][1]); }
  /** When there is too much, the other ways go, and then what is farthest away. */
  #tidy(most = KEEP) {
    if (this.#bytes <= most || !this.#ways) return; const at = this.#at, all = [...this.#ways.values()].flatMap((way) => [...way.kept.keys()].filter((n) => way !== this.#now || n < at || n > at + LEAD).map((n) => [way, n, way === this.#now ? Math.abs(n - at) : Infinity])).sort((a, b) => (a[2] === b[2] ? 0 : b[2] - a[2]));
    for (const [way, n] of all) { if (this.#bytes <= most) break; this.#bytes -= way.kept.get(n).length; way.kept.delete(n); }
  }
  /** [from, to] in seconds: what is finished around `t`. */
  span(t) { const kept = this.#now?.kept; let a = Math.max(0, Math.floor(t / PIECE)); if (!kept?.has(a)) return null; let b = a; while (kept.has(a - 1)) a--; while (kept.has(b + 1)) b++; return [a * PIECE, Math.min(this.length, (b + 1) * PIECE)]; }
  /** Another one takes over: what is there can still be fetched, but nothing new is made. */
  rest() { this.#rests = true; this.#tidy(0); }
  stop() { this.#rests = true; for (const f of this.#off.splice(0)) f(); for (const [way, n] of this.#waits()) this.#answer(way, n, null); this.#ways = null; this.#bytes = 0; this.#begun.reject(new Error('over')); this.removeAllListeners(); }

  // ---- giving them ----
  /** A file by its name: text or bytes; null if there is none. */
  async file(name, signal) {
    let m; if (name === 'main.m3u8') { await this.#begun.promise; return this.#main(); }
    if ((m = NAME.exec(name))) { const way = this.#ways?.get(m[1]), n = m[2] === undefined ? -1 : +m[2]; if (!way || (m[3] === 'm4s') !== n >= 0) return null; return m[3] === 'm3u8' ? list(this.length, PIECE, this.pieces, (i) => `${m[1]}-${i}.m4s`, [`#EXT-X-MAP:URI="${m[1]}.mp4"`]) : this.#get(way, n, signal); }
    if ((m = /^s(\d{1,3})(?:-(\d{1,6}))?\.(m3u8|vtt)$/.exec(name)) && this.texts[+m[1]]) {
      const n = Math.max(1, Math.ceil(this.length / SPOKEN)), id = this.texts[+m[1]].id; if (m[3] === 'm3u8') return m[2] ? null : list(this.length, SPOKEN, n, (i) => `s${m[1]}-${i}.vtt`); if (!m[2]) return vtt(await this.#lines(id, 0, this.length, signal));
      return +m[2] < n ? vtt(await this.#lines(id, +m[2] * SPOKEN, (+m[2] + 1) * SPOKEN, signal), true) : null;
    }
    return null;
  }
  #get(way, n, signal) {
    if (n >= (this.real ?? this.pieces) || this.error) return null; if (n >= 0) this.#want(way, n); else if (!way.init && this.#run?.way !== way) this.#want(way, this.#at); const b = n < 0 ? way.init : way.kept.get(n); if (b) return b;
    return new Promise((ok) => { const l = way.waiting.get(n) || new Set(); way.waiting.set(n, l); l.add(ok); signal.addEventListener('abort', () => { l.delete(ok); if (!l.size && way.waiting.get(n) === l) { way.waiting.delete(n); this.#others(); } ok(null); }, { once: true }); });
  }
  /** The best way comes first. All say that they need the same: which one a TV takes is to depend on what it can show, and not on how quickly the first pieces came. */
  #main() {
    const all = [...this.#ways.values()], rate = Math.round(Math.max(...all.map((w) => Math.min(w.name === 'plain' ? 25e6 : 45e6, Math.max(4e6, w.width * w.height * w.fps * 0.35)))));
    return ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS', ...(this.#from > 0 ? [`#EXT-X-START:TIME-OFFSET=${this.#from.toFixed(3)},PRECISE=YES`] : []),
      ...this.texts.map((t, k) => `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="${t.name}"${/^[a-z]{2,3}(-[a-z0-9-]+)?$/i.test(t.language || '') ? `,LANGUAGE="${t.language}"` : ''},DEFAULT=NO,AUTOSELECT=NO,FORCED=NO,URI="s${k}.m3u8"`),
      ...all.flatMap((w, i) => [`#EXT-X-STREAM-INF:BANDWIDTH=${rate},AVERAGE-BANDWIDTH=${Math.round(rate * 0.6)},SCORE=${all.length - i},CODECS="${w.codecs}",RESOLUTION=${w.width}x${w.height},FRAME-RATE=${w.fps.toFixed(3)},VIDEO-RANGE=${w.range},CLOSED-CAPTIONS=NONE${this.texts.length ? ',SUBTITLES="s"' : ''}`, `${w.name}.m3u8`]), ''].join('\n');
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
    const ending = name.split('.').pop(), what = ending === 'vtt' || /^s\d+\.m3u8$/.test(name) ? 'text' : ending === 'm3u8' ? 'list' : 'piece'; if (who !== this.address || who.startsWith('127.')) { this.peer = who; show.asked[what]++; show.asked.last = Date.now(); const m = NAME.exec(name); if (m?.[2]) show.taken = m[1]; this.emit('asked', what, show); }
    const gone = new AbortController(), late = setTimeout(() => gone.abort(), PATIENCE), soon = ending === 'm4s' && q.method === 'GET' && !q.headers.range && /^AppleCoreMedia/.test(q.headers['user-agent'] || '') && setInterval(() => { if (!a.headersSent) a.writeHead(200, { ...OPEN, 'Content-Type': TYPES[ending] }); a.write(NOTHING); }, HURRY); a.on('close', () => { gone.abort(); clearInterval(soon); }); let body; try { body = await show.file(name, gone.signal); } catch { body = null; } clearTimeout(late); clearInterval(soon); if (a.destroyed || a.writableEnded) return;
    if (a.headersSent) { if (body === null) a.destroy(); else a.end(body); return; } if (body === null) { a.writeHead(gone.signal.aborted ? 503 : 404, OPEN).end(); return; } if (typeof body === 'string') body = Buffer.from(body);
    const m = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range || ''), from = m ? +m[1] : 0, to = m && m[2] ? Math.min(+m[2], body.length - 1) : body.length - 1; if (m && from > to) { a.writeHead(416, { ...OPEN, 'Content-Range': `bytes */${body.length}` }).end(); return; }
    a.writeHead(m ? 206 : 200, { ...OPEN, 'Content-Type': TYPES[ending], 'Content-Length': to - from + 1, 'Accept-Ranges': 'bytes', ...(m && { 'Content-Range': `bytes ${from}-${to}/${body.length}` }) }); a.end(q.method === 'HEAD' ? undefined : m ? body.subarray(from, to + 1) : body);
  }
}
