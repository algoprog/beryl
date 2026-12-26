// SPDX-License-Identifier: AGPL-3.0
// Large files from the web: what there is already is kept when a download is stopped or breaks off, and only the whole, right file gets its name.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rename, rm, stat } from 'node:fs/promises';

export const size = (f) => stat(f).then((s) => s.size, () => 0);
const wait = (ms, signal) => new Promise((ok) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true }); });

/** Has `file` be the one with this size and SHA-256. `places`: where it is; the next one counts when it is not at one. `progress(bytes)`. `missing`: what to say when it is nowhere. */
export async function fetched(places, file, { size: whole, sha256 }, { fetch = globalThis.fetch, progress = () => {}, signal, missing = 'What is to be fetched is not there.' } = {}) {
  const part = `${file}.part`; let tries = 0, bad = 0, at = 0;
  while (true) {
    signal?.throwIfAborted(); let have = await size(part); progress(have);
    if (have < whole) {
      let why = null; try { await more(places[at], part, have, whole, { fetch, progress, signal }); } catch (e) { why = e; } signal?.throwIfAborted(); const now = await size(part); if (now > have) tries = 0; have = now;
      if (have < whole) { if (why?.gone && at + 1 < places.length) { at++; continue; } if (++tries > 5) throw new Error(why?.gone ? missing : 'The download stopped. Is this computer online? What there is already is kept.'); await wait(Math.min(15000, 700 * 2 ** tries), signal); continue; }
    }
    if (have === whole && await digest(part, signal) === sha256) { await rename(part, file); return; } await rm(part, { force: true }); if (++bad > 1) throw new Error('What was downloaded is damaged. Try it again later.');
  }
}
async function more(url, part, have, whole, { fetch, progress, signal }) {
  const stop = new AbortController(), quit = () => stop.abort(); signal?.addEventListener('abort', quit, { once: true }); let timer = setTimeout(quit, 30000); const alive = () => { clearTimeout(timer); timer = setTimeout(quit, 30000); }; // nothing for half a minute: once more
  try {
    const r = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: stop.signal }); if (r.status === 404 || r.status === 401 || r.status === 403) throw Object.assign(new Error('not there'), { gone: true }); if (!r.ok || !r.body) throw new Error(`answer ${r.status}`);
    const again = have && r.status !== 206; if (again) have = 0; const f = await open(part, again || !have ? 'w' : 'a'); try { for await (const b of r.body) { alive(); if (have + b.length > whole) throw new Error('too long'); await f.write(b); have += b.length; progress(have); } } finally { await f.close(); }
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', quit); }
}
export function digest(file, signal) { return new Promise((ok, no) => { const h = createHash('sha256'), s = createReadStream(file, { highWaterMark: 1 << 20, signal }); s.on('data', (b) => h.update(b)); s.on('end', () => ok(h.digest('hex'))); s.on('error', no); }); }
