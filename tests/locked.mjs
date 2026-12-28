// SPDX-License-Identifier: AGPL-3.0
// The engine for videos from web pages: is it really locked in, and does it do its work there?
//   ENGINE=.../resources/engine node locked.mjs
//   Without a graphics chip, a program can do its work: BERYL_GPU=0, and BERYL_VULKAN=.../vk_swiftshader.dll for the one that comes with
//   Electron. That takes minutes, and shows that all networks calculate as they should on this system (the engine looks at that itself).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Engine } from '../app/main/engine.js';

const here = import.meta.dirname, dir = path.resolve(process.env.ENGINE || path.join(here, '../engine/dist')), film = path.join(here, 'sample.mp4'), bytes = readFileSync(film), began = Date.now(); let bad = 0;
const check = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', `${((Date.now() - began) / 1000).toFixed(1).padStart(5)} s `, what, more); }, within = (minutes, what, p) => Promise.race([p, new Promise((_, no) => { setTimeout(() => no(new Error(`${what}: nothing after ${minutes} minutes`)), minutes * 6e4).unref(); })]);
const e = new Engine(dir, ['--locked', '1']); let said = '', done = -1; e.on('crash', (why) => { said += why; }); e.on('state', (s) => { if (s.phase === 'loading' && s.done !== done) { done = s.done; console.log(`      ${((Date.now() - began) / 1000).toFixed(1).padStart(5)} s  loading: ${Math.round(done * 100)}%`); } });

try {
  e.start(); await within(20, 'the start', e.ready()); const { device, without } = e.state, slow = Date.now() - began > 3e5; check('it runs', true, device || without); if (process.env.BERYL_GPU) check('its networks give the right pictures', !without, without);
  let asked = 0; const site = createServer((_, r) => { asked++; r.end(bytes); }); await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
  for (const [what, at] of [['a film of the person', film], ['one on the network', `http://127.0.0.1:${site.address().port}/film.mp4`]]) { const r = await e.request('probe', { path: at }).then(() => 'it was opened', (x) => x.message); check(`it can not open ${what}`, r !== 'it was opened' && !asked, r); } site.close();
  if (!without) { // the film comes from "the browser" in pieces, and goes back larger, smoother and restored
    const got = []; let mime = '', failed = '', enough; const some = new Promise((ok) => { enough = ok; }); e.on('event', (m) => { if (m.event === 'streamInfo') mime = m.mime; if (m.event === 'streamFailed') { failed = m.error; enough(); } if (m.event === 'streamEnd') enough(); });
    e.on('media', (b) => { got.push(Buffer.from(b, 4)); if (got.length > 1 && got.reduce((n, g) => n + g.length, 0) > 20000) enough(); });
    e.send('feed', { source: 'film', op: 'file', size: bytes.length, until: bytes.length }); for (let at = 0; at < bytes.length; at += 50000) e.send('feed', { source: 'film', op: 'data', at }, bytes.subarray(at, at + 50000));
    await e.request('stream', { path: 'feed:film', place: 'a', stream: 1, time: 7.8, finished: true, sound: false, hevc: false, restore: true, upscale: true, smooth: true, width: 1280, height: 720, ahead: 14, reach: 0, reserve: 0 }); /* the film's last fifth of a second: a program that does the work of a graphics chip needs minutes for that, and GitHub's Macs are not equally fast */ await within(30, 'its pictures', some); e.send('streamStop', { place: 'a' });
    const tmp = mkdtempSync(path.join(tmpdir(), 'lada-locked-')); try { const f = path.join(tmp, 'made.mp4'); writeFileSync(f, Buffer.concat(got)); const i = failed ? {} : JSON.parse(execFileSync(e.binary, ['probe', f], { encoding: 'utf8' })); check('a film from the browser comes back larger and smoother', i.width === 1280 && i.height === 720 && i.fps > 50, failed || `${i.width}×${i.height}, ${i.fps} pictures a second, ${mime}`); } finally { rmSync(tmp, { recursive: true, force: true }); }
    // The network for fine lines is only loaded when an old video is cleaned, which is not done for web pages. It looks at a picture it knows first
    if (slow) console.log('--  the network for fine lines is not tried: it would take this computer too long'); else {
      e.stop(); const more = mkdtempSync(path.join(tmpdir(), 'lada-lines-')), r = spawnSync(e.binary, ['convert', film, path.join(more, 'made.mp4'), '--start', '1', '--end', '1.1', '--restore', '0', '--clean', '{"blocks":1,"fine":true}'], { encoding: 'utf8', timeout: 15 * 6e4, env: { ...process.env, LADA_LOG: '1' } }), said = r.stderr || r.error?.message || '', [, was, now] = /noise: ([\d.]+) before and ([\d.]+) after/.exec(said) || []; rmSync(more, { recursive: true, force: true });
      check('the network for fine lines gives the right picture', r.status === 0 && (was ? +was > 5 && +now < was / 3 : /\] fine lines: /.test(said)), (said.match(/.*(noise: |fine lines: ).*/g) || [said.slice(-300)]).join('; '));
    }
  }
} catch (x) { check('the locked engine', false, `${x.message}\n${said}`); }
e.stop(); console.log(bad ? `${bad} BAD` : 'All is well.'); setTimeout(() => process.exit(bad ? 1 : 0), 300);
