// SPDX-License-Identifier: AGPL-3.0
import { $, clock, errorText, h, icon, keyOn, lada, picture, setIcon } from './lib.js';
import { Controls } from './controls.js';
import { browserDialog, convertDialog, settingsDialog, shortcutsDialog } from './dialogs.js';
import { held, without as nothingIn } from './folder.js';
import { Cuts, joinDialog } from './join.js';
import { addressIn, linkDialog } from './links.js';
import { mediaKeys } from './mediakeys.js';
import { Own } from './own.js';
import { Panel } from './panel.js';
import { Phone } from './phone.js';
import { pictureTab } from './panel-picture.js';
import { playbackTab } from './panel-playback.js';
import { playlistTab } from './panel-playlist.js';
import { saveTab } from './panel-save.js';
import { soundTab } from './panel-sound.js';
import { subtitlesTab } from './panel-subtitles.js';
import { isPicture, photoDialog, photosDialog } from './photos.js';
import { Player } from './player.js';
import { keyOf, Playlist } from './playlist.js';
import { Queue } from './queue.js';
import { MEMORY } from './redraw.js';
import { Saver } from './save.js';
import { Sleep } from './sleep.js';
import { Small } from './small.js';
import { wakeSound } from './sound.js';
import { isSubtitle, Subtitles } from './subtitles.js';
import { Tour } from './tour.js';
import { Tv } from './tv.js';
import { News } from './updates.js';

const own = new Own(), player = begin(), body = document.body; let settings = {}, recent = [], version = '', memory = 0, toastTimer = 0, browser = false /* the extension for Chrome has answered */, gone = null /* Beryl is hidden: see vanish */;
addEventListener('message', (e) => { if (e.source === window && e.data === 'lada-port') player.port = e.ports[0]; });
const save = (s) => { Object.assign(settings, s); lada.setSettings(s); }, subs = player.subtitles = new Subtitles(player, $('#subs'), { save, say: toast, chosen: () => stamp(), offer: () => makeSubtitles() });
const list = new Playlist((l) => { clearTimeout(list.timer); list.timer = setTimeout(() => lada.keepPlaylist(l), 400); });
const controls = new Controls(player, subs, { list, go, leave, save, say: toast, small: () => small, saver: () => saver, tv: () => tv, convert: () => convertThis() });
const sleep = new Sleep(player, { say: toast, stamp: () => stamp(), stop: () => tv.stop() }), cuts = new Cuts(player), saver = new Saver({ cuts, player, controls, say: toast, small: () => small, queue: () => queue, mark: () => panel.show('save') }), queue = new Queue({ play: (path) => { queue.toggle(false); play(path); }, add: pickToConvert, opened: () => panel.close() }), forSubtitles = subtitlesTab(subs, { button: $('#subsButton'), add: pickSubtitles, kept: () => settings.history }), tune = $('#tuneButton'), panel = new Panel($('#panel'), [forSubtitles, soundTab(player, { button: tune, controls }), pictureTab(player, { button: tune, controls }), playbackTab(player, list, { button: tune, part: (which) => controls.mark(which), sleep }), playlistTab(list, player, { button: $('#listButton'), add: pickToAdd, play: playOne, known: (x) => seen(x.path, x.web?.item) }), saveTab(player, { button: tune, part: (which) => controls.mark(which), saver, cuts, join: joinParts, redraw: () => convertThis(player.part), small: () => memory < MEMORY })], { opened: () => { small.back(); queue.toggle(false); tv.toggle(false); } });
const small = new Small({ player, controls, subs, say: toast, keys, before: () => { if (inDialog()) return false; if (player.tv) { toast('Not while the video is on a TV'); return false; } panel.close(); queue.toggle(false); if (player.split) controls.compare(false); }, shut: () => { player.pause(); stamp(); lada.close(); } });
const tv = new Tv({ player, controls, subs, say: toast, before: () => { small.back(); panel.close(); queue.toggle(false); } });
const phone = new Phone({ player, controls, list, recent: () => recent, play, playOne, go, watch: (v, quality) => watch(v, quality), watchAll: (l, step) => watchAll(l, step), before: () => { for (const d of document.querySelectorAll('dialog[open]')) d.close(); queue.toggle(false); } });
const tour = new Tour({ player, controls, panel, subs, play: (path, known) => play(path, undefined, known), leave, save, say: toast });
body.dataset.platform = lada.platform; setIcon($('#queueButton'), 'queue'); setIcon($('#settingsButton'), 'settings');

