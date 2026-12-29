// SPDX-License-Identifier: AGPL-3.0
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, MessageChannelMain, nativeTheme, net, Notification, powerMonitor, powerSaveBlocker, protocol, session, shell, systemPreferences, Tray } from 'electron';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { totalmem } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { library } from './airplay.js';
import { working } from './atwork.js';
import { nameOf } from './downloads.js';
import { Engine } from './engine.js';
import { handler, kindFor, pictureExtensions, register, subtitleExtensions, subtitleFile, subtitlesNear, videoExtensions } from './files.js';
import { news, placeOf, walk, withCopy } from './folders.js';
import { Jobs } from './jobs.js';
import { Link } from './link.js';
import { Models } from './models.js';
import { asBrowser, isWeb, Online } from './online.js';
import { Phones } from './phone.js';
import { Network, Trial } from './redraw.js';
import { endings, Save } from './save.js';
import { episodes, isPicture, videosIn } from './series.js';
import { Small } from './small.js';
import { Speech } from './speech.js';
import { Store } from './store.js';
import { Terminal, terminalFor } from './terminal.js';
import { Tv } from './tv.js';
import { placed, Updates } from './updates.js';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..'), mac = process.platform === 'darwin', windows = process.platform === 'win32';
if (process.env.LADA_PROFILE) app.setPath('userData', process.env.LADA_PROFILE); // a separate profile, for tests
if (!process.env.LADA_PROFILE && !app.requestSingleInstanceLock()) app.exit();
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
if (mac) systemPreferences.registerDefaults({ ApplePersistenceIgnoreState: true }); // otherwise macOS can ask, after a start that was cut off, whether to open the windows again, and Beryl does not come up until somebody has answered: a new version would seem not to work
app.commandLine.appendSwitch('mse-video-buffer-size-limit-mb', '400'); // finished video has up to 7 MB a second
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-unsafe-swiftshader'); // where Chromium does not trust the graphics driver it draws with the processor, as it does by itself on Windows: without this it draws no video at all. Only this app's own pages are drawn
app.userAgentFallback = asBrowser(app.userAgentFallback);
nativeTheme.themeSource = 'dark'; if (windows) app.setAppUserModelId('com.hydor.beryl'); /* as its shortcut has it: for notifications */ app.setAboutPanelOptions({ applicationName: app.name, copyright: 'AGPL-3.0. Built on the open models of the Lada project (github.com/ladaapp/lada). Not made or endorsed by its authors.' });

/** The app was called Lada Player until 1.1. This is where it kept its things then. */
const before = process.env.LADA_PROFILE ? '' : path.join(app.getPath('appData'), 'Lada Player');
/** The file with settings and history. The one from the old name moves here, so that there is never a second history. */
function settled() {
  const file = path.join(app.getPath('userData'), 'beryl.json'), old = path.join(before, 'lada-player.json'); if (before && !existsSync(file) && existsSync(old)) try { mkdirSync(path.dirname(file), { recursive: true }); renameSync(old, file); } catch (e) { console.error('settings not brought along:', e.message); } return file;
}

/** beryl://browser comes from the extension: only the link to it is wanted, no window. A Mac tells of it in another way ("open-url"). */
const called = (argv) => !mac && argv.slice(1).some((a) => /^beryl:/i.test(a));
let win = null, port = null, store, awake = -1, trying = process.argv.includes('--try') /* only to see whether this new version comes up (updates.js) */, quietly = trying || called(process.argv) || process.argv.includes('--quiet'); const pending = [], engineDir = app.isPackaged ? path.join(process.resourcesPath, 'engine') : process.env.LADA_ENGINE || path.join(root, '..', 'engine', 'dist'), engine = new Engine(engineDir);
const tell = (name, v) => { if (win && !win.isDestroyed()) win.webContents.send(name, v); };
const own = (name) => path.join(app.getPath('userData'), name), models = new Models(process.env.BERYL_MODELS || own('models'), { fetch: (url, o) => net.fetch(url, o) }), network = new Network(models, { get: () => store.data.pace, set: (v) => { if (Math.abs(v - store.data.pace) > 0.02 * v) { store.data.pace = v; store.save(); } } }, () => engine.state.cores);
const jobs = new Jobs(engine, worked, ended, { dir: own('unfinished'), network }), trial = new Trial({ engine, network, jobs, dir: own('unfinished/try') }), all = () => [...online.downloads.list, ...jobs.shown], busy = () => jobs.busy() || online.downloads.busy();
/** Something changed in the list of downloads and conversions. For the bar in the Dock macOS draws the app's icon first: without a graphics chip that takes it many minutes, in which Beryl would stand still. */
function worked() { const r = jobs.running() || jobs.running(true), d = online.downloads.working(); if (!mac || !engine.state.without) win?.setProgressBar(r ? Math.max(0.01, (r.folder?.shown || r).done) : d.length ? Math.max(0.01, d.reduce((n, x) => n + x.done, 0) / d.length) : -1, { mode: r?.state === 'paused' ? 'paused' : 'normal' }); tell('jobs', all()); link.downloads(online.downloads.list); }
/** One of them came to its end. */
function ended(j) {
  if (!win && !busy()) engine.stop(); // nobody needs it any more
  if (win?.isFocused() || !Notification.isSupported() || /^(cancelled|skipped)$/.test(j.state) || (j.kind === 'photo' && jobs.list.some((x) => x.kind === 'photo' && x.state === 'waiting')) /* the last of them is news enough */) return; const secret = gone /* it is hidden: no names then */, done = j.state === 'done'; if (j.kind === 'folder') { const [title, body] = news(j), n = new Notification({ title, body: secret ? '' : body }); n.on('click', () => { if (!small.on) win?.show(); if (done && j.count.done) shell.openPath(j.output); }); n.show(); return; }
  const what = { cut: ['Part saved', 'The part was not saved'], gif: ['GIF saved', 'The GIF was not saved'], photo: ['Picture enhanced', 'The picture was not enhanced'], download: ['Download finished', 'Download failed'] }[j.kind] || ['Conversion finished', 'Conversion failed'], n = new Notification({ title: what[done ? 0 : 1], body: secret ? '' : done ? path.basename(j.output) : `${j.name}: ${j.error}` }); n.on('click', () => { if (!small.on) win?.show(); if (done) shell.showItemInFolder(j.output); }); n.show();
}
engine.on('state', (s) => { tell('engine', s); up(); }); engine.on('event', (m) => { if (!m.job && !m.download) port?.postMessage({ kind: 'event', data: m }); }); // the same way as the patches, so their order holds
engine.on('crash', (why) => console.error('engine stopped:', why));
for (const kind of ['patch', 'media', 'subtitle']) engine.on(kind, (data) => port?.postMessage({ kind, data }));

