// SPDX-License-Identifier: AGPL-3.0
// The panel on the right of the picture, and the things its tabs are made of. Each of those is { el, set(value) }.
import { choice, h } from './lib.js';

const line = (label, ...content) => h('div', { class: 'line' }, h('span', {}, label), content);
export const head = (text, ...more) => h('div', { class: 'headed' }, h('h3', {}, text), more);
/** Rows of which one is chosen: set([{ key, name, note, on }]). */
export function rows(label, chosen) {
  const el = h('div', { role: 'radiogroup', 'aria-label': label }); let was = '';
  return { el, set(list) {
    const now = JSON.stringify(list); if (now === was) return; was = now; const at = el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    el.replaceChildren(...list.map((r) => h('button', { class: 'opt', icon: 'check', role: 'radio', 'aria-checked': String(!!r.on), 'data-key': r.key, title: r.note?.length > 24 ? r.note : null, onclick: () => chosen(r.key) }, h('span', {}, r.name), r.note ? h('em', {}, r.note) : null))); if (at !== null) [...el.children].find((e) => e.dataset.key === at)?.focus();
  } };
}
/** `text(value)`: what it says beside it. `normal`: a double click goes back there. `middle`: it counts from its middle. */
export function slider(label, { min, max, step = 1, normal, text, middle }, change) {
  const i = h('input', { type: 'range', class: middle ? 'mid' : null, min: `${min}`, max: `${max}`, step: `${step}`, 'aria-label': label, title: 'Double-click to put it back' }), out = h('output'), show = () => { i.style.setProperty('--at', `${(i.value - min) / (max - min) * 100}%`); out.textContent = text(+i.value); i.setAttribute('aria-valuetext', out.textContent); };
  i.addEventListener('input', () => { show(); change(+i.value); }); i.addEventListener('dblclick', () => { i.value = normal; show(); change(normal); }); return { el: line(label, i, out), set(v) { i.value = v; show(); } };
}
/** One of a few: items [[value, text]]. */
export function segments(label, items, change) { const c = choice(label, items, null, change); return { el: line(label, c), set(v) { for (const i of c.querySelectorAll('input')) i.checked = i.value === String(v); } }; }
/** One of many: set(value, [[value, text]]), with null for a line between them. */
export function menu(label, change) { const s = h('select', { 'aria-label': label, onchange: () => { change(s.value); s.blur(); } }); let was = ''; return { el: line(label, s), set(v, items) { const now = JSON.stringify(items); if (now !== was) { was = now; s.replaceChildren(...items.map((i) => (i ? h('option', { value: i[0] }, i[1]) : h('hr')))); } s.value = v; } }; }
/** Colours: items [[value, colour, name]]. */
export function dots(label, items, change) { const el = h('div', { class: 'dots', role: 'radiogroup', 'aria-label': label }, items.map(([v, c, n]) => h('label', { title: n }, h('input', { type: 'radio', name: label, value: v, 'aria-label': n, onchange: () => change(v) }), h('i', { style: `background:${c}` })))); return { el: line(label, el), set(v) { for (const i of el.querySelectorAll('input')) i.checked = i.value === v; } }; }
export function flip(label, change) { const i = h('input', { type: 'checkbox', role: 'switch', class: 'switch', onchange: () => change(i.checked) }); return { el: h('label', { class: 'line wide' }, h('span', {}, label), i), set(on) { i.checked = on; } }; }
/** A value with − and +. `change(-1 | 1 | 0)`: held buttons go on; 0, a click on the value, puts it back. */
export function nudge(label, [less, more], change) {
  const button = (text, name, by) => { let t = 0; const go = (wait) => { change(by); t = setTimeout(() => go(70), wait); }, stop = () => clearTimeout(t); return h('button', { 'aria-label': name, title: name, onpointerdown: (e) => { if (!e.button) go(420); }, onpointerup: stop, onpointerleave: stop, onpointercancel: stop, onclick: (e) => { if (!e.detail) change(by); } /* by keyboard */ }, text); }, value = h('button', { class: 'value', title: 'Click to put it back', onclick: () => change(0) });
  return { el: h('div', { class: 'line wide' }, h('span', {}, label), h('div', { class: 'nudge' }, button('−', less, -1), value, button('+', more, 1))), set(text, moved) { value.textContent = text; value.disabled = !moved; } };
}

