// SPDX-License-Identifier: AGPL-3.0
// Names of languages: from the codes in videos ("ger", "pt-BR") and from the names of files ("Film.en.srt", "2_English.srt").
const english = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }), words = new Map();
const others = { brazilian: 'pt-BR', brasileiro: 'pt-BR', pob: 'pt-BR', castilian: 'es', castellano: 'es', espanol: 'es', 'español': 'es', latino: 'es-419', francais: 'fr', 'français': 'fr', deutsch: 'de', italiano: 'it', portugues: 'pt', 'português': 'pt', nederlands: 'nl', svenska: 'sv', norsk: 'no', dansk: 'da', suomi: 'fi', polski: 'pl', turkce: 'tr', 'türkçe': 'tr', farsi: 'fa', mandarin: 'zh', simplified: 'zh-Hans', chs: 'zh-Hans', traditional: 'zh-Hant', cht: 'zh-Hant' };

/** A code in its shortest form: "eng" -> "en", "pt_br" -> "pt-BR". Empty when it stands for no language. */
export function tagOf(code) { const c = String(code || '').toLowerCase(); if (others[c]) return others[c]; try { const t = Intl.getCanonicalLocales(c.replace(/_/g, '-'))[0] || ''; return !/^(und|mis|mul|zxx)\b/.test(t) && english.of(t) ? t : ''; } catch { return ''; } }
/** What it calls itself: "Español", "Ελληνικά". */
export function nameOf(tag) { const n = new Intl.DisplayNames([tag, 'en'], { type: 'language' }).of(tag); return n === tag ? named[tag] || tag : n.charAt(0).toLocaleUpperCase(tag) + n.slice(1); }
/** Its name in English: "Spanish", "Portuguese (Brazil)". */
export const inEnglish = (tag) => named[tag] || plain.of(tag);
const plain = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' }), named = { ary: 'Moroccan Arabic', arz: 'Egyptian Arabic', ba: 'Bashkir', bn: 'Bengali', bo: 'Tibetan', cv: 'Chuvash', gsw: 'Swiss German', hil: 'Hiligaynon', hsb: 'Upper Sorbian', kl: 'Greenlandic', nap: 'Neapolitan', nds: 'Low German', os: 'Ossetian', pap: 'Papiamento', rn: 'Kirundi', sah: 'Yakut', se: 'Northern Sami' }; // the system does not know them, or by another name

/** What the model that listens understands, and what the one that translates writes (engine/src/speech/). */
export const HEARD = 'af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fil fo fr gl gu ha haw he hi hr ht hu hy id is it ja jv ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt my ne nl nn no oc pa pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tr tt uk ur uz vi yi yo yue zh'.split(' ');
export const WRITTEN = 'af am ar ary arz as ast az ba be bg bn bo bs ca ceb ckb co cs cv cy da de dv el en eo es et eu fa fi fil fo fr fy ga gd gl gsw gu ha haw he hi hil hmn hr hsb ht hu hy id ig is it ja jv ka kk kl km kn ko ku ky la lb lo lt lus lv mg mi mk ml mn mr ms mt my nap nb nds ne nl nn ny oc om or os pa pap pl ps pt pt-BR rm rn ro ru rw sah sd se si sk sl sm sn so sq sr sr-Latn st su sv sw ta te tg th ti tk tr tt ug uk ur uz vi xh yi yo yue zh-Hans zh-Hant zu'.split(' ');
/** "en-US" and "en" are the same here. */
export const same = (a, b) => !!a && !!b && a.split('-')[0] === b.split('-')[0];

/** What a track's title says besides its language and the usual words: "Signs & Songs" stays, "English (SDH)" says nothing new. */
export function besides(title, tag) { const known = /^(forced|foreign|parts|only|sdh|cc|full|hi|subs?|subtitles?|captions?|srt|ass|pgs|vobsub)$/; return title.toLowerCase().split(/[^\p{L}\p{N}&]+/u).some((w) => w && !known.test(w) && !(w.length > 3 || same(tagOf(w), tag) ? fromName(w).language : '')) ? title.trim() : ''; }

/** What the name of a subtitle file says: { language, forced, deaf }. `whole`: nothing in it belongs to a video's name, so a short code only counts at its end. */
export function fromName(name, whole = false) {
  if (!words.size) for (let a = 97; a < 123; a++) for (let b = 97; b < 123; b++) { const c = String.fromCharCode(a, b), n = english.of(c); if (n) words.set(n.toLowerCase(), c); }
  const list = name.toLowerCase().split(/[\s._\-–()[\]{}+,]+/).filter(Boolean); let language = '', at = -1;
  list.forEach((w, i) => { const t = others[w] || words.get(w) || (/^[a-z]{2,3}$/.test(w) && w !== 'cc' && (!whole || i >= list.length - 2) ? tagOf(w) : ''); if (t && (w.length > 3 || others[w] || t.length === 2) && !(language && w === 'hi')) { language = t; at = i; } });
  const region = at >= 0 && /^(br|pt|mx|es|us|gb|uk|ca|au|tw|hk|cn|hans|hant|latn|cyrl|419)$/.exec(list[at + 1] || '')?.[0]; if (region && language.length === 2) language = tagOf(`${language}-${region === 'uk' ? 'gb' : region}`) || language;
  return { language, forced: list.includes('forced') || list.includes('foreign'), deaf: list.some((w, i) => w === 'sdh' || w === 'cc' || (w === 'hi' && i > at && at >= 0)) };
}
