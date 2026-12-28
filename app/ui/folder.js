// SPDX-License-Identifier: AGPL-3.0
// Whole folders in the window: what the dialog for converting asks about one, and its place in the list. What is done is in app/main/folders.js.
import { $, bytes, choice, h, lada, rough } from './lib.js';

const many = (n, what = 'video') => `${n.toLocaleString('en')} ${what}${n === 1 ? '' : 's'}`;
/** A folder that can't be converted, in a sentence, or "". `f`: what the main program has found, see app/main/main.js ("folder"). */
export const without = (f) => (f.videos.length ? '' : f.made ? `The videos in “${f.name}” are all copies that Beryl has made` : `There is no video in “${f.name}”`);
export const title = (f) => (f.several ? `Convert ${f.name}` : `Convert the folder “${f.name}”`);
const about = (f, busy) => [`${many(f.videos.length)}${f.folders > 1 ? ` in ${many(f.folders, 'folder')}` : ''}, ${bytes(f.size)}. The originals stay as they are.`, f.more && 'Beryl takes no more than these at once.', busy && `${busy === f.videos.length ? 'All' : busy} of them are in the list already.`].filter(Boolean).join(' ');

/**
 * Where the copies go and what is left out. `kept`: what was chosen the last time, { to, copies, nothing }; `suffix()`: how the names of the copies end; `alone()`: why videos with
 * nothing pixelated in them can't be left out, or ""; `changed(n)`: so many will be converted.
 */
export function folderPart(f, kept, { suffix, alone, changed }) {
  const how = { to: kept.to, place: '' }, leave = { copies: kept.copies, nothing: kept.nothing }; let turn = 0; const text = h('p', {}, about(f)), where = h('div', { class: 'path' }), note = h('small');
  const row = (key, words) => { const label = h('span', {}, words), box = h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: leave[key], onchange: () => { leave[key] = box.checked; update(); } }); return { el: h('label', {}, label, box), label, box }; }, copies = row('copies', ''), nothing = row('nothing', 'Videos with nothing pixelated in them'); copies.el.hidden = true;
  const place = h('div', { class: 'saves' }, where, h('button', { type: 'button', onclick: async () => { const to = await lada.folderDialog(); if (to) { how.place = to; update(); } } }, 'Choose…')), save = h('div', { class: 'where' }, choice('Where the copies go', [['beside', 'Next to each original'], ['new', 'In a new folder']], how.to, (v) => { how.to = v; update(); }), place);
  async function update() {
    const now = ++turn, why = alone(); nothing.box.disabled = !!why; nothing.box.checked = leave.nothing && !why; note.textContent = why || 'Beryl looks through each video first. That is much quicker than converting it.'; const r = await lada.folderCopies(f.id, { ...how, suffix: suffix() }); if (now !== turn) return; // something else was chosen meanwhile
    place.hidden = how.to !== 'new'; where.textContent = r.to; copies.el.hidden = !r.copies; copies.label.textContent = `Videos that already have a copy (${r.copies})`; text.textContent = about(f, r.busy); changed(f.videos.length - r.busy - (leave.copies ? r.copies : 0));
  }
  return { text, save, leave: h('div', { class: 'leave' }, copies.el, nothing.el, note), update, get answer() { return { how: { ...how, suffix: suffix() }, leave: { ...leave, nothing: leave.nothing && !alone() } }; }, get kept() { return { to: how.to, ...leave }; } };
}

/** What there is to say about a folder in the list. */
function said(j) {
  const { count: n, all, left, why } = j, over = all - n.waiting - n.working - n.paused, so = `${over} of ${all} done`, more = [n.skipped && `${n.skipped} with nothing pixelated`, n.failed && `${n.failed} failed`].filter(Boolean).join(', ');
  if (j.state === 'waiting') return over ? `${so}, waiting` : 'Waiting'; if (j.state === 'working') return `${so}${more && ` (${more})`}${left > 1 ? `, about ${rough(left)} left` : ''}`; if (j.state === 'paused') return why ? `${why} ${so}.` : `Paused. ${so}`; if (j.state === 'cancelled') return `Cancelled. ${n.done} of ${all} converted`;
  if (n.skipped === all) return `There is nothing pixelated in ${all > 1 ? 'any of them' : 'it'}, so no copy was made`; return [n.done ? `${n.done} converted${j.spent > 1 ? ` in ${rough(j.spent)}` : ''}` : 'None converted', n.skipped && `${n.skipped} had nothing pixelated in ${n.skipped > 1 ? 'them' : 'it'}`, n.failed && `${n.failed} could not be converted`].filter(Boolean).join('. ');
}
const pct = (v) => `${Math.floor(v * 100)}%`, state = (v) => ({ waiting: 'Waiting', working: v.looking ? `Looking, ${pct(v.done)}` : v.done ? pct(v.done) : 'Starting…', paused: `Paused at ${pct(v.done)}`, done: 'Done', skipped: 'Nothing pixelated', failed: 'Failed', cancelled: 'Cancelled' })[v.state];