/** The player, or what is wrong when the browser part of the app can not draw at all. */
function begin() { try { return new Player($('#video'), $('#beside'), $('#canvas'), own); } catch (e) { $('#home').replaceChildren(Object.assign($('#engineNote'), { hidden: false, textContent: 'The graphics driver of this computer doesn’t let Beryl show videos. Installing its newest version usually helps.' })); throw e; } }
function toast(text, action, run, seconds = 5.2) { const t = $('#toast', small.on ? small.window.document : document); clearTimeout(toastTimer); t.replaceChildren(text, ...(action ? [h('button', { onclick: () => { t.hidden = true; run(); } }, action)] : [])); t.hidden = false; toastTimer = setTimeout(() => { t.hidden = true; }, seconds * 1000); }

// ---- watching ----
/** How a video was left. `item`: which one of a page with several. */
const seen = (path, item) => recent.find((r) => r.path === path && (!item || !r.web?.item || r.web.item === item));
/** `how`: what is known about a video on a website, whose page `path` is then. `known`: how it was left, or with `here` where it is now, in Chrome. */
async function play(path, how, known = seen(path, how?.item)) {
  if (!how && isPicture(path)) { enhance([path]); return; }
  if (tour.on && path !== tour.path) tour.end(); const at = known?.here > 1 ? known.here : known?.time > 20 && known.time < known.duration - 20 ? known.time : 0; if (!how && known?.web) how = { ...known.web, name: known.name }; stamp(); body.dataset.view = 'player'; $('#title').textContent = how?.name || path.split(/[\\/]/).pop(); document.title = $('#title').textContent; const item = { path, name: $('#title').textContent, ...(how && { web: how }) }; if (tour.on || how?.unkept) list.off = true; else list.open(item); controls.show(); subs.known = known?.subtitles; own.open(known?.own); await player.open(path, at, how);
  if (player.file?.path !== path || player.error) return; if (how) $('#title').textContent = document.title = player.file.name; if (!list.off) list.learn(keyOf(item), { duration: player.duration, ...(how && { name: player.file.name }) }); stamp(at); if (at) toast(`Continuing at ${clock(at)}`, 'Start over', () => player.seek(0));
}
/** One of the playlist. */
function playOne(x) { if (player.file && !player.error && keyOf(x) === list.at) player.play(); else play(x.path, x.web && { ...x.web, name: x.name }); }
/** The video that comes next, or the one before. */
function go(n) { if (body.dataset.view !== 'player' || tour.on) return; const x = n > 0 ? list.next : list.previous; if (x) playOne(x); else toast(n > 0 ? 'There is no next video' : 'There is no video before this one'); }
mediaKeys(player, () => !gone, (n) => { const x = tour.on ? null : n > 0 ? list.next : list.previous; if (x) playOne(x); else player.seek(player.time + 10 * n); });
/** At the end of a video. Only with "Repeat: Playlist" the next one starts by itself. */
player.addEventListener('over', () => { if (sleep.over() || list.repeat !== 'all' || tour.on || list.off || $('#seek').classList.contains('drag')) return; const x = list.next; if (x) playOne(x); else player.play(); /* it is the only one */ });
function leave() { if (tour.on && !tour.ending) { tour.end(); return; } small.back(); stamp(); tv.toggle(false); tv.stop(); player.close(); controls.hide(); panel.close(); body.dataset.view = 'home'; $('#title').textContent = ''; document.title = 'Beryl'; $('#toast').hidden = true; lada.fullscreen(false); lada.playing(false); if (sleep.on) { sleep.set(''); toast('The sleep timer is off'); } refresh(); }
/** Notes where the video is, for the list of recent ones. */
function stamp(time) {
  const f = player.file; if (!f?.info || !settings.history || player.error || tour.on || f.web?.unkept) return; const d = player.duration, t = time ?? (player.ended ? 0 : player.time), item = { path: f.path, name: f.name, time: t, duration: d, ...(f.web && { web: { step: f.web.step, item: f.web.item } }), ...(subs.kept && { subtitles: subs.kept }), own: own.kept }; lada.remember(item); recent = [{ ...recent.find((r) => r.path === f.path), ...item }, ...recent.filter((r) => r.path !== f.path)].slice(0, 24);
}
setInterval(() => { if (player.playing && !player.waiting) stamp(); }, 10000); own.addEventListener('change', () => { clearTimeout(own.timer); own.timer = setTimeout(() => stamp(), 800); }); player.video.addEventListener('volumechange', () => { if (gone || sleep.fading) return; settings.volume = player.video.volume; settings.muted = player.video.muted; clearTimeout(settings.timer); settings.timer = setTimeout(() => lada.setSettings({ volume: settings.volume, muted: settings.muted }), 400); });

