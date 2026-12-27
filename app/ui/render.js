// SPDX-License-Identifier: AGPL-3.0
// Draws a video frame with its restored patches in one pass. The frame carries its own time, so picture and patches always
// belong together, whatever the browser's compositor is doing. Finished video has its patches already; there it is the original
// that is drawn on top, for comparing.
export const viewOn = (canvas) => { const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' }); return gl ? new Renderer(canvas, gl) : new Plain(canvas); };

const VERTEX = `#version 300 es
uniform vec4 area; uniform int turn; out vec2 uv;
void main() {
  uv = vec2(gl_VertexID & 1, gl_VertexID >> 1); vec2 p = mix(area.xy, area.zw, uv); // 0..1 of the stored picture
  if (turn == 1) p = vec2(1.0 - p.y, p.x); else if (turn == 2) p = 1.0 - p; else if (turn == 3) p = vec2(p.y, 1.0 - p.x);
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0, 1);
}`;
const PICTURE = `#version 300 es
precision highp float; uniform sampler2D tex; in vec2 uv; out vec4 color;
void main() { color = vec4(texture(tex, uv).rgb, 1); }`;
// The same Catmull-Rom enlargement as the exporter (gpu.metal, patch_f).
const PATCH = `#version 300 es
precision highp float; uniform sampler2D tex, mask; uniform float split; in vec2 uv; out vec4 color;
void main() {
  if (gl_FragCoord.x < split) discard;
  vec2 size = vec2(textureSize(tex, 0)), p = uv * size, c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, t0 = (c - 1.0) / size, t3 = (c + 2.0) / size, t12 = (c + w2 / w12) / size;
  vec3 o = (texture(tex, vec2(t0.x, t0.y)).rgb * w0.x + texture(tex, vec2(t12.x, t0.y)).rgb * w12.x + texture(tex, vec2(t3.x, t0.y)).rgb * w3.x) * w0.y
         + (texture(tex, vec2(t0.x, t12.y)).rgb * w0.x + texture(tex, vec2(t12.x, t12.y)).rgb * w12.x + texture(tex, vec2(t3.x, t12.y)).rgb * w3.x) * w12.y
         + (texture(tex, vec2(t0.x, t3.y)).rgb * w0.x + texture(tex, vec2(t12.x, t3.y)).rgb * w12.x + texture(tex, vec2(t3.x, t3.y)).rgb * w3.x) * w3.y;
  color = vec4(clamp(o, 0.0, 1.0), texture(mask, uv).r);
}`;
const SIDE = 256, MASK = 128;

/** What both ways of drawing have in common. */
class View {
  constructor(canvas) { Object.assign(this, { canvas, split: 0, original: false, finished: false, full: false, turn: 0, list: [], color: null, filled: false, compared: false }); }

  /** Size of the stored picture and its clockwise quarter turns when shown. */
  size(width, height, turn) { this.width = width; this.height = height; this.turn = turn; const side = turn % 2; this.canvas.width = side ? height : width; this.canvas.height = side ? width : height; this.blank(); }

  /** Another number of pixels for the same picture, from the next draw on. */
  fit(width, height) { if (this.canvas.width !== width) this.canvas.width = width; if (this.canvas.height !== height) this.canvas.height = height; }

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
      gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p)); const at = (n) => gl.getUniformLocation(p, n); return { p, area: at('area'), turn: at('turn'), tex: at('tex'), mask: at('mask'), split: at('split') };
    };
    this.picture = program(PICTURE); this.patch = program(PATCH); gl.bindVertexArray(gl.createVertexArray()); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE); this.video = this.#texture(); this.other = this.#texture(); this.filled = this.compared = false; this.ready = !gl.isContextLost(); // lost again already: it comes back once more
  }
  #texture() { const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; }

  /** Takes the next picture (a VideoFrame). The patches of the previous one are dropped. */
  frame(f) { if (!this.ready) return; this.#take(this.video, f); this.colours(f); this.filled = true; this.clear(); }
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
    if (!this.ready || !this.filled) return; const gl = this.gl, { width, height } = this.canvas; gl.viewport(0, 0, width, height); gl.disable(gl.BLEND);
    gl.useProgram(this.picture.p); gl.uniform4f(this.picture.area, 0, 0, 1, 1); gl.uniform1i(this.picture.turn, 0); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.video); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (this.finished) { const w = Math.round((this.original ? 1 : this.split) * width); if (w && this.compared) { gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, w, height); gl.bindTexture(gl.TEXTURE_2D, this.other); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.disable(gl.SCISSOR_TEST); } return; }
    if (this.original || !this.list.length) return; const u = this.patch; gl.useProgram(u.p); gl.enable(gl.BLEND); gl.uniform1i(u.turn, this.turn); gl.uniform1i(u.tex, 0); gl.uniform1i(u.mask, 1); gl.uniform1f(u.split, this.split * width);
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
  draw() {
    if (!this.filled) return; const { on, finished, width: sw, height: sh } = this, { width: w, height: h } = this.canvas, x = Math.round((this.original ? 1 : this.split) * w); on.drawImage(this.video.canvas, 0, 0, w, h); if (finished ? !this.compared : !this.list.length) return;
    on.save(); on.beginPath(); on.rect(finished ? 0 : x, 0, finished ? x : w - x, h); on.clip(); if (finished) on.drawImage(this.other.canvas, 0, 0, w, h);
    else { on.transform(...[[w / sw, 0, 0, h / sh, 0, 0], [0, h / sw, -w / sh, 0, w, 0], [-w / sw, 0, 0, -h / sh, w, h], [0, -h / sw, w / sh, 0, 0, h]][this.turn]); for (const t of this.list) on.drawImage(t.own.canvas, ...t.rect); } on.restore();
  }
  clear() { this.list = []; }
  blank() { this.clear(); this.filled = false; this.on.fillRect(0, 0, this.canvas.width, this.canvas.height); }
}
