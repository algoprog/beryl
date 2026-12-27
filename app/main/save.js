// SPDX-License-Identifier: AGPL-3.0
// Where pictures of a video and parts of it go. The person says it each time.
import { app, clipboard, dialog, Menu, nativeImage } from 'electron';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { nameOf } from './downloads.js';
import { isWeb } from './online.js';

/** What the files for a video are called at first: its own name without the ending, or its title on the website. */
const baseOf = (file, name) => isWeb(file) ? nameOf(name) : path.basename(file, path.extname(file));
/** A name that nothing has yet in this folder. */
export function free(dir, base, ext) { let f = path.join(dir, `${base}.${ext}`); for (let i = 2; existsSync(f); i++) f = path.join(dir, `${base} ${i}.${ext}`); return f; }

export class Save {
  /** `window()`: the one that system panels belong to; `small()`: the small player, or null. `folder(name)`: "pictures" or "downloads" of this computer. */
  constructor({ window, small, folder }) { Object.assign(this, { window, small, folder }); }

  /**
   * Puts a picture somewhere. `o`: { path, name } of the video, `what` it is ("at 1.23"), `where`: "copy", "pictures", "beside" (the video), "choose", or
   * "ask", a menu where the mouse is. `bytes`: PNG or JPEG. Returns { copied }, { file }, or null when the person did not want it after all.
   */
  async picture(bytes, { path: video, name, what, where }) {
    const b = Buffer.from(bytes), web = isWeb(video), base = `${baseOf(video, name)} ${what}`, ext = b[0] === 0x89 ? 'png' : 'jpg'; if (where === 'ask') where = await this.#ask(web); if (!where) return null;
    if (where === 'copy') { clipboard.writeImage(nativeImage.createFromBuffer(b)); return { copied: true }; }
    if (where !== 'choose' && !(where === 'beside' && web)) try {
      const dir = where === 'beside' ? path.dirname(video) : path.join(this.folder('pictures'), 'Beryl'); if (where !== 'beside') await mkdir(dir, { recursive: true }); const file = free(dir, base, ext); await writeFile(file, b, { flag: 'wx' }); return { file };
    } catch (e) { if (!/^(EACCES|EPERM|EROFS)$/.test(e.code)) throw e; } // a folder that nothing can be put into: then another one
    const kinds = [{ name: 'PNG', extensions: ['png'] }, { name: 'JPEG', extensions: ['jpg', 'jpeg'] }], file = await this.where({ base, ext, video, kinds: ext === 'png' ? kinds : kinds.reverse() }); if (!file) return null;
    const to = /\.jpe?g$/i.test(file) ? 'jpg' : /\.png$/i.test(file) ? 'png' : ext; await writeFile(file, to === ext ? b : to === 'jpg' ? nativeImage.createFromBuffer(b).toJPEG(94) : nativeImage.createFromBuffer(b).toPNG()); return { file };
  }
  /** Asks for a file with the panel of the system. Returns "" when the person did not want it after all. */
  async where({ base, ext, video, kinds }) { const dir = isWeb(video) ? this.folder('downloads') : path.dirname(video), o = { defaultPath: free(dir, base, ext), filters: kinds }, r = await (this.small() ? dialog.showSaveDialog(o) : dialog.showSaveDialog(this.window(), o)); return r.canceled || !r.filePath ? '' : path.extname(r.filePath) ? r.filePath : `${r.filePath}.${ext}`; }
  /** The same choice as in the window (ui/save.js), as a menu: for the small player. */
  #ask(web) { return new Promise((done) => { const item = (label, where) => ({ label, click: () => done(where) }); Menu.buildFromTemplate([item('Copy Picture', 'copy'), item('Save in Pictures', 'pictures'), ...(web ? [] : [item('Save Next to the Video', 'beside')]), item('Save As…', 'choose')]).popup({ window: this.small() || this.window(), callback: () => setTimeout(() => done(''), 50) }); }); }
}
