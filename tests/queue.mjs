// SPDX-License-Identifier: AGPL-3.0
// The conversion queue, settings and what happens when things go wrong.   queue.mjs SHORT LONG STREAMED
//   SHORT: a few seconds; LONG: at least 30 s; STREAMED: a kind the browser can not open itself (AVI, WMV...). Works on copies.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, sleep } from './drive.mjs';

const only = process.env.ONLY?.split(','), dir = mkdtempSync(path.join(tmpdir(), 'lada-queue-')), copy = (f, name) => { const to = path.join(dir, name + path.extname(f)); copyFileSync(f, to); return to; }; process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
const [short, long, streamed] = [copy(process.argv[2], 'Short clip'), copy(process.argv[3], 'Long clip'), copy(process.argv[4], 'Streamed clip')]; let bad = 0; const check = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', what, more); };
const a = await launch(), jobs = () => a.run(() => test.queue.jobs), job = async (i = -1) => (await jobs()).at(i), files = () => readdirSync(dir).filter((f) => f !== 'locked').sort(), state = async (s, ms = 30000, i = -1) => { await a.until((s, i) => test.queue.jobs.at(i)?.state === s, ms, s, i); return job(i); };
const convert = (file, o = {}) => a.run((f, o) => lada.convert([{ path: f }], { format: 'mp4', codec: 'hevc', quality: 0.65, suffix: ' (restored)', folder: '', ...o }), file, o), button = (label) => a.run((l) => { const b = [...document.querySelectorAll('#queue button')].findLast((x) => (x.getAttribute('aria-label') || x.textContent).startsWith(l)); b?.click(); return !!b; }, label);
const enginePid = () => { const l = execFileSync('ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' }).split('\n').map((x) => x.trim().split(/\s+/)); return +(l.find((x) => +x[1] === a.pid && x.slice(2).join(' ').endsWith('lada-engine'))?.[0] || 0); };
const part = async (name, fn) => { if (only && !only.includes(name)) return; try { await fn(); } catch (e) { check(name, false, e.message); } };

