// SPDX-License-Identifier: AGPL-3.0
// Sound beyond the browser's own volume: an equaliser, clearer voices, and louder than the file. It is worked out in sound-worklet.js.
const [LOW, PEAK, HIGH, CUT] = [0, 1, 2, 3]; // below, around and above a frequency; nothing below it
/** Each: by how many decibels all of it is lowered, so that there is room for what is raised, and its steps: [kind, Hz, width, decibels]. */
export const TONES = {
  voices: { name: 'Voices', level: -1, bands: [[CUT, 90, 0.707, 0], [LOW, 200, 0.707, -4], [PEAK, 2800, 0.7, 5], [HIGH, 9000, 0.707, -2]] }, music: { name: 'Music', level: -2, bands: [[LOW, 90, 0.707, 3.5], [PEAK, 420, 0.8, -1.5], [HIGH, 8000, 0.707, 3.5]] }, films: { name: 'Films', level: -2, bands: [[LOW, 75, 0.707, 4], [PEAK, 2500, 0.9, 2.5], [HIGH, 10000, 0.707, 1.5]] },
  bass: { name: 'More bass', level: -4, bands: [[LOW, 110, 0.707, 8]] }, lean: { name: 'Less bass', level: 0, bands: [[LOW, 160, 0.707, -9]] }, small: { name: 'Small speakers', level: -2, bands: [[CUT, 85, 0.707, 0], [PEAK, 190, 0.9, 4], [PEAK, 3200, 0.8, 2.5]] },
  bright: { name: 'More treble', level: -3, bands: [[HIGH, 4500, 0.707, 7]] }, soft: { name: 'Less treble', level: 0, bands: [[HIGH, 4500, 0.707, -9]] },
};
/** What is to be done to the sound: { gain, voices, bands }, or null when it stays as it is. */
export function shaped({ boost = 1, voices = false, tone = '' }) { const t = TONES[tone]; return boost === 1 && !voices && !t ? null : { gain: boost * 10 ** ((t?.level || 0) / 20), voices, bands: t?.bands || [] }; }

/** The browser part has a process of its own for the sound, which it starts with the first video, and that waits for it. This starts it now; no speaker or headphones are touched. */
export function wakeSound() { new Audio().setSinkId('default').catch(() => {}); }

/**
 * The sound of a <video>. It only goes another way than usual once something is to be done to it, and stays on that way then, because there
 * is none back. `late`: seconds that it is heard after its picture there, as with wireless headphones: the player lets it come sooner by that.
 */
export class Sound extends EventTarget {
  constructor(video) { super(); this.video = video; this.late = 0; this.now = null; this.key = 'null'; }
  set(how) { const key = JSON.stringify(how); if (key === this.key) return; this.key = key; this.now = how; if (this.node) this.node.port.postMessage(how); else if (how) this.#begin(); }
  async #begin() {
    if (this.busy) return; this.busy = true; let ctx; try {
      ctx = new AudioContext(); await ctx.audioWorklet.addModule('sound-worklet.js'); for (let n = 0; ctx.state !== 'running' && n < 40; n++) { ctx.resume().catch(() => {}); await new Promise((r) => setTimeout(r, 50)); } if (ctx.state !== 'running') throw new Error('The sound of this computer did not start.'); // the video would wait for it
      const { destination } = ctx; if (destination.maxChannelCount > 2) destination.channelCount = Math.min(8, destination.maxChannelCount); this.node = new AudioWorkletNode(ctx, 'beryl-sound', { processorOptions: this.now }); this.node.connect(destination); ctx.createMediaElementSource(this.video).connect(this.node); this.ctx = ctx;
      const { video } = this, rest = () => { clearTimeout(this.resting); if (video.paused) this.resting = setTimeout(() => ctx.suspend(), 8000); /* a computer whose sound is on does not go to sleep */ else if (ctx.state !== 'running') ctx.resume().catch(() => {}); }; for (const n of ['play', 'pause']) video.addEventListener(n, rest); ctx.addEventListener('statechange', () => { if (!video.paused) rest(); }); rest(); setInterval(() => this.#listen(), 1000); this.error = '';
    } catch (e) { ctx?.close().catch(() => {}); this.error = e.message; } this.busy = false; this.dispatchEvent(new Event('change'));
  }
  #listen() { const l = this.ctx.outputLatency, late = !this.video.paused && l > 0.07 && l < 0.7 ? Math.round(l * 100) / 100 : l <= 0.07 && l > 0 ? 0 : this.late, moved = Math.abs(late - this.late) > 0.04; if (moved && this.moved) { this.late = late; this.dispatchEvent(new Event('change')); } this.moved = moved; } // twice the same, or it does not count
}
