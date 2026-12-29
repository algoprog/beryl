// SPDX-License-Identifier: AGPL-3.0
// yt-dlp, the program that finds the videos on websites and downloads them (github.com/yt-dlp/yt-dlp). It is fetched when it is first
// needed and brings itself up to date, because websites change often. Only what its makers signed is ever started. The app and commands in a
// terminal have it in one place, and can need it at the same time.
import { execFile, spawn } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, open, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { unzip } from './zip.js';
// (YouTube's videos can only be had by working something out with its own JavaScript: engine/src/script does that.)

const STABLE = 'yt-dlp/yt-dlp', DAILY = 'yt-dlp/yt-dlp-nightly-builds', DAY = 864e5; // the daily one is looked at when a website does not work with the other
const windows = process.platform === 'win32', [ASSET, FILE] = { win32: ['yt-dlp_win.zip', 'yt-dlp.exe'], linux: process.arch === 'arm64' ? ['yt-dlp_linux_aarch64.zip', 'yt-dlp_linux_aarch64'] : ['yt-dlp_linux.zip', 'yt-dlp_linux'] }[process.platform] || ['yt-dlp_macos.zip', 'yt-dlp_macos'];
// The key its versions are signed with: AC0C BBE6 848D 6A87 3464 AF4E 57CF 6593 3B5A 7581, from public.key in its repository.
const KEY = createPublicKey({ format: 'jwk', key: { kty: 'RSA', e: 'AQAB', n: '9Kxfc4xjwLdLYZbeQtXm83HAFV-zW9b_nqkI5PlhGXUxE1QoN1gDOZ4AK5R3Zv32as1IDvqQGKwetBinoO331A3_ktFxShGXXkS2HgGqqioUom1WpQ47zgTs7bt1utOxyxE0AKgO8Ez7iLdlqpqS-tDSHMq9uy8apoHTd5jb2doizvmz9Jykfwvj4BPR-MrcsA2tdszMej5mQp1Tjjrul2RBZnVMcXUPXxQ6nfS3ASmNiwznEmKNbGmNGFomVh7c1aGbtZDs450uRY6v8gRySyJgx-6TcR5u7Pz52rq6ZkBbQxa7pLftpYQ56SlJhq_yP9yB6h_1_vZz6EuLoqkOR6W5QfASvuFn6WohIO-S577jj32SDymMl2v9AO0KIzMIDqw_PKM0_lQpCpJCfoo12e4BzY5nAWlHSiu3wyBDmCOty8nOkFpBkE4oBX30lF1hwwjvWlzYT93o6hVoBjLQlLK25HCZFrlmO6uQEcv9OR20jNyuA1PXqrZ8ZoldVkPJ17iPSYCUEb4eT05J8uS7cas3Jqr1jvU4xwW67NeATxDvX3F8Si_whQW81w0r7wIAK3aqpTKJ3EP8onE5Xy-qsyfBChYqlteEDE3QJ-krrmU6HVwk4iJ8KE-1o47hTyinb3x9Rj-G56nc058y8QkgyBLX8nz7CF_vRiOyZJP82Y0' } });

/** Whether `sig` (OpenPGP, RSA with SHA-512, as its makers sign) is theirs for `data`. */
export function signed(data, sig, key = KEY) {
  try {
    if (sig[0] !== 0x89) return false; const s = sig.subarray(3, 3 + sig.readUInt16BE(1)); if (s[0] !== 4 || s[1] !== 0 || s[2] !== 1 || s[3] !== 10) return false;
    const head = 6 + s.readUInt16BE(4), n = head + 4 + s.readUInt16BE(head), m = s.subarray(n + 2, n + 2 + Math.ceil(s.readUInt16BE(n) / 8)), tail = Buffer.from([4, 0xff, 0, 0, 0, 0]), full = Buffer.alloc(512); tail.writeUInt32BE(head, 2); m.copy(full, 512 - m.length);
    return verify('sha512', Buffer.concat([data, s.subarray(0, head), tail]), key, full);
  } catch { return false; }
}
/** Whether version `a` ("2026.12.12", or with a time behind it) is later than `b`. */
export function later(a, b) { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; }
const some = (...names) => Object.fromEntries(names.filter((n) => process.env[n]).map((n) => [n, process.env[n]])); // it gets nothing else of what other programs left in the environment
const run = (file, args, options = {}) => new Promise((ok, no) => execFile(file, args, { timeout: 120000, windowsHide: true, ...options }, (e, out) => e ? no(e) : ok(out)));

