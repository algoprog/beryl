// SPDX-License-Identifier: AGPL-3.0
// What somebody types in a terminal, like `beryl convert Film.mp4 --upscale`: this reads it, and has the texts that explain it. command.js
// does what it says. (Quotation marks that somebody may copy are the plain ones.)
import { parseClock } from '../ui/numbers.js';

/** Something is wrong with what was typed. */
export class Unclear extends Error {}

const some = (l) => l.length > 1 ? `${l.slice(0, -1).join(', ')} or ${l.at(-1)}` : l[0];
/** What comes after an option: { name: what the help calls it, says: what it has to be, read(text): its value, or undefined }. */
const oneOf = (name, ...all) => ({ name, says: some(all), read: (t) => all.includes(t.toLowerCase()) ? t.toLowerCase() : undefined });
const TIME = { name: 'TIME', says: 'a time like 90 or 1:30', read: (t) => { const s = parseClock(t); return Number.isNaN(s) ? undefined : s; } };
const PLACE = { name: 'PLACE', says: 'a folder, or a name for the file', read: (t) => t || undefined };
const FLASH = oneOf('SIZE', 'same', 'hd', 'fullhd');
/** Numbers from 1, like "1,3-5". */
const ITEMS = { name: 'NUMBERS', says: 'numbers like 1,3-5', read: (t) => { const l = t.split(',').map((x) => /^\s*(\d{1,4})\s*(?:-\s*(\d{1,4})\s*)?$/.exec(x)); return l.every((m) => m && +m[1] > 0 && +(m[2] ?? m[1]) >= +m[1]) ? [...new Set(l.flatMap(([, a, b = a]) => Array.from({ length: b - a + 1 }, (_, i) => +a + i)))] : undefined; } };
const HEIGHT = { name: 'HEIGHT', says: 'best, or a height like 1080 or 720', read: (t) => { const s = t.toLowerCase(), m = /^(\d{3,4})p?$/.exec(s); return s === 'best' ? Infinity : s === '4k' ? 2160 : m ? +m[1] : undefined; } };

const quiet = { short: 'q', text: 'Say nothing but what went wrong' }, output = (text) => ({ short: 'o', takes: PLACE, text }), overwrite = { text: 'Replace a file that is there already, instead of choosing another name' };
const CLEAN = { noise: { text: 'Take noise away' }, blocks: { text: 'Take away blocks and smears, as small files have them' } }, strongly = { text: 'More of --noise and --blocks' }, restore = { text: 'Leave pixelated areas as they are' };
const accurate = { text: 'Look harder for pixelated areas, which takes longer' }, flashvsr = (what) => ({ takes: FLASH, text: `Draw ${what} again with FlashVSR, with details that fit: hd, fullhd, or same for the size it has. Takes much longer. Only on Macs with Apple chips` });

/** Each command: { files: what follows it, first: what to say when nothing does, does: in a few words, about, options: { name: { short, takes, text } }, examples }. */
export const COMMANDS = {
  convert: {
    files: 'VIDEO or FOLDER…', first: 'Which video? For example: beryl convert Film.mp4', does: 'Restores videos, or makes them larger, smoother or cleaner',
    about: 'Makes a copy of each video, with its pixelated areas restored. The original stays as it is. Of a folder it takes all videos, also those in the folders inside it. Those that have a copy already, or nothing pixelated in them, are left out.',
    options: {
      'no-restore': restore, upscale: { text: 'Twice as wide and high, at most 4K' }, smooth: { text: '60 pictures a second' }, flashvsr: flashvsr('every picture'), ...CLEAN, tape: { text: 'Mend what comes from a tape: flicker and smeared colours' }, strongly, accurate,
      start: { takes: TIME, text: 'Begin there, for example at 1:30' }, end: { takes: TIME, text: 'End there' }, format: { takes: oneOf('FORMAT', 'mp4', 'mkv', 'mov'), text: 'mp4 (as usual), mkv, which keeps every sound track and subtitle as it is, or mov' },
      codec: { takes: oneOf('CODEC', 'hevc', 'h264', 'prores'), text: 'hevc (as usual), h264, which plays everywhere, or prores, for editing' }, quality: { takes: oneOf('QUALITY', 'smaller', 'balanced', 'best'), text: 'smaller, balanced (as usual) or best' },
      output: output('Where the copy goes: a folder, or a name for the file. Without this it goes next to the original'), overwrite, all: { text: 'Of a folder, take every video: also those that have a copy already or nothing pixelated in them' }, quiet,
    },
    examples: ['beryl convert Film.mp4', 'beryl convert Film.mp4 --upscale --smooth --output Better.mp4', 'beryl convert Holiday --output Restored'],
  },
  enhance: {
    files: 'PICTURE or FOLDER…', first: 'Which picture? For example: beryl enhance Photo.jpg', does: 'Does the same with pictures: restored, and twice as large',
    about: 'Makes a copy of each picture, with its pixelated areas restored, twice as wide and high. The original stays as it is. Of a folder it takes all pictures, also those in the folders inside it, but none that has a copy already.',
    options: {
      'no-restore': restore, scale: { takes: { ...oneOf('TIMES', '1', '2', '4'), read: (t) => ({ 1: 1, 2: 2, 4: 4 })[t.replace(/[x×]$/i, '')] }, text: 'How many times as wide and high: 1 for the size it has, 2 (as usual) or 4' }, flashvsr: flashvsr('it'), ...CLEAN, strongly, accurate,
      format: { takes: oneOf('FORMAT', 'jpg', 'png'), text: 'jpg or png. As usual a JPEG stays one, a photo from an iPhone (HEIC) becomes one, and all others become PNG' },
      output: output('Where the copy goes: a folder, or a name for the file. Without this it goes next to the original'), overwrite, all: { text: 'Of a folder, take every picture: also those that have a copy already' }, quiet,
    },
    examples: ['beryl enhance Photo.jpg', 'beryl enhance Photo.jpg --scale 4 --noise', 'beryl enhance Scans --scale 1 --output Restored'],
  },
  download: {
    files: 'LINK…', first: 'Which link? For example: beryl download https://example.org/video', does: 'Downloads videos from websites',
    about: 'Downloads videos from YouTube and many other websites into the folder you are in, or only their sound. The first time it fetches yt-dlp, the program that finds them.',
    options: {
      quality: { takes: HEIGHT, text: 'At most so high: 1080 (as usual), 720 and so on, or best for the best there is' }, sound: { text: 'Only the sound' }, list: { text: 'Only show what there is at the link' }, all: { text: 'All videos of a playlist' }, items: { takes: ITEMS, text: 'These videos of a playlist, for example 1,3-5' },
      output: output('Where it goes: a folder, or a name for the file, without its ending'), quiet,
    },
    examples: ['beryl download https://example.org/video', 'beryl download --quality best --output Films https://example.org/video', 'beryl convert "$(beryl download https://example.org/video)"'],
  },
};
const ALSO = { '-h': 'help', '--help': 'help', '-v': 'version', '--version': 'version' }, SWITCH = /^--(no-sandbox|ozone-platform=\w+|log-level=\d)?$/;

