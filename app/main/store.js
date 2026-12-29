// SPDX-License-Identifier: AGPL-3.0
// Settings and history, in one small JSON file that stays on this computer.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

const defaults = {
  settings: { restore: true, upscale: false, smooth: false, convertParts: { restore: true, upscale: false, smooth: false }, detector: 'fast', browser: false, browserSet: false, cornerTold: false, history: true, update: true, toured: false, volume: 1, muted: false, linkQuality: 1080, format: 'mp4', codec: 'hevc', quality: 0.65, folder: '', folders: { to: 'beside', copies: true, nothing: true } /* whole folders: where their copies go, what is left out */, suffix: ' (restored)', photos: { restore: true, times: 2, noise: '', blocks: '', format: '', folder: '' } /* pictures that are no videos */, subtitles: {} /* see app/ui/subtitles.js */ },
  recent: [], playlist: null /* one that the person has put together: { items, at, shuffle, repeat } */, window: { width: 1180, height: 760 }, phones: { port: 0, known: [] } /* that may be the remote: see phone.js */, small: null, pace: 0, // small: { x, y, width, height } of the small player; pace: how fast FlashVSR was here (see redraw.js)
};

export class Store {
  constructor(file) {
    this.file = file; let d = {}; try { d = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first start */ }
    this.data = { ...defaults, ...d, settings: { ...defaults.settings, ...d.settings } };
  }
  save() { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 300); }
  flush() { clearTimeout(this.timer); try { writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 1), { mode: 0o600 }); renameSync(this.file + '.tmp', this.file); } catch (e) { console.error('settings not saved:', e.message); } }
  set(s) { Object.assign(this.data.settings, s); if (s.history === false) { this.data.recent = []; this.data.playlist = null; } this.save(); }
  keep(playlist) { this.data.playlist = this.data.settings.history ? playlist : null; this.save(); }
  remember(item) { if (!this.data.settings.history) return; const old = this.data.recent.find((r) => r.path === item.path); this.data.recent = [{ ...old, ...item, at: Date.now() }, ...this.data.recent.filter((r) => r.path !== item.path)].slice(0, 24); this.save(); }
  forget(path) { this.data.recent = path ? this.data.recent.filter((r) => r.path !== path) : []; this.save(); }
}
