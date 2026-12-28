// SPDX-License-Identifier: AGPL-3.0
// The media keys, the buttons on headphones, and the small player that the system has in its own controls and on the lock screen. That one
// says "Beryl" and nothing about the video: without this Chromium would put the file's name there.

/** Seconds of nothing, as a sound file. */
function silence(seconds) { const n = 8000 * seconds, b = new DataView(new ArrayBuffer(44 + n)), put = (at, s) => { for (const [i, c] of [...s].entries()) b.setUint8(at + i, c.charCodeAt(0)); }; put(0, 'RIFF'); b.setUint32(4, 36 + n, true); put(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 8000, true); b.setUint32(28, 8000, true); b.setUint16(32, 1, true); b.setUint16(34, 8, true); put(36, 'data'); b.setUint32(40, n, true); new Uint8Array(b.buffer, 44).fill(128); return URL.createObjectURL(new Blob([b.buffer], { type: 'audio/wav' })); }

/** `may()`: whether they do anything now: not while Beryl is hidden. `go(1 | -1)`: what the buttons for the next one and the one before do. */
export function mediaKeys(player, may, go) {
  const { mediaSession: m } = navigator, does = { play: () => player.play(), pause: () => player.pause(), stop: () => player.pause(), nexttrack: () => go(1), previoustrack: () => go(-1) };
  m.metadata = new MediaMetadata({ title: 'Beryl', artist: '\u00a0' /* where there is none, an address is shown */ }); m.setPositionState({ duration: 0 }); /* nor how long the video is */ for (const [what, fn] of Object.entries(does)) m.setActionHandler(what, () => { if (may()) fn(); });
  player.addEventListener('change', () => { const now = !player.file?.info || player.error ? 'none' : player.playing ? 'playing' : 'paused' /* also while it waits for the engine: a pause is meant then */; if (m.playbackState !== now) m.playbackState = now; });
  // The keys only come to somebody who is heard. While a TV shows the video, that is a sound that says nothing
  let still = null; player.addEventListener('change', () => { const on = !!player.tv && player.playing; if (on && !still) { still = new Audio(silence(12)); still.loop = true; } if (!still) return; if (!player.tv) { still.pause(); URL.revokeObjectURL(still.src); still.removeAttribute('src'); still = null; } else if (on && still.paused) still.play().catch(() => {}); else if (!on && !still.paused) still.pause(); });
}
