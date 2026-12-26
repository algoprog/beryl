// SPDX-License-Identifier: AGPL-3.0
// The models that make subtitles. They are fetched when they are first needed, checked, and kept on this computer.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';

const HOME = 'https://huggingface.co/algoprog/subtitle-models/resolve/v1/', ELSEWHERE = 'https://huggingface.co/'; // the same files where they were first published, should they be missing at home
export const MODELS = {
  voice: { file: 'ggml-silero-v6.2.0.bin', size: 885098, sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987', also: 'ggml-org/whisper-vad/resolve/main/' },
  speech: { file: 'ggml-large-v3-turbo-q5_0.bin', size: 574041195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2', also: 'ggerganov/whisper.cpp/resolve/main/' },
  translate: { file: 'Index-Translate-2B.Q4_K_M.gguf', size: 1312164352, sha256: '044b313d29342bd3b2c77cbb64023ca0d209bd9b3247763f9d162767ef2d746a', also: 'IndexTeam/Index-Translate-2B-GGUF/resolve/main/' },
};
const size = (f) => stat(f).then((s) => s.size, () => 0), wait = (ms, signal) => new Promise((ok) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true }); });

export class Models {
  /** `from`: another place to fetch them from, for tests. */
  constructor(dir, { fetch = globalThis.fetch, from = '' } = {}) { this.dir = dir; this.fetch = fetch; this.from = from; }
  path(name) { return path.join(this.dir, MODELS[name].file); }
  /** Those that are still to be fetched, and how many bytes that is. */
  async missing(names) { const out = []; let bytes = 0; for (const n of names) if (await size(this.path(n)) !== MODELS[n].size) { out.push(n); bytes += MODELS[n].size - Math.min(MODELS[n].size, await size(`${this.path(n)}.part`)); } return { names: out, bytes }; }
  /** Sees to it that they are there. `progress(done, all)`: in bytes. What was fetched before it was stopped is kept, and it goes on from there. */
  async get(names, progress, signal) {
    const { names: need, bytes } = await this.missing(names); if (!need.length) return; await mkdir(this.dir, { recursive: true }); const { bavail, bsize } = await statfs(this.dir); if (bavail * bsize < bytes + 3e8) throw new Error(`There is not enough free space on this disk. ${(bytes / 1e9 + 0.3).toFixed(1)} GB are needed.`);
    const all = need.reduce((n, x) => n + MODELS[x].size, 0); let before = 0; for (const n of need) { await this.#one(MODELS[n], (b) => progress(before + b, all), signal); before += MODELS[n].size; }
  }
  async #one(m, progress, signal) {
    const file = path.join(this.dir, m.file), part = `${file}.part`, places = this.from ? [this.from] : [HOME, ELSEWHERE + m.also]; let tries = 0, bad = 0, at = 0;
    while (true) {
      signal?.throwIfAborted(); let have = await size(part); progress(have);
      if (have < m.size) {
        let why = null; try { await this.#more(places[at] + m.file, part, have, m.size, progress, signal); } catch (e) { why = e; } signal?.throwIfAborted(); const now = await size(part); if (now > have) tries = 0; have = now;
        if (have < m.size) { if (why?.gone && at + 1 < places.length) { at++; continue; } if (++tries > 5) throw new Error(why?.gone ? 'The models can’t be found where they should be.' : 'The download stopped. Is this computer online? What there is already is kept.'); await wait(Math.min(15000, 700 * 2 ** tries), signal); continue; }
      }
      if (have === m.size && await digest(part, signal) === m.sha256) { await rename(part, file); return; } await rm(part, { force: true }); if (++bad > 1) throw new Error('What was downloaded is damaged. Try it again later.');
    }
  }
  async #more(url, part, have, whole, progress, signal) {
    const stop = new AbortController(), quit = () => stop.abort(); signal?.addEventListener('abort', quit, { once: true }); let timer = setTimeout(quit, 30000); const alive = () => { clearTimeout(timer); timer = setTimeout(quit, 30000); }; // nothing for half a minute: once more
    try {
      const r = await this.fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: stop.signal }); if (r.status === 404 || r.status === 401 || r.status === 403) throw Object.assign(new Error('not there'), { gone: true }); if (!r.ok || !r.body) throw new Error(`answer ${r.status}`);
      const again = have && r.status !== 206; if (again) have = 0; const f = await open(part, again || !have ? 'w' : 'a'); try { for await (const b of r.body) { alive(); if (have + b.length > whole) throw new Error('too long'); await f.write(b); have += b.length; progress(have); } } finally { await f.close(); }
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', quit); }
  }
}
function digest(file, signal) { return new Promise((ok, no) => { const h = createHash('sha256'), s = createReadStream(file, { highWaterMark: 1 << 20, signal }); s.on('data', (b) => h.update(b)); s.on('end', () => ok(h.digest('hex'))); s.on('error', no); }); }