/** A whole folder in the list: { el, update(j) }. `play(file)`: opens a copy. */
export function folderRow(play) {
  const name = h('span', { class: 'name' }), tools = h('div', { class: 'row' }), bar = h('progress', { max: 1 }), note = h('small'), some = h('ul'), rows = new Map(), open = h('button', { class: 'quiet', 'aria-expanded': 'false', onclick: async () => { whole = whole ? null : await lada.folderVideos(last.id); update(last); } }), el = h('li', { class: 'job folder' }, h('div', { class: 'row' }, name, tools), bar, note, some, open); let last = null, whole = null, was = '', turn = -1;
  const button = (icon, label, run) => h('button', { class: 'tool', icon, title: label, 'aria-label': `${label}: ${last.name}`, onclick: run }), act = (what, icon, label) => button(icon, label, () => lada.job(last.id, what));
  /** One of its videos. */
  const video = (v) => {
    const mark = [v.state, v.error].join(); let r = rows.get(v.id); if (!r || r.mark !== mark) {
      const say = h('span'), tool = (icon, label, run) => h('button', { class: 'tool', icon, title: label, 'aria-label': `${label}: ${v.name}`, onclick: run }), one = { done: () => tool('play', 'Play', () => play(v.output)), skipped: () => tool('again', 'Convert anyway', () => lada.job(v.id, 'anyway')), failed: () => tool('again', 'Try again', () => lada.job(v.id, 'retry')), cancelled: () => tool('again', 'Convert after all', () => lada.job(v.id, 'retry')) }[v.state]?.();
      const e = h('li', { class: v.state }, h('div', { class: 'row' }, h('b', { title: [v.where, v.name].filter(Boolean).join(lada.platform === 'win32' ? '\\' : '/') }, v.name), say, one), v.error ? h('p', {}, v.error) : null); r?.el.replaceWith(e); rows.set(v.id, r = { el: e, say, mark });
    } r.say.textContent = state(v); return r.el;
  };
  async function update(j) {
    last = j; const kind = [j.state, j.count.failed > 0].join(), quiet = ['done', 'failed', 'cancelled'].includes(j.state); el.className = `job folder ${j.state}`; name.replaceChildren(j.name, h('em', {}, j.had ? `${j.all} of ${many(j.all + j.had)}` : many(j.all))); name.title = j.input;
    if (kind !== was) { was = kind; tools.replaceChildren(...(quiet ? [j.count.failed || j.state === 'cancelled' ? act('retry', 'again', j.state === 'cancelled' ? 'Go on' : 'Try again what failed') : null, button('folder', 'Show the folder', () => lada.reveal(last.output)), act('remove', 'close', 'Remove from list')] : [j.state === 'working' ? act('pause', 'pause', 'Pause') : j.state === 'paused' ? act('resume', 'play', 'Continue') : null, act('cancel', 'close', j.state === 'waiting' ? 'Remove' : 'Cancel')]).filter(Boolean)); }
    bar.hidden = quiet || (j.state === 'waiting' && !j.done); bar.value = j.done; bar.setAttribute('aria-label', `Progress of ${j.name}`); note.textContent = said(j); open.hidden = j.all < 2 && !quiet; open.textContent = whole ? 'Show less' : `Show all ${j.all}`; open.setAttribute('aria-expanded', !!whole);
    if (whole && turn !== j.turn) { turn = j.turn; const l = await lada.folderVideos(j.id); if (whole) whole = l; if (last !== j) return; } const now = new Map(j.videos.map((v) => [v.id, v])), l = whole ? whole.map((v) => now.get(v.id) || v) : j.videos, had = [...some.children], els = l.map(video); if (els.length !== had.length || els.some((e, i) => e !== had[i])) some.replaceChildren(...els); some.hidden = !els.length; if (!whole) for (const id of rows.keys()) if (!now.has(id)) rows.delete(id);
  }
  return { el, update };
}
/** What a folder that is dropped here will do is said while it is still held: its kind can't be seen yet. */
export const held = (items) => items.length === 1 && items[0].kind === 'file' && !items[0].type && !$('dialog[open]');
