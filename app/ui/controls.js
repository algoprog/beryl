// SPDX-License-Identifier: AGPL-3.0
// Everything around the picture: seek bar, buttons, comparison, keyboard.
import { $, clamp, clock, h, keyOn, lada, picture, setIcon } from './lib.js';
import { SHAPES } from './own.js';
import { rateText, SPEEDS } from './panel-playback.js';
import { keyOf } from './playlist.js';

const parts = { restore: ['#restoreButton', 'Restore pixelated areas (R)'], upscale: ['#upscaleButton', 'Super-resolution: a sharper picture with as many pixels as your screen has (S)', () => 'Super-resolution: this video already has about as many pixels as your screen'], smooth: ['#smoothButton', '60 fps: smoother movement, with pictures made in between (H)', (fps) => `60 fps: this video already has ${Math.round(fps)} pictures a second`] };
export class Controls {
  /** `tv()`: videos on a TV (tv.js). `list`: the playlist, and `go(1 | -1)` opens the video that comes next in it, or before. `save` keeps settings: { name: value }. `say(text, action, run)`: a short message. */
  constructor(player, subs, { list, go, leave, convert, save, say, small, saver, tv }) {
    Object.assign(this, { player, subs, list, go, leave, convert, save, say, small, saver, tv, place: window /* the one that the picture is in */ }); this.thumbs = new Map(); this.active = false; const click = (id, fn) => $(id).addEventListener('click', fn), v = player.video;
    setIcon($('#leave'), 'left'); setIcon($('#backButton'), 'back'); setIcon($('#forwardButton'), 'forward'); setIcon($('#compareButton'), 'compare'); setIcon($('#originalButton'), 'eye'); setIcon($('#subsButton'), 'subtitles'); setIcon($('#tuneButton'), 'tune'); setIcon($('#listButton'), 'list'); setIcon($('#nextButton'), 'next'); setIcon($('#upNext > i'), 'next'); setIcon($('#convertThis'), 'convert'); setIcon($('#pictureButton'), 'camera');
    click('#leave', leave); click('#nextButton', () => go(1)); click('#upNext', () => go(1)); click('#playButton', () => player.toggle()); click('#backButton', () => player.seek(player.time - 10)); click('#forwardButton', () => player.seek(player.time + 10)); click('#muteButton', () => this.mute()); click('#compareButton', () => this.compare()); click('#originalButton', () => this.original()); click('#convertThis', () => convert()); click('#pictureButton', () => saver().picture()); click('#fullButton', () => lada.fullscreen()); for (const name in parts) click(parts[name][0], () => this.part(name));
    $('#volume').addEventListener('input', (e) => this.level(+e.target.value)); $('#rate').addEventListener('change', (e) => { player.rate = +e.target.value; e.target.blur(); });
    $('#canvas').addEventListener('click', (e) => { if (e.detail === 1) this.clickTimer = setTimeout(() => player.toggle(), 210); }); $('#canvas').addEventListener('dblclick', () => { clearTimeout(this.clickTimer); lada.fullscreen(); });
    this.#seekBar(); this.#divider(); this.#hold(); player.own.addEventListener('change', () => this.layout()); new ResizeObserver(() => this.layout()).observe($('#stage')); player.addEventListener('change', () => this.update()); list.addEventListener('change', () => this.update()); this.wake = this.wake.bind(this); for (const n of ['pointermove', 'pointerdown', 'keydown']) addEventListener(n, this.wake, true);
    let round = 0; const loop = (n) => { if (n !== round || !this.active) return; if (this.away) small().tick(); else this.#position(); subs.tick(); this.place.requestAnimationFrame(() => loop(n)); }; this.run = () => { this.active = true; loop(++round); };
  }

  show() { this.run(); this.layout(); this.update(); this.wake(); }
  hide() { this.active = false; $('#upNext').hidden = true; document.body.classList.remove('calm'); lada.chrome(true); for (const u of this.thumbs.values()) if (u) URL.revokeObjectURL(u); this.thumbs.clear(); if (this.player.split) this.compare(); if (this.player.original) this.original(); }

  // ---- picture ----
  /** The picture is in this window from now on: the small player's, or this one again. */
  enter(w) { this.place = w; this.text = ''; this.run(); this.layout(); this.update(); if (!this.away) this.wake(); }
  /** Whether that is the small player. */
  get away() { return this.place !== window; }
  /** How the picture lies in a window of this size, honouring pixels that are not square: how much larger than the one that fits in, all of it, and what can be seen of it. */
  #fit(W, H) {
    const o = this.player.own.picture, r = this.ratio; let w = W, h = W / r; if (h > H) { h = H; w = H * r; }
    const k = o.fill ? Math.max(W / w, H / h) : o.zoom; w = Math.round(w * k); h = Math.round(h * k); const at = this.#within(o.x, o.y, w, h, W, H), x = Math.round((W - w) / 2 - at.x * w), y = Math.round((H - h) / 2 - at.y * h), left = Math.max(0, x), top = Math.max(0, y); return { k, box: { x, y, w, h }, view: { x: left, y: top, w: Math.min(W, x + w) - left, h: Math.min(H, y + h) - top } };
  }
  /** What can be seen of it in a place of this size, when that is not all: [left, top, width, height] in parts of it. */
  seen(W, H) { const { box: b, view: v } = this.#fit(W, H), part = [(v.x - b.x) / b.w, (v.y - b.y) / b.h, v.w / b.w, v.h / b.h].map((n) => +n.toFixed(4)); return part[2] < 0.998 || part[3] < 0.998 ? part : null; }
  /** Width by height of all of it. */
  get ratio() { const { file: { info }, own: { picture: o } } = this.player, side = (info.rotation + o.turn) % 180, w = info.width * info.sar, h = info.height; return SHAPES[o.shape] || (side ? h / w : w / h); }
  /** Width by height of what can be seen of it in the big window. */
  get shape() { const { view } = this.#fit(innerWidth, innerHeight); return view.w / view.h; }
  layout() {
    const p = this.player, o = p.own.picture, c = p.view.canvas; if (!p.file?.info || !this.active) return; if (this.away) this.small().fit(this.shape); const { k, box, view } = this.#fit(this.place.innerWidth, this.place.innerHeight), { x, y, w, h } = box, { x: left, y: top } = view; Object.assign(this, { zoomed: k, box, view });
    o.seen = this.seen(this.place.innerWidth, this.place.innerHeight); c.classList.toggle('moves', !!o.seen);
    Object.assign(c.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' }); Object.assign(p.video.style, { left: left + 4 + 'px', top: top + 4 + 'px' }); this.subs.layout(view); this.#place();
  }
  /** Which place of the picture is in the middle of the window, so that it has no gap at its sides that it need not have. */
  #within(x, y, w, h, W = this.place.innerWidth, H = this.place.innerHeight) { const most = (size, room) => Math.max(0, (size - room) / 2 / size); return { x: clamp(x, -most(w, W), most(w, W)), y: clamp(y, -most(h, H), most(h, H)) }; }
  /** Moves what is seen of a larger picture, by as many points in the window. */
  move(dx, dy) { const { box: b, player: { own } } = this; own.set('picture', this.#within(own.picture.x - dx / b.w, own.picture.y - dy / b.h, b.w, b.h)); }
  /** Makes the picture `to` times as large as the one that fits in. What is at (px, py) in the window stays there. */
  zoom(to, px = this.place.innerWidth / 2, py = this.place.innerHeight / 2) {
    const { box: b, player: { own }, place: { innerWidth, innerHeight } } = this; if (!b || !this.player.file?.info) return; to = clamp(Math.round(to * 100) / 100, 1, 4); const k = to / this.zoomed, w = b.w * k, h = b.h * k, x = px - (px - b.x) * k, y = py - (py - b.y) * k; own.set('picture', { zoom: to, fill: false, ...this.#within(((innerWidth - w) / 2 - x) / w, ((innerHeight - h) / 2 - y) / h, w, h) });
  }
  /** Turns what is seen by `by` degrees, clockwise. */
  spin(by) { const { own } = this.player, { turn, mirror, x, y } = own.picture, right = by === 90; own.set('picture', { turn: (turn + (mirror ? -by : by) + 360) % 360 /* it is mirrored after it is turned */, x: right ? -y : y, y: right ? x : -x }); }
  flip() { const { own } = this.player; own.set('picture', { mirror: !own.picture.mirror, x: -own.picture.x }); }
  /** A larger picture is moved with the mouse or two fingers, and made larger with a pinch. */
  #hold() {
    const c = $('#canvas'), stage = $('#stage'); let from = null, moved = false; c.addEventListener('pointerdown', (e) => { moved = false; if (e.button || !c.classList.contains('moves')) return; from = [e.clientX, e.clientY]; c.setPointerCapture(e.pointerId); });
    c.addEventListener('pointermove', (e) => { if (!from) return; const dx = e.clientX - from[0], dy = e.clientY - from[1]; if (!moved && Math.hypot(dx, dy) < 5) return; moved = true; c.classList.add('held'); from = [e.clientX, e.clientY]; this.move(dx, dy); }); c.addEventListener('lostpointercapture', () => { from = null; c.classList.remove('held'); });
    c.addEventListener('click', (e) => { if (moved) { moved = false; e.stopImmediatePropagation(); } }, true); // it was moved, not clicked
    stage.addEventListener('wheel', (e) => { if (!this.box || !this.player.file?.info) return; const line = e.deltaMode ? 16 : 1; if (e.ctrlKey) { e.preventDefault(); this.zoom(this.zoomed * Math.exp(-clamp(e.deltaY * line, -40, 40) / 100), e.clientX, e.clientY); } else if (c.classList.contains('moves')) this.move(-e.deltaX * line, -e.deltaY * line); }, { passive: false });
  }
  /** Switches a part on or off, for this video and those after it. */
  part(name) { const { without } = this.player.engine; if (without) { this.say(without); return; } const on = { [name]: !this.player.wants[name] }; this.player.want(on); this.save(on); this.update(); }
  /** Whether a TV shows the video. Then it says that this can't be done. */
  #elsewhere() { const { tv } = this.player; if (tv) this.say('Not while the video is on a TV'); return !!tv; }
  /** Whether there is a difference to look at. */
  get differs() { const { file, plan, view } = this.player; return !file?.info || plan.restore || plan.upscale || plan.smooth || !!plan.clean || !!view.tone; }
  compare(on = !this.player.split) { if (on && (!this.differs || this.away || this.#elsewhere())) return; const b = this.box; this.player.split = !on ? 0 : b ? clamp((innerWidth / 2 - b.x) / b.w, 0.002, 1) : 0.5; if (on && this.player.original) this.original(); $('#compareButton').setAttribute('aria-pressed', on); for (const id of ['#split', '#sideA', '#sideB']) $(id).hidden = !on; this.#place(); }
  original() { if (!this.player.original && (!this.differs || this.#elsewhere())) return; this.player.original = !this.player.original; if (this.player.original && this.player.split) this.compare(false); $('#originalButton').setAttribute('aria-pressed', this.player.original); }
  #place() {
    const b = this.box, v = this.view; let s = this.player.split; if (!b || !s) return; const in_ = clamp(s, (v.x - b.x) / b.w + 0.002, (v.x + v.w - b.x) / b.w); if (in_ !== s) s = this.player.split = in_; const x = b.x + b.w * s, top = v.y + 60; Object.assign($('#split').style, { left: x + 'px', top: v.y + 'px', height: v.h + 'px' }); $('#split').setAttribute('aria-valuenow', Math.round(s * 100));
    Object.assign($('#sideA').style, { right: innerWidth - x + 14 + 'px', top: top + 'px', visibility: x - v.x > 90 ? '' : 'hidden' }); Object.assign($('#sideB').style, { left: x + 14 + 'px', top: top + 'px', visibility: v.x + v.w - x > 90 ? '' : 'hidden' });
  }
  #divider() {
    const s = $('#split'), move = (e) => { this.player.split = clamp((e.clientX - this.box.x) / this.box.w, 0.002, 1); this.#place(); }; s.addEventListener('pointerdown', (e) => { s.setPointerCapture(e.pointerId); s.onpointermove = move; }); s.addEventListener('lostpointercapture', () => { s.onpointermove = null; });
    s.addEventListener('keydown', (e) => { const d = { ArrowLeft: -0.02, ArrowRight: 0.02 }[e.key]; if (!d) return; e.preventDefault(); e.stopPropagation(); this.player.split = clamp(this.player.split + d, 0.002, 1); this.#place(); });
  }

  // ---- seek bar ----
  #seekBar() {
    const bar = $('#seek'), tip = $('#seek .tip'), p = this.player, at = (e) => { const r = bar.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
    const hint = (e) => { const r = bar.getBoundingClientRect(), k = at(e), t = k * p.duration, half = 116; tip.hidden = !p.duration; tip.style.left = clamp(k * r.width, Math.min(half, r.width / 2), Math.max(r.width - half, r.width / 2)) + 'px'; tip.lastElementChild.textContent = clock(t, p.duration >= 3600); const c = p.chapters.findLast((x) => x.time <= t), name = $('em', tip); name.hidden = !c; name.textContent = c?.title || ''; this.#preview(t); };
    this.drags(bar, hint); bar.addEventListener('pointerleave', () => { if (!bar.classList.contains('drag')) tip.hidden = true; }); bar.addEventListener('lostpointercapture', () => { tip.hidden = true; });
    p.video.addEventListener('seeked', () => { if (this.target != null) { const t = this.target; this.target = null; p.seek(t, false); } });
  }
  /** The video goes where this bar is held. `hint(event)`: called when the mouse moves over it. */
  drags(bar, hint = () => {}) {
    const p = this.player, at = (e) => { const r = bar.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); }; let resting = 0;
    bar.addEventListener('pointerdown', (e) => { if (e.button || !p.duration) return; bar.setPointerCapture(e.pointerId); bar.classList.add('drag'); p.seek(at(e) * p.duration, false); });
    bar.addEventListener('pointermove', (e) => { hint(e); if (!bar.classList.contains('drag')) return; const t = at(e) * p.duration; clearTimeout(resting); resting = setTimeout(() => { if (this.target != null) { const to = this.target; this.target = null; p.seek(to, false); } p.aim(); }, 220); if (!p.video.seeking) p.seek(t, false); else this.target = t; });
    const drop = (e) => { if (!bar.classList.contains('drag')) return; clearTimeout(resting); bar.classList.remove('drag'); this.target = null; p.seek(at(e) * p.duration); }; bar.addEventListener('pointerup', drop); bar.addEventListener('pointercancel', drop);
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
    if (this.active) this.sleep = setTimeout(() => { if (!this.active || !this.player.playing || this.player.waiting || this.player.tv || $('dialog[open], #tour') || !$('#queue').hidden || !$('#panel').hidden || !$('#tvs').hidden || $('#controls:hover, #top:hover, .drag') || document.activeElement?.matches('#controls select')) return this.wake(); document.body.classList.add('calm'); lada.chrome(false); }, 2600);
  }
  #position() {
    const p = this.player, d = p.duration || 1e-6, t = p.duration ? this.target ?? p.time : 0, k = clamp(t / d, 0, 1) * 100, [a, b] = p.file?.info ? p.ready.map((x) => clamp(x / d, 0, 1) * 100) : [0, 0]; $('.played').style.width = k + '%'; $('.knob').style.left = k + '%'; $('.restored').style.left = a + '%'; $('.restored').style.width = Math.max(0, b - a) + '%';
    const part = p.part, band = $('#seek .loop'); band.hidden = !part; if (part) { band.style.left = `${part.from / d * 100}%`; band.style.width = `${(Number.isFinite(part.to) ? Math.min(part.to, d) - part.from : 0) / d * 100}%`; }
    const text = clock(t, d >= 3600); if (this.text !== text) { this.text = text; const s = $('#seek'); $('#time span').textContent = text; $('#time em').textContent = ` / ${clock(d)}`; s.setAttribute('aria-valuemax', Math.round(d)); s.setAttribute('aria-valuenow', Math.round(t)); s.setAttribute('aria-valuetext', `${text} of ${clock(d)}`); }
  }
  /** Of this window, or of the TV: { level, muted }. `level` is null when only the TV's own remote can change it. How much louder this one video is than in its file is another thing on a TV: only the panel changes that. */
  get sound() { const { video: v, tv } = this.player; return tv ? tv.volume : { level: v.volume, muted: v.muted }; }
  #hear(change) { const { video: v, tv } = this.player; if (tv) { tv.loud(change); return; } if (change.level !== undefined) v.volume = change.level; v.muted = change.muted; }
  #theirs() { this.say('Use the remote of the TV for that'); }
  /** As loud as this, 0 to 1: from the slider here or on a phone. */
  level(to) { if (this.player.tv) this.#hear({ level: to, muted: false }); else this.loud(to); }
  mute() { const { level, muted } = this.sound; if (level === null) this.#theirs(); else this.#hear({ muted: !muted, ...(muted && !level && { level: this.player.tv ? 0.1 : 0.5 }) }); }
  /** 1 is as loud as in the file. More than that, up to 4, is for this video only. */
  get volume() { const { own, tv } = this.player, { level, muted } = this.sound; return tv ? own.sound.boost : muted ? 0 : level * own.sound.boost; }
  loud(to) { const { own, tv } = this.player, boost = clamp(Math.round(to * 100) / 100, 1, 4); if (!tv) this.#hear({ level: clamp(to, 0, 1), muted: false }); if (boost !== own.sound.boost) own.set('sound', { boost }); }
  /** One step louder or quieter. Whoever holds the key stops at 100%: it goes on only when it is pressed anew. */
  louder(n, held) { const { tv } = this.player; if (tv) { const { level } = this.sound; if (level === null) this.#theirs(); else this.#hear({ level: clamp(level + n * 0.05, 0, 1), muted: false }); return; } const v = this.volume; if (n > 0 && held && v >= 0.999) return; const to = n > 0 ? v >= 0.999 ? Math.min(4, v + 0.1) : Math.min(1, v + 0.05) : v > 1.001 ? Math.max(1, v - 0.1) : v - 0.05; this.loud(to); if (Math.max(v, to) > 1.001) this.say(`Volume ${Math.round(this.volume * 100)}%`); }
  update() {
    const p = this.player, e = p.engine; if (!this.active) return; if (this.shownFile !== p.file) { this.shownFile = p.file; this.text = ''; this.layout(); const c = $('#convertThis'); c.title = p.file?.web ? 'Download this video' : 'Convert this video'; c.setAttribute('aria-label', c.title); $('.marks').replaceChildren(...p.chapters.filter((x) => x.time > 0.5).map((x) => h('i', { style: `left:${x.time / p.duration * 100}%` }))); }
    const next = p.file && this.list.next, over = !!next && p.ended && !p.playing && !p.error, n = $('#nextButton'), up = $('#upNext'); n.disabled = !next; n.title = next ? `Next: ${next.name} (N)` : 'There is no next video'; n.setAttribute('aria-label', 'Next video'); n.classList.toggle('hot', over); up.hidden = !over;
    if (over && up.dataset.key !== keyOf(next)) { const key = up.dataset.key = keyOf(next), img = $('img', up); $('b', up).textContent = next.name; img.hidden = true; picture(next.path, Math.min(20, (next.duration || 0) * 0.1), next.picture).then((u) => { if (up.dataset.key === key) { img.src = u; img.hidden = false; } }, () => {}); }
    const rate = $('#rate'); if (+rate.value !== p.rate) { rate.replaceChildren(...[...new Set([...SPEEDS, p.rate])].sort((x, y) => x - y).map((x) => h('option', { value: String(x) }, rateText(x)))); rate.value = String(p.rate); }
    const b = $('#playButton'), ended = p.ended && !p.playing; setIcon(b, p.playing ? 'pause' : ended ? 'again' : 'play'); b.title = p.playing ? 'Pause (Space)' : 'Play (Space)'; b.setAttribute('aria-label', p.playing ? 'Pause' : 'Play');
    const { level, muted } = this.sound, quiet = muted || level === 0, m = $('#muteButton'); setIcon(m, quiet ? 'muted' : 'volume'); m.title = quiet ? 'Unmute (M)' : 'Mute (M)'; m.setAttribute('aria-label', quiet ? 'Unmute' : 'Mute'); const vol = $('#volume'), more = $('#loud'); vol.value = quiet ? 0 : level ?? 1; vol.hidden = level === null; vol.style.setProperty('--at', vol.value * 100 + '%'); more.hidden = quiet || p.own.sound.boost === 1; more.textContent = `${Math.round(this.volume * 100)}%`;
    const big = $('#fullButton'), on = document.body.classList.contains('full'); setIcon(big, on ? 'window' : 'full'); big.title = on ? 'Leave full screen (F)' : 'Full screen (F)'; big.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
    const i = p.file?.info, same = !this.differs; for (const name in parts) { const [id, title, why] = parts[name], idle = e.without || (i && why && !(i.can[name] && !(name === 'smooth' && p.halves)) && why(p.fps)), x = $(id); x.setAttribute('aria-pressed', p.wants[name] && !e.without); x.classList.toggle('idle', !!idle); x.title = idle || title; } $('#sideB').textContent = p.finished ? 'Enhanced' : p.plan?.restore ? 'Restored' : 'Adjusted';
    if (same && p.split) this.compare(false); if (same && p.original) this.original(); $('#compareButton').disabled = $('#originalButton').disabled = same;
    const s = $('#status'), r = p.range, speed = p.speed && `${p.speed >= 9.95 ? Math.round(p.speed) : p.speed.toFixed(1)}× real time`; s.classList.toggle('bad', e.phase === 'failed' || p.unrestored || !!p.broken); const idle = !p.finished && r && !p.found && (r.done || r.to - r.from > 5), at = !p.original && !idle && (p.finished || r) && speed;
    const said = p.error || p.tv ? [] : e.phase === 'failed' ? ['Playing the original: ' + e.error] : e.phase === 'loading' ? [`Preparing the models ${Math.round((e.done || 0) * 100)}%`] : p.unrestored ? [p.notice] : p.broken ? [p.broken] : p.original ? ['Showing the original'] : idle ? ['No pixelation found here so far'] : at ? [h('span', {}, p.finished ? 'Enhancing at ' : 'Restoring at '), at] : [], all = said.map((x) => x.textContent ?? x).join(''); if (s.title !== all) { s.title = all; s.replaceChildren(...said); }
    const wait = !p.error && !p.tv && (p.loading || p.held); if (wait && !this.waitTimer) this.waitTimer = setTimeout(() => { $('#busy').hidden = false; }, p.loading ? 120 : 350); if (!wait) { clearTimeout(this.waitTimer); this.waitTimer = null; $('#busy').hidden = true; }
    $('#busy span').textContent = e.phase === 'loading' ? `Preparing the models, ${Math.round((e.done || 0) * 100)}%` : p.loading ? 'Opening…' : p.still ? 'Loading…' : p.finished ? 'Enhancing…' : p.wants.restore && p.stock > 0.5 ? 'Restoring…' : 'Loading…'; const bad = $('#problem'); bad.hidden = !p.error; $('#controls').hidden = !!p.error; if (p.error && bad.dataset.text !== p.error) bad.replaceChildren(h('strong', {}, "This video can't be played"), h('span', {}, p.error), h('div', { class: 'row' }, p.again ? h('button', { onclick: () => p.again() }, 'Try Again') : null, next ? h('button', { onclick: () => this.go(1) }, 'Next Video') : null)); bad.dataset.text = p.error;
    const awake = p.playing && !p.waiting && !p.tv; if (this.awake !== awake) { this.awake = awake; lada.playing(awake); }
  }

  /** Subtitles `by` seconds later. */
  shift(by) { if (!this.subs.main) return; this.subs.shift(by); this.say(`Subtitles ${this.subs.timing}`); }
  key(e) {
    const p = this.player, k = keyOn(e), act = { ' ': () => p.toggle(), k: () => p.toggle(), ArrowLeft: () => p.seek(p.time - 5), ArrowRight: () => p.seek(p.time + 5), j: () => p.seek(p.time - 10), l: () => p.seek(p.time + 10), ArrowUp: () => this.louder(1, e.repeat), ArrowDown: () => this.louder(-1), m: () => this.mute(), f: () => { this.small().back(); lada.fullscreen(); }, i: () => this.small().toggle(), t: () => { this.small().back(); this.tv().toggle(); }, g: () => this.saver().picture(), c: () => this.compare(), o: () => this.original(), r: () => this.part('restore'), s: () => this.part('upscale'), h: () => this.part('smooth'), v: () => this.subs.toggle(), z: () => this.shift(-0.1), x: () => this.shift(0.1), n: () => this.go(1), p: () => this.go(-1), a: () => this.mark('from'), b: () => this.mark('to'), '<': () => this.pace(-1), '>': () => this.pace(1), PageUp: () => this.turn(-1), PageDown: () => this.turn(1), ',': () => this.#elsewhere() || p.step(-1), '.': () => this.#elsewhere() || p.step(1), Home: () => p.seek(0), End: () => p.seek(p.duration) }[k.length === 1 ? k.toLowerCase() : k];
    if (act) act(); else if (/^[0-9]$/.test(k)) p.seek(p.duration * k / 10); else if (k === 'Escape') { if (this.away) this.small().back(); else if (document.body.classList.contains('full')) lada.fullscreen(false); else this.leave(); } else return false; return true;
  }
}
