// SPDX-License-Identifier: AGPL-3.0
// The media keys, the buttons on headphones, and the small player that the system has in its own controls and on the lock screen. That one
// says "Beryl" and nothing about the video: without this Chromium would put the file's name there.

/** `may()`: whether they do anything now: not while Beryl is hidden. `go(1 | -1)`: what the buttons for the next one and the one before do. */
export function mediaKeys(player, may, go) {
  const { mediaSession: m } = navigator, does = { play: () => player.play(), pause: () => player.pause(), stop: () => player.pause(), nexttrack: () => go(1), previoustrack: () => go(-1) };
  m.metadata = new MediaMetadata({ title: 'Beryl', artist: '\u00a0' /* where there is none, an address is shown */ }); m.setPositionState({ duration: 0 }); /* nor how long the video is */ for (const [what, fn] of Object.entries(does)) m.setActionHandler(what, () => { if (may()) fn(); });
  player.addEventListener('change', () => { const now = !player.file?.info || player.error ? 'none' : player.playing ? 'playing' : 'paused' /* also while it waits for the engine: a pause is meant then */; if (m.playbackState !== now) m.playbackState = now; });
}
