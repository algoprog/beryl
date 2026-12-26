// SPDX-License-Identifier: AGPL-3.0
// The link to the extension for Chrome (see extension/). A WebSocket that only this computer can reach (127.0.0.1) and that only
// answers the extension: a browser always says who is asking, and pages can not pretend to be it. Every message, both ways, is
// binary:  u32 length of the JSON | JSON | bytes.
// Web video goes to an engine of its own, which can neither reach the network nor the person's files. It runs while a page needs it.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import path from 'node:path';

export const EXTENSION = 'ghajapkflajhhchnpgcdmphdonneejcc';
const PORTS = [47815, 47816, 47817], MOST = 128 << 20;

/** One connection: as much of RFC 6455 as a browser needs. */
class Socket extends EventEmitter {
  constructor(s) {
    super(); this.s = s; this.head = Buffer.alloc(14); this.have = 0; this.body = null; this.parts = []; this.size = 0; this.sources = new Set(); s.setNoDelay(true); s.on('data', (d) => { try { this.#take(d); } catch { s.destroy(); } }); s.on('error', () => {}); s.on('close', () => this.emit('close'));
  }
  #take(d) {
    let i = 0; while (i < d.length) {
      if (!this.body) { // the frame's head: 2 bytes, up to 8 for the length, 4 for the mask
        this.head[this.have++] = d[i++]; if (this.have < 2) continue; const n = this.head[1] & 127, all = 6 + (n === 126 ? 2 : n === 127 ? 8 : 0); if (!(this.head[1] & 128)) throw new Error('not masked'); if (this.have < all) continue;
        const size = n < 126 ? n : n === 126 ? this.head.readUInt16BE(2) : Number(this.head.readBigUInt64BE(2)); if (size + this.size > MOST) throw new Error('too large'); this.mask = Buffer.from(this.head.subarray(all - 4, all)); this.op = this.head[0]; this.have = 0; this.fill = 0; this.body = Buffer.allocUnsafeSlow(size); if (size) continue;
      }
      const k = Math.min(this.body.length - this.fill, d.length - i); d.copy(this.body, this.fill, i, i + k); this.fill += k; i += k; if (this.fill === this.body.length) this.#frame();
    }
  }
  #frame() {
    const b = this.body, m = this.mask, op = this.op & 15; this.body = null; const w = new Uint32Array(b.buffer, 0, b.length >> 2), k = m.readUInt32LE(0); for (let i = 0; i < w.length; i++) w[i] ^= k; for (let i = w.length * 4; i < b.length; i++) b[i] ^= m[i & 3];
    if (op === 8) { this.s.end(Buffer.from([0x88, 0])); return; } if (op === 9) { this.#write(10, [b]); return; } if (op > 2) return;
    this.parts.push(b); this.size += b.length; if (!(this.op & 128)) return; const all = this.parts.length === 1 ? b : Buffer.concat(this.parts); this.parts = []; this.size = 0; const n = all.readUInt32LE(0); this.emit('message', JSON.parse(all.toString('utf8', 4, 4 + n)), all.subarray(4 + n));
  }
  #write(op, list) { const n = list.reduce((a, b) => a + b.length, 0), h = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10); h[0] = 128 | op; if (n < 126) h[1] = n; else if (n < 65536) { h[1] = 126; h.writeUInt16BE(n, 2); } else { h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); } this.s.cork(); this.s.write(h); for (const b of list) this.s.write(b); this.s.uncork(); }
  send(m, bytes) { if (this.s.destroyed) return; const j = Buffer.from(JSON.stringify(m)), h = Buffer.alloc(4); h.writeUInt32LE(j.length); this.#write(2, bytes ? [h, j, bytes] : [h, j]); }
}

export class Link extends EventEmitter {
  /** `engine`: its own one. `settings()`: what is switched on now. Emits 'set' (a switch was changed in the browser), 'watch' (a video of a page is to be opened here: { video, time, unkept }), 'act' (for a download: { id, what }), 'people' (the extension came or went) and 'busy' (whether a video is being improved). */
  constructor(engine, settings) {
    super(); this.engine = engine; this.settings = settings; this.sockets = new Set(); this.streams = new Map() /* number -> { socket, place, source, area, paused, loud, began } */; this.waiting = new Set() /* sockets whose video had to give way to another */; this.loose = new Map() /* videos whose page lost its connection: name -> timer */; this.takes = 0 /* seconds until the first picture of a stream was there, lately */; this.extension = ''; this.seen = false;
    engine.on('event', (m) => { if (m.stream) this.streams.get(m.stream)?.socket.send(m); else if (m.source) { for (const s of this.sockets) if (m.event === 'want' ? s.sources.has(m.source) : [...this.streams.values()].some((x) => x.socket === s && x.source === m.source)) s.send(m); } });
    engine.on('media', (b) => { const x = this.streams.get(new DataView(b).getUint32(0, true)); if (!x) return; if (x.began) { this.#took((Date.now() - x.began) / 1000); x.began = 0; } x.socket.send({ event: 'media' }, Buffer.from(b)); });
    engine.on('crash', () => { this.streams.clear(); for (const t of this.loose.values()) clearTimeout(t); this.loose.clear(); for (const s of this.sockets) if (s.sources.size) { s.sources.clear(); s.send({ event: 'lost' }); } this.#rest(); });
    engine.on('state', (e) => { if (e.phase === 'ready') { this.#free(); const { upscale, smooth } = this.settings(); if (upscale || smooth) engine.send('warm', { upscale, smooth }); } if (e.phase === 'failed') for (const [id, x] of this.streams) x.socket.send({ event: 'streamFailed', stream: id, error: e.error }); });
  }
  state() { const { browser, restore, upscale, smooth } = this.settings(); return { event: 'state', on: browser, restore, upscale, smooth, extension: this.extension, takes: this.takes }; }
  /** Says what is switched on now. */
  tell() { const m = this.state(); for (const s of this.sockets) s.send(m); }
  /** How far the downloads are, for those who want to know. */
  downloads(list, to = this.sockets) { const m = { event: 'downloads', list: list.map((d) => ({ id: d.id, name: d.name, label: d.label, state: d.state, done: d.done, left: d.left, speed: d.speed, joining: !!d.joining, error: d.error, file: d.output ? path.basename(d.output) : '' })) }; for (const s of to) if (s.follows) s.send(m); }

  start() {
    if (this.server) return; const s = this.server = http.createServer((_q, r) => { r.statusCode = 404; r.end(); }); let n = 0; s.on('error', () => { if (++n < PORTS.length) s.listen(PORTS[n], '127.0.0.1'); }); s.listen(PORTS[0], '127.0.0.1');
    s.on('upgrade', (q, c) => {
      const key = q.headers['sec-websocket-key']; c.on('error', () => {}); if (q.headers.origin !== `chrome-extension://${EXTENSION}` || !/^127\.0\.0\.1:\d+$/.test(q.headers.host || '') || !key) { c.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
      c.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')}\r\n\r\n`); this.#welcome(new Socket(c));
    });
  }
  stop() { for (const s of this.sockets) s.s.destroy(); this.server?.close(); this.server = null; this.engine.stop(); }

  #wake() { clearTimeout(this.idle); this.idle = 0; if (['off', 'failed'].includes(this.engine.state.phase)) this.engine.start(this.settings().detector); }
  /** The engine goes when no page has had a video for five minutes. */
  #rest() { const busy = this.streams.size > 0; if (busy !== this.busy) this.emit('busy', this.busy = busy); if (busy || this.loose.size || [...this.sockets].some((s) => s.sources.size)) return; this.idle ||= setTimeout(() => { this.idle = 0; this.engine.stop(); }, 300000).unref(); }
  /** Ends a stream; `why`: tells the page. One that had to wait may go on now. */
  #end(id, why) { const x = this.streams.get(id); if (!x) return; this.streams.delete(id); if (why) x.socket.send({ event: 'streamFailed', stream: id, ...why }); else { this.engine.send('streamStop', { place: x.place }); this.#free(); } this.#rest(); }
  /** Those that had to wait may ask again; `playing`: only those that play, because the one before them has paused. */
  #free(playing = false) { for (const w of this.waiting) w.send({ event: 'free', playing }); if (!playing) this.waiting.clear(); }
  #took(s) { const old = this.takes || Math.min(s, 1.5); this.takes = Math.round(100 * (old + (s - old) * (s < old ? 0.7 : 0.3))) / 100; } // the first after a while takes longer than the next ones will
  /** Whether video `a` has the better claim: it plays, one can hear it, it is clearly larger. */
  #before(a, b) { return a.paused !== b.paused ? b.paused : a.loud !== b.loud ? a.loud : a.area > b.area * 1.2; }

  /** Video `id` now comes over this connection. */
  #take(s, id) { clearTimeout(this.loose.get(id)); this.loose.delete(id); s.sources.add(id); }

  #welcome(s) {
    this.sockets.add(s); s.send(this.state()); this.seen = true; this.emit('people');
    s.on('close', () => { this.sockets.delete(s); this.waiting.delete(s); for (const id of s.sources) this.loose.set(id, setTimeout(() => { this.loose.delete(id); this.engine.send('feed', { source: id, op: 'drop' }); this.#rest(); }, 15000)); /* some pages throw the frame away it came through, and there is another at once */ s.sources.clear(); for (const [id, x] of this.streams) if (x.socket === s) this.#end(id); this.#rest(); });
    s.on('message', (m, bytes) => {
      const { op } = m, id = String(m.source || ''), place = 'web:' + String(m.place || '');
      if (op === 'set') this.emit('set', m); else if (op === 'look') { s.looks?.abort(); const c = s.looks = new AbortController(); s.once('close', () => c.abort()); this.online.onPage(m, c.signal).then((a) => { if (!c.signal.aborted) s.send({ ...a, event: 'found', ask: m.ask }); }); }
      else if (op === 'follow') { s.follows = true; this.downloads(this.online.downloads.list, [s]); } else if (op === 'download') { let a = {}; try { a = { id: this.online.downloads.add(String(m.id), String(m.quality)).id }; } catch (e) { a = { error: e.message }; } s.send({ ...a, event: 'taken', ask: m.ask }); }
      else if (op === 'watch') { let video = null; try { video = this.online.look.about(String(m.id)); } catch (e) { s.send({ event: 'taken', ask: m.ask, error: e.message }); return; } s.send({ event: 'watching', ask: m.ask }); this.emit('watch', { video, time: Math.max(0, +m.time || 0), unkept: !!m.unkept }); }
      else if (op === 'act' && /^d\d+$/.test(m.id)) this.emit('act', { id: m.id, what: String(m.what) }); else if (op === 'playhead') { this.engine.send('playhead', { place, time: +m.time || 0 }); for (const x of this.streams.values()) if (x.socket === s && x.place === place) { const rests = !!m.paused && !x.paused; x.paused = !!m.paused; x.loud = !!m.loud; if (rests) this.#free(true); } }
      else if (op === 'wake') { const { browser, restore, upscale, smooth } = this.settings(); if (browser && (restore || upscale || smooth)) { this.#wake(); this.#rest(); } }
      else if (op === 'keep' && id) { if (this.loose.has(id) || [...this.sockets].some((o) => o.sources.has(id))) this.#take(s, id); else s.send({ event: 'lost' }); }
      else if (op === 'streamStop') { for (const [k, x] of this.streams) if (x.socket === s && x.place === place) this.#end(k); }
      else if (['append', 'restart', 'remove', 'end', 'file', 'data', 'drop'].includes(op) && id) {
        if (op === 'drop') { if (!s.sources.delete(id)) return; } else { this.#take(s, id); this.#wake(); }
        this.engine.send('feed', { op, source: id, offset: +m.offset || 0, from: +m.from || 0, to: Number.isFinite(m.to) ? m.to : 1e15, size: +m.size || 0, until: +m.until || 0, at: +m.at || 0 }, bytes?.length ? bytes : undefined); this.#rest();
      }
      else if (op === 'stream' && id && this.settings().browser) { // one video at a time
        const { restore, upscale, smooth } = this.settings(), stream = m.stream >>> 0, mine = { socket: s, place, source: id, area: +m.area || 1, paused: !!m.paused, loud: !!m.loud, began: Date.now() }; this.waiting.delete(s);
        for (const [k, x] of this.streams) if (x.socket === s && x.place === place) this.streams.delete(k); else if (this.#before(x, mine)) { this.waiting.add(s); s.send({ event: 'streamFailed', stream, busy: true, error: 'Another video is being improved.' }); return; } else { this.engine.send('streamStop', { place: x.place }); this.waiting.add(x.socket); this.#end(k, { busy: true, error: 'Another video is being improved.' }); }
        this.#wake(); if (this.engine.state.phase !== 'ready') { this.waiting.add(s); s.send({ event: 'streamFailed', stream, busy: true, soon: true, error: '' }); return; } // where the video is by then, the page knows best
        this.streams.set(stream, mine); this.#rest();
        this.engine.request('stream', { path: 'feed:' + id, place, stream, time: +m.time || 0, exact: !!m.exact, hevc: m.hevc !== false, finished: true, sound: false, restore, upscale, smooth: smooth && !m.less, width: m.width | 0, height: m.height | 0, ahead: 14, reach: 60, reserve: 2000 }).catch((e) => this.#end(stream, { error: e.message }));
      }
    });
  }
}
