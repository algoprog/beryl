// SPDX-License-Identifier: AGPL-3.0
// Videos from websites: looked up, played, downloaded, opened again. Asks no website but a small one of its own.   links.mjs CLIP STREAM
//   CLIP: long.mp4 of clips.py; STREAM: its folder "stream", the same video as a list of small files. Here they are encrypted, and their addresses run out.
//   Needs yt-dlp: in $BERYL_PROGRAM, or where the app has put it (docs/building.md). Without it nothing is tested.
import { createCipheriv, randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { launch, sleep } from './drive.mjs';

const program = process.env.BERYL_PROGRAM || path.join(homedir(), 'Library/Application Support/Beryl/yt-dlp'); if (!existsSync(path.join(program, 'state.json'))) { console.log('-- videos from websites are not tested: yt-dlp is not here'); process.exit(0); }
const [, , clip, stream] = process.argv, key = randomBytes(16), list = readFileSync(path.join(stream, 'list.m3u8'), 'utf8').split('\n'); let token = 1, sent = 0, most = Infinity, bad = 0;
const check = (what, ok, more = '') => { if (!ok) bad++; console.log(ok ? 'ok  ' : 'BAD ', what, more); }, locked = (n) => { const iv = Buffer.alloc(16); iv.writeUInt32BE(n, 12); const c = createCipheriv('aes-128-cbc', key, iv); return Buffer.concat([c.update(readFileSync(path.join(stream, `${n}.ts`))), c.final()]); };
const site = createServer((q, a) => {
  const u = new URL(q.url, 'http://x'), name = u.pathname.slice(1), send = (type, body) => a.writeHead(200, { 'content-type': type, 'content-length': Buffer.byteLength(body) }).end(body), ts = /^(\d+)\.ts$/.exec(name); if (ts && ++sent === 5) token++; if (sent > most) return a.writeHead(403).end(); // after four small files the addresses are no good any more
  if (name === 'two.html') return send('text/html', '<title>Two films</title><video src="a.mp4"></video><video src="b.mp4"></video>');
  if (name === 'list.m3u8') return send('application/vnd.apple.mpegurl', list.map((l) => /^#EXT-X-MEDIA-SEQUENCE/.test(l) ? `${l}\n#EXT-X-KEY:METHOD=AES-128,URI="key?t=${token}"` : /\.ts$/.test(l) ? `${l}?t=${token}` : l).join('\n'));
  if (ts || name === 'key') return +u.searchParams.get('t') === token ? send('video/mp2t', ts ? locked(+ts[1]) : key) : a.writeHead(403).end(); if (!/^[ab]\.mp4$/.test(name)) return a.writeHead(404).end();
  const { size } = statSync(clip), r = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range || ''), from = r ? +r[1] : 0, to = r?.[2] ? Math.min(+r[2], size - 1) : size - 1; a.writeHead(r ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(r && { 'content-range': `bytes ${from}-${to}/${size}` }) }); createReadStream(clip, { start: from, end: to }).pipe(a);
}); await new Promise((ok) => site.listen(0, '127.0.0.1', ok)); const base = `http://127.0.0.1:${site.address().port}/`;

const a = await launch({ env: { BERYL_PROGRAM: program } }); await a.run(() => { test.player.video.muted = true; test.player.want({ restore: false, upscale: false, smooth: false }); });
const paste = (t) => a.run((t) => { const d = new DataTransfer(); d.setData('text/plain', t); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true })); }, t), press = (name) => a.run((n) => [...document.querySelectorAll('dialog button')].find((b) => b.textContent === n).click(), name);
/** What the dialog says once it has an answer. */
const answer = async () => { await a.until(() => { const s = document.querySelector('.link'), shown = (q) => !document.querySelector(q).hidden; return s && (s.classList.contains('bad') || s.hidden && (shown('.found') || shown('.entries'))); }, 30000).catch(async () => { throw new Error(`no answer in 30 s: ${await a.run(() => document.querySelector('dialog')?.innerText.replace(/\n+/g, ' ') || 'no dialog')}`); }); return a.run(() => document.querySelector('dialog').innerText.replace(/\n+/g, ' ')); };
const plays = (ms = 20000) => a.until(() => { const p = test.player; return p.error || (p.shown >= 0 && !p.waiting && !p.video.seeking && p.video.readyState > 2); }, ms).then(() => a.run(() => test.player.error || ''), (e) => e.message), at = () => a.run(() => test.player.time), seek = async (t) => { await a.run((t) => test.player.seek(t), t); await sleep(150); return plays(); };
const saved = () => { try { return readdirSync(path.join(a.profile, 'Downloads')).sort(); } catch { return []; } }, loaded = () => a.until(() => { const l = [...document.querySelectorAll('.job')]; return l.length && l.every((j) => j.matches('.done, .failed')); }, 40000).catch(() => {});

await paste(`${base}two.html`); let said = await answer(); check('a page with two videos', /2 videos/.test(said)); await a.run(() => document.querySelector('.entries button').click()); said = await answer(); check('one of them, with its size', await a.until(() => /1080p/.test(document.querySelector('.qualities').innerText), 5000).catch(() => false), said);
await press('Download'); await loaded(); const same = () => { const f = saved().find((n) => n.endsWith('.mp4')); return f && readFileSync(path.join(a.profile, 'Downloads', f)).equals(readFileSync(clip)); }; check('downloaded, as the website has it', same(), saved().join(', '));
await paste('https://nothing-here.invalid/x'); said = await answer(); check('a website that is not there', /can’t be reached/.test(said)); await press('Cancel');
await paste(`${base}list.m3u8`); await answer(); await press('Play'); const began = Date.now(); said = await plays(); check('an encrypted list of small files', !said, said || `the first picture after ${Date.now() - began} ms`); check('all of it is there', await a.run(() => Math.abs(test.player.duration - 40) < 0.3), await a.run(() => test.player.duration));
said = await seek(30); check('goes on when its addresses have run out', !said && token === 2 && Math.abs(await at() - 30) < 1.5, said); await a.run(() => test.player.pause());
await a.run(() => document.querySelector('#convertThis').click()); await answer(); await press('Download'); await sleep(300); await loaded(); const film = saved().find((f) => /^list/.test(f)); check('downloaded into one file', !!film, saved().join(', ')); if (film) { const { info } = await a.run((p) => lada.open(p), path.join(a.profile, 'Downloads', film)); check('as long as it was, with its sound', Math.abs(info.duration - 40) < 0.3 && info.audio.length === 1, `${info.duration} s, ${info.videoCodec} and ${info.audio[0]?.codec}`); }
await a.run(() => test.leave()); await sleep(500); most = sent + 3; await a.run(() => [...document.querySelectorAll('.film')].find((f) => /list/.test(f.innerText)).click()); said = await plays(); check('again from the history', !said && await at() < 2, said);
await a.run(() => { test.player.seek(30); }); await a.until(() => test.player.error, 25000).catch(() => {}); check('a website that sends no more', /answer 403/.test(await a.run(() => test.player.error || ''))); most = Infinity; await a.run(() => test.player.again()); said = await plays(); check('and tried again', !said && Math.abs(await at() - 30) < 2, said || await at());
check('no errors in the page', !a.errors.length, a.errors.join(' | ')); await a.close(); process.exit(bad ? 1 : 0);