// ---- away with it ----
/** Nothing of Beryl is to be seen or heard any more, at once, until somebody comes back to it. */
function vanish() {
  if (gone) return; const { video } = player; gone = { muted: video.muted, played: player.playing }; for (const w of [window, small.window]) w?.document.body.classList.add('gone'); document.title = 'Beryl'; tv.stop(); /* it goes dark, too */ player.pause(); video.muted = true; if (small.on && lada.platform !== 'darwin') small.back(true); /* the way back is then in the bar with the other programs */ stamp(); lada.vanish();
}
lada.on('seen', () => {
  if (!gone) return; const { muted, played } = gone; gone = null; phone.back(); for (const w of [window, small.window]) w?.document.body.classList.remove('gone'); if (!player.file) { player.video.muted = muted; return; } document.title = $('#title').textContent; if (muted) return; const loud = () => { player.video.muted = false; if (played) player.play(); }; toast(played ? 'Paused and muted' : 'Muted', played ? 'Go On' : 'Sound On', loud, 12);
});

// ---- home ----
function refresh() {
  const list = $('#recent ul'); $('#recent').hidden = !recent.length;
  list.replaceChildren(...recent.map((r) => {
    const img = h('img', { alt: '', loading: 'lazy' }); img.hidden = true; picture(r.path, r.time > 5 ? r.time : Math.min(20, r.duration * 0.1)).then((u) => { img.src = u; img.hidden = false; }, () => {});
    return h('li', {}, h('button', { class: 'film', title: r.path, onclick: () => play(r.path) }, h('span', { class: 'shot' }, img, h('em', {}, clock(r.duration)), r.time > 20 ? h('i', { style: `width:${Math.min(100, r.time / r.duration * 100)}%` }) : null), h('span', { class: 'name' }, r.name), r.web ? h('span', { class: 'site' }, new URL(r.path).hostname.replace(/^www\./, '')) : null), h('button', { class: 'tool', icon: 'close', title: 'Remove from this list', 'aria-label': `Remove ${r.name} from this list`, onclick: () => { recent = recent.filter((x) => x !== r); lada.forget(r.path); refresh(); } }));
  }));
  listed();
}
/** The playlist that the person has put together, to go on with. */
function listed() {
  const l = list.line, at = list.current || l[0], n = l.length, was = at && seen(at.path, at.web?.item), done = !!was && was.time === 0 && was.duration > 0, to = done ? list.next || at : at; $('#listed').hidden = !list.made || !n; if (!at) return;
  $('#listedNote').textContent = `${n} video${n > 1 ? 's' : ''}. ${done && to !== at ? 'Next' : 'At'}: ${to.name}`; $('#listedGo').onclick = () => playOne(to);
}
function forgetAll() { recent = []; lada.forget(''); refresh(); }
function engineState(s) { player.engineState(s); subs.engineState(s); const n = $('#engineNote'); n.hidden = (s.phase === 'ready' && !s.without) || s.phase === 'off'; n.classList.toggle('bad', s.phase === 'failed'); n.textContent = s.without && s.phase === 'ready' ? `Videos play here, but can’t be restored, sharpened or smoothed. ${s.without}` : s.phase === 'failed' ? `Restoring isn’t possible: ${s.error}` : `Preparing the models, ${Math.round((s.done || 0) * 100)}%. The first start takes longest.`; if (s.phase === 'loading') { n.hidden = true; clearTimeout(engineState.timer); engineState.timer = setTimeout(() => { n.hidden = player.engine.phase !== 'loading'; }, 900); } }

