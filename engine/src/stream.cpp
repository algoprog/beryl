// SPDX-License-Identifier: AGPL-3.0
#include "stream.h"
#include <algorithm>

namespace lp {

constexpr int kLead = 10;
constexpr double kRestoreLead = 4, kComfort = 6; // seconds: restoring keeps this far in front of finished video, and only goes further once that is so far in front of the player
constexpr double kFinishedQuality = 0.72, kBefore = 0.07 /* so that the picture on screen at the start is there, also at 15 a second */;

/// Profile and level from the parameter sets an encoder made (start codes, then 00 00 03 where the data has two zeros).
static void hevcLevel(const uint8_t* x, int n, int& profile, int& level) {
  for (int i = 0; i + 24 < n; i++) if (!x[i] && !x[i + 1] && x[i + 2] == 1 && ((x[i + 3] >> 1) & 63) == 33) { uint8_t b[16]; int k = 0, zeros = 0; for (int j = i + 3; j < n && k < 15; j++) { if (zeros >= 2 && x[j] == 3) { zeros = 0; continue; } zeros = x[j] ? 0 : zeros + 1; b[k++] = x[j]; } if (k == 15) { profile = b[3] & 31; level = b[14]; } return; }
}

/// Sound that is a file of its own, as many websites have it.
class OtherSound {
 public:
  ~OtherSound() { av_packet_free(&p_); avformat_close_input(&f_); }
  bool open(const std::string& path, std::function<bool()> stopped, std::string& err) {
    stopped_ = std::move(stopped); f_ = openInput(path, err, nullptr, &stopped_); if (!f_) return false; i_ = av_find_best_stream(f_, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0); if (i_ < 0) { err = "The sound of this video can't be read."; return false; }
    for (unsigned k = 0; k < f_->nb_streams; k++) if ((int)k != i_) f_->streams[k]->discard = AVDISCARD_ALL; p_ = av_packet_alloc(); return true;
  }
  AVStream* stream() const { return f_->streams[i_]; }
  /// From here on (seconds, the same clock as the pictures).
  void seek(double t) { av_packet_unref(p_); there_ = over_ = false; from_ = t; const double tb = av_q2d(stream()->time_base); if (av_seek_frame(f_, i_, (int64_t)std::floor(t / tb), AVSEEK_FLAG_BACKWARD) < 0) avformat_seek_file(f_, i_, INT64_MIN, (int64_t)std::floor(t / tb), INT64_MAX, 0); }
  /// Gives what is heard before `t` and was not given yet.
  void upTo(double t, const std::function<void(AVPacket*)>& give) {
    while (!over_) {
      if (!there_) { if (av_read_frame(f_, p_) < 0) { over_ = true; return; } if (p_->stream_index != i_ || p_->pts == AV_NOPTS_VALUE) { av_packet_unref(p_); continue; } there_ = true; }
      const double at = p_->pts * av_q2d(stream()->time_base); if (at > t) return; if (at >= from_ - 0.05) give(p_); av_packet_unref(p_); there_ = false;
    }
  }
 private:
  AVFormatContext* f_ = nullptr; AVPacket* p_ = nullptr; int i_ = -1; bool there_ = false, over_ = false; double from_ = -1e18; std::function<bool()> stopped_;
};

void MediaStream::start(const std::string& path, double t, const StreamOptions& o) {
  o_ = o; playhead_ = t; at_ = t; th_ = std::thread([=, this] { std::string err; if (!run(path, t, err) && !stop_) info_(Json::object({{"event", "streamFailed"}, {"error", err}})); });
}

bool MediaStream::run(const std::string& path, double t, std::string& err) {
  // Finished video: what has to be restored is under way before anything else is set up.
  const double start = o_.exact ? t + 1e-3 : t - kBefore; std::unique_ptr<Pipeline> pipe; struct End { std::unique_ptr<Pipeline>& p; ~End() { if (p) { p->cancel(); p->join(); } } } end{pipe};
  if (o_.finished && o_.restore) {
    PipelineOptions po; po.live = true; po.start = start; po.ahead = kRestoreLead; po.reach = o_.reach; po.reserve = o_.reserve; po.stride = o_.stride; po.busy = [this] { return at_ < playhead_ + kComfort; }; po.stopped = [this] { return stop_.load(); }; PipelineEvents ev;
    ev.patch = [this](const PatchPtr& p) { std::lock_guard<std::mutex> l(m_); patches_[p->pts].push_back(p); };
    ev.ready = [this](int64_t, double at, bool done, bool) { { std::lock_guard<std::mutex> l(m_); ready_ = done ? 1e18 : std::max(ready_, at); } cv_.notify_all(); };
    ev.error = [this](const std::string& e) { { std::lock_guard<std::mutex> l(m_); error_ = e; } cv_.notify_all(); };
    pipe = std::make_unique<Pipeline>(be_, pool_, po, ev); if (!pipe->start(path, err)) return false;
  }
  Reader rd; if (!rd.open(path, be_, err, false, std::max(0., start), [this] { return stop_.load(); })) return false; AVFormatContext* in = rd.format(); AVStream* v = rd.video(); const AVCodecParameters* vp = v->codecpar; const AVPixFmtDescriptor* pd = av_pix_fmt_desc_get((AVPixelFormat)vp->format);
  const bool plain = pd && pd->log2_chroma_w == 1 && pd->log2_chroma_h == 1; // copy what the player decodes itself, encode the rest
  const Target target = o_.finished ? targetFor(o_.extras, rd.decoder()->width, rd.decoder()->height, rd.fps(), rotationOf(v)) : Target(); const bool deep = o_.finished && pd && pd->comp[0].depth > 8; // finished video keeps 10 bits
  if (o_.finished && !o_.restore && !target.any()) { err = "This video is already as sharp and smooth as this screen can show."; return false; }
  const bool copyVideo = !o_.finished && plain && ((vp->codec_id == AV_CODEC_ID_H264 && pd->comp[0].depth == 8 && vp->field_order <= AV_FIELD_PROGRESSIVE) || vp->codec_id == AV_CODEC_ID_HEVC || vp->codec_id == AV_CODEC_ID_VP9 || vp->codec_id == AV_CODEC_ID_AV1);
  const bool named = o_.audio >= 0 && o_.audio < (int)in->nb_streams && in->streams[o_.audio]->codecpar->codec_type == AVMEDIA_TYPE_AUDIO; std::unique_ptr<OtherSound> other; if (o_.sound && soundOf(path) != path) { other = std::make_unique<OtherSound>(); if (!other->open(soundOf(path), [this] { return stop_.load(); }, err)) return false; }
  const int ai = other || !o_.sound ? -1 : named ? o_.audio : av_find_best_stream(in, AVMEDIA_TYPE_AUDIO, -1, rd.video()->index, nullptr, 0); AVStream* a = other ? other->stream() : ai >= 0 ? in->streams[ai] : nullptr; const bool copyAudio = a && (a->codecpar->codec_id == AV_CODEC_ID_AAC || a->codecpar->codec_id == AV_CODEC_ID_OPUS || a->codecpar->codec_id == AV_CODEC_ID_FLAC);

  AVFormatContext* out = nullptr; if (avformat_alloc_output_context2(&out, nullptr, "mp4", nullptr) < 0) { err = "no MP4 writer"; return false; }
  constexpr int kBuf = 1 << 18; auto* buf = (uint8_t*)av_malloc(kBuf); out->pb = avio_alloc_context(buf, kBuf, 1, this, nullptr, [](void* o, const uint8_t* b, int n) { auto* s = (MediaStream*)o; return s->stop_ || !s->data_(b, (size_t)n) ? AVERROR_EXIT : n; }, nullptr); out->flags |= AVFMT_FLAG_CUSTOM_IO | AVFMT_FLAG_FLUSH_PACKETS;
  AVCodecContext* enc = nullptr; std::unique_ptr<AudioTranscoder> sound; std::mutex outM; /* guards the encoder and the file: finished pictures come from another thread than sound */ AVPacket* pkt = av_packet_alloc(); AVBSFContext* adts = nullptr; AVStream *vo = nullptr, *ao = nullptr; bool ok = false, header = false;
  struct Free { AVFormatContext*& o; AVCodecContext*& e; AVPacket*& p; AVBSFContext*& b; ~Free() { avcodec_free_context(&e); av_packet_free(&p); av_bsf_free(&b); if (o) { if (o->pb) { av_freep(&o->pb->buffer); avio_context_free(&o->pb); } avformat_free_context(o); } } } freeAll{out, enc, pkt, adts};
  // Fragments can't hold times below zero, which streams with B-pictures start with, so everything is written kLead seconds later.
  auto write = [&](AVPacket* p, AVRational tb, AVStream* s) { av_packet_rescale_ts(p, tb, s->time_base); const int64_t lead = av_rescale_q(kLead, {1, 1}, s->time_base); if (p->pts != AV_NOPTS_VALUE) p->pts += lead; if (p->dts != AV_NOPTS_VALUE) p->dts += lead; p->stream_index = s->index; p->pos = -1; return av_interleaved_write_frame(out, p) >= 0; };
  auto open = [&](const Frame* f) {
    vo = avformat_new_stream(out, nullptr);
    if (copyVideo) { avcodec_parameters_copy(vo->codecpar, vp); vo->codecpar->codec_tag = vp->codec_id == AV_CODEC_ID_HEVC ? MKTAG('h', 'v', 'c', '1') : 0; vo->time_base = v->time_base; }
    else {
      const AVCodec* c = o_.finished ? be_.setupEncoder(enc, "hevc", deep ? 10 : 8, kFinishedQuality) : be_.setupEncoder(enc, "h264", 8, 0.8); if (!c) { err = "no encoder"; return false; } enc->width = o_.finished ? target.width : f->width; enc->height = o_.finished ? target.height : f->height;
      if (target.smooth) { enc->time_base = {1, Target::kClock}; enc->framerate = {Target::kClock, target.step}; } else { enc->time_base = v->time_base; enc->framerate = av_d2q(rd.fps(), 100000); } enc->gop_size = std::max(12, (int)av_q2d(enc->framerate)); if (o_.finished) av_opt_set_int(enc->priv_data, "prio_speed", 1, 0); enc->max_b_frames = 0; enc->sample_aspect_ratio = av_guess_sample_aspect_ratio(in, v, nullptr);
      enc->color_range = f->color.full ? AVCOL_RANGE_JPEG : AVCOL_RANGE_MPEG; enc->colorspace = f->color.matrix == 709 ? AVCOL_SPC_BT709 : f->color.matrix == 2020 ? AVCOL_SPC_BT2020_NCL : AVCOL_SPC_SMPTE170M; enc->color_primaries = rd.decoder()->color_primaries; enc->color_trc = rd.decoder()->color_trc; enc->flags |= AV_CODEC_FLAG_GLOBAL_HEADER; av_opt_set_int(enc->priv_data, "realtime", 1, 0);
      const int r = avcodec_open2(enc, c, nullptr); if (r < 0) { err = "encoder: " + avErr(r); return false; } encoderParameters(vo->codecpar, enc); vo->time_base = enc->time_base; }
    if (auto* sd = av_packet_side_data_get(vp->coded_side_data, vp->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX)) if (auto* n = av_packet_side_data_new(&vo->codecpar->coded_side_data, &vo->codecpar->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX, sd->size, 0)) memcpy(n->data, sd->data, sd->size);
    if (a) { if (copyAudio) { ao = avformat_new_stream(out, nullptr); avcodec_parameters_copy(ao->codecpar, a->codecpar); ao->codecpar->codec_tag = 0; ao->time_base = a->time_base;
      if (a->codecpar->codec_id == AV_CODEC_ID_AAC && !a->codecpar->extradata_size && av_bsf_alloc(av_bsf_get_by_name("aac_adtstoasc"), &adts) >= 0) { avcodec_parameters_copy(adts->par_in, a->codecpar); adts->time_base_in = a->time_base; if (av_bsf_init(adts) < 0) av_bsf_free(&adts); } } else { sound = std::make_unique<AudioTranscoder>(); std::string e; if (sound->open(a, true, e)) { ao = avformat_new_stream(out, nullptr); avcodec_parameters_from_context(ao->codecpar, sound->encoder()); ao->time_base = sound->encoder()->time_base; } else { logf("stream without sound: %s", e.c_str()); sound.reset(); } } }
    AVDictionary* o = nullptr; av_dict_set(&o, "movflags", "empty_moov+delay_moov+default_base_moof+frag_keyframe+frag_discont+negative_cts_offsets", 0); av_dict_set(&o, "frag_duration", "500000", 0); av_dict_set(&o, "avoid_negative_ts", "disabled", 0); av_dict_set(&o, "use_editlist", "0", 0);
    const int r = avformat_write_header(out, &o); av_dict_free(&o); if (r < 0) { err = "stream: " + avErr(r); return false; } header = true;
    char codec[64] = "avc1.640028"; const AVCodecParameters* q = vo->codecpar; const uint8_t* x = q->extradata;
    if (q->codec_id == AV_CODEC_ID_H264 && q->extradata_size >= 4) { if (x[0] == 1) snprintf(codec, sizeof codec, "avc1.%02X%02X%02X", x[1], x[2], x[3]); else for (int i = 0; i + 7 < q->extradata_size; i++) if (!x[i] && !x[i + 1] && x[i + 2] == 1 && (x[i + 3] & 31) == 7) { snprintf(codec, sizeof codec, "avc1.%02X%02X%02X", x[i + 4], x[i + 5], x[i + 6]); break; } }
    else if (q->codec_id == AV_CODEC_ID_HEVC) { int profile = q->profile, level = q->level; if (enc) hevcLevel(x, q->extradata_size, profile, level); snprintf(codec, sizeof codec, "hvc1.%d.%d.L%d.B0", profile == 2 ? 2 : 1, profile == 2 ? 4 : 6, level > 0 ? level : 120); }
    else if (q->codec_id == AV_CODEC_ID_VP9) snprintf(codec, sizeof codec, "vp09.%02d.%02d.%02d", std::max(0, q->profile), q->level > 0 ? q->level : 41, pd ? pd->comp[0].depth : 8); else if (q->codec_id == AV_CODEC_ID_AV1) snprintf(codec, sizeof codec, "av01.%d.%02dM.%02d", std::max(0, q->profile), q->level > 0 ? q->level : 8, pd ? pd->comp[0].depth : 8);
    std::string mime = std::string("video/mp4; codecs=\"") + codec; if (ao) mime += ao->codecpar->codec_id == AV_CODEC_ID_AAC ? ",mp4a.40.2" : ao->codecpar->codec_id == AV_CODEC_ID_OPUS ? ",opus" : ",flac"; Json i = Json::object({{"event", "streamInfo"}, {"mime", mime + "\""}, {"copied", copyVideo}, {"lead", kLead}});
    if (o_.finished) { i.set("width", enc->width); i.set("height", enc->height); i.set("fps", target.smooth ? Target::kClock / (double)target.step : rd.fps()); } info_(i); return true;
  };
  double at = t; auto hold = [&] { std::unique_lock<std::mutex> l(m_); cv_.wait(l, [&] { return stop_ || at <= playhead_ + o_.ahead; }); return !stop_; };
  const double early = std::max(0., o_.delay); // sound that comes later begins further back in the file
  auto put = [&](AVPacket* q, AVRational tb) { if (o_.delay != 0) { const int64_t d = std::llround(o_.delay / av_q2d(tb)); if (q->pts != AV_NOPTS_VALUE) q->pts += d; if (q->dts != AV_NOPTS_VALUE) q->dts += d; } write(q, tb, ao); };
  auto audio = [&](AVPacket* p) { if (!ao) return; if (sound) sound->feed(p, [&](AVPacket* q) { put(q, sound->encoder()->time_base); }); else { AVPacket* q = av_packet_clone(p); if (!adts) put(q, a->time_base); else if (av_bsf_send_packet(adts, q) >= 0) while (av_bsf_receive_packet(adts, q) >= 0) { put(q, a->time_base); av_packet_unref(q); } av_packet_free(&q); } };

  if (copyVideo) {
    if (!open(nullptr)) return false; if (t > (in->start_time != AV_NOPTS_VALUE ? in->start_time / (double)AV_TIME_BASE : 0) + 1e-3) seekToKey(in, v->index, t - early); bool key = false;
    while (hold() && av_read_frame(in, pkt) >= 0) {
      if (pkt->stream_index == v->index) { const bool first = !key && (pkt->flags & AV_PKT_FLAG_KEY); key = key || first; if (key) { if (pkt->dts != AV_NOPTS_VALUE) at = pkt->dts * av_q2d(v->time_base); if (pkt->pts == AV_NOPTS_VALUE) pkt->pts = pkt->dts; if (other && first && pkt->pts != AV_NOPTS_VALUE) other->seek(pkt->pts * av_q2d(v->time_base) - o_.delay); if (!write(pkt, v->time_base, vo) && stop_) break; if (other) other->upTo(at - o_.delay + 0.5, audio); } } else if (pkt->stream_index == ai && key) audio(pkt);
      av_packet_unref(pkt);
    }
  } else {
    std::vector<AVPacket*> held; rd.onPacket = [&](AVPacket* p) { if (p->stream_index != ai || p->pts * av_q2d(a->time_base) + o_.delay < t - 0.1) return; std::lock_guard<std::mutex> l(outM); if (header) audio(p); else held.push_back(av_packet_clone(p)); }; if (t > 0.01) rd.seek((o_.finished ? start : t - 1 / rd.fps()) - early); auto heard = [&](AVPacket* p) { std::lock_guard<std::mutex> l(outM); audio(p); }; if (other) other->seek(t - 0.1 - o_.delay); const double show0 = t > 0.01 && early > 0 ? o_.finished ? start : t - 1 / rd.fps() : -1e18; // with the picture that is on screen at `t`
    const int64_t each = target.smooth ? target.step : std::max<int64_t>(1, (int64_t)std::llround(1 / (rd.fps() * av_q2d(v->time_base)))); auto collect = [&] { while (avcodec_receive_packet(enc, pkt) >= 0) { if (pkt->duration <= 0) pkt->duration = each; write(pkt, enc->time_base, vo); av_packet_unref(pkt); } };
    int shown = 0; auto show = [&](const FramePtr& c, int64_t pts) { std::lock_guard<std::mutex> l(outM); AVFrame* x = be_.toEncoder(*c, enc); x->pts = pts; avcodec_send_frame(enc, x); av_frame_free(&x); collect(); if (o_.finished && ++shown <= 48 && shown % 6 == 0) av_write_frame(out, nullptr); /* small parts first, so that it can start */ return !stop_; };
    std::unique_ptr<Enhancer> more; if (target.any()) { more = std::make_unique<Enhancer>(be_, target, rd.fps(), show); if (!more->start(err)) return false; }
    while (hold()) {
      FramePtr f = rd.next(); if (!f) break; if (f->time < show0 - 1e-3) continue; at = f->time; at_ = at; if (pipe) pipe->setPlayhead(at);
      if (!header) { std::lock_guard<std::mutex> l(outM); if (!open(f.get())) { for (auto* p : held) av_packet_free(&p); return false; } for (auto* p : held) { audio(p); av_packet_free(&p); } held.clear(); }
      if (other) other->upTo(f->time - o_.delay + 0.5, heard);
      std::vector<PatchPtr> ps;
      if (pipe) { std::unique_lock<std::mutex> l(m_); cv_.wait(l, [&] { return stop_ || !error_.empty() || ready_ > f->time + 1e-6; }); if (stop_) break; if (!error_.empty()) { err = error_; return false; } auto it = patches_.find(f->pts); if (it != patches_.end()) ps = std::move(it->second); patches_.erase(patches_.begin(), patches_.upper_bound(f->pts)); }
      FramePtr c = be_.composite(f, ps, deep ? 10 : 8); if (!c) continue; if (more ? !more->push(c) : !show(c, f->pts)) break;
    }
    if (more && !stop_ && !more->finish()) { err = "The pictures could not be made larger or smoother."; return false; } more.reset();
    if (enc && !stop_) { std::lock_guard<std::mutex> l(outM); avcodec_send_frame(enc, nullptr); collect(); }
  }
  if (stop_) return true; if (other && header) other->upTo(1e18, audio); if (sound) sound->feed(nullptr, [&](AVPacket* q) { put(q, sound->encoder()->time_base); }); if (header) av_write_trailer(out); avio_flush(out->pb); ok = true; Json e = Json::object({{"event", "streamEnd"}}); if (rd.more() >= 0) { e.set("more", true); e.set("time", rd.more()); } info_(e); return ok;
}

}  // namespace lp
