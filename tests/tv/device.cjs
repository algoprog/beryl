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
const given = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) || '', level = +given('level'), can = Object.fromEntries([['large', '4k'], ['hevc'], ['hdr'], ['wrong'], ['slow']].map(([k, name = k]) => [k, given('can').includes(name)]));
// It says what it can't show: HEVC, unless it is one that can; and an older one, H.264 with a higher level.
const knows = (type) => (can.hevc || !/hvc1|hev1/.test(type)) && !(level && [...String(type).matchAll(/avc1\.[0-9a-f]{4}([0-9a-f]{2})/gi)].some((m) => parseInt(m[1], 16) > level)), known = MediaSource.isTypeSupported.bind(MediaSource), decodes = navigator.mediaCapabilities.decodingInfo.bind(navigator.mediaCapabilities);
MediaSource.isTypeSupported = (t) => knows(t) && known(t); navigator.mediaCapabilities.decodingInfo = async (o) => (knows(o.video?.contentType) && (can.hdr || !o.video?.transferFunction || o.video.transferFunction === 'srgb') ? decodes(o) : { supported: false, smooth: false, powerEfficient: false });
if (can.wrong) { const add = MediaSource.prototype.addSourceBuffer; MediaSource.prototype.addSourceBuffer = function (t) { if (/hvc1|hev1/.test(t)) throw new DOMException('It said that it can, and it can not', 'NotSupportedError'); return add.call(this, t); }; }
if (can.slow) { let n = 0; const get = window.fetch.bind(window); window.fetch = async (q, o) => { const url = String(q?.url || q); if (/(high|large)-\d+\.m4s/.test(url) && ++n > 6) await new Promise((ok) => { setTimeout(ok, 5000); }); return get(q, o); }; } // the first ones come at once, and then each takes longer than it lasts
const media = window.matchMedia.bind(window); window.matchMedia = (q) => (/dynamic-range|color-gamut/.test(q) ? { matches: can.hdr, media: q, addEventListener: nothing, removeEventListener: nothing, addListener: nothing, removeListener: nothing } : media(q));
window.cast = { __platform__: {
  queryPlatformValue: (k) => values[k], metrics: new Proxy({}, { get: () => nothing }),
  canDisplayType: (t) => { const codecs = /codecs="?([^";]+)/.exec(t)?.[1], w = +(/width=(\d+)/.exec(t)?.[1] || 0), h = +(/height=(\d+)/.exec(t)?.[1] || 0), fps = +(/framerate=([\d.]+)/.exec(t)?.[1] || 0); return w <= (can.large ? 3840 : 1920) && h <= (can.large ? 2160 : 1080) && fps <= 60 && (can.hdr || !/eotf=(smpte2084|arib)/.test(t)) && (codecs ? /^(avc1|mp4a|hvc1|hev1)/.test(codecs) && MediaSource.isTypeSupported(`${t.split(';')[0]}; codecs="${codecs}"`) : true); },
} };
