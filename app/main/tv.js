// SPDX-License-Identifier: AGPL-3.0
// A video on a TV: with AirPlay from a Mac (airplay.js), or on a Chromecast or a TV with Google TV (chromecast.js). The TV fetches the finished
// video from this computer (hls.js). Here is what holds that together: which TVs there are, what one of them shows and where it is, and
// what became of it. The window is its remote (ui/tv.js): it says what is played, and has the subtitles.
import { Air } from './airplay.js';
import { Cast, Search, trouble } from './chromecast.js';
import { addresses, Station } from './hls.js';

const REACHES = 9000, TEXTS = { cast: 22000, air: 900 }; // milliseconds until the TV must have asked for something; how long it may wait for subtitles that are still being made: a Chromecast plays on meanwhile, asks four times and gives up then, but Apple's player does not even begin before it has the first ones
const CALM = 5000, STUCK = 3000, WITHIN = 90000; // milliseconds after something was asked of the TV in which it may wait; how long it may do so otherwise, and in what time not twice
const PACE = 1.1, EASY = 1.5; // how many seconds of a video this computer has to make in one, so that the TV does not have to wait; and how many when the size is chosen for it
const network = process.platform === 'win32' ? 'Windows’ firewall may be in the way: allow Beryl in private networks, and try it again.' : 'A firewall or a VPN on this computer may be in the way.';
const SAYS = {
  silent: (tv) => `${tv} does not answer. Is it on, and in the same network as this computer?`, blocked: () => 'macOS does not let Beryl reach devices in your network. Allow it in System Settings → Privacy & Security → Local Network.', launch: (tv) => `${tv} did not open its player. Try it again, or switch it off and on.`,
  refused: (tv) => `${tv} can’t play this video.`, unreached: (tv) => `${tv} could not fetch the video from this computer. ${network}`, lost: (tv) => `The connection to ${tv} was lost.`, other: (tv) => `${tv} shows something else now.`, stopped: (tv) => `${tv} stopped showing the video.`,
  network: () => 'This computer is in no home network.', list: () => 'The Mac’s list of TVs could not be opened.',
};

/** What makes a video much work for this computer. */
const work = (v) => ['restore', 'upscale', 'smooth'].filter((k) => v.make?.[k]).join(' ');

