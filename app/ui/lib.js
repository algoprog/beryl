// SPDX-License-Identifier: AGPL-3.0
// Small helpers shared by the interface.
export const lada = window.lada;
export const $ = (s, root = document) => root.querySelector(s);
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** The screen in real pixels, for the engine; neither side longer than `most`. */
export function screenSize(most = 3840) { const w = screen.width * devicePixelRatio, h = screen.height * devicePixelRatio, k = Math.min(1, most / Math.max(w, h)); return { width: Math.round(w * k), height: Math.round(h * k) }; }

/** h('button', { class: 'x', onclick }, 'Text', child): a DOM element. */
export function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'icon') e.insertAdjacentHTML('afterbegin', icon(v)); else if (k in e && typeof v !== 'string') e[k] = v; else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false)); return e;
}

/** One of a few, side by side: items [[value, text]]. */
export function choice(name, items, value, change) { return h('div', { class: 'choice', role: 'radiogroup', 'aria-label': name }, items.map(([v, t]) => h('label', {}, h('input', { type: 'radio', name, value: String(v), checked: v === value, onchange: () => change(v) }), t))); }

/** 75 -> 1:15, 3675 -> 1:01:15 */
export function clock(s, long = false) {
  s = Math.max(0, Math.floor(Number.isFinite(s) ? s : 0)); const p = (n) => String(n).padStart(2, '0'), hr = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return hr || long ? `${hr}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`;
}
/** "1:15", "75" or "1:01:15.5" -> seconds; NaN when it is not a time. */
export function parseClock(text) {
  const parts = text.trim().split(':'); if (!text.trim() || parts.length > 3 || parts.some((p) => !/^\d*\.?\d*$/.test(p) || p === '' || p === '.')) return NaN;
  return parts.reduce((a, p) => a * 60 + Number(p), 0);
}
export function rough(s) { s = Math.round(s); return s < 60 ? `${Math.max(1, s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`; }
/** How long something is that can be short: "4.2 s", "1:12". */
export const lasts = (s) => (s < 59.95 ? `${+s.toFixed(s < 9.95 ? 1 : 0)} s` : clock(Math.round(s)));
export const bytes = (b) => (b >= 9.95e8 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
export const errorText = (e) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
export const fileName = (p) => p.split(/[\\/]/).pop();

/** The key of a "keydown". On a keyboard with other letters, such as Greek or Cyrillic ones, it is the letter that is in that place on an English one. */
export const keyOn = (e) => (e.key.length === 1 && !/[a-z0-9 ,.<>?]/i.test(e.key) && /^Key[A-Z]$/.test(e.code) ? e.code[3].toLowerCase() : e.key);

const pictures = new Map();
/** The address of a small picture of a video, once it is made; `site`: where a website has one, for a video that was never opened. */
export function picture(path, time, site = '') { const key = `${path}\n${site}`; let p = pictures.get(key); if (!p) { p = lada.thumb(path, time, 400).catch((e) => { if (!site) throw e; return lada.pictureAt(site, path); }).then((b) => URL.createObjectURL(new Blob([b], { type: 'image/jpeg' }))); p.catch(() => pictures.delete(key)); pictures.set(key, p); } return p; }

const line = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const shapes = {
  play: '<path d="M7.5 5.2v13.6a.6.6 0 0 0 .92.5l10.6-6.8a.6.6 0 0 0 0-1L8.42 4.7a.6.6 0 0 0-.92.5Z" fill="currentColor"/>',
  pause: '<rect x="6.5" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.9" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none"/>',
  again: '<path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5"/><path d="M4 4v4.5h4.5"/>',
  back: '<path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M9.6 10.2v4.6M12.6 11.7v1.6a1.5 1.5 0 0 0 3 0v-1.6a1.5 1.5 0 0 0-3 0Z" stroke-width="1.4"/>',
  forward: '<path d="M20 12a8 8 0 1 1-2.6-5.9L20 8.5"/><path d="M20 4v4.5h-4.5"/><path d="M8.6 10.2v4.6M11.6 11.7v1.6a1.5 1.5 0 0 0 3 0v-1.6a1.5 1.5 0 0 0-3 0Z" stroke-width="1.4"/>',
  volume: '<path d="M11 5 6.5 8.8H3.5v6.4h3L11 19z"/><path d="M15 9a4.2 4.2 0 0 1 0 6M17.8 6.2a8.2 8.2 0 0 1 0 11.6"/>',
  muted: '<path d="M11 5 6.5 8.8H3.5v6.4h3L11 19z"/><path d="m21 9.5-5 5M16 9.5l5 5"/>',
  compare: '<rect x="3" y="5" width="18" height="14" rx="2.2"/><path d="M12 3v18"/><path d="M5.6 8h2.6v2.6H5.6zM8.2 10.7h2.4v2.6H8.2zM5.6 13.4h2.6V16H5.6z" fill="currentColor" stroke="none"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>',
  subtitles: '<rect x="3" y="5" width="18" height="14" rx="2.6"/><path d="M10.4 10.4a2 2 0 1 0 0 3.2M17 10.4a2 2 0 1 0 0 3.2"/>',
  convert: '<path d="M12 4v11M7.5 10.8 12 15.3l4.5-4.5M5 20h14"/>',
  queue: '<path d="M4 6.5h16M4 12h16M4 17.5h9"/>',
  settings: '<path d="M4 7.5h9M19 7.5h1M4 16.5h1M11 16.5h9"/><circle cx="16" cy="7.5" r="2.6"/><circle cx="8" cy="16.5" r="2.6"/>',
  full: '<path d="M8.5 4H6a2 2 0 0 0-2 2v2.5M20 8.5V6a2 2 0 0 0-2-2h-2.5M4 15.5V18a2 2 0 0 0 2 2h2.5M15.5 20H18a2 2 0 0 0 2-2v-2.5"/>',
  window: '<path d="M8.5 4v2.5a2 2 0 0 1-2 2H4M20 8.5h-2.5a2 2 0 0 1-2-2V4M4 15.5h2.5a2 2 0 0 1 2 2V20M15.5 20v-2.5a2 2 0 0 1 2-2H20"/>',
  tv: '<rect x="2.800" y="4.500" width="18.400" height="12.500" rx="2.200"/><path d="M8.500 20.200h7"/><path d="M10.300 8.400v4.700l4-2.350Z" fill="currentColor"/>',
  small: '<rect x="3" y="5" width="18" height="14" rx="2.4"/><rect x="11.4" y="11.2" width="7" height="5.2" rx="1.1" fill="currentColor" stroke="none"/>',
  large: '<path d="M14 4.500h5.500V10M19.500 4.500 13 11M10 19.500H4.500V14M4.500 19.500 11 13"/>',
  camera: '<path d="M4.500 8h3l1.500-2.500h6L16.500 8h3A1.500 1.500 0 0 1 21 9.500v8a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 17.500v-8A1.500 1.500 0 0 1 4.500 8Z"/><circle cx="12" cy="13.200" r="3.200"/>',
  copy: '<rect x="8.500" y="8.500" width="11.500" height="11.500" rx="2.200"/><path d="M15.500 8.500V6.200A2.200 2.200 0 0 0 13.300 4H6.200A2.200 2.200 0 0 0 4 6.200v7.100a2.200 2.200 0 0 0 2.200 2.200h2.300"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2.200"/><circle cx="8.600" cy="10" r="1.600"/><path d="m3.800 17.600 5.400-4.800 3.100 2.500 4.200-4.300 4.300 4.200"/>',
  more: '<path d="M5.500 12h.01M12 12h.01M18.500 12h.01" stroke-width="2.600"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.500c2.600 2.400 3.900 5.200 3.900 8.500s-1.300 6.100-3.900 8.500c-2.600-2.400-3.900-5.200-3.900-8.500s1.300-6.100 3.900-8.500Z"/>',
  next: '<path d="M6 5.500v13l10-6.500Z" fill="currentColor"/><path d="M18.500 5.500v13"/>',
  tune: '<path d="M6 4v8M6 17v3M12 4v3M12 12v8M18 4v9M18 18v2"/><circle cx="6" cy="14.500" r="2.200"/><circle cx="12" cy="9.500" r="2.200"/><circle cx="18" cy="15.500" r="2.200"/>',
  list: '<path d="M4 6.500h16M4 11.500h10M4 16.500h8"/><path d="M16 13.200v6.200l5-3.100Z" fill="currentColor"/>',
  shuffle: '<path d="M4 7h3.500l9 10H20M4 17h3.500l2.500-2.800M13.500 9.800 16.500 7H20"/><path d="m17.500 4.500 2.500 2.500-2.500 2.500M17.500 14.500 20 17l-2.500 2.500"/>',
  repeat: '<path d="M4 11V9.500A2.500 2.500 0 0 1 6.500 7H19M20 13v1.500a2.500 2.500 0 0 1-2.500 2.500H5"/><path d="m16.500 4.500 2.500 2.500-2.500 2.500M7.500 14.500 5 17l2.500 2.500"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="M17.5 6.5l-11 11M6.5 6.5l11 11"/>', left: '<path d="m14.5 18-6-6 6-6"/>', check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  folder: '<path d="M4 19h16a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 20 7h-7.4L10.8 5H4a1.5 1.5 0 0 0-1.5 1.5v11A1.5 1.5 0 0 0 4 19Z"/>',
  alert: '<path d="M12 9v4M12 16.6v.1M10.4 4.4 2.6 17.8A1.8 1.8 0 0 0 4.2 20.5h15.6a1.8 1.8 0 0 0 1.6-2.7L13.6 4.4a1.8 1.8 0 0 0-3.2 0Z"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7"/>',
};
export const icon = (name) => line(shapes[name]);
export function setIcon(button, name) { if (button.dataset.icon === name) return; button.dataset.icon = name; button.innerHTML = icon(name); }
