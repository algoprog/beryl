// SPDX-License-Identifier: AGPL-3.0
// Which commands are at work in a terminal (command.js). They say so in a folder, each with a file that has the number of its process as its
// name. A new version of the app waits for them: it would take the program away from under them.
import { mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const EVERY = 20000, LATE = 90000; // it says again and again that it is there: one that was cut off no longer does, and its number can be that of another program by then
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Says that this one is at work, until what it returns is called. */
export function atWork(dir) {
  const file = path.join(dir, String(process.pid)); let timer = 0; try { mkdirSync(dir, { recursive: true }); writeFileSync(file, ''); timer = setInterval(() => { try { const t = new Date(); utimesSync(file, t, t); } catch { /* somebody has tidied up */ } }, EVERY); } catch { /* it works without, too */ }
  return () => { clearInterval(timer); rmSync(file, { force: true }); };
}
/** How many are. */
export function working(dir) {
  let names = []; try { names = readdirSync(dir); } catch { return 0; } /* there never was one */ let n = 0;
  for (const name of names) { const file = path.join(dir, name); try { if (alive(+name) && Date.now() - statSync(file).mtimeMs < LATE) n++; else rmSync(file, { force: true }); } catch { /* it has just ended */ } } return n;
}
