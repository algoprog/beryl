// SPDX-License-Identifier: AGPL-3.0
// A phone as the remote. Beryl gives out a small page (phone/) in the home network, so the phone needs nothing but its browser. A code on the
// screen, scanned once, tells it where that page is, and a key of its own. The key is in the part of an address that browsers keep to themselves, and
// all that the two say to each other is locked with it (phone/lock.js). Nothing listens here unless a phone is known or a code is on the screen.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import path from 'node:path';
import { keysFor, lock, toBytes, toText, unlock } from '../phone/lock.js';
import { addresses, atHome } from './hls.js';

const PORT = 47110, MOST = 8000, VISITS = 40, BEAT = 8000, AGAIN = 4000, FULL = 3e6; // where phones look for it; bytes that one may say at once; how many may come at a time; milliseconds between two signs of life, and until it tries once more to listen; bytes that wait for a phone that is asleep
const PAGES = { '/': ['index.html', 'text/html'], '/remote.js': ['remote.js', 'text/javascript'], '/lock.js': ['lock.js', 'text/javascript'], '/remote.css': ['remote.css', 'text/css'], '/icon.png': ['icon.png', 'image/png'] }, folder = path.join(import.meta.dirname, '..', 'phone');
/** The name of this computer in the home network: it stays when the address changes. */
const named = new Promise((ok) => { const plain = () => ok(hostname().split('.')[0]); if (process.platform !== 'darwin') plain(); else execFile('/usr/sbin/scutil', ['--get', 'LocalHostName'], (e, out) => { if (e || !out.trim()) plain(); else ok(out.trim()); }); });