// ---- videos in Chrome ----
function web() { const { browser: on, browserSet: set } = settings; $('#webSwitch').hidden = !set && !on; $('#webSwitch').checked = on; $('#webSetup').hidden = on && browser || set && !on; $('#webNote').textContent = on && browser ? `Connected. Videos on websites are improved while you watch them, ${lada.platform === 'linux' ? 'as long as Beryl is open' : 'also when this window is closed'}.` : on ? 'Waiting for Chrome. Is it open, and is the extension in it?' : set ? 'Off. Videos on websites play as they are.' : 'The same for videos you watch on websites, live in the browser.'; browserDialog.update?.(); }
const setUpBrowser = () => browserDialog({ there: () => browser, save: (s) => { Object.assign(settings, s); lada.setSettings(s); web(); } }); $('#web > i').innerHTML = icon('globe'); $('#webSetup').addEventListener('click', setUpBrowser); $('#webSwitch').addEventListener('change', (e) => { settings.browser = e.target.checked; lada.setSettings({ browser: settings.browser }); web(); });
lada.on('browser', (there) => { browser = there; settings.browserSet = true; web(); }); lada.on('settings', (s) => { Object.assign(settings, s); player.want({ restore: s.restore, upscale: s.upscale, smooth: s.smooth }); web(); }); // changed in the browser
/** A video that somebody opens here from its page. */
lada.on('watch', ({ video: v, time, unkept }) => { lada.taken(); for (const d of document.querySelectorAll('dialog[open]')) d.close(); queue.toggle(false); play(v.address, { id: v.id, step: settings.linkQuality, name: v.title, item: v.item, unkept }, { ...seen(v.address, v.item), here: time }); });