export class Tv {
  #engine; #tell; #lib; #view; #awake; #target; #search = null; #known = []; #on = null; #asks = new Map(); #next = 1; #first = new Map(); #can = new Map() /* a TV's id → what it could not show: { better: false, most: 30 } */; #speed = new Map() /* what is done to a video → how many pixels of it this computer has made in a second */;
  /**
   * `tell(message)`: to the window. `library()`: AirPlay, if there is one; it is asked when the menu is first opened. `view()`: the window, for its list. `awake(on)`: the computer has to stay on.
   * `target`: for checks, see Search.
   */
  constructor({ engine, tell, library, view, awake, target }) { this.#engine = engine; this.#tell = tell; this.#lib = library; this.#view = view; this.#awake = awake; this.#target = target; }
  get busy() { return !!this.#on; }
  get #air() { return (this.#lib = typeof this.#lib === 'function' ? this.#lib() : this.#lib); }

  /** The menu is open, or closed again. TVs are only looked for meanwhile. */
  look(on) {
    if (!on) { this.#search?.stop(); this.#search = null; return; } if (this.#search) return; const s = this.#search = new Search(this.#target); s.on('change', () => { this.#known = s.tvs; this.#menu(); }); this.#menu();
  }
  #menu() { const s = this.#search; this.#tell({ menu: { tvs: s ? s.tvs.map(({ id, name, model }) => ({ id, name, model })) : [], rounds: s?.rounds || 0, blocked: !!s?.blocked, air: !!this.#air } }); }

  /** Shows `video` (see load) on a TV: `id` is a Chromecast; without it the Mac's list opens above `rect`, the button. */
  async start({ id, rect, video }) {
    await this.stop(); const tv = id ? this.#known.find((t) => t.id === id) : null; if (id && !tv) { this.#tell({ off: { message: 'This TV is not there any more.', time: video.from, ready: false } }); return; } const kind = tv ? 'cast' : 'air', on = this.#on = { kind, name: tv?.name || 'The TV', video, station: new Station(this.#engine), way: tv ? new Cast(tv) : new Air(this.#air), show: null, ready: false, over: false, better: true, most: 60, ...this.#can.get(id), id, waited: 0, to: null, asked: 0, timer: null, wish: {} };
    const { way, station } = on, here = () => { if (on.over) throw trouble('over', 'over'); }; way.on('status', (s) => this.#status(on, s)); way.on('volume', () => this.#now(on)); way.on('over', (why) => this.#over(on, SAYS[why](on.name))); this.#tell({ on: { kind, name: tv?.name || '', phase: tv ? 'connecting' : 'choosing' } });
    try {
      if (tv) { this.#make(on); await way.connect(); here(); await station.open(way.address); here(); this.#awake(true); await way.launch(); here(); }
      else {
        const at = (await addresses())[0]; here(); if (!at) throw trouble('network', ''); await station.open(at.address); here(); this.#make(on); way.on('closed', () => { if (!on.over && !on.ready) this.#tell({ on: { kind, name: '', phase: 'waiting' } }); });
        await way.choose({ view: this.#view(), rect, url: station.url(on.show), from: video.from, length: video.length }); here(); this.#awake(true); const went = on.show; // where it goes on is said by the window now, which has played on while the TV was chosen
        on.taken = new Promise((ok) => { on.go = ok; }); this.#tell({ on: { kind, name: '', phase: 'taken' } }); await on.taken; here(); on.ready = true; if (on.show === went) { this.#begin(on); return; }
      }
      on.ready = true; this.#put(on);
    } catch (e) { if (on.over) return; if (e.code === 'none') this.#over(on, ''); else this.#over(on, SAYS[e.code] ? SAYS[e.code](on.name) : `The video could not be shown on the TV: ${e.message}`); }
  }
  /** AirPlay: the video is on the TV already, and only goes where it should be. */
  #begin(on) { const { way, video: v, show } = on; on.asked = Date.now(); way.show(this.#named(show, v.text)); way.speed(v.rate || 1); way.seek(v.from); if (v.paused) way.pause(); this.#tell({ on: { kind: on.kind, name: '', phase: 'on' } }); this.#watch(on, show); }

  /**
   * What is on the TV from now on. `video`: { turn, path, zero, length, from, paused, rate, texts: [{ id, name, language }], text: which of them is shown, make: what
   * the engine does to it }. `turn` comes back with everything that is said about it.
   */
  load(video) { const on = this.#on; if (!on) return; const old = on.video; on.video = video; on.wish = {}; on.held = false; if (on.go) { const go = on.go; on.go = null; if (JSON.stringify({ ...old, turn: 0, from: 0, paused: 0, rate: 0, text: 0 }) !== JSON.stringify({ ...video, turn: 0, from: 0, paused: 0, rate: 0, text: 0 })) this.#make(on); go(); return; } this.#make(on); if (on.ready) this.#put(on); }
  /** The next video is being opened: until it is there, this one waits, and nothing more is made of it. */
  hold() { const on = this.#on; if (!on?.ready) return; clearTimeout(on.timer); on.held = true; on.wish = {}; on.show.rest(); on.way.pause().catch(() => {}); }
  #make(on) {
    const v = on.video, old = on.show; if (old?.better && old.taken) on.took = old.taken; const show = on.show = on.station.show({ ...v.make, path: v.path, zero: v.zero, length: v.length, better: on.better, speed: (this.#speed.get(work(v)) || 0) / EASY, most: on.most }, { from: v.from, way: on.took, texts: v.texts, lines: (id, from, to, signal) => this.#lines(on, show, id, from, to, signal) }); this.#first.clear();
    show.on('failed', (why) => { if (on.show === show && !on.over) this.#over(on, `The video could not be made for the TV. ${why}`); }); show.on('piece', () => { if (on.show === show && on.way.status?.rate === 0) this.#now(on); });
    show.on('pace', (pace) => {
      const w = show.info, key = work(v); if (w === show.plain || /^http:/.test(v.path) /* the web is slower than the computer */) return; if (pace < EASY || this.#speed.has(key)) this.#speed.set(key, pace * w.width * w.height * w.fps);
      if (pace < PACE && on.show === show && !on.over && on.ready) { if (on.eased) on.better = false; on.eased = true; this.#anew(on); } // smaller, and if that is not enough, the picture that every TV can play
    });
  }
  /** The same video once more, from where it is, in a way that is easier. */
  #anew(on, again) { const said = on.said; on.video = { ...on.video, from: on.way.time || on.video.from, ...(said && said.phase !== 'loading' && { paused: said.phase === 'paused' }) }; this.#make(on); this.#put(on, again); }
  async #put(on, again) {
    const { show, station, way, video: v } = on; on.asked = Date.now(); on.to = v.from; this.#tell({ on: { kind: on.kind, name: on.kind === 'cast' ? on.name : '', phase: 'on' } }); this.#watch(on, show);
    try { await way.load({ url: station.url(show), from: v.from, length: v.length, rate: v.rate || 1, paused: !!v.paused, text: this.#named(show, v.text), again }); if (on.show === show && !on.over) station.only(show); } catch (e) { if (on.show === show && !on.over && e.code !== 'over') this.#refused(on, show); }
  }
  /** It says nothing by itself when it does not reach us. */
  #watch(on, show) { clearTimeout(on.timer); on.timer = setTimeout(() => { if (on.show !== show || on.over) return; if (!show.info && !show.error) { this.#watch(on, show); return; } /* the engine is not that far yet */ if (!on.moved && !(on.kind === 'cast' ? show.asked.last : show.asked.piece)) this.#over(on, SAYS[on.kind === 'cast' || !show.asked.last ? 'unreached' : 'refused'](on.name)); }, REACHES); on.moved = false; }
  #refused(on, show) {
    if (show.real !== undefined && on.way.time > show.end - 14) { this.#say(on, { phase: 'ended', time: show.end, rate: 0 }); return; } // it was cut off, and this is where it ends
    if (show.asked.last && on.better && show.better && show.shown !== show.plain) { this.#knows(on, { better: false }); this.#anew(on, true); return; } // it has taken a better picture than it can show
    if (show.asked.last && on.most > 30 && show.plain?.fps > 31) { this.#knows(on, { most: 30 }); this.#anew(on, true); return; } // an older one shows only 30 pictures a second in Full HD
    this.#over(on, SAYS[show.asked.last ? 'refused' : 'unreached'](on.name));
  }
  #knows(on, what) { Object.assign(on, what); if (on.id) this.#can.set(on.id, { ...this.#can.get(on.id), ...what }); }
  /** It waits in the middle of a video: a better picture is more than the network, or this computer, can give. Then it gets the one that needs less. */
  #waits(on, s) {
    const { show, waited } = on, now = Date.now(); if (s.phase !== 'waiting') { clearTimeout(on.stuck); return false; } if (on.said?.phase !== 'playing' || !on.better || !show.better || !show.shown || show.shown === show.plain || now - on.asked < CALM || s.time > show.end - 6) return false;
    const less = () => { on.better = false; this.#anew(on); }; on.waited = now; if (now - waited < WITHIN) { less(); return true; } clearTimeout(on.stuck); on.stuck = setTimeout(() => { if (!on.over && on.show === show && on.said.phase === 'waiting' && on.asked < now) less(); }, STUCK); return false;
  }

  // ---- what it says ----
  #status(on, s) {
    if (on.over || !on.ready || on.held) return; if (s.phase === 'ended' && s.error) { this.#refused(on, on.show); return; } if (s.phase === 'playing') on.moved = true; if (this.#waits(on, s)) return; if (s.phase === 'playing' || s.phase === 'paused') on.to = null; else if (on.to !== null) s = { ...s, time: on.to }; // (while it gets a video, it says that it is at its beginning)
    if (on.wish.owed && (s.phase === 'playing' || s.phase === 'paused')) { const w = on.wish; on.wish = {}; if (w.time !== undefined) on.way.seek(w.time); if (w.paused !== undefined) (w.paused ? on.way.pause() : on.way.play()).catch(() => {}); if (w.rate) on.way.speed(w.rate).catch(() => {}); } this.#say(on, s);
  }
  #say(on, s) { on.said = s; this.#now(on); }
  #now(on) { if (on.over || !on.ready || !on.said || on.held) return; const s = on.said, now = Date.now(), time = Math.min(on.video.length, s.time + (s.rate * (now - (s.at || now))) / 1000), v = on.way.volume, w = on.show.shown; this.#tell({ now: { turn: on.video.turn, phase: s.phase, time, at: now, rate: s.rate, span: on.show.span(time), volume: v.fixed ? null : v.level, muted: v.muted, picture: w ? { width: w.width, height: w.height, hdr: w.range !== 'SDR' } : null } }); }

  // ---- the remote ----
  #command(name, wish) { const on = this.#on; if (on) on.asked = Date.now(); if (!on?.ready) { if (on) Object.assign(on.video, wish); return null; } if (!on.said || on.said.phase === 'loading') { Object.assign(on.wish, wish, { owed: true }); return null; } return on.way; }
  play() { this.#command('play', { paused: false })?.play().catch(() => {}); }
  pause() { this.#command('pause', { paused: true })?.pause().catch(() => {}); }
  seek({ time }) { const on = this.#on, t = Math.max(0, Math.min(time, (on?.video.length || 0) - 0.5)); if (on) on.to = null; this.#command('seek', { time: t, from: t })?.seek(t); }
  rate({ rate }) { this.#command('rate', { rate })?.speed(rate).catch(() => {}); if (this.#on) this.#on.video.rate = rate; }
  volume(v) { const on = this.#on; if (on?.ready) { on.way.loud(v); this.#now(on); } }
  /** Which subtitles are shown: their `id`, or null. */
  text({ id }) { const on = this.#on; if (!on) return; on.video.text = id; if (on.ready) on.way.show(this.#named(on.show, id)); }
  #named(show, id) { return show.texts.find((t) => t.id === id)?.name || ''; }

  // ---- subtitles: the window has them ----
  /** Asks the window for the lines of a part. It answers when they are all there, or after `wait` milliseconds with those it has. */
  #lines(on, show, id, from, to, signal) {
    const key = `${id} ${from}`, now = Date.now(); if (!this.#first.has(key)) this.#first.set(key, now); const wait = Math.max(0, TEXTS[on.kind] - (now - this.#first.get(key))), n = this.#next++;
    return new Promise((ok) => { const end = (lines) => { clearTimeout(late); this.#asks.delete(n); ok(lines); }, late = setTimeout(() => end([]), wait + 3000); this.#asks.set(n, { end, on, id, key }); signal.addEventListener('abort', () => end([]), { once: true }); this.#tell({ ask: { n, turn: on.video.turn, id, from, to, wait } }); });
  }
  /** A Chromecast puts them at the very edge of the picture, which some TVs cut off: there they stay one row above it. */
  lines({ n, lines, whole }) { const a = this.#asks.get(n); if (!a) return; if (whole) this.#first.delete(a.key); a.end(!Array.isArray(lines) ? [] : a.on.kind !== 'cast' ? lines : lines.map(([from, to, text, how]) => [from, to, text, how || `line:-${`${text}`.split('\n').length + 1}`])); }
  /** Lines came too late for the TV: it fetches them again. */
  renew() { this.#on?.way.renew?.(); }

  // ---- the end ----
  #over(on, message) { if (on.over) return; const time = on.way.time; this.#end(on); this.#tell({ off: { message, time, ready: on.ready } }); }
  #end(on) { on.over = true; on.go?.(); clearTimeout(on.timer); clearTimeout(on.stuck); if (this.#on === on) this.#on = null; for (const a of [...this.#asks.values()]) if (a.on === on) a.end([]); const said = on.way.stop(); on.station.close(); this.#awake(false); return said; }
  /** The TV stops showing it. Resolves when it has been told. */
  async stop() { const on = this.#on; if (!on) return; const time = on.way.time, ready = on.ready, said = this.#end(on); this.#tell({ off: { message: '', time, ready } }); await said; }
}
