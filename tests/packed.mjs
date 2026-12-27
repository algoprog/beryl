// SPDX-License-Identifier: AGPL-3.0
// Is everything in a packed app, and does it run there? For GitHub's computers, which have no fast graphics chip, or none: it asks what works, not how fast.
//   APP=/Applications/Beryl.app/Contents/MacOS/Beryl node packed.mjs
//   An AppImage keeps its files to itself: ENGINE=.../resources/engine names the same ones.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, createReadStream, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, sleep } from './drive.mjs';

if (!process.env.APP) { console.error('Say which app: APP=.../Beryl.app/Contents/MacOS/Beryl'); process.exit(2); }
const here = import.meta.dirname, mac = process.platform === 'darwin', apple = mac && process.arch === 'arm64', own = path.dirname(realpathSync(process.env.APP)), engine = process.env.ENGINE || path.join(own, mac ? '../Resources' : 'resources', 'engine'), exe = process.platform === 'win32' ? '.exe' : '';
const dir = mkdtempSync(path.join(tmpdir(), 'lada-packed-')); process.once('exit', () => rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })); for (const f of ['sample.mp4', 'sample.en.srt']) copyFileSync(path.join(here, f), path.join(dir, f)); const film = path.join(dir, 'sample.mp4');
let bad = 0; const began = Date.now(), check = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', `${((Date.now() - began) / 1000).toFixed(1).padStart(5)} s `, what, more); }, part = async (name, fn) => { try { await fn(); } catch (e) { check(name, false, e.message.split('\n').slice(0, 3).join(' ')); } };

// the small programs beside the engine: each starts, and says how it is used
for (const [name, says] of [['listen', '--speech MODEL'], ['translate', '--model FILE']]) { const r = spawnSync(path.join(engine, name, `beryl-${name}${exe}`), [], { encoding: 'utf8', timeout: 60000 }); check(`beryl-${name} starts`, r.stderr?.includes(says), r.error?.message || r.stderr?.trim().slice(0, 100)); }
await part('beryl-script', () => { // it runs what YouTube wants to be worked out; without the right to make machine code it would be four times slower
  const program = path.join(engine, 'script', `beryl-script${exe}`); if (!existsSync(program)) return console.log('--   there is no beryl-script here'); const file = path.join(dir, 'sum.js'); writeFileSync(file, 'let n = 0; for (let i = 0; i < 2e7; i++) n = (n + i * 7) % 1000003; console.log(n);');
  const t = Date.now(), said = execFileSync(program, ['--script', file], { encoding: 'utf8', timeout: 60000 }).trim(); let n = 0; for (let i = 0; i < 2e7; i++) n = (n + i * 7) % 1000003; check('beryl-script runs a script', said === String(n), `${said}, in ${Date.now() - t} ms`);
});

