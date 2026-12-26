// SPDX-License-Identifier: AGPL-3.0
// Writes beryl.json, which goes with the files of a release: from it an installed Beryl learns that there is a newer version, and
// what the file for its computer has to be to be the published one (main/updates.js).
//   node list.mjs FOLDER VERSION [what is new, a text file]
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import config from './electron-builder.config.mjs';
import { digest } from './main/fetched.js';

export async function list(folder, version, notes = '') {
  const names = readdirSync(folder).filter((f) => f.includes(`-${version}-`) && /\.(zip|exe|AppImage|deb)$/.test(f)).sort(); if (!names.length) throw new Error(`${folder} has no file of version ${version}`); // a Mac updates itself from the .zip: the .dmg is for people
  return { version, notes: notes.trim(), macos: config.mac.minimumSystemVersion, files: await Promise.all(names.map(async (name) => ({ name, size: statSync(path.join(folder, name)).size, sha256: await digest(path.join(folder, name)) }))) };
}

if (import.meta.main) {
  const [folder, version, notes] = process.argv.slice(2); if (!folder || !version) throw new Error('node list.mjs FOLDER VERSION [NOTES]');
  const l = await list(folder, version, notes && readFileSync(notes, 'utf8')); writeFileSync(path.join(folder, 'beryl.json'), `${JSON.stringify(l, null, 2)}\n`); for (const f of l.files) console.log(`${f.sha256}  ${f.name}`);
}
