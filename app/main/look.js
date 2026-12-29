// SPDX-License-Identifier: AGPL-3.0
// Finds out what there is at an address: a video in several qualities, or a list of videos to choose from.
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { qualities, soundOf, sourceOf } from './formats.js';

const FILE = /\.(mp4|m4v|mov|webm|mkv|avi|wmv|flv|mpe?g|m2ts|mts|ogv|3gp)$/i, KEPT = 24; // how many answers are kept
const WHY = [ // what the program says, and what it means
  [/\bdrm\b/i, 'locked', 'This video is copy-protected, so it can’t be opened here.'],
  [/unsupported url|no video formats|no (media|video)s? (was |were |could be )?found|is not a valid url|no suitable extractor/i, 'none', 'No video was found at this address.'],
  [/will begin|premieres? in|not yet (started|available)|upcoming/i, 'soon', 'This video isn’t out yet.'],
  [/not a bot/i, 'signIn', 'The website takes this computer for a robot, and wants a sign-in first.'],
  [/cookies|log[- ]?in|sign[- ]?in|logged[- ]in|members?[- ]only|subscri(be|ption)|private|premium|authenticat|your age|age[- ]restrict|registered|account/i, 'signIn', 'This video only shows to people who are signed in.'],
  [/(your|this|the) (country|region|location)|geo[- ]?(restrict|block)/i, 'country', 'The website doesn’t show this video in your country.'],
  [/\b(404|410)\b|removed|deleted|no longer|does not exist|terminated/i, 'gone', 'This video isn’t there any more.'], [/unavailable|not available/i, 'absent', 'The website says that this video isn’t available.'],
  [/resolve|timed? ?out|connection|unreachable|temporary failure|certificate/i, 'offline', 'The website can’t be reached. Is this computer online?'],
  [/\b(401|403|429|503)\b|forbidden|anti-bot|captcha|cloudflare/i, 'refused', 'The website doesn’t let this app in.'],
];
const problem = (message, code) => Object.assign(new Error(message), { code });
/** What went wrong, in words for people. `said`: what the program wrote. */
export function explain(said) {
  const text = (said.split('\n').filter((l) => /^ERROR:/.test(l)).at(-1) || said.trim().split('\n').at(-1) || '').replace(/^ERROR:\s*/, '').replace(/^\[[^\]]+\]\s*/, '').replace(/^[\w-]+:\s+/, '').replace(/;?\s*please report this issue.*$/is, '').trim();
  const known = WHY.find(([re]) => re.test(text)), e = known ? problem(known[2], known[1]) : problem(`The video can’t be opened: ${text.split(/(?<=[.!?])\s/)[0].slice(0, 160) || 'the website gave no reason'}`, 'other'); return Object.assign(e, { said: text });
}
/** What somebody typed or pasted as an address, or "" when it is none. */
export function addressOf(text) {
  const t = String(text || '').trim(); if (!t || /\s/.test(t) || t.length > 8000) return ''; const s = /^https?:\/\//i.test(t) ? t : /^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[\w.-]+:\d+(\/|$)/.test(t) ? '' : `https://${t}`;
  try { const u = new URL(s); return /^https?:$/.test(u.protocol) && (/\.[a-z0-9-]{2,}$/i.test(u.hostname) || /^(localhost|\[|\d+\.\d+)/.test(u.hostname)) ? u.href : ''; } catch { return ''; }
}

export class Look {
  #found = new Map();
  /** `request(url, { headers, signal })`: as fetch. `folder`: for files that are needed for a moment. */
  constructor({ program, request, folder }) { Object.assign(this, { program, request, folder }); }
  /** An answer from before: { info, address, qualities, sound, options }. */
  get(id) { const f = this.#found.get(id); if (!f) throw problem('Look the address up again.', 'old'); return f; }

  /**
   * Looks an address up. `cookies`: the sign-in of a browser there, as a cookies.txt; `referer`: the page it is on; `title`: what to call it
   * where it has no name of its own; `only`: just websites the program knows by name. Resolves to { kind: "video", id, address, item, title, site, length, qualities, sound }
   * or { kind: "list", id, address, title, entries: [{ title, length, address, item, picture }] }. One without qualities has only sound.
   */
  async at(text, options = {}) {
    const address = addressOf(text); if (!address) throw problem('This is not the address of a website.', 'none'); const plain = !options.only && FILE.test(new URL(address).pathname) ? await this.#file(address, options).catch(() => null) : null;
    return this.#keep(plain || await this.#ask(address, options), address, options);
  }
  /** One of a list. */
  entry(id, n, options = {}) { return this.all(id)[n].get(options); }
  /** All of a list, to be looked up later, one after the other: [{ title, get(options) }]. */
  all(id) { const { info, options: was } = this.get(id); return info.entries.map((e) => ({ title: e.title || e.id || 'Video', get: async (options) => e.formats ? this.#keep(e, e.webpage_url || e.url, was) : this.at(e.url || e.webpage_url, { ...was, ...options }) })); }
  /** The same once more, because its addresses have run out: what `sources` gave, anew. */
  async sources(id, quality, anew = false) {
    const f = this.get(id); if (anew && f.ask) { const info = await this.#ask(f.ask, f.options), one = info.entries ? info.entries.find((e) => e?.id === f.info.id) : info; if (!one?.formats) return null; f.info = one; f.qualities = qualities(one); f.sound = soundOf(one); }
    const q = f.qualities.find((x) => x.id === quality); if (!q) { if (anew) return null; throw problem('Look the address up again.', 'old'); } return [q.picture, q.sound].filter(Boolean).map((x) => sourceOf(x, f.info));
  }
  /** Its picture, as the website shows it, or null. */
  async picture(id, signal) {
    const { info } = this.get(id), good = pictureOf(info); if (!good) return null;
    const r = await this.request(good, { headers: { Referer: info.webpage_url || good }, signal: AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])]) }); if (!r.ok || !/^image\//.test(r.headers.get('content-type') || 'image/')) return null; const b = Buffer.from(await r.arrayBuffer()); return b.length && b.length < 8e6 ? b : null;
  }

  /** An address that is a video file itself needs no program. */
  async #file(address, { referer, signal }) {
    const r = await this.request(address, { headers: { Range: 'bytes=0-1', ...(referer && { Referer: referer }) }, signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]) }); r.body?.cancel().catch(() => {}); if (!r.ok || /^(text|application\/(json|xhtml|xml))/.test(r.headers.get('content-type') || '')) return null;
    const name = decodeURIComponent(new URL(address).pathname.split('/').pop()), size = +/\/(\d+)$/.exec(r.headers.get('content-range') || '')?.[1] || (r.status === 200 ? +r.headers.get('content-length') : 0) || 0, headers = referer ? { Referer: referer } : {};
    return { id: name, title: name.replace(FILE, '').replace(/[_+]+/g, ' ').trim() || name, webpage_url: address, plain: true, formats: [{ format_id: '0', url: address, ext: path.extname(name).slice(1).toLowerCase(), protocol: 'https', filesize: size, http_headers: headers }] };
  }
  async #ask(address, { cookies, referer, only, signal }) {
    const id = randomBytes(8).toString('hex'), jar = cookies ? path.join(this.folder, `${id}.txt`) : '', args = (more = []) => ['-J', '--flat-playlist', '--no-playlist', '--playlist-end', '500', ...(only ? ['--ies', 'default,-generic'] : []), ...(referer ? ['--add-headers', `Referer:${referer}`] : []), ...(jar ? ['--cookies', jar] : []), ...more, '--', address];
    const once = async (more) => { try { const o = JSON.parse(await this.program.start(args(more), { signal })); if (!o) throw problem('No video was found at this address.', 'none'); return o; } catch (e) { signal?.throwIfAborted(); throw e.said === undefined ? e : explain(e.said); } };
    try {
      if (jar) { await mkdir(this.folder, { recursive: true }); await writeFile(jar, cookies, { mode: 0o600 }); } let more = [];
      for (let n = 0; ; n++) try { return await once(more); } catch (e) {
        if (!more.length && /generic:impersonate/.test(e.said || '')) more = ['--extractor-args', 'generic:impersonate']; // what the program itself says to try then
        else if (n > 1 || only || !/^(signIn|absent|refused|other)$/.test(e.code) || !await this.program.newer(true).catch(() => false)) throw e; // a newer program may know what the website changed
      }
    } finally { if (jar) await rm(jar, { force: true }); }
  }
  async #keep(info, address, options) {
    if (info._type === 'url' && info.url) return this.at(info.url, options);
    if (info.entries) {
      const flat = (l) => l.flatMap((e) => e?.entries ? flat(e.entries) : e ? [e] : []), all = flat(info.entries); if (all.length === 1) return all[0].formats ? this.#keep(all[0], address, options) : this.at(all[0].url || all[0].webpage_url, options); if (!all.length) throw problem('This list has no videos in it.', 'none'); info.entries = all;
      const id = this.#store({ info, address, options }); return { kind: 'list', id, address, title: info.title || hostOf(address), entries: all.map((e) => ({ title: e.title || e.id || 'Video', length: e.duration || 0, address: (e.formats && e.webpage_url) || e.url || e.webpage_url || address, item: e.id || '', picture: pictureOf(e) })) };
    }
    if (info.is_live || info.live_status === 'is_live' || info.live_status === 'post_live') throw problem('This is a live stream. It can be opened once it is over.', 'live'); if (info.live_status === 'is_upcoming') throw problem('This video isn’t out yet.', 'soon');
    const q = qualities(info), sound = soundOf(info); if (!q.length && (!sound || options.only)) throw (info.formats || []).some((f) => f.has_drm) ? problem('This video is copy-protected, so it can’t be opened here.', 'locked') : problem('No video was found at this address.', 'none');
    for (const k of ['automatic_captions', 'heatmap', 'comments', '_format_sort_fields']) delete info[k]; if (options.title && (info.plain || /^generic$/i.test(info.extractor_key))) info.title = options.title; const page = info.webpage_url || address, id = this.#store({ info, address: page, ask: info.plain ? '' : address, qualities: q, sound, options }); return this.about(id);
  }
  /** What there is to say about a video that was found. */
  about(id) { const { info, address, qualities: q, sound } = this.get(id); return { kind: 'video', id, address, item: info.id || '', title: info.title || hostOf(address), site: hostOf(address), length: info.duration || 0, qualities: q.map(({ picture, sound: with_, ...x }) => x), sound: sound && { id: sound.id, bytes: sound.bytes } }; }
  #store(x) { const id = randomBytes(8).toString('hex'), { signal, ...options } = x.options; x.options = options; if (options.cookies) { setTimeout(() => { delete x.options.cookies; }, 9e5).unref(); } /* a sign-in is not kept for long */ this.#found.set(id, x); while (this.#found.size > KEPT) this.#found.delete(this.#found.keys().next().value); return id; }
}
/** Where a website has a picture of a video: a small one, but not too small. */
function pictureOf(info) { const all = (info.thumbnails || []).filter((t) => t.url && !/\.(mpd|m3u8|webvtt|vtt)/.test(t.url)), good = all.filter((t) => t.width >= 320).sort((a, b) => a.width - b.width)[0]?.url || info.thumbnail || all.at(-1)?.url || ''; return /^https?:/.test(good) ? good : ''; }
const hostOf = (address) => { try { return new URL(address).hostname.replace(/^www\./, ''); } catch { return ''; } };
