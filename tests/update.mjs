// SPDX-License-Identifier: AGPL-3.0
// Does Beryl put a new version in its own place? A server on this computer publishes a made-up next version, and then one that does not work.
//   APP=.../Beryl.app/Contents/MacOS/Beryl NEXT=.../build/next node update.mjs
//   APP     as for packed.mjs. A Mac app and an AppImage are copied first. What an installer has put there is replaced, so do that only where nobody uses Beryl
//   NEXT    what `npm run next` has made
//   SETUP   the installer of this version, for Windows: it puts it there again in between
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { list } from '../app/list.mjs';
import { launch, sleep } from './drive.mjs';

const { APP, NEXT, SETUP } = process.env; if (!APP || !NEXT) { console.error('Say which app, and where the next version is: APP=… NEXT=…'); process.exit(2); }
const here = import.meta.dirname, GOOD = '99.0.0', BAD = '99.0.1', kind = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : APP.endsWith('.AppImage') ? 'image' : 'deb', run = (f, ...a) => execFileSync(f, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const at = realpathSync(mkdtempSync(path.join(tmpdir(), 'beryl-renew-'))), film = path.join(at, 'A balloon.mp4'), name = readdirSync(NEXT).find((f) => f.includes(GOOD) && f.endsWith({ mac: '.zip', windows: '.exe', image: '.AppImage', deb: '.deb' }[kind])); copyFileSync(path.join(here, 'sample.mp4'), film); if (!name) throw new Error(`${NEXT} has no file for this kind of app`);
let bad = 0; const began = Date.now(), check = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', `${((Date.now() - began) / 1000).toFixed(1).padStart(5)} s `, what, more); }, until = async (what, fn, seconds = 60) => { for (let t = Date.now(); Date.now() - t < seconds * 1000; await sleep(200)) { const v = await fn(); if (v) return v; } throw new Error(`${what}: nothing after ${seconds} s`); };

// ---- a server with what is published ----
let from = NEXT, out = await list(NEXT, GOOD, '- **More.** It plays more.'); const server = createServer((q, r) => { const f = path.join(from, path.basename(q.url)); if (q.url === '/latest/download/beryl.json') r.end(JSON.stringify(out)); else if (q.url === `/download/v${out.version}/${path.basename(f)}` && existsSync(f)) { r.setHeader('content-length', statSync(f).size); createReadStream(f).pipe(r); } else r.writeHead(404).end(); }); await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
/** The file for this app, as BAD: it can be fetched, and that is all. */
function spoil() {
  const dir = path.join(at, 'bad'), file = path.join(dir, name.replace(GOOD, BAD)); mkdirSync(dir);
  if (kind === 'mac') { const app = path.join(dir, 'Beryl.app'), its = path.join(app, 'Contents'); mkdirSync(path.join(its, 'MacOS'), { recursive: true }); copyFileSync(path.join(APP, '../../Info.plist'), path.join(its, 'Info.plist')); run('/usr/bin/plutil', '-replace', 'CFBundleShortVersionString', '-string', BAD, path.join(its, 'Info.plist')); copyFileSync(path.join(APP, '../../Resources/engine/lada-engine'), path.join(its, 'MacOS/Beryl')); /* it says how it is used and ends: a program of the system would be killed outside of its place, and macOS would report a crash on the screen */ run('/usr/bin/ditto', '-c', '-k', '--keepParent', app, file); }
  else if (kind === 'windows') copyFileSync(path.join(process.env.SystemRoot, 'System32/where.exe'), file); else { writeFileSync(file, '#!/bin/sh\nexit 1\n'); chmodSync(file, 0o755); } return dir;
}

// ---- the app, as somebody has it ----
/** A copy of this version, or it once more where it was installed. */
function settle(name) {
  const apps = path.join(at, name); mkdirSync(apps); if (kind === 'mac') { const app = APP.slice(0, APP.indexOf('.app/') + 4); run('/usr/bin/ditto', app, path.join(apps, 'Beryl.app')); return path.join(apps, 'Beryl.app/Contents/MacOS/Beryl'); }
  if (kind === 'image') { copyFileSync(APP, path.join(apps, path.basename(APP))); return path.join(apps, path.basename(APP)); } if (kind === 'windows' && SETUP) run(SETUP, '/S'); return APP;
}
/** What runs the app now. */
function running(app) {
  if (kind === 'windows') return run('tasklist', '/FO', 'CSV', '/NH', '/FI', 'IMAGENAME eq Beryl.exe').split('\n').map((l) => /^"Beryl\.exe","(\d+)"/.exec(l)?.[1]).filter(Boolean);
  if (kind === 'mac') return run('ps', '-axww', '-o', 'pid=,comm=').split('\n').filter((l) => l.endsWith(` ${app}`)).map((l) => l.trim().split(' ')[0]);
  return readdirSync('/proc').filter((p) => { try { const exe = /^\d+$/.test(p) && readlinkSync(`/proc/${p}/exe`); return exe && (kind === 'image' ? exe === app || /\/\.mount_Beryl[^/]*\//.test(exe) : exe.startsWith('/opt/Beryl/')); } catch { return false; } }); // by the program: Chromium writes over the names and the environment of its processes
}
/** The first of them, whose end is the end of all. */
const first = (app) => kind === 'mac' || kind === 'windows' ? running(app) : running(app).filter((p) => { try { return /\/beryl$/.test(readlinkSync(`/proc/${p}/exe`)) && !readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('--type='); } catch { return false; } });
async function end(app) { for (const force of [false, true]) { for (const p of force ? running(app) : first(app)) try { if (kind === 'windows') run('taskkill', ...(force ? ['/F'] : []), '/PID', p); else process.kill(+p, force ? 'SIGKILL' : 'SIGTERM'); } catch { /* it is gone */ } if (await until('its end', () => !running(app).length, 20).catch(() => false)) return; } }
/** What it said and what runs, for when it goes wrong. */
const seen = (profile) => { const dir = path.join(profile, 'updates'), read = (f) => existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), 'utf8').trim() : '-'; return [`notes: ${existsSync(dir) ? readdirSync(dir).join(', ') : 'none'}`, `last: ${read('last.json')}`, `up: ${read('up')}`, `log: ${read('log')}`, ...(kind === 'windows' ? run('tasklist') : run('ps', '-axww', '-o', 'pid,ppid,etime,command')).split('\n').filter((l) => /beryl/i.test(l) && !/node/.test(l)).map((l) => l.trim().slice(0, 260))].join('\n      '); };
const home = kind === 'windows' ? path.join(process.env.APPDATA, 'Beryl') : '', env = { BERYL_UPDATES: `http://127.0.0.1:${server.address().port}`, BERYL_PATIENCE: '90' }, open = (what, more = {}) => launch({ what, visible: kind === 'deb' || kind === 'image', env: { ...env, ...more } }), update = (a) => a.run(() => lada.start().then((s) => s.update));
const up = (profile) => { try { return readFileSync(path.join(profile, 'updates', 'up'), 'utf8'); } catch { return ''; } }, noted = (profile) => { try { return JSON.parse(readFileSync(path.join(profile, 'updates', 'last.json'), 'utf8')); } catch { return {}; } }, remembered = (profile) => { try { return JSON.parse(readFileSync(path.join(profile, 'beryl.json'), 'utf8')).recent; } catch { return []; } };
/** Looks, and has all of the new version. */
async function has(a, version) { await a.run(() => lada.update('look')); const u = await until('all of the new version', async () => { const s = await update(a); return (s.ready || s.error) && !s.fetching && s; }, 240); if (u.next?.version !== version) throw new Error(`it knows of ${u.next?.version || 'no new version'}: ${u.error || u.why}`); return u; }
/** The window is closed, or it was told to go: until nothing of it runs any more. */
const gone = (app, seconds = 60) => until('the end of Beryl', () => !running(app).length, seconds);
async function part(what, fn) { let profile = ''; try { await fn((p) => { profile = p; }); } catch (e) { check(what, false, `${e.message}\n      ${profile ? seen(profile) : ''}`); } }

/** The same with a profile that stays when a program ends. */
const profileOf = (n) => { const p = path.join(at, `profile-${n}`); mkdirSync(p); return p; };

if (kind !== 'deb') await part('when it is quit', async (tell) => { // the system asks for a password before it installs a .deb, so that never happens by itself
  const app = settle('one'), profile = profileOf('one'); tell(profile); let a = await open(app, { LADA_PROFILE: profile }); const old = (await a.run(() => lada.start())).version; await has(a, GOOD); check('the new version is fetched by itself', true, `${old} → ${GOOD}`); check('the window says so', await a.run(() => !document.querySelector('#update').hidden)); a.send('Page.close').catch(() => {}); await a.closed;
  if (kind === 'windows') { await until('the new version', () => { try { return run('powershell', '-NoProfile', '-Command', `(Get-Item '${app}').VersionInfo.ProductVersion`).startsWith(GOOD) && !running(app).length; } catch { return false; } }, 180); await sleep(3000); }
  else { await until('the new version', () => up(profile) === GOOD, 120); await gone(app); await until('the end of the old one', () => !readdirSync(path.dirname(kind === 'mac' ? path.join(app, '../../..') : app)).some((f) => f.startsWith('.')), 30); }
  const l = noted(profile); check('when Beryl is quit, the new version takes its place', l.from === old && l.to === GOOD && !l.error, JSON.stringify(l)); a = await open(app, { LADA_PROFILE: profile }); const { version } = await a.run(() => lada.start()); check('and is there when it is opened again', version === GOOD, version); await a.close(); await gone(app);
});

await part('with “Restart Now”', async (tell) => {
  const app = settle('two'), profile = home || profileOf('two'); if (home) rmSync(home, { recursive: true, force: true }); tell(profile); const mine = { LADA_PROFILE: home ? '' : profile }; let a = await open(app, mine); const old = (await a.run(() => lada.start())).version; await has(a, GOOD);
  const note = path.join(profile, 'commands', String(process.pid)); mkdirSync(path.dirname(note), { recursive: true }); writeFileSync(note, ''); const no = await a.run((f) => lada.update('install', f).then(() => 'it went in', (e) => e.message), film); check('not while a command is at work in a terminal', /still at work in a terminal/.test(no), no); rmSync(note);
  a.run((f) => { lada.update('install', f); }, film).catch(() => {}); await a.closed; await until('the new version', () => up(profile) === GOOD, 240); await until('the film', () => remembered(profile).some((r) => r.path === film), 60); check('“Restart Now” brings the new version, and the film that was open', true, `${old} → ${GOOD}`); await end(app);

  // one that does not work
  a = await open(app, mine); const { version } = await a.run(() => lada.start()); check('it stays there', version === GOOD, version); from = spoil(); out = await list(from, BAD); rmSync(path.join(profile, 'beryl.json'), { force: true });
  const signed = kind === 'mac' && /^designated => .*anchor apple/m.test(run('/usr/bin/codesign', '-d', '-r-', app.slice(0, app.indexOf('.app/') + 4))), refused = await has(a, BAD); let why = '';
  if (signed) { why = refused.error; check('a signed app takes nothing that others have made or changed', !refused.ready && /not signed by the makers of Beryl/.test(why), why); await a.close(); return; }
  if (kind === 'deb') { why = await a.run((f) => lada.update('install', f).then(() => 'it was installed', (e) => e.message), film); check('one that does not work is not installed, and Beryl stays open', /Your system did not install it/.test(why), why); await a.close(); return; }
  a.run((f) => { lada.update('install', f); }, film).catch(() => {}); await a.closed; await sleep(2000); if (kind === 'windows') { await sleep(3000); } else { await until('the one before', () => /did not start/.test(noted(profile).error) && up(profile) === GOOD, 210); await until('the film in it', () => remembered(profile).some((r) => r.path === film), 60); await end(app); }
  a = await open(app, mine); const s = await a.run(() => lada.start()); check('when the new version does not work, the one before is there again', s.version === GOOD && (kind === 'windows' ? /could not be installed/ : /did not start, so version 99\.0\.0 is back/).test(s.update.last?.error), JSON.stringify([s.version, s.update.last])); // (what went wrong is kept, so that it is not tried again)
  await a.run(() => lada.update('look')); const u = await until('what it knows', async () => { const x = await update(a); return !x.looking && x; }); check('it is not fetched again by itself', u.next?.version === BAD && !u.fetching && !u.ready, JSON.stringify(u)); await a.close(); await gone(app);
  if (kind === 'image') await until('the files of the old ones to go', () => !readFileSync('/proc/mounts', 'utf8').includes('/.mount_Beryl'), 30).then(() => check('nothing holds on to the old ones', true), (e) => check('nothing holds on to the old ones', false, e.message));
});

server.close(); server.closeAllConnections(); rmSync(at, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); console.log(bad ? `${bad} BAD` : 'All is well.'); process.exit(bad ? 1 : 0);
