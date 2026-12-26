// SPDX-License-Identifier: AGPL-3.0
// Is everything in a packed app, and does it run there? For GitHub's computers, which have no fast graphics chip: it asks what works, not how fast.
//   APP=/Applications/Beryl.app/Contents/MacOS/Beryl node packed.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, sleep } from './drive.mjs';

if (!process.env.APP) { console.error('Say which app: APP=.../Beryl.app/Contents/MacOS/Beryl'); process.exit(2); }
const here = import.meta.dirname, own = path.dirname(process.env.APP), engine = path.join(process.platform === 'darwin' ? path.join(own, '..', 'Resources') : path.join(own, 'resources'), 'engine'), exe = process.platform === 'win32' ? '.exe' : '';
const dir = mkdtempSync(path.join(tmpdir(), 'lada-packed-')); process.once('exit', () => rmSync(dir, { recursive: true, force: true })); for (const f of ['sample.mp4', 'sample.en.srt']) copyFileSync(path.join(here, f), path.join(dir, f)); const film = path.join(dir, 'sample.mp4');
let bad = 0; const began = Date.now(), check = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', `${((Date.now() - began) / 1000).toFixed(1).padStart(5)} s `, what, more); }, part = async (name, fn) => { try { await fn(); } catch (e) { check(name, false, e.message.split('\n').slice(0, 3).join(' ')); } };

// the small programs beside the engine: each starts, and says how it is used
for (const [name, says] of [['listen', '--speech MODEL'], ['translate', '--model FILE']]) { const r = spawnSync(path.join(engine, name, `beryl-${name}${exe}`), [], { encoding: 'utf8', timeout: 60000 }); check(`beryl-${name} starts`, r.stderr?.includes(says), r.error?.message || r.stderr?.trim().slice(0, 100)); }
await part('beryl-script', () => { // it runs what YouTube wants to be worked out; without the right to make machine code it would be four times slower
  const program = path.join(engine, 'script', `beryl-script${exe}`); if (!existsSync(program)) return console.log('--   there is no beryl-script here'); const file = path.join(dir, 'sum.js'); writeFileSync(file, 'let n = 0; for (let i = 0; i < 2e7; i++) n = (n + i * 7) % 1000003; console.log(n);');
  const t = Date.now(), said = execFileSync(program, ['--script', file], { encoding: 'utf8', timeout: 60000 }).trim(); let n = 0; for (let i = 0; i < 2e7; i++) n = (n + i * 7) % 1000003; check('beryl-script runs a script', said === String(n), `${said}, in ${Date.now() - t} ms`);
});

const a = await launch(), about = await a.run(() => lada.start()); check('the app opens', true, `version ${about.version}`); const wanted = JSON.parse(readFileSync(path.join(here, '..', 'app', 'package.json'), 'utf8')).version; check('it is the version it should be', about.version === wanted, wanted);
await part('the engine', async () => { await a.until(() => /ready|failed/.test(test.player.engine.phase), 240000); const e = await a.run(() => test.player.engine); check('the engine has loaded its models', e.phase === 'ready', e.device || `${e.error} ${e.detail || ''}`); });
await a.run(() => { test.player.video.muted = true; test.player.want({ restore: false, upscale: false, smooth: false }); });
await part('watching', async () => {
  await a.run((f) => { test.play(f); }, film); await a.until(() => test.player.error || (test.player.time > 1.5 && !test.player.waiting), 60000); const p = await a.run(() => { const v = test.player.video; return { error: test.player.error, time: test.player.time, wide: v.videoWidth, high: v.videoHeight, sound: v.webkitAudioDecodedByteCount, line: document.querySelector('.subtitles, #subtitles')?.innerText || '' }; });
  check('a film plays, with sound', !p.error && p.wide === 640 && p.high === 360 && p.sound > 0, JSON.stringify(p));
  const colours = await a.run(() => { const { gl, canvas } = test.player.view, one = new Uint8Array(4), out = []; test.player.view.draw(); for (const [x, y] of [[0.02, 0.97], [0.5, 0.05]]) { gl.readPixels(Math.floor(canvas.width * x), Math.floor(canvas.height * y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one); out.push([...one]); } return out; }); check('its picture is there', colours[0][2] > colours[0][0] + 20 && colours[1][1] > colours[1][2] + 20, `the sky ${colours[0]}, the hills ${colours[1]}`);
  await a.until(() => /balloon over the hills/.test(document.body.innerText), 8000).then(() => check('the subtitles next to it show', true), () => check('the subtitles next to it show', false));
  await a.run(() => test.player.seek(5)); await a.until(() => test.player.time > 5 && !test.player.waiting && !test.player.video.seeking, 20000); check('a jump', true);
});
await part('all three switches', async () => {
  await a.run(() => { test.player.want({ restore: true, upscale: true, smooth: true }); }); await a.until(() => test.player.error || (test.player.finished && test.player.shown >= 0 && !test.player.waiting && test.player.video.videoWidth > 640), 120000); const p = await a.run(() => ({ error: test.player.error, wide: test.player.video.videoWidth, high: test.player.video.videoHeight })); check('larger, smoother and restored', !p.error && p.wide > 640, JSON.stringify(p)); // never larger than the screen, which is small on GitHub's computers
});
await a.run(() => test.leave());
await part('converting', async () => {
  for (const [name, o] of [['HEVC', { format: 'mp4', codec: 'hevc' }], ['H.264, twice as large', { format: 'mp4', codec: 'h264', upscale: true }]]) {
    await a.run((f, o) => lada.convert([{ path: f }], { quality: 0.65, suffix: ' (made)', folder: '', ...o }), film, o); await a.until(() => /done|failed/.test(test.queue.jobs.at(-1)?.state), 180000); const j = await a.run(() => test.queue.jobs.at(-1)), made = j.state === 'done' && JSON.parse(execFileSync(path.join(engine, `lada-engine${exe}`), ['probe', j.output], { encoding: 'utf8' }));
    check(`converted to ${name}`, made && Math.abs(made.duration - 8) < 0.2 && made.videoCodec === o.codec && made.width === (o.upscale ? 1280 : 640) && made.audio.length === 1, made ? `${made.width}×${made.height}, ${made.duration.toFixed(1)} s, ${(statSync(j.output).size / 1e3).toFixed(0)} KB, in ${j.took?.toFixed(1)} s` : j.error);
  }
});
await part('the extension', async () => { const folder = path.join(a.profile, 'Chrome extension'); await a.run(() => lada.browserFolder()); await sleep(300); check('the extension for Chrome is laid out', ['manifest.json', 'worker.js', 'stream.js'].every((f) => existsSync(path.join(folder, f)))); });
const wrong = a.errors.filter((e) => !/404|416/.test(e)); check('no errors in the page', !wrong.length, wrong.join(' | ')); if (bad) console.log(a.log.split('\n').filter((l) => l && !/DevTools listening/.test(l)).slice(-30).join('\n')); await a.close(); console.log(bad ? `${bad} BAD` : 'All is well.'); process.exit(bad ? 1 : 0);
