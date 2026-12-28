// SPDX-License-Identifier: AGPL-3.0
// What a Chromecast has for the page that shows videos: a socket to the device, some values, and what its screen can show. The page is Google's.
const { ipcRenderer } = require('electron');
const Real = window.WebSocket; class Socket extends EventTarget {
  constructor(url, kinds) { if (!/\/v2\/ipc$/.test(url)) return new Real(url, kinds); super(); this.url = url; this.readyState = 0; this.binaryType = 'blob'; ipcRenderer.on('ipc', (e, data) => this.#tell('message', { data })); setTimeout(() => { this.readyState = 1; this.#tell('open'); }, 5); }
  #tell(type, more) { const e = Object.assign(new Event(type), more); this[`on${type}`]?.(e); this.dispatchEvent(e); }
  send(data) { ipcRenderer.send('ipc', data); }
  close() { this.readyState = 3; }
}
for (const [k, n] of [['CONNECTING', 0], ['OPEN', 1], ['CLOSING', 2], ['CLOSED', 3]]) { Socket[k] = n; Socket.prototype[k] = n; } window.WebSocket = Socket;
const values = { 'port-for-web-server': '8008' }, nothing = () => {};
window.cast = { __platform__: {
  queryPlatformValue: (k) => values[k], metrics: new Proxy({}, { get: () => nothing }),
  canDisplayType: (t) => { const codecs = /codecs="?([^";]+)/.exec(t)?.[1], w = +(/width=(\d+)/.exec(t)?.[1] || 0), h = +(/height=(\d+)/.exec(t)?.[1] || 0), fps = +(/framerate=([\d.]+)/.exec(t)?.[1] || 0); return w <= 1920 && h <= 1080 && fps <= 60 && (codecs ? /^(avc1|mp4a)/.test(codecs) && MediaSource.isTypeSupported(`${t.split(';')[0]}; codecs="${codecs}"`) : true); },
} };
const level = +(process.argv.find((a) => a.startsWith('--level='))?.slice(8) || 0); if (level) { // an older one says that it can't show what has a higher level
  const knows = (type) => ![...String(type).matchAll(/avc1\.[0-9a-f]{4}([0-9a-f]{2})/gi)].some((m) => parseInt(m[1], 16) > level), known = MediaSource.isTypeSupported.bind(MediaSource), can = navigator.mediaCapabilities.decodingInfo.bind(navigator.mediaCapabilities);
  MediaSource.isTypeSupported = (t) => knows(t) && known(t); navigator.mediaCapabilities.decodingInfo = async (o) => (knows(o.video?.contentType) ? can(o) : { supported: false, smooth: false, powerEfficient: false });
}
