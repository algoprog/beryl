// SPDX-License-Identifier: AGPL-3.0
// A Chromecast for the checks, on this computer only: it speaks the same protocol as a real one (TLS and small messages), and shows Google's
// own page for videos (the "Default Media Receiver") in a hidden, silent window, the way a real one does. So Beryl is checked against
// Google's own code, not against what we think it does.
//   electron tests/tv/receiver.mjs [--show]    prints lines of JSON: { port }, { got | gave: … }; takes { id, js } | { id, shot } | { id, set } | { quit }
import { app, BrowserWindow, ipcMain } from 'electron';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createServer } from 'node:tls';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), folder = mkdtempSync(path.join(tmpdir(), 'beryl-receiver-')), PAGE = 'https://www.gstatic.com/cast/sdk/default_receiver/1.0/app.html?skin=https://www.gstatic.com/eureka/player/0000/skins/cast/skin.css';
const AGENT = 'Mozilla/5.0 (Linux; Android 12.0; Build/STTL.240206.002) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.6422.146 Safari/537.36 CrKey/1.56.500000 DeviceType/AndroidTV';
const NS = 'urn:x-cast:com.google.cast.', SYSTEM = NS + 'system', MEDIA = NS + 'media';
app.setPath('userData', path.join(folder, 'profile')); app.commandLine.appendSwitch('mute-audio'); app.commandLine.appendSwitch('disable-features', 'LocalNetworkAccessChecks'); if (process.platform === 'darwin') app.dock?.hide(); setTimeout(() => leave(), 600000).unref();
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`), clean = () => { spawn('sh', ['-c', 'sleep 2; rm -rf "$0"', folder], { detached: true, stdio: 'ignore' }).unref(); } /* Electron writes in it until the very end */, leave = () => { clean(); app.exit(0); }; app.on('will-quit', clean); process.stdout.on('error', leave); process.on('uncaughtException', leave); // when a test is cut off: no window that says so

// ---- the messages, written and read by hand (a CastMessage of protocol buffers behind its length) ----
const varint = (n) => { const o = []; do { o.push((n & 127) | (n > 127 ? 128 : 0)); n >>>= 7; } while (n); return Buffer.from(o); };
const text = (field, s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([(field << 3) | 2]), varint(b.length), b]); };
const pack = (m) => { const b = Buffer.concat([Buffer.from([8, 0]), text(2, m.from), text(3, m.to), text(4, m.ns), Buffer.from([40, 0]), text(6, JSON.stringify(m.data))]), l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); };
function unpack(b) { const f = {}; let i = 0; const num = () => { let n = 0, s = 0, c; do { c = b[i++]; n |= (c & 127) << s; s += 7; } while (c & 128); return n; }; while (i < b.length) { const k = num(); if ((k & 7) === 0) f[k >> 3] = num(); else if ((k & 7) === 2) { const n = num(); f[k >> 3] = b.subarray(i, i += n).toString(); } else throw new Error('an unknown kind of field'); } if (f[1] !== 0 || f[5] !== 0) throw new Error('a message without its version or kind'); return { from: f[2], to: f[3], ns: f[4], data: JSON.parse(f[6]) }; }

// ---- the device ----
const set = { launch: true /* false: it can not start its player */, silent: false /* it answers nothing */, volume: 'attenuation', level: 0 /* 41: an older one, which knows H.264 only up to level 4.1 */, can: '' /* 'hevc 4k hdr': what a newer one can show, too. wrong: it says so, and can't. slow: the network is too slow for that */ }; let session = null, volume = { level: 0.5, muted: false }, page = null; const people = new Set();
const status = () => ({ type: 'RECEIVER_STATUS', status: { ...(session && { applications: [{ appId: 'CC1AD845', displayName: 'Default Media Receiver', namespaces: [{ name: MEDIA }], sessionId: session.id, statusText: 'Ready To Cast', transportId: session.id }] }), isActiveInput: true, volume: { controlType: set.volume, level: volume.level, muted: volume.muted, stepInterval: 0.05 } } });
const all = (m) => { for (const p of people) p.send(m); }, told = (requestId = 0) => all({ from: 'receiver-0', to: '*', ns: `${NS}receiver`, data: { ...status(), requestId } });
const toPage = (ns, senderId, data) => { if (ns === MEDIA) say({ got: data }); page?.webContents.send('ipc', JSON.stringify({ namespace: ns, senderId, data: JSON.stringify(data) })); };
function launch(who, requestId) {
  if (session) stop(); session = { id: randomUUID(), who }; page = new BrowserWindow({ width: 1280, height: 720, show: process.argv.includes('--show'), backgroundColor: '#000', webPreferences: { preload: path.join(here, 'device.cjs'), additionalArguments: [`--level=${set.level}`, `--can=${set.can}`], contextIsolation: false, nodeIntegration: false, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required', allowRunningInsecureContent: true } });
  page.webContents.setAudioMuted(true); page.webContents.setUserAgent(AGENT); page.webContents.on('console-message', (e) => { if (/error|warn/.test(e.level)) say({ page: `${e.level}: ${e.message}`.slice(0, 400) }); }); session.launched = requestId; page.loadURL(PAGE).catch((e) => say({ page: `not loaded: ${e.message}` }));
}
function stop() { session = null; page?.destroy(); page = null; }
ipcMain.on('ipc', (e, raw) => {
  if (e.sender !== page?.webContents) return; const { namespace, senderId, data } = JSON.parse(raw); let d; try { d = JSON.parse(data); } catch { d = data; }
  if (namespace === SYSTEM && d.type === 'ready') {
    const s = (o) => toPage(SYSTEM, 'SystemSender', o); s({ type: 'ready', applicationId: 'CC1AD845', applicationName: 'Default Media Receiver', closedCaption: {}, deviceCapabilities: { bluetooth_supported: false, display_supported: true, focus_state_supported: true, hi_res_audio_supported: false }, launchingSenderId: session.who, messagesVersion: '1.0', sessionId: session.id, version: '1.56.500000' });
    s({ type: 'volumechanged', ...volume }); s({ type: 'visibilitychanged', visible: true }); s({ type: 'standbychanged', standby: false }); s({ type: 'hdroutputtypechanged', hdrType: set.can.includes('hdr') ? 'hdr' : 'sdr' }); told(session.launched); return;
  }
  if (namespace === SYSTEM) return; if (namespace === MEDIA) say({ gave: d }); all({ from: session.id, to: senderId === '*:*' ? '*' : senderId, ns: namespace, data: d });
});
function meet(s) {
  let b = Buffer.alloc(0); const p = { known: new Set(), send: (m) => { if (s.writable) s.write(pack(m)); } }; people.add(p); const beat = setInterval(() => { if (!set.silent) p.send({ from: 'receiver-0', to: '*', ns: `${NS}tp.heartbeat`, data: { type: 'PING' } }); }, 5000);
  s.on('error', () => {}); s.on('close', () => { clearInterval(beat); people.delete(p); for (const k of p.known) if (session && k.to === session.id) toPage(SYSTEM, 'SystemSender', { type: 'senderdisconnected', senderId: k.from, reason: 'closed_by_peer' }); say({ gone: true }); });
  s.on('data', (d) => { b = Buffer.concat([b, d]); while (b.length >= 4 && b.length >= 4 + b.readUInt32BE(0)) { const n = b.readUInt32BE(0), m = unpack(b.subarray(4, 4 + n)); b = b.subarray(4 + n); if (n > 65536) throw new Error('a message that is too long'); if (!set.silent) hear(p, m); } });
}
function hear(p, m) {
  const back = (data) => p.send({ from: m.to, to: m.from, ns: m.ns, data }), d = m.data;
  if (m.ns === `${NS}tp.heartbeat`) { if (d.type === 'PING') back({ type: 'PONG' }); return; }
  if (m.ns === `${NS}tp.connection`) { if (d.type === 'CONNECT') { p.known.add({ from: m.from, to: m.to }); if (session && m.to === session.id) toPage(SYSTEM, 'SystemSender', { type: 'senderconnected', senderId: m.from, userAgent: d.userAgent || '' }); } else for (const k of p.known) if (k.from === m.from && k.to === m.to) p.known.delete(k); return; }
  if (![...p.known].some((k) => k.from === m.from && k.to === m.to)) { say({ wrong: `${d.type} without CONNECT to ${m.to}` }); p.send({ from: m.to, to: m.from, ns: `${NS}tp.connection`, data: { type: 'CLOSE' } }); return; }
  if (m.ns === `${NS}receiver`) {
    say({ device: d }); if (d.type === 'LAUNCH') { if (!set.launch) back({ type: 'LAUNCH_ERROR', reason: 'CANCELLED', requestId: d.requestId }); else launch(m.from, d.requestId); } else if (d.type === 'STOP') { const old = session; if (old && d.sessionId && d.sessionId !== old.id) { back({ type: 'INVALID_REQUEST', reason: 'INVALID_SESSION_ID', requestId: d.requestId }); return; } stop(); if (old) all({ from: old.id, to: '*', ns: `${NS}tp.connection`, data: { type: 'CLOSE' } }); told(d.requestId); }
    else if (d.type === 'SET_VOLUME') { if (typeof d.volume.level === 'number') volume.level = d.volume.level; if (typeof d.volume.muted === 'boolean') volume.muted = d.volume.muted; told(d.requestId); toPage(SYSTEM, 'SystemSender', { type: 'volumechanged', ...volume }); } else if (d.type === 'GET_STATUS') back({ ...status(), requestId: d.requestId }); return;
  }
  if (session && m.to === session.id) toPage(m.ns, m.from, d); else say({ wrong: `nobody is ${m.to}` });
}

app.whenReady().then(() => {
  const key = path.join(folder, 'k.pem'), cert = path.join(folder, 'c.pem'); execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=receiver'], { stdio: 'ignore' });
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, meet); server.on('tlsClientError', () => {}); server.listen(0, '127.0.0.1', () => say({ port: server.address().port }));
  createInterface({ input: process.stdin }).on('line', async (l) => {
    const m = JSON.parse(l); if (m.quit) { leave(); return; } try { if (m.set) Object.assign(set, m.set); if (m.js) say({ id: m.id, value: await page.webContents.executeJavaScript(m.js) }); else if (m.shot) { writeFileSync(m.shot, (await page.webContents.capturePage()).toPNG()); say({ id: m.id, value: m.shot }); } else say({ id: m.id, value: true }); } catch (e) { say({ id: m.id, error: String(e?.message || e) }); }
  }).on('close', leave);
}); app.on('window-all-closed', () => {});
