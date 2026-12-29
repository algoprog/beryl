// SPDX-License-Identifier: AGPL-3.0
// Beryl as a command in a terminal: it converts videos, enhances pictures and downloads, with the same parts as the app but without a window.
// What was typed is read by words.js. Only the paths of finished files go to standard output, so that other programs can go on with them.
import { app, powerSaveBlocker, session } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { accessSync, constants, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Socket } from 'node:net';
import { tmpdir, totalmem } from 'node:os';
import path from 'node:path';
import { isatty } from 'node:tty';
import { cleanOf } from '../ui/own.js';
import { bytes, clock, rough } from '../ui/numbers.js';
import { forJob, MEMORY, sizeFor, sizesOf, TOO_SMALL } from '../ui/sizes.js';
import { atWork } from './atwork.js';
import { Engine } from './engine.js';
import { kindFor, pictureExtensions, videoExtensions } from './files.js';
import { placeOf, walk, withCopy } from './folders.js';
import { Jobs } from './jobs.js';
import { Models } from './models.js';
import { asBrowser, isWeb, Online } from './online.js';
import { Network } from './redraw.js';
import { isPicture, isVideo } from './series.js';
import { Store } from './store.js';
import { help, read, Unclear } from './words.js';

const mac = process.platform === 'darwin', windows = process.platform === 'win32', root = path.join(import.meta.dirname, '..'), WEEK = 6048e5, KINDS = { mp4: 'mp4', mkv: 'mkv', mov: 'mov', png: 'png', jpg: 'jpg', jpeg: 'jpg' };
/** The program that starts this one on Windows (engine/src/terminal) says how wide the terminal is, 0 when there is none. It hands on what is written here, and ends the input when somebody presses Ctrl+C. */
const handed = process.env.BERYL_TERMINAL, wide = handed === undefined ? isatty(2) ? process.stderr.columns || 80 : 0 : +handed || 0;
const own = (name) => path.join(app.getPath('userData'), name), many = (n, one, more = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : more}`;
let quiet = false, temp = '', engine = null, input = null /* on Windows, see `handed` */, wrong = false /* something did not work */, stopped = 0 /* somebody wants it to end: with this code */, halt = () => {} /* ends what is at work */, rest = () => {} /* `on`: it stands still */, over = () => {} /* it is not at work any more */;

// ---- what it says ----
/** Writes everything before it returns, so nothing is lost when the program ends right after. */
function put(fd, text) { let b = Buffer.from(text); while (b.length) try { b = b.subarray(writeSync(fd, b)); } catch (e) { if (e.code !== 'EAGAIN') return; /* nobody reads it any more */ const t = Date.now() + 5; while (Date.now() < t); } }
let shown = '', at = 0; const clear = () => { if (shown) put(2, '\r\x1b[K'); shown = ''; };
/** The line of a terminal that changes, and says how far it is. The name comes last: it is cut off when there is no room for it. */
function show(...parts) {
  if (!wide || quiet || stopped) return; const text = parts.filter(Boolean).join(' · '); if (text === shown || (shown && Date.now() - at < 100)) return; let line = '', room = wide - 1; for (const c of text) { room -= c.codePointAt(0) < 0x1100 ? 1 : 2; if (room < 0) break; line += c; } put(2, `\r\x1b[K${line}`); shown = text; at = Date.now();
}
const say = (text) => { if (quiet) return; clear(); put(2, `${text}\n`); }, fail = (name, why) => { wrong = true; clear(); put(2, `${name ? `${name}: ` : ''}${why}\n`); }, done = (file) => { clear(); put(1, `${file}\n`); };

// ---- how it begins and ends ----
/** For yt-dlp and FlashVSR's model. Once it has asked the network itself, Electron writes down some things when it ends, after all is tidied up: so then it ends at once. */
let reached = false; const ask = (url, o) => { reached = true; return session.fromPartition('command').fetch(url, o); };
/** Where files can be large: on Linux what is in /tmp is often kept in memory. */
function roomy() { if (process.platform === 'linux' && !process.env.TMPDIR) try { accessSync('/var/tmp', constants.W_OK); return '/var/tmp'; } catch { /* then as usual */ } return tmpdir(); }
/** Takes away what commands have left that were cut off. */
function sweep(dir) { for (const name of readdirSync(dir)) { const pid = +/^beryl-(\d+)-\w+$/.exec(name)?.[1]; if (pid) try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') try { rmSync(path.join(dir, name), { recursive: true, force: true }); } catch { /* it belongs to somebody else */ } } } }
function end(code) {
  clear(); over(); engine?.stop(); input?.destroy(); if (temp) { for (const what of ['unfinished', 'web', '']) try { rmSync(path.join(temp, what), { recursive: true, force: true, maxRetries: what || !windows ? 3 : 0 }); } catch { /* on Windows Electron still uses its own part of it: the next one sweeps that up */ } try { sweep(path.dirname(temp)); } catch { /* it may not be read */ } }
  if (reached) process.reallyExit(code); else app.exit(code);
}
/** Somebody wants it to end. What is at work is stopped, which takes away what is not finished, and the second time it ends at once. (Ctrl+C can come twice: from the terminal, and from the one that has started this, see unseen().) */
let since = 0; function stop(code) { if (stopped) { if (Date.now() - since > 300) end(stopped); return; } clear(); stopped = code; since = Date.now(); halt(); setTimeout(() => end(code), 6000); }

/** Does what `words` say. The first part comes before Electron is ready, and has to. */
export async function begin([command, ...words]) {
  let o; try {
    if (command === 'version') { put(1, `Beryl ${app.getVersion()}\n`); process.exit(0); } if (command === 'help') { const [about] = words.filter((w) => !w.startsWith('-')); if (about && !['convert', 'enhance', 'download'].includes(about)) throw new Unclear(`There is no command “${about}”.`); put(1, help(about, app.getVersion())); process.exit(0); }
    o = read(command, words); if (o.help) { put(1, help(command, app.getVersion())); process.exit(0); } if (command !== 'download' && o.files.some(isWeb)) throw new Unclear(command === 'convert' ? 'This is a link. Download it first, with “beryl download”.' : 'This is a link. It has to be a file.');
  } catch (e) { if (!(e instanceof Unclear)) throw e; put(2, `${e.message}\n“beryl help${command === 'help' ? '' : ` ${command}`}” says more.\n`); process.exit(2); }
  if (process.platform === 'linux' && !process.argv.includes('--ozone-platform=headless')) await unseen([command, ...words]);
  quiet = !!o.quiet; if (process.env.LADA_PROFILE) app.setPath('userData', process.env.LADA_PROFILE); /* for tests */ const dir = roomy(); try { sweep(dir); } catch { /* it may not be read */ } temp = mkdtempSync(path.join(dir, `beryl-${process.pid}-`)); app.setPath('sessionData', path.join(temp, 'session')); // the app can be open, too, and has that for itself
  app.disableHardwareAcceleration(); /* for this program, which draws nothing. The engine is another one */ app.userAgentFallback = asBrowser(app.userAgentFallback); if (mac) alone();
  for (const what of ['uncaughtException', 'unhandledRejection']) process.on(what, (e) => { fail('', `This should not have happened: ${e?.stack || e}`); end(1); });
  app.whenReady().then(async () => {
    for (const [s, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(s, () => stop(code)); const terminal = isatty(1) || isatty(2); process.on('SIGHUP', () => { if (terminal) stop(129); }); /* that was closed. With "nohup" it goes on, and has none */
    if (!windows) { process.on('SIGTSTP', () => { clear(); rest(true); process.kill(process.pid, 'SIGSTOP'); }); process.on('SIGCONT', () => rest(false)); } /* Ctrl+Z */ if (handed !== undefined) input = new Socket({ fd: 0, readable: true, writable: false }).on('end', () => stop(130)).on('error', () => stop(130)).resume(); // (read as a file it could not be let go of, and this would never end)
    over = atWork(own('commands')); powerSaveBlocker.start('prevent-app-suspension'); engine = new Engine(app.isPackaged ? path.join(process.resourcesPath, 'engine') : process.env.LADA_ENGINE || path.join(root, '..', 'engine', 'dist'), [], { apart: true });
    let code = 0; try { await (command === 'download' ? download(o) : change(o, command === 'enhance')); } catch (e) { if (!stopped) { fail('', e.message); if (e instanceof Unclear) code = 2; } } end(stopped || code || (wrong ? 1 : 0));
  });
}
/** Linux, where the program was started without one of its scripts (assets/terminal/beryl, and that of an AppImage: bundle.mjs). What they say has to be said at the start, that it needs no screen: so it starts once more. */
async function unseen(words) {
  const p = spawn(process.execPath, [...process.argv.slice(1).filter((w) => w === '--no-sandbox').slice(0, 1), '--ozone-platform=headless', '--log-level=3', ...(process.defaultApp ? [process.argv[1]] : []), '--', ...words], { stdio: 'inherit' }); for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => p.kill(s)); process.exit(await new Promise((ok) => { p.on('error', () => ok(1)); p.on('exit', (code) => ok(code ?? 1)); }));
}
/** A Mac: it is not in the Dock. But macOS takes it for the app, and tells it when somebody opens that: then the app is opened beside it. */
function alone() {
  const given = ['LADA_PROFILE', 'LADA_HIDDEN'].filter((k) => process.env[k]).flatMap((k) => ['--env', `${k}=${process.env[k]}`]) /* for tests */, open = (...more) => { if (app.isPackaged) execFile('/usr/bin/open', ['-n', ...given, '-a', path.resolve(process.execPath, '../../..'), ...more], () => {}); }; app.setActivationPolicy('prohibited');
  app.on('activate', () => open()); app.on('open-file', (e, file) => { e.preventDefault(); open('--args', file); }); app.on('open-url', (e, url) => { e.preventDefault(); open(url); });
}

// ---- convert and enhance ----
/** Whether two names lead to the same file, however they are written. */
function same(a, b) { try { const [x, y] = [a, b].map((f) => statSync(f, { bigint: true })); return x.ino === y.ino && x.dev === y.dev; } catch { return false; } }
/** Which files there are to do: [{ path, dir: where the copy goes, name: of the copy, if it was said, only: whether there is only one when something is pixelated in it }]. */
async function gather(o, photos, suffix, only) {
  const [fits, others, word, command] = photos ? [isPicture, videoExtensions, 'picture', 'enhance'] : [isVideo, pictureExtensions, 'video', 'convert'], found = await Promise.all(o.files.map((f) => stat(f).catch(() => null))), whole = found.some((s) => s?.isDirectory()), list = [];
  const to = o.output && path.resolve(o.output), there = to ? await stat(to).catch(() => null) : null, folder = !!to && (o.files.length > 1 || whole || !!there?.isDirectory() || /[\\/]$/.test(o.output)); if (folder && there && !there.isDirectory()) throw new Error(`${o.output} is a file. So many ${word}s need a folder.`);
  const ending = to && !folder ? KINDS[path.extname(to).slice(1).toLowerCase()] : ''; if (to && !folder) { const can = photos ? ['jpg', 'png'] : ['mp4', 'mkv', 'mov']; if (!can.includes(ending)) throw new Unclear(`Give the copy a name that ends in ${can.map((x) => `.${x}`).join(' or ')}, or a folder.`); if (o.format && o.format !== ending) throw new Unclear(`--format ${o.format} and the name ${path.basename(to)} don’t go together.`); if (there && !o.overwrite) throw new Error(`${o.output} is there already. --overwrite replaces it.`); }
  for (const [i, given] of o.files.entries()) {
    const file = path.resolve(given); if (!found[i]) { fail(given, 'This is not there.'); continue; } if (!found[i].isDirectory()) { if (others.includes(path.extname(file).slice(1).toLowerCase())) { fail(given, `This is a ${photos ? 'video' : 'picture'}. “beryl ${photos ? 'convert' : 'enhance'}” is for it.`); continue; } list.push({ path: file, dir: folder ? to : to ? path.dirname(to) : path.dirname(file), name: folder || !to ? '' : path.basename(to) }); continue; }
    const { videos, made, more } = await walk([file], fits), how = { to: to ? 'into' : 'beside', place: to, suffix }, had = o.all ? new Set() : await withCopy(videos, how, fits); if (!videos.length) say(`${given}: There are no ${word}s in it${made ? ', but for those that Beryl has made' : ''}.`);
    if (had.size) say(`${given}: ${had.size < videos.length ? `${had.size.toLocaleString('en')} of ${many(videos.length, word)}` : had.size === 1 ? `The only ${word} in it` : `All ${many(had.size, word)}`} ${had.size === 1 ? 'has' : 'have'} a copy already. --all takes ${had.size === 1 ? 'it' : 'them'} as well.`); if (more) say(`${given}: There are more than ${many(videos.length, word)} in it. These come first: “beryl ${command}” once more takes the next ones.`);
    list.push(...videos.filter((v) => !had.has(v)).map((v) => ({ path: v.path, dir: placeOf(v, how), name: '', only: only && !o.all })));
  } return { list, ending };
}
/** Videos, or with `photos` pictures. */
async function change(o, photos) {
  const restore = !o['no-restore'], times = photos && !o.flashvsr ? o.scale || 2 : 1, wish = { noise: o.noise && (o.strongly ? 'strong' : 'normal'), blocks: o.blocks && (o.strongly ? 'strong' : 'normal'), tape: !!o.tape }, clean = cleanOf(wish), look = clean && { turn: 0, mirror: false, shape: 0, clean }, more = !!(o.upscale || o.smooth || o.flashvsr || times > 1 || clean), needs = restore || !!(o.upscale || o.smooth || o.flashvsr || times > 1) /* a graphics chip */;
  const suffix = o.flashvsr ? ' (FlashVSR)' : photos ? more || !restore ? ' (enhanced)' : ' (restored)' : restore ? ' (restored)' : ' (enhanced)', { list, ending } = await gather(o, photos, suffix, restore && !more); if (!list.length || stopped) return;
  const flash = { same: 'As it is', hd: 'HD', fullhd: 'Full HD' }[o.flashvsr]; if (flash && totalmem() < MEMORY) throw new Error(TOO_SMALL); const codec = o.codec || 'hevc', format = ending || o.format || (codec === 'prores' ? 'mov' : 'mp4'); if (codec === 'prores' && !photos && format !== 'mov') throw new Unclear('ProRes only goes into a .mov.');
  let now = null, n = 0, settled = () => {}, pace = new Store(own('beryl.json')).data.pace; const network = new Network(new Models(process.env.BERYL_MODELS || own('models'), { fetch: ask }), { get: () => pace, set: (v) => { pace = v; } }, () => engine.state.cores);
  const count = () => list.length > 1 && `${n} of ${list.length}`, tell = () => { const j = now; if (!j) { show(engine.state.phase === 'loading' && 'Getting ready'); return; } if (!/^(waiting|working|paused)$/.test(j.state) && !j.ending) { settled(); return; } show(count(), j.all ? `Downloading FlashVSR, only this once: ${bytes(j.got)} of ${bytes(j.all)}` : j.looking ? `Looking for pixelated areas ${Math.floor(100 * j.done)}%` : `${Math.floor(100 * j.done)}%`, !j.all && !j.looking && !photos && j.fps > 0 && `${j.fps.toFixed(j.fps < 10 ? 1 : 0)} pictures a second`, !j.all && j.left > 1 && `about ${rough(j.left)} left`, j.name); };
  const jobs = new Jobs(engine, tell, () => {}, { dir: path.join(temp, 'unfinished'), network }); halt = () => { if (now) jobs.act(now.id, 'cancel'); else end(stopped); }; rest = (on) => { if (now) jobs.act(now.id, on ? 'pause' : 'resume'); }; engine.on('state', tell); engine.start(o.accurate ? 'accurate' : 'fast'); await engine.ready(); if (needs && engine.state.without) throw new Error(`${photos ? 'Pictures can’t be enhanced' : 'Videos can’t be restored, enlarged or made smoother'} on this computer. ${engine.state.without}${restore && !photos ? ' With --no-restore they are only converted.' : ''}`); if (flash && engine.state.withoutRedraw) throw new Error(engine.state.withoutRedraw);
  for (const f of list) {
    if (stopped) return; n++; const name = path.basename(f.path); try {
      const kind = f.name ? ending : photos ? o.format || kindFor(f.path) : format, part = [o.start, o.end].some((t) => t !== undefined) ? [clock(o.start || 0), o.end === undefined ? 'end' : clock(o.end)].join('-').replaceAll(':', '.') : ''; let redraw; if (flash) { const size = sizeFor(sizesOf((await engine.request('probe', { path: f.path })).info), flash); if (!size) throw new Error('FlashVSR can’t make pictures larger than Full HD, and this is larger already.'); redraw = forJob(size); }
      if (photos && times > 1) { const { times: most } = (await engine.request('probe', { path: f.path })).info; if (most < times) say(`${name}: ${most > 1 ? 'It becomes twice as wide and high: four times would be too large.' : 'It keeps its size: it is very large already.'}`); }
      mkdirSync(f.dir, { recursive: true }); const output = f.name ? path.join(f.dir, f.name) : o.overwrite ? path.join(f.dir, `${path.basename(f.path, path.extname(f.path))}${part && ` ${part}`}${suffix}.${kind}`) : jobs.output(f.path, { folder: f.dir, suffix, format: kind }, part); if (same(output, f.path)) throw new Error('The copy can’t take the place of the original. Give it another name.');
      if (stopped) return; jobs.add([{ path: f.path, kind: photos && !redraw ? 'photo' : undefined, output, only: f.only, start: o.start, end: o.end, look, redraw }], { restore, upscale: !!o.upscale || times > 1, times: times > 1 ? times : undefined, smooth: !!o.smooth, codec, format: kind, quality: photos ? 0.85 : { smaller: 0.5, best: 0.8 }[o.quality] || 0.65 });
      const j = now = jobs.list.at(-1); await new Promise((ok) => { settled = ok; tell(); }); now = null; if (j.state === 'done') done(j.output); else if (j.state === 'skipped') say(`${name}: Nothing in it is pixelated, so there is no copy.`); else if (j.state === 'failed') fail(name, j.error || 'It did not work.');
    } catch (e) { now = null; if (!stopped) fail(name, e.message); }
  }
}

// ---- download ----
async function download(o) {
  const to = o.output && path.resolve(o.output), there = to ? await stat(to).catch(() => null) : null, folder = !to || o.files.length > 1 || o.all || o.items || there?.isDirectory() || /[\\/]$/.test(o.output); if (folder && there && !there.isDirectory()) throw new Error(`${o.output} is a file. So many videos need a folder.`);
  const step = o.quality || 1080, seen = new Set(), waiting = new Set(); let asked = '', settled = () => {}, fetching = null; const tell = () => {
    const l = online?.downloads.list || [], d = l.find((x) => x.state === 'working'), all = l.length + waiting.size; for (const x of l) if (!seen.has(x) && /^(done|failed)$/.test(x.state)) { seen.add(x); if (x.state === 'done') done(x.output); else fail(x.name, x.error); } if (fetching?.phase === 'fetching') show(`Getting yt-dlp, the program that finds videos${fetching.all ? `, ${Math.floor(100 * fetching.got / fetching.all)}%` : ''}`);
    else if (d) show(all > 1 && `${Math.min(all, seen.size + 1)} of ${all}`, d.joining ? 'Putting it together' : `${Math.floor(100 * d.done)}%`, !d.joining && d.speed > 0 && `${(d.speed / 1e6).toFixed(1)} MB a second`, d.left > 1 && `about ${rough(d.left)} left`, d.name); else if (asked) show(asked); if (!online?.downloads.busy()) settled();
  };
  let online = null; online = new Online({ engine, own, temp: path.join(temp, 'web'), folder: () => folder ? to || process.cwd() : path.dirname(to), kept: () => false, apart: true, fetch: ask, changed: tell, finished: tell, fetching: (s) => { fetching = s; tell(); }, lost: () => {} }); const { look, downloads, program } = online, asking = new AbortController(), signal = asking.signal;
  halt = () => { asking.abort(); for (const d of downloads.list) downloads.act(d.id, 'cancel'); }; if (program.version && Date.now() - program.looked > WEEK) { asked = 'Looking whether there is a newer yt-dlp'; tell(); await program.newer().catch(() => {}); } /* the app does that in the background, for which there is no time here */ for (const link of o.files) waiting.add(link);
  for (const link of o.files) {
    if (stopped) break; try {
      asked = `Looking at ${link}`; tell(); const a = await look.at(link, { signal }); asked = ''; waiting.delete(link); if (stopped) break; if (o.list) { list(a); continue; }
      if (a.kind === 'list') {
        if (!o.all && !o.items) throw new Error(`There are ${many(a.entries.length, 'video')} here. --all takes them all, --items 1,3-5 only some, and --list shows them.`); const some = o.items?.map((n) => n - 1).filter((n) => n < a.entries.length); if (some && !some.length) throw new Error(`There are only ${many(a.entries.length, 'video')} here.`); downloads.addAll(a.id, { step, sound: !!o.sound, only: some }); continue;
      }
      if (o.sound && !a.sound) throw new Error('This video has no sound.'); if (!o.sound && !a.qualities.length) throw new Error('There is only sound here, no video. --sound downloads it.'); downloads.add(a.id, o.sound ? 'sound' : (a.qualities.find((q) => q.step && q.step <= step) || a.qualities.at(-1)).id, folder ? '' : path.basename(to).replace(/\.(mp4|mkv|webm|mov|m4a|mp3)$/i, ''));
    } catch (e) { asked = ''; waiting.delete(link); if (!stopped) fail(link, `${e.message}${e.code === 'signIn' ? ' Open its page in Chrome on this computer and use Beryl’s download button there.' : ''}`); }
  }
  await new Promise((ok) => { settled = ok; tell(); }); online.stop();
}
/** What there is at a link. */
function list(a) {
  clear(); if (a.kind === 'list') { const most = String(a.entries.length).length; put(1, `${a.title}: ${many(a.entries.length, 'video')}\n${a.entries.map((e, i) => `  ${String(i + 1).padStart(most)}  ${e.title}${e.length ? ` (${clock(e.length)})` : ''}\n`).join('')}`); return; }
  const l = [...a.qualities.map((q) => [q.label || 'as it is', q.bytes]), ...(a.sound ? [['only the sound', a.sound.bytes]] : [])], most = Math.max(...l.map(([t]) => t.length)); put(1, `${a.title}${a.length ? ` (${clock(a.length)})` : ''}\n${l.map(([t, b]) => `  ${b ? `${t.padEnd(most)}  ${bytes(b)}` : t}\n`).join('')}`);
}