export class Phones extends EventEmitter {
  #kept; #only; #server = null; #turn = Promise.resolve(); #later = 0; #fresh = null /* the phone that the code on the screen is for */; #visits = new Map(); #state = { view: 'wait' }; #since = 0; #beats = 0; #me = toText(randomBytes(9)); #name = '';
  /**
   * `kept`: { get, set } of { port, known: [{ id, key, name }] }. `only`: this address instead of the home network, for checks. Tells "change": a phone
   * has come or gone, with its id when it was just let in; "do": what one wants, with a way to answer it, and its visit.
   */
  constructor({ kept, only = '' }) { super(); this.#kept = kept; this.#only = only; }
  get #known() { return this.#kept.get().known; }
  #keep(p) { this.#kept.set({ ...this.#kept.get(), ...p }); }
  get #there() { return [...this.#visits.values()].filter((v) => v.out); }
  /** The phones that were let in, and whether each is there now. One that has read several codes has several keys, and any of them can be the one on its home screen. `of`: the first of them. */
  get list() { const here = new Set(this.#there.map((v) => v.id)), all = new Map(); for (const { id, of = id, name } of this.#known) { const x = all.get(of) || { id: of, name, here: false }; x.here ||= here.has(id); all.set(of, x); } return [...all.values()]; }
  get here() { return this.#there.length > 0; }

  // ---- who is let in ----
  /** The address for a code: whoever opens it is let in, once. */
  async invite() {
    const at = this.#only || (await addresses())[0]?.address; if (!at) throw new Error('This computer is in no home network.'); this.#fresh = { id: toText(randomBytes(6)), key: toText(randomBytes(16)), name: '' }; await this.begin(true);
    if (!this.#server) throw new Error('Another program is in the way. Quit Beryl, open it again and try it once more.'); return `http://${at}:${this.#server.address().port}/#${this.#fresh.id}.${this.#fresh.key}`;
  }
  /** The code is not on the screen any more. */
  enough() { this.#fresh = null; this.begin(); }
  remove(id) { const keys = new Set(this.#known.filter((p) => (p.of || p.id) === id).map((p) => p.id)); this.#keep({ known: this.#known.filter((p) => !keys.has(p.id)) }); for (const v of [...this.#visits.values()]) if (keys.has(v.id)) { this.#tell(v, { gone: true }); this.#end(v); } this.emit('change'); this.begin(); }
  /** `was`: the number that the same phone had before it scanned another code. Returns the one it is listed with. */
  #let({ id, key }, name, was) {
    this.#fresh = null; const rest = this.#known, old = rest.find((k) => k.id === was); if (old) { const of = old.of || old.id; this.#keep({ known: [...rest, { id, key, name: old.name, of }] }); return of; } const base = String(name || '').replace(/[^\p{L}\p{N} .,'’()-]/gu, '').trim().slice(0, 40) || 'Phone'; let n = base; for (let k = 2; rest.some((x) => x.name === n); k++) n = `${base} ${k}`; this.#keep({ known: [...rest, { id, key, name: n }] }); return id;
  }

  // ---- what they see ----
  /** Something has changed: only that goes over. `now`: { playing, waiting, time, rate }. */
  show(part) { if (part.now) this.#since = Date.now(); Object.assign(this.#state, part); for (const v of this.#there) this.#tell(v, { show: part }); }
  /** Everything from the start. Without a window, or while Beryl is hidden, that is nothing but `view`: "closed" or "hidden", and "wait" until the window has told what there is. */
  blank(state) { this.#since = Date.now(); this.#state = { ...state }; for (const v of this.#there) this.#tell(v, { anew: this.#all }); }
  get #all() { const { now } = this.#state, gone = now?.playing && !now.waiting ? ((Date.now() - this.#since) / 1000) * now.rate : 0; return now ? { ...this.#state, now: { ...now, time: now.time + gone } } : this.#state; }
  #tell(v, what) { if (!v.out) return; if (v.out.writableLength > FULL) { this.#end(v); return; } v.out.write(`data: ${toText(lock(v.to, v.sent++, JSON.stringify(what)))}\n\n`); }
  #end(v) { this.#visits.delete(v.name); v.look?.abort(); const { out } = v; v.out = null; if (!out) return; out.end(); this.#pulse(); this.emit('change'); }

  // ---- the page, and what is said ----
  /** Listens as long as there is somebody to listen to. `now`: a code waits for it, so another place will do if the usual one is taken. */
  begin(now = false) { return (this.#turn = this.#turn.then(() => this.#begin(now)).catch((e) => console.error('phones:', e.message))); }
  async #begin(now) {
    clearTimeout(this.#later); if (!this.#known.length && !this.#fresh) { this.stop(); return; } if (this.#server) return; const name = this.#only ? '' : await named; this.#name = /^[\w-]+$/.test(name) ? name : ''; const { port } = this.#kept.get(), places = !port ? [PORT, PORT + 1, PORT + 2, 0] : now ? [port, 0] : [port];
    for (const p of places) { const s = await this.#listen(p); if (!s) continue; this.#server = s; const at = s.address().port; if (at !== port) this.#keep({ port: at }); return; } this.#later = setTimeout(() => this.begin(), AGAIN); this.#later.unref(); // (the Beryl before may still be closing)
  }
  #listen(port) {
    return new Promise((ok) => {
      const s = createServer((q, a) => { this.#serve(q, a).catch((e) => { if (!a.headersSent) a.writeHead(500); a.end(); console.error('phones:', e.message); }); }); s.requestTimeout = 15000; s.headersTimeout = 10000; s.keepAliveTimeout = 30000; s.maxConnections = 200;
      s.on('connection', (c) => { if (!atHome(c.remoteAddress)) c.destroy(); else c.setNoDelay(true); }); s.on('error', () => ok(null)); s.listen(port, this.#only || '0.0.0.0', () => ok(s));
    });
  }
  async #serve(q, a) {
    const [, what, name, n] = (q.url || '').split('?')[0].split('/'), page = PAGES[`/${what || ''}`], say = (code, body = '', more = {}) => { a.writeHead(code, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Length': Buffer.byteLength(body), ...more }); a.end(q.method === 'HEAD' ? '' : body); };
    if (q.method === 'GET' || q.method === 'HEAD') {
      if (page && name === undefined) { const other = this.#name ? ` http://${this.#name}.local:${this.#server.address().port}` : ''; say(200, await readFile(path.join(folder, page[0])), { 'Content-Type': `${page[1]}${/^text/.test(page[1]) ? '; charset=utf-8' : ''}`, 'Cache-Control': 'no-cache', ...(page[1] === 'text/html' && { 'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'${other}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` }) }); return; }
      if (what === 'here') { const from = /^http:\/\/([\d.]+)(:\d+)?$/.exec(q.headers.origin || ''); say(200, this.#me, { 'Content-Type': 'text/plain', ...(from && atHome(from[1]) && { 'Access-Control-Allow-Origin': from[0] }) }); return; } // the page looks whether it finds this computer by its name, too
      if (what === 'hear') { this.#hear(this.#visits.get(name), (q.url.split('?')[1] || ''), a, say); return; } say(404); return;
    }
    if (q.method !== 'POST' || !['visit', 'say'].includes(what)) { say(405); return; } const parts = []; let size = 0; for await (const b of q) { size += b.length; if (size > MOST) { say(413, '', { Connection: 'close' }); return; } parts.push(b); } const body = Buffer.concat(parts);
    if (what === 'visit') { const v = this.#visit(body.toString()); if (v) say(200, JSON.stringify(v), { 'Content-Type': 'application/json' }); else say(403); return; }
    const v = this.#visits.get(name); if (!v?.out) { say(410); return; } const m = this.#read(v, +n, body); if (!m) { say(403); return; } say(200); if (m.do === 'here') this.#tell(v, { beat: 1 }); else this.emit('do', m, (o) => this.#tell(v, o), v);
  }
  /** A phone that is known, or has just read the code, gets what it needs to make the keys for this time. */
  #visit(text) {
    let id, salt; try { ({ id, salt } = JSON.parse(text)); salt = toBytes(salt); } catch { return null; } const p = [...this.#known, ...(this.#fresh ? [this.#fresh] : [])].find((x) => x.id === id); if (!p || salt.length !== 12) return null; const ours = new Uint8Array(randomBytes(12)), [from, to] = keysFor(toBytes(p.key), salt, ours);
    if (this.#visits.size >= VISITS) this.#end([...this.#visits.values()].find((x) => !x.out) || [...this.#visits.values()][0]); const v = { name: toText(randomBytes(9)), id, from, to, next: 0, sent: 0, out: null, look: null /* what it has looked up (main.js) */ }; this.#visits.set(v.name, v); return { visit: v.name, salt: toText(ours) };
  }
  /** What it says, or null when it was not locked with its key, or was said before. */
  #read(v, n, bytes) { if (!(Number.isInteger(n) && n >= v.next && n < 2 ** 32)) return null; const t = unlock(v.from, n, new Uint8Array(bytes)); if (t === null) return null; v.next = n + 1; try { const m = JSON.parse(t); return typeof m?.do === 'string' ? m : null; } catch { return null; } }
  /** From here on it hears what there is to see. Its first word shows that it has the key. */
  #hear(v, box, a, say) {
    let hello = null; try { hello = v && !v.out ? this.#read(v, 0, toBytes(box)) : null; } catch { /* not ours */ } if (!hello) { say(v ? 403 : 410); return; } let came = ''; if (this.#fresh?.id === v.id) came = this.#let(this.#fresh, hello.name, hello.was); else if (!this.#known.some((p) => p.id === v.id)) { say(403); return; }
    a.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' }); a.flushHeaders(); v.out = a; a.on('close', () => { if (v.out === a) this.#end(v); });
    this.#tell(v, { anew: this.#all, me: this.#me, ...(this.#name && { also: `http://${this.#name}.local:${this.#server.address().port}` }) }); this.#pulse(); this.emit('change', came);
  }
  #pulse() { const on = this.here; if (on && !this.#beats) { this.#beats = setInterval(() => { for (const v of this.#there) this.#tell(v, { beat: 1 }); }, BEAT); this.#beats.unref(); } else if (!on) { clearInterval(this.#beats); this.#beats = 0; } }
  /** Nobody listens any more. */
  stop() { clearTimeout(this.#later); if (this.here) this.blank({ view: 'quit' }); for (const v of [...this.#visits.values()]) this.#end(v); this.#pulse(); const s = this.#server; this.#server = null; if (s) { s.close(); setTimeout(() => s.closeAllConnections(), 300).unref(); } }
}
