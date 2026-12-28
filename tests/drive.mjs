// SPDX-License-Identifier: AGPL-3.0
// Starts the app with a profile of its own and drives it over the DevTools protocol.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'); export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** `what` or $APP: the program of a packed app; without it the source folder, run by $ELECTRON. `env.LADA_PROFILE`: a profile that stays. */
export async function launch({ what = process.env.APP, args = [], visible = false, env = {} } = {}) {
  const stays = env.LADA_PROFILE !== undefined, profile = stays ? env.LADA_PROFILE : mkdtempSync(path.join(tmpdir(), 'lada-test-')), e = { ...process.env, LADA_PROFILE: profile, LADA_HIDDEN: visible ? '' : '1', ...env }; delete e.ELECTRON_RUN_AS_NODE;
  const p = spawn(what || process.env.ELECTRON || process.execPath, [...(what ? [] : [path.join(root, 'app')]), '--remote-debugging-port=0', '--mute-audio' /* nobody hears it */, ...args], { env: e, stdio: ['ignore', 'pipe', 'pipe'] }); let log = ''; for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { log += d; if (process.env.LADA_LOG) process.stderr.write(d); });
  const closed = new Promise((r) => { p.once('exit', r); }), end = () => { p.kill('SIGKILL'); if (!stays) try { rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); } catch { /* a helper of its is still writing */ } }; process.once('exit', end); process.once('uncaughtException', (err) => { console.error(err.message); process.exit(1); });
  let target; for (let i = 0; i < 600 && !target; i++) { await sleep(100); const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1]; if (port) try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page' && t.url.startsWith('app://')); } catch { /* not up yet */ } } if (!target) { p.kill(); throw new Error('the app did not start:\n' + log); }
  const ws = new WebSocket(target.webSocketDebuggerUrl), calls = new Map(), errors = []; let n = 0; await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { const c = calls.get(d.id); calls.delete(d.id); d.error ? c.reject(new Error(d.error.message)) : c.resolve(d.result); } else if (d.method.startsWith('Media.')) app.messages.push(d); else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); else if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type)) errors.push(d.params.args.map((a) => a.value ?? a.description).join(' ')); else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push(d.params.entry.text); };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++n; calls.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); }); await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
  const app = {
    errors, messages: [], send, get log() { return log; }, pid: p.pid, profile, closed,
    /** Runs `fn(...args)` (or an expression) in the page and returns its result. */
    async run(fn, ...a) { const r = await send('Runtime.evaluate', { expression: typeof fn === 'function' ? `(${fn})(...${JSON.stringify(a)})` : fn, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; },
    async until(fn, ms = 15000, ...a) { const t = Date.now(); while (Date.now() - t < ms) { const v = await app.run(fn, ...a); if (v) return v; await sleep(40); } throw new Error(`waited ${ms} ms for ${fn}`); },
    async shot(file, clip) { const r = await send('Page.captureScreenshot', { format: file.endsWith('jpg') ? 'jpeg' : 'png', ...(file.endsWith('jpg') ? { quality: 88 } : {}), ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }); writeFileSync(file, Buffer.from(r.data, 'base64')); },
    async close() { ws.close(); p.kill('SIGTERM'); const late = setTimeout(() => p.kill('SIGKILL'), 4000); await closed; clearTimeout(late); end(); },
  };
  await app.until(() => document.body?.dataset.ready === '1', +process.env.PATIENCE || 60000).catch((e) => { throw new Error(`the window does not come up: ${e.message}\n${[...errors, log].join('\n')}`); }); return app;
}

/** For the page: `seen` lists every picture drawn, with the number painted into it (12 squares along its top edge, whichever way it is turned) and the times of the patches used. */
export function watchPictures(bars = true) {
  const p = test.player, v = p.view, gl = v.gl, draw = v.draw.bind(v), add = v.add.bind(v); let used = []; gl.getExtension('EXT_color_buffer_float');
  window.pixelsOf = (x, y, w, h) => { const n = w * h * 4, o = new Uint8Array(n); if (gl.drawingBufferFormat !== gl.RGBA16F) { gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, o); return o; } const f = new Float32Array(n); gl.readPixels(x, y, w, h, gl.RGBA, gl.FLOAT, f); return f.map((c) => c * 255); /* HDR */ };
  window.seen = []; window.bars = bars; v.add = (q) => { used.push(q.time); add(q); };
  v.draw = () => {
    draw(); if (!v.filled) return; /* there is no picture yet */ let n = 0; if (window.bars) {
      const { width: W, height: H } = v.canvas, s = v.width / 1280, y = 50 * s / v.height, side = v.turn % 2, shown = (x) => [[x, y], [1 - y, x], [1 - x, 1 - y], [y, 1 - x]][v.turn], [lx, ly] = shown(0);
      const line = pixelsOf(side ? Math.round(lx * W) : 0, side ? 0 : H - 1 - Math.round(ly * H), side ? 1 : W, side ? H : 1);
      for (let b = 0; b < 12; b++) { const at = shown((50 + 20 * b) * s / v.width); if (line[(side ? H - 1 - Math.round(at[1] * H) : Math.round(at[0] * W)) * 4 + 1] > 128) n |= 1 << b; }
    }
    seen.push({ bar: n, at: p.shown, used, now: performance.now(), list: v.list.length }); used = [];
  };
}
