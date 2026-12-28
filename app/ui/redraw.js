// SPDX-License-Identifier: AGPL-3.0
// FlashVSR in the window: how large the result can be and how long that takes on this computer, two seconds of it to compare, and a single
// picture. The work is done by app/main/redraw.js and jobs.js.
import { dialog } from './dialogs.js';
import { bytes, clamp, clock, errorText, h, lada, rough } from './lib.js';

const LARGEST = 135 /* pieces of 128 x 128 pixels. That is Full HD, for which 16 GB of memory are enough */, MOST = 4.7 /* it has learned to enlarge four times */, SIZES = [['As it is', 0, 0], ['HD', 1280, 720], ['Full HD', 1920, 1080]];
/** Memory that a computer has to have for it, in bytes. */
export const MEMORY = 15e9;
export const TOO_SMALL = 'FlashVSR needs a computer with 16 GB of memory.';

/** Width and height of the pictures that come out, from what the engine says of a video and what was set for its picture (own.js: lookOf), worked out as in engine/src/look.cpp. */
function seen({ width, height, rotation }, look) {
  if (!look || !(look.turn || look.mirror || look.seen)) return [width, height]; const across = ((rotation + look.turn) / 90) % 2, part = (size, all) => { const a = all - all % 2; return clamp(Math.round(size * a / 2) * 2, Math.min(64, a), a); }, [, , w, h_] = look.seen || [0, 0, 1, 1]; return [part(w, across ? height : width), part(h_, across ? width : height)];
}
/** How much work so many pieces of 128 x 128 pixels are. In a larger picture each takes a little longer: in Full HD a quarter more than in 480p, which has 28. */
const effortOf = (pieces) => pieces * (1 + Math.max(0, pieces - 28) / 430);
/** What a video can become, the smallest first: [{ name, longer, shorter: how long its sides can be, width, height, pieces, effort }]. */
export function sizesOf(info, look) {
  const [w, h_] = seen(info, look); return SIZES.map(([name, longer, shorter]) => { const k = longer ? Math.min(longer / Math.max(w, h_), shorter / Math.min(w, h_)) : 1, [width, height] = [w, h_].map((v) => Math.max(16, Math.round(v * k / 2) * 2)), pieces = Math.ceil(width / 128) * Math.ceil(height / 128); return { name, longer, shorter, width, height, k, pieces, effort: effortOf(pieces) }; }).filter((s, i) => s.pieces <= LARGEST && (!i || s.k >= 1.15) && (i < 2 || s.k <= MOST));
}
/** How many seconds it takes for so many pictures: 16 at a time, and a little to get going. */
const takes = (size, pictures, pace) => Math.ceil((pictures + 3) / 16) * size.effort * pace + 10;
const forJob = ({ longer, shorter, effort }) => ({ longer, shorter, effort });

/** Rows to choose a size from: set([{ name, pixels, seconds }], chosen). */
function sizeRows(change) {
  const el = h('div', { class: 'sizes', role: 'radiogroup', 'aria-label': 'Size' }); return { el, set(list, chosen) { const at = el.contains(document.activeElement); el.replaceChildren(...list.map((s) => h('label', {}, h('input', { type: 'radio', name: 'size', checked: s.name === chosen, onchange: () => change(s.name) }), h('b', {}, s.name), h('span', {}, s.pixels), h('em', {}, `about ${rough(s.seconds)}`)))); if (at) el.querySelector(':checked')?.focus(); } };
}

let told = null; lada.on('drawing', (p) => told?.(p));
/** Has something drawn, and shows how far it is: { el, run(kind, o, what) }. */
function work() {
  const bar = h('progress', { max: 1, 'aria-label': 'How far it is' }), text = h('small', { role: 'status' }), el = h('div', { class: 'drawing', hidden: true }, bar, text); return { el, async run(kind, o, what) {
    el.hidden = false; bar.value = 0; text.textContent = 'Starting…'; told = ({ got, all, done, left }) => { bar.value = all ? got / all : done; text.textContent = all ? `Downloading FlashVSR, only this once: ${bytes(got)} of ${bytes(all)}` : left > 1 ? `${what}, about ${rough(left)} left` : `${what}…`; }; try { return await lada.draw(kind, o); } finally { told = null; el.hidden = true; }
  } };
}

