// SPDX-License-Identifier: AGPL-3.0
#include "tv.h"
#include "apart.h"
#include "light.h"
#include <algorithm>

namespace lp {

namespace {
constexpr int kClock = 120000; // the pictures are timed in these parts of a second: 24, 25, 30, 50 and 60 of them come out even, and those of NTSC as well
constexpr int64_t kEach = (int64_t)kClock * TvStream::kPiece;
constexpr double kQuality = 0.6 /* 10 million bits a second for a film in Full HD */, kBetterQuality = 0.65 /* 10 to 30 million up to 4K */, kRestoreLead = 4 /* seconds that restoring keeps in front */, kPatience = 5 /* seconds of pictures without any sound, until it counts as silence */;
constexpr int kRate = 25000000, kBetterRate = 40000000 /* bits a second at most */, kLarge[2] = {3840, 2160}, kPaced = 4 /* pieces, after which it is known how quick it is */;

/// Another size, on the processor: for computers without a graphics chip for it.
class Resizer {
 public:
  Resizer(Backend& be, int w, int h) : be_(be), w_(w), h_(h) {}
  ~Resizer() { sws_freeContext(sws_); }
  FramePtr make(const FramePtr& f) {
    const FramePtr o = be_.blank(*f, w_, h_); if (!o) return nullptr; const Pixels s = be_.pixels(*f, false), d = be_.pixels(*o, true); if (!s.data[0] || !d.data[0]) return nullptr; const AVPixelFormat as = s.bits > 8 ? AV_PIX_FMT_P010 : AV_PIX_FMT_NV12;
    sws_ = sws_getCachedContext(sws_, s.width, s.height, as, w_, h_, as, SWS_BICUBIC, nullptr, nullptr, nullptr); if (!sws_) return nullptr; const uint8_t* in[4] = {s.data[0], s.data[1]}; uint8_t* out[4] = {d.data[0], d.data[1]}; const int from[4] = {(int)s.stride[0], (int)s.stride[1]}, to[4] = {(int)d.stride[0], (int)d.stride[1]};
    return sws_scale(sws_, in, from, 0, s.height, out, to) > 0 ? o : nullptr;
  }
 private:
  Backend& be_; int w_, h_; SwsContext* sws_ = nullptr;
};

/// Puts encoded pictures and sound into pieces. One is finished when both have got to its end.
class Cutter {
 public:
  Cutter(TvStream::Out out, int first, int count) : out_(std::move(out)), first_(first), next_(first), count_(count) {}
  ~Cutter() { for (auto* q : {&pictures_, &sound_}) for (auto*& p : *q) av_packet_free(&p); if (o_) { if (o_->pb) { av_freep(&o_->pb->buffer); avio_context_free(&o_->pb); } avformat_free_context(o_); } }
  std::string err;
  int next() const { return next_; }
  const AVCodecParameters* video() const { return v_->codecpar; }
  /// `light`: a video whose word on how bright it was made is passed on.
  bool open(const AVCodecContext* v, const AVCodecContext* a, const AVCodecParameters* light) {
    if (avformat_alloc_output_context2(&o_, nullptr, "mp4", nullptr) < 0) { err = "no MP4 writer"; return false; } constexpr int kBuf = 1 << 16;
    o_->pb = avio_alloc_context((uint8_t*)av_malloc(kBuf), kBuf, 1, this, nullptr, [](void* c, const uint8_t* b, int n) { auto& v = ((Cutter*)c)->bytes_; v.insert(v.end(), b, b + n); return n; }, nullptr); o_->flags |= AVFMT_FLAG_CUSTOM_IO;
    v_ = avformat_new_stream(o_, nullptr); encoderParameters(v_->codecpar, v); v_->time_base = {1, kClock}; v_->avg_frame_rate = v->framerate; auto* p = v_->codecpar;
    for (auto t : {AV_PKT_DATA_MASTERING_DISPLAY_METADATA, AV_PKT_DATA_CONTENT_LIGHT_LEVEL}) if (auto* d = light ? av_packet_side_data_get(light->coded_side_data, light->nb_coded_side_data, t) : nullptr; d && !av_packet_side_data_get(p->coded_side_data, p->nb_coded_side_data, t)) if (auto* n = av_packet_side_data_new(&p->coded_side_data, &p->nb_coded_side_data, t, d->size, 0)) memcpy(n->data, d->data, d->size);
    if (a) { a_ = avformat_new_stream(o_, nullptr); avcodec_parameters_from_context(a_->codecpar, a); a_->time_base = tb_ = a->time_base; }
    AVDictionary* q = nullptr; av_dict_set(&q, "movflags", "empty_moov+delay_moov+default_base_moof+frag_custom+frag_discont", 0); av_dict_set(&q, "avoid_negative_ts", "disabled", 0); av_dict_set(&q, "use_editlist", "0", 0);
    const int r = avformat_write_header(o_, &q); av_dict_free(&q); if (r < 0) err = "stream: " + avErr(r); return r >= 0;
  }
  /// In the order they are shown, and timed in 1/kClock seconds from the beginning of the video; sound in its samples.
  void picture(const AVPacket* p) { if (p->pts != AV_NOPTS_VALUE) pictures_.push_back(av_packet_clone(p)); }
  void sound(const AVPacket* p) { if (p->pts != AV_NOPTS_VALUE && p->pts >= (int64_t)first_ * TvStream::kPiece * tb_.den) sound_.push_back(av_packet_clone(p)); }
  /// Hands out what is finished. `until`: nothing more comes, and the last picture is shown up to there.
  bool cut(int64_t until = -1) {
    while (err.empty()) {
      const bool all = until >= 0, last = count_ > 0 && next_ + 1 >= count_; const int64_t end = last ? INT64_MAX : (next_ + 1) * kEach, heard = last ? INT64_MAX : (int64_t)(next_ + 1) * TvStream::kPiece * tb_.den;
      if (all ? pictures_.empty() : (pictures_.empty() || pictures_.back()->pts < end || (a_ && (sound_.empty() || sound_.back()->pts < heard)))) break;
      while (!pictures_.empty() && pictures_.front()->pts < end) { AVPacket* p = pictures_.front(); pictures_.pop_front(); p->dts = p->pts; p->duration = std::max<int64_t>(1, (pictures_.empty() ? until : pictures_.front()->pts) - p->pts); write(p, {1, kClock}, v_); }
      while (!sound_.empty() && sound_.front()->pts < heard) { AVPacket* p = sound_.front(); sound_.pop_front(); p->dts = p->pts; write(p, tb_, a_); }
      if (!send()) break; next_++;
    }
    return err.empty();
  }
 private:
  TvStream::Out out_; int first_, next_, count_; AVFormatContext* o_ = nullptr; AVStream *v_ = nullptr, *a_ = nullptr; AVRational tb_{1, 48000}; std::deque<AVPacket*> pictures_, sound_; std::vector<uint8_t> bytes_; bool begun_ = false;
  void write(AVPacket* p, AVRational tb, AVStream* s) { av_packet_rescale_ts(p, tb, s->time_base); p->stream_index = s->index; p->pos = -1; const int r = av_write_frame(o_, p); av_packet_free(&p); if (r < 0 && err.empty()) err = "stream: " + avErr(r); }
  /// How many bytes there are before the first piece: all that comes before its "moof".
  size_t before() const { size_t i = 0; while (i + 8 <= bytes_.size() && memcmp(&bytes_[i + 4], "moof", 4) != 0) { const uint8_t* b = &bytes_[i]; const size_t n = (size_t)b[0] << 24 | (size_t)b[1] << 16 | (size_t)b[2] << 8 | b[3]; if (n < 8) break; i += n; } return std::min(i, bytes_.size()); }
  bool send() {
    for (int i = 0; i < 3; i++) { av_write_frame(o_, nullptr); avio_flush(o_->pb); if (before() < bytes_.size()) break; } // the first time only the beginning is written, and then the piece
    const size_t n = before(); if (n >= bytes_.size()) { err = "stream: an empty piece"; return false; } if (n && !begun_) out_(-1, bytes_.data(), n); begun_ = true; out_(next_, bytes_.data() + n, bytes_.size() - n); bytes_.clear(); return true;
  }
};

/// One of the ways, for this video.
struct Way { std::string name; bool hevc = false; int bits = 8; const char* range = "SDR"; Target t; double fps = 0, gap = 0; /* seconds that a picture has to come after the one before, where a TV can't show that many */ bool high() const { return *range != 'S'; } };

/// All that there are, the best one first. As large as it fits on the TV, with square pixels, and never larger than it is, except with super-resolution.
std::vector<Way> waysFor(Backend& be, const TvOptions& o, const Reader& rd, const Looker& look) {
  const AVCodecParameters* p = rd.video()->codecpar; const AVRational a = av_guess_sample_aspect_ratio(rd.format(), rd.video(), nullptr); const int w = look.width, h = look.height; const double W = w * look.pixel(a.num > 0 && a.den > 0 ? av_q2d(a) : 1), fps = rd.fps(); const bool chip = be.without().empty();
  auto way = [&](const char* name, bool hevc, int bits, const char* range, int width, int height) {
    Way y{name, hevc, bits, range, {}, fps, 0}; const double room = std::min(width / W, (double)height / h); Extras x; x.smooth = chip && o.extras.smooth && o.most > 50; y.t = targetFor(x, w, h, fps); y.t.upscale = chip && o.extras.upscale && room >= 1.15; double k = std::min(room, y.t.upscale ? o.extras.most : 1.); if (const double rate = W * h * k * k * (y.t.smooth ? 60 : std::min(fps, o.most)); hevc && o.speed > 0 && rate > o.speed) k *= std::sqrt(o.speed / rate);
    y.t.width = std::max(16, (int)std::lround(W * k / 2) * 2); y.t.height = std::max(16, (int)std::lround(h * k / 2) * 2); if (fps > o.most * 1.05) { y.gap = 1 / o.most - 0.3 / fps; y.fps = fps / std::ceil(y.gap * fps); } if (y.t.smooth) y.fps = Target::kClock / (double)y.t.step; return y;
  };
  const Way plain = way("plain", false, 8, "SDR", o.width, o.height); std::vector<Way> all; if (o.better && be.encodes("hevc", 8)) {
    const Light l = Light::of(p->color_trc, p->color_primaries); const AVPixFmtDescriptor* d = av_pix_fmt_desc_get((AVPixelFormat)p->format); const bool deep = d && d->comp[0].depth > 8 && be.encodes("hevc", 10), full = fullRange((AVPixelFormat)p->format, p->color_range), usual = p->color_space == AVCOL_SPC_BT2020_NCL || p->color_space == AVCOL_SPC_UNSPECIFIED;
    if (l.high() && deep && !full && usual && (l.wide || p->color_primaries == AVCOL_PRI_UNSPECIFIED)) if (const Way high = way("high", true, 10, l.pq ? "PQ" : "HLG", kLarge[0], kLarge[1]); high.t.width >= plain.t.width) all.push_back(high);
    const Way large = way("large", true, deep && !l.high() && !l.wide && !full && p->color_space == AVCOL_SPC_BT709 ? 10 : 8, "SDR", kLarge[0], kLarge[1]); if (large.t.width > plain.t.width * 1.15) all.push_back(large);
  } all.push_back(plain); return all;
}
}  // namespace

void TvStream::start(const TvOptions& o) {
  o_ = o; wanted_ = made_ = o.first; o_.live = o_.upright = true; o_.ahead = kRestoreLead; o_.busy = [this] { return made_ < wanted_ + 3; }; if (o.length > 0) o_.end = o.length + 4; // (a video that turns out to be a lot longer than it says would become one large last piece)
  th_ = std::thread([this] {
    std::string err; End end = End::Nothing; for (double before : {0.07, 3., 30.}) { end = run(before, err); if (end != End::Nothing || hold_.cancel || !o_.first) break; } // (where a video has only sound left, its last picture is further back)
    if (hold_.cancel) return; if (end == End::Nothing) err = "No pictures could be read from this part."; if (end != End::Fine) info_(Json::object({{"event", "streamFailed"}, {"error", err}}));
  });
}

/// `before`: seconds that are read before the first piece, for the picture that is on screen when it begins.
TvStream::End TvStream::run(double before, std::string& err) {
  const double begin = o_.first * (double)kPiece; Pictures in(be_, pool_, o_, hold_); if (!in.open(std::max(0., o_.sound.delay) + 0.3, o_.first ? o_.zero + begin - before : NAN)) { err = in.err; return End::Wrong; } Reader& rd = in.rd; AVFormatContext* f = rd.format();

  const std::vector<Way> ways = waysFor(be_, o_, rd, *in.look); const Way* way = &ways[0]; for (auto& y : ways) if (y.name == o_.way) way = &y; in.bits = way->high() ? 0 : way->bits;
  const Target& t = way->t; in.others = t.any(); const double fps = way->fps, gap = way->gap; const int w = in.look->width, h = in.look->height; const bool sized = t.width != w || t.height != h, high = way->high(), chip = be_.without().empty();

  // The sound
  std::unique_ptr<OtherSound> other; if (soundOf(o_.input) != o_.input) { other = std::make_unique<OtherSound>(); if (!other->open(soundOf(o_.input), [this] { return hold_.cancel.load(); }, err)) return End::Wrong; }
  const int track = o_.sound.track; const bool named = track >= 0 && track < (int)f->nb_streams && f->streams[track]->codecpar->codec_type == AVMEDIA_TYPE_AUDIO; const int ai = other ? -1 : named ? track : av_find_best_stream(f, AVMEDIA_TYPE_AUDIO, -1, rd.video()->index, nullptr, 0); AVStream* s = other ? other->stream() : ai >= 0 ? f->streams[ai] : nullptr;
  std::unique_ptr<AudioTranscoder> sound; if (s) { sound = std::make_unique<AudioTranscoder>(); std::string e; if (!sound->open(s, true, e, &o_.sound, 2)) { logf("on the TV without sound: %s", e.c_str()); sound.reset(); } }
  const int rate = sound ? sound->encoder()->sample_rate : 1; if (sound) sound->steady(o_.first ? ((int64_t)(begin * rate) / 1024 - 5) * 1024 : 0, o_.sound.delay - o_.zero); // (its packets have 1024 samples, and lie on the same grid wherever it begins)
  const double silent = s && s->duration != AV_NOPTS_VALUE ? ((s->start_time != AV_NOPTS_VALUE ? s->start_time : 0) + s->duration) * av_q2d(s->time_base) + o_.sound.delay - o_.zero : 1e18; // from here on there is none

  std::string wrong; AVCodecContext* enc = openEncoder(be_, way->hevc ? "hevc" : "h264", way->bits, way->hevc && fps < 31 ? kBetterQuality : kQuality, true, [&](AVCodecContext* e) {
    e->width = t.width; e->height = t.height; e->time_base = {1, kClock}; e->framerate = t.smooth ? AVRational{Target::kClock, t.step} : av_d2q(fps, 100000); e->gop_size = std::max(24, (int)std::ceil(fps * kPiece * 2)); e->max_b_frames = 0; e->sample_aspect_ratio = {1, 1}; if (!(e->flags & AV_CODEC_FLAG_QSCALE)) e->rc_max_rate = e->rc_buffer_size = way->hevc ? kBetterRate : kRate; /* with a limit, Apple's chips would always write as much as that */
    e->color_range = AVCOL_RANGE_MPEG; e->colorspace = high ? AVCOL_SPC_BT2020_NCL : AVCOL_SPC_BT709; e->color_primaries = high ? AVCOL_PRI_BT2020 : AVCOL_PRI_BT709; e->color_trc = high ? rd.video()->codecpar->color_trc : AVCOL_TRC_BT709; if (high) e->chroma_sample_location = rd.decoder()->chroma_sample_location; e->flags |= AV_CODEC_FLAG_GLOBAL_HEADER; for (const char* n : {"forced-idr", "forced_idr", "realtime"}) av_opt_set_int(e->priv_data, n, 1, 0);
  }, err); if (!enc) return End::Wrong; AVPacket* pkt = av_packet_alloc(); struct Free { AVCodecContext*& e; AVPacket*& p; ~Free() { avcodec_free_context(&e); av_packet_free(&p); } } freeAll{enc, pkt};
  using Clock = std::chrono::steady_clock; Clock::time_point begun; std::atomic<double> rested{0}; auto seconds = [](Clock::time_point since) { return std::chrono::duration<double>(Clock::now() - since).count(); };
  Cutter cutter([&](int n, const uint8_t* b, size_t size) {
    out_(n, b, size); if (n < 0) return; { std::lock_guard<std::mutex> l(hold_.m); made_ = n + 1; } hold_.cv.notify_all();
    if (n == o_.first) { begun = Clock::now(); rested = 0; } else if (n == o_.first + kPaced) info_(Json::object({{"event", "streamPace"}, {"pace", kPaced * kPiece / std::max(1e-3, seconds(begun) - rested)}})); // so many seconds of the video are made in one
  }, o_.first, o_.pieces); if (!cutter.open(enc, sound ? sound->encoder() : nullptr, high ? rd.video()->codecpar : nullptr)) { err = cutter.err; return End::Wrong; }
  Json all = Json::array(); for (auto& y : ways) all.push(Json::object({{"name", y.name}, {"codecs", (&y != way ? nameFor(y.hevc, y.bits, y.t.width, y.t.height, y.fps) : y.hevc ? hevcName(cutter.video(), true) : h264Name(cutter.video())) + (sound ? ",mp4a.40.2" : "")}, {"width", y.t.width}, {"height", y.t.height}, {"fps", y.fps}, {"range", y.range}})); info_(Json::object({{"event", "streamInfo"}, {"way", way->name}, {"ways", all}}));

  // Each piece has to begin with a key picture. Where one picture is seen for so long that none comes at the right moment, it is there once more.
  std::mutex m; /* guards the encoder, the sound and the cutter: finished pictures come from another thread */ FramePtr last; int64_t next = o_.first * kEach, shown = INT64_MIN; const int64_t slack = std::llround(std::min(0.12, 1.5 / fps) * kClock); auto within = [&] { return !o_.pieces || next < o_.pieces * kEach; };
  auto collect = [&] { while (avcodec_receive_packet(enc, pkt) >= 0) { cutter.picture(pkt); av_packet_unref(pkt); } return cutter.cut(); };
  auto put = [&](const FramePtr& p, int64_t at, bool key) { AVFrame* q = be_.toEncoder(*p, enc); q->pts = at; q->pict_type = key ? AV_PICTURE_TYPE_I : AV_PICTURE_TYPE_NONE; const int r = avcodec_send_frame(enc, q); av_frame_free(&q); if (r < 0) { wrong = "Encoding failed: " + avErr(r); return false; } shown = at; return collect(); };
  auto show = [&](const FramePtr& p, int64_t at) {
    std::lock_guard<std::mutex> l(m); if (hold_.cancel) return false; const bool early = at < next && shown == INT64_MIN; bool key = false; if (!early && at <= shown) return true;
    while (!early && at >= next && within()) { const bool here = at - next <= slack; if (here) key = true; else if (!put(last ? last : p, next, true)) return false; next += kEach; if (here) break; } last = p; return early || put(p, at, key);
  };
  auto give = [&](AVPacket* q) { cutter.sound(q); }; auto hear = [&](AVPacket* p) { sound->feed(p, give); }; if (sound && !other) rd.onPacket = [&](AVPacket* p) { if (p->stream_index != ai) return; std::lock_guard<std::mutex> l(m); hear(p); }; if (sound && other) other->seek(o_.zero + begin - o_.sound.delay - 0.3);

  // From the file to the encoder
  std::unique_ptr<Ordinary> plain; std::unique_ptr<PictureMaker> quick; std::unique_ptr<Resizer> slow; std::unique_ptr<Enhancer> more; int bits = 8; bool first = true; double seen = -1e18; const double unit = av_q2d(rd.unit());
  if (t.any()) { more = std::make_unique<Enhancer>(be_, t, rd.fps(), [&](const FramePtr& p, int64_t pts) { return show(p, std::llround((pts * (t.smooth ? 1. / Target::kClock : unit) - o_.zero) * kClock)); }); if (!more->start(err)) return End::Wrong; if (t.smooth) more->goOn(std::llround(o_.zero * Target::kClock) + (int64_t)std::ceil(begin * Target::kClock / t.step) * t.step); }
  while (true) {
    { std::unique_lock<std::mutex> l(hold_.m); auto go = [&] { return hold_.cancel || made_ <= wanted_ + o_.lead; }; if (!go()) { const auto t0 = Clock::now(); hold_.cv.wait(l, go); rested = rested + seconds(t0); } if (hold_.cancel) return End::Fine; } const FramePtr p = in.next(); if (!p) break; const double at = p->time - o_.zero;
    if (first) {
      first = false; const Light light = Light::of(rd.decoder()->color_trc, rd.decoder()->color_primaries); ColorInfo c = p->color; if (!light.high() && !light.wide) c.bits = way->bits; bits = c.bits; if (!high) plain = std::make_unique<Ordinary>(be_, c, light);
      if (sized && (!t.any() || (plain && plain->any() && (double)w * h > 1.3 * t.width * t.height))) { if (chip) { EnhanceOptions q; q.width = t.width; q.height = t.height; q.rate = rd.fps(); quick = be_.makePictures(q, err); if (!quick) return End::Wrong; } else slow = std::make_unique<Resizer>(be_, t.width, t.height); }
    }
    if (sound) { std::lock_guard<std::mutex> l(m); if (other) other->upTo(p->time - o_.sound.delay + 0.5, hear); const double quiet = at > silent + 0.2 ? at + 0.3 : at - kPatience; if (quiet > begin) sound->upTo(quiet, give); if (!cutter.cut()) { err = cutter.err; return End::Wrong; } }
    if (gap > 0 && p->time < seen + gap) continue; seen = p->time; FramePtr c = in.finish(p, bits); if (c && quick) { const EnhancedPtr e = quick->prepare(c); c = e ? quick->finish(*e) : nullptr; } else if (c && slow) c = slow->make(c); if (c && plain) c = plain->make(c); if (!c) { err = in.err.empty() ? "A picture could not be finished." : in.err; return End::Wrong; }
    if (more ? !more->push(c) : !show(c, std::llround(at * kClock))) break;
  }
  if (hold_.cancel) return End::Fine; if (!in.err.empty() || !wrong.empty() || !cutter.err.empty()) { err = !in.err.empty() ? in.err : !wrong.empty() ? wrong : cutter.err; return End::Wrong; } if (first) return End::Nothing;
  if (more && !more->finish()) { if (hold_.cancel) return End::Fine; err = !wrong.empty() ? wrong : !cutter.err.empty() ? cutter.err : "The pictures could not be made larger or smoother."; return End::Wrong; } more.reset();

  // The last picture stays until the sound is over, and up to where the video is said to end.
  std::lock_guard<std::mutex> l(m); if (!last) return End::Nothing; const double over = std::max(std::max(shown, next - kEach) / (double)kClock + 1 / fps, sound ? sound->heard() : 0), until = std::max(over, std::min(o_.length, over + 30));
  while (next < std::llround((until - 0.02) * kClock) && within()) { if (!put(last, next, true)) { err = wrong; return End::Wrong; } next += kEach; } avcodec_send_frame(enc, nullptr); while (avcodec_receive_packet(enc, pkt) >= 0) { cutter.picture(pkt); av_packet_unref(pkt); }
  if (sound) { sound->upTo(until, give); sound->feed(nullptr, give); } if (!cutter.cut(std::llround(until * kClock))) { err = cutter.err; return End::Wrong; } info_(Json::object({{"event", "streamEnd"}, {"pieces", cutter.next()}})); return End::Fine;
}

}  // namespace lp
