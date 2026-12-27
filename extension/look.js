// SPDX-License-Identifier: AGPL-3.0
// Picture settings of a page's video: colours, zoom, turning, mirroring, shape. The window in the browser's bar puts this into the page
// once somebody opens them there. They are for that video only, and gone when the page is, or shows another one.
(() => {
  if (globalThis.berylLook) return; const NS = 'http://www.w3.org/2000/svg', own = new Map() /* video -> { look, page, was, svg } */, PARTS = ['filter', 'object-view-box', 'object-fit', 'object-position', 'rotate', 'scale', 'clip-path']; let timer = 0;
  const make = (name, attributes, ...kids) => { const e = document.createElementNS(NS, name); for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v); e.append(...kids); return e; }, clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v)), page = () => location.href.replace(/#.*/, '');
  /** The colours (app/ui/tone.js) as a filter that lies next to the video, where its style can find it. */
  function coloured(v, one) {
    const { tone } = one.look, key = JSON.stringify(tone); if (!tone) { one.svg?.remove(); one.svg = null; return ''; }
    if (one.key !== key || !one.svg) { one.key = key; const id = `beryl-${crypto.randomUUID()}`, { gain, power, lift, mix: m } = tone, curve = { type: 'gamma', amplitude: gain, exponent: power, offset: lift }; one.svg?.remove(); one.id = id; one.svg = make('svg', { width: 0, height: 0, 'aria-hidden': 'true' }, make('filter', { id, x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' }, make('feComponentTransfer', {}, ...['R', 'G', 'B'].map((c) => make(`feFunc${c}`, curve))), make('feColorMatrix', { type: 'matrix', values: [0, 3, 6].map((i) => `${m[i]} ${m[i + 1]} ${m[i + 2]} 0 0`).join(' ') + ' 0 0 0 1 0' }))); one.svg.style.cssText = 'all:initial;position:absolute;width:0;height:0'; }
    const root = v.getRootNode(), to = root === document ? document.documentElement : root; if (one.svg.parentNode !== to) to.append(one.svg); return `url(#${one.id})`;
  }
  /** What has to be done so that the picture fills its place as it is wanted: which part of it is shown, and how that is stretched and turned. */
  function framed(v, l) {
    const W = v.clientWidth, H = v.clientHeight, w = v.videoWidth, h = v.videoHeight, side = l.turn % 180, fit = (r) => { const x = Math.min(W, H * r); return [x, x / r]; }; if (!(l.zoom > 1 || l.fill || l.turn || l.shape) || !W || !H || !w || !h) return l.mirror ? { scale: '-1 1' } : {};
    const [qw, qh] = fit(l.shape || (side ? h / w : w / h)), k = l.fill ? Math.max(W / qw, H / qh) : l.zoom, seen = [Math.min(W, k * qw), Math.min(H, k * qh)], p = [seen[0] / (k * qw), seen[1] / (k * qh)]; let [x, y] = [l.x, l.y].map((n, i) => 0.5 + clamp(n, (p[i] - 1) / 2, (1 - p[i]) / 2) - p[i] / 2); if (l.mirror) x = 1 - x - p[0];
    const [a, b, c, d] = { 0: [x, y, ...p], 90: [y, 1 - x - p[0], p[1], p[0]], 180: [1 - x - p[0], 1 - y - p[1], ...p], 270: [1 - y - p[1], x, p[1], p[0]] }[l.turn], has = fit(c * w / (d * h)), to = side ? [seen[1], seen[0]] : seen, pc = (n) => `${+(Math.max(0, n) * 100).toFixed(3)}%`, s = to.map((n, i) => +(n / has[i]).toFixed(5)), over = W * s[0] > (side ? H : W) + 1 || H * s[1] > (side ? W : H) + 1, part = c < 0.9999 || d < 0.9999; // the same part, before it is turned
    return { 'object-fit': 'contain', 'object-position': '50% 50%', 'object-view-box': part ? `inset(${pc(b)} ${pc(1 - a - c)} ${pc(1 - b - d)} ${pc(a)})` : '', rotate: l.turn ? `${l.mirror ? -l.turn : l.turn}deg` : '', scale: l.mirror || Math.abs(s[0] - 1) > 1e-3 || Math.abs(s[1] - 1) > 1e-3 ? `${l.mirror ? -s[0] : s[0]} ${s[1]}` : '', cut: part && side || over && !v.controls ? [(H - has[1]) / 2, (W - has[0]) / 2].map((n) => +n.toFixed(2)) : null /* what is beyond the part would be seen, or its empty sides would lie over the page and take clicks */ };
  }
  function dress(v) {
    const one = own.get(v); if (!one) return; const { cut, ...css } = { ...framed(v, one.look), filter: coloured(v, one) }; let other = false; if (cut) css['clip-path'] = `inset(${cut[0]}px ${cut[1]}px)`; one.cut = cut || null;
    for (const k of PARTS) { const to = css[k] || '', [is, how] = [v.style.getPropertyValue(k), v.style.getPropertyPriority(k)]; if (to && one.set[k] === to && is === one.now[k] && how === 'important') continue; if (!to && !(k in one.set)) continue; other = true; if (to) { if (!(k in one.set)) one.was[k] = [is, how]; v.style.setProperty(k, to, 'important'); one.set[k] = to; one.now[k] = v.style.getPropertyValue(k); } else { v.style.setProperty(k, ...one.was[k]); delete one.set[k]; } } if (other) globalThis.ladaPlace?.(); // the improved picture over it has to follow
  }
  const sizes = new ResizeObserver((l) => { for (const { target } of l) dress(target); });
  function drop(v) { const one = own.get(v); if (!one) return; one.look = { zoom: 1, turn: 0 }; dress(v); own.delete(v); sizes.unobserve(v); if (!own.size) { clearInterval(timer); timer = 0; } }
  /** A page may write its video's style anew, or go on with another one in the same place. */
  function watch() { for (const [v, one] of own) if (one.page !== page() || !v.isConnected || v.mediaKeys) drop(v); else dress(v); }
  /** `look`: { tone, zoom, fill, x, y, turn, mirror, shape (width by height, 0 as in the file), says: what the window shows for it }; null for none. */
  function set(v, look) { if (!v || v.mediaKeys) return false; if (!look) { drop(v); return true; } const one = own.get(v); if (one) Object.assign(one, { look, page: page() }); else { own.set(v, { look, page: page(), was: {}, set: {}, now: {}, svg: null }); sizes.observe(v); } timer ||= setInterval(watch, 500); dress(v); return true; }
  globalThis.berylLook = { set, of: (v) => own.get(v)?.look.says || null, /** For the frame with the improved picture, which has to look the same. */ worn: (v) => own.get(v) };
})();