await a.until(() => test.player.engine.phase === 'ready', 60000);
await part('dialog', async () => { // through the window, as a person would
  await a.run((f) => { test.play(f); }, short); await a.until(() => test.player.playing && !test.player.video.paused); await a.run(() => document.querySelector('#convertThis').click()); await a.until(() => !!document.querySelector('dialog[open] [value=go]')); await a.run(() => document.querySelector('dialog [value=go]').click());
  const j = await state('done'), out = path.join(dir, 'Short clip (restored).mp4'); check('converted from the player', j.output === out && existsSync(out), `${j.took.toFixed(1)} s, ${j.scenes} scenes, ${(statSync(out).size / 1e6).toFixed(1)} MB`); await a.run(() => test.leave());
  await button('Play Short clip'); await a.until(() => test.player.file?.path.endsWith('(restored).mp4') && !test.player.video.paused && test.player.shown > 0.3); check('the new file plays', !(await a.run(() => test.player.error))); await a.run(() => test.leave());
});
await part('names', async () => { await convert(short); const j = await state('done'); check('a second one gets a new name', path.basename(j.output) === 'Short clip (restored) 2.mp4', path.basename(j.output)); });
await part('pause', async () => {
  await convert(long); await a.until(() => test.queue.jobs.at(-1).done > 0.1); check('pause button', await button('Pause')); await state('paused'); await sleep(700); const d = (await job()).done; await sleep(1200); check('stands still when paused', (await job()).done === d, `at ${(d * 100).toFixed(0)}%`);
  check('continue button', await button('Continue')); await a.until((d) => test.queue.jobs.at(-1).done > d + 0.05, 15000, d); check('goes on', true); const n = files().length; check('cancel button', await button('Cancel')); await state('cancelled'); await sleep(300); check('nothing left behind', files().length <= n - 1 && !files().some((f) => f.startsWith('Long clip (')), files().join(', '));
});
await part('order', async () => { // two wait, the second is taken out, then a cancelled one is tried again
  await convert(long); await convert(short, { format: 'mkv' }); await convert(short, { format: 'mov', codec: 'prores' }); const l = await jobs(); check('one at a time', l.at(-3).state === 'working' && l.at(-2).state === 'waiting' && l.at(-1).state === 'waiting', l.slice(-3).map((j) => j.state).join(', ')); await a.run((id) => lada.job(id, 'cancel'), l.at(-2).id); await a.until(() => test.queue.jobs.at(-3).done > 0.05); await a.run((id) => lada.job(id, 'cancel'), l.at(-3).id); const j = await state('done'); check('the next one follows', existsSync(j.output), path.basename(j.output)); await a.run((id) => lada.job(id, 'retry'), l.at(-2).id); check('try again works', existsSync((await state('done', 30000, -2)).output)); await a.run(() => lada.job('', 'clear')); check('the list can be cleared', (await jobs()).length === 0);
});
await part('broken', async () => {
  const text = path.join(dir, 'Not a video.mp4'), cut = path.join(dir, 'Cut short.mp4'); writeFileSync(text, 'just some words\n'.repeat(300)); writeFileSync(cut, readFileSync(short).subarray(0, 40000)); mkdirSync(path.join(dir, 'locked'), { mode: 0o500, recursive: true });
  for (const [what, file, o] of [['a text file', text], ['a file cut short', cut], ['a file that is gone', path.join(dir, 'gone.mp4')], ['a folder that can not be written', short, { folder: path.join(dir, 'locked') }]]) { const n = files().join(); await convert(file, o); const j = await state('failed', 10000); check(what, j.error && !/undefined|\bnull\b/.test(j.error) && files().join() === n, `“${j.error}”`); }
  for (const [what, f] of [['playing a text file', text], ['playing a file cut short', cut]]) { await a.run((f) => { test.play(f); }, f); await a.until(() => test.player.error, 8000); check(what, true, `“${await a.run(() => document.querySelector('#problem')?.innerText.replace(/\n+/g, ' ') || test.player.error)}”`); await a.run(() => test.leave()); }
});
await part('crash', async () => {
  for (const f of [short, streamed]) {
    await a.run((f) => { test.play(f); }, f); await a.until(() => test.player.found > 10 && !test.player.video.paused); const pid = enginePid(); process.kill(pid, 'SIGKILL'); await a.until(() => test.player.engine.phase !== 'ready'); await a.until(() => test.player.engine.phase === 'ready', 20000); const g = await a.run(() => { test.player.seek(1.5); return test.player.found; }); await a.until((g) => test.player.found > g + 5 && !test.player.video.paused && test.player.view.list.length > 0, 10000, g); check(`restores again after the engine died (${path.extname(f)})`, enginePid() !== pid); await a.run(() => test.leave());
  }
  await convert(long); await a.until(() => test.queue.jobs.at(-1).done > 0.05); process.kill(enginePid(), 'SIGKILL'); const j = await state('failed'); check('a conversion is reported as failed', true, `“${j.error}”`); check('no half file is left', !files().some((f) => f.startsWith('Long clip (')), files().join(', ')); await button('Try again'); await state('working'); await a.until(() => test.queue.jobs.at(-1).done > 0.1, 20000); check('and can be tried again', true); await button('Cancel'); await state('cancelled');
});
await part('settings', async () => {
  await a.run((f) => { test.play(f); }, long); await a.until(() => test.player.found > 10 && !test.player.waiting); for (const name of ['Accurate', 'Fast', 'Accurate']) { await a.run(() => document.querySelector('#settingsButton').click()); const [g, t] = await a.run((n) => { [...document.querySelectorAll('dialog[open] label')].find((l) => l.textContent === n).click(); return [test.player.gen, test.player.time]; }, name); await a.until((g) => test.player.gen > g && test.player.view.list.length > 0 && !test.player.waiting, 15000, g); check(`${name} can be chosen while watching`, (await a.run(() => test.player.time)) < t + 3, `at ${t.toFixed(1)} s`); await a.run(() => document.querySelector('dialog[open] .primary').click()); } await a.run(() => test.leave()); await sleep(500);
  const file = path.join(a.profile, 'beryl.json'), read = () => JSON.parse(readFileSync(file, 'utf8')); check('history is kept', read().recent.length > 0 && read().settings.detector === 'accurate', `${read().recent.length} videos`);
  await a.run(() => document.querySelector('#settingsButton').click()); await a.run(() => [...document.querySelectorAll('dialog[open] .switch')].at(-1).click()); await sleep(500); await a.run(() => document.querySelector('dialog[open] .primary').click()); await a.run((f) => { test.play(f); }, short); await a.until(() => test.player.shown > 0.3); await a.run(() => test.leave()); await sleep(600); check('nothing is kept when history is off', read().recent.length === 0 && await a.run(() => document.querySelector('#recent').hidden)); check('only the owner can read the file', (statSync(file).mode & 0o77) === 0);
});
const wrong = a.errors.filter((e) => !/404|416/.test(e)); check('no errors in the page', !wrong.length, wrong.join(' | ')); await a.close(); process.exit(bad ? 1 : 0);
