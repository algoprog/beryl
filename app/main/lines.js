// SPDX-License-Identifier: AGPL-3.0
// From words to subtitles: sentences that belong together, and lines that can be read in the time there is.

const ENDS = /[.!?…。！？｡؟۔।॥።፧។៕]["'”’»›」』）)\]]*$/u, SOFT = /[,;:，、；：،؛–—]["'”’»]*$/u; // ends a sentence; ends a part of one
const SHORT = /^(mr|mrs|ms|dr|prof|st|jr|sr|sra|srta|dra|hr|mme|mlle|no|vs|\p{L})\.$/iu;             // "Dr." ends nothing
const WIDE = /[ᄀ-ᇿ⺀-鿿가-힣豈-﫿！-｠]/u, MARK = /\p{M}/u, CLOSE = /[฀-࿿က-႟ក-៿぀-ヿ㐀-鿿]/u; // the last: written without spaces, and often without a sign at the end of a sentence
const LINE = 42, MOST = 2 * LINE, EARLY = 0.1; // how much fits in one line on the screen, and in two; so many seconds before the voice it appears

/** How much room a text takes, in letters. A Chinese sign takes as much as two and a bit. */
export const room = (s) => { let n = 0; for (const c of s) n += WIDE.test(c) ? 2.4 : MARK.test(c) ? 0 : 1; return n; };

/**
 * Puts words together to pieces that are read, and translated, as one: a sentence, or two short ones that follow each other closely.
 * A piece: { from, to, text, words }. Times are in seconds.
 */
export class Pieces {
  #open = []; #to = -1;
  /** `said`: { from, to, words: [[from, to, text, sure, begins]] }, all there is between from and to. Returns the pieces that are complete now. */
  add({ from, to, words }) {
    const before = Math.abs(from - this.#to) > 0.3 ? this.rest() : []; this.#open.push(...words.map(([a, b, text, sure, begins]) => ({ from: a, to: b, text, sure, begins: !!begins }))); this.#to = to; const { done, rest } = sentences(this.#open, to); this.#open = rest; return [...before, ...together(done)];
  }
  /** [from, to] of the words that wait for the rest of their sentence. */
  get pending() { return this.#open.length ? [this.#open[0].from - 0.05, this.#to] : null; }
  /** What is left when nothing follows. */
  rest() { const { done } = sentences(this.#open, Infinity); this.#open = []; return together(done); }
}

const piece = (words) => ({ from: words[0].from, to: words.at(-1).to, text: words.map((w) => w.text).join('').replace(/\s+/g, ' ').trim(), words });
/** `to`: until then everything is known. */
function sentences(words, to) {
  const done = []; let now = []; const end = () => { if (now.length) done.push(...parts(now)); now = []; };
  words.forEach((w, i) => { const next = words[i + 1], pause = (next ? next.from : to) - w.to, t = w.text.trim(); now.push(w); if (pause >= 1.6 || (ENDS.test(t) && !(SHORT.test(t) && pause < 0.4) && (next || pause > 0.05)) || (next?.begins && pause >= (SOFT.test(t) ? 1 : CLOSE.test(t) ? 0 : 0.5))) end(); });
  return { done: done.map(piece).filter((p) => /[\p{L}\p{N}]/u.test(p.text)), rest: now };
}
/** A sentence that goes on and on is cut where it breathes. */
function parts(words) {
  const size = room(words.map((w) => w.text).join('')), time = words.at(-1).to - words[0].from; if ((size <= 210 && time <= 15) || words.length < 6) return [words]; let best = 0, most = -1, at = 0;
  words.forEach((w, i) => { at += room(w.text); if (i < 2 || i > words.length - 4) return; const s = Math.min(1.5, words[i + 1].from - w.to) + (SOFT.test(w.text) ? 0.5 : 0) + (words[i + 1].begins ? 0.3 : 0) - Math.abs(at / size - 0.5) * 1.2; if (s > most) { most = s; best = i + 1; } });
  return best ? [...parts(words.slice(0, best)), ...parts(words.slice(best))] : [words];
}
function together(list) {
  const out = []; for (const p of list) { const l = out.at(-1); if (l && !l.two && p.from - l.to < 0.5 && room(l.text) <= LINE && room(p.text) <= LINE && (l.to - l.from < 1.3 || p.to - p.from < 1.3)) out[out.length - 1] = { ...piece([...l.words, ...p.words]), two: true }; else out.push(p); } return out.map(({ two, ...p }) => p); // eslint-disable-line no-unused-vars
}

/** When so much of a piece (0 to 1) was said: words take time by their length, pauses are left out. `end`: when that part ends, not when the next begins. */
function when({ from, to, words }, share, end) {
  if (!words?.length) return from + (to - from) * share; const size = words.map((w) => Math.max(0.5, room(w.text))), all = size.reduce((a, b) => a + b, 0); let at = share * all;
  for (let i = 0; i < words.length; i++) { const w = words[i]; if (at < size[i] - 1e-6 || i === words.length - 1) { if (end && at < 1e-6 && i) return words[i - 1].to; return w.from + (w.to - w.from) * Math.min(1, Math.max(0, at / size[i])); } at -= size[i]; } return to;
}
/** Cuts a text into `n` parts of about the same size, where it can be cut best. */
function cut(text, n) {
  if (n < 2) return [text]; const all = room(text), first = Math.floor(n / 2) / n, places = []; let at = 0, i = 0; for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) { if (i && !/^[\p{P}\s]/u.test(segment)) { const said = text.slice(0, i).trimEnd(); places.push([i, Math.abs(at / all - first) + (ENDS.test(said) ? 0 : SOFT.test(said) ? 0.05 : /\s$/.test(text.slice(0, i)) || WIDE.test(segment[0]) ? 0.2 : 0.4)]); } at += room(segment); i += segment.length; }
  if (!places.length) return [text]; const [k] = places.reduce((a, b) => (b[1] < a[1] ? b : a)), a = text.slice(0, k).trim(), b = text.slice(k).trim(); return [...cut(a, Math.floor(n / 2)), ...cut(b, n - Math.floor(n / 2))];
}
/**
 * The lines of a piece, with their times: [[from, to, text]]. `text`: what they say, if not what was said (its translation).
 * They stay a little longer than it takes to say them, so that there is time to read. Where they meet the next ones, those win.
 * `exact`: the piece has its times from subtitles that exist, and keeps them.
 */
export function lines(p, text = p.text, exact = false) {
  let n = Math.max(1, Math.ceil(room(text) / MOST)), parts; do parts = cut(text, n); while (parts.some((x) => room(x) > MOST * 1.12) && ++n < 12); const all = room(parts.join('')), out = []; let at = 0;
  for (const x of parts) { const from = when(p, at / all), size = room(x); at += size; out.push([from, Math.max(from + 0.5, when(p, Math.min(1, at / all), true)), broken(x)]); }
  return out.map(([from, to, x], i) => { const read = from + 0.5 + room(x) / 16, last = i === out.length - 1; return [round(exact || i ? from : Math.max(0, from - EARLY)), round(last ? exact ? p.to : Math.max(to + 0.2, Math.min(read, to + 1.6)) : Math.min(out[i + 1][0], Math.max(to + 0.2, read))), x]; });
}
const round = (s) => Math.round(s * 100) / 100;
/** Two sentences that fit have a line each. */
function broken(x) { const m = /^(.*?[.!?…。！？]["'”’»」』]*)\s*(?=\S)(.+)$/u.exec(x); return m && room(m[1]) <= LINE && room(m[2]) <= LINE && room(m[1]) > 1 && ENDS.test(m[2]) && !/[.!?…。！？]["'”’»」』]*\s*\S/u.test(m[2]) && !SHORT.test(m[1].split(' ').pop()) ? `${m[1]}\\N${m[2]}` : x; }

/** Lines ([[from, to, text]]) as the text of an .srt file, which every player can read. `one`: there is never more than one at a time, the next takes the place of the one before. */
export function srt(list, one = false) {
  const two = (n, k = 2) => String(Math.floor(n)).padStart(k, '0'), time = (s) => { const ms = Math.max(0, Math.round(s * 1000)); return `${two(ms / 3.6e6)}:${two((ms / 6e4) % 60)}:${two((ms / 1000) % 60)},${two(ms % 1000, 3)}`; }, l = list.filter((x) => x[1] > 0).sort((a, b) => a[0] - b[0]);
  return l.map(([from, to, text], i) => { const next = l[i + 1]?.[0], end = one && next > from ? Math.min(to, next) : to, said = text.split('\\N'); return `${i + 1}\r\n${time(from)} --> ${time(end)}\r\n${(said.length > 1 || room(text) <= LINE ? said : cut(text, 2)).join('\r\n')}\r\n`; }).join('\r\n');
}

/** Subtitles that exist, as pieces to translate: lines that go on in the next one are put together. `list`: [[from, to, text]] in their order. */
export function piecesOf(list) {
  const out = []; for (const [from, to, said] of list) { const text = said.replace(/\s+/g, ' ').trim(); if (!text) continue; const l = out.at(-1), word = { from, to, text: ` ${text}` }; if (l && !ENDS.test(l.text) && from - l.to < 0.6 && l.words.length < 4 && room(l.text) + room(text) < 200 && !/^[-–—♪]/.test(text)) { l.words.push(word); l.to = to; l.text += ` ${text}`; } else out.push({ from, to, text, words: [word] }); } return out;
}
/** What does not belong into subtitles: sighs and laughter written out, and what speech models make up where nobody speaks (thanks for watching, and who made the subtitles they learned from). */
export const unwanted = (text) => { const words = text.toLowerCase().normalize('NFC').split(/[^\p{L}\p{M}ー〜~]+/u).filter(Boolean); return MADE_UP.test(text.trim()) || (!!words.length && !/[\d?？;]/.test(text) && words.every((w) => SOUND.test(w))); };
const SOUND = /^(?:a+h+|o+h+|u+h+|u+m+|e+r+m*|h+m+|m+h*m*|a+w+|e+h+|(?:ha)+h*|(?:he){2,}h*|(?:hi){2,}h*|u+g+h*|n+g+h+|a+r+g+h+|[аоухэ]*[хо]+|[αάοόωώ]*[χμ]+|(?!(?:う+ん|ええ)$)[ぁあァアぅうゥウぉおォオぇえェエはハふフんンっッー〜~]+|[아어오우으음흐하앗읏윽]{2,}|[啊哦嗯呃唔哈噢喔]+)$/u; // うん and ええ are a "yes"
const MADE_UP = /^[\s\p{P}]*(?:.{0,40}amara\.?org.{0,40}|(?:thanks|thank you)(?: so much| very much)? for (?:watching|listening)(?: (?:the|this) video)?|(?:please )?(?:like and )?subscribe(?: to (?:my|the|our) channel)?|subtitles? (?:by|made by|created by).{0,60}|(?:最後まで)?ご(?:視聴|清聴|覧)(?:いただき)?(?:、)?(?:誠に)?ありがとうございま(?:した|す)|チャンネル登録.{0,30}|字幕.{0,24}|(?:请|請)不吝点赞.{0,40}|(?:谢谢|謝謝)(?:大家)?(?:观看|觀看|收看)|시청해\s?주셔서 감사합니다|(?:한글)?자막.{0,20}|untertitel(?:ung)?.{0,60}|sous-titr.{0,60}|subt[ií]tulos? (?:por|realizados|hechos|de la).{0,60}|legendas? (?:por|pela).{0,60}|sottotitoli (?:e revisione )?(?:a cura di|creati).{0,60}|субтитры.{0,60}|редактор субтитров.{0,60}|продолжение следует|υπότιτλοι.{0,40}|altyaz[ıi].{0,40}|napisy.{0,60}|ondertitel.{0,60}|undertekster.{0,60}|ترجمة.{0,40})[\s\p{P}]*$/iu;