/** The words of a command, from those that the program was started with, or null when it is to open its window. What comes first can be meant for Electron (assets/terminal). */
export function commandOf(argv) { let i = 0; while (i < argv.length && SWITCH.test(argv[i])) i++; const [first, ...more] = argv.slice(i), command = Object.hasOwn(ALSO, first ?? '') ? ALSO[first] : first; return command === 'help' || command === 'version' || Object.hasOwn(COMMANDS, command ?? '') ? [command, ...more] : null; }

/** Reads what follows a command: { files, help: whether it asks how it works, and the options that were given, as they are called }. Throws an Unclear. */
export function read(command, words) {
  const { options, first } = COMMANDS[command], files = [], o = {}; let rest = false; for (let i = 0; i < words.length; i++) {
    const w = words[i]; if (rest || !/^-./.test(w)) { files.push(w); continue; } if (w === '--') { rest = true; continue; } if (w === '-h' || w === '--help') return { files, help: true };
    const [, dashes, named, value] = /^(--?)([^=]*)(?:=(.*))?$/s.exec(w), name = dashes === '--' ? named : Object.keys(options).find((k) => options[k].short === named), about = name && Object.hasOwn(options, name) && options[name]; if (!about) throw new Unclear(`There is no option ${dashes}${named} here.`);
    if (!about.takes) { if (value !== undefined) throw new Unclear(`Nothing comes after --${name}.`); o[name] = true; continue; } const v = value ?? words[++i], r = v === undefined ? undefined : about.takes.read(v); if (r === undefined) throw new Unclear(`After --${name} comes ${about.takes.says}.`); o[name] = r;
  }
  if (!files.length) throw new Unclear(first); const not = (a, b) => { if (o[a] !== undefined && o[b] !== undefined) throw new Unclear(`Either --${a} or --${b}, not both.`); }; not('flashvsr', 'upscale'); not('flashvsr', 'scale'); not('all', 'items');
  if (command === 'enhance' && o['no-restore'] && o.scale === 1 && !o.noise && !o.blocks && !o.format && !/\.(png|jpe?g)$/i.test(o.output || '')) throw new Unclear('Then there is nothing left to do.');
  if (o.strongly && !o.noise && !o.blocks) throw new Unclear('--strongly goes with --noise or --blocks.'); if (o.end !== undefined && o.end <= (o.start || 0)) throw new Unclear('The end has to come after the start.'); if (o.codec === 'prores' && (o.format || 'mov') !== 'mov') throw new Unclear('ProRes only goes into a mov.');
  return { files, ...o };
}

/** A text in lines that are not too long, with the lines after the first one moved to the right. */
function lines(text, room, inset = '') { const out = ['']; for (const w of text.split(' ')) { if (out.at(-1) && out.at(-1).length + w.length >= room) out.push(''); out[out.length - 1] += (out.at(-1) && ' ') + w; } return out.join(`\n${inset}`); }
/** What there is to say about Beryl as a command, or about one command. */
export function help(command, version) {
  const table = (rows, wide) => rows.map(([a, b]) => `  ${a.padEnd(wide)}${lines(b, 98 - wide, ' '.repeat(wide + 2))}`).join('\n');
  if (!command) return `Beryl ${version}: better videos and pictures, and videos from websites\n\n${table(Object.entries(COMMANDS).map(([k, c]) => [`beryl ${k} ${c.files}`, c.does]), 36)}\n${table([['beryl help COMMAND', 'All that one of them can do'], ['beryl version', 'Which version this is']], 36)}\n`;
  const c = COMMANDS[command], rows = Object.entries(c.options).map(([k, { short, takes, text }]) => [`${short ? `-${short}, ` : '    '}--${k}${takes ? ` ${takes.name}` : ''}`, text]);
  return `beryl ${command} ${c.files} [options]\n\n${lines(c.about, 100)}\n\n${table(rows, 28)}\n\nFor example:\n${c.examples.map((e) => `  ${e}`).join('\n')}\n\n${lines('The paths of finished files go to standard output, all else to standard error. It ends with 0 when all went well, with 1 when something did not, and with 2 when it did not understand you.', 100)}\n`;
}
