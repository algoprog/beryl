// SPDX-License-Identifier: AGPL-3.0
// The list of downloads and conversions at the side.
import { folderRow } from './folder.js';
import { $, bytes, fileName, h, lada, rough } from './lib.js';

/** How large a file is that is sent to somebody: 0.4 MB matters there. */
const size = (b) => b < 9.95e6 ? `${Math.max(0.1, (b || 0) / 1e6).toFixed(1)} MB` : bytes(b);
export class Queue {
  /** `opened()`: called when it appears. */
  constructor({ play, add, opened }) { this.play = play; this.opened = opened; this.jobs = []; this.rows = new Map(); this.list = h('ul'); this.none = h('div', { class: 'empty' }, 'Nothing here yet. What you download goes to your Downloads folder. Converted videos keep their sound, subtitles and chapters. Parts that you save go where you say. Drop a folder on the window to convert all videos in it.'); this.clear = h('button', { class: 'quiet', onclick: () => lada.job('', 'clear') }, 'Clear finished'); this.halt = h('button', { class: 'quiet', title: 'Takes out what has not begun yet', onclick: () => lada.job('', 'halt') }, 'Cancel waiting'); $('#queue').append(h('header', {}, h('h2', {}, 'Downloads and conversions'), h('button', { class: 'tool', icon: 'close', 'aria-label': 'Close', onclick: () => this.toggle(false) })), this.none, this.list, h('footer', {}, h('button', { onclick: add }, 'Convert Videos…'), h('span'), this.halt, this.clear)); $('#queueButton').addEventListener('click', () => this.toggle()); this.set([]); }
  toggle(open = $('#queue').hidden) { if (open) this.opened(); $('#queue').hidden = !open; $('#queueButton').setAttribute('aria-expanded', open); }

  set(jobs) {
    this.jobs = jobs; const open = jobs.filter((j) => ['waiting', 'working', 'paused'].includes(j.state)).length; const b = $('#queueButton'); b.querySelector('b')?.remove(); if (open) b.append(h('b', {}, String(open)));
    this.none.hidden = jobs.length > 0; this.list.hidden = !jobs.length; this.halt.hidden = jobs.filter((j) => j.state === 'waiting').length < 2; this.clear.hidden = !jobs.some((j) => ['done', 'failed', 'cancelled'].includes(j.state)); const seen = new Set();
    for (const j of jobs) { seen.add(j.id); let row = this.rows.get(j.id); if (j.kind === 'folder') { if (!row) { row = folderRow((file) => this.play(file)); this.rows.set(j.id, row); this.list.append(row.el); } row.update(j); continue; } if (!row || row.state !== j.state || row.title !== j.name + j.label) { const e = this.#row(j); if (row) row.el.replaceWith(e.el); else this.list.append(e.el); row = e; this.rows.set(j.id, row); } if (row.bar) row.bar.value = j.done; row.note.textContent = this.#note(j); }
    for (const [id, r] of this.rows) if (!seen.has(id)) { r.el.remove(); this.rows.delete(id); }
  }
  #note(j) {
    const pct = `${(j.done * 100).toFixed(j.done < 0.1 ? 1 : 0)}%`; if (j.state === 'waiting') return j.redraw && j.done ? `Waiting to go on at ${pct}` : 'Waiting'; if (j.state === 'cancelled') return 'Cancelled'; if (j.state === 'failed') return j.error || 'Failed'; if (j.state === 'done') return j.kind === 'download' ? `In Downloads: ${fileName(j.output)}` : j.kind === 'gif' ? `Saved, ${size(j.bytes)}: ${fileName(j.output)}` : j.kind === 'cut' ? `${j.early > 0.05 ? `Saved. ${j.parts ? 'Parts begin up to' : 'It begins'} ${j.early.toFixed(1)} s earlier, where this kind of file can be cut` : 'Saved'}: ${fileName(j.output)}` : j.redraw ? `Done: ${fileName(j.output)}` : `Done in ${rough(j.took || 0)}: ${fileName(j.output)}`; if (j.state === 'paused') return `Paused at ${pct}`;
    if (j.kind === 'download') return j.joining ? j.quality === 'sound' ? 'Taking out the sound…' : 'Putting picture and sound together…' : j.done ? [pct, j.bytes && `of ${bytes(j.bytes)}`, j.speed > 0 && `· ${(j.speed / 1e6).toFixed(j.speed < 9.95e6 ? 1 : 0)} MB/s`, j.left > 1 && `· about ${rough(j.left)} left`].filter(Boolean).join(' ') : 'Starting…';
    if (j.redraw) return j.all ? `Downloading FlashVSR, only once: ${bytes(j.got)} of ${bytes(j.all)}` : j.resting ? `${pct}, rests while a video needs the graphics chip` : j.left > 1 ? `${pct}, about ${rough(j.left)} left` : 'Starting…';
    if (j.kind) return j.done ? pct : 'Starting…'; return j.fps ? `${pct}, ${Math.round(j.fps)} frames/s${j.left > 1 ? `, about ${rough(j.left)} left` : ''}` : 'Starting…';
  }
  #row(j) {
    const act = (what, icon, label) => h('button', { class: 'tool', icon, title: label, 'aria-label': `${label}: ${j.name}`, onclick: () => lada.job(j.id, what) }), busy = j.state === 'working' || j.state === 'paused', note = h('small'), bar = busy ? h('progress', { max: 1, 'aria-label': `Progress of ${j.name}` }) : null;
    const tools = { waiting: () => [act('cancel', 'close', 'Remove')], working: () => [j.kind && j.kind !== 'download' ? null : act('pause', 'pause', 'Pause'), act('cancel', 'close', 'Cancel')], paused: () => [act('resume', 'play', 'Continue'), act('cancel', 'close', 'Cancel')], done: () => [j.quality === 'sound' || j.kind === 'gif' ? null : h('button', { class: 'tool', icon: 'play', title: 'Play', 'aria-label': `Play ${j.name}`, onclick: () => this.play(j.output) }), h('button', { class: 'tool', icon: 'folder', title: 'Show in folder', 'aria-label': `Show ${j.name} in its folder`, onclick: () => lada.reveal(j.output) }), act('remove', 'close', 'Remove from list')], failed: () => [act('retry', 'again', 'Try again'), act('remove', 'close', 'Remove from list')], cancelled: () => [act('retry', 'again', j.redraw && j.done ? 'Go on' : 'Try again'), act('remove', 'close', 'Remove from list')] }[j.state]();
    return { state: j.state, title: j.name + j.label, bar, note, el: h('li', { class: `job ${j.state}` }, h('div', { class: 'row' }, h('span', { class: 'name', title: j.input || j.address }, j.name, j.label ? h('em', {}, j.label) : null), ...tools), bar, note) };
  }
}
