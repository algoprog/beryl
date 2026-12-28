// SPDX-License-Identifier: AGPL-3.0
// Starts a hidden Google Chrome ($CHROME) with an empty profile, never the person's own, and drives it over the DevTools protocol.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** `port`: of the website on this computer that is to look like one on the internet, which may not reach this computer by itself. Without it there is none. */
export async function startChrome(port) {
  const profile = mkdtempSync(path.join(tmpdir(), 'lada-chrome-')), chrome = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required',
    ...(port ? [`--ip-address-space-overrides=127.0.0.1:${port}=public`] : []), '--window-size=1512,900', '--screen-info={0,0 3024x1964 devicePixelRatio=2.0}', '--mute-audio', '--use-mock-keychain', '--disable-sync', '--disable-component-update', '--disable-background-networking', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  for (const q of ['SIGTERM', 'SIGINT']) process.once(q, () => process.exit(2)); process.once('exit', () => { chrome.kill('SIGKILL'); try { rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); } catch { /* a helper of its is still writing */ } }); chrome.on('error', (e) => { console.log('BAD  Chrome did not start:', e.message); process.exit(1); });
  const calls = new Map(), targets = new Map() /* session -> what it is */, errors = []; let n = 0, rest = Buffer.alloc(0);
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++n; calls.set(id, { resolve, reject, sessionId }); chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0'); });
  chrome.stdio[4].on('data', (d) => {
    rest = Buffer.concat([rest, d]); for (let i; (i = rest.indexOf(0)) >= 0; rest = rest.subarray(i + 1)) {
      const m = JSON.parse(rest.subarray(0, i).toString()), p = m.params, s = p?.sessionId; if (m.id) { const c = calls.get(m.id); calls.delete(m.id); m.error ? c?.reject(new Error(m.error.message)) : c?.resolve(m.result); }
      else if (m.method === 'Target.attachedToTarget') { targets.set(s, p.targetInfo); send('Runtime.enable', {}, s).catch(() => {}); if (['page', 'iframe'].includes(p.targetInfo.type)) send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, s).catch(() => {}); }
      else if (m.method === 'Target.detachedFromTarget') { targets.delete(s); for (const [id, c] of calls) if (c.sessionId === s) { calls.delete(id); c.reject(new Error('It is gone.')); } /* Chrome mostly gives no answer then */ }
      else if (m.method === 'Target.targetInfoChanged') { for (const [k, t] of targets) if (t.targetId === p.targetInfo.targetId) targets.set(k, p.targetInfo); }
      else if (m.method === 'Runtime.exceptionThrown') errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
    }
  });
  const run = async (session, fn, ...a) => { const r = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true, userGesture: true }, session); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  /** The session of a target. */
  const find = (fn) => [...targets].find(([, t]) => fn(t))?.[0];
  /** With the extension of the app that is running. */
  const extend = async (app) => { await app.run(() => lada.browserFolder()); await send('Target.setDiscoverTargets', { discover: true }); await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }); await send('Extensions.loadUnpacked', { path: path.join(app.profile, 'Chrome extension') }); };
  return { send, run, find, page: (id) => find((t) => t.targetId === id), extend, targets, errors };
}
