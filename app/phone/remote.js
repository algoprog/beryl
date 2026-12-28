// SPDX-License-Identifier: AGPL-3.0
// The page on the phone: the remote of Beryl's window. It shows what the window tells it, and says what was tapped. The key is in the address, after
// the #, and in what this browser keeps. How the two talk: app/main/phone.js.
import { keysFor, lock, toBytes, toText, unlock } from './lock.js';

const $ = (s, root = document) => root.querySelector(s), clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v)), line = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const shapes = {
  play: '<path d="M7.5 5.2v13.6a.6.6 0 0 0 .92.5l10.6-6.8a.6.6 0 0 0 0-1L8.42 4.7a.6.6 0 0 0-.92.5Z" fill="currentColor"/>', pause: '<rect x="6.5" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.9" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none"/>',
  back: '<path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M9.6 10.2v4.6M12.6 11.7v1.6a1.5 1.5 0 0 0 3 0v-1.6a1.5 1.5 0 0 0-3 0Z" stroke-width="1.4"/>', on: '<path d="M20 12a8 8 0 1 1-2.6-5.9L20 8.5"/><path d="M20 4v4.5h-4.5"/><path d="M8.6 10.2v4.6M11.6 11.7v1.6a1.5 1.5 0 0 0 3 0v-1.6a1.5 1.5 0 0 0-3 0Z" stroke-width="1.4"/>',
  next: '<path d="M6 5.500v13l10-6.500Z" fill="currentColor"/><path d="M18.500 5.500v13"/>', before: '<path d="M18 5.500v13L8 12Z" fill="currentColor"/><path d="M5.500 5.500v13"/>', volume: '<path d="M11 5 6.500 8.800H3.500v6.400h3L11 19z"/><path d="M15 9a4.200 4.200 0 0 1 0 6M17.800 6.200a8.200 8.200 0 0 1 0 11.600"/>', muted: '<path d="M11 5 6.500 8.800H3.500v6.400h3L11 19z"/><path d="m21 9.500-5 5M16 9.500l5 5"/>',
  remote: '<rect x="7" y="2.800" width="10" height="18.400" rx="3"/><circle cx="12" cy="8.400" r="2.400"/><path d="M10.200 14.200h.01M13.800 14.200h.01M10.200 17.400h.01M13.800 17.400h.01" stroke-width="2.200"/>', list: '<path d="M4 6.500h16M4 11.500h10M4 16.500h8"/><path d="M16 13.200v6.200l5-3.100Z" fill="currentColor"/>', recent: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7.200V12l3.200 2.200"/>', link: '<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700l-1.500 1.500"/><path d="M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700l1.500-1.500"/>',
};
const setIcon = (b, name) => { if (b.dataset.icon !== name) { b.dataset.icon = name; b.innerHTML = line(shapes[name]); } };
function h(tag, props = {}, ...kids) { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (v === undefined || v === null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'style') e.style.setProperty(...v); else e.setAttribute(k, v === true ? '' : v); } e.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false)); return e; }
/** 75 -> 1:15, 3675 -> 1:01:15 */
function clock(s) { s = Math.max(0, Math.floor(s || 0)); const p = (n) => String(n).padStart(2, '0'), hr = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return hr ? `${hr}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`; }
const size = (b) => (b >= 9.95e8 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
/** What this browser keeps for the next time. In a private window that may be nothing. */
const kept = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* then not */ } } };
const phone = navigator.userAgent, alone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true, apple = /iPhone|iPod/.test(phone) || (/iPad|Macintosh/.test(phone) && navigator.maxTouchPoints > 1);
const name = /iPhone|iPod/.test(phone) ? 'iPhone' : apple ? 'iPad' : /SamsungBrowser/.test(phone) ? 'Samsung phone' : /Android/.test(phone) ? /Mobile/.test(phone) ? 'Android phone' : 'Android tablet' : 'Browser';

