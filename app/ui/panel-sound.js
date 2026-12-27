// SPDX-License-Identifier: AGPL-3.0
// The tab "Sound" of the panel: how this one video sounds.
import { h } from './lib.js';
import { nameOf, tagOf } from './language.js';
import { seconds } from './own.js';
import { flip, head, nudge, rows, slider } from './panel.js';
import { TONES } from './sound.js';

const LAYOUTS = { 1: 'Mono', 2: 'Stereo', 6: '5.1', 8: '7.1' };
/** Name and note of each track: { name, note }. */
const named = (tracks) => tracks.map((t, n) => { const tag = tagOf(t.language), name = tag ? nameOf(tag) : t.title || `Track ${n + 1}`; return { name, note: [t.title !== name && t.title, LAYOUTS[t.channels] || `${t.channels} channels`].filter(Boolean).join(' · ') }; });

/** `controls`: { volume, loud(volume) }, where 1 is as loud as in the file. */
export function soundTab(player, { button, controls }) {
  const { own } = player, set = (change) => own.set('sound', change), loud = slider('Volume', { min: 0, max: 400, step: 5, normal: 100, text: (v) => `${v}%` }, (v) => controls.loud(v / 100)), voices = flip('Clearer voices', (on) => set({ voices: on }));
  const tones = [['', 'Off'], ...Object.entries(TONES).map(([k, t]) => [k, t.name])].map(([k, name]) => h('button', { role: 'radio', 'data-tone': k, onclick: () => set({ tone: k }) }, name)), tracks = rows('Sound track', (key) => set({ track: +key })), pick = h('section', {}, head('Track'), tracks.el);
  const timing = nudge('Sound comes', ['0.05 s earlier', '0.05 s later'], (n) => set({ delay: n ? Math.max(-5, Math.min(5, Math.round((own.sound.delay + n * 0.05) * 100) / 100)) : 0 })), none = h('p', { class: 'note' }, 'This video has no sound.'), again = h('button', { class: 'quiet', onclick: () => own.reset('sound') }, 'Reset all'), wrong = h('p', { class: 'note' });

  function update() {
    if (!el.isConnected || el.closest('[hidden]')) return; const { sound: s } = own, l = player.file?.info?.audio || []; loud.set(Math.round(controls.volume * 100)); voices.set(s.voices); for (const b of tones) { const on = b.dataset.tone === s.tone; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); }
    const at = player.track; pick.hidden = l.length < 2; tracks.set(named(l).map((t, n) => ({ key: String(l[n].index), ...t, on: l[n].index === at }))); timing.set(s.delay ? seconds(s.delay) : 'on time', !!s.delay); none.hidden = !player.file?.info || l.length > 0; again.hidden = !own.changed('sound'); wrong.hidden = !player.sound.error; wrong.textContent = player.sound.error;
  }
  const el = h('div', {}, h('div', { class: 'headed' }, h('p', { class: 'note' }, 'For this video only, except for the volume up to 100%.'), again), none, head('Loudness'), loud.el, voices.el, wrong, head('Equaliser'), h('div', { class: 'three', role: 'radiogroup', 'aria-label': 'Equaliser' }, tones), pick, head('Timing'), timing.el);
  player.addEventListener('change', update); return { id: 'sound', name: 'Sound', button, el, update };
}
