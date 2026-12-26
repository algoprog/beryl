// SPDX-License-Identifier: AGPL-3.0
// Draws styled subtitles (ASS) with libass, away from the page's own thread. ass.js is the page's side of it.
import { COLOR_CONVERSIONS, IDENTITY_MATRIX, LIBASS_YCBCR_MATRIX } from './jassub/color-conversions.js';
import libass from './jassub/jassub-worker-modern.js';
import { WebGL2Renderer } from './jassub/renderers/webgl2-renderer.js';

const WIDE = 'Arial Unicode MS'; // has the letters of nearly every script, for those that a font lacks
let ass, gl, malloc, stored, at = -1, fonts = 0, wide = false; const asked = new Set();

/** libass only says in its log which font it does not have. */
function log(text) {
  const m = /fontselect:[^(]+: \(([^,]*), \d+, \d+\)/.exec(text); if (!m) return; const name = m[1].trim();
  if (name && !asked.has(name.toLowerCase())) { asked.add(name.toLowerCase()); postMessage({ font: name }); } else if (!wide && text.includes('failed to find')) { wide = true; postMessage({ font: WIDE, wide: true }); }
}
async function open({ canvas, header, size, colour }) {
  gl = new WebGL2Renderer(canvas); const m = await libass({ __workerUrl: '', __url: '', __poolSize: 0, __out: log }); malloc = m._malloc; stored = size; ass = new m.JASSUB(canvas.width, canvas.height, 'Arial'); ass.setThreads(1); ass.setMemoryLimits(3000, 128);
  if (!ass.createTrackMem(header)) throw new Error('Their styles could not be read.'); const of = LIBASS_YCBCR_MATRIX[ass.trackColorSpace]; gl.setColorConversion(new Float32Array((of && COLOR_CONVERSIONS[of][colour]) || IDENTITY_MATRIX));
}
function images(v) { const l = []; for (let i = 0; i < v.length; i += 8) l.push({ w: v[i], h: v[i + 1], dst_x: v[i + 2], dst_y: v[i + 3], bitmap: v[i + 4] >>> 0, color: v[i + 5] >>> 0, stride: v[i + 6], cache_id: v[i + 7] >>> 0 }); return l; }
function draw(again) { if (at < 0) return; const v = ass.rawRender(at, again ? 1 : 0); if (v) gl.render(images(v), self.HEAPU8RAW); }

async function take(m) {
  if (m.canvas) await open(m);
  for (const n of m.names || []) asked.add(n.toLowerCase());
  if (m.fonts?.length) { for (const f of m.fonts) { const p = malloc(f.byteLength) >>> 0; self.HEAPU8RAW.set(f, p); ass.addFont(`font-${fonts++}`, p, f.byteLength); } if (m.wide) ass.setDefaultFont(WIDE); ass.reloadFonts(); draw(true); }
  if (m.size && !m.canvas) { ass.resizeCanvas(...m.size, ...stored); gl.resizeCanvas(...m.size); draw(true); }
  if (m.lines) { for (const [from, to, text] of m.lines) ass.processChunk(text, Math.round(from * 1000), Math.round((to - from) * 1000)); draw(true); }
  if (m.time !== undefined) { at = m.time; draw(false); postMessage({ drawn: true }); }
}
let turn = Promise.resolve(); onmessage = (e) => { turn = turn.then(() => take(e.data)).catch((x) => postMessage({ failed: String(x?.message ?? x) })); };