// ---- the two talk ----
const SILENT = 20000, SLOW = 7000, STALE = 6000; // milliseconds: no sign of life for so long, and it is gone; so long an answer may take; how old something that did not get through may be when it is said again
let me = null /* { id, key } */, was = '' /* what this phone was called before it read another code */, visit = null /* { name, to, from, sent, heard, source, last } */, tries = 0, timer = 0, words = [] /* what still has to be said */, saying = false;
function read() { const [id, key] = location.hash.slice(1).split('.'), old = (kept.get('beryl') || '').split('.'); if (id && key?.length === 22) { me = { id, key }; if (old[0] && old[0] !== id) was = old[0]; } else if (old[1]) { [me, was] = [{ id: old[0], key: old[1] }, '']; history.replaceState(null, '', `#${old.join('.')}`); } else me = null; }
const within = (ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; };
function end() { clearTimeout(timer); const v = visit; visit = null; v?.source?.close(); saying = false; }
/** Tries once more, at first at once and then less and less often. */
function again(at = Math.min(5000, 300 * 2 ** tries++)) { end(); if (tries > 2) note('away'); if (!document.hidden) timer = setTimeout(connect, at); /* otherwise once somebody looks at it */ }
async function connect() {
  end(); if (!me) { note('unknown'); return; } const v = visit = { sent: 0, heard: 0, last: Date.now() }; if (!state) note('looking');
  try {
    const salt = crypto.getRandomValues(new Uint8Array(12)), r = await fetch('visit', { method: 'POST', body: JSON.stringify({ id: me.id, salt: toText(salt) }), signal: within(SLOW), cache: 'no-store' }); if (visit !== v) return; if (r.status === 403) { end(); state = null; note('unknown'); return; } if (!r.ok) throw new Error(r.status);
    const a = await r.json(); if (visit !== v) return; [v.to, v.from] = keysFor(toBytes(me.key), salt, toBytes(a.salt)); v.name = a.visit; const s = v.source = new EventSource(`hear/${v.name}?${toText(lock(v.to, v.sent++, JSON.stringify({ do: 'hello', name, was })))}`);
    s.onmessage = (e) => { if (visit !== v) return; const t = unlock(v.from, v.heard++, toBytes(e.data)); if (t === null) { again(); return; } v.last = Date.now(); hear(JSON.parse(t)); }; s.onerror = () => { if (visit === v) again(); }; // (it would come back by itself, but not with new keys)
  } catch { if (visit === v) again(); }
}
/** Says something to Beryl, one thing after the other. Of what changes while somebody drags, only the newest is said. */
function say(what, ...rest) { const w = { do: what, ...rest[0] }; if (/^(seek|volume)$/.test(what)) words = words.filter((x) => x.w.do !== what || x.on); words.push({ w, at: Date.now() }); next(); }
async function next() {
  const v = visit, x = words[0]; if (saying || !x || !v?.heard) return; saying = x.on = true; let code = 0; try { code = (await fetch(`say/${v.name}/${v.sent}`, { method: 'POST', body: lock(v.to, v.sent++, JSON.stringify(x.w)), signal: within(SLOW), cache: 'no-store' })).status; } catch { /* nobody there */ }
  if (visit !== v) return; saying = false; if (code === 410 || code === 403) { x.on = false; again(0); return; } /* it was not heard: once more, after this */ words.shift(); if (code !== 200) { words = []; again(0); return; } next();
}
/** After the phone was in a pocket: is Beryl still there? */
function look() { if (document.hidden || !me) return; if (!visit?.heard) { tries = 0; again(0); return; } const { last } = visit; say('here'); const v = visit; setTimeout(() => { if (visit === v && v.last === last) { words = []; again(0); } }, 2500); }
document.addEventListener('visibilitychange', look); addEventListener('pageshow', (e) => { if (e.persisted) look(); }); addEventListener('online', look); addEventListener('hashchange', () => { read(); state = null; tries = 0; connect(); });
setInterval(() => { if (visit?.heard && Date.now() - visit.last > SILENT) again(0); }, 2000);

