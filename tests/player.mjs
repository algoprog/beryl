// SPDX-License-Identifier: AGPL-3.0
// Colours of patches, the light of HDR, seeking, jumps while playing, and smoothness.   player.mjs colour|light|seek|jump|smooth CLIP...
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { launch, sleep, watchPictures } from './drive.mjs';
const [what, ...files] = process.argv.slice(2), a = await launch({ env: { LADA_LOG: '' } }); await a.until(() => test.player.engine.phase === 'ready', 60000); let bad = 0; const say = (ok, ...t) => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', ...t); };
await a.run(watchPictures, false);
for (const file of files) {
  const name = file.split('/').pop(), times = existsSync(file + '.json') ? JSON.parse(readFileSync(file + '.json', 'utf8')) : null; await a.run((f, b) => { window.bars = b; seen.length = 0; test.player.stalls = 0; test.play(f); }, file, !!times); await a.until(() => test.player.error || test.player.view.filled, 15000);

  if (what === 'colour') { // a patch made of the picture's true numbers must not show
    await a.run(() => test.player.pause()); await a.run((t) => test.player.seek(t - test.player.offset + 0.002), times[36]); await sleep(900);
    const r = await a.run((b64) => {
      const p = test.player, v = p.view, f = new VideoFrame(p.video), cs = f.colorSpace.toJSON(), x = Math.min(400, v.width - 256) & ~1, y = 120, yuv = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), bar = seen.at(-1).bar; f.close();
      const read = () => pixelsOf(x + 8, v.canvas.height - y - 248, 240, 240); v.clear(); v.draw(); const A = read(); v.add({ rect: [x, y, 256, 256], yuv, mask: new Uint8Array(16384).fill(255) }); v.draw(); const B = read(); v.clear();
      const mean = [0, 0, 0]; let max = 0, abs = 0; for (let i = 0; i < A.length; i++) if (i % 4 < 3) { const d = B[i] - A[i]; mean[i % 4] += d; abs += Math.abs(d); max = Math.max(max, Math.abs(d)); } return { bits: p.file.info.bits, colours: [cs.primaries, cs.transfer, cs.matrix].join(' '), bar, mean: mean.map((m) => +(m / 57600).toFixed(2)), abs: +(abs / 57600 / 3).toFixed(2), max: +max.toFixed(1) };
    }, readFileSync(file + '.yuv').toString('base64')); say(r.bar === 36 && r.mean.every((m) => Math.abs(m) < (r.bits > 8 ? 2 : 0.5)), name, JSON.stringify(r)); // of 255; the browser itself shows 10-bit video up to 1.8 off
  }

  if (what === 'light') { // HDR has to look as it does where the browser itself shows the file
    await a.run(() => { test.player.want({ restore: false }); test.player.pause(); test.player.seek(0.5); }); await sleep(900); const box = await a.run(() => { for (const e of document.querySelectorAll('body *')) if (e.id !== 'canvas' && !e.contains(test.player.view.canvas)) e.style.visibility = 'hidden'; const { x, y, width, height } = test.player.view.canvas.getBoundingClientRect(); return { x, y, width, height }; }), at = (n) => path.join(a.profile, `${n}.png`); await sleep(300); await a.shot(at('ours'), box); await sleep(1300);
    await a.run(async (b) => { const p = test.player, v = window.plain = document.createElement('video'); v.muted = true; v.src = p.file.url; v.style.cssText = `position:fixed;left:${b.x}px;top:${b.y}px;width:${b.width}px;height:${b.height}px;z-index:99999;object-fit:fill`; document.body.append(v); await new Promise((ok, no) => { v.onseeked = ok; v.onerror = () => no(new Error('the browser does not play it')); v.currentTime = p.video.currentTime; }); }, box); await sleep(600); await a.shot(at('theirs'), box);
    const r = await a.run(async (...l) => { window.plain.remove(); for (const e of document.querySelectorAll('body *')) e.style.visibility = ''; const [x, y] = await Promise.all(l.map(async (s) => { const i = await createImageBitmap(new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], { type: 'image/png' })), c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); return c.getImageData(0, 0, i.width, i.height).data; })); let sum = 0, most = 0, light = 0; for (let i = 0; i < x.length; i++) if (i % 4 < 3) { const d = Math.abs(x[i] - y[i]); sum += d; light += y[i]; most = Math.max(most, d); } const n = x.length * 0.75; return { as: test.player.view.light, off: +(sum / n).toFixed(2), most, light: +(light / n).toFixed(1) }; }, ...['ours', 'theirs'].map((n) => readFileSync(at(n)).toString('base64')));
    say(/^rec2100/.test(r.as) && r.off < 1.5 && r.light > 5, name, JSON.stringify(r)); // (the edges of the numbers painted into the clips are not made larger in quite the same way)
  }

  if (what === 'seek') {
    const dur = await a.run(() => test.player.duration), lat = { paused: [], playing: [] }; let wrong = 0, late = 0;
    for (const mode of ['paused', 'playing']) for (let k = 0; k < 9; k++) {
      const t = 0.05 + ((k * 0.377 + 0.31) % 1) * (dur - 1.4); await a.run((m) => test.player[m === 'paused' ? 'pause' : 'play'](), mode); if (mode === 'playing') await sleep(250);
      const from = await a.run((t) => { seen.length = 0; const n = performance.now(); test.player.seek(t); return n; }, t);
      const hit = await a.until((t, from) => { const s = seen.find((s) => s.now > from && s.used.length && Math.abs(s.at - t) < 1.5); return s && { ms: s.now - from, at: s.at, bar: s.bar }; }, 6000, t, from).catch(() => null); if (!hit) { late++; if (process.env.DEBUG) console.log('   no picture for', mode, t.toFixed(3), JSON.stringify(await a.run(() => { const p = test.player, v = p.video, s = p.stream, b = []; for (let i = 0; i < v.buffered.length; i++) b.push([v.buffered.start(i), v.buffered.end(i)]); return { err: p.error, t: v.currentTime, ready: v.readyState, seeking: v.seeking, paused: v.paused, want: p.wantPlay, wait: p.waiting, b, range: p.range, shown: p.shown, frames: p.frames.size, seen: seen.length, stream: s && [s.id, s.ended, s.chunks.length, s.fresh, s.sb?.updating] }; }))); continue; } lat[mode].push(Math.round(hit.ms));
      if (times) { const off = await a.run(() => test.player.offset); const s = await a.run(() => seen.filter((s) => s.used.length).map((s) => [s.bar, s.at, s.used])); for (const [bar, at, used] of s) if (Math.abs(times[bar] - at - off) > 0.0015 || used.some((u) => Math.abs(u - times[bar]) > 0.0015)) wrong++; }
      if (mode === 'paused' && hit.at > t + 0.002 && !(times && t + await a.run(() => test.player.offset) < times[0])) wrong++; // the picture at `t`, not a later one
    }
    const mid = (l) => [...l].sort((x, y) => x - y)[l.length >> 1]; say(!late && !wrong, name, `seek to restored picture, paused: median ${mid(lat.paused)} ms, worst ${Math.max(...lat.paused)}; playing: median ${mid(lat.playing)} ms, worst ${Math.max(...lat.playing)}; never came: ${late}, wrong pictures: ${wrong}`);
    // Stepping picture by picture, back and forth; and playing on after the end.
    if (times) { await a.run(() => test.player.pause()); await a.run(() => test.player.seek(1.5)); await sleep(700); const steps = []; for (const d of [1, 1, 1, -1, -1, 1]) { await a.run((d) => test.player.step(d), d); await sleep(160); steps.push(await a.run(() => seen.at(-1).bar)); } const d = steps.slice(1).map((s, i) => s - steps[i]); say(d.join() === '1,1,-1,-1,1', name, 'steps', d.join()); }
    await a.run((t) => { test.player.seek(t); test.player.play(); }, dur - 0.6); const end = await a.until(() => test.player.video.ended && !test.player.playing, 5000).catch(() => false); await a.run(() => test.player.play()); await sleep(500); const again = await a.run(() => test.player.time); say(end && again < (times ? times[0] - await a.run(() => test.player.offset) : 0) + 1, name, `plays to the end and starts again (at ${again.toFixed(2)} s)`);
  }

  if (what === 'jump') for (let go = 1, stalls = 1; go < 4 && stalls; go++) { // clips with a mosaic all the time: how soon it is restored, how soon it plays on, and whether it then has to wait again. What else the computer does can make it wait, but not three times in a row
    const dur = await a.run(() => test.player.duration), first = [], on = []; stalls = 0; await a.until(() => !test.player.video.paused, 8000); await sleep(500);
    for (let k = 0; k < +(process.env.JUMPS || 10); k++) {
      const t = (3.1 + k * 7.37) % (dur - 4); const from = await a.run((t) => { seen.length = 0; const n = performance.now(); test.player.seek(t); window.before = test.player.stalls; window.resumed = 0; test.player.video.addEventListener('playing', () => { window.resumed ||= performance.now(); }, { once: true }); return n; }, t);
      const r = await a.until((from) => { const s = seen.find((s) => s.now > from && s.used.length); return s && resumed && { first: s.now - from, on: resumed - from }; }, 8000, from); first.push(r.first); on.push(r.on); await sleep(1300); stalls += await a.run(() => test.player.stalls - before);
    }
    const mid = (l) => Math.round([...l].sort((x, y) => x - y)[l.length >> 1]), max = (l) => Math.round(Math.max(...l)); (stalls && go < 3 ? (...l) => console.log('again', ...l) : (...l) => say(!stalls, ...l))(name, `restored picture after ${mid(first)} ms (worst ${max(first)}), plays on after ${mid(on)} ms (worst ${max(on)}), waited again ${stalls} times`);
  }

  if (what === 'smooth') {
    const secs = +(process.env.SECS || 15); await a.until(() => !test.player.video.paused, 8000); await a.run(() => { seen.length = 0; }); await sleep(secs * 1000);
    const r = await a.run(() => { const s = seen, d = s.slice(1).map((x, i) => x.now - s[i].now), steps = s.slice(1).map((x, i) => x.at - s[i].at), f = test.player.frame; return { pictures: s.length, missed: steps.filter((x) => x > 1.5 * f).reduce((n, x) => n + Math.round(x / f) - 1, 0), expected: Math.round((s.at(-1).at - s[0].at) / f) + 1, patched: s.filter((x) => x.used.length || x.list).length, longest: Math.round(Math.max(...d)), stalls: test.player.stalls, speed: +test.player.speed.toFixed(2), ahead: +(test.player.range.to - test.player.time).toFixed(1), patchesMB: Math.round(test.player.bytes / 1048576) }; }); say(r.missed <= r.expected * 0.01 && !r.stalls, name, JSON.stringify(r));
  }
  await a.run(() => test.leave()); await sleep(200);
}
if (a.errors.length) { console.log('page errors:', a.errors); bad++; } await a.close(); process.exit(bad ? 1 : 0);
