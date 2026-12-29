// SPDX-License-Identifier: AGPL-3.0
// Runs the native engine and speaks its protocol (see engine/src/server.h).
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import path from 'node:path';

const STOPPED = process.platform === 'darwin' ? 'Beryl’s engine stopped when it wanted to use this Mac’s graphics chip.' : 'Beryl’s engine stopped when it wanted to use the graphics chip. Installing the newest driver of the graphics card usually helps.';

export class Engine extends EventEmitter {
  /** `extra`: more arguments for it. `apart`: Ctrl+C in a terminal, and closing that, are not for the engine: it has a session of its own there. */
  constructor(dir, extra = [], { apart = false } = {}) { super(); this.dir = dir; this.extra = extra; this.apart = apart && process.platform !== 'win32' /* there it has none of the terminal anyway */; this.next = 1; this.waiting = new Map(); this.state = { phase: 'off', done: 0 }; this.crashes = 0; this.careful = false /* it runs without the graphics chip, because it did not run with it */; this.whole = true /* as far as is known, it comes up here with all that it can do: a newer version has to, too */; }
  get binary() { return path.join(this.dir, process.platform === 'win32' ? 'lada-engine.exe' : 'lada-engine'); }

  start(detector = 'fast') {
    this.detector = detector; this.stopping = false; this.set({ phase: 'loading', done: 0 });
    if (!existsSync(this.binary)) { this.set({ phase: 'failed', error: 'The restoration engine is missing from this copy of the app.' }); return; }
    const p = this.proc = spawn(this.binary, ['serve', '--detector', detector, '--resources', path.join(this.dir, 'resources'), ...this.extra], { stdio: ['pipe', 'pipe', 'pipe'], cwd: this.dir, windowsHide: true, detached: this.apart, env: this.careful ? { ...process.env, BERYL_GPU: 'none' } : process.env });
    let head = Buffer.alloc(5), headFill = 0, body = null, fill = 0, kind = 0;
    p.stdout.on('data', (chunk) => { // u32 length | u8 kind | payload
      let i = 0;
      while (i < chunk.length) {
        if (!body) {
          const n = Math.min(5 - headFill, chunk.length - i); chunk.copy(head, headFill, i, i + n); headFill += n; i += n; if (headFill < 5) break;
          headFill = 0; kind = head[4]; body = Buffer.from(new ArrayBuffer(head.readUInt32LE(0))); fill = 0; if (body.length) continue;
        }
        const n = Math.min(body.length - fill, chunk.length - i); chunk.copy(body, fill, i, i + n); fill += n; i += n;
        if (fill === body.length) { const b = body; body = null; this.message(String.fromCharCode(kind), b); }
      }
    });
    let log = ''; p.stderr.on('data', (d) => { log = (log + d).slice(-4000); if (process.env.LADA_LOG) process.stderr.write(d); });
    p.stdin.on('error', () => {});
    p.on('error', (e) => this.ended(p, e.message)); p.on('close', (code, signal) => this.ended(p, `${signal || 'code ' + code}\n${log}`, code === 3 ? log.trim().split('\n').pop() : ''));
  }

  /** `never`: why trying again will not help. */
  ended(p, why, never) {
    if (p !== this.proc) return; this.proc = null; for (const w of this.waiting.values()) w.reject(new Error('The engine stopped.')); this.waiting.clear(); if (this.stopping) return;
    this.emit('crash', why); this.crashes++; if (this.stopping) return; // someone had enough of it
    if (never) this.set({ phase: 'failed', error: never });
    else if (this.state.phase === 'loading' || this.crashes > 3) { if (this.careful) this.set({ phase: 'failed', error: this.state.error || 'The restoration engine stopped working.', detail: why }); else { this.careful = true; this.crashes = 0; this.start(this.detector); } } // a graphics driver can take the engine down with it: videos play without it
    else { this.set({ phase: 'loading', done: 0 }); setTimeout(() => { if (!this.stopping && !this.proc) this.start(this.detector); }, 400 * this.crashes); }
  }

  set(s) { this.state = { ...this.state, ...s }; if (/^(ready|failed)$/.test(s.phase)) this.whole = s.phase === 'ready' && !this.careful; this.emit('state', this.state); }

  message(kind, b) {
    if (kind !== 'J') { if (kind === 'T') { const id = b.readUInt32LE(0), w = this.waiting.get(id); this.waiting.delete(id); w?.resolve(b.subarray(4)); } else this.emit({ P: 'patch', S: 'subtitle', H: 'piece' }[kind] || 'media', b.buffer); return; }
    const m = JSON.parse(b.toString('utf8'));
    if (m.event) {
      if (m.event === 'loading') this.set({ phase: 'loading', done: m.done }); else if (m.event === 'ready') { this.set({ phase: 'ready', done: 1, device: m.device, error: '', without: this.careful ? STOPPED : m.without || '' /* why it can not improve pictures here */, withoutRedraw: this.careful ? STOPPED : m.withoutRedraw || '' /* why there is no FlashVSR here */, cores: m.cores || 0 }); setTimeout(() => { this.crashes = 0; }, 30000).unref?.(); }
      else if (m.event === 'fatal') this.set({ phase: 'failed', error: m.error }); else this.emit('event', m);
      return;
    }
    const w = this.waiting.get(m.id); this.waiting.delete(m.id); if (w) m.ok ? w.resolve(m) : w.reject(new Error(m.error || 'The engine could not do that.'));
  }

  send(cmd, args = {}, bytes) { if (!this.proc) return; this.proc.stdin.write(JSON.stringify({ ...args, cmd, bytes: bytes?.length }) + '\n'); if (bytes?.length) this.proc.stdin.write(bytes); }
  request(cmd, args = {}) { return new Promise((resolve, reject) => { if (!this.proc) return reject(new Error('The engine is not running.')); const id = this.next++; this.waiting.set(id, { resolve, reject }); this.send(cmd, { ...args, id }); }); }
  /** Resolves when the models are loaded, also when it has just stopped and comes up again. */
  ready() { return new Promise((resolve, reject) => { const look = () => { if (this.state.phase === 'ready' && this.proc) { this.off('state', look); resolve(); } else if (this.state.phase === 'failed') { this.off('state', look); reject(new Error(this.state.error)); } }; this.on('state', look); look(); }); }
  stop() { this.stopping = true; const p = this.proc; this.proc = null; for (const w of this.waiting.values()) w.reject(new Error('The engine stopped.')); this.waiting.clear(); this.state = { phase: 'off', done: 0 }; if (!p) return; p.stdin.end('{"cmd":"quit"}\n'); setTimeout(() => p.kill('SIGKILL'), 1500).unref(); }
}