// ---- what Beryl says ----
let state = null, since = 0, asked = 0;
function hear(m) {
  if (m.anew) { state = m.anew; since = Date.now(); tries = 0; if (m.me) { kept.set('beryl', `${me.id}.${me.key}`); was = ''; move(m.also, m.me); } hold.time = hold.level = null; words = words.filter((x) => Date.now() - x.at < STALE); for (const x of words) x.on = false; show(); next(); }
  if (m.show && state) { if (m.show.now) { since = Date.now(); if (hold.time !== null && !hold.drag && Math.abs(m.show.now.time - hold.time) < 3) hold.time = null; } Object.assign(state, m.show); show(Object.keys(m.show)); }
  if (m.gone) { end(); state = null; me = null; kept.set('beryl', null); note('unknown'); } if (m.said) toast(m.said, m.bad); if (m.found && m.ask === asked) found(m.found);
}
/** The computer's name stays when its address in the network changes. So the page goes there, if this phone finds it by that name. */
async function move(also, word) { if (!also || location.origin === also || alone || move.tried) return; move.tried = true; try { const r = await fetch(`${also}/here`, { signal: within(4000), cache: 'no-store' }); if (r.ok && (await r.text()) === word) { end(); location.replace(`${also}/#${me.id}.${me.key}`); } } catch { /* it does not */ } }

// ---- instead of the remote ----
const notes = {
  looking: ['Looking for Beryl…'], away: ['Beryl does not answer', 'It has to be open on the computer, and this phone in the same Wi-Fi.'], unknown: ['Scan the code in Beryl', 'On the computer, choose “Phone as Remote…” in Beryl’s settings, and scan the code there with this phone’s camera.'],
  wait: ['Looking for Beryl…'], closed: ['Beryl’s window is closed', '', 'Open Beryl'], hidden: ['Beryl is hidden', 'Nothing of it can be seen or heard until somebody opens it on the computer.'], quit: ['Beryl was closed', 'Open it on the computer, and this goes on.'],
};
function note(which) { const [title, text = '', button = ''] = notes[which] || ['']; $('#note').hidden = !which; $('main').hidden = !!which; if (!which) return; if (which !== 'away') { document.title = 'Beryl'; $('h1').textContent = ''; rows('#playlist', []); rows('#recent', []); } /* no names then */ $('#note strong').textContent = title; $('#note span').textContent = text; const b = $('#note button'); b.hidden = !button; b.textContent = button; b.onclick = () => say('appear'); }
function toast(text, bad) { const t = $('#toast'); t.textContent = text; t.classList.toggle('bad', !!bad); t.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, 4500); }

