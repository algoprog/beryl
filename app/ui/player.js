// SPDX-License-Identifier: AGPL-3.0
// Plays a file while the engine improves it in advance. Two ways, depending on what is switched on:
// - Restoring alone: the file itself plays and restored patches are drawn over it, so all the rest stays exactly as it is. The
//   engine is 15 seconds ahead at least, and minutes where little is pixelated.
// - Super-resolution, 60 pictures a second, or an old video that is cleaned: these change every picture, so the engine makes finished
//   video and that plays.
// What is set for one video only (own.js) is added while it is drawn and heard. For another sound track, sound that comes sooner or
// later, and recordings with stripes, the engine writes the file anew while it plays.
// All times here are the video's own (0 = start); the engine uses the container's, which may start elsewhere (`offset`).
import { Beside } from './beside.js';
import { clamp, errorText, lada, screenSize } from './lib.js';
import { viewOn } from './render.js';
import { cleanOf } from './own.js';
import { shaped, Sound } from './sound.js';
import { hevc, StreamSource } from './stream.js';
import { tone } from './tone.js';

const AHEAD = 15, REACH = 300, PATCH = 114736, HOLD = 0.07; // seconds always restored in advance; how far on it looks for the next mosaics; bytes of a patch; pause when less than this is left
const FINISHED = 24, FIRST = [0.4, 1.5, 3, 5]; // seconds of finished video in advance (up to 7 MB each); how much of it has to be there to begin, and after each time it ran out
const SHORT = 30e3; // for so long after it ran out (milliseconds) more is there before it goes on after a jump, too: the computer has other things to do
const NEAR = 120, STOCK = [0.3, 2, 4, 6]; // for videos on websites: how far on it looks, because all of that is loaded; how many seconds have to be there to begin, and after each time they ran out
let rate = +localStorage.rate || 110; // restored patches per second this computer manages: a guess until it is measured
const VIDEO = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']), AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_f32le', 'pcm_u8', 'pcm_s16be', 'pcm_s24be']);
let gens = Math.floor(performance.timeOrigin / 1000) % 1e8 * 10;