/** Rows of the list `ul` that are put into another order with the pointer: `grab(event, row)` when it goes down on one. `moved()`: they lie in a new order. `on`: one is being moved; `over`: that has just ended, so the click that comes with it is none. */
export function dragging(ul, moved) {
  const d = { on: false, over: false, grab(e, li) {
    if (e.button || e.target.closest('.tool') || ul.children.length < 2) return; const from = e.clientY, box = ul.closest('.inside'); let y = from, timer = 0; d.on = d.over = false;
    const step = () => {
      const r = box.getBoundingClientRect(), by = y < r.top + 34 ? -9 : y > r.bottom - 44 ? 9 : 0; if (by) box.scrollTop += by; let to = null, below = false;
      for (const o of ul.children) { if (o === li) { below = true; continue; } const b = o.getBoundingClientRect(), past = y > b.top + b.height / 2; if (!below && !past) { to = () => o.before(li); break; } if (below && past) to = () => o.after(li); } to?.();
    };
    const move = (m) => { y = m.clientY; if (!d.on && Math.abs(y - from) > 5) { d.on = true; li.setPointerCapture(e.pointerId); li.classList.add('held'); timer = setInterval(step, 30); } if (d.on) step(); };
    const end = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); clearInterval(timer); li.classList.remove('held'); if (d.on) { d.on = false; d.over = true; setTimeout(() => { d.over = false; }); moved(); } }; addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
  } }; return d;
}

export class Panel {
  /** `tabs`: [{ id, name, button, el, update(), closed() }]; `button`: what opens it, in the bar below the picture. `opened()`: called when the panel appears. */
  constructor(el, tabs, { opened }) {
    Object.assign(this, { el, tabs, opened }); this.at = tabs[0]; this.inside = h('div', { class: 'inside' }); this.names = tabs.length > 1 ? tabs.map((t) => h('button', { role: 'tab', onclick: () => this.show(t.id) }, t.name)) : [];
    el.append(tabs.length > 1 ? h('div', { class: 'tabs', role: 'tablist' }, this.names) : h('h2', {}, tabs[0].name), this.inside); for (const b of new Set(tabs.map((t) => t.button))) b.addEventListener('click', () => { const mine = tabs.filter((t) => t.button === b); if (this.open && mine.includes(this.at)) this.close(); else this.show((mine.find((t) => t === this.at) || mine[0]).id); });
  }
  get open() { return !this.el.hidden; }
  show(id) {
    const t = this.tabs.find((x) => x.id === id); if (this.open && t !== this.at) this.at.closed?.(); this.at = t; if (t.el.parentNode !== this.inside) { this.inside.replaceChildren(t.el); this.inside.scrollTop = 0; } this.tabs.forEach((x, i) => this.names[i]?.setAttribute('aria-selected', x === t));
    if (!this.open) { this.el.hidden = false; this.inside.scrollTop = 0; document.body.classList.add('paneled'); this.opened(); } this.el.setAttribute('aria-label', t.name); this.#buttons(); t.update();
  }
  toggle(id) { if (this.open && this.at.id === id) this.close(); else this.show(id); }
  close() { if (!this.open) return; if (this.el.contains(document.activeElement)) document.activeElement.blur(); this.el.hidden = true; document.body.classList.remove('paneled'); this.#buttons(); this.at.closed?.(); }
  update() { if (this.open) this.at.update(); }
  #buttons() { for (const t of this.tabs) t.button.setAttribute('aria-expanded', this.open && t.button === this.at.button); }
}
