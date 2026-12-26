// SPDX-License-Identifier: AGPL-3.0
// The way to the Beryl app on this computer: a WebSocket to 127.0.0.1, which only this extension may open. Every message,
// both ways, is  u32 length of the JSON | JSON | bytes.
const PORTS = [47815, 47816, 47817], words = new TextEncoder(), text = new TextDecoder();

export class App {
  /** `message(m, bytes)`: what the app says; the first is always its state. `closed()`: it is gone, or was not there. */
  constructor({ message, closed }) { this.message = message; this.closed = closed; this.state = null; this.#open(0); }
  #open(i) {
    if (this.over) return; if (i >= PORTS.length) { this.over = true; this.closed?.(); return; } let there = false; const s = this.socket = new WebSocket(`ws://127.0.0.1:${PORTS[i]}`); s.binaryType = 'arraybuffer';
    const late = setTimeout(() => s.close(), 3000); // something else has that port
    s.onmessage = (e) => { const b = e.data; if (typeof b === 'string') return; const n = new DataView(b).getUint32(0, true), m = JSON.parse(text.decode(new Uint8Array(b, 4, n))); if (m.event === 'state') { there = true; clearTimeout(late); this.state = m; } if (there) this.message?.(m, b.byteLength > 4 + n ? b.slice(4 + n) : null); };
    s.onclose = () => { clearTimeout(late); if (there) { this.over = true; this.state = null; this.closed?.(); } else this.#open(i + 1); };
  }
  get open() { return !!this.state && this.socket.readyState === 1; }
  send(m, bytes) { if (this.socket.readyState !== 1) return; const j = words.encode(JSON.stringify(m)), b = new Uint8Array(4 + j.length + (bytes?.byteLength || 0)); new DataView(b.buffer).setUint32(0, j.length, true); b.set(j, 4); if (bytes) b.set(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), 4 + j.length); this.socket.send(b); }
  close() { this.over = true; this.socket.close(); }
}

/** Whether `token`, which came with a message from a web page, was made by this extension's own script there. The page can not know it. */
export async function ours(token) { try { return await chrome.runtime.sendMessage({ is: String(token) }) === true; } catch { return false; } }
/** Calls `begin(message, ports)` with the first message that comes from this extension's own script in the page around this frame. */
export function greeted(begin) { const hear = async (e) => { if (e.source !== parent || !e.data?.lada || !await ours(e.data.lada)) return; removeEventListener('message', hear); begin(e.data, e.ports); }; addEventListener('message', hear); }
