// SPDX-License-Identifier: AGPL-3.0
// Which qualities a video on the web comes in. Websites offer dozens of versions of each; here is one for each size, the one that suits
// this app and other players best, together with the sound that goes with it.
const WIDE = [[144, 256], [240, 426], [360, 640], [480, 854], [540, 960], [720, 1280], [1080, 1920], [1440, 2560], [2160, 3840], [4320, 7680]];
const CODECS = { h264: 5, unknown: 4, hevc: 3, vp9: 2, av1: 1 }; // the first ones play everywhere; the last one costs a computer without a decoder for it the most
const FITS_MP4 = /^(h264|hevc|vp9|av1|unknown|aac|mp3|opus|ac3|eac3|flac|alac|)$/;

export function codecOf(name) {
  const n = String(name || '').toLowerCase(); if (!n) return 'unknown'; if (n === 'none') return ''; for (const [k, re] of [['h264', /^(avc|h\.?264)/], ['hevc', /^(hev|hvc|dvh|h\.?265)/], ['vp9', /^(vp0?9)/], ['vp8', /^(vp0?8)/], ['av1', /^(av0?1)/], ['mp3', /^(mp3|mp4a\.(6b|69|40\.34))/], ['aac', /^(mp4a|aac)/], ['opus', /^opus/], ['eac3', /^(ec-?3|eac3)/], ['ac3', /^(ac-?3)/], ['vorbis', /^vorbis/], ['flac', /^flac/]]) if (re.test(n)) return k; return n.split('.')[0];
}
/** The usual name for a size: 1080 also for 1920 x 804, and for an upright 1080 x 1920. 0 when the size is not known. */
export function stepOf(width, height) { const long = width && height ? Math.max(width, height) : 0, short = width && height ? Math.min(width, height) : height || 0; if (!short) return 0; return (WIDE.find(([s, w]) => short <= s * 1.08 && long <= w * 1.08) || WIDE.at(-1))[0]; }
const usable = (f) => f.url && !f.has_drm && f.ext !== 'mhtml' && /^(https?|m3u8(_native)?|http_dash_segments)$/.test(f.protocol || 'https') && !/storyboard/.test(f.format_note || '');
const plain = (f) => /^https?$/.test(f.protocol || 'https') && !f.fragments, bytes = (f, length) => f ? f.filesize || f.filesize_approx || (f.tbr && length ? Math.round(f.tbr * 125 * length) : 0) : 0;
const isSound = (f) => f.vcodec === 'none' || /^(m4a|mp3|aac|opus|ogg|oga|weba|wav|flac)$/.test(f.ext || ''), bestSound = (sounds, near) => best(sounds, (x) => x.language_preference ?? -1, (x) => /drc/i.test(`${x.format_id} ${x.format_note || ''}`) ? 0 : 1, (x) => (x.audio_channels || 2) <= 2 ? 1 : 0, (x) => ({ aac: 3, unknown: 2, mp3: 2, opus: 1 })[codecOf(x.acodec)] ?? 0, (x) => !near || plain(x) === plain(near) ? 1 : 0);
const best = (list, ...by) => list.reduce((a, b) => { for (const f of by) { const x = f(a), y = f(b); if (x !== y) return y > x ? b : a; } return b; }); // the later one where all is equal: yt-dlp puts the better ones last

/**
 * `info`: what yt-dlp says about a video. Returns [{ id, label, step, width, height, fps, bytes, picture, sound }], the largest first. `sound`
 * is null where it is in the same file, or where there is none.
 */
export function qualities(info) {
  const all = (info.formats || (info.url ? [info] : [])).filter(usable), length = info.duration || 0, pictures = all.filter((f) => !isSound(f)), sounds = all.filter((f) => f.vcodec === 'none' && f.acodec !== 'none'), sizes = new Map();
  for (const f of pictures) { const s = stepOf(f.width, f.height), k = s || `? ${f.format_note || f.format || f.format_id}`; sizes.set(k, [...(sizes.get(k) || []), f]); }
  const out = [...sizes.values()].map((l) => {
    const f = best(l, (x) => x.dynamic_range && x.dynamic_range !== 'SDR' ? 0 : 1, (x) => (x.language_preference ?? -1) >= 0 ? 1 : 0, (x) => (x.fps || 30) > 40 ? 1 : 0, (x) => CODECS[codecOf(x.vcodec)] ?? 0, (x) => plain(x) ? 1 : 0, (x) => x.acodec !== 'none' ? 1 : 0);
    const sound = f.acodec === 'none' && sounds.length ? bestSound(sounds, f) : null;
    const step = stepOf(f.width, f.height), fast = (f.fps || 0) > 40, hdr = f.dynamic_range && f.dynamic_range !== 'SDR', size = bytes(f, length) + (sound ? bytes(sound, length) : 0);
    return { id: [f, sound].filter(Boolean).map((x) => x.format_id).join('+'), label: step ? `${step}p${fast ? Math.round(f.fps) : ''}${hdr ? ' HDR' : ''}` : '', step, width: f.width || 0, height: f.height || 0, fps: f.fps || 0, bytes: size, picture: f, sound };
  }).sort((a, b) => b.step - a.step || b.bytes - a.bytes);
  const good = out.filter((q) => q.step >= 240 || !q.step); return good.length > 2 ? good : out;
}
/**
 * Only the sound: { id: "sound", label, step: 0, bytes, sound, only: true }, or null when nothing says that there is any. Where a website
 * has none by itself, it is taken out of a small video; `bytes` is 0 then, because nobody knows what will be left of that.
 */
export function soundOf(info) {
  const all = (info.formats || (info.url ? [info] : [])).filter(usable).filter((f) => f.acodec !== 'none'), sounds = all.filter(isSound), low = all.filter((f) => stepOf(f.width, f.height) <= 480); if (!all.length) return null;
  const f = sounds.length ? bestSound(sounds) : low.length ? best(low, (x) => x.height || 0) : best(all, (x) => -(x.height || 0)); return { id: 'sound', label: 'Sound', step: 0, bytes: sounds.length ? bytes(f, info.duration || 0) : 0, sound: f, only: true };
}
/** What a downloaded video is put into. */
export const containerOf = (q) => FITS_MP4.test(codecOf(q.picture.vcodec)) && FITS_MP4.test(codecOf(q.picture.acodec)) && (!q.sound || FITS_MP4.test(codecOf(q.sound.acodec))) ? 'mp4' : 'mkv';

/** How a version is read while it plays (web.js): one file, or many small ones by their list. */
export function sourceOf(f, info) {
  const headers = {}; for (const [k, v] of Object.entries(f.http_headers || info.http_headers || {})) if (!/^(sec-|accept-encoding$|host$|cookie$|range$)/i.test(k)) headers[k] = v;
  if (f.fragments?.length) return { kind: 'list', headers, fragments: f.fragments.map((x) => ({ url: x.url || new URL(x.path, f.fragment_base_url).href, seconds: x.duration || 0 })), cookies: f.cookies };
  if (/^m3u8/.test(f.protocol)) return { kind: 'hls', headers, url: f.url, text: f.hls_media_playlist_data, cookies: f.cookies }; return { kind: 'file', headers, url: f.url, cookies: f.cookies };
}
