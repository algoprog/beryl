// SPDX-License-Identifier: AGPL-3.0
// Draws a video frame with its restored patches in one pass. The frame carries its own time, so picture and patches always
// belong together, whatever the browser's compositor is doing. Finished video has its patches already; there it is the original
// that is drawn on top, for comparing.
import { filterFor } from './tone.js';

export const viewOn = (canvas) => { const gl = canvas.getContext('webgl2', { alpha: true /* only so it can have more than 8 bits, for HDR; it is 1 everywhere */, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' }); return gl ? new Renderer(canvas, gl) : new Plain(canvas); };

const VERTEX = `#version 300 es
uniform vec4 area; uniform int turn; uniform bool mirror; out vec2 uv;
void main() {
  uv = vec2(gl_VertexID & 1, gl_VertexID >> 1); vec2 p = mix(area.xy, area.zw, uv); // 0..1 of the stored picture
  if (turn == 1) p = vec2(1.0 - p.y, p.x); else if (turn == 2) p = 1.0 - p; else if (turn == 3) p = vec2(p.y, 1.0 - p.x);
  if (mirror) p.x = 1.0 - p.x;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0, 1);
}`;
// The person's own colours (tone.js). Left of `split` is the original.
const TONE = `uniform float split; uniform bool toned; uniform vec3 curve; uniform mat3 mixer;
vec3 tone(vec3 c) { return toned ? clamp(mixer * clamp(curve.x * pow(c, vec3(curve.y)) + curve.z, 0.0, 1.0), 0.0, 1.0) : c; }`;
// The browser hands pictures over with 8 bits for each colour, and in HDR those are so far apart that a sky shows steps. `finer` finds
// what lies in between, where the colours change evenly around a pixel. It stays within half a step of what is there, so nothing is lost.
const PICTURE = `#version 300 es
precision highp float; uniform sampler2D tex; uniform bool high; uniform float moment; in vec2 uv; out vec4 color; ${TONE}
uvec2 chance(uvec2 v) { for (int i = 0; i < 2; i++) { v = v * 1664525u + 1013904223u; v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= v >> 16u; } return v; } // PCG 2D
vec3 finer(vec3 c) {
  vec2 size = vec2(textureSize(tex, 0)); uvec2 r = uvec2(gl_FragCoord.xy) + uint(moment) * uvec2(7919u, 104729u); vec3 sum = vec3(0), even = vec3(1);
  for (int i = 3; i >= 0 && any(greaterThan(even, vec3(0))); i--) { // the nearest first: that is all where there is much to see
    r = chance(r); float turn = float(r.x) * 1.4629180792671596e-9, far = size.x / 30.0 * exp2(-float(i) - float(r.y) * 2.3283064365386963e-10); vec2 by = far * vec2(cos(turn), sin(turn)) / size;
    vec3 off = (texture(tex, uv + by).rgb + texture(tex, uv - by).rgb) * 0.5 - c; sum += off; even *= step(abs(off), vec3(1.05 / 255.0));
  }
  return c + even * clamp(sum / 4.0, -0.5 / 255.0, 0.5 / 255.0);
}
void main() { vec3 c = texture(tex, uv).rgb; if (high) c = finer(c); color = vec4(gl_FragCoord.x < split ? c : tone(c), 1); }`;
// The same Catmull-Rom enlargement as the exporter (gpu.metal, patch_f).
const PATCH = `#version 300 es
precision highp float; uniform sampler2D tex, mask; in vec2 uv; out vec4 color; ${TONE}
void main() {
  if (gl_FragCoord.x < split) discard;
  vec2 size = vec2(textureSize(tex, 0)), p = uv * size, c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, t0 = (c - 1.0) / size, t3 = (c + 2.0) / size, t12 = (c + w2 / w12) / size;
  vec3 o = (texture(tex, vec2(t0.x, t0.y)).rgb * w0.x + texture(tex, vec2(t12.x, t0.y)).rgb * w12.x + texture(tex, vec2(t3.x, t0.y)).rgb * w3.x) * w0.y
         + (texture(tex, vec2(t0.x, t12.y)).rgb * w0.x + texture(tex, vec2(t12.x, t12.y)).rgb * w12.x + texture(tex, vec2(t3.x, t12.y)).rgb * w3.x) * w12.y
         + (texture(tex, vec2(t0.x, t3.y)).rgb * w0.x + texture(tex, vec2(t12.x, t3.y)).rgb * w12.x + texture(tex, vec2(t3.x, t3.y)).rgb * w3.x) * w3.y;
  color = vec4(tone(clamp(o, 0.0, 1.0)), texture(mask, uv).r);
}`;
const SIDE = 256, MASK = 128;
/** HDR goes to the canvas as it is stored. From there the browser and the screen show it as bright as they can. */
const HIGH = { pq: 'rec2100-pq', hlg: 'rec2100-hlg' }, WIDE = { redPrimaryX: 0.708, redPrimaryY: 0.292, greenPrimaryX: 0.17, greenPrimaryY: 0.797, bluePrimaryX: 0.131, bluePrimaryY: 0.046, whitePointX: 0.3127, whitePointY: 0.329 }, USUAL = 1000 /* nits */;

/** What both ways of drawing have in common. */
class View {
  constructor(canvas) { Object.assign(this, { canvas, split: 0, original: false, finished: false, full: false, peak: 0 /* the brightest there is in HDR, in nits, where the file says it */, turn: 0, own: { turn: 0, mirror: false }, tone: null, upright: [1, 1], list: [], color: null, filled: false, compared: false }); }

  /** Size of the stored picture and its clockwise quarter turns when shown. */
  size(width, height, turn) { this.width = width; this.height = height; this.turn = turn; this.fit(...(turn % 2 ? [height, width] : [width, height])); this.blank(); }

  /** Another number of pixels for the same picture, from the next draw on; upright as the file means it. */
  fit(width, height) { this.upright = [width, height]; if (this.own.turn % 2) [width, height] = [height, width]; if (this.canvas.width !== width) this.canvas.width = width; if (this.canvas.height !== height) this.canvas.height = height; }

  /** What the person has set for this video: its colours (tone.js, or null), how many quarter turns more, clockwise, and whether it is mirrored then. */
  adjust(tone, turn, mirror) { this.tone = tone; this.own = { turn, mirror }; this.fit(...this.upright); this.draw(); }

  /** The canvas is in another window now. */
  moved() { this.draw(); }

  /** How the colours of a picture are written, for its patches. The browser turns full range into limited before it hands a picture over; the engine leaves it as it is. */
  colours({ colorSpace: c }) { this.color = c.matrix || this.full ? { primaries: c.primaries, transfer: c.transfer, matrix: c.matrix, fullRange: c.fullRange || this.full } : undefined; }
  /** A patch as a picture: it goes the same way as the video, so the colours match exactly. */
  restored(p) { return new VideoFrame(p.yuv, { format: 'I420', codedWidth: SIDE, codedHeight: SIDE, timestamp: 0, colorSpace: this.color }); }
}

class Renderer extends View {
  constructor(canvas, gl) {
    super(canvas); this.gl = gl; this.pool = []; this.ready = false;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.ready = false; }); canvas.addEventListener('webglcontextrestored', () => { this.#setup(); this.onrestored?.(); }); this.#setup();
  }
  #setup() {
    const gl = this.gl; this.pool = []; this.list = []; const program = (fs) => {
      const p = gl.createProgram(); for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
      gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p)); const at = (n) => gl.getUniformLocation(p, n); return { p, ...Object.fromEntries(['area', 'turn', 'mirror', 'tex', 'mask', 'split', 'toned', 'curve', 'mixer', 'high', 'moment'].map((n) => [n, at(n)])) };
    };
    this.light = ''; gl.getExtension('EXT_color_buffer_half_float'); this.picture = program(PICTURE); this.patch = program(PATCH); gl.bindVertexArray(gl.createVertexArray()); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); this.video = this.#texture(); this.other = this.#texture(); this.filled = this.compared = false; this.ready = !gl.isContextLost(); // lost again already: it comes back once more
  }
  #texture() { const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; }

  /** Takes the next picture (a VideoFrame). The patches of the previous one are dropped. */
  frame(f) { if (!this.ready) return; this.#take(this.video, f); this.colours(f); this.#lit(f.colorSpace.transfer); this.moment = f.timestamp / 1000 % 1e6; this.filled = true; this.clear(); }
  /** What the numbers on the canvas stand for: the light of HDR, or ordinary colours. HDR has steps finer than 8 bits there. */
  #lit(transfer) {
    const { gl, canvas, peak } = this, light = HIGH[transfer] || 'srgb', now = `${light} ${peak}`; if (now === this.light) return; this.light = now; this.high = light !== 'srgb';
    try { gl.drawingBufferColorSpace = light; canvas.configureHighDynamicRange?.({ mode: 'default', ...(this.high && { smpteSt2086Metadata: { ...WIDE, minimumLuminance: 0.0001, maximumLuminance: peak || USUAL } }) }); } catch { /* it is something still being tried in the browser part: without it HDR looks pale */ } gl.drawingBufferStorage?.(this.high ? gl.RGBA16F : gl.RGBA8, canvas.width, canvas.height);
  }
  #take(texture, f) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texture); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f); }
  /** The original of the current picture, for finished video. */
  beside(f) { if (this.ready) { this.#take(this.other, f); this.compared = true; } }
  /** Adds one restored patch to the current picture: { rect: [x, y, w, h], yuv, mask }. */
  add(p) {
    if (!this.ready) return; const gl = this.gl, t = this.pool.pop() || { rgb: this.#texture(), mask: this.#texture() }, f = this.restored(p);
    gl.bindTexture(gl.TEXTURE_2D, t.rgb); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f); f.close();
    gl.bindTexture(gl.TEXTURE_2D, t.mask); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, MASK, MASK, 0, gl.RED, gl.UNSIGNED_BYTE, p.mask); t.rect = p.rect; this.list.push(t);
  }
  draw() {
    if (!this.ready || !this.filled) return; const { gl, own, tone, finished } = this, { width, height } = this.canvas, left = Math.round((this.original ? 1 : this.split) * width); gl.viewport(0, 0, width, height); gl.disable(gl.BLEND); gl.activeTexture(gl.TEXTURE0);
    const use = (u, turn, from, t) => { gl.useProgram(u.p); gl.uniform1i(u.turn, turn % 4); gl.uniform1i(u.mirror, own.mirror); gl.uniform1f(u.split, from); gl.uniform1i(u.toned, !!t); gl.uniform1i(u.high, this.high); gl.uniform1f(u.moment, this.moment); if (t) { gl.uniform3f(u.curve, t.gain, t.power, t.lift); gl.uniformMatrix3fv(u.mixer, true, t.mix); } return u; };
    const whole = (texture, from, t) => { const u = use(this.picture, own.turn /* by the file's own turn the browser has done it already */, from, t); gl.uniform4f(u.area, 0, 0, 1, 1); gl.bindTexture(gl.TEXTURE_2D, texture); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }; whole(this.video, finished ? 0 : left, tone);
    if (finished) { if (left && this.compared) { gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, left, height); whole(this.other, 0, null); gl.disable(gl.SCISSOR_TEST); } return; }
    if (left >= width || !this.list.length) return; const u = use(this.patch, this.turn + own.turn, left, tone); gl.enable(gl.BLEND); gl.uniform1i(u.tex, 0); gl.uniform1i(u.mask, 1);
    for (const t of this.list) {
      const [x, y, w, h] = t.rect; gl.uniform4f(u.area, x / this.width, y / this.height, (x + w) / this.width, (y + h) / this.height);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t.mask); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.rgb); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }
  clear() { for (const t of this.list) this.pool.push(t); this.list = []; }
  /** Nothing to show: black. */
  blank() { this.clear(); this.filled = false; if (this.ready) { this.gl.clearColor(0, 0, 0, 1); this.gl.clear(this.gl.COLOR_BUFFER_BIT); } }
}

