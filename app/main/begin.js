// SPDX-License-Identifier: AGPL-3.0
// Where Beryl begins: as the app with its window (main.js), or as a command in a terminal (command.js), which has none.
import { commandOf } from './words.js';

const words = commandOf(process.argv.slice(process.defaultApp ? 2 : 1)); // (from its source it is started by Electron, with the folder as the first word)
if (words) await (await import('./command.js')).begin(words); else await import('./main.js'); // waited for: what they do first has to come before Electron is ready