// ---- the small player ----
const small = new Small({ kept: { get: () => store.data.small, set: (b) => { store.data.small = b; store.save(); } }, tell: (what) => tell('small', what), hidden: !!process.env.LADA_HIDDEN });

// ---- when nobody is to see it, or watches any more ----
let gone = false, resting = 0, covered = false /* a Mac: nothing of the window can be seen, for example because it fills another desktop */, hurry = 0;
/** The key that hides Beryl from within any program. Beryl holds it only while there is something to hide: it never brings it back. (With Ctrl and Alt, Q writes an @ on some keyboards.) */
const farKey = mac ? 'Control+Alt+Q' : 'Control+Alt+H'; let far = false;
function reach() { const want = !!win && !gone && !app.quitting && (!process.env.LADA_PROFILE || !!process.env.LADA_KEYS); if (want && !far) far = globalShortcut.register(farKey, away); else if (!want && far) { globalShortcut.unregister(farKey); far = false; } }
/** The page goes blank and silent, then it calls `vanish`. If it is too busy for that, Beryl is hidden all the same. */
function away() { if (!win) { if (mac) app.hide(); return; } tell('menu', 'vanish'); clearTimeout(hurry); if (!gone) hurry = setTimeout(vanish, 500); }
/** Beryl was hidden with its key (ui/app.js: vanish). A Mac hides programs. Elsewhere it goes into the bar with the others. */
function vanish() {
  clearTimeout(hurry); gone = true; reach(); tv.stop(); phones.blank(nothing()); if (process.env.LADA_HIDDEN || !win) return; if (!mac) { win.minimize(); return; } if (win.isFullScreen() && covered) return; /* somebody is on another desktop, and leaving full screen would show them this one: it stays there, blank */ const go = () => { clearTimeout(late); if (gone) app.hide(); }; let late = 0; if (!win.isFullScreen()) { go(); return; } late = setTimeout(go, 2500); win.once('leave-full-screen', go); win.setFullScreen(false); // (macOS does not hide what is in full screen)
}
/** Somebody has come back to it. */
function seen() { if (gone) { gone = false; reach(); tell('seen'); } }
/** The sleep timer is up: the computer goes to sleep, or Beryl quits, but not before everything is saved. `sure`: also when somebody is at the computer. "": not any more. "soon": it says so, where Beryl itself can't be seen. */
function rest(what, more) {
  if (what === 'soon') { if (win?.isFocused() || small.on || gone || !Notification.isSupported()) return; const n = new Notification({ title: more, body: 'Click here to go on for 15 more minutes.', silent: true }); n.on('click', () => { appear(); tell('menu', 'awake'); }); n.show(); return; }
  clearInterval(resting); resting = 0; if (!what) return; let sure = more; const go = () => {
    if (jobs.list.some((j) => j.state === 'working') || online.downloads.working().length || link.busy) { sure = false; return; } clearInterval(resting); resting = 0; if (!sure && powerMonitor.getSystemIdleTime() < 60 && (what === 'sleep' || win?.isFocused())) return; if (what === 'quit') { app.quit(); return; }
    if (process.env.LADA_PROFILE) { console.log('the computer goes to sleep'); return; } const [program, ...words] = mac ? ['/usr/bin/pmset', 'sleepnow'] : windows ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"] : ['systemctl', 'suspend']; execFile(program, words, { windowsHide: true }, (e) => { if (e) console.error('the computer does not go to sleep:', e.message); });
  }; resting = setInterval(go, 2000); go();
}

// ---- what is taken out of a video ----
const folder = (name) => process.env.LADA_PROFILE ? own(name === 'pictures' ? 'Pictures' : 'Downloads') : app.getPath(name), saved = new Save({ window: () => win, small: () => small.on ? small.window : null, folder });

// ---- videos from websites ----
const online = new Online({ engine, own, temp: path.join(app.getPath('temp'), process.env.LADA_PROFILE ? `beryl-${process.pid}` : 'beryl'), folder: () => folder('downloads'), kept: () => store.data.settings.history, changed: worked, finished: ended, fetching: (s) => tell('program', s), lost: (error) => port?.postMessage({ kind: 'event', data: { event: 'webLost', error } }) });

// ---- videos on a TV ----
const given = (name) => (app.isPackaged ? '' : process.env[name]) || '', [tvHost, tvPort] = given('BERYL_TV').split(':') /* for checks: a stand-in, and nothing in the network is asked */; let serving = -1;
const tv = new Tv({ engine, tell: (m) => tell('tv', m), library: () => library(given('BERYL_AIRPLAY') || path.join(engineDir, 'airplay', 'beryl-airplay.node')), view: () => win?.getNativeWindowHandle(), awake: (on) => { if (serving >= 0) powerSaveBlocker.stop(serving); serving = on ? powerSaveBlocker.start('prevent-app-suspension') : -1; } /* the screen may go dark */, ...(tvPort && { target: { host: tvHost, port: +tvPort, from: tvHost } }) });

