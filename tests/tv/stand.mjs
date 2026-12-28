// SPDX-License-Identifier: AGPL-3.0
// Starts the stand-in Chromecast (receiver.mjs) and announces it, on this computer only. For tests/tv.mjs.
import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import path from 'node:path';

const here = import.meta.dirname;
const name = (n) => Buffer.concat([...n.split('.').map((p) => Buffer.concat([Buffer.from([Buffer.byteLength(p)]), Buffer.from(p)])), Buffer.from([0])]), u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const record = (who, type, data, ttl = 120) => Buffer.concat([who, u16(type), u16(0x8001), Buffer.from([0, 0, 0, ttl]), u16(data.length), data]);
/** What a TV with Google TV answers when somebody looks for it. `ca`: what it can do; 1 is showing pictures. */
export function announce({ port, title, id, ca = 201221, ttl = 120 }) {
  const service = name('_googlecast._tcp.local'), at = u16(0xc00c) /* the name of the service, which stands at the beginning */, own = Buffer.concat([Buffer.from([Buffer.byteLength(id)]), Buffer.from(id), at]), host = name(`${id}.local`), text = Buffer.concat([`id=${id}`, 've=05', 'md=Chromecast', `fn=${title}`, `ca=${ca}`, 'st=0'].map((t) => Buffer.concat([Buffer.from([Buffer.byteLength(t)]), Buffer.from(t)])));
  return Buffer.concat([u16(0), u16(0x8400), u16(0), u16(1), u16(0), u16(3), record(service, 12, own, ttl), record(own, 16, text), record(own, 33, Buffer.concat([u16(0), u16(0), u16(port), host])), record(host, 1, Buffer.from([127, 0, 0, 1]))]);
}

/** Returns { port, target: for Search, js(code), shot(file), set(values), gave: what its page has said, got: what it was told, wrong, stop() }. */
export async function stand({ electron = process.env.ELECTRON, title = 'Living Room TV', show = false } = {}) {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; const p = spawn(electron, [path.join(here, 'receiver.mjs'), ...(show ? ['--show'] : [])], { stdio: ['pipe', 'pipe', 'ignore'], env }), waits = new Map(), s = { gave: [], got: [], device: [], wrong: [], page: [] }; let text = '', n = 1, up;
  const port = new Promise((ok, no) => { up = ok; p.once('exit', () => no(new Error('the stand-in ended'))); }); port.catch(() => {}); process.once('exit', () => p.kill());
  p.stdout.on('data', (d) => { text += d; for (let i; (i = text.indexOf('\n')) >= 0;) { const m = JSON.parse(text.slice(0, i)); text = text.slice(i + 1); if (m.port) up(m.port); else if (m.id) { const w = waits.get(m.id); waits.delete(m.id); m.error ? w.no(new Error(m.error)) : w.ok(m.value); } else for (const k of ['gave', 'got', 'device', 'wrong', 'page']) if (m[k]) s[k].push(m[k]); } });
  const ask = (m) => new Promise((ok, no) => { const id = n++; waits.set(id, { ok, no }); p.stdin.write(`${JSON.stringify({ id, ...m })}\n`); }); s.port = await port;
  const u = createSocket('udp4'); u.on('message', (b, who) => { s.asked = (s.asked || 0) + 1; if (s.hidden) return; for (const a of [announce({ port: s.port, title, id: 'a1b2c3' }), announce({ port: 1, title: 'Kitchen speaker', id: 'd4e5f6', ca: 198660 })]) u.send(a, who.port, who.address); }); await new Promise((ok) => { u.bind(0, '127.0.0.1', ok); }); s.target = { host: '127.0.0.1', port: u.address().port, from: '127.0.0.1' };
  /** The picture on it: { time, width, height, paused, rate, frames, lost, text: what is written under it }. */
  s.video = () => ask({ js: "(() => { const find = (r) => r.querySelector('video') || [...r.querySelectorAll('*')].map((e) => e.shadowRoot && find(e.shadowRoot)).find(Boolean), v = find(document); return v ? { time: v.currentTime, width: v.videoWidth, height: v.videoHeight, paused: v.paused, rate: v.playbackRate, frames: v.getVideoPlaybackQuality().totalVideoFrames, lost: v.getVideoPlaybackQuality().droppedVideoFrames, text: [...v.textTracks].filter((t) => t.mode === 'showing').flatMap((t) => [...(t.activeCues || [])].map((c) => c.text)) } : null; })()" });
  return Object.assign(s, { js: (js) => ask({ js }), shot: (shot) => ask({ shot }), set: (set) => ask({ set }), stop: () => { u.close(); p.stdin.end('{"quit":true}\n'); setTimeout(() => p.kill(), 1500).unref(); } });
}
