// SPDX-License-Identifier: AGPL-3.0
// What the window says about new versions of Beryl: in the settings, on the first page when one is ready, and once after an update.
import { dialog } from './dialogs.js';
import { $, bytes, h, lada } from './lib.js';

/** What a version brings, as CHANGELOG.md says it: a list with some words in bold. */
const news = (notes) => h('ul', { class: 'news' }, notes.split('\n').map((l) => l.replace(/^- /, '').trim()).filter(Boolean).map((l) => h('li', {}, l.split('**').map((t, i) => i % 2 ? h('strong', {}, t) : t))));

/** What there is to say, and what can be done about it. `automatic`: whether new versions go in by themselves. `how` in it: only how one that is ready goes in. */
export function words(u, automatic) {
  const { next, last } = u, v = next?.version, not = last?.error && last.to === v; if (u.looking) return { text: 'Looking for a new version…' };
  if (u.fetching) return { text: `Beryl ${v} is on its way: ${Math.floor(100 * u.got / next.size)}% of ${bytes(next.size)}.`, button: 'Stop', act: 'stop', done: u.got / next.size };
  if (next && u.why) return { text: `Beryl ${v} is out. ${u.why}`, button: 'Download Page', act: 'page' };
  if (u.ready) { const how = not ? `${last.error} You can try it again.` : u.asks ? 'Your system will ask for your password.' : automatic ? 'It goes in when you quit Beryl.' : 'Beryl has to restart for it.'; return { text: not ? how : `Beryl ${v} is ready. ${how}`, how, button: u.asks ? 'Install…' : 'Restart Now', act: 'install' }; }
  if (u.error) return { text: u.error, button: 'Try Again', act: next ? 'get' : 'look' };
  if (next) return { text: not ? `${last.error} You can try it again (${bytes(next.size)}).` : `Beryl ${v} is out. It is a download of ${bytes(next.size)}.`, button: 'Update Now', act: 'get' };
  return { text: u.looked ? 'This is the newest version.' : 'It asks GitHub for new versions every few hours.', button: 'Check Now', act: 'look' };
}

export class News {
  /** `automatic()`: the setting. `playing()`: the video that is open, which is opened again after a restart. `say(text, button, does)`. */
  constructor({ automatic, playing, say }) { Object.assign(this, { automatic, playing, say, state: null, now: false }); $('#update').addEventListener('click', () => this.tell()); }
  set(u) {
    const was = this.state; this.state = u; const { ready, asks, last } = u; $('#update').hidden = !ready; this.show?.();
    if (this.now && !u.fetching) { const go = ready && !asks && was?.fetching && this.show; this.now = false; if (go) this.install(); } // it was asked for, and the settings are still open
    if (last && !last.told && (last.error || last.to === u.version)) { const once = () => this.say(last.error || `This is Beryl ${u.version} now.`, last.error ? '' : 'What’s New', () => lada.update('page', u.version)); lada.update('told'); if (document.hasFocus()) once(); else addEventListener('focus', once, { once: true }); }
  }
  do(act) { if (act === 'install') return this.install(); this.now = act === 'get'; return lada.update(act).catch(() => {}); }
  install() { return lada.update('install', this.playing()).catch((e) => this.say(e.message.replace(/^.*?Error: /, ''))); }
  /** One is ready: what it brings, and whether it should go in now. */
  tell() { const { next } = this.state, w = words(this.state, this.automatic()), d = dialog(h('h1', {}, `Beryl ${next.version} is ready`), h('p', {}, w.how), next.notes ? news(next.notes) : null, h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => d.close() }, 'Later'), h('button', { class: 'primary', autofocus: true, onclick: () => this.install() }, w.button))); }
  /** The row in the settings, which follows what happens until `gone`. */
  row(save) {
    const text = h('span', { role: 'status' }), bar = h('progress', { max: 1 }), button = h('button', { type: 'button', onclick: () => this.do(words(this.state, this.automatic()).act) }), on = h('input', { type: 'checkbox', role: 'switch', class: 'switch', 'aria-label': 'Update Beryl by itself', checked: this.automatic(), onchange: (e) => { save({ update: e.target.checked }); this.show(); } });
    this.show = () => { const w = words(this.state, this.automatic()); text.textContent = w.text; button.textContent = w.button || 'Check Now'; button.disabled = !w.button; bar.hidden = w.done === undefined; if (w.done !== undefined) bar.value = w.done; }; this.show();
    return { control: h('div', { class: 'row' }, on, h('span', { class: 'soft' }, 'By itself'), button), note: h('span', {}, text, bar), gone: () => { this.show = null; } };
  }
}
