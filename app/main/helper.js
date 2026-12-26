// SPDX-License-Identifier: AGPL-3.0
// Runs one of the small programs that make subtitles (engine/src/speech/). They speak in lines of JSON.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import path from 'node:path';

/** Tells "message" (what it says) and "end" (why; empty when it was stopped or had finished). */
export class Helper extends EventEmitter {
  constructor(file, args) {
    super(); const p = this.proc = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], cwd: path.dirname(file), windowsHide: true }); let rest = '', log = ''; p.stdin.on('error', () => {}); p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { const l = (rest + d).split('\n'); rest = l.pop(); for (const x of l) { if (!this.proc) return; let m; try { m = JSON.parse(x); } catch { continue; } this.emit('message', m); } });
    p.stderr.on('data', (d) => { log = (log + d).slice(-2000); if (process.env.LADA_LOG) process.stderr.write(d); }); const over = (why) => { if (!this.proc) return; this.proc = null; this.emit('end', why); }; p.on('error', (e) => over(e.message)); p.on('close', (code, signal) => over(code || signal ? `${signal || `code ${code}`}\n${log}` : ''));
  }
  send(j) { this.proc?.stdin.write(JSON.stringify(j) + '\n'); }
  stop() { const p = this.proc; this.proc = null; if (!p) return; p.stdin.end('{"cmd":"quit"}\n'); setTimeout(() => p.kill('SIGKILL'), 1500).unref(); }
}