/** Two pictures in one place: left of a line that follows the mouse it is `a`, right of it `b`, each as [what to draw, x, y, width, height]. Returns { el, draw() }. */
function compared(width, height, a, b, names, room) {
  const c = h('canvas', { width, height }), g = c.getContext('2d', { alpha: false }), sides = names.map((t) => h('span', { class: 'side' }, t)), line = h('div', { class: 'divider', role: 'slider', tabindex: 0, 'aria-label': `Divider between ${names[0]} and ${names[1]}`, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i')), el = h('div', { class: 'compared' }, c, line, sides); let at = 0.5;
  const draw = () => { const x = Math.round(at * width); g.imageSmoothingQuality = 'high'; for (const [from, l, w] of [[a, 0, x], [b, x, width - x]]) { if (!w) continue; g.save(); g.beginPath(); g.rect(l, 0, w, height); g.clip(); g.drawImage(...from, 0, 0, width, height); g.restore(); } };
  const move = (v) => { at = clamp(v, 0, 1); line.style.left = `${at * 100}%`; line.setAttribute('aria-valuenow', Math.round(at * 100)); sides[0].style.right = `calc(${100 - at * 100}% + 14px)`; sides[1].style.left = `calc(${at * 100}% + 14px)`; sides[0].hidden = at < 0.1; sides[1].hidden = at > 0.9; draw(); };
  c.style.width = `${Math.round(width * Math.min((innerWidth * 0.96 - 50) / width, (innerHeight * 0.95 - room) / height, 1.25))}px`; el.addEventListener('pointermove', (e) => { const r = c.getBoundingClientRect(); move((e.clientX - r.left) / r.width); }); line.addEventListener('keydown', (e) => { const d = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key]; if (d) { e.preventDefault(); move(at + d); } }); move(0.5); return { el, draw };
}

/** About two seconds of a video from `time` on, as the quick super-resolution makes them and as FlashVSR does. `o`: { path, start, redraw, restore, fields, look }. Resolves when it is closed. */
function sampleDialog(time, o) {
  return new Promise((over) => {
    const title = h('h1', {}, `Two seconds from ${clock(time)}`), making = work(), note = h('p', {}, 'The two are made and then shown beside each other.'), wrong = h('p', { class: 'wrong', role: 'alert' }), shown = h('div'), close = h('button', { autofocus: true }, 'Cancel'), d = dialog(title, note, making.el, shown, wrong, h('div', { class: 'row end' }, close)); let video = null, there = true;
    d.addEventListener('close', () => { there = false; if (video) { video.pause(); video.removeAttribute('src'); video.load(); } lada.drawStop(); over(); }); making.run('sample', o, 'Drawing').then(async (address) => {
      if (!there) return; video = h('video', { muted: true, loop: true, playsinline: true, src: address }); const v = video; await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new Error('The sample can’t be shown.')); }); if (!there) return; const W = v.videoWidth, H = v.videoHeight / 2, both = compared(W, H, [v, 0, 0, W, H], [v, 0, H, W, H], ['Quick', 'FlashVSR'], 200);
      d.classList.add('sample'); both.el.append(v); shown.append(both.el); note.textContent = 'Move the line to compare. What FlashVSR adds is made up to fit, so look at faces and small writing too.'; close.textContent = 'Done'; close.classList.add('primary'); const next = () => { both.draw(); if (there) v.requestVideoFrameCallback(next); }; v.requestVideoFrameCallback(next); await v.play();
    }).catch((e) => { if (there) { wrong.textContent = `It didn’t work: ${errorText(e)}`; close.textContent = 'Close'; } });
  });
}

/**
 * The part of the window for converting that is about it. `files`: [{ path, duration, info: from the engine, if it is known }]; `look(n)`: what was set for the picture
 * of one of them, if its copy gets that; `span()`: [from, to] of the only one, in seconds; `at`: where the player is, or -1; `more()`: { restore, fields } for a sample;
 * `chosen`: whether it is on at first. Returns { fields: its rows, update(on): whether super-resolution is on at all, ready(): when all is known, of(n): for Jobs.add }.
 */
