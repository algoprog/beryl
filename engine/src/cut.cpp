// SPDX-License-Identifier: AGPL-3.0
#include "cut.h"
#include "exporter.h"
#include "system.h"

namespace lp {

namespace {
struct Track { AVStream* out = nullptr; std::unique_ptr<AudioTranscoder> audio; std::unique_ptr<TextTranscoder> text; Joint joint; Wiper wiper; int64_t last = AV_NOPTS_VALUE; /* when the packet before is decoded */ bool begun = false, over = false; /* in this part */ };

/// A file that is read. There are two for a video on the web whose sound comes from elsewhere.
struct Source {
  AVFormatContext* f = nullptr; std::vector<Track> tracks; double base = 0; /* what its clock says at the beginning */ std::deque<AVPacket*> ahead; bool over = false;
  ~Source() { for (auto* p : ahead) av_packet_free(&p); avformat_close_input(&f); }
  double unit(const AVPacket* p) const { return av_q2d(f->streams[p->stream_index]->time_base); }
  /// Seconds from the beginning at which a packet is shown, and at which it is decoded.
  double shown(const AVPacket* p) const { return (double)(p->pts != AV_NOPTS_VALUE ? p->pts : p->dts) * unit(p) - base; }
  double decoded(const AVPacket* p) const { return (double)(p->dts != AV_NOPTS_VALUE ? p->dts : p->pts) * unit(p) - base; }
  /// Reads on. Null at the end.
  AVPacket* read() {
    AVPacket* p = av_packet_alloc(); while (true) { const int r = av_read_frame(f, p); if (r == AVERROR(EAGAIN)) continue; if (r < 0) { av_packet_free(&p); over = true; return nullptr; } if ((size_t)p->stream_index < tracks.size() && (p->pts != AV_NOPTS_VALUE || p->dts != AV_NOPTS_VALUE)) return p; av_packet_unref(p); }
  }
  /// Forgets what was read, to go on from another place.
  void anew() { for (auto* p : ahead) av_packet_free(&p); ahead.clear(); over = false; for (auto& t : tracks) t.begun = t.over = false; }
  /// The next packet, without taking it.
  AVPacket* next() { if (ahead.empty() && !over) if (AVPacket* p = read()) ahead.push_back(p); return ahead.empty() ? nullptr : ahead.front(); }
  AVPacket* take() { AVPacket* p = next(); if (p) ahead.pop_front(); return p; }
  /// After a jump some files do not say when the first pictures are decoded: one after the other, before the first one of which it is known.
  void settle(int stream) {
    std::vector<AVPacket*> early; int64_t known = INT64_MAX, step = 0; for (auto* p : ahead) if (p->stream_index == stream) { if (!step) step = std::max<int64_t>(1, p->duration); if (p->dts != AV_NOPTS_VALUE) { known = p->dts; break; } early.push_back(p); }
    if (known == INT64_MAX) for (auto* p : early) known = std::min(known, p->pts); for (size_t i = 0; i < early.size(); i++) early[i]->dts = known - (int64_t)(early.size() - i) * step;
  }
};
/// How long a picture is usually shown. One that is shown for more than kStill of that stands there: a slide, or a screen on which nothing happens.
double usualOf(AVFormatContext* f, int video) { const AVStream* s = f->streams[video]; const AVRational r = s->avg_frame_rate.num > 0 && s->avg_frame_rate.den > 0 ? s->avg_frame_rate : s->r_frame_rate; return r.num > 0 && r.den > 0 ? std::max(0.04, 1 / av_q2d(r)) : 0.04; }
constexpr double kStill = 2.5;
/// How long a picture is shown that nobody is to see, and that is only there because others need it: shorter than any screen can show it, but long enough for the clocks of all files.
constexpr double kMoment = 0.001;
bool noted(const AVStream* s, const char* key) { return av_dict_get(s->metadata, key, nullptr, 0); }

/// The parts of a file, one after the other.
class Parts {
 public:
  std::vector<std::unique_ptr<Source>> in; std::string err; int video = -1;
  double usual = 0.04, from = 0, to = 0, whole = 0 /* the picture that it begins with */, zero = 0 /* where it begins, as the video counts */; std::vector<double> early;
  /// `hides`: the new file can say from where on it is to be played.
  Parts(const CutOptions& o, bool hides, const std::atomic<bool>& stop) : parts_(o.parts.empty() ? std::vector<Span>(1) : o.parts), hides_(hides), stop_(stop), stopped_([this] { return stop_.load(); }) { early.assign(parts_.size(), 0); }
  size_t count() const { return parts_.size(); }
  Source& film() { return *in[0]; }
  double length() { return film().f->duration > 0 ? (double)film().f->duration / AV_TIME_BASE : 0; }
  bool open(const std::string& input) {
    std::vector<std::string> paths{pictureOf(input)}; if (soundOf(input) != paths[0]) paths.push_back(soundOf(input));
    for (auto& p : paths) { auto x = std::make_unique<Source>(); if (!(x->f = openInput(p, err, nullptr, &stopped_))) return false; x->base = x->f->start_time != AV_NOPTS_VALUE ? (double)x->f->start_time / AV_TIME_BASE : 0; x->tracks.resize(x->f->nb_streams); in.push_back(std::move(x)); }
    video = videoStream(film().f); if (video < 0) err = "There is no video in this file."; else usual = usualOf(film().f, video); return video >= 0;
  }
  /// Goes to part `k`. It begins with the last whole picture before its start: the one that is on the screen at the start needs all that came since.
  bool begin(size_t k) {
    Source& x = film(); for (auto& s : in) s->anew(); from = std::max(0., parts_[k].start); to = parts_[k].end > 0 ? parts_[k].end : k + 1 < parts_.size() && length() > 0 ? length() : 1e18; if (from > 0 || k) seekToKey(x.f, video, x.base + from + 1e-4); double first = whole = NAN;
    while (AVPacket* p = stop_ ? nullptr : x.read()) {
      x.ahead.push_back(p); if (p->stream_index != video) continue; const double at = x.shown(p); if (std::isnan(whole)) { if (!(p->flags & AV_PKT_FLAG_KEY)) continue; whole = first = at; } if (at >= whole && at <= from + 1e-4) first = std::max(first, at); if (p->dts != AV_NOPTS_VALUE ? x.decoded(p) > from : at > from + 3) break;
    }
    if (std::isnan(whole)) { err = stop_ ? "Stopped." : "No pictures could be read from this part."; return false; } x.settle(video); zero = std::min(hides_ && !k ? first : whole, from); early[k] = std::max(0., (from - first > kStill * usual ? from : std::min(first, from)) - zero);
    if (in.size() > 1 && (from > 0 || k)) { Source& y = *in[1]; if (const int i = av_find_best_stream(y.f, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0); i >= 0) av_seek_frame(y.f, i, (int64_t)((y.base + whole - 0.2) / av_q2d(y.f->streams[i]->time_base)), AVSEEK_FLAG_BACKWARD); } return true;
  }
  /// Seconds that all of them take together.
  double all() { double s = 0; for (auto& p : parts_) s += std::max(0., (length() > 0 ? std::min(p.end > 0 ? p.end : 1e18, length()) : p.end) - std::max(0., p.start)); return s; }
 private:
  const std::vector<Span> parts_; const bool hides_; const std::atomic<bool>& stop_; const std::function<bool()> stopped_;
};
bool canHide(const std::string& ext) { return ext != "mkv" && ext != "webm"; }
}  // namespace

bool cutEarly(const CutOptions& o, const std::atomic<bool>& stop, std::vector<double>& early, std::string& err) {
  Parts parts(o, canHide(extension(o.output)), stop); bool ok = parts.open(o.input); for (size_t k = 0; ok && k < parts.count(); k++) ok = parts.begin(k); early = parts.early; err = parts.err; return ok;
}

bool toPictures(const std::string& input, const std::vector<Span>& parts, std::vector<Shot>& shots, const std::function<bool()>& stopped, std::string& err) {
  Source x; if (!(x.f = openInput(pictureOf(input), err, nullptr, &stopped))) return false; x.base = x.f->start_time != AV_NOPTS_VALUE ? (double)x.f->start_time / AV_TIME_BASE : 0; x.tracks.resize(x.f->nb_streams); const int v = videoStream(x.f); if (v < 0) { err = "There is no video in this file."; return false; }
  /// The picture on the screen at `t`, or with `next` the first one from `t` on; `t` itself when there is none.
  auto near = [&](double t, bool next) {
    x.anew(); seekToKey(x.f, v, x.base + t + 1e-4); double found = NAN; struct P { AVPacket* p; ~P() { av_packet_free(&p); } };
    while (!stopped()) { P k{x.read()}; if (!k.p) break; if (k.p->stream_index != v) continue; const double at = x.shown(k.p); if (next ? at >= t - 1e-4 && !(at >= found) : at <= t + 1e-4 && !(at <= found)) found = at; if (x.decoded(k.p) > (next ? std::isnan(found) ? t + 60 : found : t + 1e-4)) break; } return std::isnan(found) ? t : found;
  };
  const double whole = x.f->duration > 0 ? (double)x.f->duration / AV_TIME_BASE : 0;
  const double most = kStill * usualOf(x.f, v);
  for (auto& p : parts) {
    Shot s; s.start = std::max(0., p.start); s.end = whole > 0 && (p.end <= 0 || p.end > whole) ? whole : p.end; if (s.start > 0) { s.picture = near(s.start, false); if (s.start - s.picture <= most) s.start = s.picture; }
    if (s.end > 0) if (const double e = near(s.end, true); e - s.end <= most) s.end = e; if (s.end > 0 && s.end <= s.start) { err = "One of the parts is empty."; return false; } shots.push_back(s);
  }
  if (stopped()) { err = "Stopped."; return false; } return true;
}

bool cut(const CutOptions& o, const std::function<void(double)>& progress, const std::atomic<bool>& stop, std::vector<double>& early, std::string& err) {
  const std::string ext = extension(o.output), part = o.output + ".part." + ext, kind = ext == "mkv" ? "An MKV" : ext == "webm" ? "A WebM" : ext == "mov" ? "A MOV" : "An MP4"; const bool hides = canHide(ext);
  Parts parts(o, hides, stop); if (!parts.open(o.input) || !parts.begin(0)) { err = parts.err; return false; } auto& in = parts.in; Source& film = parts.film(); const int video = parts.video; const double start = parts.zero, all = parts.all(); double at0 = 0; // where the part begins in the new file

  AVFormatContext* out = nullptr; int r = avformat_alloc_output_context2(&out, nullptr, ext == "mkv" ? "matroska" : ext == "webm" ? "webm" : ext == "mov" ? "mov" : "mp4", part.c_str()); if (r < 0) { err = "Can't make this kind of file."; return false; } out->strict_std_compliance = FF_COMPLIANCE_EXPERIMENTAL; out->avoid_negative_ts = AVFMT_AVOID_NEG_TS_DISABLED;
  auto done = [&](bool ok) { if (out->pb) avio_closep(&out->pb); avformat_free_context(out); if (ok && !replaceFile(part, o.output)) { err = "The finished file can't get its name. Is the old one open somewhere?"; ok = false; } if (!ok) removeFile(part); return ok; }; auto fail = [&](const std::string& what) { err = what; return done(false); };
  int sounds = 0; std::string lost; // sound that it can't hold
  for (auto& x : in) for (unsigned i = 0; i < x->f->nb_streams; i++) {
    AVStream* s = x->f->streams[i]; s->discard = AVDISCARD_ALL; const auto type = s->codecpar->codec_type; const AVCodecID id = s->codecpar->codec_id; Track& t = x->tracks[i]; const bool picture = x.get() == &film && (int)i == video, holds = avformat_query_codec(out->oformat, id, FF_COMPLIANCE_EXPERIMENTAL) != 0;
    if (!picture && type != AVMEDIA_TYPE_AUDIO && type != AVMEDIA_TYPE_SUBTITLE && !(type == AVMEDIA_TYPE_ATTACHMENT && ext == "mkv" && noted(s, "filename") && noted(s, "mimetype"))) continue;
    if (picture && !holds) return fail(kind + " file can't hold this kind of video (" + avcodec_get_name(id) + ")."); if (type == AVMEDIA_TYPE_SUBTITLE && !holds) { t.text = std::make_unique<TextTranscoder>(); if (ext == "webm" || !t.text->open(s, hides ? AV_CODEC_ID_MOV_TEXT : AV_CODEC_ID_SUBRIP)) { t.text.reset(); logf("subtitle track %u left out: %s can't hold it", i, ext.c_str()); continue; } }
    if (type == AVMEDIA_TYPE_AUDIO && !holds) { t.audio = std::make_unique<AudioTranscoder>(); std::string e; if (ext == "webm" || !t.audio->open(s, out->oformat->flags & AVFMT_GLOBALHEADER, e)) { t.audio.reset(); lost = avcodec_get_name(id); continue; } }
    t.out = avformat_new_stream(out, nullptr); s->discard = AVDISCARD_DEFAULT; if (type == AVMEDIA_TYPE_AUDIO) sounds++; t.out->disposition = s->disposition; av_dict_copy(&t.out->metadata, s->metadata, 0); forgetSizes(&t.out->metadata);
    if (t.audio) { avcodec_parameters_from_context(t.out->codecpar, t.audio->encoder()); t.out->time_base = t.audio->encoder()->time_base; continue; } if (t.text) { avcodec_parameters_from_context(t.out->codecpar, t.text->encoder()); t.out->time_base = s->time_base; continue; }
    avcodec_parameters_copy(t.out->codecpar, s->codecpar); t.out->time_base = s->time_base; t.out->avg_frame_rate = s->avg_frame_rate; t.out->r_frame_rate = s->r_frame_rate; t.out->sample_aspect_ratio = s->sample_aspect_ratio;
    auto* tags = out->oformat->codec_tag; uint32_t& tag = t.out->codecpar->codec_tag; uint32_t usual = 0; if (tags && av_codec_get_id(tags, tag) != id && av_codec_get_tag2(tags, id, &usual)) tag = 0; if (hides && id == AV_CODEC_ID_HEVC && (!tag || tag == MKTAG('h', 'e', 'v', '1'))) tag = MKTAG('h', 'v', 'c', '1'); // with the other one Apple's programs show nothing
  }
  if (!sounds && !lost.empty()) return fail(kind + " file can't hold the sound of this video (" + lost + ")."); av_dict_copy(&out->metadata, film.f->metadata, 0); forgetSizes(&out->metadata);
  std::vector<Placed> placed; if (parts.count() == 1) { placed.push_back({parts.zero, parts.to, 0}); placeChapters(film.f, film.base, placed, out); } // of several it is not known yet how long each of them gets
  if ((r = avio_open(&out->pb, part.c_str(), AVIO_FLAG_WRITE)) < 0) return fail("Can't create the file: " + avErr(r)); AVDictionary* m = nullptr; if (hides) av_dict_set(&m, "movflags", "+faststart", 0); r = avformat_write_header(out, &m); av_dict_free(&m); if (r < 0) return fail(kind + " file can't hold these tracks: " + avErr(r));

  // `by`: how many seconds earlier it comes than it says.
  auto put = [&](AVPacket* p, AVRational tb, double by, Track& t) {
    later(p, tb, -by); av_packet_rescale_ts(p, tb, t.out->time_base); if (p->dts == AV_NOPTS_VALUE) p->dts = p->pts; if (p->pts == AV_NOPTS_VALUE) p->pts = p->dts;
    // One after the other, and nothing is shown before it is decoded. When a file breaks that, the time it is shown at counts.
    const int64_t least = t.last == AV_NOPTS_VALUE ? INT64_MIN : t.last + !(out->oformat->flags & AVFMT_TS_NONSTRICT); p->dts = std::max(std::min(p->dts, p->pts), least); p->pts = std::max(p->pts, p->dts); t.last = p->dts; p->stream_index = t.out->index; p->pos = -1; if (const int e = av_interleaved_write_frame(out, p); e < 0) r = e;
  };
  auto heard = [&](const Source& x, Track& t) { return [&](AVPacket* q) { put(q, t.audio->encoder()->time_base, start + x.base, t); }; }; // sound that was written anew has the clock of the first part
  const double usual = parts.usual; double said = 0;

  for (size_t k = 0; k < parts.count() && !stop && r >= 0; k++) {
    if (k && !parts.begin(k)) return fail(parts.err); const bool more = k + 1 < parts.count(); const double zero = parts.zero, whole = parts.whole, mark = parts.to, soon = mark + kStill * usual; double to = mark, last = zero /* when the last picture before the end is shown */, next = 1e18 /* and the first one after it */; for (auto& x : in) for (auto& t : x->tracks) t.joint.part(k ? at0 : -1e18);
    // Pictures after the end that one before it needs come along, each for a moment. `tail`: all from the first one after the end on, `needed`: how many of them up to the last one before the end, `moments`: how many were such.
    std::vector<AVPacket*> tail; size_t needed = 0, moments = 0; Track& pictures = film.tracks[(size_t)video]; std::deque<std::pair<Source*, AVPacket*>> waits; bool fixed = false; // what is due after the mark, until it is known where exactly the part ends: when the next picture comes
    struct Free { std::vector<AVPacket*>& tail; std::deque<std::pair<Source*, AVPacket*>>& waits; ~Free() { for (auto* p : tail) av_packet_free(&p); for (auto& w : waits) av_packet_free(&w.second); } } atLast{tail, waits};
    auto over = [&] { for (auto& x : in) for (size_t i = 0; i < x->tracks.size(); i++) if (const auto type = x->f->streams[i]->codecpar->codec_type; x->tracks[i].out && !x->tracks[i].over && (type == AVMEDIA_TYPE_VIDEO || type == AVMEDIA_TYPE_AUDIO)) return false; return true; };
    auto show = [&](AVPacket* p) { const double at = film.shown(p), unit = film.unit(p); last = std::max(last, at); if (at + (double)p->duration * unit > to + usual) p->duration = std::llround(std::max(usual, to - at) / unit); put(p, film.f->streams[video]->time_base, zero - at0 + film.base, pictures); };
    auto finish = [&](double ends) {
      std::vector<double> after; for (size_t i = 0; i < needed; i++) if (const double at = film.shown(tail[i]); at >= mark - 1e-6) after.push_back(at); std::sort(after.begin(), after.end()); constexpr AVRational us{1, 1000000};
      for (size_t i = 0; i < needed; i++) {
        AVPacket* p = tail[i]; const double at = film.shown(p); if (at < mark - 1e-6) { show(p); continue; } av_packet_rescale_ts(p, film.f->streams[video]->time_base, us);
        p->pts = std::llround((ends + film.base + (double)(moments + (size_t)(std::lower_bound(after.begin(), after.end(), at) - after.begin())) * kMoment) * 1e6); p->duration = std::llround(kMoment * 1e6); put(p, us, zero - at0 + film.base, pictures);
      }
      moments += after.size(); for (size_t i = 0; i < needed; i++) av_packet_free(&tail[i]); tail.erase(tail.begin(), tail.begin() + (long)needed); needed = 0;
    };
    auto take = [&](Source& x, AVPacket* p) {
      Track& t = x.tracks[(size_t)p->stream_index]; AVStream* s = x.f->streams[p->stream_index]; const double at = x.shown(p), lasts = (double)p->duration * x.unit(p), by = zero - at0 + x.base;
      switch (s->codecpar->codec_type) {
        case AVMEDIA_TYPE_VIDEO:
          if (!t.begun && !(p->flags & AV_PKT_FLAG_KEY)) return; t.begun = true; if (at < whole - 1e-6) return; // shown before that whole picture, and in need of what came before it
          if (at >= mark - 1e-6) { next = std::min(next, at); tail.push_back(av_packet_clone(p)); return; }
          if (tail.empty()) show(p); else { tail.push_back(av_packet_clone(p)); needed = tail.size(); if (needed > 99) finish(mark); /* a wrong time somewhere in the file */ }
          if (now() - said > 0.1 && all > 0) { said = now(); progress(clampv((at0 + x.decoded(p) - zero) / all, 0., 0.99)); } return;
        case AVMEDIA_TYPE_SUBTITLE:
          if (!trim(p, s->time_base, zero + x.base, to + x.base)) return; if (s->codecpar->codec_id == AV_CODEC_ID_HDMV_PGS_SUBTITLE) t.wiper.saw(p); if (!t.text) put(p, s->time_base, by, t); else if (AVPacket* q = t.text->make(p)) { put(q, s->time_base, by, t); av_packet_free(&q); } return;
        default: // sound: as far back as the pictures, so that they also fit together in players that begin with the first ones; and one packet more, because the next one leans on it
          if (!k && (hides ? at + 2 * lasts <= whole + 1e-6 && at < whole : at < zero - 1e-6)) return;
          if (t.audio) { if (k && at + lasts <= zero) return; if (k && !t.begun) t.audio->again(); t.begun = true; if (k) later(p, s->time_base, start + at0 - zero); t.audio->feed(p, heard(x, t)); }
          else if (t.joint.takes(at - zero + at0, lasts)) put(p, s->time_base, by - t.joint.late, t);
      }
    };
    // The last picture is shown for as long as in the video, but one that stands there for long only up to the mark.
    double ends = 0; auto settle = [&] {
      fixed = pictures.over = true; for (size_t i = 0; i < needed; i++) if (const double at = film.shown(tail[i]); at < mark - 1e-6) last = std::max(last, at);
      ends = next < 1e17 && next <= soon ? next : mark < 1e17 ? std::max(mark, last + usual) : last + usual; finish(ends); ends += (double)moments * kMoment; if (mark < 1e17) to = ends;
      while (!waits.empty()) { auto [x, p] = waits.front(); waits.pop_front(); if (x->decoded(p) < to) take(*x, p); else x->tracks[(size_t)p->stream_index].over = true; av_packet_free(&p); }
    };
    while (!stop && r >= 0) {
      Source* x = nullptr; for (auto& y : in) if (AVPacket* p = y->next()) if (!x || y->decoded(p) < x->decoded(x->ahead.front())) x = y.get(); if (!x) break; AVPacket* p = x->ahead.front(); x->ahead.pop_front(); struct Free { AVPacket*& p; ~Free() { av_packet_free(&p); } } freeP{p};
      Track& t = x->tracks[(size_t)p->stream_index]; if (!t.out) continue; const double due = x->decoded(p);
      if (due >= to) {
        if (&t == &pictures) { if (!fixed) { next = std::min(next, x->shown(p)); if (due > std::min(next, soon)) settle(); } } // nothing that is decoded later can be shown sooner
        else if (fixed) t.over = true; else { waits.push_back({x, av_packet_clone(p)}); if (due <= to + 8) continue; }
        if (over() || due > to + 8) break; if (&t == &pictures) continue;
      }
      if (!t.over) take(*x, p);
    }
    if (stop || r < 0) break; if (!fixed) settle(); placed.push_back({zero, ends, at0}); at0 += ends - zero;
    if (more) for (auto& x : in) for (auto& t : x->tracks) if (AVPacket* p = t.out ? t.wiper.wipe() : nullptr) { p->pts = p->dts = std::llround(at0 / av_q2d(t.out->time_base)); put(p, t.out->time_base, 0, t); av_packet_free(&p); }
  }
  if (!stop && r >= 0) for (auto& x : in) for (auto& t : x->tracks) if (t.audio) t.audio->feed(nullptr, heard(*x, t)); if (parts.count() > 1) placeChapters(film.f, film.base, placed, out); early = parts.early;
  if (stop) return fail("Stopped."); if (r < 0) return fail("Can't write the file: " + avErr(r)); if ((r = av_write_trailer(out)) < 0) return fail("Can't finish the file: " + avErr(r)); return done(true);
}

}  // namespace lp