/** Tells "state": { phase: "" | "fetching" | "ready", got, all, version }. */
export class Program extends EventEmitter {
  #having = null; #tried = 0; #busy = 0;
  /** `script`: the program that runs JavaScript for YouTube. Where there is none, this app itself has to do it, as Node. `apart`: as for the engine (engine.js). */
  constructor(dir, { fetch = globalThis.fetch, script = '', apart = false } = {}) {
    super(); Object.assign(this, { dir, fetch, apart: apart && !windows, script: existsSync(script) ? script : '', looked: 0, state: { phase: '', got: 0, all: 0, version: '' } }); this.#read();
  }
  /** What is there. Another Beryl may have fetched a newer one, or have looked for one, since this was asked the last time. */
  #read() {
    let s = {}; try { s = JSON.parse(readFileSync(path.join(this.dir, 'state.json'), 'utf8')); } catch { /* it was never fetched */ } this.looked = Math.max(this.looked, s.looked || 0); const there = (v) => !!v && existsSync(this.#file(v)), here = there(s.version) ? s.version : '';
    if (here !== this.version && (!there(this.version) || (here && later(here, this.version)))) this.state = { ...this.state, phase: here ? 'ready' : '', version: here };
  }
  get version() { return this.state.version; }
  #file(version) { return path.join(this.dir, version, FILE); }
  #set(s) { this.state = { ...this.state, ...s }; this.emit('state', this.state); }
  /** All at once: a command may end right after this. */
  #note() { const file = path.join(this.dir, 'state.json'), part = `${file}.${process.pid}`; try { writeFileSync(part, JSON.stringify({ version: this.version, looked: this.looked })); renameSync(part, file); } catch { try { rmSync(part, { force: true }); } catch { /* it may not be written there */ } } }

