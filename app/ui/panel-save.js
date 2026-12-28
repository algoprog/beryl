// SPDX-License-Identifier: AGPL-3.0
// The tab "Save" of the panel: what can be taken out of a video to keep.
import { cutsList } from './join.js';
import { h, lasts } from './lib.js';
import { stretch } from './panel-playback.js';
import { head, segments } from './panel.js';
import { TOO_SMALL } from './redraw.js';
import { LONGEST } from './save.js';

/** `part(which)`: as in the tab "Playback". `redraw()`: asks how FlashVSR is to convert the part; `small()`: whether this computer has too little memory for that. `cuts`: the parts that are to be joined; `join()`: asks how. */
export function saveTab(player, { button, part, saver, redraw, small, cuts, join }) {
  let size = 480; const of = stretch(player, part), several = cutsList(player, cuts, join), note = h('p', { class: 'note' }), film = h('button', { onclick: () => saver.part('cut') }, 'As a Video…'), gif = h('button', { onclick: () => saver.part('gif', { size }) }, 'As a GIF…'), sizes = segments('GIF size', [[320, 'Small'], [480, 'Medium'], [640, 'Large']], (v) => { size = +v; });
  const drawn = h('button', { onclick: () => saver.drawn() }, 'With FlashVSR…'), better = h('button', { onclick: () => redraw() }, 'With FlashVSR…'), takes = h('span', {}, ' FlashVSR draws it again, larger and with more details. That takes long: you see how long before it begins.');
  const all = h('button', { onclick: async () => { all.disabled = true; try { await saver.overview((n, of) => { all.textContent = `Picture ${n} of ${of}…`; }); } finally { all.textContent = 'Save Overview…'; update(); } } }, 'Save Overview…');
  function update() {
    if (!el.isConnected || el.closest('[hidden]')) return; of.update(); several.update(); const { part: p } = player, long = p ? Math.min(p.to, player.duration) - p.from : 0, whole = !!p && Number.isFinite(p.to); film.disabled = !p; gif.disabled = !p || long > LONGEST + 0.05; all.disabled = saver.busy; sizes.set(size);
    drawn.hidden = better.hidden = takes.hidden = player.engine.withoutRedraw !== ''; drawn.disabled = small(); better.disabled = small() || !p; drawn.title = better.title = small() ? TOO_SMALL : '';
    note.textContent = !p ? 'Go to where it begins, then choose “From here”.' : whole ? `${lasts(long)} long. It repeats, so you see what you get.${long > LONGEST + 0.05 ? ` A GIF can have at most ${LONGEST} s.` : ''}` : 'Go to where it ends, then choose “To here”. Without an end it goes to the end of the video.';
  }
  const el = h('div', {}, head('This picture'), h('div', { class: 'two' }, h('button', { onclick: () => saver.picture() }, 'Save Picture…'), drawn), h('p', { class: 'note' }, 'In full size, as you see it here, without subtitles.'),
    head('A part of the video'), of.el, note, h('div', { class: 'two' }, film, gif, better), sizes.el, h('p', { class: 'note' }, 'A video is cut out as it is in the file, in seconds. A GIF is small and without sound, as you see it here.', takes), several.el,
    head('The whole video'), h('div', { class: 'two' }, all), h('p', { class: 'note' }, 'One picture with many small ones, each with its time.'));
  player.addEventListener('change', update); return { id: 'save', name: 'Save', button, el, update, closed: () => several.closed() };
}
