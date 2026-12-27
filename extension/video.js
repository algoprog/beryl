// SPDX-License-Identifier: AGPL-3.0
// For downloading and for opening in the app: which videos a page has, and which streams it has loaded for them. It tells nobody by itself.
(() => {
  if (globalThis.beryl) return; const lists = [] /* addresses of streams, the newest first */, LIST = /\.(m3u8|mpd)\b|format=(m3u8|mpd)/i, web = (u) => /^https?:/i.test(u || '');
  const heard = (l) => { for (const { name } of l.getEntries()) if (web(name) && LIST.test(name)) { const i = lists.indexOf(name); if (i >= 0) lists.splice(i, 1); lists.unshift(name); if (lists.length > 40) lists.pop(); } };
  new PerformanceObserver(heard).observe({ type: 'resource', buffered: true });

  const inner = (e) => e.shadowRoot || (e instanceof HTMLElement ? chrome.dom?.openOrClosedShadowRoot(e) : null), all = (root = document, out = []) => { out.push(...root.querySelectorAll('video')); for (const e of root.querySelectorAll('*')) { const r = inner(e); if (r) all(r, out); } return out; };
  /** Nothing to download: a short loop, a camera, or nothing at all. */
  const empty = (v) => v.duration < 3 || !!v.srcObject || !(v.currentSrc || v.src || v.querySelector('source'));
  function about(v) { const at = v.currentSrc || v.src, list = web(at) && LIST.test(at); return { file: web(at) && !list ? at : '', lists: [...new Set([...(list ? [at] : []), ...lists])].slice(0, 12), length: Number.isFinite(v.duration) ? v.duration : 0, locked: !!v.mediaKeys, title: document.title }; }
  let last = null;
  /** The video somebody is most likely watching here, with how likely that is. */
  function best() {
    let most = 0, one = null; for (const v of all()) { const r = v.getBoundingClientRect(), w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0), n = (1 + (w > 0 && h > 0 ? w * h : 0)) * (v.paused || v.ended ? 1 : 4) * (v.muted || !v.volume ? 1 : 2) * (empty(v) ? 1e-3 : 1); if (n > most) { most = n; one = v; } } last = one;
    return { ...(one ? about(one) : { file: '', lists: lists.slice(0, 12), length: 0, locked: false, title: document.title }), worth: most, frame: location.href };
  }
  /** Pauses a video, or else the one best() has found, and says where it is: { time, length }. */
  function hold(v = last) { if (!v) return null; v.pause(); return { time: v.ended ? 0 : v.currentTime || 0, length: Number.isFinite(v.duration) ? v.duration : 0 }; }
  const at = (v, x, y) => { const r = v.getBoundingClientRect(); return x >= r.left && x < r.right && y >= r.top && y < r.bottom; };
  /** The video at a place in the window, whatever the page has laid over it. */
  function under(x, y, root = document) { let v = null; for (const one of root.querySelectorAll('video')) if (at(one, x, y)) v = one; if (v) return v; for (const e of root.elementsFromPoint(x, y)) { const r = inner(e); if (r && (v = under(x, y, r))) return v; } return null; }
  globalThis.beryl = { about, best, under, empty, hold, /** The one that best() has found. */ get last() { return last; } };
})();
