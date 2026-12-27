// SPDX-License-Identifier: AGPL-3.0
// The frame over a page's video: plays the improved picture from the app in step with the page's own video below. It is only to be
// seen while it has the right picture; before that, and whenever the app can not keep up, one sees the page's video.
import { App, greeted } from './link.js';
import { StreamSource } from './stream.js';
import { filterFor } from './tone.js';

const video = document.querySelector('video'), cues = document.querySelector('#cues'), clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const MOST = 14, FAR = 0.35, HIDDEN = 8000; // seconds: the longest run-up; further off than this it jumps; ms out of sight until the work stops

greeted((first, [port]) => {
  const { source } = first, place = crypto.randomUUID(); let { parts, area } = first, at = null /* where the page's video is */, stream = null, from = 0 /* the picture is made from here on */, running = false, shown = null, painted = false, stalls = 0, hidden = 0, busy = false, info = null, soon = 0, better = 0, played = 0, told = 0, rested = false, fast = false /* at such a speed there are pictures enough */, gap = 0 /* how far in front of the video that was when it was asked for */;
  let takes = 1 /* seconds the app needs until the first picture is there */, begun = 0, came = 0 /* when that was asked for, and when it came */, pace = [] /* how far the work was, and when */;
  const colours = filterFor('colours'); document.body.append(colours.el); const dress = ([fit, at, part, tone]) => { if (tone) colours.set(tone); Object.assign(video.style, { objectFit: fit, objectPosition: at, objectViewBox: part, filter: tone ? 'url(#colours)' : '' }); }; dress(first.dress); const key = (p) => `${p.restore} ${p.upscale} ${p.smooth}`;
  const app = new App({
    message(m, bytes) {
      if (m.event === 'state') { if (!begun && m.takes) takes = clamp(m.takes, 0.4, 8); step(); } else if (m.event === 'media') stream?.data(bytes); else if (m.event === 'free') { if (busy && !(m.playing && at?.paused)) { busy = false; begin(); } }
      else if (m.event === 'better') { if (running && !at.paused && performance.now() - better > 4000) { better = performance.now(); from = Math.max(m.time, wanted() + lead()); stream.start(from, true); } }
      else if (m.event === 'streamFailed' && m.busy) { if (m.stream === stream?.id) { stop(); busy = true; if (!m.soon) port.postMessage({ busy: true }); } } else stream?.event(m);
    },
    closed() { stop(); port.postMessage({ gone: true }); },
  });
  const engine = (cmd, a) => { app.send(cmd === 'stream' ? { op: 'stream', source, place, stream: a.stream, time: a.time, exact: a.exact, hevc: a.hevc, less: fast, area, paused: at.paused, loud: at.loud, width: size()[0], height: size()[1] } : { op: 'streamStop', place }); return Promise.resolve(); };
  const size = () => { const [w, h] = first.screen, k = Math.min(1, (parts.smooth && !fast ? 3200 : 3840) / Math.max(w, h)); return [Math.round(w * k), Math.round(h * k)]; };

  /** Seconds in front of a playing video the work begins, so that it is there in time: more after each time it was not. */
  const lead = () => Math.min(MOST, (takes * 1.1 + 0.4) * 1.3 ** Math.min(stalls, 6)) * at.rate;
  /** How many times faster than the video the work goes at the moment; 1 while that is not known. */
  const speed = () => { const [a, b] = [pace[0], pace.at(-1)]; return !a || b[0] - a[0] < 200 ? 1 : (b[1] - a[1]) / (b[0] - a[0]) * 1000 / at.rate; };
  /** Seconds that have to be ready before the picture is shown: fewer when the work goes fast. */
  const need = () => { const v = speed(); return ((v > 1.8 ? 0.35 : v > 1.25 ? 0.55 : 0.8) + 0.35 * Math.min(stalls, 4)) * at.rate; };
  /** The time of the page's video at this moment. */
  const wanted = () => at.paused || at.seeking || at.stuck ? at.time : at.time + (Date.now() - at.at) / 1000 * at.rate;
  function show(on) { if (on === shown) return; shown = on; video.classList.toggle('shown', on); port.postMessage({ shown: on, what: info && `${info.width} × ${info.height}, ${Math.round(info.fps)} fps` }); }
  function stop() { show(false); running = false; const s = stream; stream = null; if (s) { s.close(); video.removeAttribute('src'); video.load(); } }
  function fail(why, locked, again) { stop(); port.postMessage({ failed: why, locked, again }); }
  /** Has the picture made: from where the video is when it stands still, a little in front of it when it plays. */
  function begin(keep = false) {
    if (!at || !app.open || busy || hidden && performance.now() - hidden > HIDDEN) return; const t = wanted(); let to = at.paused ? t : t + lead(); if (!at.paused && !first.web && at.loaded > t) to = Math.min(to, Math.max(t + 0.4, at.loaded - 0.7)); if (at.length > 0) to = Math.min(to, Math.max(t, at.length - 0.3));
    if (!keep) { show(false); running = false; video.pause(); } if (!stream) stream = new StreamSource(video, { engine, path: 'feed:' + source, duration: Infinity, place }, { failed: (e) => fail(e.message, /copy-protected/.test(e.message)), info: (m) => { info = m; shown = shown === null ? null : !shown; show(!shown); }, grown: () => { grew(); step(); } });
    from = to; gap = to - t; painted = false; begun = performance.now(); came = 0; pace = []; stream.start(to, keep);
  }
  function grew() { const now = performance.now(), to = stream?.made; if (!(to > from + 0.01)) return; if (!came) { came = now; takes = clamp((now - begun) / 1000, 0.4, 12); } pace.push([now, to]); while (pace.length > 2 && now - pace[0][0] > 2500) pace.shift(); }
  /** The video has overtaken the work. Is a new start further ahead there sooner than the work can catch up? */
  function late(t) {
    const now = performance.now(); if (!came) return now - begun > Math.max(6000, 3000 * takes); if (now - came < 500) return false; const made = stream.made; if (!first.web && at.loaded - made < 1.6) return false; // it has all the page has loaded so far
    const [when, to] = pace[0], v = (made - to) / Math.max(0.5, (now - when) / 1000); return v < at.rate * 1.05 || (t + need() - made) / (v - at.rate) > lead() / at.rate;
  }
  /** Keeps in step. Called ten times a second, and whenever something happens. */
  function step() {
    if (!at || !app.open) return; if (busy) { if (rested && !at.paused) { rested = busy = false; begin(); } else rested ||= at.paused; return; } // it plays again: ask again
    if (hidden) { if (stream && performance.now() - hidden > HIDDEN) stop(); if (!stream) return; } const t = wanted(), still = at.paused || at.seeking || at.stuck; if (!stream) return begin(); if (performance.now() - told > 240) { told = performance.now(); app.send({ op: 'playhead', place, time: t, paused: at.paused, loud: at.loud }); }
    const [, to] = stream.span(t), ahead = stream.complete(t) ? 1e9 : to - t, there = video.currentTime, off = t - there; rested = at.paused;
    if (still) {
      if (at.paused || at.seeking) stalls = 0; if (!video.paused) video.pause(); if (ahead > 0.02) { soon = 0; running = true; if (Math.abs(off) > 0.002) { if (Math.abs(off) > FAR) painted = false; if (!video.seeking) video.currentTime = t; } else if (video.readyState >= 2 && !video.seeking) { painted = true; show(true); } return; }
      if (Math.abs(off) > FAR || !running) show(false); if (at.stuck && !at.paused && !at.seeking) return; // it waits for the network
      if (from > t + (at.paused ? 0.01 : lead() + 0.3) || t > from + 3 && to <= t) { soon ||= performance.now(); if (performance.now() - soon > 130) { soon = 0; begin(); } } return; // while someone drags the page's bar it does not start for every place
    }
    soon = 0; if (stalls > 8) return fail(at.length > 0 ? 'This computer can not keep up with it at the moment.' : 'Live, there is too little time to improve it.', false, 30);
    if (!running) {
      if (t < from - 0.03) { if (from - t > gap + 0.3) begin(); return; } // not there yet: the first picture waits for its time, unless someone jumped back
      if (ahead > (stream.complete(t) ? 0 : need())) { running = true; painted = false; if (Math.abs(off) > 0.05) video.currentTime = t + 0.03; video.playbackRate = at.rate; video.play().catch(() => {}); }
      else if (ahead <= 0 ? late(t) : t > from + 30) { stalls++; takes = Math.max(0.4, takes * 0.65); begin(); } return; // the first start is the slowest one
    }
    if (ahead < 0.04 && !(at.length > 0 && at.length - t < 0.3)) { if (t - played > 20) stalls = 0; stalls++; played = t; running = false; show(false); video.pause(); return; } // the page's own picture meanwhile
    if (Math.abs(off) > FAR) { show(false); painted = false; if (!video.seeking) video.currentTime = t + 0.03; } if (video.paused) video.play().catch(() => {});
    const rate = clamp(at.rate * (Math.abs(off) < 0.005 ? 1 : 1 + clamp(off * 2, shown ? -0.1 : -0.5, !shown ? 0.5 : off > 0.08 ? 0.3 : 0.1)), 0.1, 8); if (Math.abs(rate - video.playbackRate) > 0.002) video.playbackRate = rate; if (painted && Math.abs(off) < 0.03) show(true);
  }
  const paint = () => { painted = !video.seeking; video.requestVideoFrameCallback(paint); if (running && !shown) step(); }; video.requestVideoFrameCallback(paint); setInterval(step, 100); video.addEventListener('seeked', step);
  port.onmessage = ({ data: m }) => {
    if (m.dress) dress(m.dress); if (m.parts) { const other = key(m.parts) !== key(parts); parts = m.parts; if (other && stream && at) begin(!at.paused); } if (m.area) area = m.area; if (m.hidden !== undefined) { if (!m.hidden) hidden = 0; else hidden ||= performance.now(); }
    if (m.time !== undefined) { at = m; if (parts.smooth && fast !== m.rate >= 1.5) { fast = !fast; if (stream) begin(!m.paused); } const said = at.cues.join('\n').replace(/<[^>]*>/g, ''); if (cues.textContent !== said) cues.replaceChildren(...(said ? [Object.assign(document.createElement('span'), { textContent: said })] : [])); } step();
  };
  port.postMessage({ hello: true }); globalThis.lada = () => ({ wanted: at && wanted(), there: video.currentTime, shown, running, from, stalls, takes, busy, ahead: at && stream ? stream.end(wanted()) - wanted() : 0, info, at, rate: video.playbackRate, id: stream?.id }); // for looking into it
});
