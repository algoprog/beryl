// SPDX-License-Identifier: AGPL-3.0
// Unpacks a .zip, for systems that have no program for it that is always there. Plain ones only: under 4 GB, without a password or links.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { crc32, inflateRaw } from 'node:zlib';

const inflate = promisify(inflateRaw), damaged = () => new Error('What was downloaded is damaged. Try it again later.');
export async function unzip(file, to) {
  const b = await readFile(file), home = path.resolve(to) + path.sep; let end = b.length - 22; while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--; if (end < 0) throw damaged();
  for (let n = b.readUInt16LE(end + 10), p = b.readUInt32LE(end + 16); n; n--) { // the list at its end: one entry for each file
    if (b.readUInt32LE(p) !== 0x02014b50) throw damaged(); const packed = b.readUInt32LE(p + 20), size = b.readUInt32LE(p + 24), long = b.readUInt16LE(p + 28), mode = b.readUInt32LE(p + 38) >>> 16, at = b.readUInt32LE(p + 42), name = b.toString('utf8', p + 46, p + 46 + long), out = path.resolve(home, name);
    const method = b.readUInt16LE(p + 10), sum = b.readUInt32LE(p + 16); p += 46 + long + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32); if (!`${out}${path.sep}`.startsWith(home) || (mode & 0o170000) === 0o120000) throw damaged(); if (name.endsWith('/')) { await mkdir(out, { recursive: true }); continue; }
    const from = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), raw = b.subarray(from, from + packed), data = method === 8 ? await inflate(raw, { maxOutputLength: size || 1 }) : raw; if (data.length !== size || crc32(data) !== sum) throw damaged(); await mkdir(path.dirname(out), { recursive: true }); await writeFile(out, data, { mode: mode & 0o777 || 0o644 });
  }
}
