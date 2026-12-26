// SPDX-License-Identifier: AGPL-3.0
import { choice, clock, errorText, fileName, h, lada, parseClock } from './lib.js';

export { open as dialog };
function open(...content) {
  const d = h('dialog', {}, h('form', { method: 'dialog' }, ...content)); d.addEventListener('close', () => d.remove()); d.addEventListener('pointerdown', (e) => { if (e.target === d) d.close(); }); document.body.append(d); d.showModal(); return d;
}
const field = (label, control, note) => { const id = control.id || (control.id = 'f' + Math.random().toString(36).slice(2, 8)); return h('div', { class: 'field' }, control.matches('select, input') ? h('label', { for: id }, label) : h('span', { class: 'label' }, label), control, note ? h('small', {}, note) : null); };

const formats = [['mp4:hevc', 'MP4 with HEVC', 'Small files. Plays on Apple devices and most others made since 2017.'], ['mp4:h264', 'MP4 with H.264', 'Larger files. Plays everywhere.'], ['mkv:hevc', 'MKV with HEVC', 'Keeps every sound track and subtitle exactly as it is.'], ['mov:prores', 'MOV with ProRes 422', 'For editing. Very large files.']];

/** Asks how to convert `files` ([{ path, duration }]) and puts them in the queue. `at`: the player's position, for the range. `parts`: what is switched on at first. `without`: why pictures can't be improved here. */
export function convertDialog(files, settings, { at, parts, without, added }) {
  const on = { restore: !without && parts.restore, upscale: !without && parts.upscale, smooth: !without && parts.smooth }, what = h('div', { class: 'parts', role: 'group', 'aria-label': 'Picture' }, [['restore', 'Restore'], ['upscale', 'Super-resolution'], ['smooth', '60 fps']].map(([k, t]) => h('label', { class: 'part' }, h('input', { type: 'checkbox', checked: on[k], disabled: !!without, onchange: (e) => { on[k] = e.target.checked; } }), t)));
  const one = files.length === 1 ? files[0] : null, o = { format: `${settings.format}:${settings.codec}`, quality: settings.quality, folder: settings.folder }; if (!formats.some((f) => f[0] === o.format)) o.format = formats[0][0];
  const hint = h('small'), levels = choice('Quality', [[0.5, 'Smaller'], [0.65, 'Balanced'], [0.8, 'Best']], o.quality, (v) => { o.quality = v; });
  const format = h('select', { onchange: (e) => { o.format = e.target.value; show(); } }, formats.map(([v, t]) => h('option', { value: v, selected: v === o.format }, t))), show = () => { hint.textContent = formats.find((f) => f[0] === o.format)[2]; for (const i of levels.querySelectorAll('input')) i.disabled = o.format === 'mov:prores'; };
  const place = h('div', { class: 'path' }), folder = h('div', {}, place, h('div', { class: 'row', style: 'margin-top:6px' }, h('button', { type: 'button', onclick: async () => { const f = await lada.folderDialog(); if (f) { o.folder = f; where(); } } }, 'Choose…'), h('button', { type: 'button', class: 'quiet', onclick: () => { o.folder = ''; where(); } }, 'Next to the original'))), where = () => { place.textContent = o.folder || 'Next to the original'; folder.querySelector('.quiet').hidden = !o.folder; };
  const from = h('input', { type: 'text', value: '0:00', 'aria-label': 'Start' }), to = h('input', { type: 'text', value: clock(one?.duration || 0), 'aria-label': 'End' }), now = (i) => h('button', { type: 'button', class: 'quiet', title: `Use the current position, ${clock(at)}`, onclick: () => { i.value = clock(at); check(); } }, 'Now');
  const check = () => { const a = parseClock(from.value), b = parseClock(to.value), ok = (i, good, text) => { i.setCustomValidity(good ? '' : text); return good; }; return ok(from, a >= 0 && !(a >= one.duration), 'Not a time in this video, like 1:30') & ok(to, Number.isNaN(a) || b > a, 'The end has to come after the start'); }; from.oninput = to.oninput = check;
  const range = one?.duration ? h('div', { class: 'row' }, from, at >= 0 ? now(from) : null, 'to', to, at >= 0 ? now(to) : null) : null;
  const d = open(h('h1', {}, one ? `Convert “${fileName(one.path)}”` : `Convert ${files.length} videos`), h('p', {}, 'The original stays as it is; a new file is made.'), field('Picture', what, without || 'Super-resolution makes it twice as wide and high, at most 4K. 60 fps is for videos with fewer pictures a second. Both take longer and give larger files.'), field('Format', format), h('div', { class: 'field', style: 'margin-top:4px' }, hint), field('Quality', levels), range ? field('Part', range) : null, field('Save', folder),
    h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => d.close() }, 'Cancel'), h('button', { class: 'primary', value: 'go', autofocus: true }, 'Convert')));
  hint.style.gridColumn = 2; show(); where(); d.querySelector('form').addEventListener('submit', async (e) => {
    if (range && !check()) { e.preventDefault(); return; } const [container, codec] = o.format.split(':'); let part = {}; if (range) { const a = parseClock(from.value), b = parseClock(to.value); part = { start: a > 0 ? a : 0, end: b < Math.floor(one.duration) ? b : 0 }; }
    Object.assign(settings, await lada.setSettings({ format: container, codec, quality: o.quality, folder: o.folder, ...(!without && { convertParts: on }) })); await lada.convert(files.map((f) => ({ path: f.path, duration: f.duration || 0, ...part })), { ...on, format: container, codec, quality: o.quality, folder: o.folder, suffix: on.restore ? settings.suffix : ' (enhanced)' }); added();
  });
}

