// SPDX-License-Identifier: AGPL-3.0
// The tab "Subtitles" of the panel.
import { h } from './lib.js';
import { makingPart } from './panel-making.js';
import { dots, flip, head, menu, nudge, rows, segments, slider } from './panel.js';
import { COLOURS, LOOK } from './subtitles.js';

const FEW = 6; // tracks shown at first

/** `add()`: asks for a file. `kept()`: whether what is made here is kept. */
export function subtitlesTab(subs, { button, add, kept }) {
  let all = false, file = null, timer = 0; const by = (key) => subs.tracks.find((t) => t.key === key) || null, look = (change) => { subs.example(true); clearTimeout(timer); timer = setTimeout(() => subs.example(false), 2600); subs.look(change); };
  const none = h('p', { class: 'note' }, 'This video has no subtitles.'), tracks = rows('Subtitles', (key) => subs.choose(by(key))), more = h('button', { class: 'quiet more', onclick: () => { all = true; update(); } }), make = h('button', { onclick: () => making.show() }, 'Make Subtitles…'), files = h('div', { class: 'two' }, h('button', { onclick: add }, 'Add File…'), make), making = makingPart(subs, { kept });
  const second = menu('Also show', (key) => subs.chooseSecond(by(key))), reset = h('button', { class: 'quiet', onclick: () => look({ ...LOOK }) }, 'Reset');
  const own = flip('As their maker styled them', (on) => subs.look({ own: on })), size = slider('Size', { min: 50, max: 250, step: 5, normal: 100, text: (v) => `${v}%` }, (v) => look({ size: v / 100 })), height = slider('Height', { min: -15, max: 85, normal: LOOK.height, text: (v) => v < 0 ? 'Below' : v < 25 ? 'Low' : v < 60 ? 'Middle' : 'High' }, (v) => look({ height: v }));
  const colour = dots('Colour', Object.entries(COLOURS).map(([k, c]) => [k, c, k[0].toUpperCase() + k.slice(1)]), (v) => look({ colour: v })), behind = segments('Behind it', [['shadow', 'Shadow'], ['box', 'Box'], ['none', 'Nothing']], (v) => look({ behind: v })), plain = h('div', {}, size.el, height.el, colour.el, behind.el), pictures = h('p', { class: 'note' });
  const timing = nudge('Subtitles come', ['0.1 s earlier (Z)', '0.1 s later (X)'], (n) => subs.shift(n * 0.1)), pair = h('section', {}, head('Second line'), second.el), rest = h('section', {}, head('Look', reset), own.el, plain, pictures, head('Timing'), timing.el);

  function update() {
    if (file !== subs.file) { file = subs.file; all = false; making.reset(); } making.update(); make.hidden = making.busy; make.disabled = !subs.heard && !subs.readable.length; const { tracks: list, main, wants } = subs, shown = all ? list : list.filter((t, i) => i < FEW || t === main); none.hidden = list.length > 0; tracks.el.hidden = rest.hidden = !list.length;
    tracks.set([...shown.map((t) => ({ key: t.key, ...subs.label(t), on: t === main })), { key: '', name: 'Off', on: !main }]); more.hidden = shown.length === list.length; more.textContent = `Show all ${list.length}`;
    const others = list.filter((t) => t !== main && t.kind !== 'picture'), named = (t) => { const { name, note } = subs.label(t); return note === 'In the video' ? name : `${name} · ${note}`; }; pair.hidden = !main || !others.length; second.set(subs.second?.key || '', [['', 'None'], ...others.map((t) => [t.key, named(t)])]);
    const styled = main?.kind === 'ass' && !main.broken, picture = main?.kind === 'picture', two = main && subs.second; away = !!subs.player.tv; own.el.hidden = !styled || away; own.set(wants.own); plain.hidden = (styled && wants.own && !two) || away; pictures.hidden = !picture && !away; pictures.textContent = !away ? 'These subtitles are pictures. Only their size and height can change.' : picture ? 'These subtitles are pictures. A TV can’t show them.' : 'A TV shows subtitles in its own style.'; colour.el.hidden = behind.el.hidden = picture && !two;
    size.set(Math.round(wants.size * 100)); height.set(wants.height); colour.set(wants.colour); behind.set(wants.behind); reset.hidden = away || Object.keys(LOOK).every((k) => wants[k] === LOOK[k]); timing.set(subs.timing, !!subs.delay);
  }
  subs.addEventListener('change', () => { button.classList.toggle('on', !!subs.main); if (!el.closest('[hidden]') && el.isConnected) update(); }); const el = h('div', {}, head('Show'), none, tracks.el, more, files, making.el, pair, rest);
  return { id: 'subtitles', name: 'Subtitles', button, el, update, /** Asks what to make. */ make() { if (!making.busy) making.show(); }, closed: () => { clearTimeout(timer); subs.example(false); } };
}