// ---- a phone as the remote ----
const phones = new Phones({ kept: { get: () => store.data.phones, set: (v) => { store.data.phones = v; store.save(); } }, only: given('BERYL_PHONE') === 'local' ? '127.0.0.1' : '' /* for checks: nothing in the network */ }), STEPS = [2160, 1440, 1080, 720, 480, 360], SOUND = ['sound', 'Only the sound'];
/** What a phone is told while the window tells nothing. */
const nothing = () => ({ view: gone ? 'hidden' : win ? 'wait' : 'closed' }), visitors = (came = '') => tell('phones', { list: phones.list, here: phones.here, came });
phones.on('change', (came) => { if (!phones.here) phones.blank(nothing()); visitors(came); });
phones.on('do', (m, answer, visit) => { if (gone) return; if (m.do === 'appear') { front(); return; } if (!win) return; const job = { find: lookUp, entry: lookUp, get: fetchIt, all: fetchIt }[m.do]; if (job) { job(m, answer, visit).catch((e) => answer({ said: e.message, bad: true })); return; } if (m.do === 'open') ahead(); tell('phone', m); });
/** A video was chosen there: it is to be seen, unless a TV shows it or the small player is in front anyway. */
function ahead() { if (!small.on && !tv.busy) front(); }
/** Looks up what was sent from there, and tells it what there is: only what it shows. */
async function lookUp(m, answer, visit) {
  visit.look?.abort(); const c = visit.look = new AbortController(), a = await online.ask(m.do === 'find' ? { address: String(m.address || '') } : { id: String(m.id), n: +m.n }, c.signal); if (c.signal.aborted) return; const { settings } = store.data, best = settings.linkQuality, say = (found) => answer({ ask: m.ask, found });
  if (a.kind === 'failed') { say({ error: a.code === 'signIn' && settings.browser ? `${a.error} Open its page in Chrome on the computer and use Beryl’s download button there.` : a.error }); return; } visit.found = a; const { id, title } = a;
  if (a.kind === 'list') { say({ id, title, count: a.entries.length, entries: a.entries.slice(0, 500).map((e) => [e.title, Math.round(e.length)]), qualities: [...STEPS.map((s) => [String(s), `Up to ${s}p`]), SOUND], quality: String(STEPS.find((s) => s <= best) || STEPS.at(-1)) }); return; }
  const l = a.qualities; say({ id, title, site: a.site, length: Math.round(a.length), qualities: [...l.map((q) => [q.id, q.label || 'As it is', q.bytes]), ...(a.sound ? [[...SOUND, a.sound.bytes]] : [])], quality: (l.find((q) => q.step && q.step <= best) || l.at(-1) || a.sound).id });
}
/** Plays or downloads it, or all of a list. */
async function fetchIt({ do: what, how, id, quality }, answer, { found: a }) {
  if (!a || a.id !== id) throw new Error('Look the address up again.'); const all = what === 'all', step = all ? +quality || 0 : a.qualities.find((q) => q.id === quality)?.step; if (step) tell('settings', await set({ linkQuality: step })); // as when it is chosen in the window
  if (how === 'play') { ahead(); tell('phone', all ? { do: 'watchAll', list: a, step } : { do: 'watch', video: a, quality }); return; }
  if (all) online.downloads.addAll(id, { step, sound: quality === SOUND[0] }); else online.downloads.add(id, quality); answer({ said: all ? `Downloading ${a.entries.length} videos on the computer` : 'Downloading on the computer' });
}

// ---- subtitles that are made here ----
const speech = new Speech({ dir: engineDir, models, folder: (always) => always || (store.data.settings.history && !online.now?.unkept) ? own('made') : '', input: (file) => online.sound(file) });
speech.on('event', (data) => port?.postMessage({ kind: 'event', data })); speech.on('state', (s) => tell('making', s));

// ---- videos in Chrome ----
const link = new Link(new Engine(engineDir, ['--locked', '1']), () => store.data.settings); let running = -1; link.online = online; link.on('act', ({ id, what }) => { const d = online.downloads.list.find((x) => x.id === id); if (what === 'reveal') { if (d?.state === 'done') shell.showItemInFolder(d.output); } else if (['pause', 'resume', 'retry', 'cancel'].includes(what)) online.downloads.act(id, what); });
link.engine.on('crash', (why) => console.error('engine for the browser stopped:', why)); link.on('people', () => { if (!store.data.settings.browserSet) store.set({ browserSet: true }); tell('browser', link.seen); }); link.on('set', ({ on, restore, upscale, smooth }) => set(Object.fromEntries(Object.entries({ browser: on, restore, upscale, smooth }).filter(([, v]) => typeof v === 'boolean'))).then((s) => tell('settings', s)));
let watching = false; /** While a video needs the graphics chip, here or in Chrome, FlashVSR rests. */ function spare() { jobs.rest(watching || !!link.busy); }
/** A video of a page is opened here, in front of the browser. */
let wanted = null; link.on('watch', (v) => { wanted = v; front(); if (!win.webContents.isLoading()) tell('watch', wanted); });
link.on('busy', (on) => { spare(); if (running >= 0) powerSaveBlocker.stop(running); running = on ? powerSaveBlocker.start('prevent-app-suspension') : -1; }); // it has to keep up also without a window
/** Puts the extension where Chrome can load it from and where updates of this app reach it. Returns the folder. */
function extension(make) {
  const kept = path.join(before, 'Chrome extension') /* Chrome goes on loading it from where it was given to it */, to = before && existsSync(kept) ? kept : path.join(app.getPath('userData'), 'Chrome extension'), from = app.isPackaged ? path.join(process.resourcesPath, 'extension') : path.join(root, '..', 'extension'), version = (d) => { try { return JSON.parse(readFileSync(path.join(d, 'manifest.json'), 'utf8')).version; } catch { return ''; } };
  if (make || existsSync(to)) try { cpSync(from, to, { recursive: true, filter: (f) => !f.endsWith('.DS_Store') }); for (const f of ['stream.js', 'tone.js']) writeFileSync(path.join(to, f), readFileSync(path.join(root, 'ui', f))); link.extension = version(to); } catch (e) { console.error('extension not written:', e.message); if (make) throw e; } return to;
}
/** Changes settings, wherever they were changed. */
async function set(s) {
  const before = store.data.settings.detector; store.set(s); if (['restore', 'upscale', 'smooth'].some((k) => k in s)) menu(); if (s.browser) link.start(); if (['restore', 'upscale', 'smooth', 'browser'].some((k) => k in s)) link.tell(); if ('browser' in s) corner(); if (s.history === false) { app.clearRecentDocuments?.(); speech.forget(); online.forget(); }
  if (s.detector && s.detector !== before) { engine.detector = s.detector; if (link.engine.state.phase === 'ready') link.engine.request('settings', { detector: s.detector }).catch(() => {}); await engine.ready(); await engine.request('settings', { detector: s.detector }); } return store.data.settings;
}

