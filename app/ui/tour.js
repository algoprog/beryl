// SPDX-License-Identifier: AGPL-3.0
// The tour: a card goes from one part of the real window to the next, with a short film to try them on. It is offered once, when
// Beryl is opened for the first time, and stays in the settings and the Help menu. What comes new to the app gets a stop in `stops`.
import { dialog } from './dialogs.js';
import { $, clamp, h, lada } from './lib.js';

/** "[C]" is a key, "**Restore**" a word that stands out. */
const rich = (text) => text.split(/(\[[^\]]+\]|\*\*[^*]+\*\*)/).map((t) => t[0] === '[' ? h('kbd', {}, t.slice(1, -1)) : t.startsWith('**') ? h('strong', {}, t.slice(2, -2)) : t);

/**
 * `at`: what it is about. `film`: whether it needs the film; everything can be used then. `corner`: the card stays out of the way. `when`: whether it is shown at all.
 * `enter` and `leave`: what is to be done for it, and undone.
 */
const stops = ({ player, controls, panel, subs }) => {
  let timer = 0; const { without } = player.engine, show = (first, second) => { const of = (l) => subs.tracks.find((t) => t.key.endsWith(`.${l}.srt`)) || null; subs.choose(of(first)); subs.chooseSecond(of(second)); };
  return [
    { at: '#drop', title: 'Open anything here', text: 'Drop a video on the window, or choose one. **Open Link…** takes the address of a video on a website, to play it here or to download it.' },
    { at: '#web', title: 'Videos in Chrome, too', text: 'With a small extension, videos on websites get better as well, right in their page, and can be downloaded. ' + ($('#webSetup').hidden ? 'This switch turns it on and off.' : 'Setting it up takes a minute, whenever you like.') },
    { film: true, at: '#controls .parts', title: 'A better picture', text: without ? `**Restore** fills in pixelated areas, **Super-resolution** makes the picture sharper, **60 fps** makes it smoother. This computer can’t do that. ${without}` : '**Restore** fills in pixelated areas, like the one on the balloon. **Super-resolution** makes all of it sharper, **60 fps** makes it smoother. Try them, alone or together, while it plays.',
      enter() { player.want({ restore: false, upscale: false, smooth: false }); if (!without) timer = setTimeout(() => player.want({ restore: true }), 2000); }, leave() { clearTimeout(timer); player.want({ restore: true }); } },
    { film: true, at: '#compareButton', when: !without, title: 'Before and after', text: 'Drag the line in the picture: the original is on its left, the better one on its right. [C] shows and hides it.', enter() { controls.compare(true); }, leave() { controls.compare(false); } },
    { film: true, at: '#seek', title: 'Find your place', text: 'Point at the line to see what is there. The lighter part is finished already. [←] and [→] jump 5 seconds, [0] to [9] through the whole video.' },
    { film: true, at: '#panel', corner: true, title: 'Subtitles', text: 'From the video or from files, two languages at once, in the look you like. If there are none, **Make Subtitles…** writes down what is said and translates it into 139 languages.', enter() { show('en', 'es'); panel.show('subtitles'); }, leave() { panel.close(); show(); } },
    { film: true, at: '#panel', corner: true, title: 'What one video needs', text: 'Too dark, turned the wrong way, too quiet? **Picture** and **Sound** put it right, for this video only. Try a slider. A double-click puts it back.', enter() { panel.show('picture'); }, leave() { panel.close(); for (const kind of ['picture', 'sound']) player.own.reset(kind); } },
    { film: true, at: '#convertThis', title: 'Keep the better one', text: `This makes a copy of a video with all you have switched on. The original is never changed. Drop a **folder** on the window to convert all videos in it.${player.engine.withoutRedraw === '' ? ' **FlashVSR** can draw a short clip again, with far more details; that takes long.' : ''} The list at the top right shows how far it is, and your downloads.` },
    { film: true, at: '#pictureButton', title: 'Keep a moment', text: 'The camera saves the picture you see. **Save**, behind the sliders, cuts a part out as a video or a GIF, joins several parts, and puts an overview of the whole video on one picture.' },
    { film: true, at: '#smallButton', title: 'Beside your work', text: 'The small player stays in front of everything else, and the picture stays as good as here. [I] opens it and leads back. And [Q] pauses, mutes and hides Beryl at once, ' + (lada.platform === 'darwin' ? '[⌃⌥Q]' : '[Ctrl+Alt+H]') + ' also from any other program.' },
    { film: true, at: '#tvButton', title: 'On your TV', text: `This button shows the video on a TV, with everything you have switched on, and the window here becomes the remote. It finds ${lada.platform === 'darwin' ? 'an **Apple TV,** other TVs with **AirPlay,** a **Chromecast** and TVs with **Google TV.**' : 'a **Chromecast** and TVs with **Google TV.**'} Your phone can be the remote, too: **Phone as Remote…** in the settings.` },
    { film: true, title: 'That’s it', text: 'Press [?] for all keys. If you want to see this again, the tour is in the settings. Enjoy your videos!' },
  ].filter((s) => s.when !== false);
};

