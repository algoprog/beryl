// SPDX-License-Identifier: AGPL-3.0
// Videos from websites, for the window and for Chrome: looked up (look.js), played (web.js) and downloaded (downloads.js).
import { net, session } from 'electron';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Downloads } from './downloads.js';
import { stepOf } from './formats.js';
import { Look } from './look.js';
import { Program } from './program.js';
import { Web } from './web.js';

export const isWeb = (p) => /^https?:\/\//i.test(p);
/** What Electron says of itself to websites, as a browser says it: without the name of this app. */
export const asBrowser = (agent) => agent.replace(/ (?!AppleWebKit|Chrome|Safari)[\w.-]+\/[\d.]+/g, '');
const nameOf = (address) => createHash('sha256').update(address).digest('hex').slice(0, 32), unquoted = (v) => /^".*"$/.test(v) ? v.slice(1, -1).replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8))).replace(/\\(.)/g, '$1') : v;
/** The cookies of a version, as yt-dlp writes them: "name=value; Domain=.x.org; Path=/; Secure; Expires=1; other=..." */
function cookiesOf(text) {
  const out = []; for (const t of String(text || '').split(/;\s*/)) { const i = t.indexOf('='), k = (i < 0 ? t : t.slice(0, i)).trim(), v = i < 0 ? '' : t.slice(i + 1), c = out.at(-1); if (c && /^(domain|path|secure|expires|version)$/i.test(k)) c[k.toLowerCase()] = v || true; else if (k) out.push({ name: k, value: unquoted(v) }); } return out;
}

export class Online {
  #session = null; #sent = new Map(); #next = 1; #opening = null; #looking = null;
  /**
   * `engine`: the one that plays. `own(name)`: a place in the app's folder; `temp`: a folder that may go at any time; `folder()`: for downloads.
   * `kept()`: whether there is a history. `changed()`, `finished(download)`: see downloads.js; `fetching(state)`: see program.js; `lost(error)`: the website of the open video sends no more. `apart`: see engine.js. `fetch`: for yt-dlp.
   */
  constructor({ engine, own, temp, folder, kept, changed, finished, fetching, lost, apart, fetch = (url, o) => net.fetch(url, o) }) {
    Object.assign(this, { engine, temp, kept, now: null, pictures: own('pictures') }); const request = (url, o) => this.#request(url, o);
    this.program = new Program(process.env.BERYL_PROGRAM || own('yt-dlp'), { fetch, script: path.join(engine.dir, 'script', 'beryl-script'), apart }); this.program.on('state', fetching); this.look = new Look({ program: this.program, request, folder: path.join(temp, 'private') }); this.web = new Web({ request, folder: path.join(temp, 'pieces') }); this.web.on('trouble', ({ id, error }) => { if (this.now?.video === id) lost(error); });
    this.downloads = new Downloads({ program: this.program, look: this.look, engine, folder, temp: path.join(temp, 'parts'), changed, finished });
  }

