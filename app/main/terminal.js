// SPDX-License-Identifier: AGPL-3.0
// The command `beryl` for a terminal (command.js). The installer on Windows and the package on Linux have put it where a terminal finds it. For the app on
// a Mac, and for an AppImage, it takes a link, which is made here when the person wants it.
import { execFile } from 'node:child_process';
import { accessSync, constants, lstatSync, mkdirSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const real = (f) => { try { return realpathSync(f); } catch { return ''; } }, may = (dir) => { try { accessSync(dir, constants.W_OK); return true; } catch (e) { return e.code === 'ENOENT' && path.dirname(dir) !== dir && may(path.dirname(dir)); } };
/** For AppleScript: the system asks for the password, and makes the link then. `alone`: without the password, for checks. (Words like "it" are AppleScript's own, and no names can be made of them.) */
export const script = (alone) => ['on run {theCommand, theLink, theFolder}', `do shell script "mkdir -p " & quoted form of theFolder & " && ln -sfn " & quoted form of theCommand & " " & quoted form of theLink${alone ? '' : ' with prompt "Beryl wants to put its command where a terminal finds it." with administrator privileges'}`, 'end run'];
export const linkBy = (it, link, alone) => new Promise((ok, no) => { execFile('/usr/bin/osascript', [...script(alone).flatMap((l) => ['-e', l]), it, link, path.dirname(link)], (err, _out, said) => { if (!err) ok(); else no(new Error(/-128/.test(said) ? 'It was not set up, because no password was given.' : `It could not be set up: ${said.trim() || err.message}`)); }); });

export class Terminal {
  /** `kind`: how this copy came to be here (updates.js: placed); `it`: what the link leads to; `links`: where one can be, the first is where it is made. */
  constructor({ kind, it = '', links = [] }) { Object.assign(this, { kind, it, links }); }
  /** { ready: whether a terminal finds the command, asks: whether making the link takes a password }, or null when it is not for this copy to say. */
  get state() { if (/^(windows|deb)$/.test(this.kind)) return { ready: true, asks: false }; const it = real(this.it); if (!it || !this.links.length) return null; return { ready: this.links.some((l) => real(l) === it), asks: !may(path.dirname(this.links[0])) }; }
  /** Makes the link, and says how it is then. One that leads to another copy of Beryl, or nowhere, is replaced; anything else is not Beryl's. */
  async set() {
    if (!this.state || this.state.ready) return this.state; const [link] = this.links; let was = null; try { was = lstatSync(link); } catch { /* there is none */ }
    if (was && !(was.isSymbolicLink() && /^$|\/Contents\/Resources\/bin\/beryl$|\.AppImage$/.test(real(link)))) throw new Error(`There is another program called beryl already: ${link}`);
    if (!this.state.asks) { mkdirSync(path.dirname(link), { recursive: true }); if (was) unlinkSync(link); symlinkSync(this.it, link); return this.state; }
    await linkBy(this.it, link); return this.state;
  }
}
/** For the copy at work. `here`: from updates.js; `resources`: its folder. */
export function terminalFor({ kind, app }, resources) {
  const home = (f) => path.join(homedir(), f); if (process.platform === 'darwin') return new Terminal({ kind, it: kind && path.join(resources, 'bin', 'beryl'), links: ['/usr/local/bin/beryl', '/opt/homebrew/bin/beryl', home('.local/bin/beryl'), home('bin/beryl')] }); return new Terminal(kind === 'image' ? { kind, it: app, links: [home('.local/bin/beryl')] } : { kind });
}
