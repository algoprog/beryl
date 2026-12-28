// SPDX-License-Identifier: AGPL-3.0
// Chromecasts, and TVs with Google TV: finding them in the home network, and telling one what to show. They all have a player of Google's
// ("Default Media Receiver"): it fetches the video from this computer by itself (hls.js), and is steered with small messages.
import { randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { EventEmitter } from 'node:events';
import { connect } from 'node:tls';
import { addresses } from './hls.js';

// ---- finding them (mDNS) ----
const NAME = '_googlecast._tcp.local', GROUP = '224.0.0.251', PORT = 5353, ROUNDS = [0, 1000, 2000, 4000, 8000], REFUSED = /^(EHOSTUNREACH|ENETUNREACH|EPERM|EACCES|EHOSTDOWN)$/; // when it asks: pauses before each question
const QUESTION = (() => { const h = Buffer.alloc(12); h.writeUInt16BE(1, 4); return Buffer.concat([h, ...NAME.split('.').map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])), Buffer.from([0, 0, 12, 0x80, 1])]); })(); // who offers this service? The answer may come to us alone

/** An answer: { name → records }. Throws if it is not one. */
export function readAnswer(b) {
  if (b.length < 12 || !(b[2] & 0x80)) throw new Error('not an answer'); let i = 12; const records = [];
  const name = (at) => { const parts = []; let p = at, end = -1, hops = 0; while (true) { const n = b[p]; if (n === undefined) throw new Error('cut off'); if (n === 0) { p++; break; } if ((n & 0xc0) === 0xc0) { if (end < 0) end = p + 2; if (++hops > 20) throw new Error('goes round in circles'); p = b.readUInt16BE(p) & 0x3fff; continue; } if (n > 63 || p + 1 + n > b.length) throw new Error('cut off'); parts.push(b.toString('utf8', p + 1, p + 1 + n)); p += 1 + n; } return [parts.join('.'), end < 0 ? p : end, parts]; };
  for (let q = b.readUInt16BE(4); q > 0; q--) i = name(i)[1] + 4; const all = b.readUInt16BE(6) + b.readUInt16BE(8) + b.readUInt16BE(10);
  for (let k = 0; k < all; k++) {
    const [who, at, parts] = name(i), type = b.readUInt16BE(at), ttl = b.readUInt32BE(at + 4), size = b.readUInt16BE(at + 8), from = at + 10; i = from + size; if (i > b.length) throw new Error('cut off'); const r = { name: who.toLowerCase(), first: parts[0], type, ttl };
    if (type === 12) r.to = name(from)[0]; else if (type === 33) { r.port = b.readUInt16BE(from + 4); r.to = name(from + 6)[0].toLowerCase(); } else if (type === 1 && size === 4) r.address = [...b.subarray(from, i)].join('.');
    else if (type === 16) { r.text = {}; for (let p = from; p < i;) { const n = b[p], s = b.toString('utf8', p + 1, Math.min(i, p + 1 + n)), e = s.indexOf('='); if (e > 0) r.text[s.slice(0, e).toLowerCase()] = s.slice(e + 1); p += 1 + n; } } else continue; records.push(r);
  }
  return records;
}