// ---- new versions ----
const elsewhere = /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.BERYL_UPDATES || '') ? process.env.BERYL_UPDATES : ''; // to try an update with a server on this computer, and nowhere else
const updates = new Updates(own('updates'), app.getVersion(), placed({ packed: app.isPackaged, ...(mac && app.runningUnderARM64Translation && { arch: 'arm64' }) /* the version for Intel chips on a Mac with an Apple chip: the next one is the right one */ }), { fetch: (url, o) => net.fetch(url, o), ...(elsewhere && { from: elsewhere }), automatic: () => store.data.settings.update }); updates.on('state', () => tell('update', updateState()));
const renewed = windows && process.argv.includes('--updated') ? updates.state.last : null; if (renewed?.how === 'quiet') quietly = true; // Windows has opened it after an update, and tells it nothing more
const terminal = given('BERYL_LINK') ? new Terminal({ kind: 'mac', it: path.join(root, 'assets', 'terminal', 'beryl'), links: [given('BERYL_LINK')] }) /* for checks */ : terminalFor(updates.here, process.resourcesPath), atWork = () => working(own('commands')) > 0; /* commands are at work in a terminal: a new version waits for them */
let handing = null /* how the new version goes in once Beryl has ended */, leaving = false /* the computer is being shut down */, there = false;
/** Opened only to see whether it comes up, nobody is there to be told anything. */
const updateState = () => trying ? { ...updates.state, last: null } : updates.state;
function renew(how, words = []) { handing = { how, words: [...words, ...(engine.state.phase === 'ready' && engine.whole ? ['--worked'] : [])] }; app.quit(); }
/** Nobody would notice now: nothing is at work, no video is open, and the computer was not touched for five minutes. */
const still = async () => powerMonitor.getSystemIdleTime() >= 300 && !busy() && !link.busy && !atWork() && !(win && !await win.webContents.executeJavaScript(`document.body.dataset.view === 'home' && !document.querySelector('dialog[open], #tour')`).catch(() => false));
/** This version is up: its window is, and so is the engine, unless that did not work before either. Then a trial is over. */
function up() {
  if (there || (win && !(up.page && /^(ready|failed)$/.test(engine.state.phase) && (engine.whole || !process.argv.includes('--worked'))))) return; there = true; updates.up(); if (trying) setTimeout(() => { if (trying) app.quit(); }, 1500);
}
let wentOn = false;
/** What FlashVSR had not finished when Beryl was closed goes on, once somebody has it open again. */
function goOn() { if (wentOn || trying || !win) return; wentOn = true; jobs.again(); }
/** It is not only to be seen whether it comes up: somebody uses it. */
function real() { trying = false; if (store) phones.begin(); }
/** Somebody wants to see it. */
function appear() { if (trying) { real(); if (mac) app.dock.show(); goOn(); } if (small.on) { tell('small', 'back'); return; } if (!win) createWindow(); else { if (win.isMinimized()) win.restore(); win.show(); } }
/** The same while another program is in use: somebody has asked for it there. */
function front() {
  if (process.env.LADA_HIDDEN) { if (!win) createWindow(); return; } appear(); const w = win; if (w.isVisible()) up(); else w.once('show', up);
  function up() {
    if (w.isDestroyed()) return; if (!mac) { w.setAlwaysOnTop(true); w.focus(); w.setAlwaysOnTop(false); return; } // (Windows would only let its button blink)
    app.focus({ steal: true }); setTimeout(() => { if (app.isPackaged && !app.isActive()) execFile('/usr/bin/open', [path.resolve(process.execPath, '../../..')], () => {}); }, 400).unref(); // macOS may leave it behind the browser, but not when it is opened like from the Finder
  }
}

// ---- Windows: the icon next to the clock ----
let icon = null; /** Whether closing the window leaves the rest at work: videos in Chrome go on then, as they do on a Mac. */ const stays = () => mac ? busy() || store.data.settings.browser : windows && store.data.settings.browser;
/** The icon is there while that is so, and as long as there is no window: the only way back to it, or to end it all. */
function corner() {
  if (!windows) return; const { browser } = store.data.settings; if (app.quitting || (!browser && win)) { icon?.destroy(); icon = null; return; }
  if (!icon) { icon = new Tray(app.isPackaged ? path.join(process.resourcesPath, 'icon.ico') : path.join(root, 'assets', 'icon.ico')); icon.setToolTip('Beryl'); icon.on('click', appear); icon.on('balloon-click', appear); }
  icon.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Beryl', click: appear }, { label: 'Improve Videos in Chrome', type: 'checkbox', checked: browser, click: (i) => set({ browser: i.checked }).then((s) => tell('settings', s)) }, { type: 'separator' }, { label: 'Quit Beryl', click: () => app.quit() }]));
}

const isVideo = (f) => videoExtensions.includes(path.extname(f).slice(1).toLowerCase()), opens = (f) => isVideo(f) || isPicture(path.basename(f));
function openFiles(files) { const list = files.filter((f) => { try { return statSync(f).isFile(); } catch { return false; } }); if (!list.length) return; if (win && !win.webContents.isLoading()) { tell('openFiles', list); appear(); } else { pending.push(...list); if (trying) appear(); } }