const sheet = (side) => new OffscreenCanvas(side, side).getContext('2d'), copy = (to, f) => { const c = to.canvas, w = f.displayWidth, h = f.displayHeight; if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } to.drawImage(f, 0, 0, w, h); };
/** The same without WebGL. A Mac on which the browser part can use no graphics chip has none, a virtual machine for example. Restored areas are enlarged less carefully. */
class Plain extends View {
  constructor(canvas) { super(canvas); this.on = canvas.getContext('2d', { alpha: false }); this.video = sheet(1); this.other = sheet(1); }
  frame(f) { copy(this.video, f); this.colours(f); this.filled = true; this.clear(); }
  beside(f) { copy(this.other, f); this.compared = true; }
  add(p) {
    const f = this.restored(p), own = sheet(SIDE), mask = sheet(MASK), m = new ImageData(MASK, MASK); copy(own, f); f.close(); p.mask.forEach((a, i) => { m.data[i * 4 + 3] = a; }); mask.putImageData(m, 0, 0);
    own.globalCompositeOperation = 'destination-in'; own.drawImage(mask.canvas, 0, 0, SIDE, SIDE); this.list.push({ rect: p.rect, own });
  }
  /** The colours are a filter of the page here. Each change gets one of its own: what was drawn with the last one would be used again. */
  adjust(tone, turn, mirror) { this.filter?.el.remove(); this.filter = null; if (tone) { this.id = `tone${(this.count = (this.count || 0) + 1)}`; this.filter = filterFor(this.id); this.filter.set(tone); this.canvas.ownerDocument.body.append(this.filter.el); /* it has to be in the same window */ } super.adjust(tone, turn, mirror); }
  moved() { this.adjust(this.tone, this.own.turn, this.own.mirror); }
  draw() {
    if (!this.filled) return; const { on, own, finished } = this, { width: w, height: h } = this.canvas, left = finished && !this.compared ? 0 : Math.round((this.original ? 1 : this.split) * w);
    const turned = (turn, sw, sh, draw) => { on.save(); on.transform(...[[w / sw, 0, 0, h / sh, 0, 0], [0, h / sw, -w / sh, 0, w, 0], [-w / sw, 0, 0, -h / sh, w, h], [0, -h / sw, w / sh, 0, 0, h]][turn % 4]); draw(); on.restore(); }, whole = (c) => turned(own.turn, c.width, c.height, () => on.drawImage(c, 0, 0));
    const side = (from, to, filter, draw) => { if (to <= from) return; on.save(); on.beginPath(); on.rect(from, 0, to - from, h); on.clip(); if (own.mirror) on.transform(-1, 0, 0, 1, w, 0); if (filter) on.filter = filter; draw(); on.restore(); };
    side(0, left, '', () => whole((finished ? this.other : this.video).canvas)); side(left, w, this.filter ? `url(#${this.id})` : '', () => { whole(this.video.canvas); if (!finished) turned(this.turn + own.turn, this.width, this.height, () => { for (const t of this.list) on.drawImage(t.own.canvas, ...t.rect); }); });
  }
  clear() { this.list = []; }
  blank() { this.clear(); this.filled = false; this.on.fillRect(0, 0, this.canvas.width, this.canvas.height); }
}
