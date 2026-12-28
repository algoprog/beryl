// SPDX-License-Identifier: AGPL-3.0
// What the phone and Beryl say to each other is locked with a key that only the code on the screen tells: ChaCha20 and Poly1305 as in RFC 8439. Browsers
// have such things built in, but not for a page from the home network, which comes without https. app/main/phone.js uses this file as well.
const P = (1n << 130n) - 5n, ALL = (1n << 128n) - 1n, R = 0x0ffffffc0ffffffc0ffffffc0fffffffn, view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** 64 bytes that nobody can foretell without the key (32 bytes). `nonce`: 12 bytes. */
function block(key, count, nonce) {
  const k = view(key), n = view(nonce), s = new Uint32Array([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574, ...Array.from({ length: 8 }, (_, i) => k.getUint32(4 * i, true)), count, n.getUint32(0, true), n.getUint32(4, true), n.getUint32(8, true)]), x = s.slice();
  const turn = (v, by) => (v << by) | (v >>> (32 - by)), mix = (a, b, c, d) => { x[a] += x[b]; x[d] = turn(x[d] ^ x[a], 16); x[c] += x[d]; x[b] = turn(x[b] ^ x[c], 12); x[a] += x[b]; x[d] = turn(x[d] ^ x[a], 8); x[c] += x[d]; x[b] = turn(x[b] ^ x[c], 7); };
  for (let i = 0; i < 10; i++) { mix(0, 4, 8, 12); mix(1, 5, 9, 13); mix(2, 6, 10, 14); mix(3, 7, 11, 15); mix(0, 5, 10, 15); mix(1, 6, 11, 12); mix(2, 7, 8, 13); mix(3, 4, 9, 14); } const out = new Uint8Array(64), o = view(out); for (let i = 0; i < 16; i++) o.setUint32(4 * i, x[i] + s[i], true); return out;
}
/** Locks and unlocks. */
function over(key, nonce, data) { const out = new Uint8Array(data.length); for (let i = 0, b; i < data.length; i++) { if (!(i & 63)) b = block(key, 1 + (i >> 6), nonce); out[i] = data[i] ^ b[i & 63]; } return out; }
/** 16 bytes that fit only to this key and this message. */
function seal(key, nonce, locked) {
  const once = view(block(key, 0, nonce)), r = (once.getBigUint64(0, true) | (once.getBigUint64(8, true) << 64n)) & R, s = once.getBigUint64(16, true) | (once.getBigUint64(24, true) << 64n), full = Math.ceil(locked.length / 16) * 16, all = new Uint8Array(full + 16), v = view(all); all.set(locked); v.setBigUint64(full + 8, BigInt(locked.length), true);
  let a = 0n; for (let i = 0; i < all.length; i += 16) a = ((a + v.getBigUint64(i, true) + (v.getBigUint64(i + 8, true) << 64n) + (1n << 128n)) * r) % P; a = (a + s) & ALL; const out = new Uint8Array(16), o = view(out); o.setBigUint64(0, a & 0xffffffffffffffffn, true); o.setBigUint64(8, a >> 64n, true); return out;
}
const nonceOf = (n) => { const b = new Uint8Array(12); view(b).setUint32(4, n, true); return b; };
/** `n`: the number of the message. The same one is never used twice with a key. */
export function lock(key, n, text) { const nonce = nonceOf(n), locked = over(key, nonce, new TextEncoder().encode(text)), out = new Uint8Array(locked.length + 16); out.set(locked); out.set(seal(key, nonce, locked), locked.length); return out; }
/** The text, or null when it was locked with another key, has another number or was changed on its way. */
export function unlock(key, n, bytes) { if (bytes.length < 16) return null; const nonce = nonceOf(n), locked = bytes.subarray(0, -16), right = seal(key, nonce, locked); let wrong = 0; for (let i = 0; i < 16; i++) wrong |= right[i] ^ bytes[locked.length + i]; return wrong ? null : new TextDecoder().decode(over(key, nonce, locked)); }
/** Two keys for one visit, [from the phone, to the phone], out of the phone's own (16 bytes) and 12 bytes from either side that are new each time. So nothing that somebody has recorded can be played back to one of them. */
export function keysFor(own, phones, ours) { const key = new Uint8Array(32); key.set(own); key.set(own, 16); const both = block(block(key, 0, phones).slice(0, 32), 0, ours); return [both.slice(0, 32), both.slice(32)]; }
export const toText = (b) => btoa(String.fromCharCode(...b)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
export const toBytes = (t) => Uint8Array.from(atob(t.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
export const parts = { block, over, seal }; // for tests/phone.mjs
