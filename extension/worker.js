// SPDX-License-Identifier: AGPL-3.0
// Knows whether the app is there and switched on for the browser. Only then do the scripts run in pages: those that improve videos
// while a part of that is on, and the button for downloading. Passes on to the app what somebody asks for with that button.
import { App } from './link.js';

const everywhere = { matches: ['<all_urls>'], allFrames: true, matchOriginAsFallback: true, runAt: 'document_start' }, sets = [
  { mark: 'ladaPage', wanted: (s) => s.restore || s.upscale || s.smooth, scripts: [{ id: 'hook', js: ['hook.js'], world: 'MAIN' }, { id: 'page', js: ['page.js'], world: 'ISOLATED' }] },
  { mark: 'berylButton', wanted: (_s, button) => button, scripts: [{ id: 'button', js: ['video.js', 'offer.js', 'button.js'], world: 'ISOLATED' }] }];
let app = null, asked = 0, turn = Promise.resolve(); const tokens = new Set(), buttons = async () => (await chrome.storage.local.get({ button: true })).button; // whether videos get the button

/** Asks the app how things stand, unless that is known. It is asked again whenever someone comes back to the browser or opens a page. */
function check() { if (app || Date.now() - asked < 1500) return; asked = Date.now(); app = new App({ message(m) { if (m.event === 'state') next(() => follow(m)); }, closed() { app = null; next(() => follow(null)); } }); }
const next = (fn) => { turn = turn.then(fn).catch((e) => console.warn(e)); return turn; };
async function follow(state) {
  if (state && state.extension !== chrome.runtime.getManifest().version && state.extension) { const { reloaded } = await chrome.storage.local.get('reloaded'); if (reloaded !== state.extension) { await chrome.storage.local.set({ reloaded: state.extension }); chrome.runtime.reload(); return; } } // the app brought a newer one
  await chrome.storage.session.set({ state }); chrome.action.setTitle({ title: !state ? 'Beryl is not running' : !state.on ? 'Beryl: switched off' : sets[0].wanted(state) ? 'Beryl: improving the videos you watch' : 'Beryl' }); if (!state) return;
  const there = new Set((await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id)), button = await buttons();
  for (const set of sets) {
    const on = state.on && set.wanted(state, button), known = set.scripts.filter((s) => there.has(s.id)).map((s) => s.id);
    if (on && !known.length) { await chrome.scripting.registerContentScripts(set.scripts.map((s) => ({ ...everywhere, ...s }))); await inject(set); } else if (!on && known.length) await chrome.scripting.unregisterContentScripts({ ids: known });
  }
}
/** Pages that are open already get the scripts too: enough for the button and for plain video files, others have to be loaded again to be improved. */
async function inject({ mark, scripts }) {
  await Promise.all((await chrome.tabs.query({})).filter((t) => /^https?:/.test(t.url || '') && !t.discarded).map(async ({ id: tabId }) => {
    try { const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: (mark) => !!globalThis[mark], args: [mark] }), frameIds = frames.filter((f) => !f.result).map((f) => f.frameId); if (frameIds.length) for (const { js, world } of scripts) await chrome.scripting.executeScript({ target: { tabId, frameIds }, files: js, world }); } catch { /* a page extensions may not touch */ }
  }));
}
chrome.storage.local.onChanged.addListener((c) => { if (c.button) next(async () => follow((await chrome.storage.session.get('state')).state)); });

/** What goes on in a tab, for the button and its window. */
async function note(tab, frame, s) {
  const k = 'tab' + tab, all = (await chrome.storage.session.get(k))[k] || {}; if (s?.status) all[frame] = s; else delete all[frame]; await chrome.storage.session.set({ [k]: all }); const on = Object.values(all).some((x) => x.status === 'on');
  await chrome.action.setBadgeText({ tabId: tab, text: on ? 'ON' : '' }).catch(() => {});
}
chrome.runtime.onMessage.addListener((m, sender, answer) => {
  if (sender.id !== chrome.runtime.id) return false; const tab = sender.tab?.id;
  if (m.mine) { tokens.add(m.mine); answer(true); } else if (m.is) answer(tokens.delete(m.is));
  else if (m.button) { check(); Promise.all([chrome.storage.session.get('state'), buttons()]).then(([{ state }, on]) => answer(!!state?.on && on)); return true; }
  else if (m.status !== undefined && tab) next(() => note(tab, sender.frameId, m)); else if (m.check) { check(); answer(true); } else if (m.fresh && tab) { next(() => chrome.storage.session.remove('tab' + tab)); check(); }
  else if (m.referer && tab) { // servers of video files often want to see which page asks
    const from = new URL(m.referer), value = new URL(m.url).origin === from.origin ? from.href.replace(/#.*/, '') : from.origin + '/', rule = { id: tab, condition: { tabIds: [tab], initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest'] }, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'referer', operation: 'set', value }, { header: 'origin', operation: 'remove' }] } };
    chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [tab], addRules: [rule] }).then(() => answer(true), () => answer(false)); return true;
  }
  return false;
});

