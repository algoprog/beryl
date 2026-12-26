// SPDX-License-Identifier: AGPL-3.0
// Runs in the page itself, before its own scripts. Pages hand their player video in pieces (Media Source Extensions); this gives a
// copy of each piece to the extension, and tells it of videos it can not see from outside. The page's functions do just what they did before.
(() => {
  const MOST = 256 << 20 /* bytes that may wait for the app */, HEAD = 1 << 20;
  /** Lets `fn(self, args, call)` stand in for a method. Seen from the page it is still the browser's own. */
  const wrap = (where, name, fn) => { const own = where?.[name]; if (typeof own === 'function') where[name] = new Proxy(own, { apply: (f, self, args) => fn(self, args, () => Reflect.apply(f, self, args)) }); }, quiet = (fn) => { try { fn(); } catch { /* never the page's problem */ } };
  const uid = () => Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36)).join('');

  /** `w`: this window, or that of an empty frame which the page is about to write its player into. */
  function install(w) {
    const { MediaSource, SourceBuffer, HTMLMediaElement } = w; if (!MediaSource || !SourceBuffer) return; const mark = Object.getOwnPropertySymbols(MediaSource.prototype).find((x) => x !== Symbol.toStringTag); if (mark) return MediaSource.prototype[mark](); // once for each window, which may go on with another document
    let bulk = null /* to the app */, talk = null /* to page.js */, off = false, n = 0, held = 0; const pieces = new Map() /* number -> message; until the app has it */, notes = [] /* the last addresses of videos, for page.js */, heads = new Map() /* source -> the header its pieces need */;
    const sources = new WeakMap() /* MediaSource -> its name */, buffers = new WeakMap() /* SourceBuffer -> its MediaSource's name */, roots = new Set() /* of web components */, loose = new Set() /* videos that play before they are in the page */;
    const nameOf = (ms) => { let s = sources.get(ms); if (!s) sources.set(ms, s = uid()); return s; }, tell = (m) => { notes.push(m); if (notes.length > 40) notes.shift(); talk?.postMessage(m); };
    const give = (m) => { if (off) return; m.n = ++n; pieces.set(n, m); held += m.bytes?.byteLength || 0; if (held > MOST) return stop(); bulk?.postMessage(m); }, stop = () => { off = true; pieces.clear(); held = 0; };
    /** The way to the app, also a second time: the page may have thrown the first away, or the app was not there yet. What it did not get comes now. */
    function open(port) {
      const again = off; off = false; bulk?.close(); bulk = port; port.onmessage = ({ data: m }) => { if (m.off) { if (port === bulk) stop(); } else { held -= pieces.get(m.got)?.bytes?.byteLength || 0; pieces.delete(m.got); } };
      if (again) resend(); else for (const m of pieces.values()) port.postMessage(m);
    }
    /** The app knows nothing of what came before. With the headers it can use what comes from now on. */
    const resend = () => { for (const [source, m] of heads) { give({ op: 'restart', source }); give({ ...m }); } };
    const meet = (e) => { e.stopImmediatePropagation(); talk?.close(); [talk] = e.ports; talk.onmessage = ({ data: m, ports: [p] }) => { if (p) open(p); else if (m.off) stop(); else if (m.heads) resend(); else quiet(seek); }; talk.postMessage({ hello: true }); for (const m of notes) talk.postMessage(m); };
    const listen = () => { w.document.addEventListener('lada:ports', meet); if (!talk) w.document.dispatchEvent(new w.Event('lada:hook')); }; Object.defineProperty(MediaSource.prototype, Symbol(), { value: listen });

    // ---- the pieces ----
    wrap(MediaSource.prototype, 'addSourceBuffer', (ms, args, call) => { const sb = call(); quiet(() => { if (/^video\//i.test(String(args[0]))) buffers.set(sb, nameOf(ms)); }); return sb; });
    wrap(SourceBuffer.prototype, 'appendBuffer', (sb, args, call) => {
      const source = buffers.get(sb); if (!source) return call(); const offset = sb.timestampOffset, d = args[0], r = call();
      quiet(() => { const b = w.ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d.slice(0), h = b.byteLength > 7 && new DataView(b), m = { op: 'append', source, offset, bytes: b }; if (h && (h.getUint32(4) === 0x66747970 || h.getUint32(0) === 0x1a45dfa3) && b.byteLength < HEAD) { heads.delete(source); heads.set(source, m); if (heads.size > 12) heads.delete(heads.keys().next().value); } give({ ...m }); }); return r;
    });
    wrap(SourceBuffer.prototype, 'abort', (sb, _a, call) => { const r = call(), source = buffers.get(sb); if (source) give({ op: 'restart', source }); return r; });
    wrap(SourceBuffer.prototype, 'remove', (sb, args, call) => { const r = call(), source = buffers.get(sb); if (source) quiet(() => give({ op: 'remove', source, from: +args[0], to: Math.min(+args[1], 1e15) })); return r; });
    wrap(MediaSource.prototype, 'endOfStream', (ms, args, call) => { const r = call(); if (!args.length && sources.has(ms)) give({ op: 'end', source: nameOf(ms) }); return r; });
    wrap(w.URL, 'createObjectURL', (_s, args, call) => { const url = call(); quiet(() => { if (args[0] instanceof MediaSource) tell({ url, source: nameOf(args[0]) }); }); return url; });
    // Chrome can play HLS lists by itself, but then nobody gets to see the pieces. Pages that can do it themselves do so when told no.
    wrap(HTMLMediaElement.prototype, 'canPlayType', (_v, args, call) => /mpegurl/i.test(String(args[0])) ? '' : call());
    quiet(() => Object.defineProperty(MediaSource, 'canConstructInDedicatedWorker', { get: () => false, configurable: true })); // pieces that go to a worker are out of reach

    // ---- videos page.js can not see: inside web components, and those that play before the page puts them in its place ----
    const show = (v) => v.dispatchEvent(new w.Event('lada:here', { bubbles: true, composed: true }));
    function seek() {
      for (const q of loose) { const v = q.deref(); if (!v || v.isConnected) loose.delete(q); if (v?.isConnected) show(v); }
      for (const q of roots) { const r = q.deref(); if (!r) roots.delete(q); else if (r.isConnected) for (const v of r.querySelectorAll('video')) show(v); }
    }
    wrap(w.Element.prototype, 'attachShadow', (_e, _a, call) => { const r = call(); quiet(() => roots.add(new WeakRef(r))); return r; });
    wrap(HTMLMediaElement.prototype, 'play', (v, _a, call) => { quiet(() => { if (v.localName !== 'video') return; if (!v.isConnected) loose.add(new WeakRef(v)); else if (v.getRootNode() !== v.ownerDocument) show(v); }); return call(); });

    // ---- frames and pages that are written by a script ----
    for (const f of ['open', 'write', 'writeln']) wrap(w.Document.prototype, f, (d, _a, call) => { const r = call(); if (d === w.document) quiet(listen); return r; }); // this takes every listener away
    for (const f of ['contentWindow', 'contentDocument']) quiet(() => { const was = Object.getOwnPropertyDescriptor(w.HTMLIFrameElement.prototype, f); Object.defineProperty(w.HTMLIFrameElement.prototype, f, { ...was, get: new Proxy(was.get, { apply: (get, self, args) => { const r = Reflect.apply(get, self, args); quiet(() => { const x = f === 'contentWindow' ? r : r?.defaultView; if (x?.document?.URL === 'about:blank') install(x); }); return r; } }) }); });
    listen();
  }
  install(window);
})();
