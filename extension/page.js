// SPDX-License-Identifier: AGPL-3.0
// Runs beside the page: finds the video that is being watched, lays a frame with the improved picture over it (screen.html) and
// tells that frame where the video is. The page's own video goes on playing below, with its sound and its controls.
(() => {
  if (globalThis.ladaPage) return globalThis.ladaPage(); // the same window with another document
  const SMALLEST = 400 * 225 /* previews are left alone */, PROBE = 'lada:' + crypto.randomUUID(), urls = new Map() /* address of a MediaSource -> its name */, known = new Set() /* videos */, spoilt = new WeakMap() /* videos that did not work out: with what, and until when they are left alone */, tries = new WeakMap(), holes = new WeakMap() /* parts of a video the app never got */;
  let state = null /* what the app says */, up = null /* the frame that carries data to the app */, now = null /* the video being improved */, status = '', moved = -1e9, timer = 0, heard = false, met = false, missed = false, lost = 0, late = 5000;
  const ask = async (m) => { try { return await chrome.runtime.sendMessage(m); } catch { return undefined; } }, over = new AbortController(), on = (what, name, fn, more) => what.addEventListener(name, fn, { signal: over.signal, ...more }), worn = (v) => globalThis.berylLook?.worn(v) /* picture settings (look.js) */, dressed = (v, s) => [s.objectFit, s.objectPosition, s.objectViewBox || 'none', worn(v)?.look.tone || null]; // the extension may have been reloaded meanwhile

  // ---- the page's own script (hook.js) ----
  const talk = new MessageChannel(), meet = () => { document.dispatchEvent(new MessageEvent('lada:ports', { ports: [talk.port1] })); }, asked = (e) => { e.stopImmediatePropagation(); if (!met) meet(); };
  talk.port2.onmessage = ({ data: m }) => { if (m.hello) { met = true; return; } urls.set(m.url, m.source); carry(); look(); };

  // ---- frames of this extension ----
  /** A frame of ours in the page, where its scripts can not look into it. `again()`: the page moved it, which makes browsers load it anew. */
  function frame(file, message, ports, again) {
    const host = document.createElement('div'), root = host.attachShadow({ mode: 'closed' }), f = document.createElement('iframe'); host.setAttribute('aria-hidden', 'true'); f.allow = 'autoplay'; f.tabIndex = -1; f.style.cssText = 'display:block;width:100%;height:100%;border:0;background:none;color-scheme:light';
    let loads = 0; f.addEventListener('load', async () => { if (loads++) { again?.(); return; } const lada = crypto.randomUUID(); await ask({ mine: lada }); f.contentWindow?.postMessage({ ...message, lada }, '*', ports); }); f.src = chrome.runtime.getURL(file); root.append(f); return host;
  }
  /** Carries what the page loads to the app. A page may throw this frame away with everything else it did not make itself: then there is a new one, and hook.js sends again what had not arrived. */
  function carry() {
    if (!document.documentElement || up?.host.isConnected && !(up.gone && performance.now() - up.gone > late) || up && !up.host.isConnected && ++lost > 20) return;
    const b = new MessageChannel(), c = new MessageChannel(), mine = { port: c.port1, gone: 0, host: frame('up.html', {}, [b.port2, c.port2], () => { if (mine === up) { mine.host.remove(); carry(); } }) }; up?.host.remove(); up = mine; if (missed) late = Math.min(late * 1.5, 30000);
    mine.host.style.cssText = 'all:initial;position:fixed;width:0;height:0;visibility:hidden;pointer-events:none'; document.documentElement.append(mine.host); talk.port2.postMessage({}, [b.port1]); c.port1.postMessage({ op: 'wake' }); if (!missed) for (const source of new Set(urls.values())) c.port1.postMessage({ op: 'keep', source });
    setTimeout(() => { if (mine === up && !mine.alive && mine.host.isConnected) { talk.port2.postMessage({ off: true }); if (known.size) say('failed', 'This page does not let the extension in.'); } }, 12000);
    c.port1.onmessage = ({ data: m }) => {
      if (mine !== up) return; mine.alive = true;
      if (m.state) { const before = working(); state = m.state; if (missed) { missed = false; late = 5000; skip(); } if (now) now.port.postMessage({ parts: state }); if (!working()) { leave(); say('off'); } else if (!before) look(); }
      else if (m.gone) { mine.gone = performance.now(); missed = true; state = null; leave(); say('gone'); }
      else if (m.event === 'lost') { talk.port2.postMessage({ heads: true }); leave(); skip(); look(); }
      else if (m.event === 'unread' && now?.source === m.source) fail(now, 'failed', `The video could not be read: ${m.why}.`, m.final ? 0 : 20);
    };
  }
  /** What the videos have loaded so far never got to the app. */
  function skip() { for (const v of known) if (urls.has(v.currentSrc)) holes.set(v, { src: v.currentSrc, parts: Array.from({ length: v.buffered.length }, (_, i) => [v.buffered.start(i), v.buffered.end(i)]) }); }
  const working = () => !!state?.on && (state.restore || state.upscale || state.smooth);

  // ---- which video ----
  /** How much of the window a video fills; 0 when it is out of sight or very small. */
  function worth(v) {
    if (!v.isConnected || !v.videoWidth || document.pictureInPictureElement === v) return 0; const r = v.getBoundingClientRect(), w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    return w > 0 && h > 0 && r.width * r.height >= SMALLEST && w * h > 0.25 * r.width * r.height ? w * h : 0;
  }
  const loud = (v) => !v.muted && v.volume > 0, claim = (v) => worth(v) * (loud(v) ? 4 : 1) * (v.paused || v.ended ? 0.01 : 1); // one that plays with sound is watched rather than a silent one behind the text
  const barred = (v) => { const s = spoilt.get(v); return s && s.src === v.currentSrc && performance.now() < s.until; };
  /** The app was opened after the page: up to here it did not get the video. 0: nothing is missing. */
  const hole = (v) => { const h = holes.get(v); return h?.src === v.currentSrc && h.parts.find(([a, b]) => v.currentTime >= a - 0.5 && v.currentTime < b)?.[1] || 0; };
  function look() {
    for (const v of known) if (!v.isConnected) known.delete(v); if (now && (now.video.currentSrc !== now.src || !now.video.isConnected || !now.host.isConnected || now.video.mediaKeys)) leave();
    if (now) now.port.postMessage({ hidden: document.hidden || !worth(now.video), area: worth(now.video) });
    if (!document.hidden) { let best = null, most = now ? claim(now.video) * 1.6 : 0; for (const v of known) if (v !== now?.video && !v.paused && claim(v) > most && !barred(v)) { best = v; most = claim(v); } if (best) begin(best); }
    const every = known.size ? now ? 250 : 700 : 0; if (every !== look.every) { clearInterval(timer); look.every = every; if (every) timer = setInterval(() => { look(); place(); tell(); }, every); }
  }
  function begin(v) {
    const src = v.currentSrc; if (!src) return; if (v.mediaKeys) return say('locked'); carry(); if (!up) return; if (up.gone) return say('gone'); if (!state) return; if (!working()) return say('off');
    let source = urls.get(src); const web = /^https?:/i.test(src), until = hole(v); if (!web && !source) return say(/^blob:/i.test(src) ? 'reload' : 'failed', 'This kind of video can not be read.'); if (web && /\.(m3u8|mpd)\b/i.test(src)) return say('failed', 'This website plays its video in a way that can not be read.');
    if (until) return say('later', `The app was opened after this video. It starts at ${Math.floor(until / 60)}:${String(Math.floor(until % 60)).padStart(2, '0')}, or when you jump.`);
    leave(); const n = tries.get(v)?.src === src ? tries.get(v).n + 1 : 0; tries.set(v, { src, n }); if (n > 8) { spoilt.set(v, { src, until: performance.now() + 60000 }); tries.delete(v); return; } // the page takes the frame away each time
    if (web) { source = 'web' + crypto.randomUUID(); up.port.postMessage({ op: 'web', source, url: src, from: location.href }); }
    const c = new MessageChannel(), s = getComputedStyle(v), k = devicePixelRatio, mine = now = { video: v, src, source, web, port: c.port1, shift: [0, 0], style: '', dress: JSON.stringify(dressed(v, s)), full: false };
    mine.host = frame('screen.html', { source, web, parts: state, dress: dressed(v, s), screen: [Math.round(screen.width * k), Math.round(screen.height * k)], area: worth(v) }, [c.port2], () => { if (now === mine) { leave(); look(); } });
    setTimeout(() => { if (now === mine && !mine.alive) fail(mine, 'failed', 'This page does not let the extension in.', 60); }, 12000); c.port1.onmessage = ({ data: m }) => { mine.alive = true; if (now !== mine) return; if (m.shown !== undefined) say(m.shown ? 'on' : 'starting', m.what); if (m.busy) say('busy'); if (m.failed) fail(mine, m.locked ? 'locked' : 'failed', m.failed, m.again); if (m.gone) { leave(); say('gone'); } };
    place(); v.after(mine.host); place(); sizes.observe(v); tell(); say('starting');
  }
  function leave() { if (!now) return; const { host, port, web, source, video } = now; now = null; sizes.unobserve(video); port.close(); host.remove(); if (web) up?.port.postMessage({ op: 'drop', source }); say(''); }
  /** `again`: seconds until it is worth another try; without, it stays as it is. */
  function fail(n, how, why, again) { spoilt.set(n.video, { src: n.src, until: again ? performance.now() + again * 1000 : Infinity }); leave(); say(how, why); }

  // ---- over the video ----
  /** Puts the frame exactly over the video, at the same height in the stack, so that the page's controls stay on top. */
  function place() {
    if (!now) return; const { video: v, host, shift } = now, s = getComputedStyle(v), full = v.getRootNode().fullscreenElement === v, a = v.getBoundingClientRect(), mine = s.rotate !== 'none' || s.scale !== 'none', whole = mine ? v.offsetParent || document.documentElement : v; let k = whole.offsetWidth ? (mine ? whole.getBoundingClientRect() : a).width / whole.offsetWidth : 1; const turned = mine || Math.abs(k - 1) > 0.01; if (Math.abs(k - 1) <= 0.01) k = 1; const dress = dressed(v, s), said = JSON.stringify(dress), bar = v.controls && (v.paused || performance.now() - moved < 3500) ? 'min(96px,34%)' : '0px' /* the browser's own controls are part of the video */, cut = worn(v)?.cut || [0, 0]; if (said !== now.dress) { now.dress = said; now.port.postMessage({ dress }); } const css = {
      all: 'initial', display: s.display === 'none' ? 'none' : 'block', visibility: s.visibility, position: full ? 'fixed' : 'absolute', margin: '0', padding: '0', border: '0', background: 'none', overflow: 'hidden', 'box-sizing': 'border-box', 'max-width': 'none', 'max-height': 'none', 'min-width': '0', 'min-height': '0', 'pointer-events': 'none', opacity: s.opacity, 'color-scheme': 'light', right: 'auto', bottom: 'auto',
      width: full ? '100vw' : `${turned ? v.offsetWidth : a.width}px`, height: full ? '100vh' : `${turned ? v.offsetHeight : a.height}px`, left: full ? '0' : `${(v.offsetLeft + shift[0]).toFixed(2)}px`, top: full ? '0' : `${(v.offsetTop + shift[1]).toFixed(2)}px`, 'z-index': full ? 'auto' : s.zIndex, transform: full ? 'none' : s.transform, 'transform-origin': s.transformOrigin, rotate: s.rotate, scale: s.scale, filter: dress[3] ? 'none' : s.filter /* browsers do not colour a frame in this way: it does that itself */, 'border-radius': s.borderRadius,
      'clip-path': bar !== '0px' || cut[0] || cut[1] ? `inset(${cut[0]}px ${cut[1]}px max(${cut[0]}px,${bar}))` : 'none' };
    const text = Object.entries(css).map(([k, x]) => `${k}:${x}!important`).join(';'); if (text !== now.style) host.style.cssText = now.style = text; if (!host.isConnected) return;
    if (full !== now.full) { now.full = full; if (full) { host.popover = 'manual'; host.showPopover(); } else { host.hidePopover(); host.removeAttribute('popover'); } } if (full) return;
    const b = host.getBoundingClientRect(), dx = (a.left - b.left) / k, dy = (a.top - b.top) / k; if (b.width && Math.abs(dx) + Math.abs(dy) > 0.1 && !now.again) { shift[0] += dx; shift[1] += dy; now.again = true; place(); if (now) now.again = false; } // the frame may be placed from another corner than the video
  }
  /** Where the video is now. */
  function tell(e) {
    if (!now) return; const v = now.video, b = v.buffered, t = v.currentTime; let to = t; for (let i = 0; i < b.length; i++) if (t >= b.start(i) - 0.1 && t <= b.end(i)) to = b.end(i);
    now.port.postMessage({ time: t, at: Date.now(), rate: v.playbackRate, paused: v.paused || v.ended, seeking: v.seeking || e?.type === 'seeking', stuck: v.readyState < 3, loaded: to, length: v.duration, loud: loud(v), cues: [...v.textTracks].filter((x) => x.mode === 'showing').flatMap((x) => [...x.activeCues || []].map((q) => q.text || '')) });
  }

  // ---- noticing videos ----
  const events = ['play', 'playing', 'pause', 'seeking', 'seeked', 'ratechange', 'volumechange', 'waiting', 'ended', 'emptied', 'loadeddata'], sizes = new ResizeObserver(() => place());
  function hear(e) {
    const v = e.composedPath()[0]; if (v?.localName !== 'video') return; note(v); if (['play', 'seeking', 'ratechange'].includes(e.type) && spoilt.get(v)?.until < Infinity) { spoilt.delete(v); tries.delete(v); }
    if (v === now?.video) tell(e); if (['play', 'playing', 'loadeddata', 'emptied'].includes(e.type)) look();
  }
  function note(v) { if (known.has(v)) return false; known.add(v); if (v.getRootNode() !== document) for (const n of events) on(v, n, hear); return true; } // events inside web components do not get out
  const search = (root) => { let any = false; for (const v of root.querySelectorAll('video')) any = note(v) || any; for (const e of root.querySelectorAll('*')) { const r = e.shadowRoot || e.localName.includes('-') && chrome.dom?.openOrClosedShadowRoot(e); if (r) any = search(r) || any; } return any; }, deep = () => { if (search(document)) look(); };
  /** hook.js knows of a video. In a closed web component one only hears of that. */
  const here = (e) => { e.stopImmediatePropagation(); const x = e.composedPath()[0], r = x.localName !== 'video' && chrome.dom?.openOrClosedShadowRoot(x); if (r ? search(r) : x.localName === 'video' && note(x)) look(); };
  const turn = () => { place(); look(); }, move = () => { const was = moved; moved = performance.now(); if (now?.video.controls && moved - was > 3000) place(); if (!up && moved - was > 300 && [...known].some((v) => v.currentSrc && worth(v))) carry(); }, probe = (e) => { e.stopImmediatePropagation(); heard = true; };
  function listen() {
    for (const n of events) on(document, n, hear, { capture: true }); on(document, 'lada:here', here, { capture: true }); on(document, PROBE, probe); on(document, 'lada:hook', asked); on(document, 'visibilitychange', look); on(document, 'DOMContentLoaded', deep);
    for (const n of ['fullscreenchange', 'resize']) on(window, n, turn, { capture: true }); on(window, 'pointermove', move, { capture: true, passive: true }); on(window, 'pagehide', leave); on(window, 'load', deep); if (!met) meet(); deep();
  }
  /** Once a second: a page that writes itself anew takes the listeners away, and some videos start without anything being heard of them. */
  function pulse() {
    if (!chrome.runtime?.id) { clearInterval(beat); clearInterval(timer); over.abort(); leave(); up?.host.remove(); return; } if (document.hidden) return; // the extension was reloaded: another copy of this takes over
    heard = false; document.dispatchEvent(new Event(PROBE)); if (!heard) listen(); let any = false; for (const v of document.getElementsByTagName('video')) any = note(v) || any; if (met && !now) talk.port2.postMessage({}); if (up && !up.host.isConnected) carry(); if (any) look();
  }
  globalThis.ladaPage = pulse; globalThis.ladaPlace = place; if (top === self) ask({ fresh: true }); listen(); look(); const beat = setInterval(pulse, 1000);

  // ---- for the button in the browser's bar ----
  function say(what, more) { const s = JSON.stringify([what, more]); if (s === status || (status === '' && !what)) return; status = s; ask({ status: what, more }); }
})();