export class Player extends EventTarget {
  /** `beside`: a second <video> for the original next to finished video. `own`: what is set for this video only (own.js). */
  constructor(video, beside, canvas, own) {
    super(); this.video = video; this.own = own; own.addEventListener('change', () => this.#adjusted()); this.sound = new Sound(video); this.sound.addEventListener('change', () => this.want({})); this.repeat = false; this.last = false /* whatever repeats, it ends the next time (sleep.js) */; this.short = -Infinity; /* when it last ran out */ this.view = viewOn(canvas); this.view.onrestored = () => this.#show(true); this.beside = new Beside(beside, () => this.#compared()); this.wants = { restore: true, upscale: false, smooth: false }; this.tv = null; /* the remote (tv.js), while a TV shows the video: then nothing plays here */ this.file = null; this.engine = { phase: 'loading' }; this.memory = 0; this.#reset();
    const on = (names, fn) => { for (const n of names.split(' ')) video.addEventListener(n, fn); };
    on('timeupdate seeking waiting ratechange', () => this.#settle()); on('volumechange durationchange play pause', () => this.#changed()); on('loadeddata seeked', () => { this.#show(); this.#arrived(); this.#settle(); });
    on('loadedmetadata', () => { if (this.file && !video.videoWidth) this.#mediaError(); }); on('error', () => this.#mediaError()); on('ended', () => this.finish());
    setInterval(() => { if (this.tv) { if (this.file?.info) { if (this.part) this.#around(); this.tv.beat(); video.dispatchEvent(new Event('timeupdate')); /* for the panel */ } return; } if (this.file && !video.paused) this.#playhead(); const t = video.currentTime, still = !!this.file && !video.paused && !video.seeking && t === this.beat; this.beat = t; if (still !== this.still) { this.still = still; this.#changed(); } }, 250);
  }
  #reset() { this.wantPlay = false; this.waiting = false; this.loading = false; this.error = ''; this.notice = ''; this.offset = 0; this.gen = 0; this.range = null; this.frames = new Map(); this.bytes = 0; this.shown = -1; this.speed = 0; this.marks = []; this.found = 0; this.stalls = 0; this.grew = 0; this.stream = null; this.playable = false; this.finished = false; this.broken = ''; this.unlined = '' /* why no fine lines are drawn */; this.lost = ''; this.dried = 0; this.again = null; this.part = null; this.within = false; this.chapters = []; }
  /** The computer's memory in bytes. A part of it holds finished patches: three quarters for what comes next, the rest for jumping back. */
  set memory(n) { this.keep = clamp(n / 20, 384 << 20, 1536 << 20); }
  set port(p) { p.onmessage = (e) => { const { kind, data } = e.data; if (kind === 'patch') this.#patch(data); else if (kind === 'media') { this.stream?.data(data); this.beside.stream?.data(data); } else if (kind === 'subtitle' || data.event.startsWith('subtitle')) this.subtitles?.take(kind, data); else this.#event(data); }; }

  // ---- opening ----
  /** Tells of it with "opened" once it is known what is in the file, with "over" when it has played to its end, and with "closed". `how`: for a video on a website, whose page `path` is then (main/online.js). */
  async open(path, time = 0, how) {
    this.close(true); const ticket = this.ticket = {}; this.loading = true; this.file = { path, name: how?.name || path.split(/[\\/]/).pop() }; this.start = time; this.wantPlay = true; this.waiting = true; if (how) this.again = () => this.open(path, time, how); this.#changed();
    try {
      const file = await lada.open(path, true, screenSize(), how); if (ticket !== this.ticket) return; this.file = file; if (file.web) this.again = () => this.open(path, this.time, { ...file.web, name: file.name }); const i = file.info, plain = !file.web && i.chroma === '420' && (i.bits === 8 || i.videoCodec !== 'h264') && /mp4|matroska|webm/.test(i.container);
      this.chapters = i.chapters.map((c) => ({ time: Math.max(0, c.time - (i.startTime || 0)), title: c.title })).filter((c) => c.time < i.duration).sort((a, b) => a.time - b.time).map((c, n) => ({ ...c, title: c.title || `Chapter ${n + 1}` })); if (this.chapters.length < 2) this.chapters = []; // (one alone is the whole video)
      this.#dress(); this.view.size(i.width, i.height, i.rotation / 90); this.view.full = i.full; this.view.peak = i.peak; this.playable = plain && VIDEO.has(i.videoCodec) && (i.videoCodec !== 'hevc' || hevc()) && i.audio.every((a, n) => n > 0 || AUDIO.has(a.codec)); this.#load(clamp(time, 0, Math.max(0, i.duration - 1))); this.dispatchEvent(new Event('opened'));
    } catch (e) { if (ticket === this.ticket) this.#fail(errorText(e)); }
  }
  /** What is switched on and changes something about this video. */
  #plan() {
    const w = this.wants, { info } = this.file, { can } = info, { phase, without } = this.engine, works = !this.broken && phase !== 'failed', more = works && !without, { picture, sound: { track, delay } } = this.own, { stripes } = picture, clean = works && can.clean && cleanOf(picture), fields = stripes === 'on' ? 'on' : stripes === 'auto' && info.interlaced ? 'auto' : 'off';
    return { restore: w.restore && !without, upscale: more && w.upscale && can.upscale, smooth: more && w.smooth && can.smooth && fields === 'off', clean: clean ? JSON.stringify(clean) : '', fields, audio: info.audio.some((a) => a.index === track) ? track : -1, delay: Math.round((delay - this.sound.late) * 100) / 100 };
  }
  /** Each picture was recorded in two halves, one after the other: they become a picture each. */
  get halves() { return !!this.plan && this.plan.fields !== 'off'; }
  /** Pictures a second. */
  get fps() { const { fps } = this.file.info; return this.halves ? 2 * fps : fps; }
  #dress() { const { picture: p, sound } = this.own; this.view.adjust(tone(p), p.turn / 90, p.mirror); this.sound.set(shaped(sound)); }
  #adjusted() { this.#dress(); clearTimeout(this.soon); if (this.tv && this.file?.info) { this.plan = this.#plan(); this.tv.adjusted(); } else if (this.file?.info) { const a = this.#plan(), b = this.plan; if (a.fields !== b.fields || a.audio !== b.audio || a.clean !== b.clean) this.want({}); else if (a.delay !== b.delay) this.soon = setTimeout(() => this.want({}), 400); /* more of it may come */ } this.#changed(); }
  /** Shows the file from `t` on, in the way `#plan` needs. The last picture stays until there is a new one. `kept`: the same pictures as before, so what is restored stays. */
  #load(t, kept = false) {
    const { video, file: { info, path, url } } = this, first = info.startTime || 0, plan = this.#plan(), old = this.stream, tracks = info.audio.map((a) => a.index); if (this.tv) { this.plan = plan; this.offset = first; this.frame = 1 / (this.fps || 30); this.loading = false; this.tv.load(t); return this.#changed(); } this.stream = null; old?.close(); this.beside.close(); this.plan = plan; this.start = t; this.marks = []; this.speed = 0; this.stalls = 0; this.unlined = ''; this.frame = 1 / (this.fps || 30);
    this.offset = this.playable ? Math.min(0, first) : first; // the browser keeps a file's own clock, unless it starts below zero
    this.finished = this.view.finished = plan.upscale || plan.smooth || !!plan.clean; const upright = (w, h) => info.rotation % 180 ? [h, w] : [w, h]; this.pixels = this.finished ? null : upright(info.width, info.height); if (this.finished || !plan.restore) this.#unwatch(); else if (!kept || !this.gen) this.#watch(t);
    if (this.playable && !this.finished && !this.halves && !plan.delay && (plan.audio < 0 || plan.audio === tracks[0])) video.src = url;
    else {
      const { fields, delay } = plan, audio = plan.audio < 0 && this.playable ? tracks[0] ?? -1 : plan.audio /* the browser plays the first one */, options = { fields, delay, audio, ...(this.finished && { ...screenSize(plan.smooth ? 3200 : 3840), restore: plan.restore, upscale: plan.upscale, smooth: plan.smooth, ...(plan.clean && { clean: JSON.parse(plan.clean) }), finished: true, ahead: FINISHED, reach: this.#reach, reserve: this.#reserve() }) }, ours = (fn) => (x) => { if (s === this.stream) fn(x); };
      const s = this.stream = new StreamSource(video, { engine: lada.engine, path, offset: this.offset, duration: info.duration, options }, { failed: ours((e) => this.#failed(errorText(e))), info: ours((m) => { if (this.finished) { this.pixels = upright(m.width, m.height); this.frame = 1 / m.fps; } }), without: ours((why) => { this.unlined = why; this.#changed(); }), grown: ours(() => this.#grown()), cut: () => !!this.lost }); s.start(t);
    }
    if (t > 0) video.currentTime = t; this.#next(); this.#compare();
  }
  #mediaError() { if (!this.file?.info || !this.video.getAttribute('src')) return; if (!this.stream) { const t = this.time + this.offset - (this.file.info.startTime || 0); this.playable = false; this.#load(Math.max(0, t)); } else this.#failed(this.video.error?.message || 'The video could not be decoded.'); }
  /** The engine's video did not work out. If it was finished video, the file may still play without that. */
  #failed(text) { if (!this.finished) return this.#fail(text); const { upscale, smooth, clean } = this.plan, all = [upscale && 'super-resolution', smooth && '60 fps', clean && 'cleaning'].filter(Boolean); this.broken = `Playing without ${all.slice(0, -1).join(', ')}${all.length > 1 ? ' and ' : ''}${all.at(-1)}: ${text}`; this.#load(this.time); if (this.wantPlay) this.waiting = true; this.#settle(); }
  #fail(text) { this.#alone(); this.error = text; this.loading = false; this.wantPlay = false; this.video.pause(); this.#changed(); }
  /** `next`: another video is opened now. If this one is on a TV, so will that be. */
  close(next = false) {
    if (!this.file) return; if (next) this.tv?.hold(); else this.#alone(); this.ticket = null; clearTimeout(this.soon); const { video } = this; video.cancelVideoFrameCallback(this.callback); video.pause(); this.stream?.close(); this.beside.close(); video.removeAttribute('src'); video.load(); lada.engine('stop').catch(() => {}); this.file = null; this.#reset(); this.view.blank(); this.dispatchEvent(new Event('closed')); this.#changed();
  }

  // ---- on a TV ----
  /** A TV shows the video from now on; `tv` is its remote (tv.js), which gets the orders and knows where it is. Returns the place, as the TV counts: 0 is the first picture. */
  give(tv) {
    const { video } = this, t = this.since(this.time); clearTimeout(this.soon); video.cancelVideoFrameCallback(this.callback); video.pause(); this.stream?.close(); this.stream = null; this.beside.close(); this.#unwatch(); video.removeAttribute('src'); video.load();
    this.#clock(t - this.time); Object.assign(this, { tv, start: t, shown: -1, offset: this.file.info.startTime || 0, finished: false, broken: '', lost: '', still: false, loading: false, waiting: this.wantPlay, stepFrom: null }); this.view.finished = false; this.view.blank(); this.plan = this.#plan(); this.frame = 1 / (this.fps || 30); this.#changed(); return t;
  }
  /** It is here again, at second `t` of the TV, and waits. */
  take(t) { this.tv = null; this.wantPlay = this.waiting = false; if (this.file?.info && !this.error) { const { info } = this.file, first = info.startTime || 0, by = this.playable ? Math.max(0, first) : 0; this.#clock(by); this.loading = true; this.#load(clamp(t, 0, Math.max(0, info.duration - 1)) + by); } this.#changed(); }
  /** What it says of itself: whether it plays, or would if it did not have to wait. */
  follow(plays, waits) { this.wantPlay = plays; this.waiting = plays && waits; this.#changed(); }
  /** What the TV is to get, in the engine's words (tv.h). */
  get make() { const { restore, upscale, smooth, fields } = this.plan; return { restore, upscale, smooth, fields, reach: this.#reach, reserve: this.#reserve() }; }
  /** The times here are later by that much from now on. */
  #clock(by) { if (this.part) this.part = { from: Math.max(0, this.part.from + by), to: this.part.to + by }; }
  #alone() { const { tv } = this; this.tv = null; tv?.stop(); }

  // ---- control ----
  get time() { return this.tv ? this.tv.time : this.video.readyState || this.stream ? this.video.currentTime : this.start || 0; }
  get duration() { const d = this.video.duration; return Number.isFinite(d) && d > 0 ? d : this.file?.info?.duration || 0; }
  get playing() { return this.wantPlay; }
  /** It has played to its end, and is still there. */
  get ended() { return this.tv ? this.tv.ended : this.video.ended; }
  /** Whether it should go on, but has to wait: for the engine, or because the browser part does not get on: with the first sound on a busy Mac that can take seconds (askForSound in the engine). */
  get held() { return this.wantPlay && (this.waiting || !!this.still); }
  /** A time here as seconds from the beginning of the file, as the engine counts them when it is to take out a part. */
  since(t) { return Math.max(0, t + this.offset - (this.file.info.startTime || 0)); }
  /** And such a one as a time here. */
  at(s) { return Math.max(0, s - this.offset + (this.file.info.startTime || 0)); }
  /** 1 is as fast as it was filmed. It stays for the videos after this one. No TV plays slower than half as fast, or faster than twice. */
  get rate() { return this.video.playbackRate; } set rate(v) { this.video.defaultPlaybackRate = this.video.playbackRate = clamp(Math.round(v * 100) / 100, this.tv ? 0.5 : 0.25, this.tv ? 2 : 4); this.tv?.pace(this.rate); }
  /** The number of the sound track that is heard, or -1. */
  get track() { const l = this.file?.info?.audio || [], { track } = this.own.sound; return (l.find((a) => a.index === track) || (this.playable ? l[0] : l.find((a) => a.best)) || l[0])?.index ?? -1; }
  /** The chapter that is on, or null. */
  get chapter() { const t = this.time + 0.05; return this.chapters.findLast((c) => c.time <= t) || null; }
  /** To the next chapter, or to the start of this one and then to the one before. Returns the chapter, or null when there is none. */
  turn(n) { const l = this.chapters, i = l.indexOf(this.chapter), to = n > 0 ? l[i + 1] : i >= 0 && this.time - l[i].time > 3 ? l[i] : l[Math.max(0, i - 1)]; if (!to) return null; this.seek(to.time); return to; }
  /** Only { from, to } plays, again and again: null for all of it. `to` can be Infinity while it is not known yet. Whoever jumps out of it is let go. */
  loop(part) { this.part = part; this.within = !!part && this.time >= part.from - 0.5 && this.time <= part.to; this.#changed(); }
  get restores() { return this.wants.restore && this.engine.phase !== 'failed' && !this.engine.without; }
  /** Seconds of finished video in front of the playhead. */
  get lead() { const r = this.range, t = this.time; if (this.tv) { const s = this.tv.span; return !s ? 0 : s[1] > this.duration - 0.1 ? Infinity : s[1] - t; } if (this.finished) return this.stream.complete(t) ? Infinity : this.stream.end(t) - t; if (this.unrestored || !this.restores) return Infinity; if (!r || t < r.from - 1e-3) return 0; return r.done ? Infinity : r.to - t; }
  /** Seconds of a video on a website that are here already. */
  get stock() { const { stream, file } = this; if (!file?.web || !stream || this.finished) return Infinity; const t = this.time; return stream.complete(t) ? Infinity : stream.end(t) - t; }
  /** For how many seconds from here on the engine can do with less of the graphics chip. */
  get ease() { const l = this.file?.info ? this.lead : 0; return this.playing || l < 10 ? l : Infinity; }
  /** What is ready to play, for the seek bar: [from, to]. */
  get ready() { if (this.tv) return this.tv.span || [0, 0]; if (this.finished) return this.stream.span(this.time); const r = this.range; return r ? [r.from, r.done ? this.duration : r.to] : [0, 0]; }
  /** Switches parts on or off: { restore, upscale, smooth }. Playing goes on from where it is. */
  want(w) {
    const { plan } = this; this.wants = { ...this.wants, ...w }; if (!this.file?.info || this.error) return this.#changed(); this.broken = ''; const now = this.#plan(), same = (...l) => l.every((k) => now[k] === plan[k]); if (same(...Object.keys(now))) return this.#changed(); if (this.tv) return this.#load(this.time);
    const remade = now.upscale || now.smooth || !!now.clean; if (this.finished || remade || !same('fields', 'audio', 'delay')) this.#load(this.time, same('restore', 'fields') && !this.finished && !remade); else { this.plan = now; if (now.restore) this.#watch(this.time); else { this.#unwatch(); this.#show(true); } } if (this.wantPlay) this.waiting = true; this.#settle();
  }
  play() { if (!this.file || this.error) return; const over = this.ended; if (this.tv) { this.wantPlay = true; if (over) this.seek(0); else this.tv.play(); return this.#changed(); } if (over) this.seek(0); this.wantPlay = true; this.waiting = true; this.#settle(); }
  pause() { this.wantPlay = false; this.tv?.pause(); this.#settle(); }
  toggle() { if (this.wantPlay) this.pause(); else this.play(); }
  seek(t, settle = true) {
    if (!this.file?.info || this.error) return; t = clamp(t, 0, Math.max(0, this.duration - 0.05)); if (this.tv) { this.tv.seek(t, settle); return this.#changed(); } this.stepFrom = null; if (this.stream && !this.finished) { const { id } = this.stream; t = this.stream.seek(t); if (this.lost && id !== this.stream.id) { this.lost = ''; if (this.gen) this.#watch(t); } /* it is asked for once more */ } this.video.currentTime = t; if (this.stream && !this.finished) this.#playhead(); /* it may be resting just before this place */ if (this.wantPlay) this.waiting = true;
    if (settle) this.aim(); this.#settle();
  }
  /** Go on working from here. While the seek bar is dragged this waits until the pointer rests. */
  aim() { const t = this.time, r = this.range; if (this.tv) return; if (this.finished) { this.stalls = this.#careful; const to = this.stream.seek(t); if (to !== t) this.video.currentTime = to; this.#playhead(); return; } if (!this.restores) return; if (r && t >= r.from - 1e-3 && (r.done || t <= r.to + 0.5)) this.#playhead(); else this.#watch(t); }
  /** Restore again from here, with new settings. */
  redo() { if (this.file?.info && !this.error && this.engine.phase === 'ready' && this.restores) { if (this.tv) return this.#load(this.time); if (this.finished) this.stream.start(this.time); else this.#watch(this.time); if (this.wantPlay) this.waiting = true; this.#settle(); } }
  step(n) { if (this.tv) return; this.pause(); const from = this.shown >= 0 ? this.shown : this.time; this.seek(Math.max(0, from + (n + 0.5) * this.frame)); if (n > 0) this.stepFrom = from; }
  /** After a jump. A picture may be shown for longer than usual (phones do that in the dark): it began before the engine did, or a step has not reached the next one yet. */
  #arrived() {
    const v = this.video, at = this.shown, from = this.stepFrom, r = this.range; if (v.seeking || at < 0) return;
    if (from != null && at === from && this.time < Math.min(from + 10, this.duration - 0.1)) { this.seek(this.time + this.frame); this.stepFrom = from; } else { this.stepFrom = null; if (r && Math.abs(this.time - this.goal) < 1e-3 && at < this.goal - this.frame - 1e-3) this.#watch(at); }
  }
  set original(v) { this.view.original = v; this.#compare(); this.view.draw(); this.#changed(); } get original() { return this.view.original; }
  set split(v) { this.view.split = v; this.#compare(); this.view.draw(); } get split() { return this.view.split; }
  /** Next to finished video the original comes from a second player, while it is wanted. */
  #compare() { if (this.finished && (this.view.original || this.view.split)) this.beside.open(this.file, this.playable, this.offset, this.video); else { this.beside.close(); this.view.compared = false; } }
  #compared() { if (this.finished && this.shown >= 0) { const f = this.beside.at(this.shown); if (f) { this.view.beside(f); this.view.draw(); } } }

  // ---- restoring ----
  #reserve() { return Math.floor(0.75 * this.keep / PATCH); }
  get #reach() { return this.file.web ? NEAR : REACH; }
  #unwatch() { if (this.gen) lada.engine('unwatch').catch(() => {}); this.gen = 0; this.range = null; this.frames.clear(); this.bytes = 0; this.found = 0; this.unrestored = false; }
  #watch(t) {
    this.gen = ++gens; this.goal = t; this.frames.clear(); this.bytes = 0; this.unrestored = false; this.range = { from: t, to: t, done: false }; this.marks = []; this.stalls = this.#careful; if (this.view.list.length) { this.view.clear(); this.view.draw(); }
    lada.engine('watch', { path: this.file.path, time: Math.max(this.offset, t + this.offset - this.frame), ahead: AHEAD + this.frame, reach: this.#reach, reserve: this.#reserve(), fields: this.plan.fields, gen: this.gen }).catch(() => {}); // from the picture that is on screen at `t`
  }
  #playhead() { const time = this.time + this.offset; lada.engine('playhead', { time }).catch(() => {}); if (this.beside.stream) lada.engine('playhead', { time, place: 'beside' }).catch(() => {}); }
  engineState(s) {
    const before = this.engine.phase, open = this.file?.info && !this.error; this.engine = s; if (open && s.phase === 'ready' && before !== 'ready' && this.restarted && !this.tv) { if (!this.finished && this.restores) this.#watch(this.time); this.stream?.again(); this.beside.stream?.again(); }
    if (open && s.without && before !== 'ready') this.want({}); if (open && s.phase === 'failed' && this.finished) this.#load(this.time); this.restarted = s.phase !== 'ready' && before === 'ready' ? true : s.phase === 'ready' ? false : this.restarted; this.#settle();
  }
  #event(m) {
    if (m.event.startsWith('stream')) { this.stream?.event(m); this.beside.stream?.event(m); return; } if (m.event === 'webLost') { this.lost = m.error; if (this.range) this.range.done = false; this.#settle(); return; } if (m.gen !== this.gen || !this.range) return;
    if (m.event === 'restored') { const r = this.range, to = m.time - this.offset; if (to > r.to) { r.to = to; this.grew = performance.now() / 1000; } r.done = m.done && !this.lost; this.#measure(m.rested); this.#settle(); }
    else if (m.event === 'watchFailed') { this.unrestored = true; this.notice = `Playing without restoration: ${m.error}`; this.#settle(); }
  }
  #measure(rested) { // how fast the engine is, while it has no reason to rest
    const now = performance.now() / 1000, m = this.marks, r = this.range; if (rested) { m.length = 0; return; } m.push([now, r.to, this.found]); while (m.length > 2 && now - m[0][0] > 4) m.shift();
    const d = now - m[0][0], video = r.to - m[0][1], got = this.found - m[0][2]; if (d > 0.8) this.speed = video / d; if (d > 2 && got * this.frame > 0.8 * video) { const n = Math.round(clamp(got / d, 20, 1000)); if (Math.abs(n - rate) > 0.05 * rate) localStorage.rate = rate = n; }
  }
  #grown() { // the same for finished video
    const now = performance.now() / 1000, m = this.marks, t = this.time, to = this.stream.end(t); if (this.finished) { if (to > t + FINISHED - 1.5 || to < m.at(-1)?.[1]) m.length = 0; else { m.push([now, to]); while (m.length > 2 && now - m[0][0] > 4) m.shift(); const d = now - m[0][0]; if (d > 0.8) this.speed = (to - m[0][1]) / d; } } this.#settle();
  }
  get #careful() { return performance.now() - this.short < SHORT ? 1 : 0; }
  /** Whether enough is finished to play on without waiting again soon. The more there is to restore in a picture, the longer the next part takes; the longer ago the last one came, the sooner it is due. */
  #enough(lead, left) {
    if (lead >= left - 0.05) return true; const fast = this.rate; if (this.finished) { const m = this.marks, pace = m.length > 1 ? (m.at(-1)[1] - m[0][1]) / (m.at(-1)[0] - m[0][0]) : 0; return lead / fast >= Math.max(FIRST[this.stalls] ?? FIRST.at(-1), pace > 1.2 * fast ? 0 : pace > 0.95 * fast ? 1.2 : 2); } const a = (this.time + this.offset) * 1000 - 1, b = a + lead * 1000; let most = 0; for (const [t, l] of this.frames) if (t >= a && t < b) most = Math.max(most, l.length);
    lead /= fast; if (!most) return lead >= 0.4; // a mosaic may be about to begin
    const load = most / this.frame / rate * fast, need = load < 0.85 ? 0.1 + 0.95 * load : load < 1 ? 0.9 + 14 * (load - 0.85) : 5; return lead + Math.min(performance.now() / 1000 - this.grew, 1.2 * lead) >= Math.min(5, need * (1 + this.stalls));
  }
  #patch(b) {
    const d = new DataView(b); if (d.getUint32(0, true) !== this.gen) return; const time = d.getFloat64(8, true), at = (i) => d.getInt32(24 + 4 * i, true), n = d.getUint32(40, true), k = Math.round(time * 1000);
    const p = { time, rect: [at(0), at(1), at(2), at(3)], yuv: new Uint8Array(b, 48, n), mask: new Uint8Array(b, 48 + n, d.getUint32(44, true)) }; const l = this.frames.get(k); if (l) l.push(p); else this.frames.set(k, [p]); this.bytes += b.byteLength; this.found++;
    if (Math.abs(time - this.offset - this.shown) < 1e-3) this.#show(true); if (this.bytes > this.keep) this.#forget();
  }
  #forget() { // the oldest go first, but never what is still to be shown
    const past = (this.time + this.offset - 1) * 1000; for (const [k, l] of this.frames) { if (this.bytes < this.keep * 0.9 || k > past) break; this.frames.delete(k); this.bytes -= l.length * (l[0].yuv.byteLength + l[0].mask.byteLength + 48); this.range.from = Math.max(this.range.from, l[0].time - this.offset + this.frame / 2); }
  }

  // ---- drawing ----
  #next() { this.video.cancelVideoFrameCallback(this.callback); this.callback = this.video.requestVideoFrameCallback(() => { this.#next(); this.#show(); if (this.part) this.#around(); if (this.wantPlay && !this.waiting && Math.min(this.lead, this.stock) < this.hold) this.#settle(); }); }
  #over() { this.wantPlay = false; this.#settle(); this.dispatchEvent(new Event('over')); }
  /** It is at its end. */
  finish() {
    if (this.tv && this.lost && this.time < this.duration - 3) return this.#fail(this.lost); /* no: the website gave no more of it */ if (!this.last && this.within && Number.isFinite(this.part?.to)) this.seek(this.part.from); else if (!this.last && this.repeat) this.seek(0); else this.#over();
  }
  /** At the end of the part that repeats it goes back to its start. */
  #around() { const p = this.part, t = this.time, was = this.within; if (this.video.seeking) return; this.within = t > p.from - 0.5 && t < p.to - this.frame / 2; if (was && !this.within && t >= p.to - this.frame / 2 && t < p.to + 1.5) { if (this.last) { this.#over(); return; } this.within = true; this.seek(p.from); } }
  /** It waits when less than this is left. */
  get hold() { return HOLD * Math.max(1, this.rate); }
  #show(again = false) {
    if (!this.file?.info || this.video.readyState < 2) return; let f; try { f = new VideoFrame(this.video); } catch { return; }
    const t = f.timestamp / 1e6; if (t === this.shown && !again && !this.pixels /* the same moment, but made in another way */) { f.close(); return; } this.shown = t; const first = !this.view.filled; if (this.pixels) { this.view.fit(...this.pixels); this.pixels = null; } this.view.frame(f); f.close(); const k = Math.round((t + this.offset) * 1000);
    if (this.beside.on) { const o = this.beside.at(t); if (o) this.view.beside(o); } else for (const p of this.frames.get(k) || this.frames.get(k - 1) || this.frames.get(k + 1) || []) this.view.add(p); this.view.draw(); if (first) { this.loading = false; this.#changed(); }
  }
  /** Decides between playing and waiting for the engine. */
  #settle() {
    const v = this.video; if (!this.file || this.error || this.tv) return this.#changed(); const lead = this.lead, left = this.duration - this.time, stock = this.stock, { hold } = this;
    if (this.lost && this.wantPlay && Math.min(lead, stock) < hold && left > hold) return this.#fail(this.lost);
    if (!this.wantPlay) { this.waiting = false; if (!v.paused) v.pause(); }
    else if (this.waiting) {
      if (!this.#enough(lead, left) || stock < Math.min(left - 0.05, (STOCK[this.dried] ?? STOCK.at(-1)) * Math.max(1, this.rate))) { if (!v.paused) v.pause(); if (lead > 0) this.timer ||= setTimeout(() => { this.timer = 0; this.#settle(); }, 30); }
      else if (v.readyState >= 2 && !v.seeking) { this.waiting = false; v.play().catch(() => {}); } else if (!v.paused) v.pause();
    }
    else if (Math.min(lead, stock) < hold && left > hold) { this.waiting = true; v.pause(); if (lead < hold) { this.stalls++; this.short = performance.now(); } else this.dried++; }
    else if (v.paused && !v.ended) v.play().catch(() => {});
    this.#changed();
  }
  #changed() { if (this.queued) return; this.queued = true; queueMicrotask(() => { this.queued = false; this.dispatchEvent(new Event('change')); }); }
}