/** `quiet`: it stays small, in the bar with the other programs. */
function createWindow(quiet = false) {
  if (engine.state.phase === 'off') engine.start(store.data.settings.detector); const w = store.data.window; win = new BrowserWindow({ width: w.width, height: w.height, x: w.x, y: w.y, minWidth: 720, minHeight: 480, backgroundColor: '#0d0e11', show: false, title: app.name, titleBarStyle: mac ? 'hiddenInset' : 'default', trafficLightPosition: { x: 18, y: 18 }, autoHideMenuBar: true, ...(process.platform === 'linux' && { icon: app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(root, 'assets', 'icons', '256x256.png') }),
    webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', enableBlinkFeatures: 'CanvasHDR' /* for HDR: ui/render.js */ } });
  win.once('ready-to-show', () => { if (process.env.LADA_HIDDEN || trying) return; if (quiet) win.minimize(); else win.show(); }); if (!mac) win.on('close', (e) => { if (busy() && !stays() && !app.quitting) { e.preventDefault(); app.quit(); } }); /* without a window the app ends there, so it asks first */ win.webContents.setWindowOpenHandler(({ url }) => small.takes(url) ? { action: 'allow', overrideBrowserWindowOptions: small.options } : { action: 'deny' }); win.webContents.on('did-create-window', (w) => small.made(w)); win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('did-finish-load', () => { watching = false; spare(); trial.stop(); small.end(); tv.look(false); tv.stop(); phones.enough(); phones.blank(nothing()); visitors(); const { port1, port2 } = new MessageChannelMain(); engine.send('stop'); speech.close(); online.leave(); up.page = false; port?.close(); port = port1; port1.start(); win.webContents.postMessage('port', null, [port2]); if (pending.length) tell('openFiles', pending.splice(0)); if (wanted) tell('watch', wanted); });
  win.webContents.on('render-process-gone', () => { small.end(); tv.stop(); engine.send('stop'); win?.reload(); });
  const bounds = () => { if (win && !win.isFullScreen() && !win.isMinimized()) { store.data.window = win.getBounds(); store.save(); } }; win.on('resized', bounds); win.on('moved', bounds);
  win.on('enter-full-screen', () => tell('fullscreen', true)); win.on('leave-full-screen', () => tell('fullscreen', false)); win.on('session-end', () => { leaving = true; }); if (!mac) for (const n of ['restore', 'show', 'focus']) win.on(n, seen); else { covered = false; win.on('hide', () => { covered = true; }); win.on('show', () => { covered = false; }); } win.on('closed', () => { win = null; phones.enough(); phones.blank(nothing()); reach(); port = null; watching = false; spare(); trial.stop(); tv.look(false); tv.stop(); speech.close(); if (busy()) engine.send('stop'); else engine.stop(); online.leave(); corner(); if (icon && !app.quitting && !store.data.settings.cornerTold) { store.set({ cornerTold: true }); icon.displayBalloon({ title: 'Beryl is still there', content: 'Videos in Chrome go on being improved. Click this icon to open Beryl, or right-click it to quit.', iconType: 'info' }); } }); win.loadURL('app://lada/index.html' + (process.env.LADA_PROFILE ? '#test' : '')); corner(); reach(); goOn();
}

function menu() {
  const m = (label, accelerator, id) => ({ label, accelerator, registerAccelerator: !!accelerator, click: () => { if (!win) createWindow(); tell('menu', id); } }), part = (label, id) => ({ label, type: 'checkbox', checked: store.data.settings[id], click: () => tell('menu', id) }), hide = { label: 'Pause, Mute and Hide', accelerator: farKey, click: away };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: app.name, submenu: [{ role: 'about' }, m('Check for Updates…', '', 'updates'), { type: 'separator' }, m('Settings…', 'Cmd+,', 'settings'), { type: 'separator' }, hide, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    { label: 'File', submenu: [m('Open Video…', 'CmdOrCtrl+O', 'open'), m('Open Link…', 'CmdOrCtrl+U', 'openLink'), { type: 'separator' }, m('Add Subtitle File…', '', 'addSubtitles'), m('Make Subtitles…', '', 'makeSubtitles'), { type: 'separator' }, m('Convert Videos…', 'CmdOrCtrl+Shift+O', 'convertFiles'), m('Convert Folder…', '', 'convertFolder'), m('Enhance Pictures…', '', 'enhance'), m('Downloads and Conversions', 'CmdOrCtrl+J', 'queue'), { type: 'separator' }, m('Save Picture…', 'CmdOrCtrl+S', 'savePicture'), m('Save Part…', 'CmdOrCtrl+Shift+S', 'savePart'), m('Save Overview…', '', 'saveOverview'), { type: 'separator' }, ...(mac ? [{ role: 'close' }] : [m('Settings…', 'Ctrl+,', 'settings'), { type: 'separator' }, { role: 'quit' }])] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [part('Restore Pixelated Areas', 'restore'), part('Super-Resolution', 'upscale'), part('60 Pictures a Second', 'smooth'), { type: 'separator' }, m('Compare With Original', 'CmdOrCtrl+B', 'compare'), m('Show Original', 'CmdOrCtrl+D', 'original'), { type: 'separator' }, m('Zoom In', 'CmdOrCtrl+Plus', 'zoomIn'), { ...m('Zoom In', 'CmdOrCtrl+=', 'zoomIn'), visible: false, acceleratorWorksWhenHidden: true } /* the same key without Shift */, m('Zoom Out', 'CmdOrCtrl+-', 'zoomOut'), m('Whole Picture', 'CmdOrCtrl+0', 'zoomOff'), { type: 'separator' }, m('Turn Right', 'CmdOrCtrl+Shift+R', 'turnRight'), m('Turn Left', 'CmdOrCtrl+Shift+L', 'turnLeft'), m('Mirror', '', 'mirror'), { type: 'separator' }, m('Sound', 'CmdOrCtrl+E', 'sound'), m('Picture', 'CmdOrCtrl+I', 'picture'), m('Subtitles', 'CmdOrCtrl+T', 'subtitles'), { type: 'separator' }, m('Small Player', '', 'small'), m('Show on a TV…', '', 'tv'), { role: 'togglefullscreen' }, ...(mac ? [] : [hide]), ...(app.isPackaged ? [] : [{ role: 'reload' }, { role: 'toggleDevTools' }])] },
    { label: 'Playback', submenu: [m('Next Video', '', 'next'), m('Previous Video', '', 'previous'), { type: 'separator' }, m('Next Chapter', '', 'nextChapter'), m('Previous Chapter', '', 'previousChapter'), { type: 'separator' }, m('Faster', '', 'faster'), m('Slower', '', 'slower'), { type: 'separator' }, m('Repeat From Here', '', 'partFrom'), m('Repeat To Here', '', 'partTo'), m('Repeat No Part', '', 'partNone'), { type: 'separator' }, m('Sleep Timer…', '', 'sleepTimer'), m('Phone as Remote…', '', 'phone'), m('Speed, Repeating and Chapters', 'CmdOrCtrl+P', 'playback'), m('Playlist', 'CmdOrCtrl+L', 'playlist'), m('Add Videos to Playlist…', '', 'addToList')] },
    { role: 'windowMenu' }, { role: 'help', submenu: [m('Take the Tour', '', 'tour'), m('Keyboard Shortcuts', 'CmdOrCtrl+/', 'shortcuts'), { label: 'About the Lada Project', click: () => shell.openExternal('https://github.com/ladaapp/lada') }, ...(mac ? [] : [{ type: 'separator' }, m('Check for Updates…', '', 'updates'), { role: 'about' }])] },
  ]));
}

