// SPDX-License-Identifier: AGPL-3.0
#include "exporter.h"
#include "gif.h"
#include "system.h"
#include <algorithm>

namespace lp {

namespace {
struct Track { AVStream* out = nullptr; std::unique_ptr<AudioTranscoder> audio; std::unique_ptr<TextTranscoder> text; };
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

/// The output file: one encoded video stream, everything else copied or converted when the container asks for it.
class Muxer {
 public:
  Muxer(Backend& be, Reader& rd, const ExportOptions& o, const Looker& look, std::string ext, std::string path, double from, double to, double base) : be_(be), rd_(rd), o_(o), look_(look), ext_(std::move(ext)), path_(std::move(path)), from_(from), to_(to), base_(base) { pkt_ = av_packet_alloc(); if (from >= 0) shift_ = (int64_t)(from * AV_TIME_BASE); }
  ~Muxer() { for (auto* p : held_) av_packet_free(&p); av_packet_free(&pkt_); avcodec_free_context(&enc_); if (out_) { if (out_->pb) avio_closep(&out_->pb); avformat_free_context(out_); } }
  std::string err;
  int bits() const { return bits_; }

  /// Size, depth and colours come from the first picture.
  bool open(const Frame& f, const Target& t) {
    int r = avformat_alloc_output_context2(&out_, nullptr, ext_ == "mkv" ? "matroska" : ext_ == "mov" ? "mov" : "mp4", path_.c_str()); if (r < 0) return fail("Can't make this kind of file", r);
    AVFormatContext* in = rd_.format(); vin_ = rd_.video(); const bool global = out_->oformat->flags & AVFMT_GLOBALHEADER;
    bits_ = o_.codec == "prores" || (o_.codec == "hevc" && f.color.bits > 8) ? 10 : 8; enc_ = openEncoder(be_, o_.codec, bits_, o_.quality, false, [&](AVCodecContext* e) {
      e->width = t.width; e->height = t.height; e->time_base = rd_.unit(); e->framerate = rd_.halved() ? AVRational{0, 1} : av_guess_frame_rate(in, vin_, nullptr); if (e->framerate.num <= 0) e->framerate = av_d2q(rd_.fps(), 100000); if (t.smooth) { e->time_base = {1, Target::kClock}; e->framerate = {Target::kClock, t.step}; } fps_ = av_q2d(e->framerate);
      { const AVRational a = av_guess_sample_aspect_ratio(in, vin_, nullptr); const double was = a.num > 0 && a.den > 0 ? av_q2d(a) : 1, is = look_.pixel(was); e->sample_aspect_ratio = is == was ? a : av_d2q(is, 1000); } e->gop_size = std::max(12, (int)std::lround(fps_ * 4)); e->max_b_frames = o_.codec == "prores" ? 0 : 2;
      AVCodecContext* d = rd_.decoder(); e->color_range = f.color.full ? AVCOL_RANGE_JPEG : AVCOL_RANGE_MPEG; e->color_primaries = d->color_primaries; e->color_trc = d->color_trc; e->colorspace = d->colorspace; e->chroma_sample_location = d->chroma_sample_location; if (global) e->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
    }, err); if (!enc_) return false;
    vout_ = avformat_new_stream(out_, nullptr); encoderParameters(vout_->codecpar, enc_); vout_->time_base = enc_->time_base; const bool own = t.smooth || rd_.halved(); vout_->avg_frame_rate = own ? enc_->framerate : vin_->avg_frame_rate; vout_->r_frame_rate = own ? enc_->framerate : vin_->r_frame_rate; vout_->sample_aspect_ratio = enc_->sample_aspect_ratio; vout_->disposition = vin_->disposition;
    av_dict_copy(&vout_->metadata, vin_->metadata, 0); av_dict_set(&vout_->metadata, "encoder", nullptr, 0); av_dict_set(&vout_->metadata, "rotate", nullptr, 0);
    for (auto t : {AV_PKT_DATA_DISPLAYMATRIX, AV_PKT_DATA_MASTERING_DISPLAY_METADATA, AV_PKT_DATA_CONTENT_LIGHT_LEVEL, AV_PKT_DATA_STEREO3D, AV_PKT_DATA_SPHERICAL})
      if (auto* sd = t == AV_PKT_DATA_DISPLAYMATRIX && look_.turned() ? nullptr : av_packet_side_data_get(vin_->codecpar->coded_side_data, vin_->codecpar->nb_coded_side_data, t)) { if (av_packet_side_data_get(vout_->codecpar->coded_side_data, vout_->codecpar->nb_coded_side_data, t)) continue; if (auto* n = av_packet_side_data_new(&vout_->codecpar->coded_side_data, &vout_->codecpar->nb_coded_side_data, t, sd->size, 0)) memcpy(n->data, sd->data, sd->size); }
    tracks_.resize(in->nb_streams); for (unsigned i = 0; i < in->nb_streams; i++) if (in->streams[i] != vin_) addTrack(i, global);
    av_dict_copy(&out_->metadata, in->metadata, 0);
    if (from_ < 0 && to_ <= 0 && in->nb_chapters) { out_->chapters = (AVChapter**)av_calloc(in->nb_chapters, sizeof(AVChapter*)); for (unsigned i = 0; i < in->nb_chapters; i++) { auto* a = in->chapters[i]; auto* b = (AVChapter*)av_mallocz(sizeof(AVChapter)); b->id = a->id; b->time_base = a->time_base; b->start = a->start; b->end = a->end; av_dict_copy(&b->metadata, a->metadata, 0); out_->chapters[out_->nb_chapters++] = b; } }
    if ((r = avio_open(&out_->pb, path_.c_str(), AVIO_FLAG_WRITE)) < 0) return fail("Can't create the file", r);
    AVDictionary* mo = nullptr; if (ext_ != "mkv") av_dict_set(&mo, "movflags", "+faststart", 0); r = avformat_write_header(out_, &mo); av_dict_free(&mo); if (r < 0) return fail("This container can't hold these streams", r);
    header_ = true; for (auto*& p : held_) { other(p); av_packet_free(&p); } held_.clear(); return err.empty();
  }
  bool encode(const Frame& f, int64_t pts) { AVFrame* a = be_.toEncoder(f, enc_); a->pts = pts; shown_.push_back(pts); int r = avcodec_send_frame(enc_, a); av_frame_free(&a); return r < 0 ? fail("Encoding failed", r) : collect(); }
  /// Sound and subtitle packets, in file order.
  void other(AVPacket* p) {
    if (!header_) { held_.push_back(av_packet_clone(p)); return; } if ((size_t)p->stream_index >= tracks_.size()) return;
    Track& t = tracks_[(size_t)p->stream_index]; if (!t.out) return; AVStream* s = rd_.format()->streams[p->stream_index]; const double late = lateness(t); const int64_t ts = p->pts != AV_NOPTS_VALUE ? p->pts : p->dts; const double at = ts == AV_NOPTS_VALUE ? from_ : ts * av_q2d(s->time_base) + late; if (at < (late < 0 && from_ < 0 ? base_ : from_) - 0.001 || (to_ > 0 && at >= to_)) return;
    if (t.audio) { hear(t, p); return; }
    AVPacket* q = t.text ? t.text->make(p) : av_packet_clone(p); if (!q) return; later(q, s->time_base, late); write(q, s->time_base, t.out); av_packet_free(&q);
  }
  bool finish() {
    avcodec_send_frame(enc_, nullptr); if (!collect()) return false; for (auto& t : tracks_) if (t.audio && t.out) hear(t, nullptr);
    int r = av_write_trailer(out_); if (r < 0) return fail("Can't finish the file", r); return err.empty();
  }
 private:
  Backend& be_; Reader& rd_; const ExportOptions& o_; const Looker& look_; std::string ext_, path_; double from_, to_, base_; int64_t shift_ = 0; AVFormatContext* out_ = nullptr; AVCodecContext* enc_ = nullptr; AVStream *vin_ = nullptr, *vout_ = nullptr; std::vector<Track> tracks_; std::vector<AVPacket*> held_; int bits_ = 8; AVPacket* pkt_ = nullptr; bool header_ = false; std::vector<int64_t> shown_; size_t packets_ = 0, depth_ = 0; double fps_ = 30;
  /// Seconds that a track comes later than in the file.
  double lateness(const Track& t) const { return t.out->codecpar->codec_type == AVMEDIA_TYPE_AUDIO ? o_.sound.delay : 0; }
  static void later(AVPacket* p, AVRational tb, double s) { if (s == 0) return; const int64_t d = std::llround(s / av_q2d(tb)); if (p->pts != AV_NOPTS_VALUE) p->pts += d; if (p->dts != AV_NOPTS_VALUE) p->dts += d; }
  void hear(Track& t, const AVPacket* p) { const AVRational tb = t.audio->encoder()->time_base; t.audio->feed(p, [&](AVPacket* q) { later(q, tb, lateness(t)); write(q, tb, t.out); }); }
  bool fail(const char* what, int r) { if (err.empty()) err = std::string(what) + ": " + avErr(r); return false; }
  bool write(AVPacket* p, AVRational tb, AVStream* s) {
    if (shift_) { const int64_t d = av_rescale_q(shift_, AV_TIME_BASE_Q, tb); if (p->pts != AV_NOPTS_VALUE) p->pts -= d; if (p->dts != AV_NOPTS_VALUE) p->dts -= d; }
    av_packet_rescale_ts(p, tb, s->time_base); p->stream_index = s->index; p->pos = -1; int r = av_interleaved_write_frame(out_, p); return r < 0 ? fail("Can't write the file", r) : true;
  }
  /// The encoder's own decoding times only suit an even frame rate; with others a picture could be due before it is decoded. So
  /// picture n is decoded when the one `depth_` places before it is shown (as many as the encoder looks ahead).
  int64_t decodeTime() {
    if (!packets_ && pkt_->dts != AV_NOPTS_VALUE) while (depth_ + 1 < shown_.size() && shown_[depth_] - shown_[0] < pkt_->pts - pkt_->dts) depth_++;
    const size_t n = packets_++; return n >= depth_ ? shown_[n - depth_] : shown_[0] - (shown_[depth_] - shown_[n]);
  }
  bool collect() {
    while (true) { int r = avcodec_receive_packet(enc_, pkt_); if (r == AVERROR(EAGAIN) || r == AVERROR_EOF) return true; if (r < 0) return fail("Encoding failed", r); pkt_->dts = decodeTime(); if (pkt_->duration <= 0) pkt_->duration = std::max<int64_t>(1, (int64_t)std::llround(1 / (fps_ * av_q2d(enc_->time_base)))); const bool ok = write(pkt_, enc_->time_base, vout_); av_packet_unref(pkt_); if (!ok) return false; }
  }
  void addTrack(unsigned i, bool global) {
    AVStream* s = rd_.format()->streams[i]; Track& t = tracks_[i]; const auto type = s->codecpar->codec_type; const AVCodecID id = s->codecpar->codec_id; if (type != AVMEDIA_TYPE_AUDIO && type != AVMEDIA_TYPE_SUBTITLE) return;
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

bool Exporter::run(const ExportOptions& o, const std::function<void(const ExportProgress&)>& progress, std::string& err) {
  auto awake = stayAwake("Converting a video"); const std::string ext = extension(o.output); const bool gif = ext == "gif";
  Reader rd; if (!rd.open(o.input, be_, err, false, 0, {}, o.fields)) return false; AVFormatContext* in = rd.format(); const double base = in->start_time != AV_NOPTS_VALUE ? in->start_time / (double)AV_TIME_BASE : 0, whole = in->duration > 0 ? in->duration / (double)AV_TIME_BASE : 0;
  const double from = o.start > 0 ? base + o.start : -1, to = o.end > 0 ? base + o.end : 0, total = std::max(0.1, (o.end > 0 ? o.end : whole) - std::max(0.0, o.start)), early = std::max(0., o.sound.delay) /* sound that comes later begins further back in the file */; if (from >= 0) rd.seek(from - early);
  const std::string part = o.output + ".part." + ext; bool ok = false; ExportProgress pr; const double t0 = now(); double lastSay = 0;
  {
    const int turned = rotationOf(rd.video()); Look as = o.look; as.upright = gif && turned; Looker look(be_, as, rd.decoder()->width, rd.decoder()->height, turned); std::unique_ptr<Gif> moving; double due = -1e18, last = 0; // for a GIF
    Muxer mux(be_, rd, o, look, ext, part, from, to, base); std::mutex outM; // guards mux
    // The pipeline runs ahead of this loop with a decoder of its own; patches meet their frames here.
    PipelineOptions po; po.live = false; po.start = from; po.end = to; po.ahead = 1e12; po.detectors = o.detectors; po.stride = o.stride; po.fields = o.fields; PipelineEvents ev;
    ev.patch = [&](const PatchPtr& p) { std::lock_guard<std::mutex> l(m_); patches_[p->index].push_back(p); };
    ev.ready = [&](int64_t i, double, bool done, bool) { { std::lock_guard<std::mutex> l(m_); ready_ = done ? INT64_MAX : std::max(ready_, i); } cv_.notify_all(); };
    ev.error = [&](const std::string& e) { { std::lock_guard<std::mutex> l(m_); error_ = e; } cv_.notify_all(); };
    Pipeline pipe(be_, pool_, po, ev); if (o.restore) { if (!pipe.start(o.input, err)) return false; } else ready_ = INT64_MAX;
    if (!gif) rd.onPacket = [&](AVPacket* p) { std::lock_guard<std::mutex> l(outM); mux.other(p); };
    // Encoding has a thread of its own, so the next frames can be decoded and composited meanwhile.
    struct Made { FramePtr f; int64_t pts; }; Queue<Made> queue(6); std::atomic<bool> bad{false}; bool first = true; int64_t seen = 0;
    std::thread encoder([&] { Made k; while (queue.pop(k)) { std::lock_guard<std::mutex> l(outM); if (!mux.encode(*k.f, k.pts)) { bad = true; queue.abort(); cv_.notify_all(); break; } } });
    const Target target = targetFor(o.extras, look.width, look.height, rd.fps(), look.turned() ? 0 : turned); std::unique_ptr<Enhancer> more; if (target.any()) { more = std::make_unique<Enhancer>(be_, target, rd.fps(), [&](const FramePtr& f, int64_t pts) { return queue.push({f, pts}); }); if (!more->start(err)) bad = true; }
    while (!cancel_ && !bad) {
      FramePtr f = rd.next(); if (f && from >= 0 && f->time < from - 0.25 / rd.fps()) continue; if (f) f->index = seen++; if (!f || (to > 0 && f->time >= to)) { if (f) rd.rest(to + 0.5 - std::min(0., o.sound.delay)); ok = !first; if (first) err = "No pictures could be read from this file."; break; }
      if (first) { std::lock_guard<std::mutex> l(outM); if (!gif && !mux.open(*f, target)) { bad = true; break; } first = false; }
      std::vector<PatchPtr> ps;
      { std::unique_lock<std::mutex> l(m_); cv_.wait(l, [&] { return cancel_ || bad || !error_.empty() || (!paused_ && ready_ > f->index); }); if (!error_.empty()) { err = error_; bad = true; } if (cancel_ || bad) break;
        auto it = patches_.find(f->index); if (it != patches_.end()) ps = std::move(it->second); patches_.erase(patches_.begin(), patches_.upper_bound(f->index)); }
      if (last = f->time; !gif || last >= due) { // the pictures of a GIF are further apart
        FramePtr c = be_.composite(f, ps, gif ? f->color.bits : mux.bits()); if (c) c = look.make(c); if (!c) { err = "Compositing failed."; bad = true; break; }
        if (gif) { due = last + 1 / Gif::kMost; const auto* v = rd.decoder(); if (!moving) { const AVRational a = av_guess_sample_aspect_ratio(in, rd.video(), nullptr); moving = std::make_unique<Gif>(look.width, look.height, look.pixel(a.num > 0 && a.den > 0 ? av_q2d(a) : 1), o.size); } if (!moving->add(be_.pixels(*c, false), c->color, v->color_trc, v->color_primaries, last)) { err = "A picture could not be made smaller."; bad = true; break; } }
        else if (more ? !more->push(c) : !queue.push({c, f->pts})) break;
      }
      pr.frames++; pr.time = f->time - (from >= 0 ? from : base); if (now() - lastSay > 0.1) { lastSay = now(); pr.done = clampv(pr.time / total * (gif ? kLook : 1), 0.0, 0.999); pr.fps = pr.frames / (now() - t0); pr.scenes = (int)pipe.stats.scenes; progress(pr); }
    }
    if (more) { if (ok && !cancel_ && !bad && !more->finish()) { ok = false; if (err.empty()) err = "The pictures could not be made larger or smoother."; } if (!ok || cancel_ || bad) queue.abort(); more.reset(); }
    ok = ok && !cancel_ && !bad; if (ok) queue.close(); else queue.abort(); encoder.join(); pipe.cancel(); pipe.join(); if (gif) ok = ok && !bad && moving && moving->write(part, to > 0 ? to : last + 1 / rd.fps(), [&](double d) { if (now() - lastSay > 0.1) { lastSay = now(); pr.done = kLook + (1 - kLook) * d; progress(pr); } }, cancel_, err); else ok = ok && !bad && mux.finish(); if (err.empty()) err = mux.err; pr.scenes = (int)pipe.stats.scenes;
  }
  if (ok && !replaceFile(part, o.output)) { ok = false; err = "The finished file can't get its name. Is the old one open somewhere?"; } if (!ok) removeFile(part);
  if (ok) { pr.done = 1; pr.fps = pr.frames / (now() - t0); progress(pr); } { std::lock_guard<std::mutex> l(m_); patches_.clear(); } return ok;
}

}  // namespace lp