// ---- the remote ----
const hold = { time: null, level: null, drag: false, until: 0 }, seek = $('#seek'), loud = $('#loud'), fill = (input) => input.style.setProperty('--at', `${(100 * (input.value - input.min)) / (input.max - input.min || 1)}%`);
/** Where the video is now. */
const time = () => { const { now, length } = state; return hold.time ?? clamp(now.time + (now.playing && !now.waiting ? ((Date.now() - since) / 1000) * now.rate : 0), 0, length || 0); };
/** `what`: only what this is about. */
function show(what) {
  const { view } = state; if (notes[view]) { note(view); return; } note(''); const v = view === 'player', all = !what, has = (...l) => all || l.some((k) => what.includes(k)); $('#remote').classList.toggle('idle', !v);
  if (has('view', 'title', 'note', 'bad')) { $('h1').textContent = v ? state.title : 'Nothing is playing'; const p = $('#what p'); p.textContent = v ? state.note : 'Choose a video under Playlist or Recent, or send a link.'; p.classList.toggle('bad', v && !!state.bad); document.title = v ? state.title : 'Beryl'; }
  if (v) {
    const { now, beside, sound, length } = state, b = $('#play'); if (has('view', 'now')) { setIcon(b, now.playing ? 'pause' : 'play'); b.setAttribute('aria-label', now.playing ? 'Pause' : 'Play'); } for (const e of [b, $('#back'), $('#on'), seek]) e.disabled = !(length > 0); if (has('view', 'beside')) { $('#before').disabled = !beside[0]; $('#next').disabled = !beside[1]; } if (has('view', 'length')) seek.max = length || 1; place();
    if (has('view', 'sound')) { $('#sound').hidden = sound.level === null; if (hold.level === null) loud.value = sound.muted ? 0 : sound.level ?? 0; fill(loud); const q = sound.muted || !sound.level; setIcon($('#mute'), q ? 'muted' : 'volume'); $('#mute').setAttribute('aria-label', q ? 'Sound on' : 'Mute'); }
  }
  if (has('list', 'at', 'view')) rows('#playlist', (state.list || []).map(([key, title, length]) => ({ key, title, length, now: key === state.at }))); if (has('recent')) rows('#recent', (state.recent || []).map(([key, title, at, length]) => ({ key, title, length, at }))); if (all) hint();
}
function place() { if (state?.view !== 'player' || $('main').hidden) return; const t = time(), { length } = state; if (!hold.drag) seek.value = t; fill(seek); const at = clock(t), left = `−${clock(Math.max(0, length - t))}`; if ($('#at').textContent !== at) { $('#at').textContent = at; seek.setAttribute('aria-valuetext', `${at} of ${clock(length)}`); } if ($('#left').textContent !== left) $('#left').textContent = left; }
setInterval(() => { if (hold.time !== null && !hold.drag && Date.now() > hold.until) hold.time = null; if (hold.level !== null && Date.now() > hold.quiet) { hold.level = null; if (state?.view === 'player') show(['sound']); } if (state && !document.hidden) place(); }, 200);
/** The video goes there. Until Beryl says so too, the knob stays where it was put. */
function to(t) { hold.time = clamp(t, 0, Math.max(0, state.length - 0.1)); hold.until = Date.now() + 3000; place(); }
seek.addEventListener('input', () => { hold.drag = true; hold.time = +seek.value; place(); }); seek.addEventListener('change', () => { hold.drag = false; to(+seek.value); say('seek', { time: hold.time }); });
loud.addEventListener('input', () => { hold.level = +loud.value; hold.quiet = Date.now() + 1200; fill(loud); setIcon($('#mute'), hold.level ? 'volume' : 'muted'); say('volume', { level: hold.level }); });
$('#play').addEventListener('click', () => { const { now } = state, t = time(); state.now = { ...now, playing: !now.playing, waiting: !now.playing, time: t }; since = Date.now(); say(now.playing ? 'pause' : 'play'); show(['now']); });
for (const [id, by] of [['#back', -10], ['#on', 10]]) { setIcon($(id), id.slice(1)); $(id).addEventListener('click', () => { to(time() + by); say('seek', { time: hold.time }); }); }
for (const [id, what] of [['#before', 'previous'], ['#next', 'next']]) { setIcon($(id), id.slice(1)); $(id).addEventListener('click', () => say(what)); } $('#mute').addEventListener('click', () => { const { muted, level } = state.sound; say('mute', { on: !(muted || !level) }); });

// ---- the lists ----
function rows(where, l) {
  const ul = $(`${where} ul`), text = JSON.stringify(l); if (ul.dataset.is === text) return; ul.dataset.is = text;
  ul.replaceChildren(...l.map((x) => h('li', {}, h('button', { class: x.now ? 'now' : null, 'aria-current': x.now ? 'true' : null, onclick: () => { say('open', { key: x.key }); tab('remote'); } }, h('b', {}, x.title), x.length ? h('small', {}, x.now ? 'On now' : x.at > 20 ? `${clock(x.at)} of ${clock(x.length)}` : clock(x.length)) : x.now ? h('small', {}, 'On now') : null, x.at > 20 && x.length ? h('i', { style: ['--at', `${Math.min(100, (100 * x.at) / x.length)}%`] }) : null))));
}

