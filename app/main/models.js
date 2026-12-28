// SPDX-License-Identifier: AGPL-3.0
// The models that make subtitles, and the one that draws pictures again. They are fetched when they are first needed, checked, and kept on this computer.
import { mkdir, statfs } from 'node:fs/promises';
import path from 'node:path';
import { fetched, size } from './fetched.js';

const HOME = 'https://huggingface.co/algoprog/subtitle-models/resolve/v1/', ELSEWHERE = 'https://huggingface.co/'; // the same files where they were first published, should they be missing at home
export const MODELS = {
  voice: { file: 'ggml-silero-v6.2.0.bin', size: 885098, sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987', also: 'ggml-org/whisper-vad/resolve/main/' },
  speech: { file: 'ggml-large-v3-turbo-q5_0.bin', size: 574041195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2', also: 'ggerganov/whisper.cpp/resolve/main/' },
  translate: { file: 'Index-Translate-2B.Q4_K_M.gguf', size: 1312164352, sha256: '044b313d29342bd3b2c77cbb64023ca0d209bd9b3247763f9d162767ef2d746a', also: 'IndexTeam/Index-Translate-2B-GGUF/resolve/main/' },
  redraw: { file: 'flashvsr-plus-turbo-8bit.safetensors', size: 1891631104, sha256: 'b973c29e1969b4d59cfab35e0b859e10597c2cb324725d4070683e4b6e91bf57', home: 'https://huggingface.co/algoprog/FlashVSR-Plus-Turbo-MLX/resolve/v1/' }, // (made by engine/models/convert_flashvsr.py)
};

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
  #one(m, progress, signal) { return fetched(this.from ? [this.from + m.file] : [(m.home || HOME) + m.file, ...(m.also ? [ELSEWHERE + m.also + m.file] : [])], path.join(this.dir, m.file), m, { fetch: this.fetch, progress, signal, missing: 'The models can’t be found where they should be.' }); }
}
