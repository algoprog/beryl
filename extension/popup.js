// SPDX-License-Identifier: AGPL-3.0
// The window under the button in the browser's bar: the same switches as in the app, what happens in this tab, and downloading its video
// or opening it in the app.
import { App } from './link.js';
import { picture } from './picture.js';

const $ = (s) => document.querySelector(s), [tab] = await chrome.tabs.query({ active: true, currentWindow: true }), order = ['on', 'starting', 'later', 'busy', 'locked', 'reload', 'failed', 'gone', 'off'], page = /^https?:/.test(tab?.url || ''); let state = null, here = {}, shown = '' /* the download the window is about */;
const texts = {
  none: ['Ready', 'Play a video on this page.'], away: ['Beryl is not running', 'It does the work, so it has to be open.'], off: ['Switched off', 'Videos play as they are.'], nothing: ['Nothing is chosen', 'Choose what to do with the picture.'],
  on: ['Improving this video', ''], starting: ['Preparing this video…', ''], later: ['Starts a little later', ''], busy: ['Waiting', 'Another video is being improved.'], locked: ['This video is copy-protected', 'It stays as it is.'], reload: ['Reload this page to start', 'It was opened before the switch was on.'], failed: ['This video stays as it is', ''], gone: ['Reload this page to start', 'Beryl was closed meanwhile.'], page: ['Not possible here', 'The browser keeps extensions out of this page.'],
};
function show() {
  const list = Object.values(here).sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status)), s = !state ? 'away' : !state.on ? 'off' : !(state.restore || state.upscale || state.smooth) ? 'nothing' : !page ? 'page' : list[0]?.status || 'none', [title, text] = texts[s];
  $('#now').dataset.status = s; $('#now strong').textContent = title; $('#now p').textContent = (['on', 'later', 'failed'].includes(s) && list[0].more) || text; $('#reload').hidden = !['reload', 'gone'].includes(s); $('#open').hidden = s !== 'away';
  $('#on').disabled = !state; $('#on').checked = !!state?.on; for (const i of document.querySelectorAll('#parts input')) { i.disabled = !state; i.checked = !!state?.[i.value]; } document.body.classList.toggle('off', !state?.on);
  $('#get').hidden = !state; $('#ways').hidden = !page || !$('#offer').hidden; $('.line').hidden = !state?.on;
}
const link = () => new App({ message(m) { if (m.event === 'state') { if (!state) app.send({ op: 'follow' }); state = m; show(); } else if (m.event === 'downloads') others(m.list); }, closed() { state = null; show(); setTimeout(() => { app = link(); }, 1500); } }); let app = link(); chrome.runtime.sendMessage({ check: true }).catch(() => {});
const tabKey = 'tab' + tab?.id, look = async () => { here = (await chrome.storage.session.get(tabKey))[tabKey] || {}; show(); }; chrome.storage.session.onChanged.addListener((c) => { if (c[tabKey]) look(); }); look();
$('#on').addEventListener('change', (e) => app.send({ op: 'set', on: e.target.checked })); for (const i of document.querySelectorAll('#parts input')) i.addEventListener('change', () => app.send({ op: 'set', [i.value]: i.checked }));
$('#reload').addEventListener('click', () => { chrome.tabs.reload(tab.id); close(); });

// ---- its video ----
document.adoptedStyleSheets = [berylOffer.sheet()];
/** What is being downloaded besides. */
function others(list) { $('#others').replaceChildren(...list.filter((d) => berylOffer.open.includes(d.state) && d.id !== shown).map((d) => { const row = document.createElement('div'), [name, far, bar] = ['b', 'span', 'i'].map((t) => document.createElement(t)); name.textContent = d.name; far.textContent = d.state === 'paused' ? 'paused' : d.state === 'waiting' ? 'waiting' : `${Math.floor(d.done * 100)}%`; bar.style.backgroundSize = `${d.done * 100}% 100%`; row.append(name, far, bar); return row; })); }
/** The video of this tab that somebody is most likely watching, in whichever frame of it. */
async function watched() {
  const all = { tabId: tab.id, allFrames: true }; let best = null; const lists = []; try { await chrome.scripting.executeScript({ target: all, files: ['video.js'] }); for (const { result: r, frameId } of await chrome.scripting.executeScript({ target: all, func: () => globalThis.beryl?.best() })) if (r) { lists.push(...r.lists); if (!best || r.worth > best.worth) best = { ...r, frameId }; } } catch { /* a page extensions may not touch: its address may be enough */ }
  return { file: '', length: 0, locked: false, frame: tab.url, title: tab.title, ...best, ...(!best?.worth && { lists: [...new Set(lists)].slice(0, 12) }), page: tab.url };
}
async function offer(straight) {
  $('#offer').hidden = false; show(); const want = await watched(), hold = () => want.worth ? chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [want.frameId] }, func: () => globalThis.beryl?.hold() }).then(([r]) => r?.result) : null; berylOffer($('#offer'), want, { straight, hold, changed: (id) => { shown = id; } });
}
const own = picture(tab?.id, watched); $('#picture').hidden = !page; chrome.storage.session.onChanged.addListener((c) => { if (c[tabKey]) own.again(); }); // a video has begun meanwhile
$('#download').addEventListener('click', () => offer(false)); $('#watch').addEventListener('click', () => offer(true));
const wanted = await chrome.storage.local.get({ button: true }); $('#button').checked = wanted.button; $('#button').addEventListener('change', (e) => chrome.storage.local.set({ button: e.target.checked }));
