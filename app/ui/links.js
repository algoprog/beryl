// SPDX-License-Identifier: AGPL-3.0
// "Open Link": the address of a page with a video is looked up, then the person chooses the quality, and whether to play or to download
// it. Of a page with many videos they choose one, or take them all.
import { bytes, clock, errorText, h, lada } from './lib.js';
import { dialog } from './dialogs.js';

let current = null; lada.on('program', (s) => current?.program(s));
/** The address in what was pasted or dropped, or "". */
export function addressIn(text) { const t = String(text || '').trim().split(/\s/)[0]; return /^https?:\/\/[^\s/]+\.?\S*$/i.test(t) || /^([\w-]+\.)+[a-z]{2,}\/\S+$/i.test(t) ? t : ''; }

/**
 * `address`: looked up at once. `found`: what is known about it already, with `quality` for the one to begin with. `settings.linkQuality`: the
 * size chosen last. `play(video, quality)`, `download(video, quality)`, and for all of a list `playAll(list, step)` and
 * `downloadAll(list, { step, sound })`; `keep(settings)`.
 */
const SOUND = 'sound', STEPS = [2160, 1440, 1080, 720, 480, 360];
export function linkDialog({ address = '', found = null, quality = '', settings, play, download, playAll, downloadAll, keep }) {
  if (current?.open()) { if (address) current.look(address); return; } // (not one that is just closing)
  let video = null, list = null, chosen = '', looked = found?.address || '', turn = 0, busy = false;
  const input = h('input', { type: 'text', class: 'address', placeholder: 'https://…', 'aria-label': 'Address of the video', spellcheck: 'false', autocomplete: 'off', autofocus: !found, value: looked || address, oninput: () => show(), onpaste: () => setTimeout(() => { if (addressIn(input.value)) look(); }) });
  const go = h('button', { type: 'button', onclick: () => look() }, 'Look Up'), note = h('span'), state = h('div', { class: 'link', role: 'status' }, h('i'), note), img = h('img', { alt: '' }), title = h('strong'), about = h('small'), back = h('button', { type: 'button', class: 'quiet', onclick: () => { turn++; lada.giveUp(); video = null; say(); show(); } }, 'Back to the list');
  const card = h('div', { class: 'found' }, h('div', { class: 'shot' }, img), h('div', {}, title, about, back)), sizes = h('div', { class: 'qualities', role: 'radiogroup', 'aria-label': 'Quality' }), entries = h('div', { class: 'entries' }), save = h('button', { type: 'button', onclick: () => { if (video) download(video, chosen); else downloadAll(list, { step: +most.value, sound: most.value === SOUND }); d.close(); } }), start = h('button', { class: 'primary' });
  const most = h('select', { 'aria-label': 'Quality of all of them', onchange: () => { if (+most.value) keep({ linkQuality: +most.value }); show(); } }, STEPS.map((s) => h('option', { value: String(s) }, `Up to ${s}p`)), h('option', { value: SOUND }, 'Only the sound')), each = h('div', { class: 'row each' }, h('span', {}, 'All of them:'), most); most.value = String(STEPS.find((s) => s <= settings.linkQuality) || STEPS.at(-1));
  const d = dialog(h('h1', {}, 'Open Link'), h('p', {}, 'The address of a page with a video, or of a video itself.'), h('div', { class: 'ask' }, input, go), state, entries, each, card, sizes, h('div', { class: 'row end' }, h('button', { type: 'button', style: 'margin-right:auto', class: 'quiet', onclick: () => d.close() }, 'Cancel'), save, start)); d.classList.add('wide');
  const same = () => input.value.trim() === looked;
  function say(text = '', bad = false) { busy = !!text && !bad; note.textContent = text; state.classList.toggle('bad', bad); state.hidden = !text; }
  function show() {
    const many = !!list && !video && !busy && same(), there = (!!video && !busy && same()) || many, mute = many ? most.value === SOUND : chosen === SOUND; go.disabled = !input.value.trim() || (busy && same()); card.hidden = sizes.hidden = !video || busy; entries.hidden = each.hidden = !list || !!video || busy; back.hidden = !list; save.disabled = !there; start.disabled = !there || mute; go.classList.toggle('primary', !there); start.classList.toggle('primary', there && !mute); save.classList.toggle('primary', there && mute);
    save.textContent = many ? `Download All ${list.entries.length}` : 'Download'; start.textContent = many ? 'Play All' : 'Play';
  }
  function qualities() {
    const l = [...video.qualities, ...(video.sound ? [{ ...video.sound, label: 'Only the sound' }] : [])]; chosen = (l.find((q) => q.id === (chosen || quality)) || l.find((q) => q.step && q.step <= settings.linkQuality) || video.qualities.at(-1) || l[0]).id;
    sizes.replaceChildren(...l.map((q) => h('label', { class: q.id === SOUND ? 'sound' : null }, h('input', { type: 'radio', name: 'quality', value: q.id, checked: q.id === chosen, onchange: () => { chosen = q.id; if (q.step) keep({ linkQuality: q.step }); show(); } }), h('b', {}, q.label || 'As it is'), q.bytes ? h('small', {}, bytes(q.bytes)) : q.id === SOUND ? h('small', {}, 'As a sound file') : null)));
  }
  const facts = () => { about.textContent = [video.site, video.length && clock(video.length)].filter(Boolean).join(' · '); };
  function take(a) {
    if (a.kind === 'failed') { say(a.code === 'signIn' && settings.browser ? `${a.error} Open its page in Chrome and use Beryl’s download button there.` : a.error, true); show(); return; } say();
    if (a.kind === 'list') { list = a; entries.replaceChildren(h('h2', {}, `${a.title ? `${a.title}: ` : ''}${a.entries.length} videos`), h('div', {}, a.entries.map((e, n) => h('button', { type: 'button', onclick: () => ask(() => lada.findEntry(a.id, n)) }, h('span', {}, e.title), h('em', {}, e.length ? clock(e.length) : ''))))); show(); start.focus(); return; }
    video = a; chosen = ''; title.textContent = a.title; img.hidden = true; facts(); qualities(); show(); start.focus(); const mine = turn;
    lada.findMore(a.id).then((m) => { if (mine !== turn || !d.isConnected) return; if (m.length && !video.length) { video.length = m.length; facts(); } if (m.label !== undefined && video.qualities.length === 1 && m.label) { video.qualities[0].label = m.label; qualities(); } if (m.picture) { img.src = URL.createObjectURL(new Blob([m.picture])); img.onload = () => URL.revokeObjectURL(img.src); img.hidden = false; } }, () => {});
  }
  async function ask(get) { const mine = ++turn; video = null; say('Looking for the video…'); show(); let a; try { a = await get(); } catch (e) { a = { kind: 'failed', error: errorText(e) }; } if (mine === turn && d.isConnected) take(a); }
  function look(text) { if (text) input.value = text; const a = input.value.trim(); if (!a) return; looked = a; list = null; ask(() => lada.find(a)); }
  const me = current = { look, open: () => d.open, program: (s) => { if (busy && s.phase === 'fetching') note.textContent = s.all && s.got < s.all ? `Fetching the program that finds videos, only once: ${bytes(s.got)} of ${bytes(s.all)}` : s.got ? 'Getting it ready, a few seconds more…' : 'Fetching the program that finds videos, only once…'; else if (busy) note.textContent = 'Looking for the video…'; } };
  d.querySelector('form').addEventListener('submit', (e) => { if (busy || !same() || !(video || list)) { e.preventDefault(); look(); } else if (start.disabled) e.preventDefault(); else if (video) play(video, chosen); else playAll(list, +most.value); }); d.addEventListener('close', () => { turn++; if (current === me) { current = null; lada.giveUp(); } });
  say(); if (found) take(found); else { show(); if (address) look(); }
}