// ---- downloading, and opening in the app ----
const web = (u) => /^https?:/i.test(u || ''), PERHAPS = /^(signIn|refused|absent|none|gone|country|other)$/; // answers that may be others for somebody who is signed in
/**
 * The sign-in at the websites a video comes from, as a cookies.txt. Only after somebody has pressed the button on that page, only when it
 * does not work without, and only for those addresses.
 */
async function signIn({ page, frame, lists, file }) {
  const own = [page, frame].filter(web), host = web(page) ? new URL(page).hostname : '', lines = new Set();
  for (const url of new Set([...own, ...lists, file].filter(web))) for (const c of await chrome.cookies.getAll({ url, partitionKey: {} }).catch(() => [])) {
    if (!c.name || /[\t\r\n]/.test(c.name + c.value) || (!own.includes(url) && /^(lax|strict)$/.test(c.sameSite))) continue; const at = c.partitionKey?.topLevelSite; if (at && !`.${host}`.endsWith(`.${new URL(at).hostname}`)) continue; // what the browser itself would not send from this page stays out
    lines.add([`${c.httpOnly ? '#HttpOnly_' : ''}${c.domain}`, c.domain[0] === '.' ? 'TRUE' : 'FALSE', c.path, c.secure ? 'TRUE' : 'FALSE', Math.round(c.expirationDate || 0), c.name, c.value].join('\t'));
  }
  return lines.size ? `# Netscape HTTP Cookie File\n${[...lines].join('\n')}\n` : '';
}
/** Everyone who asks for a video (offer.js) gets a connection of their own to the app: when they are gone, it stops looking. */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'offer' || port.sender.id !== chrome.runtime.id) return; const { tab, url } = port.sender; let app = null, want = null, signed = false, turn = 0, timer = 0, gone = false; const say = (m) => { if (!gone) port.postMessage(m); };
  const ask = (cookies = '') => app.send({ op: 'look', ask: ++turn, ...want, cookies }), open = () => { if (!gone) app = new App({ message: hear, closed() { if (gone) return; app = null; say({ away: true }); timer = setTimeout(open, 1500); } }); };
  async function hear(m) {
    if (m.event === 'state') { say({ there: true }); app.send({ op: 'follow' }); if (want) ask(); } else if (m.event === 'downloads') say({ downloads: m.list }); else if (m.event === 'taken') say({ taken: m.id || '', error: m.error }); else if (m.event === 'watching') say({ watching: true });
    else if (m.event === 'found' && m.ask === turn) { if (m.kind === 'failed' && !signed && PERHAPS.test(m.code)) { signed = true; const mine = turn, jar = await signIn(want); if (mine !== turn || !app?.open) return; if (jar) { ask(jar); return; } } want = null; say({ found: m }); }
  }
  port.onMessage.addListener((m) => {
    const look = m.look, text = (s) => String(s || '').slice(0, 8000); if (look) { want = { page: text(tab ? tab.url : look.page), frame: text(tab ? url : look.frame), lists: (Array.isArray(look.lists) ? look.lists : []).slice(0, 12).map(text), file: text(look.file), length: +look.length || 0, title: text(tab?.title || look.title) }; signed = false; if (app?.open) ask(); }
    else if (app?.open && m.take) app.send({ op: 'download', id: m.take, quality: m.quality }); else if (app?.open && m.watch) app.send({ op: 'watch', id: m.watch, time: +m.time || 0, unkept: chrome.extension.inIncognitoContext }); else if (app?.open && m.act) app.send({ op: 'act', id: m.act, what: m.what });
  });
  port.onDisconnect.addListener(() => { gone = true; clearTimeout(timer); app?.close(); }); open();
});

chrome.tabs.onUpdated.addListener((_t, c) => { if (c.status === 'loading') check(); });
chrome.tabs.onRemoved.addListener((tab) => { next(() => chrome.storage.session.remove('tab' + tab)); chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [tab] }); });
chrome.tabs.onActivated.addListener(check); chrome.windows.onFocusChanged.addListener(check); chrome.runtime.onStartup.addListener(check); chrome.runtime.onInstalled.addListener(check);
chrome.action.setBadgeBackgroundColor({ color: '#ffb05c' }); chrome.action.setBadgeTextColor({ color: '#2a1700' }); check();
