// SPDX-License-Identifier: AGPL-3.0
// The part of the tab "Subtitles" where they are made: from what is said in the video, or from others in another language.
import { HEARD, inEnglish, nameOf, same, WRITTEN } from './language.js';
import { bytes as size, h, lada, rough } from './lib.js';
import { head, menu } from './panel.js';

const SPEECH = 'speech', SPOKEN = '*', byName = (list) => list.map((c) => { const e = inEnglish(c), own = nameOf(c); return [c, own.startsWith(e.split(' ')[0]) ? e : `${e} · ${own}`]; }).sort((a, b) => a[1].localeCompare(b[1]));

/** `subs`: see subtitles.js. `kept()`: whether what is made is kept. */
export function makingPart(subs, { kept }) {
  let open = false, from = SPEECH, spoken = '', into = '', asked = ''; const heard = byName(HEARD), written = byName(WRITTEN), set = (fn) => (v) => { fn(v); update(); }, close = () => { open = false; subs.changed(); };
  const source = menu('From', set((v) => { from = v; })), sound = menu('Spoken', set((v) => { spoken = v; })), target = menu('Into', set((v) => { into = v; })), hint = h('p', { class: 'note' }), go = h('button', { class: 'primary', onclick: () => { open = false; subs.make({ from, language: spoken, into }); } }, 'Make Subtitles');
  const form = h('section', {}, head('Make subtitles', h('button', { class: 'quiet', onclick: close }, 'Cancel')), source.el, sound.el, target.el, hint, h('div', { class: 'two' }, go));
  const name = h('span', { class: 'name' }), bar = h('progress', { max: 1, 'aria-label': 'How far it is' }), text = h('small', { role: 'status' }), work = h('section', { class: 'job making' }, h('div', { class: 'row' }, name, h('button', { class: 'quiet', onclick: () => subs.stopMaking() }, 'Stop')), bar, text);
  const why = h('small', { role: 'alert' }), again = h('button', { onclick: () => subs.makeAgain() }), rest = h('section', { class: 'job making' }, why, h('div', { class: 'two' }, again)), file = h('div', { class: 'two' }, h('button', { title: 'A file next to the video, for other players', onclick: () => subs.saveFile() }, 'Save as a File')), el = h('div', {}, file, form, work, rest);

  /** What there is to say before it begins: how much has to be fetched once, and that nothing leaves this computer. */
  async function tell() {
    const others = from !== SPEECH, known = others ? '' : spoken || subs.sound, never = into === SPOKEN || same(known, into), sure = others || !!known, key = asked = [from, known, into].join(), need = async (l) => (await lada.modelsMissing(l)).bytes, first = others ? 0 : await need(['voice', 'speech']), more = never ? 0 : await need(['translate']); if (asked !== key) return;
    const now = first + (sure ? more : 0), then = sure ? 0 : more; hint.textContent = [now && `First, ${size(now)} are downloaded, only once${then ? `, and ${size(then)} more if another language is spoken` : ''}.`, !now && then && `If another language is spoken, ${size(then)} are downloaded first, only once.`, 'The subtitles are made on this computer; nothing is uploaded.', !kept() && 'They are not kept, because the history is switched off.'].filter(Boolean).join(' ');
  }
  /** How far it is, in words. */
  function said(m) {
    const left = m.left > 0 ? `, ${rough(m.left)} left` : ''; if (m.phase === 'loading') return 'Starting…'; if (m.phase === 'fetching') return m.all ? `Downloading what is needed for ${m.what === 'translate' ? 'translating' : 'listening'}: ${size(m.got)} of ${size(m.all)}${left}` : 'Starting the download…';
    return `${m.phase === 'translating' ? 'Translating' : 'Listening'}, ${Math.floor(m.done * 100)}%${left}`;
  }
  function update() {
    const m = subs.making, busy = subs.busy, { main } = subs, failed = m?.phase === 'failed', unfinished = !busy && main?.made && !main.whole; if (busy) open = false; form.hidden = !open; work.hidden = !busy; rest.hidden = busy || open || !(failed || unfinished); file.hidden = busy || open || !(main?.made && main.whole);
    if (busy) { name.textContent = subs.makingName; bar.value = m.phase === 'fetching' ? (m.all ? m.got / m.all : 0) : m.done; text.textContent = said(m); } if (!rest.hidden) { rest.classList.toggle('failed', failed); why.textContent = failed ? m.error : 'These subtitles are not finished.'; again.textContent = failed ? 'Try Again' : 'Go On'; } if (!open) return;
    const list = subs.readable, first = [...new Set(['en', ...subs.languages].map((l) => written.find(([c]) => c === l) || written.find(([c]) => same(c, l))).filter(Boolean))]; if (from !== SPEECH && !list.some((t) => t.key === from)) from = SPEECH; if (from === SPEECH && !subs.heard && list.length) from = list[0].key; if (from !== SPEECH && into === SPOKEN) into = 'en';
    source.el.hidden = !list.length; sound.el.hidden = from !== SPEECH; source.set(from, [...(subs.heard ? [[SPEECH, 'What is said']] : []), ...list.map((t) => { const l = subs.label(t); return [t.key, `${l.name} · ${l.note}`]; })]);
    sound.set(spoken, [['', subs.sound ? `${inEnglish(subs.sound)}, says the video` : 'Found out by itself'], null, ...heard]); target.set(into, [...first, ...(from === SPEECH ? [[SPOKEN, 'As it is spoken']] : []), null, ...written.filter((x) => !first.includes(x))]); tell();
  }
  return {
    el, update, /** Whether something is asked or done here. */ get busy() { return open || subs.busy; }, /** For another video. */ reset() { open = false; spoken = ''; },
    /** Asks. Where there are subtitles in another language it is better to translate those than to listen. */
    show() { const whole = subs.readable.filter((t) => !t.part && t.language); into = subs.wants.into || 'en'; from = (!whole.some((t) => same(t.language, into)) && whole[0]?.key) || SPEECH; open = true; subs.changed(); },
  };
}
