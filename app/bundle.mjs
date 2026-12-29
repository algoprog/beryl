// SPDX-License-Identifier: AGPL-3.0
// Lays out in build/bundle what goes into the app beside its own code, before electron-builder packs it: the engine with
// its small programs and models, the command for a terminal, the licences of all parts, and the source, which the licence (AGPL) wants to go along.
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { videoExtensions } from './main/files.js';

const root = fileURLToPath(new URL('..', import.meta.url)), at = (...p) => path.join(root, ...p), to = at('build', 'bundle'), wanted = (f) => !/(^|[\\/])(\.DS_Store|__pycache__)$/.test(f);
const exe = process.platform === 'win32' ? '.exe' : '', made = at('engine', 'dist'); rmSync(to, { recursive: true, force: true }); mkdirSync(path.join(to, 'licenses'), { recursive: true });
if (!existsSync(path.join(made, `lada-engine${exe}`))) throw new Error('The engine is not built yet: engine/build.sh');
for (const f of [`lada-engine${exe}`, 'libMoltenVK.dylib' /* on Macs with Intel chips */, 'listen', 'translate', 'script', 'airplay' /* on Macs */, 'redraw' /* on Macs with Apple chips */]) if (existsSync(path.join(made, f))) cpSync(path.join(made, f), path.join(to, 'engine', f), { recursive: true, filter: wanted });
cpSync(at('engine', 'resources'), path.join(to, 'engine', 'resources'), { recursive: true, filter: wanted });
const command = path.join(to, 'bin', `beryl${exe}`); cpSync(exe ? path.join(made, 'terminal', 'beryl.exe') : at('app', 'assets', 'terminal', 'beryl'), command); chmodSync(command, 0o755);
if (process.platform === 'linux') for (const name of ['after-install.tpl', 'after-remove.tpl']) { // the .deb links /usr/bin/beryl to the app: here to the command, which opens the app as well
  const was = readFileSync(at('app', 'node_modules', 'app-builder-lib', 'templates', 'linux', name), 'utf8'), app = "'/opt/${sanitizedProductName}/${executable}'", now = was.replaceAll(app, "'/opt/${sanitizedProductName}/resources/bin/${executable}'"); if (now === was) throw new Error(`${name} of electron-builder is not what it was`); writeFileSync(path.join(to, name), now);
}
if (process.platform === 'linux') appImage(at('app', 'node_modules', 'app-builder-lib', 'out', 'targets', 'appimage', 'appImageUtil.js'));
for (const f of ['LICENSE.md', 'CREDITS.md', ...readdirSync(at('licenses')).filter(wanted).map((f) => `licenses/${f}`)]) cpSync(at(f), path.join(to, 'licenses', path.basename(f)));
writeFileSync(path.join(to, 'types.nsh'), `!macro berylTypes what\n${videoExtensions.map((e) => `  !insertmacro \${what} "${e}"\n`).join('')}!macroend\n`); // for the installer on Windows (assets/installer.nsh)
const source = ['LICENSE.md', 'CREDITS.md', 'README.md', 'CHANGELOG.md', '.gitignore', '.github', 'licenses', 'docs', 'app', 'extension', 'scripts', 'tests', ...readdirSync(at('engine')).filter((f) => /^(src|models)$|\.(sh|sha256|txt)$/.test(f)).map((f) => `engine/${f}`)].filter((f) => existsSync(at(f)));
execFileSync('tar', ['czf', 'build/bundle/licenses/source.tar.gz', '--exclude', '.DS_Store', '--exclude', '__pycache__', '--exclude', 'node_modules', '--exclude', 'docs/pictures' /* only for the pages on GitHub */, ...source], { cwd: root, stdio: 'inherit' });

/** An AppImage begins with a script that electron-builder makes, which starts the app as it is. A command shall begin as with assets/terminal/beryl. */
function appImage(file) {
  const was = readFileSync(file, 'utf8'), start = 'exec "$BIN" "\\${NO_SANDBOX[@]}" "\\${args[@]}"', [, commands] = /case \$1 in (.+?)\) work=1/.exec(readFileSync(at('app', 'assets', 'terminal', 'beryl'), 'utf8')), mine = `[ -n "$ELECTRON_RUN_AS_NODE" ] || case "\\\${args[0]}" in ${commands}) exec "$BIN" "\\\${NO_SANDBOX[@]}" --ozone-platform=headless --log-level=3 -- "\\\${args[@]}" ;; esac\n      `; // (as Node it is asked for its version as well)
  if (was.includes(mine)) return; if (!was.includes(start)) throw new Error('The script with which electron-builder starts an AppImage is not what it was'); writeFileSync(file, was.replace(start, () => mine + start));
}
