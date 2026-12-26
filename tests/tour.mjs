// SPDX-License-Identifier: AGPL-3.0
// Does the tour point at the right things, can they be used meanwhile, and is all as before when it is over?   tour.mjs [FOLDER FOR PICTURES]
//   APP as for packed.mjs, or nothing to try the source. WITHOUT: a reason why this computer could not improve pictures, to see what is said then
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './drive.mjs';

const shots = process.argv[2], sample = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sample.mp4'), visible = process.platform === 'linux'; if (shots) mkdirSync(shots, { recursive: true }); let bad = 0; const check = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', what, more); };
const a = await launch({ visible }), size = (width, height) => a.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: shots ? 2 : 1, mobile: false }), shot = async (name) => { if (shots) await a.shot(path.join(shots, `${name}.png`)); }, kept = () => JSON.parse(readFileSync(path.join(a.profile, 'beryl.json'), 'utf8')).settings; await size(1180, 760); await a.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }); /* a window nobody sees moves things slowly */ await sleep(300);
const at = (n) => a.until((n) => test.tour.on && test.tour.n === n && !test.tour.card.classList.contains('away'), 15000, n).then(() => sleep(320)), next = () => a.run(() => { test.tour.next.click(); }), press = async (key) => { for (const type of ['keyDown', 'keyUp']) await a.send('Input.dispatchKeyEvent', { type, key, code: key, ...(type === 'keyDown' && key.length === 1 && { text: key }), windowsVirtualKeyCode: key === 'Escape' ? 27 : key.toUpperCase().charCodeAt(0) }); };
/** Where the ring and the card are: around what it is about, inside the window, not on top of each other. */
const well = () => a.run(() => {
  const { stop, ring, card } = test.tour, box = (e) => e.getBoundingClientRect(), c = box(card), inside = c.left >= 0 && c.top >= 0 && c.right <= innerWidth && c.bottom <= innerHeight; if (!stop.at) return inside ? '' : 'the card is not in the window'; const r = box(ring), t = box(document.querySelector(stop.at));
  return !inside ? 'the card is not in the window' : r.left > t.left + 1 || r.top > t.top + 1 || r.right < t.right - 1 || r.bottom < t.bottom - 1 ? 'the ring is somewhere else' : stop.at !== '#drop' && c.left < r.right && c.right > r.left && c.top < r.bottom && c.bottom > r.top ? 'the card covers it' : '';
});
const { without } = await a.until(() => ['ready', 'failed'].includes(test.player.engine.phase) && test.player.engine, 300000); if (process.env.WITHOUT) await a.run((without) => { test.player.engineState({ ...test.player.engine, without }); }, process.env.WITHOUT); const idle = process.env.WITHOUT || without; if (idle) console.log(`     (${idle})`);
const before = await a.run(() => { test.player.want({ restore: false, upscale: true }); return { ...test.player.wants }; }), titles = [];

await a.run(() => { test.tour.welcome(); }); await sleep(400); await shot('0 welcome'); check('it is offered', (await a.run(() => document.querySelector('dialog h1').textContent)) === 'Welcome to Beryl'); await a.run(() => { document.querySelector('dialog .primary').click(); });
const count = await a.until(() => test.tour.on && test.tour.stops?.length); check('and has all its stops', count === (idle ? 7 : 8), count);
for (let n = 0; n < count; n++) {
  await at(n); const { title, film } = await a.run(() => ({ title: test.tour.title.textContent, film: test.player.file?.path || '' })), about = await a.run(() => test.tour.stop.at || ''); titles.push(title); const wrong = await well(); check(`${n + 1} ${title}`, !wrong && (n > 1) === /A balloon\.mp4$/.test(film), wrong);
  if (about === '#controls .parts' && idle) check('  and why this computer can’t', (await a.run(() => test.tour.text.textContent)).endsWith(idle)); else if (about === '#controls .parts') { check('  the squares are there first', !(await a.run(() => test.player.wants.restore))); await shot(`${n + 1} before`); await a.until(() => test.player.wants.restore && test.player.view.list.length > 0, 20000); await sleep(1200); check('  and are filled in by themselves', true); }
  if (about === '#compareButton') { await a.until(() => test.player.differs !== false, 5000); check('  the line is there', await a.run(() => !document.querySelector('#split').hidden)); }
  if (about === '#panel') { await a.until(() => document.querySelectorAll('#subs p').length === 2, 8000); check('  two languages', true, await a.run(() => [...document.querySelectorAll('#subs p')].map((p) => p.innerText).join(' | '))); }
  await sleep(150); await shot(`${n + 1}`); if (about === '#panel') { await a.run(() => { test.tour.back.click(); }); await at(n - 1); check('  back', !(await well()) && await a.run(() => !test.panel.open) && await a.until(() => !document.querySelector('#subs p'), 8000).catch(() => false)); await next(); await at(n); } if (n < count - 1) await next();
}
for (const [w, h] of [[720, 480], [1900, 1100]]) { await size(w, h); for (let n = 0; n < count; n++) { await a.run((n) => { test.tour.go(n); }, n); await at(n); const wrong = await well(); if (wrong || n === count - 1) check(`${w} × ${h}`, !wrong, wrong && `${titles[n]}: ${wrong}`); if (w === 720) await shot(`small ${n + 1}`); } } await size(1180, 760);
await next(); await sleep(300); const same = (x, y) => Object.keys(x).every((k) => x[k] === y[k]), now = await a.run(() => ({ on: test.tour.on, view: document.body.dataset.view, left: !!document.querySelector('#tour'), wants: { ...test.player.wants }, films: document.querySelectorAll('#recent li').length }));
check('all is as before', !now.on && !now.left && now.view === 'home' && !now.films && same(before, now.wants) && kept().toured && !kept().restore && kept().upscale, JSON.stringify(now));
await a.run(() => { test.tour.start(); }); await at(0); await press('Escape'); await sleep(100); check('Esc ends it', !(await a.run(() => test.tour.on)));
await a.run(() => { test.tour.start(); }); await at(0); await next(); await at(1); await next(); await at(2); await a.run((f) => { test.play(f); }, sample); await a.until(() => /sample/.test(test.player.file?.path) && test.player.shown >= 0, 10000); await sleep(200); check('opening a video ends it, too', await a.run(() => !test.tour.on && document.body.dataset.view === 'player' && test.player.wants.upscale));
check('no errors', !a.errors.length, a.errors.join('\n')); await a.close(); console.log(bad ? `${bad} WRONG` : 'all well'); process.exit(bad ? 1 : 0);