// ---- links ----
const field = $('#link input'), looking = $('#looking'), card = $('#found'), working = (text, bad = false) => { card.hidden = true; $('#link form button').classList.add('primary'); looking.hidden = !text; looking.textContent = text; looking.classList.toggle('bad', bad); }; let slow = 0;
/** Of what was pasted only the address counts: some apps put words around it. */
const addressIn = (t) => /https?:\/\/[^\s<>"]+/i.exec(t)?.[0] || (/^([\w-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(t.trim()) ? t.trim() : '');
$('#link form').addEventListener('submit', (e) => { e.preventDefault(); const address = addressIn(field.value); if (!address) { working('That is no address. It begins with https://', true); return; } field.value = address; field.blur(); seekOut('find', { address }); }); field.addEventListener('focus', () => field.select());
/** Asks Beryl to look something up. */
function seekOut(what, more) { working('Looking for the video…'); clearTimeout(slow); slow = setTimeout(() => working('Still looking. The first time takes longer, because Beryl has to fetch the program that finds videos.'), 9000); say(what, { ...more, ask: ++asked }); }
function found(f) {
  clearTimeout(slow); if (f.error !== undefined) { working(f.error, true); return; } working(''); card.hidden = false; $('#link form button').classList.remove('primary'); /* the next step is below */ const pick = h('select', { 'aria-label': 'Quality' }, f.qualities.map(([id, text, bytes]) => h('option', { value: id }, bytes ? `${text} · ${size(bytes)}` : text))), many = !!f.entries, tell = (how) => { say(many ? 'all' : 'get', { how, id: f.id, quality: pick.value }); if (how === 'play') tab('remote'); }; pick.value = f.quality;
  const play = h('button', { class: 'primary', onclick: () => tell('play') }, many ? 'Play All' : 'Play'), keep = h('button', { onclick: () => tell('download') }, many ? `Download All ${f.count}` : 'Download'), fits = () => { play.disabled = pick.value === 'sound'; }; pick.addEventListener('change', fits); fits();
  card.replaceChildren(h('strong', {}, f.title), h('p', {}, many ? `${f.count} videos` : [f.site, f.length && clock(f.length)].filter(Boolean).join(' · ')), pick, h('div', { class: 'two' }, play, keep), many ? h('ul', {}, f.entries.map(([title, length], n) => h('li', {}, h('button', { onclick: () => { $('#link').scrollTop = 0; seekOut('entry', { id: f.id, n }); } }, h('b', {}, title), length ? h('small', {}, clock(length)) : null)))) : '');
}

// ---- the bar ----
const tabs = [['remote', 'Remote', 'remote'], ['playlist', 'Playlist', 'list'], ['recent', 'Recent', 'recent'], ['link', 'Link', 'link']]; $('nav').append(...tabs.map(([id, text, i]) => { const b = h('button', { role: 'tab', 'aria-controls': id, onclick: () => tab(id) }); b.innerHTML = line(shapes[i]); b.append(text); return b; }));
function tab(id) { for (const [n, [t]] of tabs.entries()) { $(`#${t}`).hidden = t !== id; $('nav').children[n].setAttribute('aria-selected', t === id); } if (id === 'playlist') $('#playlist .now')?.scrollIntoView({ block: 'center' }); }
/** Said once: how it gets to the home screen. */
function hint() { const p = $('#keep'); if (alone || kept.get('told') || !/iPhone|iPad|Android/.test(`${name} ${phone}`)) return; $('span', p).textContent = apple ? 'Keep it at hand: tap Share, then “Add to Home Screen”.' : 'Keep it at hand: open the menu ⋮, then “Add to Home screen”.'; p.hidden = false; $('button', p).onclick = () => { p.hidden = true; kept.set('told', '1'); }; }

tab('remote'); read(); connect();
