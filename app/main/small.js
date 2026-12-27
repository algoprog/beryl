// SPDX-License-Identifier: AGPL-3.0
// The small player: a window for the picture alone, in front of all others. The page opens it and moves the picture into it (ui/small.js), so
// the video goes on as it is. Here is where it is and how large, and that the big window is away meanwhile.
import { app, screen } from 'electron';

const mac = process.platform === 'darwin', PAGE = 'app://lada/small.html', LEAST = 150, USUAL = 432 * 243, EDGE = 20; // points: its shorter side at least; its area and its distance from the corner of the screen at first
const clamp = (v, lo, hi) => Math.min(Math.max(lo, hi), Math.max(lo, v));

/** Where a window for a picture of this shape (width by height) goes: as large as `was` and in the same corner, in full on the screen `area`. Without `was` at the bottom right. */
export function placeFor(shape, was, area) {
  const size = was ? was.width * was.height : USUAL; let w = Math.sqrt(size * shape), h = w / shape; const k = Math.max(LEAST / Math.min(w, h), Math.min(1, 0.9 * area.width / w, 0.9 * area.height / h)); w = Math.round(w * k); h = Math.round(h * k);
  const right = area.x + area.width - w, low = area.y + area.height - h, over = was && was.x + was.width / 2 > area.x + area.width / 2, under = was && was.y + was.height / 2 > area.y + area.height / 2;
  return { x: Math.round(clamp(!was ? right - EDGE : over ? was.x + was.width - w : was.x, area.x, right)), y: Math.round(clamp(!was ? low - EDGE : under ? was.y + was.height - h : was.y, area.y, low)), width: w, height: h };
}

export class Small {
  /** `kept`: { get(), set(bounds) } for its last place. `tell(what)` tells the page: "back" (the big window is wanted), "close", { over } (the mouse is over it, or not any more). `hidden`: for tests, nothing is to be seen. */
  constructor({ kept, tell, hidden }) {
    Object.assign(this, { kept, tell, hidden, big: null, window: null, shape: 16 / 9 });
    if (mac) { app.on('did-become-active', () => { if (!this.on) return; this.window.setFocusable(true); if (!hidden) this.window.focus(); }); app.on('did-resign-active', () => { if (this.on) this.window.setFocusable(false); }); } // keys are for it only while Beryl is the program in use: whoever writes something in another one and pauses the video here goes on writing there
  }
  get on() { return !!this.window && !this.window.isDestroyed(); }

  /** Before the page opens it. `shape`: of the picture, width by height. */
  async prepare(big, shape) { this.big = big; this.shape = clamp(shape || 16 / 9, 1 / 3, 3); if (big.isFullScreen()) { big.setFullScreen(false); await new Promise((r) => { big.once('leave-full-screen', () => setTimeout(r, 60)); setTimeout(r, 3000); }); } }
  /** Whether the page may open this address. */
  takes(url) { return url === PAGE && !this.on; }
  /** What the page may open, as Electron wants it said. Only a "panel" is in front of other programs in full screen on a Mac, and on every desktop. */
  get options() {
    const was = this.kept.get(), area = screen.getDisplayMatching(was || this.big.getBounds()).workArea;
    return { ...placeFor(this.shape, was, area), ...this.#least(), ...(mac && { type: 'panel' }), title: 'Beryl', show: false, frame: false, alwaysOnTop: true, minimizable: false, maximizable: false, fullscreenable: false, acceptFirstMouse: true, backgroundColor: '#000', webPreferences: { backgroundThrottling: false, spellcheck: false } };
  }
  #least() { const s = this.shape; return { minWidth: Math.round(LEAST * Math.max(1, s)), minHeight: Math.round(LEAST * Math.max(1, 1 / s)) }; }
  /** It is there, but nobody sees it yet. */
  made(w) {
    this.window = w; w.setAspectRatio(this.shape); w.setAlwaysOnTop(true, mac ? 'floating' : 'screen-saver'); if (mac) w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); else w.setMenuBarVisibility(false); w.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); w.webContents.on('will-navigate', (e) => { if (e.url !== PAGE) e.preventDefault(); });
    w.on('close', (e) => { if (this.ending || app.quitting) return; e.preventDefault(); this.tell('close'); }); w.on('closed', () => { clearInterval(this.timer); clearTimeout(this.soon); this.window = null; }); for (const n of ['move', 'resize']) w.on(n, () => { clearTimeout(this.soon); this.soon = setTimeout(() => this.#keep(), 400); });
  }
  /** The picture is in it now. */
  show() {
    const { window: w, big } = this; if (!this.on) return; if (!this.hidden) { w.show(); big.hide(); } let over = false, last = '';
    this.timer = setInterval(() => { const p = screen.getCursorScreenPoint(), b = w.getBounds(), now = p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height, at = `${p.x - b.x} ${p.y - b.y}`; if (now !== over || (now && at !== last)) this.tell({ over: now }); over = now; last = at; }, 120); // a window that is not in use hears nothing of the mouse by itself
  }
  #keep() { if (this.on && !this.from) this.kept.set(this.window.getBounds()); }
  /** Another video, or it was turned. */
  fit(shape) { if (!this.on) return; const w = this.window, was = w.getBounds(); this.shape = clamp(shape, 1 / 3, 3); const { minWidth, minHeight } = this.#least(); w.setAspectRatio(0); w.setMinimumSize(minWidth, minHeight); w.setBounds(placeFor(this.shape, was, screen.getDisplayMatching(was).workArea)); w.setAspectRatio(this.shape); }

  /** It is moved with the mouse, wherever it is taken: "grab", "move", "drop". */
  drag(what) {
    if (!this.on) return; const w = this.window; if (what === 'grab') { this.from = { mouse: screen.getCursorScreenPoint(), at: w.getBounds() }; return; } if (!this.from) return; const { mouse, at } = this.from, p = screen.getCursorScreenPoint(); let to = { ...at, x: at.x + p.x - mouse.x, y: at.y + p.y - mouse.y };
    if (what === 'drop') { this.from = null; const { workArea: a } = screen.getDisplayNearestPoint(p), room = 60; to = { ...to, x: clamp(to.x, a.x + room - to.width, a.x + a.width - room), y: clamp(to.y, a.y, a.y + a.height - room) }; /* some of it can always be taken hold of */ } w.setBounds(to); if (what === 'drop') this.#keep();
  }

  /** The picture is in the big window again. `quiet`: that one is not to come up. */
  end(quiet = false) { if (!this.on) return; this.#keep(); const { big, hidden } = this, seen = !quiet && !hidden && !big.isDestroyed(); if (seen) big.show(); this.ending = true; this.window.destroy(); this.ending = false; if (seen && mac) app.focus({ steal: true }); }
}
