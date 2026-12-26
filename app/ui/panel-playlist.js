// SPDX-License-Identifier: AGPL-3.0
// The tab "Playlist" of the panel: what comes before and after this video, to choose from, to add to and to put in order.
import { clock, h, lada, picture, rough } from './lib.js';
import { keyOf } from './playlist.js';

const MOST = 400; // so many videos are looked into for how long they are
/** `add()`: asks for files. `play(item)`. `known(item)`: { time, duration } from the history. */
export function playlistTab(list, player, { button, add, play, known }) {
  const rows = new Map(), looked = new Set(); let queue = [], busy = false, dragging = null, shown = '';
  const count = h('small'), tool = (icon, name, act) => h('button', { class: 'tool', icon, title: name, 'aria-label': name, onclick: act }), mix = tool('shuffle', 'Shuffle', () => list.setShuffle(!list.shuffle)), round = tool('repeat', 'Repeat: after the last one, Next goes to the first', () => list.setRepeat(list.repeat === 'all' ? 'off' : 'all')), top = h('div', { class: 'top' }, count, h('div', { class: 'tools' }, mix, round, tool('plus', 'Add videos…', add)));
  const ul = h('ul', { class: 'vids', 'aria-label': 'Playlist' }), hint = h('p', { class: 'note' }), clear = h('button', { class: 'quiet', onclick: () => list.clear(!!player.file) }, 'Clear List'), el = h('div', {}, top, ul, hint, clear), here = () => el.isConnected && !el.closest('[hidden]'), near = new IntersectionObserver((l) => { for (const e of l) if (e.isIntersecting) { const { key } = e.target.dataset, r = rows.get(key); near.unobserve(e.target); if (r) { r.wanted = true; ask(key, true); } } }, { rootMargin: '120px' });

  // ---- pictures and lengths, one after the other, those on screen first ----
  function ask(key, soon) { if (looked.has(key)) return; queue = queue.filter((k) => k !== key); if (soon) queue.unshift(key); else queue.push(key); work(); }
  async function work() {
    if (busy) return; busy = true;
    while (queue.length && here()) {
      const key = queue.shift(), x = list.items.find((i) => keyOf(i) === key), row = rows.get(key); if (!x || looked.has(key)) continue; const web = /^https?:/i.test(x.path); let { duration } = x; if (!duration) duration = known(x)?.duration; if (!duration && !web) duration = await lada.lengthOf(x.path).catch(() => 0); if (duration) list.learn(key, { duration }); else if (!web) x.gone = true;
      if (row?.wanted) { looked.add(key); const was = known(x)?.time || 0; picture(x.path, was > 5 ? was : Math.min(20, (duration || 0) * 0.1), x.picture).then((u) => { row.img.src = u; row.img.hidden = false; }, () => {}); if (!web) await new Promise((r) => setTimeout(r, 30)); }
    } busy = false; note();
  }

  // ---- rows ----
  function rowOf(x) {
    const key = keyOf(x), img = h('img', { alt: '', draggable: 'false' }), far = h('i'), name = h('b'), text = h('small'), go = h('button', { class: 'go' }, h('span', { class: 'shot' }, img, far), h('span', { class: 'what' }, name, text)), li = h('li', { 'data-key': key }, go, h('button', { class: 'tool', icon: 'close', title: 'Remove from the playlist', onclick: () => list.remove(key) })); img.hidden = true;
    go.addEventListener('click', () => { if (dragging !== 'over') play(list.items.find((i) => keyOf(i) === key)); }); li.addEventListener('pointerdown', (e) => grab(e, li)); li.addEventListener('keydown', (e) => { const by = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (by && e.altKey) { e.preventDefault(); e.stopPropagation(); const l = list.items.map(keyOf), i = l.indexOf(key), to = i + by; if (to < 0 || to >= l.length) return; l.splice(to, 0, l.splice(i, 1)[0]); list.sort(l); go.focus(); } else if (/^(Delete|Backspace)$/.test(e.key) && key !== list.at) { e.preventDefault(); const next = li.nextSibling || li.previousSibling; list.remove(key); next?.querySelector('.go').focus(); } });
    return { li, img, far, name, text, go, wanted: false };
  }
  /** Moves a row while the pointer holds it. */
  function grab(e, li) {
    if (e.button || e.target.closest('.tool') || list.items.length < 2) return; const from = e.clientY, box = el.closest('.inside'); let y = from, timer = 0; dragging = null;
    const step = () => {
      const r = box.getBoundingClientRect(), by = y < r.top + 34 ? -9 : y > r.bottom - 44 ? 9 : 0; if (by) box.scrollTop += by; let to = null, below = false;
      for (const o of ul.children) { if (o === li) { below = true; continue; } const b = o.getBoundingClientRect(), past = y > b.top + b.height / 2; if (!below && !past) { to = () => o.before(li); break; } if (below && past) to = () => o.after(li); } to?.();
    };
    const move = (m) => { y = m.clientY; if (!dragging && Math.abs(y - from) > 5) { dragging = 'on'; li.setPointerCapture(e.pointerId); li.classList.add('held'); timer = setInterval(step, 30); } if (dragging) step(); };
    const end = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); clearInterval(timer); li.classList.remove('held'); if (dragging) { dragging = 'over'; setTimeout(() => { dragging = null; }); /* the click that comes with letting go is none */ list.sort([...ul.children].map((o) => o.dataset.key)); update(); } }; addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  }
  /** What changes while it plays. */
  function note() {
    if (!here()) return; for (const x of list.items) {
      const r = rows.get(keyOf(x)), on = !!player.file && keyOf(x) === list.at, was = known(x), d = (on && player.duration) || x.duration || was?.duration || 0, t = on ? player.time : was?.time || 0; if (!r) continue; r.far.style.width = d && t > (on ? 0 : 20) ? `${Math.min(100, t / d * 100)}%` : 0;
      const word = on ? player.error ? 'Can’t be played' : player.loading ? 'Opening…' : player.video.ended && !player.playing ? 'At its end' : player.playing ? 'Playing' : 'Paused' : '', left = on && !player.error && !player.loading && d > t + 1 ? `${clock(d - t)} left` : !on && d ? clock(d) : '', site = /^https?:/i.test(x.path) ? new URL(x.path).hostname.replace(/^www\./, '') : ''; r.text.textContent = [word, left, !on && site].filter(Boolean).join(' · ') || (x.gone ? 'Can’t be opened' : ' ');
    }
    const n = list.items.length, all = n && list.items.every((x) => x.duration) ? list.items.reduce((s, x) => s + x.duration, 0) : 0; count.textContent = !n ? '' : `${n} video${n > 1 ? 's' : ''}${all ? `, ${rough(all)}` : ''}`;
  }
  function update() {
    if (!here() || dragging === 'on') return; const keys = list.items.map(keyOf), there = new Set(keys); for (const [k, r] of rows) if (!there.has(k)) { near.unobserve(r.li); r.li.remove(); rows.delete(k); looked.delete(k); }
    list.items.forEach((x, i) => { const k = keys[i]; let r = rows.get(k); if (!r) { r = rowOf(x); rows.set(k, r); near.observe(r.li); } if (ul.children[i] !== r.li) ul.insertBefore(r.li, ul.children[i] || null); const on = k === list.at && !!player.file; r.name.textContent = x.name; r.go.title = x.path; r.li.classList.toggle('on', on); r.go.setAttribute('aria-current', on); r.li.lastChild.hidden = on; r.li.lastChild.setAttribute('aria-label', `Remove ${x.name} from the playlist`); });
    mix.setAttribute('aria-pressed', list.shuffle); round.setAttribute('aria-pressed', list.repeat === 'all'); mix.disabled = round.disabled = keys.length < 2; clear.hidden = keys.length < 2; hint.hidden = keys.length > 1; hint.textContent = 'Only this video so far. Add more with +, or drop them here. The episodes of a series are found by themselves when they are in one folder.'; note();
    for (const x of list.items.slice(0, MOST)) if (!x.duration && !/^https?:/i.test(x.path) && !x.gone) ask(keyOf(x)); if (shown !== list.at) { shown = list.at; rows.get(shown)?.li.scrollIntoView({ block: 'nearest' }); }
  }
  list.addEventListener('change', update); player.addEventListener('change', note); player.video.addEventListener('timeupdate', note);
  return { id: 'playlist', name: 'Playlist', button, el, update() { shown = ''; update(); work(); }, closed() { queue = []; for (const r of rows.values()) if (r.img.hidden) near.observe(r.li); } };
}
