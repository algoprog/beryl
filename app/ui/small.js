// SPDX-License-Identifier: AGPL-3.0
// The small player: the picture and its subtitles in a small window in front of everything else (main/small.js), while the big one is away.
// They move there just as they are, so nothing starts anew. All the rest, the player too, stays in the page of the big window.
import { $, clamp, clock, lada, setIcon } from './lib.js';

export class Small {
  /** `keys(event)`: what the keyboard does in the big window. `before()`: called when it is about to open; it does not when that says false. `shut()`: Beryl's window is to be closed. */
  constructor({ player, controls, subs, say, keys, before, shut }) {
    Object.assign(this, { player, controls, subs, say, keys, before, shut, window: null, busy: false, shape: 0, canvas: $('#canvas') }); setIcon($('#smallButton'), 'small'); $('#smallButton').addEventListener('click', () => this.open()); player.addEventListener('change', () => this.update());
    lada.on('small', (m) => { if (!this.on) return; if (m === 'back') this.back(); else if (m === 'close') shut(); else this.wake(m.over); });
  }
  get on() { return !!this.window; }
  toggle() { if (this.on) this.back(); else this.open(); }

  async open() {
    const { player, controls } = this; if (this.on || this.busy || !player.file?.info || player.error || this.before() === false) return; this.busy = true;
    try {
      await lada.small('prepare', this.shape = controls.shape); const w = window.open('small.html', 'small'), there = () => w.location.pathname === '/small.html' && w.document.readyState === 'complete', t = Date.now(); if (!w) throw new Error('its window does not open.'); while (!there()) { if (Date.now() - t > 8000) throw new Error('its window does not come up.'); await new Promise((r) => setTimeout(r, 10)); }
      if (player.file?.info) { this.window = w; this.#furnish(w); this.#move($('#stage', w.document), null, w); } await lada.small(this.on ? 'show' : 'end');
    } catch (e) { this.window = null; if (this.canvas.ownerDocument !== document) this.#home(); lada.small('end'); this.say(`There is no small player: ${e.message}`); } this.busy = false; this.update();
  }
  /** The picture goes back to the big window, which comes up again: not with `quiet`. */
  back(quiet = false) { if (!this.on) return; this.window = null; clearTimeout(this.resting); clearTimeout(this.clicked); this.#home(); return lada.small('end', quiet); }
  #home() { this.#move($('#stage'), $('#split'), window); }
  #move(stage, before, w) { stage.insertBefore(this.canvas, before); stage.insertBefore(this.subs.root, before); this.player.view.moved(); this.controls.enter(w); }

  #furnish(w) {
    const { player, controls } = this, d = w.document, at = (s) => $(s, d), on = (s, fn) => at(s).addEventListener('click', fn), over = at('#over'); let from = null, moved = false; d.body.dataset.platform = lada.platform; for (const [s, name] of [['#shut', 'close'], ['#large', 'large'], ['#less', 'back'], ['#more', 'forward']]) setIcon(at(s), name);
    on('#shut', this.shut); on('#large', () => this.back()); on('#less', () => player.seek(player.time - 10)); on('#more', () => player.seek(player.time + 10)); on('#go', () => player.toggle()); controls.drags(at('#line')); this.parts = { time: at('#at'), length: at('#length'), line: at('#line'), played: at('.played'), restored: at('.restored'), knob: at('.knob') };
    // It is moved by its picture. A click on that plays or pauses, a double-click leads back
    const own = (e) => e.composedPath().some((x) => x.matches?.('button, #line')) /* its icon may have changed since */; over.addEventListener('pointerdown', (e) => { moved = false; if (e.button || own(e)) return; from = [e.screenX, e.screenY]; over.setPointerCapture(e.pointerId); lada.small('grab'); }); over.addEventListener('pointermove', (e) => { if (!from || (!moved && Math.hypot(e.screenX - from[0], e.screenY - from[1]) < 4)) return; moved = true; lada.small('move'); });
    over.addEventListener('lostpointercapture', () => { from = null; lada.small('drop'); }); over.addEventListener('click', (e) => { if (e.detail) d.activeElement.blur(); /* Space plays and pauses again */ if (!moved && !own(e) && e.detail === 1) this.clicked = setTimeout(() => player.toggle(), 210); }); over.addEventListener('dblclick', (e) => { if (own(e)) return; clearTimeout(this.clicked); this.back(); });
    for (const n of ['pointermove', 'pointerdown', 'keydown']) w.addEventListener(n, () => this.wake(true), true); d.documentElement.addEventListener('pointerleave', () => this.wake(false)); w.addEventListener('keydown', this.keys); w.addEventListener('resize', () => controls.layout()); for (const n of ['dragover', 'drop']) w.addEventListener(n, (e) => e.preventDefault());
  }
  /** With the mouse over it, it shows what it can do, until the mouse has rested for a while. */
  wake(over) { if (!this.on) return; clearTimeout(this.resting); const b = this.window.document.body; if (over) b.classList.remove('calm'); this.resting = setTimeout(() => { if ($('.drag', b)) this.wake(true); else b.classList.toggle('calm', !this.over); }, over ? 2600 : 200); }

  /** Another state of the player, or another picture. */
  update() {
    if (!this.on) return; const p = this.player, d = this.window.document, go = $('#go', d), over = this.over = p.video.ended && !p.playing, wrong = $('#wrong', d); setIcon(go, p.playing ? 'pause' : over ? 'again' : 'play'); go.title = p.playing ? 'Pause (Space)' : 'Play (Space)'; go.setAttribute('aria-label', p.playing ? 'Pause' : 'Play'); wrong.hidden = !p.error; wrong.textContent = p.error; $('.centre', d).hidden = !!p.error; if (over || p.error) d.body.classList.remove('calm');
    const wait = !p.error && (p.loading || (p.playing && p.waiting)); if (wait) this.waits ||= setTimeout(() => { if (this.on) $('#wait', this.window.document).hidden = false; }, 350); else { clearTimeout(this.waits); this.waits = 0; $('#wait', d).hidden = true; }
  }
  /** The shape of the picture, when it is another one now. */
  fit(shape) { if (Math.abs(shape / this.shape - 1) < 0.004) return; this.shape = shape; lada.small('fit', shape); }
  /** Called all the time. */
  tick() {
    const p = this.player, l = p.duration, d = l || 1e-6, t = l ? this.controls.target ?? p.time : 0, { time, length, line, played, restored, knob } = this.parts, part = (x) => `${clamp(x / d, 0, 1) * 100}%`, [a, b] = p.file?.info ? p.ready : [0, 0]; played.style.width = knob.style.left = part(t); restored.style.left = part(a); restored.style.width = part(b - a);
    const text = clock(t, l >= 3600); if (time.textContent !== text) { time.textContent = text; line.setAttribute('aria-valuemax', Math.round(l)); line.setAttribute('aria-valuenow', Math.round(t)); line.setAttribute('aria-valuetext', `${text} of ${clock(l)}`); } const all = clock(l); if (length.textContent !== all) length.textContent = all;
  }
}
