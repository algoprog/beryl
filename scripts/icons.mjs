// SPDX-License-Identifier: AGPL-3.0
// Draws the icons of Windows (app/assets/icon.ico) and Linux (app/assets/icons) from app/assets/icon.svg. Only needed when that changes:
//   "$(scripts/electron.sh)" scripts/icons.mjs
// On a Mac icons have room around them, for their shadow; here they fill their place.
import { app, BrowserWindow } from 'electron';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const assets = path.join(import.meta.dirname, '..', 'app', 'assets'), svg = readFileSync(path.join(assets, 'icon.svg'), 'utf8').replace('viewBox="0 0 1024 1024"', 'width="1024" height="1024" viewBox="90 90 844 844"').replace(' filter="url(#s)"', '');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false }); await w.loadURL('data:text/html,'); const made = new Map();
  for (const n of [16, 24, 32, 48, 64, 128, 256, 512]) made.set(n, Buffer.from(await w.webContents.executeJavaScript(`(async () => { const i = new Image(); i.src = 'data:image/svg+xml,' + encodeURIComponent(${JSON.stringify(svg)}); await i.decode(); const c = document.createElement('canvas'); c.width = c.height = ${n}; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(i, 0, 0, ${n}, ${n}); return c.toDataURL('image/png').split(',')[1]; })()`), 'base64'));
  mkdirSync(path.join(assets, 'icons'), { recursive: true }); for (const [n, b] of made) writeFileSync(path.join(assets, 'icons', `${n}x${n}.png`), b);
  const list = [...made].filter(([n]) => n <= 256), head = Buffer.alloc(6 + 16 * list.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(list.length, 4); let at = head.length;
  list.forEach(([n, b], i) => { const o = 6 + 16 * i; head[o] = head[o + 1] = n % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(b.length, o + 8); head.writeUInt32LE(at, o + 12); at += b.length; }); writeFileSync(path.join(assets, 'icon.ico'), Buffer.concat([head, ...list.map(([, b]) => b)])); app.quit();
});
