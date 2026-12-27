// SPDX-License-Identifier: AGPL-3.0
// An equaliser, clearer voices and loudness, where the peaks are turned down before they come, so that nothing rattles. For copies
// engine/src/sound.cpp does the same, line by line.
const MOST = 0.97 /* of the loudest there is */, AHEAD = 0.005, BACK = 0.12 /* seconds until it is as loud as before again */, FADE = 0.03;

/** One step of an equaliser, after the formulas of Robert Bristow-Johnson's "Audio EQ Cookbook". */
class Biquad {
  constructor([kind, hz, q, db]) {
    const A = 10 ** (db / 40), w = 2 * Math.PI * Math.min(hz, sampleRate * 0.45) / sampleRate, c = Math.cos(w), al = Math.sin(w) / (2 * q), k = 2 * Math.sqrt(A) * al, u = kind === 0 ? 1 : -1;
    const [b0, b1, b2, a0, a1, a2] = kind === 1 ? [1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A] : kind === 3 ? [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al]
      : [A * (A + 1 - u * (A - 1) * c + k), u * 2 * A * (A - 1 - u * (A + 1) * c), A * (A + 1 - u * (A - 1) * c - k), A + 1 + u * (A - 1) * c + k, -u * 2 * (A - 1 + u * (A + 1) * c), A + 1 + u * (A - 1) * c - k];
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0; this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }
  run(x) { const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2; this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y; return y; }
}

/** What is done to the samples of one moment, `x`: one of each channel. */
class Shape {
  constructor(how, channels) { this.gain = how.gain; this.voices = how.voices; this.bands = Array.from({ length: channels }, () => how.bands.map((b) => new Biquad(b))); this.voice = [[3, 90, 0.707, 0], [0, 220, 0.707, -3], [1, 2800, 0.7, 6]].map((b) => new Biquad(b)); this.channels = channels; this.centre = channels === 1 ? 0 : channels === 3 || channels > 4 ? 2 : -1; } // speech is understood by what is between 1000 and 5000 Hz
  run(x) {
    const n = this.channels, { centre } = this; for (let c = 0; c < n; c++) for (const b of this.bands[c]) x[c] = b.run(x[c]);
    if (this.voices) { // what is the same on both sides, or in the middle, is mostly speech
      let m = centre >= 0 ? x[centre] : n === 2 ? (x[0] + x[1]) / 2 : 0; const s = n === 2 ? (x[0] - x[1]) / 2 * 0.6 : 0; for (const b of this.voice) m = b.run(m);
      if (centre >= 0) { for (let c = 0; c < n; c++) if (c !== centre) x[c] *= 0.7; x[centre] = n > 1 ? m * 1.3 : m; } else if (n === 2) { x[0] = m + s; x[1] = m - s; }
    }
    for (let c = 0; c < n; c++) x[c] *= this.gain;
  }
}

registerProcessor('beryl-sound', class extends AudioWorkletProcessor {
  constructor({ processorOptions: how }) { super(); this.how = how; this.channels = 0; this.port.onmessage = (e) => { this.how = e.data; if (this.channels) this.#turn(); }; }
  /** From the way it was to the way it is to be, without a click. */
  #turn() { this.old = this.shape; this.shape = this.how && new Shape(this.how, this.channels); this.left = Math.round(FADE * sampleRate); this.whole = this.left; }
  #begin(channels) { this.channels = channels; this.ahead = Math.max(1, Math.round(AHEAD * sampleRate)); this.wait = Array.from({ length: channels }, () => new Float32Array(this.ahead)); this.ease = new Float64Array(this.ahead).fill(1); this.sum = this.ahead; this.low = []; this.first = 0; this.n = 0; this.now = 1; this.shape = this.how && new Shape(this.how, channels); this.old = null; this.left = 0; this.x = new Float64Array(channels); this.y = new Float64Array(channels); this.back = 1 - Math.exp(-1 / (BACK * sampleRate)); }
  process([input], [output]) {
    if (input.length && input.length !== this.channels) this.#begin(input.length); if (!this.channels) return true; const { channels, ahead, wait, ease, x, y, low } = this, length = output[0].length;
    for (let i = 0; i < length; i++, this.n++) {
      for (let c = 0; c < channels; c++) x[c] = input.length ? input[c][i] : 0; if (this.left) y.set(x); this.shape?.run(x);
      if (this.left) { this.old?.run(y); const k = this.left-- / this.whole; for (let c = 0; c < channels; c++) x[c] += (y[c] - x[c]) * k; }
      let peak = 0; for (let c = 0; c < channels; c++) peak = Math.max(peak, Math.abs(x[c])); const want = peak > MOST && (this.shape || this.left) ? MOST / peak : 1;
      while (low.length > this.first && low[low.length - 1][1] >= want) low.pop(); low.push([this.n, want]); while (low[this.first][0] < this.n - ahead) this.first++; if (this.first > 4000) { low.splice(0, this.first); this.first = 0; }
      const l = low[this.first][1]; this.now = l < this.now ? l : this.now + (l - this.now) * this.back; const k = this.n % ahead; this.sum += this.now - ease[k]; ease[k] = this.now; const g = this.sum / ahead;
      for (let c = 0; c < channels; c++) { const w = wait[c]; if (output[c]) output[c][i] = w[k] * g; w[k] = x[c]; }
    } return true;
  }
});
