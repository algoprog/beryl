// SPDX-License-Identifier: AGPL-3.0
// Stands in for AirPlay in the checks (engine/src/airplay has the same functions): a "TV" that fetches the video as a real one does, and whose time
// goes on when it has got something. There is no picture. BERYL_AIR: "none": nobody chooses a TV in the list; "refuses": the TV takes nothing but the list. It takes the
// last picture that is offered, as an old one does; BERYL_AIR_CAN: "high" or "large": the best up to that one.
let s = { tv: true, open: false, away: false, time: 0, length: 0, rate: 0, moving: 0, ready: false, ended: false, seeking: false, texts: 0 }, load = 0, pieces = [], have = new Map(), timer = null, last = 0, base = '', text = ''; const how = process.env.BERYL_AIR || '', asked = [], can = (process.env.BERYL_AIR_CAN || 'plain').split(' ');
const get = async (n) => { const r = await fetch(base + n); if (!r.ok) throw new Error(`${n}: ${r.status}`); asked.push(n); return n.endsWith('m3u8') || n.endsWith('vtt') ? r.text() : (await r.arrayBuffer()).byteLength; };
function tick() {
  const now = Date.now(), dt = (now - last) / 1000; last = now; const i = Math.floor(s.time / 2), mine = load; if (!s.ready) return; for (let k = i; k < Math.min(pieces.length, i + 3); k++) if (!have.has(k)) { have.set(k, false); get(pieces[k]).then(() => { if (mine === load) have.set(k, true); }, () => { if (mine === load) have.delete(k); }); break; }
  if (s.rate > 0 && have.get(i) && (how !== 'refuses' || !s.away)) { s.moving = 2; s.time = Math.min(s.length, s.time + dt * s.rate); if (s.time >= s.length) { s.ended = true; s.rate = 0; s.moving = 0; } } else s.moving = s.rate > 0 ? 1 : 0;
}
module.exports = {
  look() {}, begin() { clearInterval(timer); s = { ...s, open: false, away: false, time: 0, rate: 0 }; last = Date.now(); timer = setInterval(tick, 50); },
  choose() { setTimeout(() => { s.open = true; }, 200); setTimeout(() => { if (how === 'none') s.open = false; else s.away = true; }, 1500); setTimeout(() => { s.open = false; }, 2500); return true; },
  load(url, rate) { const mine = ++load; base = url.replace(/[^/]*$/, ''); have = new Map(); s = { ...s, ready: false, ended: false, seeking: false, time: 0, rate, error: undefined, texts: 0 }; (async () => { const m = await get('main.m3u8'), l = m.match(/^\w+\.m3u8$/gm), v = await get(l.find((n) => can.includes(n.split('.')[0])) || l.at(-1)); await get(/MAP:URI="([^"]+)"/.exec(v)[1]); if (mine !== load) return; pieces = v.match(/^\w+-\d+\.m4s$/gm); s.length = [...v.matchAll(/#EXTINF:([\d.]+)/g)].reduce((a, x) => a + +x[1], 0); s.time = +(/TIME-OFFSET=([\d.]+)/.exec(m)?.[1] || 0); s.texts = (m.match(/TYPE=SUBTITLES/g) || []).length; s.ready = true; })().catch((e) => { if (mine === load) s.error = e.message; }); },
  unload() { load++; s = { ...s, ready: false, rate: 0 }; }, rate(r) { s.rate = r; if (r > 0) s.ended = false; }, seek(t) { s.ended = false; s.seeking = true; setTimeout(() => { s.time = t; s.seeking = false; }, 150); }, text(n) { text = n; }, state: () => ({ ...s }), end() { load++; clearInterval(timer); timer = null; s = { ...s, away: false, open: false, ready: false, rate: 0 }; },
  /** For the checks. */ asked, get text1() { return text; }, tv(v) { Object.assign(s, v); },
};
