// SPDX-License-Identifier: AGPL-3.0
// Are the right subtitles made from speech, at the right times, translated, kept, and gone on with after a stop?   making.mjs CLIP
//   CLIP: talk.mkv of clips.py, in which somebody speaks Spanish. What was said, and when, is in the .json beside it.
//   Needs the models (docs/building.md): in $BERYL_MODELS, or where the app has put them. Without them nothing is tested.
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { Models } from '../app/main/models.js';
import { launch, sleep } from './drive.mjs';

const models = process.env.BERYL_MODELS || path.join(homedir(), 'Library/Application Support/Beryl/models'), { names } = await new Models(models).missing(['voice', 'speech', 'translate']); if (names.length) { console.log('-- making subtitles is not tested: the models are not here'); process.exit(0); }
const dir = mkdtempSync(path.join(tmpdir(), 'lada-making-')), film = path.join(dir, 'Film.mkv'), said = JSON.parse(readFileSync(`${process.argv[2]}.json`, 'utf8')), words = (s) => s.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) || []; process.once('exit', () => rmSync(dir, { recursive: true, force: true })); copyFileSync(process.argv[2], film);
let bad = 0; const check = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', what, more); }, a = await launch({ env: { BERYL_MODELS: models } }), kept = () => { try { return readdirSync(path.join(a.profile, 'made')).filter((f) => f.endsWith('.json')).length; } catch { return 0; } };
const open = async (f) => { await a.run(() => { test.player.want({ restore: false, upscale: false, smooth: false }); test.player.video.muted = true; }); await a.run((f) => { test.play(f); }, f); await a.until(() => test.player.shown >= 0); await a.run(() => test.player.pause()); await sleep(300); };
const lines = () => a.run(() => (test.subs.main?.data?.lines || []).map((l) => [l.from, l.to, l.text.replace(/^,+/, '').replace(/\\N/g, ' ')]).sort((x, y) => x[0] - y[0])), make = (o) => a.run((o) => { test.subs.make({ from: 'speech', language: '', ...o }); }, o);
const over = async () => { const t = Date.now(); await a.until(() => ['done', 'failed'].includes(test.subs.making?.phase), 90000); await sleep(200); return `${((Date.now() - t) / 1000).toFixed(1)} s`; };

await open(film); check('nothing is made by itself', await a.run(() => !test.subs.making && !test.subs.tracks.length));
await make({ into: '*' }); let time = await over(), l = await lines(); const all = new Set(l.flatMap((x) => words(x[2]))), want = said.flatMap((x) => words(x[1])), there = want.filter((w) => all.has(w)).length; check('what is said', there >= want.length * 0.85, `${there} of ${want.length} words in ${time}`);
check('in Spanish', await a.run(() => test.subs.main.language === 'es')); const off = said.map(([at, text]) => { const first = words(text).slice(0, 3); return Math.min(...l.filter((x) => words(x[2]).some((w) => first.includes(w))).map((x) => Math.abs(x[0] - at))); }); check('each at its time', off.every((x) => x < 0.8), off.map((x) => x.toFixed(2)).join(' '));
check('nothing where nobody speaks', !l.some((x) => x[0] > said[2][0] + 5 && x[1] < said[3][0]));
await make({ into: 'en' }); time = await over(); l = await lines(); const text = l.map((x) => x[2]).join(' ').toLowerCase(), expected = ['train', 'mountain', 'nine', 'ticket', 'water', 'sister', 'dog', 'luna', 'tomorrow', 'museum', 'friends', 'cold', 'coat'], found = expected.filter((w) => text.includes(w)); check('in English', found.length >= 10, `${found.length} of ${expected.length} words in ${time}: ${text}`);
await a.run(() => { test.player.seek(3); }); await a.until(() => /train/i.test(document.querySelector('#subs')?.innerText || ''), 5000).then(() => check('shown in the picture', true), () => check('shown in the picture', false));
await make({ into: 'el' }); await sleep(700); await a.run(() => test.subs.stopMaking()); await sleep(400); const some = await a.run(() => ({ whole: test.subs.main?.whole, busy: test.subs.busy })); check('stopped', !some.busy && !some.whole); await a.run(() => test.subs.makeAgain()); await over(); l = await lines(); check('and gone on with', l.length >= 4 && l.every((x) => /\p{Script=Greek}/u.test(x[2])), l[0]?.[2]);
await a.run(() => test.leave()); await sleep(200); renameSync(film, path.join(dir, 'Renamed.mkv')); await open(path.join(dir, 'Renamed.mkv')); check('there again, also under another name', (await a.run(() => test.subs.tracks.map((t) => t.into).sort().join())) === '*,el,en' && kept() === 1, await a.run(() => test.subs.tracks.map((t) => t.into).join()));
await a.run(() => test.leave()); await a.run(() => lada.setSettings({ history: false })); await sleep(400); check('forgotten with the history', kept() === 0); await open(path.join(dir, 'Renamed.mkv')); check('nothing is left of them', await a.run(() => !test.subs.tracks.length));
await make({ into: '*' }); await a.until(() => (test.subs.main?.data?.lines.length || 0) > 0, 60000); await a.run(() => test.leave()); await sleep(300); check('not kept without the history', kept() === 0); check('no errors in the page', !a.errors.length, a.errors.join(' | ')); await a.close(); process.exit(bad ? 1 : 0);
