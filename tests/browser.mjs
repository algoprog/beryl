// SPDX-License-Identifier: AGPL-3.0
// Videos in Chrome: does the improved picture lie over a page's video, in step with it, and does it start by itself however a website
// embeds the video?   browser.mjs CLIP PIECES [step,plain,ad,...]
//   CLIP: a video Chrome can play; PIECES: one in fragments (H.264 and AAC), the way players on websites get it. 10 s or more.
//   With names it only does those: "step" is whether it is in step, "off" whether it goes when switched off, the others are ways of embedding ("all": every one). TRAIL=1 tells what goes on meanwhile.
//   Starts a hidden Chrome ($CHROME) with an empty profile, never yours. Quit Beryl first: only one app can answer the extension.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createReadStream, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, sleep } from './drive.mjs';

const [clip, pieces, only = 'usual'] = process.argv.slice(2); let bad = 0; const say = (ok, ...t) => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', ...t); };

// ---- a website ----
const main = `<!doctype html><title>A website</title><style>body{margin:0;height:3000px;background:#223}video{display:block;width:1200px;height:675px;margin:60px auto}</style><video controls muted></video><script>
  const v = document.querySelector('video'), ms = new MediaSource(); if (location.search === '?file') v.src = '/clip.mp4'; else v.src = URL.createObjectURL(ms); v.play();
  ms.addEventListener('sourceopen', async () => { const sb = ms.addSourceBuffer('video/mp4; codecs="avc1.640028,mp4a.40.2"'), b = await (await fetch('/pieces.mp4')).arrayBuffer(); sb.addEventListener('updateend', () => ms.endOfStream(), { once: true }); sb.appendBuffer(b); }, { once: true });</script>`;
