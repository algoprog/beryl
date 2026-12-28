// SPDX-License-Identifier: AGPL-3.0
// Are the pixelated areas restored in an overview, too?   saving.mjs MAIN TRUE
//   main.mp4 and main_true.mp4 of clips.py: the second is the same video before it was pixelated.
import { launch, sleep } from './drive.mjs';

const [main, clean] = process.argv.slice(2), a = await launch(); let bad = 0; const check = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', what, more); }, late = setTimeout(() => { check('in time', false); process.exit(1); }, 150000);
/** Makes an overview and keeps its pixels in the page under `name`. Gives its size and how long it took. */
const overview = async (f, name, restore) => {
  await a.run((f) => { test.play(f); }, f); await a.until((f) => test.player.file?.path === f && test.player.shown > 0.1, 15000, f); await a.run((restore) => { test.player.pause(); test.player.want({ restore }); }, restore); const t = Date.now(); await a.run(() => { test.saver.overview(); }); await a.until(() => !!document.querySelector('dialog[open] .taken canvas'), 60000); const took = Date.now() - t;
  const size = await a.run((name) => { const c = document.querySelector('dialog[open] .taken canvas'); (window.taken ||= {})[name] = c.getContext('2d').getImageData(0, 0, c.width, c.height); document.querySelector('dialog[open]').close(); return `${c.width} × ${c.height}`; }, name); await sleep(200); return `${size}, ${(took / 1000).toFixed(1)} s`;
};
try {
  await a.until(() => test.player.engine.phase === 'ready', 60000); console.log('    ', await overview(clean, 'clean', false), '|', await overview(main, 'plain', false), '|', await overview(main, 'restored', true));
  // only where something is different: how far from the video before it was pixelated? Pictures that were not taken at the same moment in both do not count
  const r = await a.run(() => {
    const { clean, plain, restored } = taken, k = clean.width / 2010, off = (a, b, i) => (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2])) / 3, sum = { changed: 0, compared: 0, before: 0, after: 0 };
    for (let c = 0; c < 20; c++) {
      let all = 0, far = 0, n = 0, before = 0, after = 0; for (let y = Math.ceil((106 + 280 * (c >> 2)) * k); y < (330 + 280 * (c >> 2)) * k; y++) for (let x = Math.ceil((32 + 490 * (c & 3)) * k); x < (506 + 490 * (c & 3)) * k; x++) { const i = (y * clean.width + x) * 4, d = off(plain, clean, i); far += d; all++; if (off(plain, restored, i) > 6) { n++; before += d; after += off(restored, clean, i); } }
      if (n > 50) sum.changed++; if (n > 50 && far / all < 3) { sum.compared += n; sum.before += before; sum.after += after; }
    } return { ...sum, before: sum.before / sum.compared, after: sum.after / sum.compared };
  }); check('an overview is restored', r.changed >= 8 && r.changed <= 16 && r.after < r.before * 0.75, `${r.changed} of 20 pictures, there ${r.after.toFixed(1)} from the true ones instead of ${r.before.toFixed(1)}`); check('no errors in the page', !a.errors.length, a.errors.join(' | '));
} catch (e) { check(e.message, false, `${a.errors.join(' | ')} ${a.log.slice(-600)}`); } clearTimeout(late); await a.close(); process.exit(bad ? 1 : 0);