  // ---- asking websites ----
  /** Requests go out as a browser makes them, from a session of their own that is gone when the app quits. */
  get session() {
    if (this.#session) return this.#session; const s = this.#session = session.fromPartition('web'), is = (a) => (b) => a.toLowerCase() === b.toLowerCase();
    s.webRequest.onBeforeSendHeaders((d, done) => { // where a request comes from can only be said here
      const own = Object.keys(d.requestHeaders).find(is('x-beryl')), want = own && this.#sent.get(d.requestHeaders[own]); if (!want) return done({}); const more = { ...want.headers }, h = {}; if (new URL(d.url).host !== want.host) for (const k of Object.keys(more)) if (is('authorization')(k)) delete more[k]; // not for another website it leads to
      for (const [k, v] of Object.entries(d.requestHeaders)) if (k !== own && !Object.keys(more).some(is(k))) h[k] = v; done({ requestHeaders: { ...h, ...more } });
    }); return s;
  }
  async #request(url, { headers = {}, signal } = {}) { if (!isWeb(url)) throw new Error('This is not the address of a website.'); const id = String(this.#next++); this.#sent.set(id, { headers: { 'Accept-Encoding': 'identity', ...headers }, host: new URL(url).host }); try { return await this.session.fetch(url, { headers: { 'X-Beryl': id }, signal, credentials: 'include', cache: 'no-store' }); } finally { this.#sent.delete(id); } }
  async #cookies(s) { for (const c of cookiesOf(s.cookies)) { const host = String(c.domain || new URL(s.url || s.fragments[0].url).hostname).replace(/^\./, ''); await this.session.cookies.set({ url: `http${c.secure ? 's' : ''}://${host}${c.path || '/'}`, name: c.name, value: c.value, path: c.path || '/', secure: !!c.secure, ...(c.domain && { domain: c.domain }), ...(+c.expires > 0 && { expirationDate: +c.expires }) }).catch(() => {}); } }

  // ---- looking up ----
  /** For the window's dialog. The one before is given up. Resolves to what look.js says, or to { kind: "failed", error, code }. */
  find(address) { return this.#once((signal) => this.look.at(address, { signal })); }
  entry(id, n) { return this.#once((signal) => this.look.entry(id, n, { signal })); }
  /** The same for a phone: `address`, or number `n` of the list `id`. What the window looks up goes on beside it. */
  ask({ address, id, n }, signal) { return this.#try((s) => id ? this.look.entry(id, n, { signal: s }) : this.look.at(address, { signal: s }), signal); }
  #once(fn) { this.#looking?.abort(); this.#looking = new AbortController(); return this.#try(fn, this.#looking.signal); }
  async #try(fn, signal) { try { return await fn(signal); } catch (e) { return { kind: 'failed', error: signal.aborted ? '' : e.message, code: e.code || '' }; } }
  giveUp() { this.#looking?.abort(); }
  /** What is not known from the website: { picture, label, length }. It takes a moment, because the video itself may have to be read for it. */
  async more(id) {
    const f = this.look.get(id), q = f.qualities.at(-1), blank = f.qualities.length === 1 && !q.step; let picture = await this.look.picture(id).catch(() => null); if (picture && !blank) return { picture }; let v = null;
    try {
      v = await this.#open(f, id, q); const { info } = await this.engine.request('probe', { path: v.path }); picture ||= await this.engine.request('thumb', { path: v.path, time: (info.startTime || 0) + Math.min(20, info.duration * 0.1), width: 400 }).catch(() => null);
      if (blank) { q.step = stepOf(info.width, info.height); q.label = q.step ? `${q.step}p` : ''; } f.info.duration ||= info.duration; return { picture, label: q.label, length: f.info.duration };
    } catch { return { picture }; } finally { if (v) this.web.close(v.id); }
  }

  /** Which of the lists a page has loaded are worth a look, the best first: those that name all qualities, then those of one quality that are as long as the video, then those that can't be read just so. */
  async #streams(all, length, referer, signal) {
    const read = await Promise.all(all.map(async (url) => {
      try {
        const r = await this.#request(url, { headers: isWeb(referer) ? { Referer: referer } : {}, signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]) }); if (!r.ok) { r.body?.cancel(); return { url, rank: 2 }; } const text = await r.text(); if (/#EXT-X-STREAM-INF|<MPD\b/.test(text)) return { url, rank: 0 }; if (!/^\uFEFF?\s*#EXTM3U/.test(text)) return null;
        const seconds = [...text.matchAll(/#EXTINF:([\d.]+)/g)].reduce((n, m) => n + +m[1], 0), first = /^[^#\s].*$/m.exec(text)?.[0] || ''; return /\.(web)?vtt|\.(aac|m4a|mp3|ac3|ec3)(\?|$)/i.test(first) || (length > 0 && Math.abs(seconds - length) > Math.max(3, length * 0.02)) ? null : { url, rank: 1 };
      } catch { return { url, rank: 2 }; }
    })), l = read.filter(Boolean).sort((a, b) => a.rank - b.rank); return l.filter((x) => x.rank === l[0].rank).slice(0, 3).map((x) => x.url);
  }
  /**
   * For Chrome: the video of a page. `page`, `frame`: their addresses; `lists`: those of the streams the frame has loaded, the newest first; `file`:
   * what the video itself says it plays; `length` in seconds; `title`: the page's; `cookies`: the sign-in there, only after a try without.
   * What the website's own page says is better than what was seen in it, and that better than a guess: but only if it is as long.
   */
  async onPage({ page, frame, lists, file, length, title, cookies }, signal) {
    const own = [...new Set([frame, page].filter(isWeb))], seen = await this.#streams([...new Set((Array.isArray(lists) ? lists : []).filter(isWeb))].slice(0, 12), length, frame, signal), jar = typeof cookies === 'string' && cookies.length < 3e5 ? cookies : '', name = String(title || '').slice(0, 300), stop = new AbortController(), both = AbortSignal.any([signal, stop.signal]), fits = (a) => a.kind === 'video' && a.qualities.length > 0 && (!(length > 0) || !a.length || Math.abs(a.length - length) < Math.max(3, length * 0.02));
    const at = (address, o) => this.look.at(address, { cookies: jar, signal: both, ...o }), pages = own.map((a) => at(a, { only: true })), streams = seen.map((a) => at(a, { referer: frame, title: name })), files = isWeb(file || '') ? [at(file, { referer: frame, title: name })] : []; let why = null, near = null; for (const p of [...pages, ...streams, ...files]) p.catch(() => {});
    const first = async (list) => { let best = null; for (const p of list) try { const a = await p; if (!fits(a)) near ||= a; else if (!best || a.qualities.length > best.qualities.length) best = a; if (best && list !== streams) break; } catch (e) { if (!why || (e.code !== 'none' && why.code === 'none')) why = e; } return best; };
    try {
      for (const list of [pages, streams, files]) { const a = await first(list); if (a) return a; } for (const a of own) { const x = await first([at(a, { title: name })]); if (x) return x; }
      return near?.kind === 'list' ? { kind: 'failed', code: 'none', error: 'There are several videos here. Open the one you want on a page of its own.' } : { kind: 'failed', code: why?.code || 'none', error: why?.message || 'No video was found on this page.' };
    } finally { stop.abort(); }
  }

  // ---- playing ----
  async #open(f, id, q) {
    const get = async (anew) => { const l = await this.look.sources(id, q.id, anew); for (const s of l || []) await this.#cookies(s); return l; }, o = { length: f.info.duration, renew: () => get(true) };
    try { return await this.web.open(await get(), o); } catch (e) { const l = e.status && f.ask ? await get(true).catch(() => null) : null; if (!l) throw e; return this.web.open(l, o); } // found some hours ago: its addresses may have run out
  }
  /**
   * Opens a video for the engine. `how`: { id, quality } from a look-up, or { step, item } as the history has it: then it is looked up first.
   * `unkept`: nothing of it is to be remembered, because it comes from a private window of the browser.
   * Resolves to { name, web }, and `path(address)` is what the engine is given from then on.
   */
  async open(address, how = {}) {
    this.leave(); const c = this.#opening = new AbortController(), { signal } = c; let id = how.id; try { this.look.get(id); } catch { id = ''; }
    if (!id) { let a = await this.look.at(address, { signal }); if (a.kind === 'list') { const n = this.look.get(a.id).info.entries.findIndex((e) => e.id === how.item); if (n < 0) throw new Error('There are several videos at this address now. Open the link again and choose one.'); a = await this.look.entry(a.id, n, { signal }); } id = a.id; }
    const f = this.look.get(id), l = f.qualities, q = l.find((x) => x.id === how.quality) || l.find((x) => x.step && x.step <= (how.step || 1080)) || l.at(-1); if (!q) throw new Error('There is only sound at this address, no video.'); const v = await this.#open(f, id, q); if (signal.aborted) { this.web.close(v.id); throw new Error('Closed.'); }
    this.now = { address, id, video: v.id, path: v.path, unkept: !!how.unkept }; return { name: f.info.title || address, web: { ...this.look.about(id), quality: q.id, step: q.step, label: q.label, item: f.info.id || '', unkept: !!how.unkept } };
  }
  /** What the engine reads for a path the window gives. */
  path(p) { if (!isWeb(p)) return p; if (this.now?.address !== p) throw new Error('This video is not open any more.'); return this.now.path; }
  /** The same for a program that only listens. */
  sound(p) { return this.path(p).split('\n').at(-1); }
  /** Nobody watches it any more. */
  leave() { this.#opening?.abort(); this.#opening = null; if (this.now || this.web.busy) { this.now = null; this.web.stop(); this.#session?.clearStorageData({ storages: ['cookies'] }).catch(() => {}); } }

  // ---- pictures for the history ----
  /** Keeps one of the open video. */
  async keepPicture(address, id, time) { if (!this.kept() || this.now?.unkept) return; const b = await this.look.picture(id).catch(() => null) || await this.engine.request('thumb', { path: this.path(address), time, width: 400 }).catch(() => null); if (!b || !this.kept()) return; await mkdir(this.pictures, { recursive: true }); await writeFile(path.join(this.pictures, nameOf(address)), b, { mode: 0o600 }); }
  picture(address) { return readFile(path.join(this.pictures, nameOf(address))); }
  /** The one a website shows for a video of a list that was not opened yet. */
  async pictureAt(url, page) {
    const r = await this.#request(url, { headers: isWeb(page) ? { Referer: page } : {}, signal: AbortSignal.timeout(12000) }), b = r.ok && /^image\//.test(r.headers.get('content-type') || 'image/') ? Buffer.from(await r.arrayBuffer()) : null; if (!b?.length || b.length > 8e6) throw new Error('There is no picture.'); return b;
  }
  forget(address) { return rm(address ? path.join(this.pictures, nameOf(address)) : this.pictures, { recursive: true, force: true }).catch(() => {}); }

  stop() { this.giveUp(); this.leave(); this.downloads.stop(); this.program.stop(); try { rmSync(this.temp, { recursive: true, force: true }); } catch { /* the system empties it some day */ } }
}