// What a video looks like inside a frame of another website, as embedded players do it.
const tools = `<script>
  const list = (async () => { const b = await (await fetch('/pieces.mp4')).arrayBuffer(), d = new DataView(b), out = []; let at = 0, from = 0; while (at < b.byteLength) { const n = d.getUint32(at), t = String.fromCharCode(...new Uint8Array(b, at + 4, 4)); if (t === 'moof') { out.push(b.slice(from, at)); from = at; } at += n; } out.push(b.slice(from)); return out; })();
  function feed(v, { ahead = 1e9, wait = 0 } = {}) {
    const ms = new MediaSource(); v.src = URL.createObjectURL(ms);
    ms.addEventListener('sourceopen', async () => { const sb = ms.addSourceBuffer('video/mp4; codecs="avc1.640028,mp4a.40.2"'), all = await list; await new Promise((r) => setTimeout(r, wait)); let i = 0;
      const next = () => { if (sb.updating) return; if (i >= all.length) { if (ms.readyState === 'open') ms.endOfStream(); clearInterval(t); return; } const b = sb.buffered, end = b.length ? b.end(b.length - 1) : 0; if (i < 2 || end - v.currentTime < ahead) sb.appendBuffer(all[i++]); }, t = setInterval(next, 50); sb.addEventListener('updateend', next); next(); }, { once: true }); return v;
  }
</script>`;
const css = '<style>html,body{margin:0;background:#112;overflow:hidden}video,x-player{display:block;width:100vw;height:100vh}button{position:fixed;inset:40% 40%;font-size:30px}</style>';
const player = (script, html = '<video muted controls playsinline></video>') => `<!doctype html><title>Player</title>${css}${html}${tools}<script>const v = document.querySelector('video');${script}</script>`;
const component = (mode, video) => player(`customElements.define('x-player', class extends HTMLElement { constructor() { super(); this.root = this.attachShadow({ mode: '${mode}' }); } connectedCallback() { this.root.innerHTML = '<style>video{width:100%;height:100%;display:block}</style>${video}'; } }); setTimeout(() => document.body.append(document.createElement('x-player')), 700);`, '');
const embeds = {
  plain: player('feed(v); v.play();'),
  file: player('v.src = "/clip.mp4"; v.play();'),
  attribute: player('', '<video muted autoplay playsinline controls src="/clip.mp4"></video>'),
  click: player('document.querySelector("button").onclick = (e) => { e.target.remove(); feed(v); v.play(); };', '<video playsinline preload=none></video><button>Play</button>'),
  detached: player('const x = document.createElement("video"); x.muted = true; x.controls = true; feed(x); x.play(); setTimeout(() => document.body.append(x), 1500);', ''),
  component: component('open', '<video muted autoplay playsinline src="/clip.mp4"></video>'),
  closed: component('closed', '<video muted autoplay playsinline src="/clip.mp4"></video>'),
  cleared: player('setTimeout(() => document.documentElement.replaceChildren(document.head, document.body), 500); setTimeout(() => { feed(v); v.play(); }, 900);'),
  cleared2: player('feed(v); v.play(); setTimeout(() => document.documentElement.replaceChildren(document.head, document.body), 700);'),
  rebuilt: `<!doctype html><title>x</title><body>…<script>setTimeout(() => { document.open(); document.write(${JSON.stringify(player('feed(v); v.play();')).replace(/<\/script/g, '<\\/script')}); document.close(); }, 400);</script>`,
  slow: player('v.src = "/slow.mp4?1.25"; v.play();'),
  thin: player('feed(v, { ahead: 2.2 }); v.play();'),
  latedata: player('feed(v, { wait: 4000 }); v.play();'),
  ad: player('v.src = "/clip.mp4#t=5"; v.play(); setTimeout(() => { feed(v); v.play(); }, 2500);'),
};
const around = (attrs) => `<iframe allow="autoplay; fullscreen" allowfullscreen style="display:block;width:1200px;height:675px;border:0;margin:40px auto" ${attrs}></iframe>`;
const outer = (kind, port) => {
  const src = `src="http://127.0.0.1:${port}/embed?${kind}"`, page = (body) => `<!doctype html><title>A website</title><style>body{margin:0;height:3000px;background:#223}</style>${body}`;
  if (kind === 'written') return page(`<div id=x></div><script>const f = document.createElement('iframe'); f.allow = 'autoplay'; f.style.cssText = 'display:block;width:1200px;height:675px;border:0;margin:40px auto'; x.append(f); const d = f.contentDocument; d.open(); d.write(${JSON.stringify(embeds.plain).replace(/<\/script/g, '<\\/script')}); d.close();</script>`);
  if (kind === 'reused') return page(`<div id=x></div><script>const f = document.createElement('iframe'); f.allow = 'autoplay'; f.style.cssText = 'display:block;width:1200px;height:675px;border:0;margin:40px auto'; x.append(f); window.w = f.contentWindow; w.mark = 1; setTimeout(() => { f.src = '/embed?plain'; }, 300);</script>`);
  if (kind === 'sandbox') return page(around(`sandbox="allow-scripts allow-same-origin" src="http://127.0.0.1:${port}/embed?plain"`));
  if (kind === 'srcdoc') return page(around(`srcdoc="${embeds.plain.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`));
  if (kind === 'grow') return page(around(`id=f src="http://127.0.0.1:${port}/embed?plain"`) + '<script>f.style.width = "300px"; f.style.height = "150px"; setTimeout(() => { f.style.width = "1200px"; f.style.height = "675px"; }, 1500);</script>');
  if (kind === 'two') return page(`<video id=big muted src="/clip.mp4" style="display:block;width:1500px;height:844px"></video><iframe allow="autoplay" style="position:fixed;right:0;bottom:0;width:800px;height:450px;border:0" id=f></iframe><script>big.play(); setTimeout(() => { big.pause(); f.src = 'http://127.0.0.1:${port}/embed?plain'; }, 5000);</script>`);
  return page(around(src));
};
const usual = ['step', 'off', 'plain', 'attribute', 'detached', 'closed', 'cleared2', 'rebuilt', 'written', 'ad', 'two', 'slow'], every = ['step', 'off', ...Object.keys(embeds), 'reused', 'sandbox', 'srcdoc', 'written', 'grow', 'two'], after = { ad: 2500, latedata: 4000, two: 5000, detached: 1500, component: 700, closed: 700, grow: 1500, cleared: 900, rebuilt: 400 } /* ms until the page itself starts it */;
const site = http.createServer((q, r) => {
  const [where, what] = q.url.split('?'), file = { '/clip.mp4': clip, '/pieces.mp4': pieces, '/slow.mp4': clip }[where], text = { '/': main, '/embed': embeds[what], '/site': where === '/site' && outer(what, port) }[where]; if (!file) { r.writeHead(text ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(text || ''); return; }
  const size = statSync(file).size, m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || ''), from = m ? +m[1] : 0, to = m?.[2] ? Math.min(+m[2], size - 1) : size - 1;
  r.writeHead(m ? 206 : 200, { 'content-type': 'video/mp4', 'access-control-allow-origin': '*', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(m ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) }); if (where !== '/slow.mp4') { createReadStream(file, { start: from, end: to }).pipe(r); return; }
  const step = Math.round(size / 19 * +what / 20), b = readFileSync(file); let at = from; const t = setInterval(() => { if (r.destroyed || at > to) { clearInterval(t); if (!r.destroyed) r.end(); return; } if (r.writableNeedDrain) return; r.write(b.subarray(at, Math.min(at + step, to + 1))); at += step; }, 50); // each request that many times as fast as it plays (for 19 s of video)
}).listen(0, '127.0.0.1'); await once(site, 'listening'); const { port } = site.address();