/** Looks for them as long as it runs. Tells "change". `tvs`: [{ id, name, model, host, port }]; `rounds`: how often it has asked; `blocked`: the system does not let it. */
export class Search extends EventEmitter {
  #sockets = []; #found = new Map(); #timer; #over = false; #target;
  /** `target`: { host, port, from }: asks only there (for checks). */
  constructor(target) { super(); this.#target = target; this.rounds = 0; this.blocked = false; this.#round(); }
  get tvs() { return [...this.#found.values()].sort((a, b) => a.name.localeCompare(b.name)); }
  async #round() {
    if (!this.#found.size && this.rounds % 2 === 0) await this.#open(); if (this.#over) return; // a socket from before the person has allowed it stays refused
    const errors = await Promise.all(this.#sockets.filter((s) => s.asks).map((s) => new Promise((ok) => { s.send(QUESTION, this.#target?.port || PORT, this.#target?.host || GROUP, (e) => ok(e)); }))); if (this.#over) return; this.rounds++; this.blocked = errors.length > 0 && errors.every((e) => e && REFUSED.test(e.code)); this.emit('change'); this.#timer = setTimeout(() => this.#round(), ROUNDS[Math.min(this.rounds, ROUNDS.length - 1)]);
  }
  async #open() {
    this.#close(); const from = this.#target ? [this.#target.from] : (await addresses()).map((a) => a.address); if (this.#over) return; const make = (asks) => { const s = createSocket({ type: 'udp4', reuseAddr: !asks }); s.asks = asks; s.on('error', () => { this.#sockets = this.#sockets.filter((o) => o !== s); try { s.close(); } catch { /* closed already */ } }); s.on('message', (b, who) => this.#hear(b, who)); this.#sockets.push(s); return s; };
    await Promise.all([...from.map((address) => new Promise((ok) => { const s = make(true); s.once('error', ok); s.bind({ address, port: 0 }, () => { try { if (!this.#target) { s.setMulticastInterface(address); s.setMulticastTTL(255); } } catch { /* this one can not ask everybody */ } ok(); }); })),
      ...(this.#target ? [] : [new Promise((ok) => { const s = make(false); s.once('error', ok); s.bind({ port: PORT, address: process.platform === 'win32' ? undefined : GROUP, exclusive: false }, () => { for (const a of from) try { s.addMembership(GROUP, a); } catch { /* not here */ } ok(); }); })])]); // (some answer everybody, and not the one who asked)
  }
  #hear(b, who) {
    let all; try { all = readAnswer(b); } catch { return; } let news = false;
    for (const p of all) {
      if (p.type !== 12 || p.name !== NAME) continue; const n = p.to.toLowerCase(), old = [...this.#found.values()].find((t) => t.service === n); if (!p.ttl) { if (old) { this.#found.delete(old.id); news = true; } continue; }
      const srv = all.find((r) => r.type === 33 && r.name === n), text = all.find((r) => r.type === 16 && r.name === n)?.text; if (!srv || !text || !(Number(text.ca ?? 1) & 1)) continue; // a loudspeaker shows nothing
      const at = all.filter((r) => r.type === 1 && r.name === srv.to).map((r) => r.address), t = { id: text.id || n, service: n, name: (text.fn || p.to.replace(/\._googlecast.*$/i, '')).slice(0, 80), model: (text.md || '').slice(0, 60), host: at.includes(who.address) || !at.length ? who.address : at[0], port: srv.port }; if (JSON.stringify(old) !== JSON.stringify(t)) { this.#found.set(t.id, t); news = true; }
    }
    if (news && !this.#over) { this.blocked = false; this.emit('change'); }
  }
  #close() { for (const s of this.#sockets.splice(0)) try { s.close(); } catch { /* closed already */ } }
  stop() { this.#over = true; clearTimeout(this.#timer); this.#close(); this.removeAllListeners(); }
}

// ---- speaking to one: small messages (CASTV2), each a CastMessage of protocol buffers behind its length ----
const NS = 'urn:x-cast:com.google.cast.', HUB = 'receiver-0', PLAYER = 'CC1AD845', LONGEST = 1 << 20;
const varint = (n) => { const o = []; do { o.push((n & 127) | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n); return Buffer.from(o); };
const field = (k, s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([(k << 3) | 2]), varint(b.length), b]); };
export const pack = (from, to, ns, data) => { const b = Buffer.concat([Buffer.from([8, 0]), field(2, from), field(3, to), field(4, ns), Buffer.from([40, 0]), field(6, JSON.stringify(data))]), l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); };
export function unpack(b) {
  const f = {}; let i = 0; const num = () => { let n = 0, k = 1; for (let c = 128; c & 128; k *= 128) { c = b[i++]; if (c === undefined) throw new Error('cut off'); n += (c & 127) * k; } return n; };
  while (i < b.length) { const k = num(), kind = k & 7; if (kind === 0) f[k >> 3] = num(); else if (kind === 2) { const n = num(); f[k >> 3] = b.subarray(i, i + n); i += n; } else if (kind === 5) i += 4; else if (kind === 1) i += 8; else throw new Error('unknown'); }
  return { from: String(f[2] || ''), to: String(f[3] || ''), ns: String(f[4] || ''), text: f[5] ? '' /* bytes, not words */ : String(f[6] || '') };
}

const ANSWERS = 8000, WAKES = 25000 /* a TV that was off */, LOADS = 60000, QUIET = 16000 /* without a word from it: it is gone */;
export const trouble = (code, message) => Object.assign(new Error(message), { code });

/**
 * One of them, while it shows our video. Tells "status": { time, at, rate, phase: loading | playing | waiting | paused | ended, error }; "volume": { level, muted,
 * fixed }; "over": why it does not listen to us any more: "stopped" (somebody ended it there), "other" (it shows something else), "lost".
 */
export class Cast extends EventEmitter {
  #tv; #socket = null; #me = `sender-${randomInt(1e9)}`; #next = 1; #asked = new Map(); #timers = []; #heard = 0; #app = null; #media = null; #past = -1; #over = false; #seeking = null; #level = null; #back = false; #tracks = null; #active = null; #text = ''; #owed = false /* it has not been told yet which subtitles */; #telling = false; #told = 0; #length = 0; #coming = null; #left = false;
  constructor(tv) { super(); this.#tv = tv; this.volume = { level: 1, muted: false, fixed: true }; }
  /** The address of this computer in the network that the TV is in. */
  get address() { return this.#socket?.localAddress || ''; }

  async connect() {
    const s = connect({ host: this.#tv.host, port: this.#tv.port, rejectUnauthorized: false /* they sign for themselves */ }); let buffer = Buffer.alloc(0);
    await new Promise((ok, no) => { const late = setTimeout(() => { s.destroy(); no(trouble('silent', 'no answer')); }, 6000); s.once('secureConnect', () => { clearTimeout(late); ok(); }); s.once('error', (e) => { clearTimeout(late); no(trouble(REFUSED.test(e.code) && process.platform === 'darwin' ? 'blocked' : 'silent', e.message)); }); }); if (this.#over) { s.destroy(); throw trouble('over', 'over'); }
    s.on('error', () => {}); s.on('close', () => { if (this.#socket === s) this.#lost(); }); s.setNoDelay(true); this.#socket = s; this.#heard = Date.now();
    s.on('data', (d) => { this.#heard = Date.now(); buffer = buffer.length ? Buffer.concat([buffer, d]) : d; while (buffer.length >= 4) { const n = buffer.readUInt32BE(0); if (n > LONGEST) { s.destroy(); return; } if (buffer.length < 4 + n) break; const one = buffer.subarray(4, 4 + n); buffer = buffer.subarray(4 + n); try { this.#hear(unpack(one)); } catch { /* not for us */ } } });
    this.#send(HUB, 'tp.connection', { type: 'CONNECT', origin: {} }); for (const t of this.#timers.splice(0)) clearInterval(t); this.#timers.push(setInterval(() => { if (Date.now() - this.#heard > QUIET) s.destroy(); else this.#send(HUB, 'tp.heartbeat', { type: 'PING' }); }, 5000), setInterval(() => { if (this.#app && this.#media !== null) this.#ask(this.#app.transportId, 'media', { type: 'GET_STATUS' }).catch(() => {}); }, 4000));
  }
  #send(to, ns, data) { if (this.#socket?.writable) this.#socket.write(pack(this.#me, to, NS + ns, data)); }
  /** Resolves with the answer; rejects when it says no, or nothing. */
  #ask(to, ns, data, within = ANSWERS) { return new Promise((ok, no) => { const requestId = this.#next++, late = setTimeout(() => { this.#asked.delete(requestId); no(trouble('silent', `no answer to ${data.type}`)); }, within); this.#asked.set(requestId, { ok, no, late }); this.#send(to, ns, { ...data, requestId }); }); }
  #settle(m) { const w = this.#asked.get(m.requestId); if (!w || !m.requestId) return; clearTimeout(w.late); this.#asked.delete(m.requestId); if (/ERROR|FAILED|INVALID|CANCELLED/.test(m.type)) w.no(trouble('refused', `${m.type} ${m.reason || ''} ${m.detailedErrorCode ?? ''}`.trim())); else w.ok(m); }

  #hear({ from, to, ns, text }) {
    if (to !== '*' && to !== this.#me) return; const m = text ? JSON.parse(text) : {}; if (ns === `${NS}tp.heartbeat`) { if (m.type === 'PING') this.#send(from, 'tp.heartbeat', { type: 'PONG' }); return; }
    if (ns === `${NS}tp.connection`) { if (m.type === 'CLOSE' && this.#app && from === this.#app.transportId) this.#gone(); else if (m.type === 'CLOSE' && from === HUB) this.#socket?.destroy(); return; }
    if (ns === `${NS}receiver` && m.type === 'RECEIVER_STATUS') this.#device(m.status || {}); else if (ns === `${NS}media` && m.type === 'MEDIA_STATUS' && from === this.#app?.transportId) this.#shows(m); this.#settle(m);
  }
  #device({ applications: apps = [], volume: v }) {
    if (v) { const n = { level: v.level ?? this.volume.level, muted: v.muted ?? this.volume.muted, fixed: v.controlType === 'fixed' }; if (JSON.stringify(n) !== JSON.stringify(this.volume)) { this.volume = n; this.emit('volume', n); } }
    if (this.#app && !apps.some((a) => a.sessionId === this.#app.sessionId)) this.#gone(apps.some((a) => a.appId !== 'E8C28D3C' && !a.isIdleScreen) ? 'other' : 'stopped'); this.emit('device', apps);
  }
  #gone(why = 'stopped') { if (!this.#app || this.#over) return; this.#app = null; clearTimeout(this.leaving); this.leaving = setTimeout(() => this.#end(why), why === 'stopped' ? 300 : 0); } // what comes in its place is said a moment later
  #end(why) { if (this.#over) return; this.#over = true; this.#rest(); this.emit('over', why); }
  #rest() { for (const t of this.#timers.splice(0)) clearInterval(t); clearTimeout(this.leaving); for (const w of this.#asked.values()) { clearTimeout(w.late); w.no(trouble('over', 'over')); } this.#asked.clear(); }

  /** Its player comes up, in place of what is on the TV now. */
  async launch() {
    const there = (apps) => apps.find((a) => a.appId === PLAYER && a.transportId && (a.namespaces || []).some((n) => n.name === `${NS}media`)); let found; const seen = new Promise((ok) => { const look = (apps) => { const a = there(apps); if (a) { this.off('device', look); ok(a); } }; found = look; this.on('device', look); });
    this.#coming = this.#ask(HUB, 'receiver', { type: 'LAUNCH', appId: PLAYER }, WAKES).then((m) => there(m.status?.applications || []) || Promise.race([seen, new Promise((_, no) => { setTimeout(() => no(trouble('launch', 'its player did not come up')), 12000).unref(); })]));
    try { const a = await this.#coming; if (this.#over) throw trouble('over', 'over'); this.#app = a; this.#send(a.transportId, 'tp.connection', { type: 'CONNECT', origin: {} }); }
    catch (e) { throw e.code === 'refused' ? trouble('launch', e.message) : e; } finally { this.#coming = null; this.off('device', found); }
  }
  /** `text`: the name of the subtitles that are shown. It resolves when the TV has understood; that it can not play the video comes later, as a status. */
  async load({ url, from = 0, length, rate = 1, paused = false, text = '' }) {
    if (!this.#app) throw trouble('over', 'over'); if (this.#media !== null) this.#past = this.#media; this.#media = null; this.#seeking = null; this.#tracks = this.#active = null; this.#text = text; this.#owed = true; this.#length = length; this.#tell({ phase: 'loading', time: from, rate: 0 });
    const media = { contentId: url, contentUrl: url, contentType: 'application/x-mpegURL', streamType: 'BUFFERED', duration: length, hlsVideoSegmentFormat: 'fmp4', metadata: { metadataType: 0, title: 'Beryl' } };
    await this.#ask(this.#app.transportId, 'media', { type: 'LOAD', sessionId: this.#app.sessionId, media, autoplay: !paused, currentTime: from, playbackRate: Math.max(0.5, Math.min(2, rate)) /* it remembers the one before */ }, LOADS);
  }
  /** What the TV says about our video. */
  #shows({ status = [] }) {
    for (const s of status) {
      if (s.mediaSessionId === undefined || s.mediaSessionId <= this.#past) continue; this.#media = s.mediaSessionId; const loading = s.extendedStatus?.playerState === 'LOADING', state = s.playerState; if (s.media?.tracks) this.#tracks = s.media.tracks.filter((t) => t.type === 'TEXT'); if (s.activeTrackIds) this.#active = s.activeTrackIds; if (this.#owed && Date.now() - this.#told > 400) this.#texts();
      if (state === 'IDLE' && !loading) { if (s.idleReason === 'FINISHED') this.#tell({ phase: 'ended', time: this.#length, rate: 0 }); else if (s.idleReason === 'ERROR') this.#tell({ phase: 'ended', time: this.time, rate: 0, error: true }); else if (s.idleReason === 'CANCELLED') this.#end('stopped'); else if (s.idleReason === 'INTERRUPTED' && this.#past !== this.#media) this.#end('other'); continue; }
      const rate = state === 'PLAYING' ? s.playbackRate ?? 1 : 0; this.#tell({ phase: loading ? 'loading' : state === 'PLAYING' ? (rate > 0 ? 'playing' : 'waiting') : state === 'PAUSED' ? 'paused' : 'waiting', time: s.currentTime ?? 0, rate });
    }
  }
  #tell(s) { this.status = { ...s, at: Date.now() }; this.emit('status', this.status); }
  /** Where it is now. */
  get time() { const s = this.status; return s ? s.time + (s.rate * (Date.now() - s.at)) / 1000 : 0; }

  #order(type, more) { return this.#app && this.#media !== null ? this.#ask(this.#app.transportId, 'media', { type, mediaSessionId: this.#media, ...more }) : Promise.reject(trouble('over', 'nothing is shown')); }
  play() { return this.#order('PLAY'); }
  pause() { return this.#order('PAUSE'); }
  speed(playbackRate) { return this.#order('SET_PLAYBACK_RATE', { playbackRate }); }
  /** Subtitles by their name, or none. */
  async show(name) { this.#text = name || ''; this.#owed = true; await this.#texts(); }
  /** It is told also when there are to be none: it remembers the language from the video before. */
  async #texts() {
    if (this.#telling || !this.#tracks) return; this.#telling = true; this.#told = Date.now();
    try { while (this.#owed) { const t = this.#text && this.#tracks.find((o) => o.name === this.#text), ids = t ? [t.trackId] : []; this.#owed = false; if (String(ids) !== String(this.#active)) { await this.#order('EDIT_TRACKS_INFO', { activeTrackIds: ids }); this.#active = ids; } } } catch { this.#owed = true; /* with the next status */ } finally { this.#telling = false; }
  }
  /** Fetches the subtitles again: more of them are there now. */
  async renew() { if (this.#telling || !this.#active?.length) return; this.#telling = true; try { await this.#order('EDIT_TRACKS_INFO', { activeTrackIds: [] }); this.#active = []; } catch { /* then they stay as they are */ } finally { this.#telling = false; this.#owed = true; await this.#texts(); } }
  /** Only one at a time: it refuses a second one while it is busy with the first. */
  async seek(currentTime) { if (this.#seeking) { this.#seeking.next = currentTime; return; } const mine = this.#seeking = { next: currentTime }; try { while (this.#seeking === mine && mine.next !== undefined) { const to = mine.next; mine.next = undefined; await this.#order('SEEK', { currentTime: to }).catch(() => {}); } } finally { if (this.#seeking === mine) this.#seeking = null; } }
  /** While the person moves the knob only the newest one is sent. */
  loud(v) { this.volume = { ...this.volume, ...v }; if (this.#level) { Object.assign(this.#level, v); return; } const send = () => { const l = this.#level; if (!l || !Object.keys(l).length) { this.#level = null; return; } this.#level = {}; this.#send(HUB, 'receiver', { type: 'SET_VOLUME', volume: l, requestId: this.#next++ }); setTimeout(send, 120); }; this.#level = { ...v }; send(); }

  /** The connection broke. The TV goes on by itself: we look whether it still shows our video. */
  async #lost() {
    this.#socket = null; for (const t of this.#timers.splice(0)) clearInterval(t); for (const w of this.#asked.values()) { clearTimeout(w.late); w.no(trouble('over', 'the connection broke')); } this.#asked.clear(); if (this.#over || this.#back) return; if (!this.#app) { this.#end('lost'); return; } this.#back = true; const app = this.#app;
    for (const pause of [200, 1000, 2000, 4000, 6000]) {
      await new Promise((ok) => { setTimeout(ok, pause); }); if (this.#over) return; try { await this.connect(); } catch { continue; } if (this.#over) return; let m; try { m = await this.#ask(HUB, 'receiver', { type: 'GET_STATUS' }); } catch { this.#socket?.destroy(); continue; }
      this.#back = false; if (!(m.status?.applications || []).some((a) => a.sessionId === app.sessionId)) return; this.#send(app.transportId, 'tp.connection', { type: 'CONNECT', origin: {} }); this.#ask(app.transportId, 'media', { type: 'GET_STATUS' }).catch(() => {}); return; // (if it is not there, #device has said so)
    }
    this.#back = false; this.#end('lost');
  }
  /** The TV stops showing it, and its player closes, also when that is only just coming up. */
  async stop() {
    if (this.#left) return; this.#left = this.#over = true; const s = this.#socket, soon = (ms) => new Promise((ok) => { setTimeout(ok, ms).unref(); }), app = this.#app || (this.#coming && await Promise.race([this.#coming.catch(() => null), soon(8000)])); this.#app = null;
    if (app && s?.writable) { await Promise.race([this.#ask(HUB, 'receiver', { type: 'STOP', sessionId: app.sessionId }, 1500).catch(() => {}), new Promise((ok) => { s.once('close', ok); })]); this.#send(HUB, 'tp.connection', { type: 'CLOSE' }); }
    this.#rest(); this.removeAllListeners(); this.#socket = null; s?.end(); setTimeout(() => s?.destroy(), 300).unref();
  }
}
