// SPDX-License-Identifier: AGPL-3.0
#include "cut.h"
#include "exporter.h"
#include "gif.h"
#include "photo.h"
#include "pieces.h"
#include "system.h"
#include <algorithm>

namespace lp {

namespace {
struct Track { AVStream* out = nullptr; std::unique_ptr<AudioTranscoder> audio; std::unique_ptr<TextTranscoder> text; Joint joint; Wiper wiper; bool fresh = true; /* nothing of this part has come yet */ };
bool copies(const std::string& ext, AVCodecID id) { // sound that players expect in this container
  if (ext == "mkv") return true;
  switch (id) {
    case AV_CODEC_ID_AAC: case AV_CODEC_ID_AC3: case AV_CODEC_ID_EAC3: case AV_CODEC_ID_MP3: case AV_CODEC_ID_ALAC: return true;
    case AV_CODEC_ID_OPUS: case AV_CODEC_ID_FLAC: return ext == "mp4";
    case AV_CODEC_ID_PCM_S16LE: case AV_CODEC_ID_PCM_S24LE: case AV_CODEC_ID_PCM_S16BE: case AV_CODEC_ID_PCM_S24BE: return ext == "mov";
    default: return false;
  }
}
bool isText(AVCodecID id) { return id == AV_CODEC_ID_SUBRIP || id == AV_CODEC_ID_ASS || id == AV_CODEC_ID_SSA || id == AV_CODEC_ID_WEBVTT || id == AV_CODEC_ID_TEXT || id == AV_CODEC_ID_MOV_TEXT; }

int depthOf(const ExportOptions& o, const Frame& f) { return o.codec == "prores" || (o.codec == "hevc" && f.color.bits > 8) ? 10 : 8; }
/// Cleaned pictures have finer steps than 8 bits hold: they get 10, where the file and the chip can take them.
int cleanBits(Backend& be, const ExportOptions& o) { return o.codec == "prores" || (o.codec == "hevc" && be.encodes("hevc", 10)) ? 10 : o.codec == "hevc" ? 0 : 8; }
/// The encoder for the pictures of a copy: with the times, shape and colours that the video says of its own.
AVCodecContext* videoEncoder(Backend& be, Reader& rd, const ExportOptions& o, const Looker& look, const Frame& f, const Target& t, bool global, std::string& err) {
  AVFormatContext* in = rd.format(); AVStream* v = rd.video(); return openEncoder(be, o.codec, depthOf(o, f), o.quality, false, [&](AVCodecContext* e) {
    e->width = t.width; e->height = t.height; e->time_base = rd.unit(); e->framerate = rd.halved() ? AVRational{0, 1} : av_guess_frame_rate(in, v, nullptr); if (e->framerate.num <= 0) e->framerate = av_d2q(rd.fps(), 100000); if (t.smooth) { e->time_base = {1, Target::kClock}; e->framerate = {Target::kClock, t.step}; }
    { const AVRational a = av_guess_sample_aspect_ratio(in, v, nullptr); const double was = a.num > 0 && a.den > 0 ? av_q2d(a) : 1, is = look.pixel(was); e->sample_aspect_ratio = is == was ? a : av_d2q(is, 1000); } e->gop_size = std::max(12, (int)std::lround(av_q2d(e->framerate) * 4)); e->max_b_frames = o.codec == "prores" ? 0 : 2;
    AVCodecContext* d = rd.decoder(); e->color_range = f.color.full ? AVCOL_RANGE_JPEG : AVCOL_RANGE_MPEG; e->color_primaries = d->color_primaries; e->color_trc = d->color_trc; e->colorspace = d->colorspace; e->chroma_sample_location = d->chroma_sample_location; if (global) e->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
  }, err);
}

/// The output file: one encoded video stream, everything else copied or converted when the container asks for it. `several`: `from` and `to` are the first
/// of several parts, and next() goes on to each of the others.
class Muxer {
 public:
  Muxer(Backend& be, Reader& rd, const ExportOptions& o, const Looker& look, std::string ext, std::string path, double from, double to, double base, bool several = false) : be_(be), rd_(&rd), o_(o), look_(look), ext_(std::move(ext)), path_(std::move(path)), from_(from), to_(to), base_(base), zero_(from >= 0 ? from : base), several_(several), more_(several) { pkt_ = av_packet_alloc(); }
  ~Muxer() { for (auto* p : held_) av_packet_free(&p); av_packet_free(&pkt_); avcodec_free_context(&enc_); if (out_) { if (out_->pb) avio_closep(&out_->pb); avformat_free_context(out_); } }
  std::string err;
  int bits() const { return bits_; }

