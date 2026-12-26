// SPDX-License-Identifier: AGPL-3.0
// Plays numbered clips (see tests/clips.py) and checks that every restored patch lands on exactly the picture it was made for.
import { existsSync, readFileSync } from 'node:fs';
import { launch, sleep, watchPictures } from './drive.mjs';
const a = await launch({ env: { LADA_LOG: '' } }); await a.until(() => test.player.engine.phase === 'ready', 60000); let bad = 0;
await a.run(watchPictures);
for (const file of process.argv.slice(2)) {
  const name = file.split('/').pop(); await a.run((f) => { seen.length = 0; test.player.stalls = 0; window.t0 = performance.now(); test.play(f); }, file);
  try {
    await a.until(() => test.player.error || test.player.view.filled, 20000); await a.until(() => test.player.error || test.player.video.ended || (!test.player.playing && !test.player.loading), 20000);
    const times = existsSync(file + '.json') ? JSON.parse(readFileSync(file + '.json', 'utf8')) : []; // when each numbered picture is shown, read from the file by another decoder
    const r = await a.run((times) => {
      const p = test.player, i = p.file?.info; if (p.error || !i) return { error: p.error || 'closed' }; const same = (t, bar) => Math.abs(times[bar] - t) < 0.0015;
      const frames = new Map(); for (const s of seen) frames.set(s.bar, s); let wrong = 0, patched = 0, off = 0; for (const s of seen) { if (!same(s.at + p.offset, s.bar)) wrong++; for (const t of s.used) { patched++; if (!same(t, s.bar)) off++; } } const last = [...frames.values()];
      return { playable: p.playable, drawn: frames.size, of: times.length, withPatch: last.filter((s) => s.used.length).length, wrong, off, stalls: p.stalls, size: `${v0(p)}`, found: p.found }; function v0(p) { return `${p.view.canvas.width}x${p.view.canvas.height}`; }
    }, times); const ok = !r.error && r.wrong === 0 && r.off === 0 && r.withPatch > 0; if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', name.padEnd(12), JSON.stringify(r));
  } catch (e) { bad++; console.log('BAD ', name, e.message.slice(0, 200), JSON.stringify(await a.run(() => ({ t: test.player.time, ready: test.player.video.readyState, range: test.player.range, waiting: test.player.waiting, err: test.player.error, dur: test.player.duration, seen: seen.length, buffered: test.player.video.buffered.length })))); }
  if (process.env.SHOTS) { await a.run(() => { const p = test.player; p.seek(2.5); }); await sleep(1300); await a.shot(`${process.env.SHOTS}/${name}.jpg`); } await a.run(() => test.leave()); await sleep(150);
}
if (a.errors.length) console.log('page errors:', a.errors); await a.close(); process.exit(bad ? 1 : 0);
