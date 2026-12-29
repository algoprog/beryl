// SPDX-License-Identifier: AGPL-3.0
// Where pictures of a video and parts of it go. The person says it each time.
import { app, clipboard, dialog, Menu, nativeImage } from 'electron';
import { existsSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { nameOf } from './downloads.js';
import { isWeb } from './online.js';

/** What the files for a video are called at first: its own name without the ending, or its title on the website. */
const baseOf = (file, name) => isWeb(file) ? nameOf(name) : path.basename(file, path.extname(file));
/** Whether two names lead to the same file, however they are written. */
function same(a, b) { try { const [x, y] = [a, b].map((f) => statSync(f, { bigint: true })); return x.ino === y.ino && x.dev === y.dev; } catch { return false; } }
/** A name that nothing has yet in this folder. */
export function free(dir, base, ext) { let f = path.join(dir, `${base}.${ext}`); for (let i = 2; existsSync(f); i++) f = path.join(dir, `${base} ${i}.${ext}`); return f; }

const MP4 = { video: ['h264', 'hevc', 'av1', 'vp9'], sounds: ['aac', 'ac3', 'eac3', 'mp3', 'alac', 'opus', 'flac'] };
/** The kinds of files that a part of this video can become, the best one first: the same as the video, or for an old kind one that is usual today. An MKV holds everything. */
export function endings(video, { video: v, sounds }) {
  const own = isWeb(video) ? '' : path.extname(video).slice(1).toLowerCase().replace('m4v', 'mp4'), fits = MP4.video.includes(v) && sounds.every((s) => MP4.sounds.includes(s)); return [...new Set([['mp4', 'mov', 'mkv', 'webm'].includes(own) ? own : fits ? 'mp4' : 'mkv', 'mkv', ...(fits ? ['mp4'] : [])])];
}

export class Save {
  /** `window()`: the one that system panels belong to; `small()`: the small player, or null. `folder(name)`: "pictures" or "downloads" of this computer. */
  constructor({ window, small, folder }) { Object.assign(this, { window, small, folder }); }

  /**
   * Puts a picture somewhere. `o`: { path, name } of the video, `what` it is ("at 1.23"), `where`: "copy", "pictures", "beside" (the video), "choose", or
   * "ask", a menu where the mouse is. `bytes`: PNG or JPEG. `as(file)`: writes it as the other of the two, when that is chosen; without it that is done here, which
   * can lose the picture's own kind of colours. Returns { copied }, { file }, or null when the person did not want it after all.
   */
  async picture(bytes, { path: video, name, what, where, as }) {
    const b = Buffer.from(bytes), web = isWeb(video), base = `${baseOf(video, name)} ${what}`, ext = b[0] === 0x89 ? 'png' : 'jpg'; if (where === 'ask') where = await this.#ask(web); if (!where) return null;
    if (where === 'copy') { clipboard.writeImage(nativeImage.createFromBuffer(b)); return { copied: true }; }
    if (where !== 'choose' && !(where === 'beside' && web)) try {
      const dir = where === 'beside' ? path.dirname(video) : path.join(this.folder('pictures'), 'Beryl'); if (where !== 'beside') await mkdir(dir, { recursive: true }); const file = free(dir, base, ext); await writeFile(file, b, { flag: 'wx' }); return { file };
    } catch (e) { if (!/^(EACCES|EPERM|EROFS)$/.test(e.code)) throw e; } // a folder that nothing can be put into: then another one
    const kinds = [{ name: 'PNG', extensions: ['png'] }, { name: 'JPEG', extensions: ['jpg', 'jpeg'] }], file = await this.where({ base, ext, video, kinds: ext === 'png' ? kinds : kinds.reverse() }); if (!file) return null;
    const to = /\.jpe?g$/i.test(file) ? 'jpg' : /\.png$/i.test(file) ? 'png' : ext; if (as && to !== ext) await as(file); else await writeFile(file, to === ext ? b : to === 'jpg' ? nativeImage.createFromBuffer(b).toJPEG(94) : nativeImage.createFromBuffer(b).toPNG()); return { file };
  }
  /** Asks for a file with the panel of the system. Returns "" when the person did not want it after all. */
  async where({ base, ext, video, kinds }) {
    const dir = isWeb(video) ? this.folder('downloads') : path.dirname(video), o = { defaultPath: free(dir, base, ext), filters: kinds }, r = await (this.small() ? dialog.showSaveDialog(o) : dialog.showSaveDialog(this.window(), o)), file = r.canceled ? '' : r.filePath || ''; if (!file) return '';
    return kinds.some((k) => k.extensions.includes(path.extname(file).slice(1).toLowerCase())) ? file : free(path.dirname(file), path.basename(file), ext); // (typed without its ending)
  }
  /** Asks where a part of a video is to go. `kind`: "cut" or "gif"; `what` it is ("1.23-1.40"); `codecs`: { video, sounds } of the video. */
  async part(kind, { path: video, name, what, codecs }) {
    const ends = kind === 'gif' ? ['gif'] : endings(video, codecs), file = await this.where({ base: `${baseOf(video, name)} ${what}`, ext: ends[0], video, kinds: ends.map((e) => ({ name: e === 'webm' ? 'WebM' : e.toUpperCase(), extensions: [e] })) });
    if (file && !isWeb(video) && same(file, video)) throw new Error('This is the video itself. Give the part another name.'); return file;
  }
  /** The same choice as in the window (ui/save.js), as a menu: for the small player. */
  #ask(web) { return new Promise((done) => { const item = (label, where) => ({ label, click: () => done(where) }); Menu.buildFromTemplate([item('Copy Picture', 'copy'), item('Save in Pictures', 'pictures'), ...(web ? [] : [item('Save Next to the Video', 'beside')]), item('Save As…', 'choose')]).popup({ window: this.small() || this.window(), callback: () => setTimeout(() => done(''), 50) }); }); }
}