export function flashPart({ files, look, span, at, more, chosen, small, field, choice }) {
  let on = chosen && !small, name = '', know = null /* { missing, pace } */, list = [], shown = true; const one = files.length === 1;
  const say = h('small'), rows = sizeRows((n) => { name = n; }), then = h('small'), sample = h('button', { type: 'button', onclick: async () => { const [from, to] = span(), { duration, info } = files[0], start = clamp(at >= from && at < to ? at : from || duration * 0.1, 0, Math.max(0, duration - 2.2)); await sampleDialog(start, { path: files[0].path, start, redraw: forJob(sizesOf(info, look(0)).find((s) => s.name === name)), ...more() }); know = null; show(); } }, 'Try Two Seconds First…');
  const way = small ? h('div', { class: 'path' }, 'Quick') : choice('Method', [['quick', 'Quick'], ['flash', 'FlashVSR']], on ? 'flash' : 'quick', (v) => { on = v === 'flash'; show(); }), first = field('Method', way), second = field('Size', h('div', {}, rows.el, one ? h('div', { class: 'row', style: 'margin-top:8px' }, sample) : null)); say.style.gridColumn = then.style.gridColumn = 2; first.append(say); second.append(then);
  /** The size that one of them gets: the chosen one, or the next smaller one that it can have. */
  const of = (n) => { const l = files[n].info ? sizesOf(files[n].info, look(n)) : [], i = SIZES.findIndex((s) => s[0] === name); return l.findLast((s) => SIZES.findIndex((x) => x[0] === s.name) <= i) || l[0]; };
  async function learn() { know ||= await lada.redraw(); await Promise.all(files.map(async (f) => { f.info ||= await lada.infoOf(f.path).catch(() => null); })); }
  async function show() {
    first.hidden = !shown; second.hidden = !shown || !on; say.textContent = small ? `Twice as wide and high, at most 4K. ${TOO_SMALL}` : on ? 'Draws every picture again, with details that fit. They are made up, so small writing can come out wrong.' : 'Twice as wide and high, at most 4K. FlashVSR gives more details, and takes much longer.'; if (!shown || !on) return; if (!know || files.some((f) => !f.info)) { await learn(); if (!shown || !on) return; }
    const can = files.map((f, n) => (f.info ? sizesOf(f.info, look(n)) : [])), all = SIZES.map(([s]) => s).filter((s) => can.some((l) => l.some((x) => x.name === s))); if (!all.includes(name)) name = all.includes('HD') ? 'HD' : all.at(-1) || ''; const [from, to] = one ? span() : [0, 0], long = (f) => (one && to > from ? to - from : f.duration || f.info.duration), was = name;
    list = all.map((s) => { name = s; return { name: s, pixels: one ? `${of(0).width} × ${of(0).height}` : SIZES.find((x) => x[0] === s)[1] ? `up to ${SIZES.find((x) => x[0] === s).slice(1).join(' × ')}` : 'each its own', seconds: files.reduce((n, f, i) => n + (of(i) ? takes(of(i), long(f) * f.info.fps, know.pace) : 0), 0) }; }); name = was; rows.set(list, name); sample.disabled = !name;
    then.textContent = !name ? 'It can’t make pictures larger than Full HD, and these are larger already.' : [can.some((l) => !l.length) && 'Videos larger than Full HD are converted without it.', 'It works in the background. When Beryl is closed, it goes on the next time.', know.missing > 0 && `First, FlashVSR is downloaded, only once: ${bytes(know.missing)}.`].filter(Boolean).join(' ');
  }
  return { fields: [first, second], update(v = shown) { shown = v; show().catch((e) => { then.textContent = errorText(e); }); }, ready: () => show(), of: (n) => { const s = shown && on && name ? of(n) : null; return s ? forJob(s) : undefined; }, get on() { return shown && on; } };
}

/** The picture that is on the screen, drawn again. `before`: a canvas with it as it is; `o`: { path, start, restore, fields, look }. Resolves to { blob, el: the two to compare, note }, or null when it is not wanted after all. */
export function pictureDialog({ time, info, before, ...o }) {
  return new Promise((over) => {
    const sizes = sizesOf(info, o.look); let name = (sizes.find((s) => s.name === 'HD') || sizes.at(-1))?.name, there = true, found = null; const rows = sizeRows((n) => { name = n; }), making = work(), then = h('p', {}), wrong = h('p', { class: 'wrong', role: 'alert' }), go = h('button', { class: 'primary', type: 'button', autofocus: true, disabled: !sizes.length }, 'Draw Picture');
    const d = dialog(h('h1', {}, `Picture at ${clock(time)} with FlashVSR`), h('p', {}, sizes.length ? 'It is drawn again, with details that fit. They are made up, so small writing can come out wrong.' : 'It can’t make pictures larger than Full HD, and this one is larger already.'), h('div', { style: 'margin-top:16px' }, rows.el, then), making.el, wrong, h('div', { class: 'row end' }, h('button', { type: 'button', onclick: () => d.close() }, 'Cancel'), go));
    lada.redraw().then(({ pace, missing }) => { rows.set(sizes.map((s) => ({ name: s.name, pixels: `${s.width} × ${s.height}`, seconds: takes(s, 13, pace) })), name); then.textContent = missing > 0 ? `First, FlashVSR is downloaded, only once: ${bytes(missing)}.` : ''; }, (e) => { wrong.textContent = errorText(e); }); d.addEventListener('close', () => { there = false; if (!found) lada.drawStop(); over(found); });
    go.addEventListener('click', async () => {
      go.disabled = true; wrong.textContent = then.textContent = ''; for (const i of rows.el.querySelectorAll('input')) i.disabled = true; const s = sizes.find((x) => x.name === name); try {
        const png = await making.run('picture', { ...o, redraw: forJob(s) }, 'Drawing'); if (!there) return; const blob = new Blob([png], { type: 'image/png' }), after = await createImageBitmap(blob), { width: W, height: H } = after; found = { blob, el: compared(W, H, [before, 0, 0, before.width, before.height], [after, 0, 0, W, H], ['Before', 'FlashVSR'], 300).el, note: `${W} × ${H}` }; d.close();
      } catch (e) { if (!there) return; wrong.textContent = `It didn’t work: ${errorText(e)}`; go.disabled = false; go.textContent = 'Try Again'; for (const i of rows.el.querySelectorAll('input')) i.disabled = false; }
    });
  });
}