const filters = [{ name: 'Videos', extensions: videoExtensions }, { name: 'All files', extensions: ['*'] }], photoFilters = [{ name: 'Pictures', extensions: pictureExtensions }, filters[1]], handle = (name, fn) => ipcMain.handle(name, (e, ...a) => { if (e.senderFrame?.url.startsWith('app://lada/')) return fn(...a); throw new Error('not allowed'); });
const recent = () => store.data.recent.filter((r) => { try { return isWeb(r.path) || statSync(r.path).isFile(); } catch { return false; } });
handle('start', () => ({ settings: store.data.settings, browser: link.seen, recent: recent(), playlist: store.data.playlist, engine: engine.state, jobs: all(), version: app.getVersion(), update: updateState(), memory: totalmem(), languages: app.getPreferredSystemLanguages() }));
/** `folders`: they can be chosen as well, where one panel does both. `photos`: pictures instead of videos. */
handle('openDialog', async (many, folders, photos) => { const both = folders && mac, r = await dialog.showOpenDialog(win, { properties: ['openFile', ...(both ? ['openDirectory'] : []), ...(many ? ['multiSelections'] : [])], filters: photos ? photoFilters : filters, ...(both && { message: photos ? 'Choose pictures, or a folder with some' : 'Choose videos, or a folder to convert all videos in it' }) }); return r.canceled ? [] : r.filePaths; });
handle('subtitleDialog', async (video) => { const r = await dialog.showOpenDialog(win, { properties: ['openFile'], defaultPath: isWeb(video) ? app.getPath('downloads') : path.dirname(video), filters: [{ name: 'Subtitles', extensions: subtitleExtensions }, filters[1]] }); return r.canceled ? '' : r.filePaths[0]; });
handle('subtitlesNear', (video) => isWeb(video) ? [] : subtitlesNear(video)); handle('subtitleFile', subtitleFile);
/** The files of a font that is installed on this computer, by its name: not more of them than a subtitle can need. */
handle('fonts', async (name) => { const { files } = await engine.request('fonts', { name }), out = []; let room = 48e6; for (const f of files) { const { size } = await stat(f); if (size <= room) { room -= size; out.push(await readFile(f)); } } return out; });
/** A folder to put something into, or with `many` folders with videos. */
handle('folderDialog', async (many) => { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', many ? 'multiSelections' : 'createDirectory'] }); return r.canceled ? many ? [] : '' : many ? r.filePaths : r.filePaths[0]; });
/** `how`: for a video on a website, see Online.open. */
handle('open', async (file, watch, size, how) => {
  const web = isWeb(file) ? await online.open(file, how) : null, { info } = await engine.request('probe', { path: online.path(file), watch: !!watch, width: size?.width, height: size?.height }); if (info.picture) throw new Error('This is a picture, no video.'); if (web) { online.keepPicture(file, web.web.id, (info.startTime || 0) + Math.min(20, info.duration * 0.1)).catch(() => {}); return { path: file, url: '', info, ...web }; }
  if (store.data.settings.history) app.addRecentDocument?.(file); return { path: file, name: path.basename(file), url: `app://lada/media/${register(file)}`, info };
});
handle('thumb', (file, time, width, { stamp, near, restore, fields } = {}) => isWeb(file) && online.now?.address !== file ? online.picture(file) : engine.request('thumb', { path: online.path(file), time, width, stamp, near, restore, fields }));
handle('engine', (cmd, args) => { if (cmd === 'rest') { watching = !!args.on; spare(); return; } if (args?.path) args.path = online.path(args.path); if (cmd === 'stop') { const r = engine.request(cmd); online.leave(); return r; } if (['watch', 'unwatch', 'stream', 'streamStop', 'subtitles', 'subtitlesStop', 'attachment'].includes(cmd)) return engine.request(cmd, args); if (cmd === 'playhead') return engine.send(cmd, args); throw new Error('not allowed'); });
handle('find', (address) => online.find(address)); handle('findEntry', (id, n) => online.entry(id, n)); handle('findMore', (id) => online.more(id)); handle('giveUp', () => online.giveUp()); handle('download', (id, quality) => { online.downloads.add(id, quality); }); handle('downloadAll', (id, how) => online.downloads.addAll(id, how));
handle('made', (file) => speech.of(file)); handle('readMade', (a) => speech.read(a)); handle('make', (a) => speech.make(a)); handle('makingAt', (time, ahead) => speech.at(time, ahead)); handle('stopMaking', (halted) => speech.stop(halted)); handle('leaveMade', () => speech.close()); handle('modelsMissing', (names) => speech.models.missing(names));
/** Made subtitles as a file with the video's name: next to it, or for a video on a website where downloads go. The person is only asked where that can't be, or when there is another one already. Returns where it is, or "". */
handle('saveMade', async (a) => {
  const { language, text } = await speech.text(a), web = isWeb(a.path), dir = web ? online.downloads.folder() : path.dirname(a.path), file = path.join(dir, `${web ? nameOf(a.name) : path.basename(a.path, path.extname(a.path))}${language ? `.${language}` : ''}.srt`);
  try { if (web) await mkdir(dir, { recursive: true }); await writeFile(file, text, { flag: 'wx' }); return file; } catch (e) { if (e.code === 'EEXIST' && await readFile(file, 'utf8').catch(() => '') === text) return file; if (!/^(EEXIST|EACCES|EPERM|EROFS)$/.test(e.code)) throw e; }
  const r = await dialog.showSaveDialog(win, { defaultPath: file, filters: [{ name: 'Subtitles', extensions: ['srt'] }] }); if (r.canceled) return ''; await writeFile(r.filePath, text); return r.filePath;
});
handle('savePicture', (bytes, o) => saved.picture(bytes, o)); handle('savePhoto', async (o) => saved.picture(await readFile(trial.file), { ...o, as: (file) => trial.as(file) })); // (the one that was made last)
/** A part of the open video, or with `parts` several of them as one, as a file of its own ("cut") or as a GIF. The person is asked where it goes. Returns its number in the list, or "". */
handle('savePart', async (kind, { path: video, name, what, label, codecs, ...o }) => { const source = online.path(video), output = await saved.part(kind, { path: video, name, what, codecs }); return output ? jobs.take(kind === 'gif' ? 'gif' : 'cut', { ...o, input: video, source, name, label, output }) : ''; });
/** How many seconds before its mark each of these parts begins when they are saved as they are. */
handle('cutEarly', async (video, codecs, parts) => (await engine.request('cutEarly', { input: online.path(video), output: `x.${endings(video, codecs)[0]}`, parts })).early);
handle('setSettings', set); handle('browserFolder', () => { const d = extension(true); link.start(); if (!process.env.LADA_HIDDEN) shell.showItemInFolder(d); }); handle('browserAddress', () => clipboard.writeText('chrome://extensions'));
handle('episodes', (file) => isWeb(file) ? [] : episodes(file)); handle('videosIn', videosIn); handle('lengthOf', async (file) => isWeb(file) ? 0 : (await engine.request('probe', { path: file })).info.duration); handle('pictureAt', (url, page) => online.pictureAt(url, page)); handle('keepPlaylist', (l) => store.keep(l));
handle('remember', (item) => { store.remember(item); return recent(); }); handle('forget', (p) => { store.forget(p); speech.forget(p); if (!p || isWeb(p)) online.forget(p); if (!p) app.clearRecentDocuments?.(); return recent(); });
let chosen = { id: 0 }; /** Whole folders: what is in them, or null when there is none among these. It is kept here until others are chosen. */
handle('folder', async (paths) => {
  const f = await walk(paths); if (!f) return null; const { roots, videos, folders, made, more } = f, [{ path: first }] = roots; chosen = { ...f, id: chosen.id + 1, name: roots.length > 1 ? `${roots.length} folders` : path.basename(first) || first }; return { id: chosen.id, name: chosen.name, several: roots.length > 1, folders, made, more, size: videos.reduce((n, v) => n + v.size, 0), videos: videos.map((v) => v.path) };
});
/** Those that are not in the list yet, which of them have a copy, and the folder that all copies are in. `how`: { to, place, suffix }, see placeOf. */
async function toDo(id, how) {
  if (id !== chosen.id) throw new Error('Choose the folder again.'); const [root, other] = chosen.roots, there = new Set(jobs.list.filter((j) => /^(waiting|working|paused)$/.test(j.state) && j.suffix === how.suffix).map((j) => j.input)), videos = chosen.videos.filter((v) => !there.has(v.path)); return { videos, copies: await withCopy(videos, how), dir: how.to !== 'new' ? root.path : other ? how.place || root.place : placeOf({ path: path.join(root.path, 'x'), root }, how) };
}
handle('folderCopies', async (id, how) => { const { videos, copies, dir } = await toDo(id, how); return { busy: chosen.videos.length - videos.length, copies: copies.size, to: dir }; });
handle('convertFolder', async (id, { how, leave, own = {}, ...options }) => { const { videos, copies, dir } = await toDo(id, how), l = leave.copies ? videos.filter((v) => !copies.has(v)) : videos; if (l.length) jobs.addFolder({ name: chosen.name, path: chosen.roots[0].path, dir, had: videos.length - l.length }, l.map((v) => ({ path: v.path, size: v.size, root: v.root.path, to: placeOf(v, how), ...own[v.path] })), { ...options, suffix: how.suffix, only: !!leave.nothing }); });
handle('folderVideos', (id) => jobs.list.find((j) => j.folder?.id === id)?.folder.list || []);
/** The pictures among these files, and those in the folders among them: { files, made: how many more there are that Beryl made itself, more: whether there are more than it takes }. */
handle('photosIn', async (paths) => { const f = await walk(paths, isPicture); return f ? { files: f.videos.map((v) => v.path), made: f.made, more: f.more } : { files: paths, made: 0, more: false }; });
/** `format`: "png", "jpg", or "" for the kind that each is, as far as Beryl writes it. */
handle('convertPhotos', (files, { format, look, ...o }) => jobs.add(files.map((f) => ({ path: f, kind: 'photo', format: format || kindFor(f), look })), o)); handle('addressOf', (file) => `app://lada/media/${register(file)}`);
handle('convert', (files, options) => jobs.add(files, options)); handle('infoOf', async (file) => (await engine.request('probe', { path: file })).info);
/** FlashVSR: what is still to be fetched for it, in bytes, and how fast it is (Network.pace). Then a sample, as an address, or one picture, as a PNG. And a photo, with FlashVSR or without: { url, width, height, restored, nothing }. */
handle('redraw', async () => ({ missing: await network.missing(), pace: network.pace })); handle('drawStop', () => trial.stop());
handle('draw', async (kind, { path: video, ...o }) => {
  const { file, ...made } = await trial.make(kind, { ...o, input: online.path(video), ...(kind === 'photo' && { ext: kindFor(video) }) }, (p) => tell('drawing', p)); if (kind === 'picture') { const bytes = await readFile(file); await trial.stop(); return bytes; } const url = `app://lada/media/${register(file)}`; return kind === 'photo' ? { ...made, url } : url;
});
handle('job', (id, what) => { if (!id || id[0] === 'd') online.downloads.act(id, what); if (id[0] !== 'd') jobs.act(id, what); }); handle('reveal', (f) => { if (statSync(f, { throwIfNoEntry: false })?.isDirectory()) shell.openPath(f); else shell.showItemInFolder(f); });
handle('up', () => { up.page = true; up(); }); handle('taken', () => { wanted = null; }); handle('tour', () => path.join(app.isPackaged ? process.resourcesPath : path.join(root, 'assets'), 'tour', 'A balloon.mp4'));
handle('update', async (what, v) => {
  if (what === 'look') await updates.look(); else if (what === 'get') await updates.get(); else if (what === 'stop') updates.stop(); else if (what === 'told') updates.told();
  else if (what === 'page') shell.openExternal(`https://github.com/algoprog/beryl/releases/${/^\d+\.\d+\.\d+$/.test(v || '') ? `tag/v${v}` : 'latest'}`);
  else if (what === 'install' && updates.state.ready) { if (atWork()) throw new Error('Beryl is still at work in a terminal. The new version can go in once that is done.'); const words = v && isVideo(v) ? [v] : []; if (updates.state.asks) { await updates.install(); app.relaunch({ args: words }); app.quit(); } else renew('', words); }
});
handle('terminal', (set) => set ? terminal.set() : terminal.state); handle('close', () => win?.close()); handle('small', (what, v) => { if (what === 'prepare') return small.prepare(win, v); if (what === 'show') small.show(); else if (what === 'fit') small.fit(v); else if (what === 'end') small.end(v); else small.drag(what); }); handle('rest', rest); handle('vanish', vanish);
/** The TV: what the window may ask for, see Tv. */
handle('tv', (what, v = {}) => { if (!['look', 'start', 'load', 'hold', 'play', 'pause', 'seek', 'rate', 'volume', 'text', 'lines', 'renew', 'stop'].includes(what)) throw new Error('not allowed'); const video = what === 'start' ? v.video : what === 'load' ? v : null; if (video) video.path = online.path(video.path); return tv[what](v); });
/** A phone: what the window tells it, and which ones may come. */
handle('phone', (what, v) => { if (what === 'invite') return phones.invite(); if (what === 'enough') phones.enough(); else if (what === 'remove') phones.remove(v); else if (gone) return; else if (what === 'anew') phones.blank(v); else if (what === 'show') phones.show(v); });
handle('external', (u) => { if (/^https:\/\/github\.com\/ladaapp\//.test(u)) shell.openExternal(u); }); handle('fullscreen', (on) => win?.setFullScreen(on ?? !win.isFullScreen()));
handle('chrome', (on) => { if (mac && win && !win.isFullScreen()) win.setWindowButtonVisibility(on); });
handle('playing', (on) => { if (on && awake < 0) awake = powerSaveBlocker.start('prevent-display-sleep'); else if (!on && awake >= 0) { powerSaveBlocker.stop(awake); awake = -1; } });

app.on('open-url', (e) => { e.preventDefault(); if (!app.isReady()) quietly = true; real(); }); // beryl://browser, from the extension: only the link is wanted, no window
app.on('open-file', (e, f) => { e.preventDefault(); openFiles([f]); }); app.on('second-instance', (_e, argv, from) => { if (called(argv)) { real(); return; } appear(); openFiles(argv.slice(1).filter(opens).map((f) => path.resolve(from, f))); });
app.on('window-all-closed', () => { if (!stays()) app.quit(); }); app.on('activate', () => { if (!win || trying || small.on) appear(); }); app.on('did-become-active', seen);
app.on('before-quit', (e) => {
  const open = jobs.list.filter((j) => /^(waiting|working|paused)$/.test(j.state)), kept = open.some((j) => j.redraw || j.folder) /* FlashVSR and whole folders go on where they were */, lost = online.downloads.busy() || open.some((j) => !j.redraw && !j.folder);
  if (busy() && !app.quitting && !process.env.LADA_PROFILE && (lost || !leaving)) { const c = jobs.busy(), d = online.downloads.busy(), r = dialog.showMessageBoxSync({ type: 'question', buttons: [c ? 'Go On' : 'Keep Downloading', 'Quit'], defaultId: 0, cancelId: 0, message: c && d ? 'Videos are still being downloaded and converted.' : c && !open.some((j) => !j.kind) ? open.some((j) => j.kind === 'photo') ? 'Pictures are still being enhanced.' : 'A part of a video is still being saved.' : `A video is still being ${c ? 'converted' : 'downloaded'}.`, detail: !lost ? 'If you quit now, it goes on where it was the next time you open Beryl.' : `If you quit now, what is not finished is lost.${kept ? ` Only ${open.some((j) => j.folder) ? open.some((j) => j.redraw) ? 'the folder and what FlashVSR is working on go' : 'the folder goes' : 'what FlashVSR is working on goes'} on the next time.` : ''}` }); if (r === 0) { e.preventDefault(); handing = null; return; } }
  app.quitting = true; const said = tv.busy && tv.stop(); reach(); icon?.destroy(); icon = null; engine.stop(); link.stop(); phones.stop(); speech.close(); online.stop(); trial.clear(); store?.flush();
  if (said && !leaving) { e.preventDefault(); Promise.race([said, new Promise((ok) => { setTimeout(ok, 900); })]).then(() => app.quit()); } // the TV is told first: it would go on without us for a while, or keep the last picture
});
app.on('will-quit', () => { // a new version that is ready goes in now, if it may. Nobody waits for it then, so it is only opened to see whether it comes up
  const h = handing || (updates.alone && !trying && !leaving && !atWork() && { how: 'try', words: engine.whole ? ['--worked'] : [] }); if (h && updates.state.ready) try { updates.handOver(h.how, h.words); } catch (e) { console.error('the new version was not put in place:', e.message); }
});
app.whenReady().then(() => {
  if (trying && mac) app.dock.hide(); powerMonitor.on('shutdown', () => { leaving = true; }); powerMonitor.on('suspend', () => tv.stop()); // (nobody would be there to give it more)
  store = new Store(settled()); session.defaultSession.setPermissionRequestHandler((_w, p, done) => done(p === 'fullscreen')); protocol.handle('app', handler(path.join(root, 'ui')));
  menu(); const s = store.data.settings; extension(false); if (s.browser || s.browserSet) link.start(); if (!trying) phones.begin(); if (!quietly || pending.length || !s.browser) createWindow(); else if (mac) app.hide(); else if (!windows) createWindow(true); corner(); openFiles([...process.argv.slice(1), ...(renewed?.words || [])].filter(opens).map((f) => path.resolve(f))); up();
  if (app.isPackaged ? !process.env.LADA_PROFILE || elsewhere : elsewhere) { updates.begin(); setInterval(async () => { if (updates.alone && await still()) renew('quiet'); }, 60000); }
});
