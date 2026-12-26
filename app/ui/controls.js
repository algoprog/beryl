// SPDX-License-Identifier: AGPL-3.0
// Everything around the picture: seek bar, buttons, comparison, keyboard.
import { $, clamp, clock, h, lada, picture, setIcon } from './lib.js';
import { rateText, SPEEDS } from './panel-playback.js';
import { keyOf } from './playlist.js';

const parts = { restore: ['#restoreButton', 'Restore pixelated areas (R)'], upscale: ['#upscaleButton', 'Super-resolution: a sharper picture with as many pixels as your screen has (S)', () => 'Super-resolution: this video already has about as many pixels as your screen'], smooth: ['#smoothButton', '60 fps: smoother movement, with pictures made in between (H)', (i) => `60 fps: this video already has ${Math.round(i.fps)} pictures a second`] };
export class Controls {
  /** `list`: the playlist, and `go(1 | -1)` opens the video that comes next in it, or before. `save` keeps settings: { name: value }. `say(text, action, run)`: a short message. */
  constructor(player, subs, { list, go, leave, convert, save, say }) {
    Object.assign(this, { player, subs, list, go, leave, convert, save, say }); this.thumbs = new Map(); this.active = false; const click = (id, fn) => $(id).addEventListener('click', fn), v = player.video;
    setIcon($('#leave'), 'left'); setIcon($('#backButton'), 'back'); setIcon($('#forwardButton'), 'forward'); setIcon($('#compareButton'), 'compare'); setIcon($('#originalButton'), 'eye'); setIcon($('#subsButton'), 'subtitles'); setIcon($('#tuneButton'), 'tune'); setIcon($('#listButton'), 'list'); setIcon($('#nextButton'), 'next'); setIcon($('#upNext > i'), 'next'); setIcon($('#convertThis'), 'convert');
    click('#leave', leave); click('#nextButton', () => go(1)); click('#upNext', () => go(1)); click('#playButton', () => player.toggle()); click('#backButton', () => player.seek(player.time - 10)); click('#forwardButton', () => player.seek(player.time + 10)); click('#muteButton', () => this.mute()); click('#compareButton', () => this.compare()); click('#originalButton', () => this.original()); click('#convertThis', () => convert()); click('#fullButton', () => lada.fullscreen()); for (const name in parts) click(parts[name][0], () => this.part(name));
    $('#volume').addEventListener('input', (e) => { v.volume = +e.target.value; v.muted = false; }); $('#rate').addEventListener('change', (e) => { player.rate = +e.target.value; e.target.blur(); });
    $('#canvas').addEventListener('click', (e) => { if (e.detail === 1) this.clickTimer = setTimeout(() => player.toggle(), 210); }); $('#canvas').addEventListener('dblclick', () => { clearTimeout(this.clickTimer); lada.fullscreen(); });
    this.#seekBar(); this.#divider(); new ResizeObserver(() => this.layout()).observe($('#stage')); player.addEventListener('change', () => this.update()); list.addEventListener('change', () => this.update()); this.wake = this.wake.bind(this); for (const n of ['pointermove', 'pointerdown', 'keydown']) addEventListener(n, this.wake, true);
    const loop = () => { if (this.active) { this.#position(); subs.tick(); requestAnimationFrame(loop); } else this.looping = false; }; this.run = () => { this.active = true; if (!this.looping) { this.looping = true; loop(); } };
  }

  show() { this.run(); this.layout(); this.update(); this.wake(); }
  hide() { this.active = false; $('#upNext').hidden = true; document.body.classList.remove('calm'); lada.chrome(true); for (const u of this.thumbs.values()) if (u) URL.revokeObjectURL(u); this.thumbs.clear(); if (this.player.split) this.compare(); if (this.player.original) this.original(); }

  // ---- picture ----
  /** Fits the picture into the window, honouring pixels that are not square. */
  layout() {
    const info = this.player.file?.info, c = $('#canvas'); if (!info || !this.active) return; const W = innerWidth, H = innerHeight, side = info.rotation % 180, w0 = info.width * info.sar, h0 = info.height, r = side ? h0 / w0 : w0 / h0; let w = W, h = W / r; if (h > H) { h = H; w = H * r; } w = Math.round(w); h = Math.round(h);
    this.box = { x: Math.round((W - w) / 2), y: Math.round((H - h) / 2), w, h }; Object.assign(c.style, { left: this.box.x + 'px', top: this.box.y + 'px', width: w + 'px', height: h + 'px' }); Object.assign(this.player.video.style, { left: this.box.x + 4 + 'px', top: this.box.y + 4 + 'px' }); this.subs.layout(this.box); this.#place();
  }
  /** Switches a part on or off, for this video and those after it. */
  part(name) { const { without } = this.player.engine; if (without) { this.say(without); return; } const on = { [name]: !this.player.wants[name] }; this.player.want(on); this.save(on); this.update(); }
  /** Whether there is a difference to look at. */
  get differs() { const { file, plan } = this.player; return !file?.info || plan.restore || plan.upscale || plan.smooth; }
  compare(on = !this.player.split) { if (on && !this.differs) return; this.player.split = on ? 0.5 : 0; if (on && this.player.original) this.original(); $('#compareButton').setAttribute('aria-pressed', on); for (const id of ['#split', '#sideA', '#sideB']) $(id).hidden = !on; this.#place(); }
  original() { if (!this.player.original && !this.differs) return; this.player.original = !this.player.original; if (this.player.original && this.player.split) this.compare(false); $('#originalButton').setAttribute('aria-pressed', this.player.original); }
  #place() {
    const b = this.box, s = this.player.split; if (!b || !s) return; const x = b.x + b.w * s, top = Math.max(b.y, 0) + 60; Object.assign($('#split').style, { left: x + 'px', top: b.y + 'px', height: b.h + 'px' }); $('#split').setAttribute('aria-valuenow', Math.round(s * 100));
    Object.assign($('#sideA').style, { right: innerWidth - x + 14 + 'px', top: top + 'px', visibility: x - b.x > 90 ? '' : 'hidden' }); Object.assign($('#sideB').style, { left: x + 14 + 'px', top: top + 'px', visibility: b.x + b.w - x > 90 ? '' : 'hidden' });
  }
  #divider() {
    const s = $('#split'), move = (e) => { this.player.split = clamp((e.clientX - this.box.x) / this.box.w, 0.002, 1); this.#place(); }; s.addEventListener('pointerdown', (e) => { s.setPointerCapture(e.pointerId); s.onpointermove = move; }); s.addEventListener('lostpointercapture', () => { s.onpointermove = null; });
    s.addEventListener('keydown', (e) => { const d = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key]; if (!d) return; e.preventDefault(); e.stopPropagation(); this.player.split = clamp(this.player.split + d, 0.002, 1); this.#place(); });
  }

  // ---- seek bar ----
  #seekBar() {
    const bar = $('#seek'), tip = $('#seek .tip'), p = this.player, at = (e) => { const r = bar.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); }; let resting = 0;
    const hint = (e) => { const r = bar.getBoundingClientRect(), k = at(e), t = k * p.duration, half = 116; tip.hidden = !p.duration; tip.style.left = clamp(k * r.width, Math.min(half, r.width / 2), Math.max(r.width - half, r.width / 2)) + 'px'; tip.lastElementChild.textContent = clock(t, p.duration >= 3600); const c = p.chapters.findLast((x) => x.time <= t), name = $('em', tip); name.hidden = !c; name.textContent = c?.title || ''; this.#preview(t); };
    bar.addEventListener('pointerdown', (e) => { if (e.button || !p.duration) return; bar.setPointerCapture(e.pointerId); bar.classList.add('drag'); p.seek(at(e) * p.duration, false); });
    bar.addEventListener('pointermove', (e) => { hint(e); if (!bar.classList.contains('drag')) return; const t = at(e) * p.duration; clearTimeout(resting); resting = setTimeout(() => { if (this.target != null) { const to = this.target; this.target = null; p.seek(to, false); } p.aim(); }, 220); if (!p.video.seeking) p.seek(t, false); else this.target = t; });
    const drop = (e) => { if (!bar.classList.contains('drag')) return; clearTimeout(resting); bar.classList.remove('drag'); this.target = null; p.seek(at(e) * p.duration); }; bar.addEventListener('pointerup', drop); bar.addEventListener('pointercancel', drop); bar.addEventListener('pointerleave', () => { if (!bar.classList.contains('drag')) tip.hidden = true; }); bar.addEventListener('lostpointercapture', () => { tip.hidden = true; });
    p.video.addEventListener('seeked', () => { if (this.target != null && bar.classList.contains('drag')) { const t = this.target; this.target = null; p.seek(t, false); } });
  }
  /** A small picture of the hovered moment; one request at a time, the newest wins. */
  async #preview(t) {
    const img = $('#seek .tip img'), p = this.player, path = p.file?.path; if (!p.file?.info) return; const step = Math.max(1, p.duration / 400), k = Math.round(t / step); this.wanted = k; if (this.thumbs.has(k)) { const u = this.thumbs.get(k); if (u) { img.src = u; img.hidden = false; } return; } if (this.fetching) return; this.fetching = true;
    while (this.wanted !== null && !this.thumbs.has(this.wanted) && this.active && p.file?.path === path) {
      const n = this.wanted; let url = ''; try { url = URL.createObjectURL(new Blob([await lada.thumb(path, n * step + p.offset, 220)], { type: 'image/jpeg' })); } catch { /* no picture there */ } if (p.file?.path !== path) { if (url) URL.revokeObjectURL(url); break; }
      this.thumbs.set(n, url); if (url && Math.abs(this.wanted - n) < 12) { img.src = url; img.hidden = false; }
    } this.fetching = false;
  }

  // ---- parts of a video ----
  /** Where the part that repeats begins ("from") and ends ("to"). "": there is none any more. */
  mark(which) {
    const p = this.player, t = p.time, was = p.part; if (!p.file?.info || p.error) return; if (!which) { p.loop(null); return; } const all = () => p.loop(null), at = (s) => clock(s, p.duration >= 3600);
    if (which === 'from') p.loop({ from: t, to: was?.to > t + 0.2 ? was.to : Infinity }); else if (t > 0.2) p.loop({ from: was && was.from < t - 0.2 ? was.from : 0, to: t }); else return;
    if ($('#panel').hidden) this.say(Number.isFinite(p.part.to) ? `Repeating ${at(p.part.from)} to ${at(p.part.to)}` : `The part to repeat starts at ${at(p.part.from)}. Press B where it ends.`, 'Stop', all);
  }
  /** To the next chapter, or back. */
  turn(n) { const c = this.player.turn(n); if (c) this.say(c.title); }
  /** One step faster or slower. */
  pace(n) { const p = this.player, l = n > 0 ? SPEEDS : [...SPEEDS].reverse(), to = l.find((x) => (x - p.rate) * n > 0.001); if (to) p.rate = to; this.say(`Speed ${rateText(p.rate)}`); }

  // ---- state ----
  wake(e) {
    if (e?.type === 'pointermove' && !e.movementX && !e.movementY) return; clearTimeout(this.sleep); if (document.body.classList.contains('calm')) { document.body.classList.remove('calm'); lada.chrome(true); }
    if (this.active) this.sleep = setTimeout(() => { if (!this.active || !this.player.playing || this.player.waiting || $('dialog[open], #tour') || !$('#queue').hidden || !$('#panel').hidden || $('#controls:hover, #top:hover, .drag') || document.activeElement?.matches('#controls select')) return this.wake(); document.body.classList.add('calm'); lada.chrome(false); }, 2600);
  }
  #position() {
    const p = this.player, d = p.duration || 1e-6, t = p.duration ? this.target ?? p.time : 0, k = clamp(t / d, 0, 1) * 100, [a, b] = p.file?.info ? p.ready.map((x) => clamp(x / d, 0, 1) * 100) : [0, 0]; $('.played').style.width = k + '%'; $('.knob').style.left = k + '%'; $('.restored').style.left = a + '%'; $('.restored').style.width = Math.max(0, b - a) + '%';
    const part = p.part, band = $('#seek .loop'); band.hidden = !part; if (part) { band.style.left = `${part.from / d * 100}%`; band.style.width = `${(Number.isFinite(part.to) ? Math.min(part.to, d) - part.from : 0) / d * 100}%`; }
    const text = clock(t, d >= 3600); if (this.text !== text) { this.text = text; const s = $('#seek'); $('#time span').textContent = text; $('#time em').textContent = ` / ${clock(d)}`; s.setAttribute('aria-valuemax', Math.round(d)); s.setAttribute('aria-valuenow', Math.round(t)); s.setAttribute('aria-valuetext', `${text} of ${clock(d)}`); }
  }
  mute() { const v = this.player.video; v.muted = !v.muted; if (!v.muted && !v.volume) v.volume = 0.5; }
  update() {
    const p = this.player, v = p.video, e = p.engine; if (!this.active) return; if (this.shownFile !== p.file) { this.shownFile = p.file; this.text = ''; this.layout(); const c = $('#convertThis'); c.title = p.file?.web ? 'Download this video' : 'Convert this video'; c.setAttribute('aria-label', c.title); $('.marks').replaceChildren(...p.chapters.filter((x) => x.time > 0.5).map((x) => h('i', { style: `left:${x.time / p.duration * 100}%` }))); }
    const next = p.file && this.list.next, over = !!next && v.ended && !p.playing && !p.error, n = $('#nextButton'), up = $('#upNext'); n.disabled = !next; n.title = next ? `Next: ${next.name} (N)` : 'There is no next video'; n.setAttribute('aria-label', 'Next video'); n.classList.toggle('hot', over); up.hidden = !over;
    if (over && up.dataset.key !== keyOf(next)) { const key = up.dataset.key = keyOf(next), img = $('img', up); $('b', up).textContent = next.name; img.hidden = true; picture(next.path, Math.min(20, (next.duration || 0) * 0.1), next.picture).then((u) => { if (up.dataset.key === key) { img.src = u; img.hidden = false; } }, () => {}); }
    const rate = $('#rate'); if (+rate.value !== p.rate) { rate.replaceChildren(...[...new Set([...SPEEDS, p.rate])].sort((x, y) => x - y).map((x) => h('option', { value: String(x) }, rateText(x)))); rate.value = String(p.rate); }
    const b = $('#playButton'), ended = v.ended && !p.playing; setIcon(b, p.playing ? 'pause' : ended ? 'again' : 'play'); b.title = p.playing ? 'Pause (Space)' : 'Play (Space)'; b.setAttribute('aria-label', p.playing ? 'Pause' : 'Play');
    const quiet = v.muted || !v.volume, m = $('#muteButton'); setIcon(m, quiet ? 'muted' : 'volume'); m.title = quiet ? 'Unmute (M)' : 'Mute (M)'; m.setAttribute('aria-label', quiet ? 'Unmute' : 'Mute'); const vol = $('#volume'); vol.value = quiet ? 0 : v.volume; vol.style.setProperty('--at', vol.value * 100 + '%');
    const big = $('#fullButton'), on = document.body.classList.contains('full'); setIcon(big, on ? 'window' : 'full'); big.title = on ? 'Leave full screen (F)' : 'Full screen (F)'; big.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
    const i = p.file?.info, same = !this.differs; for (const name in parts) { const [id, title, why] = parts[name], idle = e.without || (i && why && !i.can[name] && why(i)), x = $(id); x.setAttribute('aria-pressed', p.wants[name] && !e.without); x.classList.toggle('idle', !!idle); x.title = idle || title; } $('#sideB').textContent = p.finished ? 'Enhanced' : 'Restored';
    if (same && p.split) this.compare(false); if (same && p.original) this.original(); $('#compareButton').disabled = $('#originalButton').disabled = same;
    const s = $('#status'), r = p.range, speed = p.speed && `${p.speed >= 9.95 ? Math.round(p.speed) : p.speed.toFixed(1)}× real time`; s.classList.toggle('bad', e.phase === 'failed' || p.unrestored || !!p.broken); s.title = e.phase === 'failed' ? e.error : p.broken || '';
    s.textContent = p.error ? '' : e.phase === 'failed' ? 'Playing the original: ' + e.error : e.phase === 'loading' ? `Preparing the models ${Math.round((e.done || 0) * 100)}%` : p.unrestored ? p.notice : p.broken || (p.original ? 'Showing the original' : p.finished ? speed && `Enhancing at ${speed}` : r && !p.found && (r.done || r.to - r.from > 5) ? 'No pixelation found here so far' : r && speed && `Restoring at ${speed}`) || '';
    const wait = !p.error && (p.loading || (p.playing && p.waiting)); if (wait && !this.waitTimer) this.waitTimer = setTimeout(() => { $('#busy').hidden = false; }, p.loading ? 120 : 350); if (!wait) { clearTimeout(this.waitTimer); this.waitTimer = null; $('#busy').hidden = true; }
    $('#busy span').textContent = e.phase === 'loading' ? `Preparing the models, ${Math.round((e.done || 0) * 100)}%` : p.loading ? 'Opening…' : p.finished ? 'Enhancing…' : p.wants.restore && p.stock > 0.5 ? 'Restoring…' : 'Loading…'; const bad = $('#problem'); bad.hidden = !p.error; $('#controls').hidden = !!p.error; if (p.error && bad.dataset.text !== p.error) bad.replaceChildren(h('strong', {}, "This video can't be played"), h('span', {}, p.error), h('div', { class: 'row' }, p.again ? h('button', { onclick: () => p.again() }, 'Try Again') : null, next ? h('button', { onclick: () => this.go(1) }, 'Next Video') : null)); bad.dataset.text = p.error;
    if (this.awake !== (p.playing && !p.waiting)) { this.awake = p.playing && !p.waiting; lada.playing(this.awake); }
  }

