// SPDX-License-Identifier: AGPL-3.0
// The tab "Playback" of the panel: speed, repeating, chapters.
import { clock, h } from './lib.js';
import { head, rows, segments, slider } from './panel.js';

export const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4], rateText = (v) => `${+v.toFixed(2)}×`;
const near = (v) => { const s = SPEEDS.find((x) => Math.abs(x - v) < 0.035 * x); return s ?? Math.round(v * 20) / 20; }; // the slider stops at the usual ones

/** `part(which)`: "from", "to" or "" for none, as the keys A and B. */
export function playbackTab(player, list, { button, part }) {
  const speed = slider('0.25× to 4×', { min: -2, max: 2, step: 0.01, normal: 0, middle: true, text: (v) => rateText(near(2 ** v)) }, (v) => { player.rate = near(2 ** v); }), quick = [0.5, 1, 1.25, 1.5, 2].map((v) => h('button', { 'data-rate': v, onclick: () => { player.rate = v; } }, rateText(v)));
  const again = segments('Again', [['off', 'Off'], ['one', 'This video'], ['all', 'Playlist']], (v) => list.setRepeat(v)), from = h('button', { title: 'The part starts here (A)', onclick: () => part('from') }), to = h('button', { title: 'The part ends here (B)', onclick: () => part('to') }), none = h('button', { class: 'tool', icon: 'close', title: 'Play all of it again', 'aria-label': 'Play all of it again', onclick: () => part('') });
  const marks = rows('Chapters', (key) => { player.seek(player.chapters[+key].time); if (!player.playing) player.play(); }), chapters = h('section', {}, head('Chapters'), marks.el), wide = h('div', { class: 'line wide' }, h('span', {}, 'A part of it'), h('div', { class: 'span' }, from, to, none)), hint = h('p', { class: 'note' }, 'Go to where it ends, then choose “To here”.'), onward = h('p', { class: 'note' }, 'The next video starts by itself, and after the last one the first.');
  let shown = '';
  function update() {
    if (!el.isConnected || el.closest('[hidden]')) return; const { rate, part: p, chapters: l } = player; speed.set(Math.log2(rate)); for (const b of quick) b.classList.toggle('on', +b.dataset.rate === rate); again.set(list.repeat);
    const long = player.duration >= 3600, whole = !!p && Number.isFinite(p.to); from.textContent = p ? `From ${clock(p.from, long)}` : 'From here'; to.textContent = whole ? `To ${clock(p.to, long)}` : 'To here'; from.classList.toggle('on', !!p); to.classList.toggle('on', whole); none.hidden = !p; hint.hidden = !p || whole; onward.hidden = list.repeat !== 'all';
    chapters.hidden = !l.length; const now = l.indexOf(player.chapter); marks.set(l.map((c, n) => ({ key: String(n), name: c.title, note: clock(c.time, long), on: n === now }))); if (shown !== player.file?.path) { shown = player.file?.path; marks.el.querySelector('[aria-checked=true]')?.scrollIntoView({ block: 'nearest' }); }
  }
  const el = h('div', {}, head('Speed'), speed.el, h('div', { class: 'speeds' }, quick), head('Repeat'), again.el, onward, wide, hint, chapters), sign = () => { button.classList.toggle('on', player.rate !== 1 || !!player.part || list.repeat !== 'off' || !!player.own.kept); /* this button is also the one for sound and picture */ update(); };
  player.addEventListener('change', sign); list.addEventListener('change', sign); player.video.addEventListener('timeupdate', update);
  return { id: 'playback', name: 'Playback', button, el, update };
}