// ---- converting ----
/** `redraw`: with FlashVSR at first. `whole`: the folder that they are from. */
function convert(files, { at = -1, parts = settings.convertParts, redraw = false, whole } = {}) { convertDialog(files, settings, { at, parts, whole, without: player.engine.without, flash: player.engine.withoutRedraw === '' ? { memory, chosen: redraw } : null, added: () => queue.toggle(true) }); }
/** The video that is open, or the marked part of it, with FlashVSR. */
function convertThis(part) {
  const f = player.file; if (!f?.info) return; if (f.web) { openLink('', { found: f.web, quality: f.web.quality }); if (part) toast('Download this video first. FlashVSR can convert it then.', '', null, 9); return; } player.pause(); convert([{ path: f.path, duration: player.duration, own: own.kept, info: f.info, part: part && [player.since(part.from), player.since(Math.min(part.to, player.duration))] }], { at: player.time, parts: part ? { ...player.wants, upscale: true } : player.wants, redraw: !!part });
}
/** Asks how the parts in the list are to become one video. */
function joinParts() {
  const f = player.file; if (!f?.info || cuts.list.length < 2) return; player.pause(); const parts = cuts.list.map((c) => [c.start, c.end]);
  joinDialog({ cuts, web: !!f.web, early: lada.cutEarly(f.path, saver.codecs, parts), same: () => saver.join(), exact: () => convert([{ path: f.path, duration: player.duration, own: own.kept, info: f.info, parts }], { parts: player.wants }) });
}
/** A video that plays comes first: while little of it is ready, FlashVSR leaves the graphics chip to it. */
let spared = false; setInterval(() => { const on = !!player.file?.info && !player.error && player.ease < (spared ? 12 : 8) && queue.jobs.some((j) => j.redraw && j.state === 'working'); if (on !== spared) { spared = on; lada.engine('rest', { on }); } }, 700);
async function pickToConvert() { const files = await lada.openDialog(true, true); if (files.length) toConvert(files); }
async function pickFolder() { const l = await lada.folderDialog(true); if (l.length) toConvert(l); }
const withOwn = (path) => ({ path, own: seen(path)?.own }); let looked = 0;
/** Asks how to convert all videos in folders. False when there is no folder among these. */
async function toFolder(paths) {
  const turn = ++looked, slow = setTimeout(() => toast('Looking for the videos in it…', '', null, 60), 400); let f; try { f = await lada.folder(paths); } finally { clearTimeout(slow); } if (turn !== looked) return true; if (!f) return false; $('#toast').hidden = true;
  const no = nothingIn(f); if (no) { const p = await lada.photosIn(paths); if (p.files.length) enhanceAll(p); else toast(no); } else if (!inDialog()) { player.pause(); convert(f.videos.map(withOwn), { whole: f }); } return true;
}
async function toConvert(paths) { if (paths.every(isPicture)) { enhance(paths); return; } if (await toFolder(paths)) return; const of = withOwn; if (paths.length > 1) return convert(paths.map(of)); try { const f = await lada.open(paths[0]); convert([{ ...of(f.path), duration: f.info.duration, info: f.info }]); } catch (e) { toast(errorText(e)); } }
// ---- pictures ----
async function pickPictures() { const l = await lada.openDialog(true, true, true); if (l.length) enhance(l); }
/** Pictures, and those in folders: one is shown before and after, several go to the list. */
async function enhance(paths) { const p = await lada.photosIn(paths); if (p.files.length) enhanceAll(p); else toast(p.made ? 'The pictures in there are all copies that Beryl has made' : 'There is no picture in there'); }
async function enhanceAll({ files, made, more }) {
  if (inDialog()) return; const { without, withoutRedraw } = player.engine; if (without) { toast(`Pictures can’t be enhanced on this computer. ${without}`, '', null, 9); return; } const flash = withoutRedraw === '' ? { memory } : null; small.back(); player.pause(); if (files.length > 1) { photosDialog(files, { settings, save, flash, made, more, added: () => queue.toggle(true) }); return; }
  try { await photoDialog(files[0], { settings, save, flash, say: toast }); } catch (e) { toast(errorText(e)); }
}
/** Asks for an address, or says what there is at this one. */
function openLink(address = '', more = {}) { linkDialog({ address, settings, keep: save, play: watch, download: (v, quality) => lada.download(v.id, quality).then(() => queue.toggle(true), (e) => toast(errorText(e))), downloadAll: (l, how) => lada.downloadAll(l.id, how).then(() => queue.toggle(true), (e) => toast(errorText(e))), playAll: watchAll, ...more }); }
/** Plays a video that was looked up, or all of a list. */
function watch(v, quality) { play(v.address, { id: v.id, quality, name: v.title, item: v.item, step: v.qualities.find((q) => q.id === quality)?.step }); }
function watchAll(l, step) { playOne(list.take(l.entries.map((e) => ({ path: e.address, name: e.title, duration: e.length, web: { step, item: e.item }, picture: e.picture })))); }
async function pickToPlay() { const [f] = await lada.openDialog(false); if (f) play(f); }
/** Puts videos, or all of a folder, into the playlist. */
async function addToList(paths) { const l = await lada.videosIn(paths), n = l.length && list.add(l); toast(n ? `${n} video${n > 1 ? 's' : ''} added to the playlist` : l.length ? 'Already in the playlist' : 'There is no video in there'); if (n && body.dataset.view === 'home') listed(); }
async function pickToAdd() { const l = await lada.openDialog(true); if (l.length) addToList(l); }
async function pickSubtitles() { const f = player.file; if (!f?.info) { toast('Open a video first, then its subtitles'); return; } const s = await lada.subtitleDialog(f.path); if (s) subs.add(s); }
function makeSubtitles() { if (!player.file?.info) { toast('Open a video first'); return; } panel.show('subtitles'); forSubtitles.make(); }
/** Files dropped on the window: subtitles go to the video they come with, or to the one that is open. Pictures among videos are left out: most of them are covers. */
async function dropped(files) {
  const rest = files.filter((f) => !isPicture(f)); if (!rest.length) { enhance(files); return; } files = rest; const texts = files.filter(isSubtitle), videos = files.filter((f) => !isSubtitle(f)); if (videos.length && await toFolder(videos)) return; if (videos.length > 1 || (videos.length && !$('#queue').hidden)) { toConvert(videos); return; } if (videos.length) await play(videos[0]); if (!texts.length) return;
  if (!player.file?.info) { toast('Open a video first, then its subtitles'); return; } for (const f of texts) await subs.add(f);
}
$('#canvas').addEventListener('click', (e) => { if (panel.open) { panel.close(); e.stopImmediatePropagation(); } }, true); // a click beside the panel only closes it