// ---- a Chrome of our own ----
const profile = mkdtempSync(path.join(tmpdir(), 'lada-chrome-')), chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required',
  `--ip-address-space-overrides=127.0.0.1:${port}=public` /* like a real website, which may not reach this computer by itself */, '--window-size=1512,900', '--screen-info={0,0 3024x1964 devicePixelRatio=2.0}', '--mute-audio', '--use-mock-keychain', '--disable-sync', '--disable-component-update', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
for (const q of ['SIGTERM', 'SIGINT']) process.once(q, () => process.exit(2)); process.once('exit', () => { chrome.kill('SIGKILL'); try { rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); } catch { /* a helper of its is still writing */ } }); chrome.on('error', (e) => { console.log('BAD  Chrome did not start:', e.message); process.exit(1); });
const calls = new Map(), targets = new Map() /* session -> what it is */, errors = []; let n = 0, rest = Buffer.alloc(0);
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++n; calls.set(id, { resolve, reject }); chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0'); });
chrome.stdio[4].on('data', (d) => {
  rest = Buffer.concat([rest, d]); for (let i; (i = rest.indexOf(0)) >= 0; rest = rest.subarray(i + 1)) {
    const m = JSON.parse(rest.subarray(0, i).toString()), p = m.params, s = p?.sessionId; if (m.id) { const c = calls.get(m.id); calls.delete(m.id); m.error ? c.reject(new Error(m.error.message)) : c.resolve(m.result); }
    else if (m.method === 'Target.attachedToTarget') { targets.set(s, p.targetInfo); send('Runtime.enable', {}, s).catch(() => {}); if (['page', 'iframe'].includes(p.targetInfo.type)) send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, s).catch(() => {}); }
    else if (m.method === 'Target.detachedFromTarget') targets.delete(s); else if (m.method === 'Target.targetInfoChanged') { for (const [k, t] of targets) if (t.targetId === p.targetInfo.targetId) targets.set(k, p.targetInfo); }
    else if (m.method === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
  }
});
const run = async (session, fn, ...a) => { const r = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true, userGesture: true }, session); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
const find = (fn) => [...targets].find(([, t]) => fn(t))?.[0], page = (id) => find((t) => t.targetId === id), TRAIL = process.env.TRAIL; let begun = 0, last = '';
/** What the frame over the video says: whether it is to be seen, how far it is off the page's video, and how the work goes. */
const look = async () => {
  let is = null; for (const [s, t] of targets) if (t.url.includes('/screen.html')) try { const x = await run(s, () => { const x = lada(); return x.at && { shown: !!x.shown, off: +(x.wanted - x.there).toFixed(4), paused: x.at.paused, size: x.info && `${x.info.width}×${x.info.height}, ${Math.round(x.info.fps)} fps`, running: x.running, at: +x.wanted.toFixed(2), from: +x.from.toFixed(2), ahead: +x.ahead.toFixed(2), stalls: x.stalls, takes: +x.takes.toFixed(2), busy: x.busy, stuck: x.at.stuck, seeking: x.at.seeking }; }); if (x && !(is?.shown && !is.paused)) is = x; } catch { /* it is going */ }
  if (TRAIL) { const text = JSON.stringify(is); if (text !== last) console.log('    ', String(Date.now() - begun).padStart(6), last = text); } return is;
};
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { const x = await look(); if (fn(x)) return { ...x, ms: Date.now() - t }; await sleep(40); } return null; };
const open = async (url) => { begun = Date.now(); return (await send('Target.createTarget', { url: `http://localhost:${port}/${url}` })).targetId; }, close = async (id) => { await send('Target.closeTarget', { targetId: id }); await sleep(300); };