export class Tour {
  /** `app`: { player, controls, panel, subs, play(path, known), leave(), save(settings), say(text) }. */
  constructor(app) { this.app = app; this.on = false; this.path = ''; this.key = this.key.bind(this); this.place = this.place.bind(this); this.again = this.again.bind(this); }

  /** Asks whether somebody wants to be shown around. */
  welcome() {
    let yes = false; const { save, say } = this.app, d = dialog(h('img', { src: 'mark.svg', alt: '', width: 68, height: 68 }), h('h1', {}, 'Welcome to Beryl'), h('p', {}, 'It plays your videos, and makes them better while you watch. Shall I show you around? It takes about a minute.'),
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => d.close() }, 'Not Now'), h('button', { class: 'primary', autofocus: true, onclick: () => { yes = true; } }, 'Show Me Around')));
    d.classList.add('welcome'); d.addEventListener('close', () => { save({ toured: true }); if (yes) this.start(); else say('The tour is in the settings when you want it.'); });
  }

  start() {
    if (this.on) return; const { player, subs, leave } = this.app; leave(); this.before = [{ restore: player.wants.restore, upscale: player.wants.upscale, smooth: player.wants.smooth }, { ...subs.wants }]; this.on = true;
    this.shade = h('div', { class: 'shade' }); this.ring = h('div', { class: 'ring' }); this.title = h('h2', { id: 'guideTitle' }); this.text = h('p', { id: 'guideText' }); this.dots = h('div', { class: 'way', role: 'img' }); this.back = h('button', { onclick: () => this.go(this.n - 1) }, 'Back'); this.next = h('button', { class: 'primary', onclick: () => this.go(this.n + 1) });
    this.quit = h('button', { class: 'quiet', onclick: () => this.end() }, 'End Tour'); this.card = h('div', { id: 'guide', role: 'dialog', 'aria-labelledby': 'guideTitle', 'aria-describedby': 'guideText' }, this.title, this.text, h('div', { class: 'row' }, this.quit, this.dots, this.back, this.next)); this.el = h('div', { id: 'tour' }, this.shade, this.ring, this.card); document.body.append(this.el);
    addEventListener('keydown', this.key, true); addEventListener('resize', this.place); this.timer = setInterval(this.place, 120); /* what it is about can move */ player.video.addEventListener('ended', this.again); this.go(0);
  }
  /** Everything is as it was before. */
  end() {
    if (!this.on || this.ending) return; const { player, subs, leave, save } = this.app, [wants, look] = this.before; this.ending = true; this.turn = null; this.stop?.leave?.(); this.stop = null; leave(); this.ending = this.on = false; removeEventListener('keydown', this.key, true); removeEventListener('resize', this.place); player.video.removeEventListener('ended', this.again);
    clearInterval(this.timer); this.el.remove(); player.want(wants); Object.assign(subs.wants, look); subs.set({}); save({ ...wants, subtitles: { ...subs.wants } });
  }
  /** The film goes round and round. */
  again() { this.app.player.play(); }

  async go(n) {
    const all = this.stops = stops(this.app) /* anew: what this computer can do may be known only now */; if (n >= all.length) { this.end(); return; } const turn = this.turn = {}, stop = all[n], { player, leave } = this.app; this.stop?.leave?.(); this.stop = stop; this.n = n;
    if (stop.film !== !!player.file && (stop.film || player.file)) { this.card.classList.add('away'); if (stop.film) await this.film(); else { this.ending = true; leave(); this.ending = false; } if (turn !== this.turn) return; }
    stop.enter?.(); this.title.textContent = stop.title; this.text.replaceChildren(...rich(stop.text)); this.el.classList.toggle('clear', !!stop.film); const last = n === all.length - 1; this.dots.setAttribute('aria-label', last ? '' : `${n + 1} of ${all.length - 1}`); this.dots.replaceChildren(...all.slice(1).map((s, i) => h('i', { class: i === n ? 'on' : null })));
    this.back.hidden = !n || last; this.quit.hidden = this.dots.hidden = last; this.next.textContent = last ? 'Done' : 'Next'; this.place(); this.card.classList.remove('away'); this.next.focus({ preventScroll: true });
  }
  /** Opens the film, and waits until there is something to see. */
  async film() {
    const { player, play } = this.app, film = this.path ||= await lada.tour(); play(film, { subtitles: { main: '', second: '', delay: 0, files: [] } });
    for (const t = Date.now(); Date.now() - t < 9000 && !(player.shown >= 0) && !player.error;) await new Promise((r) => setTimeout(r, 50));
  }

  /** The ring goes around what it is about, and the card next to it. */
  place() {
    const { stop, card, ring } = this; if (!stop) return; const W = innerWidth, H = innerHeight, at = stop.at && $(stop.at).getBoundingClientRect(), r = at?.width ? at : null /* a small window does not have every button */, pad = stop.corner ? 0 : 7; card.style.maxWidth = `${stop.corner ? r.left - 40 : W - 28}px`; const w = card.offsetWidth, tall = card.offsetHeight; ring.hidden = !r; let x = (W - w) / 2, y = (H - tall) / 2, arrow = '';
    if (r) {
      const box = { x: Math.max(4, r.left - pad), y: Math.max(4, r.top - pad) }; box.w = Math.min(W - 4, r.right + pad) - box.x; box.h = Math.min(H - 4, r.bottom + pad) - box.y; const round = Math.min(box.h / 2, 18), middle = box.x + Math.min(box.w / 2, stop.at === '#seek' ? 210 : 1e4);
      Object.assign(ring.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px`, borderRadius: `${round}px` }); const a = `a${round} ${round} 0 0 1`; this.shade.style.clipPath = `path(evenodd, "M0 0H${W}V${H}H0ZM${box.x + round} ${box.y}h${box.w - 2 * round}${a} ${round} ${round}v${box.h - 2 * round}${a} ${-round} ${round}h${2 * round - box.w}${a} ${-round} ${-round}v${2 * round - box.h}${a} ${round} ${-round}Z")`;
      if (stop.corner) { x = 24; y = 74; } else { const below = box.y + box.h + 16, above = box.y - tall - 16; arrow = above >= 60 && box.y > H - box.y - box.h ? 'down' : below + tall <= H - 12 ? 'up' : above >= 60 ? 'down' : ''; x = clamp(middle - w / 2, 14, W - w - 14); y = arrow === 'up' ? below : arrow === 'down' ? above : H - tall - 14; card.style.setProperty('--arrow', `${clamp(middle - x, 26, w - 26)}px`); }
    }
    card.dataset.arrow = arrow; Object.assign(card.style, { left: `${Math.round(x)}px`, top: `${Math.round(y)}px` });
  }
  key(e) { if ($('dialog[open]')) return; if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.end(); } else if (e.key === 'Enter' && document.activeElement === document.body) { e.preventDefault(); this.go(this.n + 1); } }
}
