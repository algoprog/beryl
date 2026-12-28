// SPDX-License-Identifier: AGPL-3.0
// A QR code for a short text such as an address, after ISO/IEC 18004: level M, which still reads when 15 % of it can't be seen, and up to 213 bytes.
const CHECK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26] /* check bytes in each block, for the versions 1 to 10 */, BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];

/** Bytes in a code of this version, data and checks together. */
function bytesIn(v) { let n = (16 * v + 128) * v + 64; if (v > 1) { const a = Math.floor(v / 7) + 2; n -= (25 * a - 10) * a - 55; if (v > 6) n -= 36; } return n >> 3; }
const mul = (a, b) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >> 7) * 0x11d); z ^= ((b >> i) & 1) * a; } return z; };
/** The check bytes of a block (Reed and Solomon). */
function checks(data, n) {
  const by = Array(n).fill(0); by[n - 1] = 1; for (let i = 0, root = 1; i < n; i++, root = mul(root, 2)) for (let j = 0; j < n; j++) { by[j] = mul(by[j], root); if (j + 1 < n) by[j] ^= by[j + 1]; }
  const rest = Array(n).fill(0); for (const b of data) { const f = b ^ rest.shift(); rest.push(0); for (let i = 0; i < n; i++) rest[i] ^= mul(by[i], f); } return rest;
}
const MASKS = [(x, y) => (x + y) % 2, (_x, y) => y % 2, (x) => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => ((x * y) % 2) + ((x * y) % 3), (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2];

/** Rows of true (dark) and false (light), without the light edge of four that it needs around it. */
export function code(text) {
  const data = [...new TextEncoder().encode(text)]; let v = 1; const room = (w) => bytesIn(w) - CHECK[w] * BLOCKS[w]; while (v <= 10 && data.length + (v > 9 ? 3 : 2) > room(v)) v++; if (v > 10) throw new Error('This is too long for a code.');
  const bits = []; const put = (n, long) => { for (let i = long - 1; i >= 0; i--) bits.push((n >> i) & 1); }; put(4, 4); put(data.length, v > 9 ? 16 : 8); for (const b of data) put(b, 8); put(0, Math.min(4, room(v) * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const bytes = []; for (let i = 0; i < bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).join(''), 2)); for (let i = 0; bytes.length < room(v); i++) bytes.push(i % 2 ? 0x11 : 0xec);
  // the blocks, of which the last ones can be a byte longer, then one byte of each in turn
  const n = BLOCKS[v], all = bytesIn(v), short = n - (all % n), long = Math.floor(all / n) - CHECK[v], blocks = []; for (let i = 0, at = 0; i < n; i++) { const d = bytes.slice(at, at += long + (i < short ? 0 : 1)); blocks.push([d, checks(d, CHECK[v])]); }
  const out = []; for (let i = 0; i <= long; i++) for (const [d] of blocks) if (i < d.length) out.push(d[i]); for (let i = 0; i < CHECK[v]; i++) for (const [, c] of blocks) out.push(c[i]);
  // what every code has in the same places
  const size = 17 + 4 * v, dark = Array.from({ length: size }, () => Array(size).fill(false)), fixed = dark.map((r) => r.slice()), set = (x, y, on) => { dark[y][x] = !!on; fixed[y][x] = true; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); } const eye = (cx, cy) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)), x = cx + dx, y = cy + dy; if (x >= 0 && y >= 0 && x < size && y < size) set(x, y, d !== 2 && d !== 4); } }; eye(3, 3); eye(size - 4, 3); eye(3, size - 4);
  if (v > 1) { const many = Math.floor(v / 7) + 2, step = Math.ceil((size - 13) / (many * 2 - 2)) * 2, at = [6]; for (let p = size - 7; at.length < many; p -= step) at.splice(1, 0, p); for (const [i, x] of at.entries()) for (const [j, y] of at.entries()) if (!((!i && !j) || (!i && j === many - 1) || (i === many - 1 && !j))) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }
  if (v > 6) { let r = v; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >> 11) * 0x1f25); const b = (v << 12) | r; for (let i = 0; i < 18; i++) { const x = size - 11 + (i % 3), y = Math.floor(i / 3); set(x, y, (b >> i) & 1); set(y, x, (b >> i) & 1); } }
  const format = (mask) => { let r = mask; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >> 9) * 0x537); const b = ((mask << 10) | r) ^ 0x5412, bit = (i) => (b >> i) & 1; for (let i = 0; i < 6; i++) set(8, i, bit(i)); set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8)); for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i)); for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i)); for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i)); set(8, size - 8, true); }; format(0); // (level M has the number 0)
  let i = 0; for (let right = size - 1; right > 0; right -= 2) { if (right === 6) right = 5; for (let k = 0; k < size; k++) for (const x of [right, right - 1]) { const y = ((right + 1) & 2) === 0 ? size - 1 - k : k; if (!fixed[y][x] && i < out.length * 8) { dark[y][x] = !!((out[i >> 3] >> (7 - (i & 7))) & 1); i++; } } }
  // the mask after which it is easiest to read
  const flip = (m) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && !MASKS[m](x, y)) dark[y][x] = !dark[y][x]; }; let best = 0, least = Infinity; for (let m = 0; m < 8; m++) { flip(m); format(m); const bad = hard(dark, size); if (bad < least) { least = bad; best = m; } flip(m); } flip(best); format(best); return dark;
}
/** How hard it is to read: long runs, blocks, what looks like a corner, and too much of one colour. */
function hard(dark, size) {
  let bad = 0, many = 0; const lines = [...dark, ...dark.map((_, x) => dark.map((r) => r[x]))]; for (const l of lines) { let run = 1; for (let i = 1; i <= size; i++) if (i < size && l[i] === l[i - 1]) run++; else { if (run > 4) bad += run - 2; run = 1; } const s = `0000${l.map(Number).join('')}0000`; for (const p of ['00001011101', '10111010000']) for (let at = s.indexOf(p); at >= 0; at = s.indexOf(p, at + 1)) bad += 40; }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { if (dark[y][x]) many++; if (x && y && dark[y][x] === dark[y - 1][x] && dark[y][x] === dark[y][x - 1] && dark[y][x] === dark[y - 1][x - 1]) bad += 3; } return bad + 10 * Math.floor(Math.abs((many * 20) / size / size - 10));
}