// ---- the app, linked to it ----
const app = await launch(); await app.run(() => lada.setSettings({ browser: true, restore: true, upscale: true, smooth: true })); await app.run(() => lada.browserFolder());
await send('Target.setDiscoverTargets', { discover: true }); await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }); await send('Extensions.loadUnpacked', { path: path.join(app.profile, 'Chrome extension') }); await sleep(900);

const parts = only === 'usual' ? usual : only === 'all' ? every : only.split(',');

// ---- is it in step? ----
if (parts.includes('step')) for (const kind of ['pieces', 'file']) {
  const id = await open('?' + kind), first = await until((x) => x?.shown, 15000), site = page(id), name = `${kind}:`; if (!first) { say(false, name, 'no improved picture came'); await close(id); continue; } say(true, name, `improved picture after ${first.ms} ms (${first.size})`);
  const [a, b] = await run(site, () => { const v = document.querySelector('video'); return [v, v.nextElementSibling].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }); }); say(a.every((x, i) => Math.abs(x - b[i]) < 0.5), name, `lies over the video (${b.map((x) => Math.round(x)).join(', ')})`);
  await sleep(500); let there = 0, all = 0, worst = 0; for (const t = Date.now(); Date.now() - t < 5000; await sleep(60)) { const x = await look(); all++; if (x?.shown) { there++; worst = Math.max(worst, Math.abs(x.off)); } } say(there === all && worst < 0.05, name, `to be seen ${Math.round(100 * there / all)}% of the time while playing, off by ${Math.round(1000 * worst)} ms at most`);
  await run(site, () => document.querySelector('video').pause()); const still = await until((x) => x?.shown && Math.abs(x.off) < 0.003, 3000); say(still, name, 'the same picture when paused');
  await run(site, () => { const v = document.querySelector('video'); v.currentTime = v.duration * 0.6; }); await sleep(100); const jump = await until((x) => x?.shown && Math.abs(x.off) < 0.003, 8000); say(jump, name, `after a jump while paused: ${jump?.ms} ms`);
  const jumps = []; for (const part of [0.05, 0.55, 0.3]) { if (TRAIL) console.log('     to', part); await run(site, (part) => { const v = document.querySelector('video'); v.currentTime = v.duration * part; v.play(); }, part); await sleep(100); jumps.push((await until((x) => x?.shown && Math.abs(x.off) < 0.05, 8000))?.ms); await sleep(700); } say(jumps.every((x) => x !== undefined), name, `after jumps while playing: ${jumps.map((x) => x ?? 'never').join(', ')} ms`);
  await close(id);
}

// ---- does it start by itself? ----
for (const kind of parts) if (!['step', 'off'].includes(kind)) {
  const id = await open('site?' + kind); let wait = after[kind] || 0;
  if (kind === 'click') { await sleep(1200); for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: 756, y: 377, button: 'left', clickCount: 1 }, page(id)); wait = Date.now() - begun; }
  while (Date.now() - begun < wait + 200) { await look(); await sleep(60); } const first = await until((x) => x?.shown && !x.paused, 12000), t = Date.now() - begun - wait; let good = 0; for (let i = 0; first && i < 12; i++, await sleep(100)) if ((await look())?.shown) good++;
  say(first && good > 9, `${kind}:`, first ? `improved ${(t / 1000).toFixed(1)} s after the start${good > 9 ? '' : ', but gone again soon'}` : `never improved ${JSON.stringify(await look())}`); await close(id);
}

// ---- switched off ----
if (parts.includes('off')) { const id = await open('?file'); await until((x) => x?.shown, 15000); await app.run(() => lada.setSettings({ browser: false })); say(await until((x) => !x && !find((t) => t.url.includes('/screen.html')), 3000), 'gone when switched off'); await close(id); }
if (errors.length || app.errors.length) { bad++; console.log('page errors:', [...new Set(errors)].slice(0, 6), app.errors.slice(0, 6)); } await app.close(); site.close(); process.exit(bad ? 1 : 0);