  /// Size, depth and colours come from the first picture. `extra`: when the pictures were encoded before (pieces.h), what their encoder said about them.
  bool open(const Frame& f, const Target& t, const std::vector<uint8_t>* extra = nullptr) {
    int r = avformat_alloc_output_context2(&out_, nullptr, ext_ == "mkv" ? "matroska" : ext_ == "mov" ? "mov" : "mp4", path_.c_str()); if (r < 0) return fail("Can't make this kind of file", r);
    AVFormatContext* in = rd_->format(); vin_ = rd_->video(); const bool global = out_->oformat->flags & AVFMT_GLOBALHEADER;
    bits_ = depthOf(o_, f); enc_ = videoEncoder(be_, *rd_, o_, look_, f, t, global, err); if (!enc_) return false; fps_ = av_q2d(enc_->framerate);
    vout_ = avformat_new_stream(out_, nullptr); encoderParameters(vout_->codecpar, enc_, extra); vout_->time_base = enc_->time_base; const bool own = t.smooth || rd_->halved(); vout_->avg_frame_rate = own ? enc_->framerate : vin_->avg_frame_rate; vout_->r_frame_rate = own ? enc_->framerate : vin_->r_frame_rate; vout_->sample_aspect_ratio = enc_->sample_aspect_ratio; vout_->disposition = vin_->disposition;
    av_dict_copy(&vout_->metadata, vin_->metadata, 0); av_dict_set(&vout_->metadata, "encoder", nullptr, 0); av_dict_set(&vout_->metadata, "rotate", nullptr, 0);
    for (auto t : {AV_PKT_DATA_DISPLAYMATRIX, AV_PKT_DATA_MASTERING_DISPLAY_METADATA, AV_PKT_DATA_CONTENT_LIGHT_LEVEL, AV_PKT_DATA_STEREO3D, AV_PKT_DATA_SPHERICAL})
      if (auto* sd = t == AV_PKT_DATA_DISPLAYMATRIX && look_.turned() ? nullptr : av_packet_side_data_get(vin_->codecpar->coded_side_data, vin_->codecpar->nb_coded_side_data, t)) { if (av_packet_side_data_get(vout_->codecpar->coded_side_data, vout_->codecpar->nb_coded_side_data, t)) continue; if (auto* n = av_packet_side_data_new(&vout_->codecpar->coded_side_data, &vout_->codecpar->nb_coded_side_data, t, sd->size, 0)) memcpy(n->data, sd->data, sd->size); }
    tracks_.resize(in->nb_streams); for (unsigned i = 0; i < in->nb_streams && !o_.redraw.compare; i++) if (in->streams[i] != vin_) addTrack(i, global);
    av_dict_copy(&out_->metadata, in->metadata, 0); if (from_ >= 0 || to_ > 0) { forgetSizes(&out_->metadata); for (unsigned i = 0; i < out_->nb_streams; i++) forgetSizes(&out_->streams[i]->metadata); }
    if (from_ < 0 && to_ <= 0) { if (in->nb_chapters) { out_->chapters = (AVChapter**)av_calloc(in->nb_chapters, sizeof(AVChapter*)); for (unsigned i = 0; i < in->nb_chapters; i++) { auto* a = in->chapters[i]; auto* b = (AVChapter*)av_mallocz(sizeof(AVChapter)); b->id = a->id; b->time_base = a->time_base; const int64_t z = std::llround(base_ / av_q2d(a->time_base)); b->start = std::max<int64_t>(0, a->start - z); b->end = std::max(b->start, a->end - z); av_dict_copy(&b->metadata, a->metadata, 0); out_->chapters[out_->nb_chapters++] = b; } } }
    else if (!several_) placeChapters(in, base_, {{zero_ - (from_ < 0 ? 0 : base_), to_ > 0 ? to_ - base_ : 1e18, 0}}, out_);
    if ((r = avio_open(&out_->pb, path_.c_str(), AVIO_FLAG_WRITE)) < 0) return fail("Can't create the file", r);
    AVDictionary* mo = nullptr; if (ext_ != "mkv") av_dict_set(&mo, "movflags", "+faststart", 0); r = avformat_write_header(out_, &mo); av_dict_free(&mo); if (r < 0) return fail("This container can't hold these streams", r);
    header_ = true; for (auto*& p : held_) { other(p); av_packet_free(&p); } held_.clear(); return err.empty();
  }
  /// The next part, from `from` to `to` in the file (0: to its end), comes `by` seconds later than there, as the first one counts. `last`: no other follows.
  void next(Reader& rd, double from, double to, double by, bool last) {
    rd_ = &rd; from_ = from; to_ = to; by_ = by; more_ = !last; later_ = true; const double at = std::max(from, base_) + by - zero_;
    for (auto& t : tracks_) if (t.out) { t.joint.part(at); t.fresh = true; if (AVPacket* p = t.wiper.wipe()) { p->pts = p->dts = std::llround((at + zero_) / av_q2d(t.out->time_base)); write(p, t.out->time_base, t.out); av_packet_free(&p); } }
  }
  /// Those of several parts, when all of them are there.
  void chapters(const std::vector<Placed>& parts) { placeChapters(rd_->format(), base_, parts, out_); }
  bool encode(const Frame& f, int64_t pts) { encoded_ = true; AVFrame* a = be_.toEncoder(f, enc_); a->pts = pts; shown_.push_back(pts); int r = avcodec_send_frame(enc_, a); av_frame_free(&a); return r < 0 ? fail("Encoding failed", r) : collect(); }
  /// Pictures that were encoded before: first when all of a piece are shown, then one after the other in the order they are decoded.
  void coming(const Piece& p) { const size_t n = shown_.size(); for (auto& k : p.packets) shown_.push_back(k.pts); std::sort(shown_.begin() + (long)n, shown_.end()); }
  double when(const Piece::Packet& k) const { return (double)k.pts * av_q2d(enc_->time_base); }
  bool put(const Piece::Packet& k) { if (av_new_packet(pkt_, (int)k.data.size()) < 0) return fail("Can't write the file", AVERROR(ENOMEM)); memcpy(pkt_->data, k.data.data(), k.data.size()); pkt_->pts = k.pts; pkt_->dts = k.dts; pkt_->duration = k.lasts; if (k.key) pkt_->flags |= AV_PKT_FLAG_KEY; return pass(); }
  /// Sound and subtitle packets, in file order.
  void other(AVPacket* p) {
    if (!header_) { held_.push_back(av_packet_clone(p)); return; } if ((size_t)p->stream_index >= tracks_.size()) return;
    Track& t = tracks_[(size_t)p->stream_index]; if (!t.out) return; AVStream* s = rd_->format()->streams[p->stream_index]; const AVRational tb = s->time_base; const double late = lateness(t); const int64_t ts = p->pts != AV_NOPTS_VALUE ? p->pts : p->dts; if (ts == AV_NOPTS_VALUE) return; const double at = (double)ts * av_q2d(tb) + late, lasts = (double)p->duration * av_q2d(tb);
    struct Copy { AVPacket* p; ~Copy() { av_packet_free(&p); } } q{nullptr};
    if (s->codecpar->codec_type == AVMEDIA_TYPE_SUBTITLE) {
      q.p = av_packet_clone(p); if (!q.p || ((from_ >= 0 || to_ > 0) && !trim(q.p, tb, from_, to_ > 0 ? to_ : 1e18))) return; if (s->codecpar->codec_id == AV_CODEC_ID_HDMV_PGS_SUBTITLE) t.wiper.saw(q.p);
      if (t.text) { AVPacket* made = t.text->make(q.p); av_packet_free(&q.p); q.p = made; if (!made) return; } later(q.p, tb, by_); write(q.p, tb, t.out); return;
    }
    if (to_ > 0 && at >= to_) return; if (t.audio) { // to the sample
      if (later_ ? at + lasts <= from_ : at < (late < 0 && from_ < 0 ? base_ : from_) - 0.001) return; if (t.fresh && several_) { if (later_) t.audio->again(); t.audio->until(more_ && to_ > 0 ? to_ - late + by_ : 1e18); } t.fresh = false; if (by_ == 0) { hear(t, p); return; } q.p = av_packet_clone(p); if (q.p) { later(q.p, tb, by_); hear(t, q.p); } return;
    }
    if (!later_ && at < (late < 0 && from_ < 0 ? base_ : from_) - 0.001) return; if (several_ && ((more_ && to_ > 0 && at >= to_ - lasts / 2) || !t.joint.takes(at + by_ - zero_, lasts))) return;
    q.p = av_packet_clone(p); if (q.p) { later(q.p, tb, late + by_ + t.joint.late); write(q.p, tb, t.out); }
  }
  bool finish() {
    if (encoded_) { avcodec_send_frame(enc_, nullptr); if (!collect()) return false; } for (auto& t : tracks_) if (t.audio && t.out) hear(t, nullptr);
    int r = av_write_trailer(out_); if (r < 0) return fail("Can't finish the file", r); return err.empty();
  }
 private:
  Backend& be_; Reader* rd_; const ExportOptions& o_; const Looker& look_; /* only for open() */ std::string ext_, path_; double from_, to_, base_, zero_ /* what the new file's clock counts from */, by_ = 0; const bool several_; bool more_ /* another part follows */, later_ = false /* it is not the first */; AVFormatContext* out_ = nullptr; AVCodecContext* enc_ = nullptr; AVStream *vin_ = nullptr, *vout_ = nullptr; std::vector<Track> tracks_; std::vector<AVPacket*> held_; int bits_ = 8; AVPacket* pkt_ = nullptr; bool header_ = false, encoded_ = false; std::vector<int64_t> shown_; size_t packets_ = 0, depth_ = 0; double fps_ = 30;
  /// Seconds that a track comes later than in the file.
  double lateness(const Track& t) const { return t.out->codecpar->codec_type == AVMEDIA_TYPE_AUDIO ? o_.sound.delay : 0; }
  void hear(Track& t, const AVPacket* p) { const AVRational tb = t.audio->encoder()->time_base; t.audio->feed(p, [&](AVPacket* q) { later(q, tb, lateness(t)); write(q, tb, t.out); }); }
  bool fail(const char* what, int r) { if (err.empty()) err = std::string(what) + ": " + avErr(r); return false; }
  bool write(AVPacket* p, AVRational tb, AVStream* s) {
    later(p, tb, -zero_); av_packet_rescale_ts(p, tb, s->time_base); p->stream_index = s->index; p->pos = -1; int r = av_interleaved_write_frame(out_, p); return r < 0 ? fail("Can't write the file", r) : true;
  }
  /// The encoder's own decoding times only suit an even frame rate; with others a picture could be due before it is decoded. So
  /// picture n is decoded when the one `depth_` places before it is shown (as many as the encoder looks ahead).
  int64_t decodeTime() {
    if (!packets_ && pkt_->dts != AV_NOPTS_VALUE) while (depth_ + 1 < shown_.size() && shown_[depth_] - shown_[0] < pkt_->pts - pkt_->dts) depth_++;
    const size_t n = packets_++; return n >= depth_ ? shown_[n - depth_] : shown_[0] - (shown_[depth_] - shown_[n]);
  }
  bool collect() {
    while (true) { int r = avcodec_receive_packet(enc_, pkt_); if (r == AVERROR(EAGAIN) || r == AVERROR_EOF) return true; if (r < 0) return fail("Encoding failed", r); if (!pass()) return false; }
  }
  bool pass() { pkt_->dts = decodeTime(); if (pkt_->duration <= 0) pkt_->duration = std::max<int64_t>(1, (int64_t)std::llround(1 / (fps_ * av_q2d(enc_->time_base)))); const bool ok = write(pkt_, enc_->time_base, vout_); av_packet_unref(pkt_); return ok; }
  void addTrack(unsigned i, bool global) {
    AVStream* s = rd_->format()->streams[i]; Track& t = tracks_[i]; const auto type = s->codecpar->codec_type; const AVCodecID id = s->codecpar->codec_id; if (type != AVMEDIA_TYPE_AUDIO && type != AVMEDIA_TYPE_SUBTITLE) return;
    if (type == AVMEDIA_TYPE_AUDIO && (!copies(ext_, id) || o_.sound.shapes())) { t.audio = std::make_unique<AudioTranscoder>(); std::string e; if (!t.audio->open(s, global, e, &o_.sound)) { logf("sound track %u left out: %s", i, e.c_str()); t.audio.reset(); return; } }
    if (type == AVMEDIA_TYPE_SUBTITLE && (ext_ == "mkv" ? !avformat_query_codec(out_->oformat, id, FF_COMPLIANCE_EXPERIMENTAL) : id != AV_CODEC_ID_MOV_TEXT)) {
      t.text = std::make_unique<TextTranscoder>(); if (!t.text->open(s, ext_ == "mkv" ? AV_CODEC_ID_SUBRIP : AV_CODEC_ID_MOV_TEXT)) { t.text.reset(); logf("subtitle track %u left out: it does not fit in %s", i, ext_.c_str()); return; }
    }
    t.out = avformat_new_stream(out_, nullptr); if (t.audio) avcodec_parameters_from_context(t.out->codecpar, t.audio->encoder()); else if (t.text) avcodec_parameters_from_context(t.out->codecpar, t.text->encoder()); else { avcodec_parameters_copy(t.out->codecpar, s->codecpar); t.out->codecpar->codec_tag = 0; }
    t.out->time_base = t.audio ? t.audio->encoder()->time_base : s->time_base; t.out->disposition = s->disposition; av_dict_copy(&t.out->metadata, s->metadata, 0);
    if (const int k = o_.sound.track; type == AVMEDIA_TYPE_AUDIO && k >= 0 && k < (int)tracks_.size()) { if ((int)i == k) t.out->disposition |= AV_DISPOSITION_DEFAULT; else t.out->disposition &= ~AV_DISPOSITION_DEFAULT; } // players begin with the one that was chosen
  }
};
}  // namespace

TextTranscoder::~TextTranscoder() { avcodec_free_context(&dec_); avcodec_free_context(&enc_); }
bool TextTranscoder::open(const AVStream* in, AVCodecID to) {
  const AVCodecID id = in->codecpar->codec_id; const AVCodec *d = avcodec_find_decoder(id), *e = avcodec_find_encoder(to); if (!isText(id) || !d || !e) return false;
  dec_ = avcodec_alloc_context3(d); avcodec_parameters_to_context(dec_, in->codecpar); dec_->pkt_timebase = in->time_base; if (avcodec_open2(dec_, d, nullptr) < 0) return false;
  enc_ = avcodec_alloc_context3(e); enc_->time_base = {1, 1000}; if (const int n = dec_->subtitle_header_size; n > 0) { enc_->subtitle_header = (uint8_t*)av_mallocz((size_t)n + 1); memcpy(enc_->subtitle_header, dec_->subtitle_header, (size_t)n); enc_->subtitle_header_size = n; } return avcodec_open2(enc_, e, nullptr) >= 0;
}
AVPacket* TextTranscoder::make(const AVPacket* p) {
  AVSubtitle sub{}; int got = 0; if (avcodec_decode_subtitle2(dec_, &sub, &got, p) < 0 || !got) return nullptr; std::vector<uint8_t> buf(65536); sub.start_display_time = 0; const int n = avcodec_encode_subtitle(enc_, buf.data(), (int)buf.size(), &sub); avsubtitle_free(&sub); if (n <= 0) return nullptr;
  AVPacket* q = av_packet_alloc(); av_new_packet(q, n); memcpy(q->data, buf.data(), (size_t)n); q->pts = q->dts = p->pts; q->duration = p->duration; return q;
}

constexpr double kLook = 0.7; // how much of the work for a GIF is getting its pictures
constexpr const char* kNoName = "The finished file can't get its name. Is the old one open somewhere?";

bool Exporter::run(const ExportOptions& given, const Progress& progress, std::string& err) {
  if (isPhoto(given.input)) return photo(given, progress, err);
  ExportOptions o = given; std::vector<Span> parts = std::move(o.parts); o.parts.clear(); if (parts.size() == 1) { o.start = parts[0].start; o.end = parts[0].end; } const bool several = parts.size() > 1; const std::string ext = extension(o.output);
  if (!o.redraw.model.empty()) { if (several) { err = "FlashVSR+ draws one part at a time."; return false; } o.redrawn = true; return ext == "png" ? picture(o, progress, err) : o.redraw.compare ? sample(o, progress, err) : redraw(o, progress, err); }
  if (ext == "png" || ext == "jpg") { err = "This is not a picture, or it is damaged."; return false; }
  auto awake = stayAwake("Converting a video"); const bool gif = o.upright = ext == "gif"; o.bits = gif ? 0 : cleanBits(be_, o); const double early = std::max(0., o.sound.delay); // sound that comes later begins further back in the file
  std::vector<Shot> shots; if (!several) shots = {{o.start, o.start, o.end}}; else if (gif) { err = "A moving picture is made of one part."; return false; } else if (!toPictures(o.input, parts, shots, [this] { return hold_.cancel.load(); }, err)) return false;
  const std::string part = o.output + ".part." + ext; bool ok = false; ExportProgress pr; const double t0 = now(); double lastSay = 0;
  {
    PictureOptions of = o; std::unique_ptr<Pictures> in; std::unique_ptr<Gif> moving; double due = -1e18, last = 0; // the last three for a GIF
    std::unique_ptr<Muxer> mux; std::mutex outM; /* guards mux */ Target target; double zero = 0, at = 0, total = 0.1; std::vector<Placed> placed; int64_t shown = INT64_MIN; int scenes = 0;
    // Encoding has a thread of its own, so the next frames can be decoded and composited meanwhile.
    struct Made { FramePtr f; int64_t pts; }; Queue<Made> queue(6); std::atomic<bool>& bad = hold_.bad; bool first = true;
    std::thread encoder([&] { Made k; while (queue.pop(k)) { std::lock_guard<std::mutex> l(outM); if (!mux->encode(*k.f, k.pts)) { hold_.set(bad); queue.abort(); break; } } });
    for (size_t k = 0; k < shots.size() && !hold_.cancel && !bad; k++) {
      // Every part has a reader, a restorer and an enhancer of its own: nothing is made up between pictures that do not belong together.
      ok = false; in.reset(); const Shot& s = shots[k]; of.start = s.picture; of.end = s.end - (several && s.end > 0 ? 1e-4 : 0); in = std::make_unique<Pictures>(be_, pool_, of, hold_); if (!in->open(early)) { err = in->err; bad = true; break; } Reader& rd = in->rd;
      const double base = in->base, from = s.start > 0 ? base + s.start : -1, to = s.end > 0 ? base + s.end : 0, begins = base + s.start; if (!k) zero = begins; const double by = at + zero - begins; // seconds that it comes later in the new file
      if (!k) {
        const double whole = rd.format()->duration > 0 ? rd.format()->duration / (double)AV_TIME_BASE : 0; total = 0; for (auto& p : shots) total += (p.end > 0 ? p.end : whole) - p.start; total = std::max(0.1, total);
        mux = std::make_unique<Muxer>(be_, rd, o, *in->look, ext, part, from, to, base, several); target = targetFor(o.extras, in->look->width, in->look->height, rd.fps(), in->look->turned() ? 0 : rotationOf(rd.video()));
      } else { std::lock_guard<std::mutex> l(outM); mux->next(rd, from, to, by, k + 1 == shots.size()); }
      if (!gif) rd.onPacket = [&](AVPacket* p) { std::lock_guard<std::mutex> l(outM); mux->other(p); };
      const int64_t later = std::llround(by / (target.smooth ? 1. / Target::kClock : av_q2d(rd.unit()))); bool none = true; double ends = begins;
      auto put = [&](const FramePtr& f, int64_t pts) { pts += later; if (target.smooth && shown != INT64_MIN) pts = shown + target.step * std::max<int64_t>(1, std::llround((double)(pts - shown) / target.step)); /* evenly apart also where parts meet */ shown = pts; return queue.push({f, pts}); };
      std::unique_ptr<Enhancer> more; if (target.any()) { more = std::make_unique<Enhancer>(be_, target, rd.fps(), put); if (!more->start(err)) bad = true; }
      while (!hold_.cancel && !bad) {
        FramePtr f = in->next(); if (!f) { if (hold_.cancel || bad) break; if (!in->err.empty()) { err = in->err; bad = true; break; } if (in->over) rd.rest(to + 0.5 - std::min(0., o.sound.delay)); ok = !none; if (none) err = several ? "No pictures could be read from one of the parts." : "No pictures could be read from this file."; break; }
        if (none && several && f->time < begins - 1e-6) { f->time = begins; f->pts = std::llround(begins / av_q2d(rd.unit())); } /* it stands there since before that */ none = false; ends = f->time + 1 / rd.fps(); if (first) { std::lock_guard<std::mutex> l(outM); if (!gif && !mux->open(*f, target)) { bad = true; break; } first = false; }
        if (last = f->time; !gif || last >= due) { // the pictures of a GIF are further apart
          FramePtr c = in->finish(f, gif ? f->color.bits : mux->bits()); if (!c) { err = in->err; bad = true; break; }
          if (gif) { due = last + 1 / Gif::kMost; const auto* v = rd.decoder(); if (!moving) { const AVRational a = av_guess_sample_aspect_ratio(rd.format(), rd.video(), nullptr); moving = std::make_unique<Gif>(in->look->width, in->look->height, in->look->pixel(a.num > 0 && a.den > 0 ? av_q2d(a) : 1), o.size); } if (!moving->add(be_.pixels(*c, false), c->color, v->color_trc, v->color_primaries, last)) { err = "A picture could not be made smaller."; bad = true; break; } }
          else if (more ? !more->push(c) : !put(c, f->pts)) break;
        }
        pr.frames++; pr.time = at + f->time - begins; if (now() - lastSay > 0.1) { lastSay = now(); pr.done = clampv(pr.time / total * (gif ? kLook : 1), 0.0, 0.999); pr.fps = pr.frames / (now() - t0); pr.scenes = scenes + in->scenes(); progress(pr); }
      }
      if (more) { if (ok && !hold_.cancel && !bad && !more->finish(several ? to : 0)) { ok = false; if (err.empty()) err = "The pictures could not be made larger or smoother."; } if (!ok || hold_.cancel || bad) queue.abort(); more.reset(); }
      if (!ok) break; scenes += in->scenes(); if (to > 0) ends = to; due = ends; placed.push_back({begins - base, to > 0 ? to - base : 1e18, at}); at += ends - begins;
    }
    ok = ok && !hold_.cancel && !bad; if (ok) queue.close(); else queue.abort(); encoder.join(); ok = ok && !bad;
    if (gif) ok = ok && moving && moving->write(part, due, [&](double d) { if (now() - lastSay > 0.1) { lastSay = now(); pr.done = kLook + (1 - kLook) * d; progress(pr); } }, hold_.cancel, err); else if (ok) { if (several) mux->chapters(placed); ok = mux->finish(); }
    if (err.empty() && mux) err = mux->err; pr.scenes = scenes;
  }
  if (ok && !replaceFile(part, o.output)) { ok = false; err = kNoName; } if (!ok) removeFile(part);
  if (ok) { pr.done = 1; pr.fps = pr.frames / (now() - t0); progress(pr); } return ok;
}

void Redraw::size(int w, int h, int& width, int& height) const { const double k = longer > 0 ? std::min((double)longer / std::max(w, h), (double)shorter / std::min(w, h)) : 1; width = std::max(16, (int)std::lround(w * k / 2) * 2); height = std::max(16, (int)std::lround(h * k / 2) * 2); }

/// All that makes a difference to the finished pictures. The pieces of a video that has changed since, or was to look otherwise, are of no use.
static std::string keyOf(const ExportOptions& o) {
  int64_t size = 0, time = 0; fileStamp(o.input, size, time); const Look& l = o.look; std::string s = o.input; auto add = [&](double v) { char b[40]; snprintf(b, sizeof b, " %.9g", v); s += b; };
  for (double v : {3. /* how pieces are made */, (double)size, (double)time, o.start, o.end, o.quality, (double)o.restore, (double)o.stride, (double)o.fields, (double)o.extras.smooth, (double)o.redraw.longer, (double)o.redraw.shorter, o.cleaning.noise, o.cleaning.blocks, (double)o.cleaning.fine, (double)o.cleaning.tape, l.gain, l.power, l.lift, (double)l.turn, (double)l.mirror, l.left, l.top, l.width, l.height, l.shape}) add(v); for (double v : l.mix) add(v); return s + " " + o.codec + " " + o.redraw.model.substr(o.redraw.model.find_last_of('/') + 1);
}

/// Says every second how far FlashVSR+ is. The pictures come 16 at a time, so in between it goes by how long those before them took.
class Clock {
 public:
  /// `all`: how many pictures there will be, `made` those from before, `early`: how many times 16 come before the first one that is new.
  Clock(double all, double made, int early, double pace, const Exporter::Progress& say, const std::function<bool()>& resting) : all_(std::max(all, 1.)), made_(made), pace_(pace), last_(now()), early_(early), say_(say), resting_(resting), thread_([this] { run(); }) {}
  ~Clock() { { std::lock_guard<std::mutex> l(m_); stop_ = true; } cv_.notify_all(); thread_.join(); }
  void picture(double time) { std::lock_guard<std::mutex> l(m_); time_ = time; made_++; fresh_++; early_ = 0; if (fresh_ == 1) { fresh_ += 3; last_ = now(); return; } if (fresh_ % 16) return; const double t = now(), took = t - last_; if (seen_++ || pace_ <= 0) pace_ = pace_ > 0 && seen_ > 1 ? pace_ + (took - pace_) * 0.35 : took; last_ = t; }
 private:
  std::mutex m_; std::condition_variable cv_; const double all_; double made_, pace_, last_, time_ = 0; int early_, seen_ = 0; int64_t fresh_ = 0; bool stop_ = false; const Exporter::Progress& say_; std::function<bool()> resting_; std::thread thread_;
  void run() {
    std::unique_lock<std::mutex> l(m_); while (!cv_.wait_for(l, std::chrono::seconds(1), [&] { return stop_; })) {
      if (resting_()) last_ += 1; ExportProgress p; const double part = pace_ > 0 ? (now() - last_) / pace_ - early_ : 0; p.done = clampv((made_ + 16 * clampv(part, 0., 0.95)) / all_, 0., 0.995); p.frames = (int64_t)made_; p.time = time_; if (pace_ > 0) { p.pace = seen_ > 1 ? pace_ : 0; p.fps = 16 / pace_; p.left = std::max(1., ((all_ - made_) / 16 + early_ - (part + early_)) * pace_); } l.unlock(); say_(p); l.lock();
    }
  }
};

/// What has to stay as it is in the pictures that are being drawn (stays.h), until they come back.
class Staying {
 public:
  Staying(Backend& be, Pictures& in) : be_(be), in_(in), w_(in.look->width), h_(in.look->height) {}
  bool goes(const Frame& c) { std::vector<Stay> s; if (!in_.stays(c, s)) return false; if (!s.empty()) { std::lock_guard<std::mutex> l(m_); line_[c.index] = std::move(s); } return true; }
  bool comes(const Frame& f) { std::vector<Stay> s; { std::lock_guard<std::mutex> l(m_); if (auto it = line_.find(f.index); it != line_.end()) s = std::move(it->second); line_.erase(line_.begin(), line_.upper_bound(f.index)); } return putBack(be_, f, s, w_, h_); }
 private:
  Backend& be_; Pictures& in_; const int w_, h_; std::mutex m_; std::map<int64_t, std::vector<Stay>> line_;
};
constexpr const char* kNotPut = "A picture could not be finished.";

/// FlashVSR+ takes hours, so what is finished is kept in pieces, and they are put together with the sound in the end.
bool Exporter::redraw(const ExportOptions& given, const Progress& progress, std::string& err) {
  auto awake = stayAwake("Converting a video"); ExportOptions o = given; o.ahead = 20; o.bits = cleanBits(be_, o); if (!(err = Redrawer::without()).empty()) return false; Pieces kept(o.redraw.folder, keyOf(o));
  for (bool again = false;; again = true) { if (kept.count() && kept.tail().last) break; bool other = false; if (draw(o, kept, progress, other, err)) break; if (!other || again) return false; kept.clear(); err.clear(); } // those from before don't fit any more
  if (!join(o, kept, err)) return false; kept.clear(); ExportProgress p; p.done = 1; progress(p); return true;
}

/// Makes the pieces that are missing. The network goes on from the 32 pictures before them, which it only sees again, so that nothing shows where it was cut off.
/// `other`: the pieces from before belong to something else after all.
bool Exporter::draw(const ExportOptions& o, Pieces& kept, const Progress& progress, bool& other, std::string& err) {
  const int n = kept.count(); const int64_t skipped = n ? (int64_t)kPiece * n - 32 : 0; Pictures in(be_, pool_, o, hold_); if (!in.open(0, n ? kept.tail().time : NAN)) { err = in.err; return false; } Reader& rd = in.rd;
  Extras x; x.smooth = o.extras.smooth; int W, H; o.redraw.size(in.look->width, in.look->height, W, H); const Target t = targetFor(x, W, H, rd.fps()); const double whole = rd.format()->duration > 0 ? rd.format()->duration / (double)AV_TIME_BASE : 0, all = std::max(0.1, (o.end > 0 ? std::min(o.end, whole > 0 ? whole : 1e18) : whole) - std::max(0., o.start)) * rd.fps();
  std::map<int64_t, std::pair<double, int64_t>> places; std::mutex placesM; /* the pictures to go on from: every 48th */ bool ok = false; std::string wrong; // what went wrong on the thread that writes
  Clock clock(all, n ? (double)kPiece * n - 3 : 0, n ? 2 : 0, o.redraw.pace, progress, [this] { std::lock_guard<std::mutex> l(m_); return resting_; });

  // Finished pictures become pieces, on whichever thread they come
  AVCodecContext* enc = nullptr; AVPacket* pkt = av_packet_alloc(); Piece piece; int64_t counted = -1;
  auto collect = [&] { while (true) { const int r = avcodec_receive_packet(enc, pkt); if (r == AVERROR(EAGAIN) || r == AVERROR_EOF) return true; if (r < 0) { wrong = "Encoding failed: " + avErr(r); return false; } Piece::Packet k; k.pts = pkt->pts; k.dts = pkt->dts == AV_NOPTS_VALUE ? pkt->pts : pkt->dts; k.lasts = pkt->duration; k.key = pkt->flags & AV_PKT_FLAG_KEY; k.data.assign(pkt->data, pkt->data + pkt->size); piece.packets.push_back(std::move(k)); av_packet_unref(pkt); } };
  auto close = [&](bool last, int64_t next) {
    if (enc) { avcodec_send_frame(enc, nullptr); if (!collect()) return false; avcodec_free_context(&enc); } else piece.extra = kept.tail().extra; piece.last = last; piece.next = next;
    if (!last) { std::lock_guard<std::mutex> l(placesM); auto it = places.find((int64_t)kPiece * (kept.count() + 1) - 32); if (it == places.end()) { wrong = "The pictures don't come in order."; return false; } piece.time = it->second.first; piece.pts = it->second.second; places.erase(places.begin(), it); } const bool fine = kept.add(piece, wrong); piece = Piece(); return fine;
  };
  auto write = [&](const FramePtr& f, int64_t pts) {
    const int64_t i = skipped + f->index; while ((i + 3) / kPiece > kept.count()) if (!close(false, pts)) return false; if (!enc) { enc = videoEncoder(be_, rd, o, *in.look, *f, t, true, wrong); if (!enc) return false; piece.extra.assign(enc->extradata, enc->extradata + enc->extradata_size); if (kept.count() && kept.tail().extra != piece.extra) { other = true; return false; } }
    AVFrame* a = be_.toEncoder(*f, enc); a->pts = pts; const int r = avcodec_send_frame(enc, a); av_frame_free(&a); if (r < 0) { wrong = "Encoding failed: " + avErr(r); return false; } piece.until = f->time; if (i > counted) { counted = i; clock.picture(f->time); } return collect();
  };
  std::unique_ptr<Enhancer> more; if (t.smooth) { more = std::make_unique<Enhancer>(be_, t, rd.fps(), write); if (!more->start(err)) { av_packet_free(&pkt); return false; } if (n) more->goOn(kept.tail().next); }
  Staying staying(be_, in); Redrawer drawer(be_, {o.redraw.model, W, H, n ? 3 * n - 2 : 0, n ? 2 : 0}, [&](const FramePtr& f) { if (!staying.comes(*f)) { wrong = kNotPut; return false; } return more ? more->push(f) : write(f, f->pts); }); use(&drawer);

  bool first = true, drawn = true; int bits = 8;
  while (!hold_.cancel) {
    FramePtr f = in.next(); if (!f) { ok = in.err.empty() && !hold_.cancel && !first; if (first && in.err.empty()) in.err = "No pictures could be read from this file."; break; } if (first) { first = false; bits = depthOf(o, *f); if (n && f->pts != kept.tail().pts) { other = true; break; } }
    if (const int64_t i = skipped + f->index; i % kPiece == kPiece - 32) { std::lock_guard<std::mutex> l(placesM); places[i] = {f->time, f->pts}; } const FramePtr c = in.finish(f, bits); if (!c || !staying.goes(*c)) break; if (!drawer.push(c)) { drawn = false; break; }
  }
  std::string why; if (ok && !drawer.finish(why)) { ok = false; drawn = false; } if (ok && more && !more->finish()) { ok = false; why = "The pictures in between could not be made."; } if (!drawn && why.empty()) why = drawer.why(); drawer.end(); if (more) more->stop(); drawer.stop(); use(nullptr); more.reset();
  if (ok && !close(true, 0)) ok = false; avcodec_free_context(&enc); av_packet_free(&pkt); if (!ok && !hold_.cancel) err = !wrong.empty() ? wrong : !in.err.empty() ? in.err : why; return ok && !hold_.cancel;
}

/// Puts the pieces into one file, together with the sound and all else that is in the video.
bool Exporter::join(const ExportOptions& given, const Pieces& kept, std::string& err) {
  ExportOptions o = given; o.restore = o.redrawn = false; o.cleaning = {}; const std::string ext = extension(o.output), part = o.output + ".part." + ext; bool ok = false;
  {
    Pictures in(be_, pool_, o, hold_); if (!in.open(std::max(0., o.sound.delay))) { err = in.err; return false; } Reader& rd = in.rd; Muxer mux(be_, rd, o, *in.look, ext, part, in.from, in.to, in.base); Piece piece; int at = 0; size_t k = 0; bool open = false; ok = true;
    auto put = [&](double until) { while (ok && !hold_.cancel) { if (k == piece.packets.size()) { if (at == kept.count()) return; if (!kept.read(at++, piece)) { err = "What was finished before can’t be read any more."; ok = false; return; } k = 0; mux.coming(piece); continue; } if (mux.when(piece.packets[k]) > until) return; ok = mux.put(piece.packets[k++]); } };
    rd.onPacket = [&](AVPacket* p) { if (open && p->dts != AV_NOPTS_VALUE) put((double)p->dts * av_q2d(rd.format()->streams[p->stream_index]->time_base)); mux.other(p); }; Extras x; x.smooth = o.extras.smooth; int W, H; o.redraw.size(in.look->width, in.look->height, W, H);
    const FramePtr f = in.next(); if (!f) { err = in.err.empty() ? "No pictures could be read from this file." : in.err; return false; } ok = mux.open(*f, targetFor(x, W, H, rd.fps()), &kept.tail().extra); open = ok; if (ok) { rd.rest(in.to > 0 ? in.to + 0.5 - std::min(0., o.sound.delay) : 1e18); put(1e18); } ok = ok && !hold_.cancel && mux.finish(); if (err.empty()) err = mux.err;
  }
  if (ok && !replaceFile(part, o.output)) { ok = false; err = kNoName; } if (!ok) removeFile(part); return ok;
}

/// About two seconds to look at before the long run, without sound: above as Beryl enlarges them by itself, below as FlashVSR+ draws them.
bool Exporter::sample(const ExportOptions& o, const Progress& progress, std::string& err) {
  if (!(err = Redrawer::without()).empty()) return false; const std::string part = o.output + ".part." + extension(o.output); bool ok = false;
  {
    Pictures in(be_, pool_, o, hold_); if (!in.open()) { err = in.err; return false; } Reader& rd = in.rd; int W, H; o.redraw.size(in.look->width, in.look->height, W, H); const int64_t n = 16 * std::max(1L, std::lround((2 * rd.fps() + 3) / 16)) - 3; // what comes out of so many rounds of the network
    EnhanceOptions q; q.width = W; q.height = H; q.upscale = W > in.look->width * 1.15; q.rate = rd.fps(); std::unique_ptr<PictureMaker> quick = be_.makePictures(q, err); if (!quick) return false; Target t; t.width = W; t.height = 2 * H; Muxer mux(be_, rd, o, *in.look, extension(o.output), part, in.from, 0, in.base); std::mutex m; std::deque<FramePtr> before; std::string wrong; int64_t made = 0; std::atomic<bool> all{false};
    Clock clock((double)n, 0, 0, o.redraw.pace, progress, [this] { std::lock_guard<std::mutex> l(m_); return resting_; }); Staying staying(be_, in);
    Redrawer drawer(be_, {o.redraw.model, W, H}, [&](const FramePtr& f) {
      if (!staying.comes(*f)) { wrong = kNotPut; return false; } FramePtr was; { std::lock_guard<std::mutex> l(m); was = before.front(); before.pop_front(); } const EnhancedPtr e = quick->prepare(was); const FramePtr up = e ? quick->finish(*e) : nullptr, both = up ? be_.blank(*f, W, 2 * H) : nullptr; if (!both) { wrong = "The sample could not be put together."; return false; }
      const Pixels a = be_.pixels(*up, false), b = be_.pixels(*f, false), d = be_.pixels(*both, true); if (!a.data[0] || !b.data[0] || !d.data[0] || a.width != W || a.height != H) { wrong = "The sample could not be put together."; return false; } const size_t by = d.bits > 8 ? 2 : 1;
      for (int i : {0, 1}) { const int rows = i ? H / 2 : H; const size_t row = (size_t)W * by; for (int y = 0; y < 2 * rows; y++) { const Pixels& s = y < rows ? a : b; memcpy(d.data[i] + y * d.stride[i], s.data[i] + (y % rows) * s.stride[i], row); } }
      if ((!made && !mux.open(*both, t)) || !mux.encode(*both, f->pts)) { wrong = mux.err; return false; } clock.picture(f->time); if (++made < n) return true; all = true; return false; // the rest is not needed
    }); use(&drawer); int64_t given = 0; bool drawn = true;
    for (FramePtr f; !hold_.cancel && !all && given < n + 4 && (f = in.next()); given++) { const FramePtr c = in.finish(f, 8); if (!c || !staying.goes(*c)) break; { std::lock_guard<std::mutex> l(m); before.push_back(c); } if (!drawer.push(c)) { drawn = all; break; } }
    std::string why; if (!hold_.cancel && in.err.empty() && drawn && given) { if (drawer.finish(why)) all = made > 0; else if (all) why.clear(); } else if (!drawn) why = drawer.why(); drawer.stop(); use(nullptr); ok = all && !hold_.cancel && mux.finish(); if (!ok && !hold_.cancel) err = !wrong.empty() ? wrong : !in.err.empty() ? in.err : !why.empty() ? why : !mux.err.empty() ? mux.err : "No pictures could be read from this file.";
  }
  if (ok && !replaceFile(part, o.output)) { ok = false; err = kNoName; } if (!ok) removeFile(part); return ok;
}

/// The pixels of a picture for FFmpeg, as long as both are there.
static AVFrame* framed(const Pixels& p) { AVFrame* a = av_frame_alloc(); a->format = p.bits > 8 ? AV_PIX_FMT_P010 : AV_PIX_FMT_NV12; a->width = p.width; a->height = p.height; for (int i : {0, 1}) { a->data[i] = p.data[i]; a->linesize[i] = (int)p.stride[i]; } return a; }

static bool writePng(const Pixels& p, const ColorInfo& c, const std::string& path) {
  AVFrame *in = framed(p), *o = av_frame_alloc(); o->format = AV_PIX_FMT_RGB24; o->width = p.width; o->height = p.height; SwsContext* s = sws_getContext(p.width, p.height, (AVPixelFormat)in->format, p.width, p.height, AV_PIX_FMT_RGB24, SWS_BICUBIC | SWS_ACCURATE_RND | SWS_FULL_CHR_H_INT, nullptr, nullptr, nullptr); const AVCodec* k = avcodec_find_encoder(AV_CODEC_ID_PNG); AVCodecContext* e = avcodec_alloc_context3(k); AVPacket* q = av_packet_alloc(); bool ok = false;
  e->width = p.width; e->height = p.height; e->pix_fmt = AV_PIX_FMT_RGB24; e->time_base = {1, 1}; e->compression_level = 2;
  if (s && k && av_frame_get_buffer(o, 0) >= 0 && avcodec_open2(e, k, nullptr) >= 0) { sws_setColorspaceDetails(s, coefficients(c.matrix), c.full, coefficients(c.matrix), 1, 0, 1 << 16, 1 << 16); sws_scale(s, in->data, in->linesize, 0, p.height, o->data, o->linesize); if (avcodec_send_frame(e, o) >= 0 && avcodec_send_frame(e, nullptr) >= 0 && avcodec_receive_packet(e, q) >= 0) if (FILE* f = fopen(path.c_str(), "wb")) { ok = fwrite(q->data, 1, (size_t)q->size, f) == (size_t)q->size; ok = !fclose(f) && ok; } }
  av_packet_free(&q); avcodec_free_context(&e); sws_freeContext(s); av_frame_free(&in); av_frame_free(&o); return ok;
}

/// One picture. Eight before it and as many after it are drawn with it: what can't be seen in the one may be there in the others.
bool Exporter::picture(const ExportOptions& given, const Progress& progress, std::string& err) {
  if (!(err = Redrawer::without()).empty()) return false; ExportOptions o = given; double fps; { Reader r; if (!r.open(o.input, be_, err, false, 0, {}, o.fields)) return false; fps = r.fps(); } const double before = std::min(o.start, 8.1 / fps); o.start -= before; o.end = 0; o.upright = true; o.ahead = 3; const std::string part = o.output + ".part.png"; std::string wrong; bool ok = false;
  {
    Pictures in(be_, pool_, o, hold_); if (!in.open()) { err = in.err; return false; } const double at = in.base + given.start - 0.3 / fps; int W, H; o.redraw.size(in.look->width, in.look->height, W, H); std::atomic<bool> there{false}; int64_t n = 0, wanted = INT64_MAX; // so many are needed until it comes out
    Clock clock(16, 0, 0, o.redraw.pace, progress, [this] { std::lock_guard<std::mutex> l(m_); return resting_; }); FramePtr last; Staying staying(be_, in); Redrawer drawer(be_, {o.redraw.model, W, H}, [&](const FramePtr& f) { if (!staying.comes(*f)) { wrong = kNotPut; return false; } last = f; clock.picture(f->time); if (f->time < at) return true; there = true; return false; }); use(&drawer); bool drawn = true;
    for (FramePtr f; !hold_.cancel && !there && n < wanted && (f = in.next()); n++) { if (wanted == INT64_MAX && f->time >= at) wanted = 16 * ((f->index + 3) / 16 + 1) + 1; const FramePtr c = in.finish(f, 8); if (!c || !staying.goes(*c)) break; if (!drawer.push(c)) { drawn = there; break; } }
    std::string why; if (!hold_.cancel && in.err.empty() && drawn) drawer.finish(why); drawer.stop(); use(nullptr); if (last && !hold_.cancel) { ok = writePng(be_.pixels(*last, false), last->color, part); if (!ok) wrong = "The picture can’t be written. Is the disk full?"; } if (!ok && !hold_.cancel) err = !wrong.empty() ? wrong : !in.err.empty() ? in.err : !why.empty() ? why : drawer.why();
  }
  if (ok && !replaceFile(part, o.output)) { ok = false; err = kNoName; } if (!ok) removeFile(part); return ok;
}

/// A picture that is no video, as one that stands still: it is given again and again until what was made of the ninth comes out, as in picture(). `s`: what stays as it is.
FramePtr Exporter::drawn(const FramePtr& f, const std::vector<Stay>& s, const Redraw& r, const Progress& progress, std::string& err) {
  int W, H; r.size(f->width, f->height, W, H); std::atomic<bool> there{false}; bool put = true; FramePtr last; Clock clock(16, 0, 0, r.pace, progress, [this] { std::lock_guard<std::mutex> l(m_); return resting_; });
  Redrawer drawer(be_, {r.model, W, H}, [&](const FramePtr& g) { last = g; clock.picture(g->time); there = g->index >= 8; return !there; }); use(&drawer); bool taken = true; for (int i = 0; i < 17 && taken && !there && !hold_.cancel; i++) { f->index = f->pts = i; f->time = i / 25.; taken = drawer.push(f); }
  std::string why; if (!hold_.cancel && (taken || there)) drawer.finish(why); drawer.stop(); use(nullptr); if (last && !hold_.cancel) put = putBack(be_, *last, s, f->width, f->height); if (last && put && !hold_.cancel) return last; if (!hold_.cancel) err = !put ? kNotPut : !why.empty() ? why : drawer.why(); return nullptr;
}

bool restoredJpeg(Backend& be, RestorePool& pool, const std::string& path, double at, int width, Fields fields, Hold& hold, std::vector<uint8_t>& out) {
  double base; std::string err; { Reader r; if (!r.open(path, be, err, true, 0, [&] { return hold.cancel.load(); }, fields)) return false; const auto* f = r.format(); base = f->start_time != AV_NOPTS_VALUE ? f->start_time / (double)AV_TIME_BASE : 0; r.seek(at); const FramePtr p = r.next(); if (!p || be.analyse(*p, 0.06f).found.empty()) return false; } // most pictures are done with that
  PictureOptions o; o.input = path; o.start = std::max(0., at - base); o.end = o.start + 0.6; o.fields = fields; Pictures in(be, pool, o, hold); if (!in.open()) return false; const FramePtr f = in.next(), c = f ? in.finish(f, 8) : nullptr; if (!c || c == f) return false;
  const Pixels p = be.pixels(*c, false); if (!p.data[0]) return false; AVFrame* a = framed(p); SwsContext* s = nullptr; int w, h; smallSize(in.rd.format(), in.rd.video(), a, width, w, h); const bool ok = smallJpeg(a, c->color, w, h, s, out); sws_freeContext(s); av_frame_free(&a); return ok;
}

}  // namespace lp
