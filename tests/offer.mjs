// SPDX-License-Identifier: AGPL-3.0
// The button on videos in Chrome: only the sound of a video is saved, and a video goes on in the app where it was on its page.   offer.mjs CLIP
//   CLIP: long.mp4 of clips.py. Starts a hidden Chrome with an empty profile. Quit Beryl first: only one app can answer the extension.
//   Needs yt-dlp ($BERYL_PROGRAM, or where the app has put it). SHOTS=folder keeps pictures of what is shown.
import { createReadStream, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { startChrome } from './chrome.mjs';
import { launch, sleep } from './drive.mjs';

const program = process.env.BERYL_PROGRAM || path.join(homedir(), 'Library/Application Support/Beryl/yt-dlp'); if (!existsSync(path.join(program, 'state.json'))) { console.log('-- the button on videos is not tested: yt-dlp is not here'); process.exit(0); }
const clip = process.argv[2]; let bad = 0; const check = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', what, more); };
const site = createServer((q, a) => {
  if (new URL(q.url, 'http://x').pathname === '/film') return a.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Balloon Tales: Above the Hills</title><style>body{margin:0;height:3000px;background:#f3f1ec;font:20px system-ui;color:#333}video{display:block;width:1120px;height:630px;margin:48px auto 24px}h1{width:1120px;margin:auto;font-size:30px}</style><video muted src="/clip.mp4"></video><h1>Above the Hills</h1><script>const v = document.querySelector("video"); v.currentTime = 12; v.play();</script>');
  if (q.url !== '/clip.mp4') return a.writeHead(404).end(); const { size } = statSync(clip), r = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range || ''), from = r ? +r[1] : 0, to = r?.[2] ? Math.min(+r[2], size - 1) : size - 1; a.writeHead(r ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(r && { 'content-range': `bytes ${from}-${to}/${size}` }) }); createReadStream(clip, { start: from, end: to }).pipe(a);
}); await new Promise((ok) => site.listen(0, '127.0.0.1', ok)); const { port } = site.address();

const app = await launch({ env: { BERYL_PROGRAM: program } }); await app.run(() => { test.player.video.muted = true; return lada.setSettings({ browser: true, restore: false, upscale: false, smooth: false }); });
const c = await startChrome(port); await c.extend(app); await sleep(900); const { targetId } = await c.send('Target.createTarget', { url: `http://localhost:${port}/film` }); await sleep(1500); const tab = c.page(targetId);
const mouse = (type, x, y) => c.send('Input.dispatchMouseEvent', { type, x, y, ...(type !== 'mouseMoved' && { button: 'left', clickCount: 1 }) }, tab), shot = async (name) => { if (process.env.SHOTS) writeFileSync(path.join(process.env.SHOTS, `${name}.png`), Buffer.from((await c.send('Page.captureScreenshot', { format: 'png' }, tab)).data, 'base64')); };
/** Where something is that the extension shows, by its words; it is in a part of the page that scripts can't look into. */
async function place(words) {
  const { root } = await c.send('DOM.getDocument', { depth: -1, pierce: true }, tab), text = (n) => (n.nodeValue || '') + (n.children || []).map(text).join(''), all = (n) => [n, ...(n.children || []), ...(n.shadowRoots || [])].flatMap((x) => x === n ? [n] : all(x)), attr = (n, k) => { const i = (n.attributes || []).indexOf(k); return i % 2 ? '' : n.attributes?.[i + 1] || ''; };
  const n = all(root).find((n) => n.nodeName === 'BUTTON' && (text(n).startsWith(words) || attr(n, 'title').startsWith(words))); if (!n) return null; try { const { model } = await c.send('DOM.getBoxModel', { nodeId: n.nodeId }, tab), [x, y, , , x2, y2] = model.border; return [(x + x2) / 2, (y + y2) / 2]; } catch { return null; }
}
async function press(words, ms = 20000) { for (const t = Date.now(); Date.now() - t < ms; await sleep(120)) { const at = await place(words); if (at) { await mouse('mouseMoved', ...at); await mouse('mousePressed', ...at); await mouse('mouseReleased', ...at); return true; } } check(`“${words}” is there to be pressed`, false); return false; }
const saved = () => { try { return readdirSync(path.join(app.profile, 'Downloads')); } catch { return []; } }, until = async (fn, ms) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(100)) if (await fn()) return true; return false; };

await mouse('mouseMoved', 700, 300); await sleep(300); await mouse('mouseMoved', 720, 320); check('the button comes', await press('Download this video')); check('it finds the video, and offers only its sound', await until(() => place('Only the sound'), 30000)); await shot('offer');
await press('Only the sound'); check('the sound is saved as a file', await until(() => saved().some((f) => /^Balloon Tales - Above the Hills\.(m4a|mp3)$/.test(f)), 30000), saved().join(', ')); await until(() => place('Show in'), 5000); await shot('offer-sound');
await press('Close'); await mouse('mouseMoved', 640, 340); await press('Download this video'); await press('Open in Beryl'); const there = await app.until(() => test.player.error || (test.player.shown >= 0 && !test.player.waiting), 30000).then(() => true, () => false), at = await c.run(tab, () => { const v = document.querySelector('video'); return { time: v.currentTime, paused: v.paused }; }), here = await app.run(() => ({ time: test.player.time, path: test.player.file?.path, error: test.player.error, name: test.player.file?.name }));
check('it goes on in the app', there && !here.error && here.name === 'Balloon Tales: Above the Hills', JSON.stringify(here)); check('from where it was on the page, which is paused', at.paused && at.time > 12 && here.time >= at.time - 0.2 && here.time < at.time + 8, JSON.stringify(at)); await sleep(300); await shot('offer-open');
check('no errors', !app.errors.length && !c.errors.length, [...app.errors, ...c.errors].slice(0, 4).join(' | ')); await app.close(); site.closeAllConnections(); process.exit(bad ? 1 : 0);
