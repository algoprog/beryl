// SPDX-License-Identifier: AGPL-3.0
#include "fields.h"
#include "subtitles.h"
#include "system.h"
#include <algorithm>
extern "C" {
#include <libavutil/mastering_display_metadata.h>
#include <libavutil/video_enc_params.h>
}

namespace lp {

std::string avErr(int e) {
  if (e == AVERROR_INVALIDDATA) return "it is damaged, or not a video."; if (e == AVERROR(ENOENT)) return "the file or its folder is no longer there."; if (e == AVERROR(EACCES) || e == AVERROR(EPERM)) return "the system does not allow it (no permission).";
  char b[AV_ERROR_MAX_STRING_SIZE] = {0}; av_strerror(e, b, sizeof b); return b;
}

bool fullRange(AVPixelFormat f, AVColorRange r) { return r == AVCOL_RANGE_JPEG || f == AV_PIX_FMT_YUVJ420P || f == AV_PIX_FMT_YUVJ422P || f == AV_PIX_FMT_YUVJ444P; }

static int matrixOf(AVColorSpace s, int width, int height) {
  switch (s) {
    case AVCOL_SPC_BT709: return 709;
    case AVCOL_SPC_BT470BG: case AVCOL_SPC_SMPTE170M: case AVCOL_SPC_FCC: return 601;
    case AVCOL_SPC_BT2020_NCL: case AVCOL_SPC_BT2020_CL: return 2020;
    default: return width >= 1280 || height > 576 ? 709 : 601;
  }
}

ColorInfo colorOf(const AVFrame* f) {
  ColorInfo c; c.matrix = matrixOf(f->colorspace, f->width, f->height);
  auto fmt = (AVPixelFormat)f->format;
  if (f->hw_frames_ctx) fmt = ((AVHWFramesContext*)f->hw_frames_ctx->data)->sw_format;
  const AVPixFmtDescriptor* d = av_pix_fmt_desc_get(fmt);
  c.full = fullRange(fmt, f->color_range);
  c.bits = d && d->comp[0].depth > 8 ? 10 : 8;
  if (d && (d->flags & AV_PIX_FMT_FLAG_RGB)) { c.matrix = 709; c.full = false; }
  return c;
}

void giveRate([[maybe_unused]] AVCodecContext* c, [[maybe_unused]] double quality) {
#if defined(__APPLE__) && !defined(__aarch64__)
  if (!(c->flags & AV_CODEC_FLAG_QSCALE)) return; c->flags &= ~AV_CODEC_FLAG_QSCALE; c->global_quality = 0; const double size = (double)c->width * c->height, fps = c->framerate.num > 0 && c->framerate.den > 0 ? av_q2d(c->framerate) : 30;
  c->bit_rate = (int64_t)(0.1 * std::pow(size / (1920 * 1080), -0.25) * size * (fps > 30 ? 15 + fps / 2 : fps) * std::exp2((quality - 0.65) / 0.19) * (c->codec_id == AV_CODEC_ID_HEVC ? 1 : 1.6)); // 6 million bits a second for HEVC with 1080p and 30 pictures a second, at 0.65
#endif
}

AVCodecContext* openEncoder(Backend& be, const std::string& codec, int bits, double quality, bool live, const std::function<void(AVCodecContext*)>& fill, std::string& err) {
  for (int n = 0;; n++) {
    AVCodecContext* c = nullptr; const AVCodec* k = be.setupEncoder(c, codec, bits, quality, live, n); if (!k) { if (err.empty()) err = "This computer has no encoder for " + codec + "."; return nullptr; }
    fill(c); giveRate(c, quality); const int r = avcodec_open2(c, k, nullptr); if (r >= 0) { err.clear(); return c; } err = "The video encoder could not start: " + avErr(r); avcodec_free_context(&c);
  }
}

namespace {
struct Level { int level; int64_t size, rate; }; // in a picture, and in a second
template <size_t N> int levelFor(const Level (&all)[N], int64_t size, double fps, int most) { for (auto& l : all) if (size <= l.size && (double)size * fps <= (double)l.rate) return l.level; return most; }
/// H.264 (Annex A), in blocks of 16 x 16
int h264Level(int w, int h, double fps) { static const Level k[] = {{30, 1620, 40500}, {31, 3600, 108000}, {32, 5120, 216000}, {40, 8192, 245760}, {42, 8704, 522240}, {50, 22080, 589824}, {51, 36864, 983040}}; return levelFor(k, (int64_t)((w + 15) / 16) * ((h + 15) / 16), fps, 52); }
/// HEVC (Annex A), in pixels: only those that Apple's encoder names. The lower ones say little, as every player manages Full HD.
int hevcLevel(int w, int h, double fps) { static const Level k[] = {{123, 2228224, 133693440}, {153, 8912896, 534773760}, {156, 8912896, 1069547520}}; return levelFor(k, (int64_t)w * h, fps, 180); }
std::string hevcName(int profile, int level) { const bool deep = profile == 2; char b[24]; snprintf(b, sizeof b, "hvc1.%d.%d.L%d.B0", deep ? 2 : 1, deep ? 4 : 6, level); return b; }
}  // namespace

/// Apple's encoder writes the level of H.264 (how much a player has to manage) as though there were never more than 30 pictures in a second. An
/// older TV believes that and stumbles over 60. So it is raised to what the pictures need.
static void raiseLevel(AVCodecParameters* p, double fps) {
  const int need = h264Level(p->width, p->height, fps); uint8_t* x = p->extradata; const int n = p->extradata_size; auto raise = [&](int i) { if (i < n && x[i] < need) x[i] = (uint8_t)need; }; if (p->level < need) p->level = need;
  if (n > 11 && x[0] == 1) { raise(3); if ((x[8] & 31) == 7) raise(11); } else for (int i = 0; i + 6 < n; i++) if (!x[i] && !x[i + 1] && x[i + 2] == 1 && (x[i + 3] & 31) == 7) raise(i + 6);
}

void encoderParameters(AVCodecParameters* p, const AVCodecContext* c, const std::vector<uint8_t>* extra) {
  avcodec_parameters_from_context(p, c); if (extra) { av_freep(&p->extradata); p->extradata = (uint8_t*)av_mallocz(extra->size() + AV_INPUT_BUFFER_PADDING_SIZE); memcpy(p->extradata, extra->data(), extra->size()); p->extradata_size = (int)extra->size(); }
  if (c->codec_id == AV_CODEC_ID_H264) raiseLevel(p, c->framerate.num > 0 && c->framerate.den > 0 ? av_q2d(c->framerate) : 0); if (c->color_range != AVCOL_RANGE_JPEG) return; // FFmpeg makes VideoToolbox's headers from a test picture, which never has the full range
  const AVBitStreamFilter* f = av_bsf_get_by_name(c->codec_id == AV_CODEC_ID_HEVC ? "hevc_metadata" : "h264_metadata"); AVBSFContext* b = nullptr; if ((c->codec_id != AV_CODEC_ID_HEVC && c->codec_id != AV_CODEC_ID_H264) || !f || av_bsf_alloc(f, &b) < 0) return;
  avcodec_parameters_copy(b->par_in, p); av_opt_set_int(b->priv_data, "video_full_range_flag", 1, 0); if (av_bsf_init(b) >= 0) avcodec_parameters_copy(p, b->par_out); av_bsf_free(&b);
}

std::string h264Name(const AVCodecParameters* p) {
  const uint8_t *x = p->extradata, *k = nullptr; const int n = p->extradata_size; if (n >= 4 && x[0] == 1) k = x + 1; else for (int i = 0; i + 7 < n && !k; i++) if (!x[i] && !x[i + 1] && x[i + 2] == 1 && (x[i + 3] & 31) == 7) k = x + i + 4;
  char b[16]; snprintf(b, sizeof b, "avc1.%02X%02X%02X", k ? k[0] : 0x64, k ? k[1] : 0, k ? k[2] : 0x28); return b;
}

/// Its parameter sets are looked through for them (start codes, then 00 00 03 where the data has two zeros).
std::string hevcName(const AVCodecParameters* p, bool made) {
  int profile = p->profile, level = p->level; const uint8_t* x = p->extradata; const int n = made ? p->extradata_size : 0;
  for (int i = 0; i + 24 < n; i++) if (!x[i] && !x[i + 1] && x[i + 2] == 1 && ((x[i + 3] >> 1) & 63) == 33) { uint8_t b[16]; int k = 0, zeros = 0; for (int j = i + 3; j < n && k < 15; j++) { if (zeros >= 2 && x[j] == 3) { zeros = 0; continue; } zeros = x[j] ? 0 : zeros + 1; b[k++] = x[j]; } if (k == 15) { profile = b[3] & 31; level = b[14]; } break; }
  return hevcName(profile, level > 0 ? level : 120);
}

std::string nameFor(bool hevc, int bits, int w, int h, double fps) { if (hevc) return hevcName(bits > 8 ? 2 : 1, hevcLevel(w, h, fps)); char b[16]; snprintf(b, sizeof b, "avc1.6400%02X", h264Level(w, h, fps)); return b; }

int rotationOf(const AVStream* s) {
  const AVPacketSideData* sd = av_packet_side_data_get(s->codecpar->coded_side_data, s->codecpar->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX);
  if (!sd || sd->size < 36) return 0;
  double r = av_display_rotation_get((const int32_t*)sd->data); if (std::isnan(r)) return 0;
  return ((int)std::lround(-r / 90) * 90 % 360 + 360) % 360;
}

static double streamFps(AVFormatContext* f, AVStream* s) {
  AVRational r = av_guess_frame_rate(f, s, nullptr); double v = r.num && r.den ? av_q2d(r) : 0;
  double a = s->avg_frame_rate.num && s->avg_frame_rate.den ? av_q2d(s->avg_frame_rate) : 0;
  if (a > 1 && a < 400 && (v <= 1 || v > 400 || std::fabs(v - a) > a * 0.5)) v = a;
  return v > 1 && v < 400 ? v : 30;
}

bool onWeb(const std::string& path) { return path.rfind("http://127.0.0.1:", 0) == 0; }
std::string pictureOf(const std::string& path) { return onWeb(path) ? path.substr(0, path.find('\n')) : path; }
std::string soundOf(const std::string& path) { const size_t n = onWeb(path) ? path.find('\n') : std::string::npos; return n == std::string::npos ? path : path.substr(n + 1); }

AVFormatContext* openInput(const std::string& path, std::string& err, AVIOContext* io, const std::function<bool()>* stopped) {
  AVFormatContext* f = nullptr; AVDictionary* o = nullptr; const bool web = !io && onWeb(path); if (!web && path.rfind("http:", 0) == 0) { err = "Can't open this address."; return nullptr; } av_dict_set(&o, "ignore_editlist", "0", 0); av_dict_set(&o, "pattern_type", "none", 0); // a % or a * in the name of a picture is only a name
  if (web) { // a little is enough to know what it is: more would have to be waited for
    f = avformat_alloc_context(); f->probesize = 2 << 20; f->max_analyze_duration = AV_TIME_BASE; if (stopped && *stopped) f->interrupt_callback = {[](void* p) { return (int)(*(const std::function<bool()>*)p)(); }, (void*)stopped};
    for (auto& [k, v] : {std::pair("protocol_whitelist", "http,tcp,crypto,data"), {"extension_picky", "0"}, {"allowed_extensions", "ALL"}, {"allowed_segment_extensions", "ALL"}}) av_dict_set(&o, k, v, 0);
  }
  if (io) { f = avformat_alloc_context(); f->pb = io; f->flags |= AVFMT_FLAG_CUSTOM_IO; f->probesize = 1 << 20; f->max_analyze_duration = AV_TIME_BASE / 4; }
  int r = avformat_open_input(&f, pictureOf(path).c_str(), nullptr, &o); av_dict_free(&o);
  if (r < 0) { err = (web ? "Can't open this video: " : "Can't open this file: ") + avErr(r); return nullptr; }
  f->flags |= AVFMT_FLAG_GENPTS;
  if ((r = avformat_find_stream_info(f, nullptr)) < 0) { err = "Can't read this file: " + avErr(r); avformat_close_input(&f); return nullptr; }
  return f;
}

// Opening a file and finding out what is in it takes longer than the rest of a jump, so the file being watched is kept open.
namespace {
struct Kept { std::string path; int64_t size, time; AVFormatContext* f; bool fresh; };
std::mutex keptM; std::vector<Kept> kept;
void keepOpen(const std::string& path, AVFormatContext* f, bool fresh) {
  int64_t size, time; AVFormatContext* old = nullptr; if (!fileStamp(path, size, time)) { avformat_close_input(&f); return; }
  { std::lock_guard<std::mutex> l(keptM); kept.push_back({path, size, time, f, fresh}); if (kept.size() > 2) { old = kept.front().f; kept.erase(kept.begin()); } } if (old) avformat_close_input(&old);
}
AVFormatContext* takeKept(const std::string& path, bool& fresh) {
  int64_t size, time; if (!fileStamp(path, size, time)) return nullptr; std::lock_guard<std::mutex> l(keptM);
  for (size_t i = kept.size(); i-- > 0;) if (kept[i].path == path && kept[i].size == size && kept[i].time == time) { AVFormatContext* f = kept[i].f; fresh = kept[i].fresh; kept.erase(kept.begin() + (long)i); return f; } return nullptr;
}
}  // namespace
void keepSpare(const std::string& path) {
  if (onWeb(path)) return; { std::lock_guard<std::mutex> l(keptM); for (auto& k : kept) if (k.path == path) return; } std::string err; if (AVFormatContext* f = openInput(path, err)) keepOpen(path, f, true);
}
void closeKept() { std::vector<Kept> old; { std::lock_guard<std::mutex> l(keptM); old.swap(kept); } for (auto& k : old) avformat_close_input(&k.f); }

int videoStream(AVFormatContext* f) {
  int best = av_find_best_stream(f, AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0);
  if (best >= 0 && !(f->streams[best]->disposition & AV_DISPOSITION_ATTACHED_PIC)) return best;
  for (unsigned i = 0; i < f->nb_streams; i++) if (f->streams[i]->codecpar->codec_type == AVMEDIA_TYPE_VIDEO && !(f->streams[i]->disposition & AV_DISPOSITION_ATTACHED_PIC)) return (int)i;
  return -1;
}

/// The brightest there is in an HDR video, in nits, where the file says it. Otherwise 0.
static int peakOf(const AVCodecParameters* p) {
  auto of = [&](AVPacketSideDataType t) { const AVPacketSideData* d = av_packet_side_data_get(p->coded_side_data, p->nb_coded_side_data, t); return d ? d->data : nullptr; };
  if (auto* l = (const AVContentLightMetadata*)of(AV_PKT_DATA_CONTENT_LIGHT_LEVEL); l && l->MaxCLL) return (int)l->MaxCLL;
  auto* m = (const AVMasteringDisplayMetadata*)of(AV_PKT_DATA_MASTERING_DISPLAY_METADATA); return m && m->has_luminance ? (int)std::lround(av_q2d(m->max_luminance)) : 0;
}

static std::string tag(const AVDictionary* d, const char* k) { auto* e = av_dict_get(d, k, nullptr, 0); return e ? e->value : ""; }

Json probe(const std::string& path, std::string& err, bool keep) {
  AVFormatContext* f = openInput(path, err); if (!f) return Json();
  int vi = videoStream(f); if (vi < 0 || f->streams[vi]->codecpar->width <= 0) { err = vi < 0 ? "There is no video in this file." : "There are no pictures in this file."; avformat_close_input(&f); return Json(); } // a piece of a recording can name a video and hold none of it
  AVStream* s = f->streams[vi]; auto* p = s->codecpar; double fps = streamFps(f, s);
  AVRational sar = av_guess_sample_aspect_ratio(f, s, nullptr); double ar = sar.num > 0 && sar.den > 0 ? av_q2d(sar) : 1;
  const AVPixFmtDescriptor* d = av_pix_fmt_desc_get((AVPixelFormat)p->format); int rot = rotationOf(s);
  double dur = f->duration > 0 ? f->duration / (double)AV_TIME_BASE : s->duration > 0 ? s->duration * av_q2d(s->time_base) : 0;
  Json audio = Json::array(), subs = Json::array(), fonts = Json::array(), chapters = Json::array();
  auto sounds = [&](AVFormatContext* f, int near) { const int best = av_find_best_stream(f, AVMEDIA_TYPE_AUDIO, -1, near, nullptr, 0); for (unsigned i = 0; i < f->nb_streams; i++) if (AVStream* a = f->streams[i]; a->codecpar->codec_type == AVMEDIA_TYPE_AUDIO) { auto* q = a->codecpar; audio.push(Json::object({{"index", (int)i}, {"codec", avcodec_get_name(q->codec_id)}, {"channels", q->ch_layout.nb_channels}, {"rate", q->sample_rate}, {"language", tag(a->metadata, "language")}, {"title", tag(a->metadata, "title")}, {"best", (int)i == best}})); } };
  if (const std::string other = soundOf(path); other == path) sounds(f, vi); else { AVFormatContext* s2 = openInput(other, err); if (!s2) { avformat_close_input(&f); return Json(); } sounds(s2, -1); avformat_close_input(&s2); }
  for (unsigned i = 0; i < f->nb_streams; i++) {
    AVStream* a = f->streams[i]; auto* q = a->codecpar;
    if (q->codec_type == AVMEDIA_TYPE_SUBTITLE) subs.push(Json::object({{"index", (int)i}, {"codec", avcodec_get_name(q->codec_id)}, {"kind", subtitleKind(q->codec_id)}, {"language", tag(a->metadata, "language")}, {"title", tag(a->metadata, "title")}, {"first", (a->disposition & AV_DISPOSITION_DEFAULT) != 0}, {"forced", (a->disposition & AV_DISPOSITION_FORCED) != 0}, {"deaf", (a->disposition & AV_DISPOSITION_HEARING_IMPAIRED) != 0}}));
    if (q->codec_type == AVMEDIA_TYPE_ATTACHMENT && (q->codec_id == AV_CODEC_ID_TTF || q->codec_id == AV_CODEC_ID_OTF || tag(a->metadata, "mimetype").find("font") != std::string::npos)) fonts.push(Json::object({{"index", (int)i}, {"name", tag(a->metadata, "filename")}}));
  }
  for (unsigned i = 0; i < f->nb_chapters; i++) { const AVChapter* c = f->chapters[i]; chapters.push(Json::object({{"time", c->start * av_q2d(c->time_base)}, {"title", tag(c->metadata, "title")}})); }
  bool hdr = p->color_trc == AVCOL_TRC_SMPTE2084 || p->color_trc == AVCOL_TRC_ARIB_STD_B67;
  Json j = Json::object({{"path", path}, {"container", f->iformat->name}, {"duration", dur}, {"startTime", f->start_time != AV_NOPTS_VALUE ? f->start_time / (double)AV_TIME_BASE : 0.0},
    {"videoStart", s->start_time != AV_NOPTS_VALUE ? s->start_time * av_q2d(s->time_base) : 0.0}, {"size", f->pb ? avio_size(f->pb) : (int64_t)0}, {"bitrate", (int64_t)f->bit_rate}, {"videoBitrate", (int64_t)p->bit_rate},
    {"width", p->width}, {"height", p->height}, {"sar", ar}, {"rotation", rot}, {"fps", fps}, {"frames", s->nb_frames > 0 ? (int64_t)s->nb_frames : (int64_t)std::llround(dur * fps)},
    {"videoCodec", avcodec_get_name(p->codec_id)}, {"profile", avcodec_profile_name(p->codec_id, p->profile) ? avcodec_profile_name(p->codec_id, p->profile) : ""}, {"pixelFormat", d ? d->name : ""}, {"bits", d ? d->comp[0].depth : 8},
    {"chroma", d && (d->log2_chroma_w == 1 && d->log2_chroma_h == 1) ? "420" : d && d->log2_chroma_w == 1 ? "422" : "444"}, {"hdr", hdr}, {"peak", hdr ? peakOf(p) : 0}, {"full", fullRange((AVPixelFormat)p->format, p->color_range)}, {"matrix", matrixOf(p->color_space, p->width, p->height)}, {"interlaced", inHalves(s)},
    {"title", tag(f->metadata, "title")}, {"chapters", chapters}, {"audio", audio}, {"subtitles", subs}, {"fonts", fonts}});
  if (keep) keepOpen(path, f, true); else avformat_close_input(&f); return j;
}

/// Video from a browser, from the key picture before `from` on.
bool Reader::openFeed(double from, std::string& err) {
  auto f = Feed::find(path_.substr(5)); if (!f) { err = "The page with this video is no longer open."; return false; } if (fmt_) avformat_close_input(&fmt_);
  feed_ = std::make_unique<FeedReader>(f, from, stopped_); fmt_ = openInput("", err, feed_->io()); if (feed_->locked()) { err = "This video is copy-protected."; return false; } if (!fmt_) return false;
  vs_ = videoStream(fmt_); if (vs_ < 0) { err = "There is no video in it."; return false; } const double first = fmt_->start_time != AV_NOPTS_VALUE ? fmt_->start_time / (double)AV_TIME_BASE : 0;
  shift_ = feed_->file() ? std::llround(std::max(0., -first) / av_q2d(fmt_->streams[vs_]->time_base)) : INT64_MIN; fresh_ = true; return true; // a browser keeps a file's own clock, unless it starts below zero; for fragments the first picture tells
}

/// How large the errors of a picture are on average, in steps of 8 bits: they grow with the steps in which its waves were stored. Below 0 when it doesn't say.
static double coarseOf(const AVFrame* f) {
  const AVFrameSideData* d = av_frame_get_side_data(f, AV_FRAME_DATA_VIDEO_ENC_PARAMS); if (!d) return -1; auto* p = (AVVideoEncParams*)d->data; double sum = 0;
  auto step = [&](int q) { switch (p->type) { case AV_VIDEO_ENC_PARAMS_H264: return 0.625 * std::exp2(clampv(q, 0, 51) / 6.); case AV_VIDEO_ENC_PARAMS_VP9: q = clampv(q, 0, 255); return (q < 96 ? q + 6 : 102 * std::exp2((q - 96) / 38.)) / 8; default: return (double)std::max(1, q); } }; // (VP9: close to its table)
  for (unsigned i = 0; i < p->nb_blocks; i++) sum += step(p->qp + av_video_enc_params_block(p, i)->delta_qp); const double s = p->nb_blocks ? sum / p->nb_blocks : step(p->qp); return s <= 28 ? 0.15 * s : 4.2 * std::sqrt(s / 28);
}

Reader::Reader() = default;
Reader::~Reader() { close(); }

bool Reader::open(const std::string& path, Backend& be, std::string& err, bool keep, double from, std::function<bool()> stopped, Fields fields, bool coarse) {
  close(); told_ = coarse; be_ = &be; path_ = path; keep_ = keep; fresh_ = true; stopped_ = std::move(stopped); shift_ = 0;
  if (path.rfind("feed:", 0) == 0) { if (!openFeed(from, err)) return false; } else { if (keep) fmt_ = takeKept(path, fresh_); if (!fmt_) fmt_ = openInput(path, err, nullptr, &stopped_); if (!fmt_) return false; vs_ = videoStream(fmt_); if (vs_ < 0) { err = "There is no video in this file."; return false; } }
  AVStream* s = fmt_->streams[vs_]; fps_ = feed_ && feed_->frame() > 0 ? std::clamp(1 / feed_->frame(), 1., 400.) : streamFps(fmt_, s); pkt_ = av_packet_alloc(); frm_ = av_frame_alloc(); heard_.assign(fmt_->nb_streams, INT64_MIN); again_.clear();
  if (keep) for (unsigned i = 0; i < fmt_->nb_streams; i++) if ((int)i != vs_) fmt_->streams[i]->discard = AVDISCARD_ALL;
  if (const auto* p = s->codecpar; told_ && (p->codec_id == AV_CODEC_ID_H264 || p->codec_id == AV_CODEC_ID_VP9) && (int64_t)p->width * p->height <= 1920 * 1088) own_ = true;
  if (fields == Fields::All || (fields == Fields::Marked && inHalves(s))) halves_ = std::make_unique<Halves>(fields); else if (!own_) native_ = be.makeDecoder(s); // the chips' decoders say nothing about halves
  if (!native_) return openDecoder(err);
  dec_ = avcodec_alloc_context3(nullptr); avcodec_parameters_to_context(dec_, s->codecpar); return true; // only for what it says about the pictures
}

bool Reader::openDecoder(std::string& err) {
  AVStream* s = fmt_->streams[vs_]; if (dec_) avcodec_free_context(&dec_);
  for (int attempt = halves_ || own_ ? 1 : 0; attempt < 2; attempt++) {
    const AVCodec* c = attempt == 0 ? be_->findDecoder(s->codecpar->codec_id) : avcodec_find_decoder(s->codecpar->codec_id);
    if (!c) { err = std::string("There is no decoder for ") + avcodec_get_name(s->codecpar->codec_id) + " video."; return false; }
    dec_ = avcodec_alloc_context3(c); avcodec_parameters_to_context(dec_, s->codecpar); dec_->pkt_timebase = s->time_base; dec_->framerate = av_guess_frame_rate(fmt_, s, nullptr); if (told_) dec_->export_side_data |= AV_CODEC_EXPORT_DATA_VIDEO_ENC_PARAMS;
    dec_->thread_count = attempt == 0 && be_->setupDecoder(dec_, c) ? 1 : 0;
    int r = avcodec_open2(dec_, c, nullptr); if (r >= 0) return true;
    err = "Can't decode this video: " + avErr(r); avcodec_free_context(&dec_);
  }
  return false;
}

void Reader::close() {
  native_.reset(); halves_.reset(); own_ = false; coarse_ = -1; made_.clear(); over_ = false; flight_.clear(); ready_.clear(); if (dec_) avcodec_free_context(&dec_); if (pkt_) av_packet_free(&pkt_); if (frm_) av_frame_free(&frm_);
  if (fmt_) { if (keep_ && vs_ >= 0 && !feed_) keepOpen(path_, fmt_, fresh_); else avformat_close_input(&fmt_); fmt_ = nullptr; } feed_.reset();
  vs_ = -1; index_ = 0; draining_ = false; lastPts_ = AV_NOPTS_VALUE; from_ = -1e18; safe_ = INT64_MIN;
}

void seekToKey(AVFormatContext* f, int vs, double t) {
  AVStream* s = f->streams[vs]; const double tb = av_q2d(s->time_base), first = s->start_time != AV_NOPTS_VALUE ? s->start_time * tb : f->start_time != AV_NOPTS_VALUE ? f->start_time / (double)AV_TIME_BASE : 0; AVPacket* p = av_packet_alloc();
  struct Free { AVPacket*& p; ~Free() { av_packet_free(&p); } } freeP{p};
  auto go = [&](int64_t ts) { return av_seek_frame(f, vs, ts, AVSEEK_FLAG_BACKWARD) >= 0; };
  /// The last key picture up to `t` from here on. With an index the first picture is the one; without, look on until `t`.
  auto look = [&](int64_t& at, bool& straight) {
    at = AV_NOPTS_VALUE; straight = false; bool any = false;
    for (int n = 0; n < 20000 && av_read_frame(f, p) >= 0; n++) {
      const bool mine = p->stream_index == vs, key = p->flags & AV_PKT_FLAG_KEY; const int64_t pts = p->pts != AV_NOPTS_VALUE ? p->pts : p->dts, dts = p->dts != AV_NOPTS_VALUE ? p->dts : pts; av_packet_unref(p); if (!mine) continue; if (!any) straight = key; const bool head = !any; any = true;
      if (dts * tb > t + 1e-6) break; if (key && pts * tb <= t + 1e-6) { at = dts; if (head) return true; }
    }
    return at != AV_NOPTS_VALUE;
  };
  int64_t at = 0; bool straight = false;
  for (double back : {0., 1.5, 4., 10., 25., 60.}) { if (t - back <= first) break; const int64_t ts = (int64_t)std::floor((t - back) / tb); if (go(ts) && look(at, straight)) { if (go(straight ? ts : at)) return; break; } }
  if (go((int64_t)std::ceil(first / tb))) { look(at, straight); if (straight && go((int64_t)std::ceil(first / tb))) return; } // nothing before `t`: from the beginning
  if ((f->iformat->flags & AVFMT_NO_BYTE_SEEK) || av_seek_frame(f, -1, 0, AVSEEK_FLAG_BYTE) < 0) avformat_seek_file(f, vs, INT64_MIN, (int64_t)(first / tb), INT64_MAX, 0);
}

void placeChapters(const AVFormatContext* in, double base, const std::vector<Placed>& parts, AVFormatContext* out) {
  if (in->nb_chapters < 2) return; std::vector<std::pair<unsigned, std::pair<double, double>>> l; // (one alone is the whole video)
  for (auto& p : parts) for (unsigned i = 0; i < in->nb_chapters; i++) {
    const AVChapter* a = in->chapters[i]; const double tb = av_q2d(a->time_base), b = std::max((double)a->start * tb - base, p.from), e = std::min((double)a->end * tb - base, p.to); if (e < b + 0.05) continue; const double x = b - p.from + p.at, y = e - p.from + p.at;
    if (!l.empty() && l.back().first == i && x - l.back().second.second < 0.05) l.back().second.second = y; /* it goes on in the next part */ else l.push_back({i, {x, y}});
  }
  if (l.empty()) return; out->chapters = (AVChapter**)av_calloc(l.size(), sizeof(AVChapter*)); if (!out->chapters) return;
  for (size_t k = 0; k < l.size(); k++) { auto* c = (AVChapter*)av_mallocz(sizeof(AVChapter)); c->id = (int64_t)k + 1; c->time_base = {1, 1000}; c->start = std::llround(l[k].second.first * 1000); c->end = std::llround(l[k].second.second * 1000); av_dict_copy(&c->metadata, in->chapters[l[k].first]->metadata, 0); out->chapters[out->nb_chapters++] = c; }
}
void forgetSizes(AVDictionary** d) {
  const AVDictionaryEntry* e = nullptr; std::vector<std::string> gone; while ((e = av_dict_iterate(*d, e))) for (const char* k : {"timecode", "DURATION", "NUMBER_OF_", "BPS", "_STATISTICS", "major_brand", "minor_version", "compatible_brands"}) if (!strncmp(e->key, k, strlen(k))) gone.push_back(e->key); for (auto& k : gone) av_dict_set(d, k.c_str(), nullptr, 0);
}
void later(AVPacket* p, AVRational tb, double s) { if (s == 0) return; const int64_t d = std::llround(s / av_q2d(tb)); if (p->pts != AV_NOPTS_VALUE) p->pts += d; if (p->dts != AV_NOPTS_VALUE) p->dts += d; }
bool trim(AVPacket* p, AVRational tb, double from, double to) {
  const double unit = av_q2d(tb), at = (double)(p->pts != AV_NOPTS_VALUE ? p->pts : p->dts) * unit, lasts = (double)p->duration * unit; if (at >= to || (at < from && at + lasts <= from)) return false;
  if (at < from) { p->duration -= std::llround((from - at) / unit); p->pts = p->dts = std::llround(from / unit); } if (lasts > 0 && at + lasts > to) p->duration = std::max<int64_t>(1, std::llround((to - std::max(at, from)) / unit)); return true;
}
void Wiper::saw(const AVPacket* p) { for (int i = 0; i + 3 <= p->size;) { const uint8_t* d = p->data + i; const int n = d[1] << 8 | d[2]; if (d[0] == 0x16 && n >= 11 && i + 3 + n <= p->size) { memcpy(size_, d + 3, 5); on_ = d[13] > 0; } i += 3 + n; } } // what is shown, and how many pieces of it
AVPacket* Wiper::wipe() { if (!on_) return nullptr; on_ = false; const uint8_t b[] = {0x16, 0, 11, size_[0], size_[1], size_[2], size_[3], size_[4], 0, 0, 0, 0, 0, 0, 0x80, 0, 0}; AVPacket* p = av_packet_alloc(); if (av_new_packet(p, sizeof b) < 0) { av_packet_free(&p); return nullptr; } memcpy(p->data, b, sizeof b); return p; }

void Reader::seek(double t, double early) {
  const bool parts = feed_ && !feed_->file(); const double first = fmt_->start_time != AV_NOPTS_VALUE ? fmt_->start_time / (double)AV_TIME_BASE : 0; if (!parts) t -= (double)shift_ * av_q2d(video()->time_base);
  if (!parts && t <= first + 1e-6 && fresh_) { from_ = -1e18; return; } // nothing to skip
  if (parts) { std::string err; if (!fresh_ && !openFeed(t, err)) { logf("%s", err.c_str()); if (!fmt_) return; } } else { seekToKey(fmt_, vs_, t); t += (double)shift_ * av_q2d(video()->time_base); } // fragments are read from the right one on
  fresh_ = false; skip_ = 1000; if (native_) native_->flush(); else avcodec_flush_buffers(dec_);
  flight_.clear(); ready_.clear(); safe_ = INT64_MIN; draining_ = false; lastPts_ = AV_NOPTS_VALUE; index_ = 0; from_ = t - early - 0.25 / fps(); if (halves_) halves_->clear(); made_.clear(); over_ = false;
}

/// Reads up to the next packet of the video into pkt_. False at the end.
bool Reader::read() {
  while (true) {
    if (!fmt_) return false; av_packet_unref(pkt_); const int r = av_read_frame(fmt_, pkt_); fresh_ = false; if (r == AVERROR(EAGAIN)) continue; if (r < 0) return false;
    if (pkt_->stream_index == vs_ && shift_ == INT64_MIN) shift_ = pkt_->pts == AV_NOPTS_VALUE ? 0 : std::llround(feed_->first() / av_q2d(video()->time_base)) - pkt_->pts;
    if (shift_ && pkt_->stream_index == vs_) { if (pkt_->pts != AV_NOPTS_VALUE) pkt_->pts += shift_; if (pkt_->dts != AV_NOPTS_VALUE) pkt_->dts += shift_; }
    if (pkt_->stream_index == vs_) { if (skip_ > 0 && !(pkt_->flags & AV_PKT_FLAG_KEY)) { skip_--; continue; } skip_ = 0; return true; }
    const size_t i = (size_t)pkt_->stream_index; if (!onPacket || i >= heard_.size()) continue; if (pkt_->dts != AV_NOPTS_VALUE) { if (i < again_.size() && pkt_->dts <= again_[i]) continue; heard_[i] = std::max(heard_[i], pkt_->dts); } onPacket(pkt_);
  }
}

void Reader::rest(double t) { const double tb = av_q2d(video()->time_base); while (onPacket && read()) if (pkt_->dts != AV_NOPTS_VALUE && pkt_->dts * tb > t) break; }
FramePtr Reader::next() { return native_ ? nextNative() : halves_ ? nextHalf() : nextFFmpeg(); }
FramePtr Reader::give(FramePtr f, int64_t pts) { if (!halves_) lastPts_ = pts; f->index = index_++; f->pts = pts; f->time = pts * av_q2d(unit()); f->coarse = coarse_; return f; }

FramePtr Reader::nextNative() {
  const double tb = av_q2d(video()->time_base);
  while (true) {
    if (!ready_.empty()) { // the earliest one is next when nothing under way or still to come can be earlier
      auto it = ready_.begin(); const int64_t pts = it->first;
      if ((draining_ || pts <= safe_ || ready_.size() > 24) && std::none_of(flight_.begin(), flight_.end(), [&](int64_t p) { return p < pts; })) { FramePtr f = std::move(it->second); ready_.erase(it); if (f && pts * tb >= from_ && (lastPts_ == AV_NOPTS_VALUE || pts > lastPts_)) return give(std::move(f), pts); continue; }
    }
    if (!draining_ && flight_.size() < 4) {
      if (!read()) { draining_ = true; continue; } const int64_t pts = pkt_->pts != AV_NOPTS_VALUE ? pkt_->pts : pkt_->dts;
      if (pts == AV_NOPTS_VALUE || !native_->send(pkt_, pts * tb >= from_)) { fallBack(); return dec_ ? nextFFmpeg() : nullptr; }
      flight_.push_back(pts); if (pkt_->dts != AV_NOPTS_VALUE) safe_ = std::max(safe_, pkt_->dts); continue;
    }
    if (flight_.empty()) { if (ready_.empty()) return nullptr; continue; }
    FramePtr f = native_->receive(); if (f) ready_.emplace(flight_.front(), std::move(f)); flight_.pop_front();
  }
}

/// The system's decoder can not go on (a damaged file, the computer slept): FFmpeg takes over at the same picture.
void Reader::fallBack() {
  logf("FFmpeg takes over decoding"); const int64_t n = index_; const double t = lastPts_ != AV_NOPTS_VALUE ? lastPts_ * av_q2d(video()->time_base) + 0.5 / fps_ : from_ + 0.25 / fps_;
  native_.reset(); again_ = heard_; std::string err; if (!openDecoder(err)) { logf("%s", err.c_str()); return; } seek(t); index_ = n;
}

FramePtr Reader::nextFFmpeg() {
  int64_t pts; while (decode(from_, pts)) { FramePtr f = be_->wrap(frm_); av_frame_unref(frm_); if (f) return give(std::move(f), pts); } return nullptr;
}

/// A picture for every half of a picture. Each needs the ones before and after it.
FramePtr Reader::nextHalf() {
  const double small = av_q2d(unit()); const int64_t lasts = std::max<int64_t>(1, std::llround(1 / (fps_ * av_q2d(video()->time_base)))); auto out = [&](const AVFrame* f, int64_t at, int64_t n) { if (at * small < from_) return; if (FramePtr p = be_->wrap(f)) { p->pts = at; p->lasts = n; made_.push_back(std::move(p)); } };
  while (made_.empty() && !over_) { int64_t pts; if (decode(from_ - 1.5 / fps_, pts)) { halves_->push(frm_, pts, lasts, out); av_frame_unref(frm_); } else { over_ = true; halves_->push(nullptr, 0, lasts, out); } }
  if (made_.empty()) return nullptr; FramePtr f = std::move(made_.front()); made_.pop_front(); const int64_t at = f->pts; return give(std::move(f), at);
}

/// Decodes up to the first picture shown at or after `from` (seconds), into frm_. False at the end.
bool Reader::decode(double from, int64_t& pts) {
  const double tb = av_q2d(video()->time_base);
  while (true) {
    const int r = avcodec_receive_frame(dec_, frm_);
    if (r == 0) {
      pts = frm_->best_effort_timestamp;
      if (pts == AV_NOPTS_VALUE) pts = lastPts_ == AV_NOPTS_VALUE ? 0 : lastPts_ + std::max<int64_t>(1, (int64_t)std::llround(1 / (fps_ * tb)));
      if (lastPts_ != AV_NOPTS_VALUE && pts <= lastPts_) { av_frame_unref(frm_); continue; } // broken timestamps: keep time moving forward
      lastPts_ = pts; if (told_) if (const double c = coarseOf(frm_); c >= 0) coarse_ = coarse_ < 0 ? c : coarse_ + 0.25 * (c - coarse_); if (pts * tb >= from) return true; av_frame_unref(frm_); continue;
    }
    if (r == AVERROR_EOF || draining_) return false; // (another error is a damaged picture: carry on with the next packet)
    if (!read()) { avcodec_send_packet(dec_, nullptr); draining_ = true; continue; }
    const int64_t at = pkt_->pts; dec_->skip_frame = at != AV_NOPTS_VALUE && at * tb < from && dec_->thread_count == 1 ? AVDISCARD_NONREF : AVDISCARD_DEFAULT; // on the way to a jump's target only what later pictures need
    avcodec_send_packet(dec_, pkt_);
  }
}

const int* coefficients(int matrix) { return sws_getCoefficients(matrix == 709 ? SWS_CS_ITU709 : matrix == 2020 ? SWS_CS_BT2020 : SWS_CS_ITU601); }

void smallSize(AVFormatContext* f, AVStream* s, AVFrame* p, int width, int& w, int& h) {
  const AVRational sar = av_guess_sample_aspect_ratio(f, s, p); const double ar = (double)p->width / p->height * (sar.num > 0 && sar.den > 0 ? av_q2d(sar) : 1); w = std::max(16, (rotationOf(s) % 180 ? (int)std::lround(width * std::min(1.0, ar)) : width) & ~1); h = std::max(16, (int)std::lround(w / ar) & ~1);
}

bool smallJpeg(const AVFrame* f, const ColorInfo& ci, int w, int h, SwsContext*& sws, std::vector<uint8_t>& out) {
  sws = sws_getCachedContext(sws, f->width, f->height, (AVPixelFormat)f->format, w, h, AV_PIX_FMT_YUVJ420P, SWS_AREA, nullptr, nullptr, nullptr); if (!sws) return false; AVFrame* o = av_frame_alloc(); o->format = AV_PIX_FMT_YUVJ420P; o->width = w; o->height = h; av_frame_get_buffer(o, 0); bool ok = false;
  sws_setColorspaceDetails(sws, coefficients(ci.matrix), ci.full, sws_getCoefficients(SWS_CS_ITU601), 1, 0, 1 << 16, 1 << 16); sws_scale(sws, f->data, f->linesize, 0, f->height, o->data, o->linesize);
  const AVCodec* c = avcodec_find_encoder(AV_CODEC_ID_MJPEG); AVCodecContext* e = avcodec_alloc_context3(c); e->width = w; e->height = h; e->pix_fmt = AV_PIX_FMT_YUVJ420P; e->time_base = {1, 25}; e->flags |= AV_CODEC_FLAG_QSCALE; e->global_quality = 5 * FF_QP2LAMBDA; e->color_range = AVCOL_RANGE_JPEG; AVPacket* q = av_packet_alloc(); o->pts = 0; o->quality = e->global_quality;
  if (avcodec_open2(e, c, nullptr) >= 0 && avcodec_send_frame(e, o) >= 0 && avcodec_receive_packet(e, q) >= 0) { out.assign(q->data, q->data + q->size); ok = true; } av_packet_free(&q); avcodec_free_context(&e); av_frame_free(&o); return ok;
}

Thumbnailer::~Thumbnailer() { if (dec_) avcodec_free_context(&dec_); if (fmt_) avformat_close_input(&fmt_); if (sws_) sws_freeContext(sws_); }

bool Thumbnailer::open(const std::string& path, std::string& err) {
  fmt_ = openInput(path, err); if (!fmt_) return false;
  vs_ = videoStream(fmt_); if (vs_ < 0) { err = "no video"; return false; }
  const AVCodec* c = avcodec_find_decoder(fmt_->streams[vs_]->codecpar->codec_id); if (!c) { err = "no decoder"; return false; }
  for (unsigned i = 0; i < fmt_->nb_streams; i++) if ((int)i != vs_) fmt_->streams[i]->discard = AVDISCARD_ALL;
  dec_ = avcodec_alloc_context3(c); avcodec_parameters_to_context(dec_, fmt_->streams[vs_]->codecpar); dec_->thread_count = 2; dec_->thread_type = FF_THREAD_SLICE; dec_->skip_frame = AVDISCARD_NONKEY; dec_->skip_loop_filter = AVDISCARD_ALL;
  int r = avcodec_open2(dec_, c, nullptr); if (r < 0) { err = avErr(r); return false; } return true;
}

bool Thumbnailer::jpeg(double t, int width, std::vector<uint8_t>& out, double& at, double near) {
  AVStream* s = fmt_->streams[vs_]; const double tb = av_q2d(s->time_base); auto go = [&] { av_seek_frame(fmt_, vs_, (int64_t)(t / tb), AVSEEK_FLAG_BACKWARD); avcodec_flush_buffers(dec_); }; auto when = [&](const AVFrame* f) { return f->best_effort_timestamp != AV_NOPTS_VALUE ? (double)f->best_effort_timestamp * tb : t; }; go();
  AVPacket* p = av_packet_alloc(); AVFrame* f = av_frame_alloc(); bool got = false; int tries = 0;
  while (!got && tries < 400) {
    int r = av_read_frame(fmt_, p); if (r < 0) { avcodec_send_packet(dec_, nullptr); got = avcodec_receive_frame(dec_, f) == 0; break; }
    if (p->stream_index == vs_) {
      tries++; bool key = p->flags & AV_PKT_FLAG_KEY; avcodec_send_packet(dec_, p); got = avcodec_receive_frame(dec_, f) == 0;
      if (!got && key) { avcodec_send_packet(dec_, nullptr); got = avcodec_receive_frame(dec_, f) == 0; avcodec_flush_buffers(dec_); }
    }
    av_packet_unref(p);
  }
  if (got && t - when(f) > near) { // all pictures from there on, up to the one that is wanted
    go(); dec_->skip_frame = AVDISCARD_DEFAULT; dec_->skip_loop_filter = AVDISCARD_DEFAULT; AVFrame* g = av_frame_alloc(); bool there = false, last = false;
    for (int n = 0; !there && !last && n < 20000; n++) { last = av_read_frame(fmt_, p) < 0; if (last || p->stream_index == vs_) avcodec_send_packet(dec_, last ? nullptr : p); av_packet_unref(p); while (!there && avcodec_receive_frame(dec_, g) == 0) { there = when(g) > t - near; av_frame_unref(f); av_frame_move_ref(f, g); } }
    av_frame_free(&g); dec_->skip_frame = AVDISCARD_NONKEY; dec_->skip_loop_filter = AVDISCARD_ALL; avcodec_flush_buffers(dec_);
  }
  av_packet_free(&p); bool ok = false;
  if (got) {
    int w, h; at = when(f); smallSize(fmt_, s, f, width, w, h); ok = smallJpeg(f, colorOf(f), w, h, sws_, out);
  }
  av_frame_free(&f); return ok;
}

}  // namespace lp