/** How to add the extension to Chrome. `there()`: whether it has answered; `save(settings)`. Returns what to call when that changes. */
export function browserDialog({ there, save }) {
  const note = h('span'), state = h('div', { class: 'link', role: 'status' }, h('i'), note), folder = h('button', { type: 'button', autofocus: true, onclick: () => lada.browserFolder().catch((e) => { note.textContent = errorText(e); }) }, lada.platform === 'darwin' ? 'Show in Finder' : 'Show Folder'), copy = h('button', { type: 'button', onclick: async () => { await lada.browserAddress(); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1500); } }, 'Copy');
  const update = () => { state.classList.toggle('good', there()); note.textContent = there() ? 'Chrome is connected. Play a video on a website and it starts by itself.' : 'Waiting for Chrome…'; };
  const d = open(h('h1', {}, 'Set up Chrome'), h('p', {}, 'Once, in about a minute. Browsers built like Chrome, such as Edge and Brave, should work the same way.'),
    h('ol', { class: 'steps' }, h('li', {}, h('span', {}, 'Have the folder “Chrome extension” ready.'), folder), h('li', {}, h('span', {}, 'Open ', h('code', {}, 'chrome://extensions'), ' in Chrome.'), copy), h('li', {}, h('span', {}, 'Switch on “Developer mode” there, at the top right, and leave it on.')), h('li', {}, h('span', {}, 'Drag the folder onto that page.'))), state,
    h('p', { style: 'margin-top:14px' }, 'Copy-protected videos, as on Netflix, stay as they are. Nothing you watch leaves this computer.'), h('div', { class: 'row end' }, h('button', { class: 'primary' }, 'Done')));
  update(); save({ browser: true }); d.addEventListener('close', () => { browserDialog.update = null; }); browserDialog.update = update;
}