// a window that can be seen on Linux, where Chromium draws a hidden one only once or twice a second
const a = await launch({ visible: process.platform === 'linux' }), about = await a.run(() => lada.start()); check('the app opens', true, `version ${about.version}`); const wanted = JSON.parse(readFileSync(path.join(here, '..', 'app', 'package.json'), 'utf8')).version; check('it is the version it should be', about.version === wanted, wanted);
let without = ''; await part('the engine', async () => { await a.until(() => /ready|failed/.test(test.player.engine.phase), 240000); const e = await a.run(() => test.player.engine); without = e.without || ''; check(without ? 'the engine runs, and knows that it has no graphics chip here' : 'the engine has loaded its models', e.phase === 'ready' && !(apple && without), e.device || without || `${e.error} ${e.detail || ''}`); });
await a.run(() => { test.player.video.muted = true; test.player.want({ restore: false, upscale: false, smooth: false }); });
await part('watching', async () => {
  await a.run((f) => { test.play(f); }, film); await a.until(() => test.player.error || (test.player.time > 1.5 && !test.player.waiting), 60000); const p = await a.run(() => { const v = test.player.video; return { error: test.player.error, time: test.player.time, wide: v.videoWidth, high: v.videoHeight, sound: v.webkitAudioDecodedByteCount, line: document.querySelector('.subtitles, #subtitles')?.innerText || '' }; });
  check('a film plays, with sound', !p.error && p.wide === 640 && p.high === 360 && p.sound > 0, JSON.stringify(p));
  const colours = await a.run(() => { const v = test.player.view, { gl, canvas } = v, at = (x, y) => { x = Math.floor(canvas.width * x); y = Math.floor(canvas.height * y); if (!gl) return [...v.on.getImageData(x, canvas.height - 1 - y, 1, 1).data]; const one = new Uint8Array(4); gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one); return [...one]; }; v.draw(); return [at(0.02, 0.97), at(0.5, 0.05)]; }); check('its picture is there', colours[0][2] > colours[0][0] + 20 && colours[1][1] > colours[1][2] + 20, `the sky ${colours[0]}, the hills ${colours[1]}`);
  await a.until(() => /balloon over the hills/.test(document.body.innerText), 8000).then(() => check('the subtitles next to it show', true), () => check('the subtitles next to it show', false));
  await a.run(() => test.player.seek(5)); await a.until(() => test.player.time > 5 && !test.player.waiting && !test.player.video.seeking, 20000); check('a jump', true);
});
if (without) await part('without a graphics chip', async () => {
  const said = await a.run(() => { for (const n of ['restore', 'upscale', 'smooth']) test.controls.part(n); test.player.want({ restore: true, upscale: true, smooth: true }); return { note: document.querySelector('#engineNote').textContent, finished: test.player.finished, error: test.player.error }; }), from = await a.run(() => test.player.time); check('it says why pictures can not be improved', /can’t be restored/.test(said.note), said.note);
  await a.run(() => { test.player.want({ restore: false, upscale: false, smooth: false }); }); await a.until((t) => test.player.error || test.player.time > t + 0.5 || test.player.video.ended, 20000, from); check('and plays on', !said.error && !said.finished);
});
else await part('all three switches', async () => {
  await a.run(() => { test.player.want({ restore: true, upscale: true, smooth: true }); }); await a.until(() => test.player.error || (test.player.finished && test.player.shown >= 0 && !test.player.waiting && test.player.video.videoWidth > 640), 120000); const p = await a.run(() => ({ error: test.player.error, wide: test.player.video.videoWidth, high: test.player.video.videoHeight })); check('larger, smoother and restored', !p.error && p.wide > 640, JSON.stringify(p)); // never larger than the screen, which is small on GitHub's computers
});
await a.run(() => test.leave());
await part('converting', async () => {
  for (const [name, o] of [['HEVC', { format: 'mp4', codec: 'hevc', restore: !without }], without ? ['H.264', { format: 'mkv', codec: 'h264', restore: false }] : ['H.264, twice as large', { format: 'mp4', codec: 'h264', upscale: true }], ...(apple ? [] : [['ProRes', { format: 'mov', codec: 'prores', restore: false }]])]) {
    await a.run((f, o) => lada.convert([{ path: f }], { quality: 0.65, suffix: ' (made)', folder: '', ...o }), film, o); await a.until(() => /done|failed/.test(test.queue.jobs.at(-1)?.state), 180000); const j = await a.run(() => test.queue.jobs.at(-1)), made = j.state === 'done' && JSON.parse(execFileSync(path.join(engine, `lada-engine${exe}`), ['probe', j.output], { encoding: 'utf8' }));
    check(`converted to ${name}`, made && Math.abs(made.duration - 8) < 0.2 && made.videoCodec === o.codec && made.width === (o.upscale ? 1280 : 640) && made.audio.length === 1, made ? `${made.width}×${made.height}, ${made.duration.toFixed(1)} s, ${(statSync(j.output).size / 1e3).toFixed(0)} KB, in ${j.took?.toFixed(1)} s` : j.error);
  }
});
await part('a video on a website', async () => { // which needs yt-dlp: it is fetched here, 30 to 60 MB, unless $BERYL_PROGRAM has it
  const site = createServer((q, r) => { if (q.url === '/') { r.writeHead(200, { 'content-type': 'text/html' }).end('<title>A balloon</title><video src="film.mp4"></video>'); return; } if (q.url !== '/film.mp4') { r.writeHead(404).end(); return; } const { size } = statSync(film), w = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range || ''), from = w ? +w[1] : 0, to = w?.[2] ? Math.min(+w[2], size - 1) : size - 1; r.writeHead(w ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(w && { 'content-range': `bytes ${from}-${to}/${size}` }) }); createReadStream(film, { start: from, end: to }).pipe(r); });
  await new Promise((ok) => site.listen(0, '127.0.0.1', ok)); try {
    await a.run((t) => { const d = new DataTransfer(); d.setData('text/plain', t); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true })); }, `http://127.0.0.1:${site.address().port}/`);
    await a.until(() => { const s = document.querySelector('.link'); return s && (s.classList.contains('bad') || (s.hidden && !document.querySelector('.found').hidden)); }, 180000); const said = await a.run(() => document.querySelector('dialog').innerText.replace(/\n+/g, ' ')); check('it is found', /A balloon/.test(said), said);
    await a.run(() => [...document.querySelectorAll('dialog button')].find((b) => b.textContent === 'Download').click()); await a.until(() => { const l = [...document.querySelectorAll('.job')]; return l.length && l.every((j) => j.matches('.done, .failed')); }, 60000); const at = path.join(a.profile, 'Downloads'), got = existsSync(at) ? readdirSync(at) : []; check('and downloaded', got.some((f) => readFileSync(path.join(at, f)).equals(readFileSync(film))), got.join(', '));
  } finally { site.closeAllConnections(); site.close(); }
  const at = process.env.BERYL_PROGRAM || path.join(a.profile, 'yt-dlp'), folder = path.join(at, JSON.parse(readFileSync(path.join(at, 'state.json'), 'utf8')).version), program = path.join(folder, readdirSync(folder).find((f) => /^yt-dlp/.test(f))), script = path.join(engine, 'script', 'beryl-script'), app = process.env.APP; // what YouTube wants to be worked out needs a program for JavaScript: the app itself, where there is no small one
  const r = spawnSync(program, ['--ignore-config', '--no-plugin-dirs', '--verbose', '--no-js-runtimes', '--js-runtimes', existsSync(script) ? `quickjs:${script}` : `node:${app}`, '--simulate', 'http://127.0.0.1:9/'], { encoding: 'utf8', timeout: 90000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }), js = /JS runtimes: (.*)/.exec(r.stderr)?.[1] || r.error?.message || r.stderr; check('yt-dlp has something that runs JavaScript', /^(node|quickjs\S*)-\d/.test(js), js.slice(0, 200));
});
await part('the window', async () => { const popped = await a.run(() => !!window.open('https://example.invalid/')); await a.run(() => { location.href = 'https://example.invalid/'; }); await sleep(300); const at = await a.run(() => location.href); check('the page opens no other window and goes nowhere else', !popped && at.startsWith('app://'), at); });
await part('the extension', async () => { const folder = path.join(a.profile, 'Chrome extension'); await a.run(() => lada.browserFolder()); await sleep(300); check('the extension for Chrome is laid out', ['manifest.json', 'worker.js', 'stream.js'].every((f) => existsSync(path.join(folder, f)))); });
if (process.platform === 'win32') await part('closing the window', async () => {
  const shut = async (app, browser) => { await app.run((browser) => lada.setSettings({ browser }), browser); await app.run(() => { setTimeout(() => window.close(), 100); }); return Promise.race([app.closed.then(() => true), sleep(8000).then(() => false)]); };
  check('it ends Beryl', await shut(await launch(), false)); check('but not while videos in Chrome are on', !await shut(a, true) && (await fetch('http://127.0.0.1:47815/')).status === 404);
});
const wrong = a.errors.filter((e) => !/404|416/.test(e)); check('no errors in the page', !wrong.length, wrong.join(' | ')); if (bad) console.log(a.log.split('\n').filter((l) => l && !/DevTools listening/.test(l)).slice(-30).join('\n')); await a.close(); console.log(bad ? `${bad} BAD` : 'All is well.'); process.exit(bad ? 1 : 0);