  /** Sees to it that it is there. Once a day it also looks for a newer one, without making anybody wait. */
  async ready() {
    this.#read(); if (this.version) { if (Date.now() - this.looked > DAY) { this.looked = Date.now(); this.newer().catch(() => {}); } return; }
    await (this.#having ??= this.#latest(STABLE).catch(() => '').then((tag) => this.#install(STABLE, tag)).finally(() => { this.#having = null; }));
  }
  /** Looks for a newer version and fetches it. `trouble`: a website did not work, so the daily ones count too. Returns whether there is a newer one now. */
  async newer(trouble = false) {
    const had = this.version; this.#read(); if (!this.version) return false; if (had && later(this.version, had)) return true; if (trouble) { if (Date.now() - this.#tried < 18e5) return false; this.#tried = Date.now(); } if (this.#having) { await this.#having.catch(() => {}); return true; }
    const have = this.version; for (const from of trouble ? [STABLE, DAILY] : [STABLE]) { const tag = await this.#latest(from).catch(() => ''); if (!tag || !later(tag, have)) continue; await (this.#having = this.#install(from, tag, true).finally(() => { this.#having = null; })); return true; }
    this.looked = Date.now(); this.#note(); return false;
  }
  async #latest(from) { const r = await this.fetch(`https://api.github.com/repos/${from}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`answer ${r.status}`); const t = String((await r.json()).tag_name || ''); if (!/^\d+(\.\d+)+$/.test(t)) throw new Error('no version'); return t; }
  /** `quiet`: there is one already, and nobody waits for this one. */
  async #install(from, tag, quiet = false) {
    const at = `https://github.com/${from}/releases/${tag ? `download/${tag}` : 'latest/download'}/`, fresh = path.join(this.dir, `new ${process.pid}`), offline = (e) => { if (!quiet) console.error('yt-dlp:', e.message); throw Object.assign(new Error(/^answer /.test(e.message) ? 'GitHub, where the program that finds videos comes from, does not give it out at the moment. Try it again later.' : 'The program that finds videos could not be fetched. Is this computer online?'), { cause: e, code: 'offline' }); }; if (!quiet) this.#set({ phase: 'fetching', got: 0, all: 0 });
    try {
      const get = async (name, tries = 1) => { try { const r = await this.fetch(at + name, { signal: AbortSignal.timeout(tries < 3 ? 10000 : 20000) }); if (!r.ok) throw new Error(`answer ${r.status}`); return Buffer.from(await r.arrayBuffer()); } catch (e) { if (tries > 2) throw e; await new Promise((ok) => setTimeout(ok, 1000 * tries)); return get(name, tries + 1); } }, [sums, sig] = await Promise.all([get('SHA2-256SUMS'), get('SHA2-256SUMS.sig')]).catch(offline);
      const want = sums.toString().split('\n').map((l) => l.trim().split(/\s+\*?/)).find(([, name]) => name === ASSET)?.[0]; if (!signed(sums, sig) || !/^[0-9a-f]{64}$/.test(want || '')) throw new Error('The program that finds videos did not pass its check, so it was not used.');
      await rm(fresh, { recursive: true, force: true }); await mkdir(fresh, { recursive: true }); const zip = path.join(fresh, 'zip'), h = createHash('sha256'); await this.#load(at + ASSET, zip, h, quiet).catch(offline); if (h.digest('hex') !== want) throw new Error('What was downloaded is damaged. Try it again later.');
      const out = path.join(fresh, 'out'); await mkdir(out); if (process.platform === 'darwin') await run('/usr/bin/ditto', ['-xk', zip, out]); else await unzip(zip, out); await rm(zip); await chmod(path.join(out, FILE), 0o755);
      const version = (await run(path.join(out, FILE), ['--ignore-config', '--version'])).trim(); if (!/^\d+(\.\d+)+$/.test(version)) throw new Error('The program that finds videos does not start on this computer.'); // the first start takes ten seconds, because the system looks through it
      if (!existsSync(this.#file(version))) { await rm(path.join(this.dir, version), { recursive: true, force: true }); await rename(out, path.join(this.dir, version)); } this.looked = Date.now(); this.#set({ phase: 'ready', version }); this.#note(); await this.#tidy();
    } catch (e) { if (!quiet) this.#set({ phase: '', got: 0, all: 0 }); throw e; } finally { await rm(fresh, { recursive: true, force: true }); }
  }
  async #load(url, file, hash, quiet) {
    let have = 0, tries = 0, all = 0; const f = await open(file, 'w');
    try {
      while (true) {
        const stop = new AbortController(); let timer = setTimeout(() => stop.abort(), 30000);
        try {
          const r = await this.fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: stop.signal }); if (!r.ok || (have && r.status !== 206)) throw new Error(`answer ${r.status}`); if (!have) all = +r.headers.get('content-length') || 0; let said = 0;
          for await (const b of r.body) { clearTimeout(timer); timer = setTimeout(() => stop.abort(), 30000); await f.write(b); hash.update(b); have += b.length; if (!quiet && Date.now() - said > 120) { said = Date.now(); this.#set({ got: have, all }); } } if (all && have < all) throw new Error('cut off'); return;
        } catch (e) { if (++tries > 4) throw e; await new Promise((ok) => setTimeout(ok, 800 * tries)); } finally { clearTimeout(timer); }
      }
    } finally { await f.close(); }
  }
  /** Removes the versions before this one, once they were not started for a day: one can still be at work, here or for another Beryl. */
  async #tidy() { if (this.#busy) return; for (const e of await readdir(this.dir, { withFileTypes: true }).catch(() => [])) { const at = path.join(this.dir, e.name); if (e.isDirectory() && /^(\d|new)/.test(e.name) && e.name !== this.version && Date.now() - (await stat(at).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs > DAY) await rm(at, { recursive: true, force: true }).catch(() => {}); } }
  /** Beryl ends: what was being fetched goes. */
  stop() { try { rmSync(path.join(this.dir, `new ${process.pid}`), { recursive: true, force: true }); } catch { /* it goes some other day */ } }

  /**
   * Starts it with `args`. Resolves to what it printed; rejects with an error whose `said` is what it says went wrong. `line` is given each
   * line instead, as it comes.
   */
  async start(args, { signal, line } = {}) {
    await this.ready(); signal?.throwIfAborted(); this.#busy++; const now = new Date(); utimes(path.join(this.dir, this.version), now, now).catch(() => {});
    const p = spawn(this.#file(this.version), ['--ignore-config', '--no-plugin-dirs', '--color', 'never', '--cache-dir', path.join(this.dir, 'cache'), '--socket-timeout', '20', ...(windows ? ['--encoding', 'utf-8'] : []), '--no-js-runtimes', '--js-runtimes', this.script ? `quickjs:${this.script}` : `node:${process.execPath}`, ...args], { stdio: ['ignore', 'pipe', 'pipe'], cwd: this.dir, windowsHide: true, detached: this.apart, env: { ...(windows ? { ...some('SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'), PATH: `${process.env.SystemRoot}\\System32`, PYTHONUTF8: '1' } : { ...some('HOME', 'TMPDIR'), PATH: '/usr/bin:/bin', LANG: process.platform === 'linux' ? 'C.UTF-8' : 'en_US.UTF-8' }), ...(!this.script && { ELECTRON_RUN_AS_NODE: '1' }) } });
    const quit = () => { p.kill('SIGTERM'); setTimeout(() => p.kill('SIGKILL'), 2000).unref(); }; signal?.addEventListener('abort', quit, { once: true }); let out = '', rest = '', said = ''; p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', (d) => { if (!line) { out += d; return; } const l = (rest + d).split(/[\r\n]+/); rest = l.pop(); for (const x of l) line(x); }); p.stderr.on('data', (d) => { said = (said + d).slice(-20000); });
    try { const why = await new Promise((ok) => { p.on('error', (e) => ok(e.message)); p.on('close', (code, sig) => ok(code || sig ? sig || `code ${code}` : '')); }); signal?.throwIfAborted(); if (line && rest) line(rest); if (why) throw Object.assign(new Error('It did not work.'), { said: said || why }); return out; } finally { signal?.removeEventListener('abort', quit); if (!--this.#busy) this.#tidy(); }
  }
}