/** `updates`: the row for new versions (updates.js). `tour()`: starts it. */
export function settingsDialog(settings, { version, engine, changed, forget, browser, updates, tour }) {
  const save = async (s) => { try { Object.assign(settings, await lada.setSettings(s)); changed(s); } catch (e) { note.textContent = errorText(e); } }, note = h('small', { role: 'status' });
  const news = updates(save), history = h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: settings.history, onchange: (e) => save({ history: e.target.checked }) });
  const d = open(h('h1', {}, 'Settings'), field('Finding', choice('Finding', [['fast', 'Fast'], ['accurate', 'Accurate']], settings.detector, (v) => save({ detector: v })), 'Accurate looks harder for pixelated areas and takes more of this computer. Fast finds nearly all of them. Pixelated faces are always left as they are.'),
    field('Chrome', h('div', { class: 'row' }, h('input', { type: 'checkbox', role: 'switch', class: 'switch', 'aria-label': 'Improve videos in Chrome', checked: settings.browser, onchange: (e) => save({ browser: e.target.checked }) }), h('button', { type: 'button', class: 'quiet', onclick: () => { d.close(); browser(); } }, settings.browserSet ? 'Set Up Again…' : 'Set Up…')), `Improves videos on websites too. This app has to stay open for it${lada.platform === 'linux' ? '' : '; its window may be closed'}.`),
    field('History', history, 'Keeps a list of the videos you opened, where you stopped, and the subtitles you made for them. On this computer only.'), h('div', { class: 'field', style: 'margin-top:8px' }, h('span'), h('div', {}, h('button', { type: 'button', onclick: forget }, 'Clear History'))),
    field('Updates', news.control, news.note),
    field('About', h('div', { class: 'path' }, `Beryl ${version}${engine.device ? ` on ${engine.device}` : ''}`), null), h('div', { class: 'field', style: 'margin-top:4px' }, h('small', {}, 'Built on the open models of the Lada project, not made or endorsed by its authors. Free software under the AGPL 3.0. Nothing you open leaves this computer.')), note,
    h('div', { class: 'row end' }, h('button', { type: 'button', class: 'quiet', style: 'margin-left:-8px', onclick: () => { d.close(); tour(); } }, 'Take the Tour'), h('button', { type: 'button', class: 'quiet', style: 'margin-right:auto', onclick: () => lada.external('https://github.com/ladaapp/lada') }, 'Lada on GitHub'), h('button', { class: 'primary' }, 'Done'))); d.addEventListener('close', news.gone);
}

export function shortcutsDialog(mac) {
  const mod = mac ? '⌘' : 'Ctrl', groups = [
    ['Playing', [[['Space'], 'Play or pause'], [['←', '→'], 'Back or forward 5 seconds'], [['J', 'L'], 'Back or forward 10 seconds'], [['0 – 9'], 'Jump to 0% … 90%'], [[',', '.'], 'One picture back or forward'], [['<', '>'], 'Slower or faster'], [['A', 'B'], 'Repeat from here, to here'], [mac ? ['fn', '↑', '↓'] : ['Page ↑', 'Page ↓'], 'Chapter before or after'], [['P', 'N'], 'Video before or after'], [['↑', '↓'], 'Volume'], [['M'], 'Mute']]],
    ['Picture', [[['C'], 'Compare with the original'], [['O'], 'Show the original'], [['R'], 'Restoring on or off'], [['S'], 'Super-resolution on or off'], [['H'], '60 fps on or off'], [['F'], 'Full screen'], [['Esc'], 'Leave full screen, or close']]],
    ['Subtitles', [[['V'], 'On or off'], [['Z', 'X'], '0.1 s earlier or later']]],
    ['Opening', [[[mod, 'O'], 'A video'], [[mod, 'U'], 'A link'], [[mod, 'T'], 'Subtitles'], [[mod, 'P'], 'Speed, repeating and chapters'], [[mod, 'L'], 'Playlist'], [[mod, 'J'], 'Downloads and conversions']]]];
  const group = ([name, rows]) => [h('h2', {}, name), h('div', { class: 'keys' }, rows.map(([k, t]) => [h('kbd', {}, k.map((x) => h('span', {}, x))), h('div', {}, t)]))];
  const d = open(h('h1', {}, 'Keyboard'), h('div', { class: 'groups' }, h('div', {}, group(groups[0]), group(groups[2])), h('div', {}, group(groups[1]), group(groups[3]))), h('div', { class: 'row end' }, h('button', { class: 'primary' }, 'Done'))); d.classList.add('wider'); d.scrollTop = 0; // (its button at the end has the focus)
}
