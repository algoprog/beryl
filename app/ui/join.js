// SPDX-License-Identifier: AGPL-3.0
// Several parts of a video that become one: the list they are put into, and the question how.
import { dialog } from './dialogs.js';
import { clock, h, lada, lasts } from './lib.js';
import { dragging, head } from './panel.js';

/** The parts of the open video that are to be joined, in their order: { id, start, end } in seconds from the beginning of the file. Each video keeps its own for as long as Beryl is open. */
export class Cuts extends EventTarget {
  #all = new Map(); #next = 1;
  constructor(player) { super(); this.player = player; }
  get list() { return this.#all.get(this.player.file?.path) || []; }
  /** Seconds that they take together. */
  get length() { return this.list.reduce((s, c) => s + c.end - c.start, 0); }
  #set(l) { this.#all.set(this.player.file.path, l); this.dispatchEvent(new Event('change')); }
  /** Puts the marked part at the end, and takes its marks away, for the next one. */
  add() { const p = this.player, { part } = p; if (!part) return; const l = [...this.list, { id: String(this.#next++), start: p.since(part.from), end: p.since(Math.min(part.to, p.duration)) }]; p.loop(null); this.#set(l); }
  remove(id) { this.#set(this.list.filter((c) => c.id !== id)); }
  sort(ids) { this.#set(ids.map((id) => this.list.find((c) => c.id === id))); }
  clear() { this.#set([]); }
}

/** They are in the tab "Save", and on the bar while that is open. `join()`: asks how. */
export function cutsList(player, cuts, join) {
  const rows = new Map(), ul = h('ul', { class: 'vids cuts', 'aria-label': 'Parts' }), add = h('button', { onclick: () => cuts.add() }, 'Add the Marked Part'), go = h('button', { onclick: join }, 'Join…'), note = h('p', { class: 'note' }), clear = h('button', { class: 'quiet', onclick: () => cuts.clear() }, 'Clear List'), bar = document.querySelector('#seek .cuts'), drag = dragging(ul, () => { cuts.sort([...ul.children].map((li) => li.dataset.key)); });
  /** From when to when it is here. */
  const span = (c) => [player.at(c.start), player.at(c.end)], on = (c) => { const { part } = player, [from, to] = span(c); return !!part && Math.abs(part.from - from) < 0.01 && Math.abs(part.to - to) < 0.01; };
  function rowOf(c) {
    const { id } = c, img = h('img', { alt: '', draggable: 'false', hidden: true }), name = h('b'), text = h('small'), go = h('button', { class: 'go', title: 'Play this part' }, h('span', { class: 'shot' }, img), h('span', { class: 'what' }, name, text)), li = h('li', { 'data-key': id }, go, h('button', { class: 'tool', icon: 'close', title: 'Take it out of the list', onclick: () => cuts.remove(id) }));
    go.addEventListener('click', () => { if (drag.over) return; const [from, to] = span(c); player.loop({ from, to }); player.seek(from); if (!player.playing) player.play(); }); li.addEventListener('pointerdown', (e) => drag.grab(e, li));
    li.addEventListener('keydown', (e) => { const by = { ArrowUp: -1, ArrowDown: 1 }[e.key], l = cuts.list.map((x) => x.id), i = l.indexOf(id); if (by && e.altKey) { e.preventDefault(); e.stopPropagation(); if (l[i + by]) { l.splice(i + by, 0, l.splice(i, 1)[0]); cuts.sort(l); go.focus(); } } else if (/^(Delete|Backspace)$/.test(e.key)) { e.preventDefault(); const next = li.nextSibling || li.previousSibling; cuts.remove(id); next?.querySelector('.go').focus(); } });
    lada.thumb(player.file.path, c.start + (player.file.info.startTime || 0), 200).then((b) => { img.src = URL.createObjectURL(new Blob([b], { type: 'image/jpeg' })); img.hidden = false; }, () => {}); return { li, img, name, text };
  }
  function update() {
    if (drag.on || !player.file?.info) return; const l = cuts.list, there = new Set(l.map((c) => c.id)), long = player.duration >= 3600, d = player.duration || 1; for (const [id, r] of rows) if (!there.has(id)) { r.li.remove(); if (r.img.src) URL.revokeObjectURL(r.img.src); rows.delete(id); }
    l.forEach((c, i) => { let r = rows.get(c.id); if (!r) { r = rowOf(c); rows.set(c.id, r); } if (ul.children[i] !== r.li) ul.insertBefore(r.li, ul.children[i] || null); const [from, to] = span(c); r.name.textContent = `${clock(from, long)} to ${clock(to, long)}`; r.text.textContent = `Part ${i + 1}, ${lasts(c.end - c.start)}`; r.li.classList.toggle('on', on(c)); r.li.lastChild.setAttribute('aria-label', `Take part ${i + 1} out of the list`); });
    add.disabled = !player.part; go.disabled = l.length < 2; go.classList.toggle('primary', l.length > 1 && !player.part); clear.hidden = l.length < 2;
    note.textContent = !l.length ? player.part ? 'Add this part, then mark the next one.' : 'Mark a part above and add it here, then the next one. Together they become one video.' : l.length < 2 ? player.part ? 'Now add this one too.' : 'Now mark the next part above, and add it too.' : `${l.length} parts, ${lasts(cuts.length)} together. Drag them into another order. A click plays one.`;
    bar.replaceChildren(...l.map((c) => { const [from, to] = span(c); return h('i', { style: `left:${from / d * 100}%;width:${(to - from) / d * 100}%` }); }));
  }
  cuts.addEventListener('change', update); return { el: h('div', {}, head('Several parts as one video'), h('div', { class: 'two' }, add, go), ul, note, clear), update() { bar.hidden = false; update(); }, closed() { bar.hidden = true; } };
}

/**
 * Asks how parts are to become one: as they are, or converted. `early`: a promise of how many seconds before its mark each begins when they stay as they
 * are; `web`: the video is on a website. Calls `same()` or `exact()`.
 */
export function joinDialog({ cuts, early, web, same, exact }) {
  const n = cuts.list.length, when = h('span', {}, 'A part can begin a little earlier.'); let way = localStorage.joined === 'exact' && !web ? 'exact' : 'same';
  const card = (v, title, ...text) => h('label', {}, h('input', { type: 'radio', name: 'way', value: v, checked: v === way, disabled: v === 'exact' && web, onchange: () => { way = v; } }), h('b', {}, title), h('span', {}, ...text));
  const d = dialog(h('h1', {}, `Join ${n} parts`), h('p', {}, `They become one video, ${lasts(cuts.length)} long. The original stays as it is.`), h('div', { class: 'ways', role: 'radiogroup', 'aria-label': 'How' }, card('same', 'As they are', 'Takes seconds, and nothing gets worse. ', when), card('exact', 'Exactly by your marks', web ? 'For this, download the video first: only a file can be converted.' : 'They are converted. That takes longer, and they can be restored, sharper and smoother in one go.')), h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => d.close() }, 'Cancel'), h('button', { class: 'primary', value: 'go', autofocus: true }, 'Continue…')));
  early.then((l) => { const some = l.flatMap((s, i) => (s > 0.05 ? [[i + 1, s]] : [])), few = some.map(([i, s]) => `part ${i} ${lasts(s)}`); when.textContent = !some.length ? 'Each begins at your mark.' : `But a video can only be cut where a whole picture is stored: ${some.length < 5 ? `${few.length > 1 ? `${few.slice(0, -1).join(', ')} and ${few.at(-1)}` : few[0]} earlier than your ${few.length > 1 ? 'marks' : 'mark'}.`.replace(/^part (\d+) /, 'part $1 begins ') : `${some.length} parts begin up to ${lasts(Math.max(...l))} earlier than your marks.`}`; }, () => {});
  d.querySelector('form').addEventListener('submit', () => { localStorage.joined = way; (way === 'same' ? same : exact)(); }); return d;
}