  /** Subtitles `by` seconds later. */
  shift(by) { if (!this.subs.main) return; this.subs.shift(by); this.say(`Subtitles ${this.subs.timing}`); }
  key(e) {
    const p = this.player, v = p.video, k = e.key; const act = { ' ': () => p.toggle(), k: () => p.toggle(), ArrowLeft: () => p.seek(p.time - 5), ArrowRight: () => p.seek(p.time + 5), j: () => p.seek(p.time - 10), l: () => p.seek(p.time + 10), ArrowUp: () => { v.volume = clamp(v.volume + 0.05, 0, 1); v.muted = false; }, ArrowDown: () => { v.volume = clamp(v.volume - 0.05, 0, 1); }, m: () => this.mute(), f: () => lada.fullscreen(), c: () => this.compare(), o: () => this.original(), r: () => this.part('restore'), s: () => this.part('upscale'), h: () => this.part('smooth'), v: () => this.subs.toggle(), z: () => this.shift(-0.1), x: () => this.shift(0.1), n: () => this.go(1), p: () => this.go(-1), a: () => this.mark('from'), b: () => this.mark('to'), '<': () => this.pace(-1), '>': () => this.pace(1), PageUp: () => this.turn(-1), PageDown: () => this.turn(1), ',': () => p.step(-1), '.': () => p.step(1), Home: () => p.seek(0), End: () => p.seek(p.duration) }[k.length === 1 ? k.toLowerCase() : k];
    if (act) act(); else if (/^[0-9]$/.test(k)) p.seek(p.duration * k / 10); else if (k === 'Escape') { if (document.body.classList.contains('full')) lada.fullscreen(false); else this.leave(); } else return false; return true;
  }
}
