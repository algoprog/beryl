// SPDX-License-Identifier: AGPL-3.0
// New versions of Beryl: looks whether there is one, fetches it, makes sure that it is the published one, and puts it in the place of
// this one. That happens when Beryl has ended. A Mac app or an AppImage is one thing that can be moved: a small script does it
// (put.sh), opens the new version, and brings the one before back when the new one does not come up. On Windows the new version's
// installer does it, and for a .deb the system, which asks for the password.
import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, readdir, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { digest, fetched } from './fetched.js';
import { later } from './program.js';

const HOME = 'https://github.com/algoprog/beryl/releases', LIST = 'beryl.json', MINUTE = 6e4, HOUR = 36e5, PATIENCE = 180 /* the seconds a new version has to come up */;
const run = (file, args) => new Promise((ok, no) => execFile(file, args, { timeout: 9e5, windowsHide: true, maxBuffer: 1 << 24 }, (e, out, err) => e ? no(Object.assign(e, { err })) : ok(out + err)));
/** Removes what is not needed any more. On Windows something may still hold on to it, a virus scanner for example; then it goes another time. */
const gone = (at) => rm(at, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
/** What the system's administrator runs to install a package: a copy that no other program can change, and only when it is the published one. */
const INSTALL = `set -e; d=$(mktemp -d); trap 'rm -rf "$d"' EXIT; cp -- "$1" "$d/beryl.deb"; echo "$2  $d/beryl.deb" | sha256sum -c --status
if command -v apt-get > /dev/null; then DEBIAN_FRONTEND=noninteractive apt-get install -y "$d/beryl.deb"; else dpkg -i "$d/beryl.deb"; fi`;

/** How this copy came to be here, which says how another one takes its place: { kind, app, ending } (of the file for it), or { why } when it can't be replaced from within. */
export function placed({ packed, exe = process.execPath, env = process.env, system = process.platform, arch = process.arch }) {
  const may = (...all) => all.every((f) => { try { accessSync(f, constants.W_OK); return true; } catch { return false; } }), folder = { why: 'Beryl is in a folder that you may not change, so it can’t update itself.' }, copied = { why: 'This copy of Beryl was not installed, so it can’t update itself.' };
  if (!packed) return copied;
  if (system === 'darwin') { const app = exe.slice(0, exe.lastIndexOf('.app/Contents/MacOS/') + 4); return may(path.dirname(app), app) ? { kind: 'mac', app, ending: `-mac-${arch}.zip` } : /^\/Volumes\/|\/AppTranslocation\//.test(app) ? { why: 'Move Beryl to your Applications folder. From there it can update itself.' } : folder; }
  if (system === 'win32') return existsSync(path.join(path.dirname(exe), 'Uninstall Beryl.exe')) ? { kind: 'windows', app: exe, ending: `-win-${arch}.exe` } : copied;
  const real = (f) => { try { return realpathSync(f); } catch { return ''; } }; if (env.APPIMAGE && env.APPDIR && real(env.APPDIR) && real(exe).startsWith(`${real(env.APPDIR)}/`)) return may(path.dirname(env.APPIMAGE), env.APPIMAGE) ? { kind: 'image', app: env.APPIMAGE, ending: `-linux-${arch === 'x64' ? 'x86_64' : arch}.AppImage` } : folder; // these may also be left from another program that started this one
  let files = ''; try { files = readFileSync('/var/lib/dpkg/info/beryl.list', 'utf8'); } catch { /* another system */ } return real(exe) && files.split('\n').includes(real(exe)) ? { kind: 'deb', app: exe, ending: `-linux-${arch === 'x64' ? 'amd64' : arch}.deb` } : copied;
}

/**
 * Tells "state" whenever `state` has changed: { version, why (it can't update itself), next: { version, notes, size } or null, looking, fetching, got, ready, asks (the system will ask for a password), error, looked (when), last: { from, to, error, how, words } or null (how the last update went; see handOver) }.
 * `automatic()`: whether new versions are fetched and put in place without being asked for. `from`: another place to look at, for tests.
 */
export class Updates extends EventEmitter {
  #file = null; #stop = null; #due = Date.now() + MINUTE; #signature;
  constructor(dir, version, here, { fetch = globalThis.fetch, from = HOME, automatic = () => true } = {}) {
    super(); Object.assign(this, { dir, version, here, fetch, from, automatic }); let last = null; try { last = JSON.parse(readFileSync(path.join(dir, 'last.json'), 'utf8')); } catch { /* there was none */ }
    if (last && !last.error && last.to !== version) last = last.from === version ? { ...last, error: `Version ${last.to} could not be installed.` } : null;
    this.state = { version, why: here.why || '', next: null, looking: false, fetching: false, got: 0, ready: false, asks: here.kind === 'deb', error: '', looked: 0, last };
  }
  #set(s) { this.state = { ...this.state, ...s }; this.emit('state', this.state); }
  /** Whether it may be put in place without being asked for. A version that did not come up before is not tried again by itself. */
  get alone() { return this.state.ready && !this.state.asks && this.automatic() && !this.#failed(); }
  #failed() { const { last, next } = this.state; return !!last?.error && last.to === next?.version; }
  /** Looks when it is time to: a minute after Beryl was opened, then every four hours. */
  begin() { this.timer ||= setInterval(() => { if (Date.now() >= this.#due) this.look(); }, 15000).unref(); }
  /** The person was told how the last update went. One that failed is remembered, so that it is not tried again. */
  told() { let { last } = this.state; if (!last) return; if (last.error) this.#note(last = { ...last, told: true }); else gone(path.join(this.dir, 'last.json')); this.#set({ last: last.error ? last : null }); }
  #note(last) { mkdirSync(this.dir, { recursive: true }); writeFileSync(path.join(this.dir, 'last.json'), JSON.stringify(last)); }

  /** Looks which version is the newest. */
  async look() {
    if (this.state.looking || this.state.fetching) return; this.#set({ looking: true, error: '' }); let said;
    try { const next = await this.#newest(); this.#due = Date.now() + 4 * HOUR; said = { next, looked: Date.now(), ready: this.state.ready && next?.version === this.state.next?.version }; } catch (e) { this.#due = Date.now() + HOUR / 4; said = { error: e.message }; }
    this.#set({ looking: false, ...said }); await this.#clear(this.state.next?.version); if (this.state.next && !this.state.ready && this.automatic() && !this.#failed()) await this.get();
  }
  async #newest() {
    const r = await this.fetch(`${this.from}/latest/download/${LIST}`, { signal: AbortSignal.timeout(30000), cache: 'no-store' }).catch(() => { throw new Error('GitHub, where new versions are published, can’t be reached. Is this computer online?'); }); if (r.status === 404) return null; // there is none yet
    const l = r.ok && await r.json().catch(() => null), odd = 'GitHub, where new versions are published, answers in a way that this Beryl does not understand.'; if (!l || !/^\d+\.\d+\.\d+$/.test(l.version) || !Array.isArray(l.files)) throw new Error(odd); if (!later(l.version, this.version)) return null;
    this.#file = null; const next = { version: l.version, notes: String(l.notes || ''), size: 0 }; if (!this.here.kind) return next; const has = this.here.kind === 'mac' && process.getSystemVersion?.(); if (has && l.macos && later(l.macos, has)) throw new Error(`Beryl ${l.version} is out. It needs macOS ${l.macos.replace(/\.0$/, '')} or newer.`);
    const f = l.files.find((x) => x.name === `Beryl-${l.version}${this.here.ending}`); if (!f) throw new Error(`Beryl ${l.version} is out, but not yet for this kind of computer.`); if (!(f.size > 0) || !/^[0-9a-f]{64}$/.test(f.sha256)) throw new Error(odd); this.#file = f; return { ...next, size: f.size };
  }
  /** Removes what is left of other versions. */
  async #clear(keep) { for (const v of await readdir(this.dir).catch(() => [])) if (/^\d+\.\d+\.\d+$/.test(v) && v !== keep) await gone(path.join(this.dir, v)); }

  /** Fetches the new version and makes sure that it is the published one. What was fetched when it is stopped is kept. Returns whether it is ready. */
  async get() {
    const { next, ready, fetching } = this.state, file = this.#file; if (ready) return true; if (!next || !file || fetching) return false; const dir = path.join(this.dir, next.version), mac = this.here.kind === 'mac', stop = this.#stop = new AbortController(); this.#set({ fetching: true, got: 0, error: '' });
    try {
      await mkdir(dir, { recursive: true }); const at = path.join(dir, file.name);
      if (!existsSync(this.#new())) {
        const { bavail, bsize } = await statfs(dir); if (bavail * bsize < file.size * (mac ? 5 : 2)) throw new Error('There is not enough free space on this disk for the new version.');
        let told = 0; await fetched([`${this.from}/download/v${next.version}/${file.name}`], at, file, { fetch: this.fetch, signal: stop.signal, missing: 'The new version is not where it should be. Try it again later.', progress: (got) => { if (got === file.size || Date.now() - told > 250) { told = Date.now(); this.#set({ got }); } } });
        if (mac) { const to = path.join(dir, 'new'); await run('/usr/bin/ditto', ['-x', '-k', at, `${to}.part`]); await rm(at); await rm(to, { recursive: true, force: true }); renameSync(`${to}.part`, to); } else if (this.here.kind === 'image') await chmod(at, 0o755);
      }
      await this.#right(); this.#set({ fetching: false, ready: true }); return true;
    } catch (e) { const halted = stop.signal.aborted; if (!halted) this.#due = Date.now() + HOUR; this.#set({ fetching: false, error: halted ? '' : e.message }); return false; }
  }
  stop() { this.#stop?.abort(); }
  /** Where the new version is once it was fetched. */
  #new() { const dir = path.join(this.dir, this.state.next.version); return this.here.kind === 'mac' ? path.join(dir, 'new', 'Beryl.app') : path.join(dir, this.#file.name); }
  /** Makes sure that all of it is there and that it is the one meant. A signed Mac app only takes one that the same people have signed. */
  async #right() {
    const at = this.#new(), damaged = async (e) => { await gone(path.dirname(at)); throw e || new Error('What was downloaded is damaged. Try it again later.'); };
    if (this.here.kind !== 'mac') { if (await digest(at) !== this.#file.sha256) await damaged(); return; }
    if ((await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(at, 'Contents', 'Info.plist')]).catch(() => '')).trim() !== this.state.next.version) await damaged();
    const by = this.#signature ??= /^designated => (.*anchor apple.*)$/m.exec(await run('/usr/bin/codesign', ['-d', '-r-', this.here.app]).catch(() => ''))?.[1] || ''; if (by) await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${by}`, at]).catch(() => damaged(new Error('The new version was not signed by the makers of Beryl, so it was not used.')));
  }

  /**
   * Has the new version put in place as soon as Beryl has ended, which it has to do right after. `how`: "" opens it then as it is opened by hand, "quiet" without taking the place of what the person is doing, and
   * "try" opens it only to see whether it comes up, after which it closes itself (up() in main.js). `words`: what it is opened with. Windows opens it with none of this, so it looks into `state.last` there.
   */
  handOver(how, words = []) {
    const { version, dir, here: { kind, app }, state: { next } } = this, at = this.#new(), env = { ...process.env }; for (const n of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']) delete env[n]; // an AppImage says these of itself, and the next one is another
    this.#note({ from: version, to: next.version, error: '', how, words }); if (kind === 'windows') { spawn(at, ['/S', '--updated', ...(how === 'try' ? [] : ['--force-run'])], { detached: true, stdio: 'ignore' }).unref(); return; }
    const all = [...words, ...(how ? [`--${how}`] : [])], own = Object.entries(env).filter(([k]) => /^(LADA|BERYL)_/.test(k)).flatMap(([k, v]) => ['--env', `${k}=${v}`]); // (these are only there in tests)
    const open = kind === 'mac' ? ['/usr/bin/open', '-n', '-W', ...(how ? ['-g'] : []), ...own, '-a', app, ...(all.length ? ['--args', ...all] : [])] : [app, ...all];
    const line = ['/bin/sh', '-c', readFileSync(path.join(import.meta.dirname, 'put.sh'), 'utf8'), 'beryl', app, at, dir, version, next.version, kind === 'mac' ? this.#signature : this.#file.sha256, process.env.BERYL_PATIENCE || String(PATIENCE), how, ...open]; if (kind === 'image') line.unshift(path.join(path.dirname(process.execPath), 'resources', 'engine', 'lada-engine'), 'alone');
    this.helper = spawn(line[0], line.slice(1), { cwd: '/', detached: true, stdio: ['pipe', 'ignore', 'ignore'], env }); this.helper.on('error', () => {}); this.helper.unref(); // the line to it stays open until Beryl has ended, which is how it knows
  }
  /** The .deb: the system asks for the password and installs it while Beryl is open. */
  async install() {
    this.#note({ from: this.version, to: this.state.next.version, error: '' });
    try { await run('pkexec', ['/bin/sh', '-c', INSTALL, 'beryl', this.#new(), this.#file.sha256]); } catch (e) { await gone(path.join(this.dir, 'last.json')); throw new Error(e.code === 'ENOENT' ? 'Your system has no way to ask for your password (pkexec). Install the new version by hand.' : e.code === 126 || e.code === 127 ? 'It was not installed, because your password was not given.' : `Your system did not install it: ${(e.err || '').trim().split('\n').pop() || `error ${e.code}`}`); }
  }
  /** This version is up, which the script that put it in place waits for. */
  up() { try { mkdirSync(this.dir, { recursive: true }); writeFileSync(path.join(this.dir, 'up'), this.version); } catch (e) { console.error('not noted that it is up:', e.message); } }
}
