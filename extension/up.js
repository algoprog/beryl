// SPDX-License-Identifier: AGPL-3.0
// An invisible frame in the page: carries the video's pieces to the app, and fetches the parts of web files the app asks for.
import { App, greeted } from './link.js';

const FIRST = 1 << 18; // bytes of a web file that are fetched to see what it is: few, so that a slow website is soon asked for what is needed

greeted((_m, [bulk, page]) => {
  const files = new Map() /* web files: name -> { url, size, whole } */, waiting = []; let there = false; const no = (why) => Object.assign(new Error(why), { final: true });
  const app = new App({
    message(m) { if (m.event === 'state') { if (!there) { there = true; for (const x of waiting.splice(0)) send(...x); } page.postMessage({ state: m }); } else if (m.event === 'want') want(m); else if (m.event === 'lost') page.postMessage(m); },
    closed() { bulk.postMessage({ off: true }); page.postMessage({ gone: true }); },
  });
  const send = (m, b, sent) => { if (!there) return waiting.push([m, b, sent]); app.send(m, b); sent?.(); };
  bulk.onmessage = ({ data: { bytes, n, ...m } }) => { if (['append', 'restart', 'remove', 'end'].includes(m.op)) send(m, bytes, () => bulk.postMessage({ got: n })); }; // this comes from the web page: nothing else gets through
  page.onmessage = ({ data: m }) => { if (m.op === 'web') web(m); else { files.delete(m.source); send(m); } };

  // ---- a file on the web ----
  const get = (f, range) => fetch(f.url, { credentials: 'include', cache: 'no-store', headers: { Range: range } });
  async function web({ source, url, from }) {
    const f = { url, size: 0, whole: false }; files.set(source, f);
    try {
      await chrome.runtime.sendMessage({ referer: from, url }); const r = await get(f, `bytes=0-${FIRST - 1}`); if (!r.ok) throw (r.status < 500 ? no : Error)(`the website answered ${r.status}`); if (/mpegurl|dash\+xml|text\/html/i.test(r.headers.get('content-type') || '')) throw no('it is not a video file');
      const total = /\/(\d+)\s*$/.exec(r.headers.get('content-range') || ''); f.whole = r.status !== 206 || !total; f.size = +(f.whole ? r.headers.get('content-length') : total[1]) || 0; if (!f.size) throw new Error('its length is not known'); if (files.get(source) !== f) return;
      send({ op: 'file', source, size: f.size, until: f.whole ? f.size : FIRST }); await pour(source, r, 0); // a server that knows no ranges sends all of it, from the start
    } catch (e) { if (files.get(source) === f) page.postMessage({ event: 'unread', source, why: e.message, final: e.final }); }
  }
  async function pour(source, r, at) {
    const reader = r.body.getReader(); let parts = [], n = 0, sent = 0; const out = () => { sent = performance.now(); if (!n) return; const b = new Uint8Array(n); let i = 0; for (const p of parts) { b.set(p, i); i += p.length; } send({ op: 'data', source, at }, b); at += n; parts = []; n = 0; };
    while (true) { const { value, done } = await reader.read(); if (!files.has(source)) { reader.cancel().catch(() => {}); return; } if (done) break; parts.push(value); n += value.length; if (n >= 1 << 19 || performance.now() - sent > 120) out(); } out(); // from a slow website a little at a time, not half a megabyte after a long wait
  }
  async function want({ source, at, until }) {
    const f = files.get(source); if (!f || f.whole) return;
    for (let i = 0; i < 3; i++) try { const r = await get(f, `bytes=${at}-${until - 1}`); if (r.status !== 206) throw new Error(String(r.status)); await pour(source, r, at); return; } catch { await new Promise((r) => setTimeout(r, 400 << i)); if (!files.has(source)) return; }
    page.postMessage({ event: 'unread', source, why: 'the website stopped sending it' });
  }
});