// ---- wiring ----
$('#openButton').addEventListener('click', pickToPlay); $('#linkButton').addEventListener('click', () => openLink()); $('#convertButton').addEventListener('click', pickToConvert); $('#photosButton').addEventListener('click', pickPictures); $('#forgetAll').addEventListener('click', forgetAll); $('#listed > i').innerHTML = icon('list'); setIcon($('#listedClear'), 'close'); $('#listedClear').addEventListener('click', () => { list.clear(); listed(); });
const news = new News({ automatic: () => settings.update, playing: () => player.file && !player.file.web ? player.file.path : '', say: toast }), openSettings = () => settingsDialog(settings, { tour: () => tour.start(), updates: (save) => news.row(save), version, engine: player.engine, forget: () => { list.clear(!!player.file); forgetAll(); toast('History cleared'); }, changed: (s) => { if (s.detector) player.redo(); if (!settings.history) { recent = []; refresh(); } web(); }, browser: setUpBrowser, phone: () => phone.open() }); $('#settingsButton').addEventListener('click', openSettings);
const inDialog = () => !!$('dialog[open]');
lada.on('menu', (id) => { if (id === 'vanish') { vanish(); return; } if (inDialog()) return; if (tour.on && !/^(restore|upscale|smooth|compare|original|turn.*|mirror|zoom.*|small)$/.test(id)) tour.end(); if (small.on && !/^(small|savePicture|restore|upscale|smooth|original|turn.*|mirror|zoom.*|next.*|previous.*|faster|slower|part.*|awake)$/.test(id)) small.back(); ({ small: () => small.toggle(), tv: () => { if (player.file) tv.toggle(); else toast('Open a video first'); }, savePicture: () => saver.picture(), savePart: () => player.file && panel.toggle('save'), saveOverview: () => saver.overview(), vanish, awake: () => sleep.more(), sleepTimer: () => { if (!player.file) return; panel.show('playback'); $('#sleepTimer').scrollIntoView({ block: 'nearest' }); }, tour: () => tour.start(), open: pickToPlay, openLink: () => openLink(), convertFiles: pickToConvert, convertFolder: pickFolder, enhance: pickPictures, queue: () => queue.toggle(), addSubtitles: pickSubtitles, makeSubtitles, subtitles: () => player.file && panel.toggle('subtitles'), sound: () => player.file && panel.toggle('sound'), picture: () => player.file && panel.toggle('picture'), turnRight: () => player.file && controls.spin(90), turnLeft: () => player.file && controls.spin(-90), mirror: () => player.file && controls.flip(), zoomIn: () => controls.zoom(controls.zoomed * 1.1), zoomOut: () => controls.zoom(controls.zoomed / 1.1), zoomOff: () => controls.zoom(1), playback: () => player.file && panel.toggle('playback'), playlist: () => player.file && panel.toggle('playlist'), addToList: pickToAdd, next: () => go(1), previous: () => go(-1), nextChapter: () => player.file && controls.turn(1), previousChapter: () => player.file && controls.turn(-1), partFrom: () => controls.mark('from'), partTo: () => controls.mark('to'), partNone: () => controls.mark(''), faster: () => player.file && controls.pace(1), slower: () => player.file && controls.pace(-1), settings: openSettings, updates: () => { openSettings(); news.do('look'); }, shortcuts: () => shortcutsDialog(lada.platform === 'darwin'), phone: () => phone.open(), compare: () => player.file && controls.compare(), original: () => player.file && controls.original(), restore: () => controls.part('restore'), upscale: () => controls.part('upscale'), smooth: () => controls.part('smooth') })[id]?.(); });
lada.on('engine', engineState); lada.on('update', (u) => news.set(u)); lada.on('making', (m) => subs.made(m)); lada.on('jobs', (l) => { queue.set(l); saver.jobs(l); }); lada.on('openFiles', (l) => { $('dialog.welcome')?.close(); if (l.length > 1) toConvert(l); else play(l[0]); }); lada.on('fullscreen', (on) => { body.classList.toggle('full', on); controls.update(); });
addEventListener('keydown', keys);
addEventListener('click', (e) => { if (e.detail && body.dataset.view === 'player') setTimeout(() => { const at = document.activeElement; if (!inDialog() && at.matches('#controls button, #top button, #panel :is(button, [type=radio], [type=checkbox])')) at.blur(); }); }); // what was clicked does not keep the keyboard: Space plays and pauses
function keys(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return; const { target: at } = e, key = keyOn(e); if (/^q$/i.test(key) && !at.matches('input[type=text], select')) { e.preventDefault(); vanish(); return; } if (inDialog()) return; if (key === '?') { small.back(); shortcutsDialog(lada.platform === 'darwin'); return; } if (key === 'Escape' && (panel.open || !$('#queue').hidden || !$('#tvs').hidden)) { panel.close(); queue.toggle(false); tv.toggle(false); return; }
  if (body.dataset.view !== 'player' || at.matches('input[type=text], select') || (at.matches(':focus-visible') && (key === ' ' ? at.matches('button, input:not([type=range])') : /^(Arrow|Home|End)/.test(key) && at.matches('#panel input')))) return; // what was reached with the keyboard is also used with it
  if (controls.key(e)) e.preventDefault();
}
addEventListener('paste', (e) => { if (inDialog() || e.target.matches?.('input')) return; const a = addressIn(e.clipboardData.getData('text')); if (a) openLink(a); });
const files = (e) => e.dataTransfer.types.includes('Files'), links = (e) => e.dataTransfer.types.includes('text/uri-list');
/** Whether something that is dropped here goes to the playlist. */
const toList = (e) => panel.open && panel.at.id === 'playlist' && files(e) && !!e.target.closest?.('#panel');
let depth = 0; const veil = (on, items = []) => { $('#veil').hidden = !on; if (!on) return; if (items === 'link') { $('#veil strong').textContent = 'Open this link'; $('#veil span').textContent = 'Drop it anywhere'; return; } const n = items.length, are = (kind) => [...items].filter((i) => i.type.startsWith(kind)).length, photos = n && are('image/') === n, text = player.file && n && !photos && !are('video/'); if (photos) { $('#veil strong').textContent = n > 1 ? `Enhance ${n} pictures` : 'Enhance this picture'; $('#veil span').textContent = n > 1 ? 'They go to the list' : 'You see it before and after'; return; } $('#veil strong').textContent = text ? 'Play it, or add its subtitles' : n > 1 ? `Convert ${n} videos` : held(items) ? 'Open it' : 'Play this video'; $('#veil span').textContent = n > 1 && !text ? 'They go to the conversion queue' : held(items) ? 'A video plays, a picture is enhanced, a folder is converted' : 'Drop it anywhere'; };
addEventListener('dragenter', (e) => { e.preventDefault(); if ((files(e) || links(e)) && !inDialog()) { depth++; veil(true, files(e) ? e.dataTransfer.items : 'link'); } }); addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) { veil(false); $('#panel').classList.remove('takes'); } }); addEventListener('dragover', (e) => { e.preventDefault(); if (!depth || inDialog()) return; const it = toList(e); $('#veil').hidden = it; $('#panel').classList.toggle('takes', it); });
addEventListener('drop', (e) => { const it = toList(e); e.preventDefault(); depth = 0; veil(false); $('#panel').classList.remove('takes'); if (inDialog()) return; if (it) { addToList([...e.dataTransfer.files].map((f) => lada.pathOf(f)).filter(Boolean)); return; } if (!files(e)) { const a = addressIn(e.dataTransfer.getData('text/uri-list').split('\n').find((l) => l && l[0] !== '#')); if (a) openLink(a); return; } dropped([...e.dataTransfer.files].map((f) => lada.pathOf(f)).filter(Boolean)); });

wakeSound(); const first = await lada.start(); ({ settings, recent, version, browser } = first); list.restore(first.playlist); list.addEventListener('change', () => { player.repeat = list.repeat === 'one'; }); web(); player.memory = memory = first.memory; player.want({ restore: settings.restore, upscale: settings.upscale, smooth: settings.smooth }); player.video.volume = settings.volume; player.video.muted = settings.muted; subs.set({ subtitles: settings.subtitles, languages: first.languages }); engineState(first.engine); queue.set(first.jobs); news.set(first.update); refresh(); phone.begin(); body.dataset.ready = '1'; lada.up();
if (!settings.toured && location.hash !== '#test') setTimeout(() => { if (body.dataset.view === 'home' && !inDialog()) tour.welcome(); }, 600); // the first time, unless a video was opened with it: then the next time
if (location.hash === '#test') Object.assign(window, { test: { tour, news, phone, small, saver, cuts, sleep, tv, player, own, controls, queue, subs, panel, list, play, leave, dropped } }); // used by tests/
