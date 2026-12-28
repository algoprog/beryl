// SPDX-License-Identifier: AGPL-3.0
// The backend for Windows, Linux and Macs with Intel chips: any graphics chip with Vulkan runs the networks, FFmpeg reads and writes video. Pictures stay in the
// computer's memory, where decoders put them and encoders want them; the chip is sent what it has to see.
#include "vulkan.h"
#include "../detect.h"
#include "../system.h"

namespace lp {

namespace {

/// Memory for pictures, used again and again.
class Store : public std::enable_shared_from_this<Store> {
 public:
  ~Store() { trim(); }
  std::shared_ptr<uint8_t> get(size_t n) {
    uint8_t* p = nullptr; { std::lock_guard<std::mutex> l(m_); auto& v = idle_[n]; if (!v.empty()) { p = v.back(); v.pop_back(); } } if (!p) p = (uint8_t*)av_malloc(n + 64); if (!p) return nullptr;
    auto self = shared_from_this(); return {p, [self, n](uint8_t* p) { std::lock_guard<std::mutex> l(self->m_); self->idle_[n].push_back(p); }};
  }
  void trim() { std::lock_guard<std::mutex> l(m_); for (auto& v : idle_) for (auto* p : v.second) av_free(p); idle_.clear(); }
 private:
  std::mutex m_; std::map<size_t, std::vector<uint8_t*>> idle_;
};

/// From one way of keeping a picture to another, with the colours as they are.
bool repack(const uint8_t* const* from, const int* fs, AVPixelFormat ff, uint8_t* const* to, const int* ts, AVPixelFormat tf, int w, int h, const ColorInfo& ci) {
  thread_local std::unique_ptr<SwsContext, void (*)(SwsContext*)> kept(nullptr, sws_freeContext); SwsContext* c = sws_getCachedContext(kept.release(), w, h, ff, w, h, tf, SWS_BILINEAR | SWS_ACCURATE_RND, nullptr, nullptr, nullptr); kept.reset(c); if (!c) return false;
  const int* co = sws_getCoefficients(ci.matrix == 709 ? SWS_CS_ITU709 : ci.matrix == 2020 ? SWS_CS_BT2020 : SWS_CS_ITU601); const AVPixFmtDescriptor* d = av_pix_fmt_desc_get(ff); sws_setColorspaceDetails(c, co, d->flags & AV_PIX_FMT_FLAG_RGB ? 1 : ci.full, co, ci.full, 0, 1 << 16, 1 << 16); return sws_scale(c, from, fs, 0, h, to, ts) > 0;
}

/// Where the pixels of a plane lie in a patch: which four of a row they are mixed from (Catmull-Rom), and which two of the mask.
struct Reach { int from = 0, n = 0; std::vector<std::array<int, 4>> at; std::vector<std::array<float, 4>> w; std::vector<std::array<int, 2>> mask; std::vector<float> part; };
Reach reach(int start, int length, int count, int size, int step, float shift) {
  Reach r; const int a = std::max(0, (int)std::ceil((float)start / step - 0.5f)), b = std::min(count, (int)std::ceil((float)(start + length) / step - 0.5f)); r.from = a; r.n = std::max(0, b - a);
  for (int x = a; x < b; x++) { // colour samples sit left of centre, the patch's own are centred
    const float u = (((float)x + 0.5f) * step - start - shift) / length, q = u * size - 0.5f, c = std::floor(q), f = q - c, m = u * kMaskSize - 0.5f, k = std::floor(m); std::array<int, 4> i; for (int j = 0; j < 4; j++) i[j] = clampv((int)c - 1 + j, 0, size - 1); r.at.push_back(i);
    r.w.push_back({f * (-0.5f + f * (1 - 0.5f * f)), 1 + f * f * (-2.5f + 1.5f * f), f * (0.5f + f * (2 - 1.5f * f)), f * f * (-0.5f + 0.5f * f)}); r.mask.push_back({clampv((int)k, 0, kMaskSize - 1), clampv((int)k + 1, 0, kMaskSize - 1)}); r.part.push_back(m - k);
  }
  return r;
}

/// Draws one plane of a patch into a picture: enlarged, and weighted by its mask. Rows and columns one after the other, which is a lot faster than both at once.
template <class D, class S> void blend(D* dst, int stride, int parts, const Reach& X, const Reach& Y, const S* const* src, int size, const std::vector<uint8_t>& mask) {
  constexpr float gain = sizeof(D) == sizeof(S) ? 1.f : sizeof(D) > sizeof(S) ? 256.f : 1 / 256.f; const float top = sizeof(D) == 1 ? 255.f : 65472.f; const int n = X.n; if (!n || !Y.n) return; std::vector<float> wide((size_t)parts * size * n), cover((size_t)kMaskSize * n), row(n), alpha(n);
  for (int k = 0; k < parts; k++) for (int y = 0; y < size; y++) { const S* s = src[k] + (size_t)y * size; float* o = &wide[((size_t)k * size + y) * n]; for (int x = 0; x < n; x++) { auto& i = X.at[x]; auto& w = X.w[x]; o[x] = s[i[0]] * w[0] + s[i[1]] * w[1] + s[i[2]] * w[2] + s[i[3]] * w[3]; } }
  for (int y = 0; y < kMaskSize; y++) { const uint8_t* s = &mask[(size_t)y * kMaskSize]; float* o = &cover[(size_t)y * n]; for (int x = 0; x < n; x++) o[x] = (s[X.mask[x][0]] * (1 - X.part[x]) + s[X.mask[x][1]] * X.part[x]) / 255; }
  for (int y = 0; y < Y.n; y++) {
    const float *a = &cover[(size_t)Y.mask[y][0] * n], *b = &cover[(size_t)Y.mask[y][1] * n], t = Y.part[y]; for (int x = 0; x < n; x++) alpha[x] = a[x] * (1 - t) + b[x] * t; D* d = dst + (size_t)(Y.from + y) * stride + (size_t)X.from * parts;
    for (int k = 0; k < parts; k++) {
      const float* r[4]; for (int j = 0; j < 4; j++) r[j] = &wide[((size_t)k * size + Y.at[y][j]) * n]; auto& w = Y.w[y];
      for (int x = 0; x < n; x++) { const float v = (r[0][x] * w[0] + r[1][x] * w[1] + r[2][x] * w[2] + r[3][x] * w[3]) * gain; row[x] = v < 0 ? 0 : v > top ? top : v; }
      for (int x = 0; x < n; x++) { const float v = row[x] * alpha[x] + d[x * parts + k] * (1 - alpha[x]); if constexpr (sizeof(D) == 1) d[x * parts + k] = (uint8_t)(v + 0.5f); else d[x * parts + k] = (uint16_t)((int)(v + 32) & ~63); }
    }
  }
}

/// Numbers of the detector, as they come from the chip: four channels at a time.
struct Planes {
  ncnn::Mat m[3]; int w = 0, h = 0; bool half = false; int first[3] = {0, 64, 66};
  float at(int c, int y, int x) const { const int k = c >= 66 ? 2 : c >= 64 ? 1 : 0; c -= first[k]; const size_t i = ((size_t)(c >> 2) * m[k].cstep + (size_t)y * w + x) * 4 + (c & 3); return half ? ncnn::float16_to_float32(((const unsigned short*)m[k].data)[i]) : ((const float*)m[k].data)[i]; }
};
struct Maps { ncnn::Mat m; int w; bool half; float at(int c, int y, int x) const { const size_t i = ((size_t)(c >> 2) * m.cstep + (size_t)y * w + x) * 4 + (c & 3); return half ? ncnn::float16_to_float32(((const unsigned short*)m.data)[i]) : ((const float*)m.data)[i]; } };

// ---- encoders -----------------------------------------------------------------------------------------------------------------

struct Maker { const char* name; const char* codec; bool chip; AVPixelFormat plain, deep; };
/// Best first. Those in graphics chips are only used after a try, because a driver can promise more than it does.
const Maker kMakers[] = {
  {"h264_nvenc", "h264", true, AV_PIX_FMT_NV12, AV_PIX_FMT_NONE}, {"h264_amf", "h264", true, AV_PIX_FMT_NV12, AV_PIX_FMT_NONE}, {"h264_mf", "h264", true, AV_PIX_FMT_NV12, AV_PIX_FMT_NONE}, {"h264_videotoolbox", "h264", true, AV_PIX_FMT_NV12, AV_PIX_FMT_NONE}, {"libx264", "h264", false, AV_PIX_FMT_NV12, AV_PIX_FMT_YUV420P10},
  {"hevc_nvenc", "hevc", true, AV_PIX_FMT_NV12, AV_PIX_FMT_P010}, {"hevc_amf", "hevc", true, AV_PIX_FMT_NV12, AV_PIX_FMT_P010}, {"hevc_mf", "hevc", true, AV_PIX_FMT_NV12, AV_PIX_FMT_NONE}, {"hevc_videotoolbox", "hevc", true, AV_PIX_FMT_NV12, AV_PIX_FMT_P010}, {"libx265", "hevc", false, AV_PIX_FMT_YUV420P, AV_PIX_FMT_YUV420P10},
  {"prores_ks", "prores", false, AV_PIX_FMT_YUV422P10, AV_PIX_FMT_YUV422P10}, {"prores_videotoolbox", "prores", true, AV_PIX_FMT_NV12, AV_PIX_FMT_P010}};

const AVCodec* prepare(const Maker& m, AVCodecContext*& c, int bits, double quality, bool live) {
  const AVCodec* k = avcodec_find_encoder_by_name(m.name); const AVPixelFormat f = bits > 8 ? m.deep : m.plain; if (!k || f == AV_PIX_FMT_NONE) return nullptr; c = avcodec_alloc_context3(k); c->pix_fmt = f; const std::string n = m.name, codec = m.codec; const bool deep = bits > 8;
  auto set = [&](const char* key, const std::string& v) { av_opt_set(c->priv_data, key, v.c_str(), 0); }; const double crf = clampv(40 - 32 * quality, 8., 40.) + (codec == "hevc" ? 3 : 0); // 0.65: 19 for H.264, 22 for HEVC
  if (codec == "hevc") c->codec_tag = MKTAG('h', 'v', 'c', '1'); if (codec == "h264") set("profile", deep ? "high10" : "high"); else if (codec == "hevc" && n != "libx265") set("profile", deep ? "main10" : "main");
  if (n == "libx264") { set("preset", live ? "veryfast" : "medium"); set("crf", std::to_string(crf)); }
  else if (n == "libx265") { set("preset", live ? "ultrafast" : "fast"); set("crf", std::to_string(crf)); set("x265-params", "log-level=none"); }
  else if (n.ends_with("_nvenc")) { set("preset", live ? "p3" : "p5"); set("rc", "vbr"); set("cq", std::to_string(crf + 2)); c->bit_rate = 0; if (live) set("delay", "0"); }
  else if (n.ends_with("_amf")) { set("usage", "transcoding"); set("quality", live ? "speed" : "quality"); set("rc", "cqp"); const std::string q = std::to_string((int)std::lround(crf + 1)); set("qp_i", q); set("qp_p", q); if (codec == "h264") set("qp_b", q); }
  else if (n.ends_with("_mf")) { set("hw_encoding", "1"); set("rate_control", "quality"); set("quality", std::to_string((int)std::lround(quality * 100))); }
  else if (n == "prores_ks" || codec == "prores") set("profile", "hq");
  else if (n.ends_with("_videotoolbox")) { c->flags |= AV_CODEC_FLAG_QSCALE; c->global_quality = (int)std::lround(clampv(quality, 0.01, 1.0) * 100) * FF_QP2LAMBDA; } // (only in the chip: x264 and x265 are better than Apple's own programs)
  return k;
}

/// A short film goes through the encoder and back through FFmpeg's own decoder: is it still the same?
bool proven(const Maker& m, int bits) {
  constexpr int W = 640, H = 368, N = 6; AVCodecContext *e = nullptr, *d = nullptr; const AVCodec* k = prepare(m, e, bits, 0.7, true); if (!k) return false; bool good = false; int seen = 0; double worst = 0; AVFrame *f = av_frame_alloc(), *g = av_frame_alloc(); AVPacket* p = av_packet_alloc();
  auto value = [](int plane, int x, int y, int n) { return plane == 0 ? 40 + (x + 6 * n) % 160 * 0.5 + y * 0.25 : plane == 1 ? 90 + x * 0.2 : 170 - y * 0.35; }; // (in steps of 8 bits; the colours are not alike, so that swapped ones are noticed)
  e->width = W; e->height = H; e->time_base = {1, 30}; e->framerate = {30, 1}; e->gop_size = 30; e->max_b_frames = 0; e->color_range = AVCOL_RANGE_MPEG; e->colorspace = AVCOL_SPC_BT709; giveRate(e, 0.7);
  if (avcodec_open2(e, k, nullptr) >= 0) {
    const AVCodec* dk = avcodec_find_decoder(e->codec_id); d = avcodec_alloc_context3(dk); d->thread_count = 1; if (dk && avcodec_open2(d, dk, nullptr) >= 0) {
      auto look = [&] { while (avcodec_receive_frame(d, g) >= 0) {
        const AVPixFmtDescriptor* q = av_pix_fmt_desc_get((AVPixelFormat)g->format); const int n = (int)g->pts; for (int c = 0; c < 3; c++) { double off = 0; int count = 0; auto& z = q->comp[c]; const int sx = c ? 1 << q->log2_chroma_w : 1, sy = c ? 1 << q->log2_chroma_h : 1;
          for (int y = 8; y < H / sy - 8; y += 5) for (int x = 8; x < W / sx - 8; x += 5) { const uint8_t* b = g->data[z.plane] + (ptrdiff_t)y * g->linesize[z.plane] + (ptrdiff_t)x * z.step + z.offset; const double v = z.depth > 8 ? ((b[0] | b[1] << 8) >> z.shift) / 4. : b[0]; off += std::fabs(v - value(c, x * sx, y * sy, n)); count++; } worst = std::max(worst, off / count); }
        seen++; av_frame_unref(g); } };
      auto pass = [&] { while (avcodec_receive_packet(e, p) >= 0) { avcodec_send_packet(d, p); av_packet_unref(p); look(); } }; bool ok = true;
      for (int n = 0; n < N && ok; n++) {
        f->format = e->pix_fmt; f->width = W; f->height = H; if (av_frame_get_buffer(f, 0) < 0) { ok = false; break; } const AVPixFmtDescriptor* q = av_pix_fmt_desc_get(e->pix_fmt);
        for (int c = 0; c < 3; c++) { auto& z = q->comp[c]; const int sx = c ? 1 << q->log2_chroma_w : 1, sy = c ? 1 << q->log2_chroma_h : 1; for (int y = 0; y < H / sy; y++) for (int x = 0; x < W / sx; x++) { uint8_t* b = f->data[z.plane] + (ptrdiff_t)y * f->linesize[z.plane] + (ptrdiff_t)x * z.step + z.offset; const double v = value(c, x * sx, y * sy, n); if (z.depth > 8) { const int u = (int)std::lround(v * 4) << z.shift; b[0] = (uint8_t)u; b[1] = (uint8_t)(u >> 8); } else b[0] = (uint8_t)std::lround(v); } }
        f->pts = n; ok = avcodec_send_frame(e, f) >= 0; av_frame_unref(f); if (ok) pass();
      }
      if (ok) { avcodec_send_frame(e, nullptr); pass(); avcodec_send_packet(d, nullptr); look(); good = seen == N && worst < 5; }
    }
  }
  if (!good) logf("%s is not used (%d of %d pictures came back, %.1f off)", m.name, seen, N, worst); av_frame_free(&f); av_frame_free(&g); av_packet_free(&p); avcodec_free_context(&e); avcodec_free_context(&d); return good;
}

}  // namespace

std::shared_ptr<VulkanFrame> Waves::picture(int w, int h, double along, IRect c) {
  constexpr int k = 20; auto f = std::make_shared<VulkanFrame>(); f->width = w; f->height = h; f->at = Layout::of(w, h, 8); f->px = {(uint8_t*)av_malloc(f->at.bytes() + 64), [](uint8_t* p) { av_free(p); }};
  auto is = [&](int part, double x, double y) { if (x >= c.x && y >= c.y && x < c.x + c.w && y < c.y + c.h) { x = c.x + std::floor((x - c.x) / k) * k + k / 2; y = c.y + std::floor((y - c.y) / k) * k + k / 2; } return (uint8_t)std::lround(Waves::at(part, x - along, y)); };
  for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) f->px.get()[(size_t)y * f->at.stride + x] = is(0, x, y);
  for (int y = 0; y < f->at.ch(); y++) for (int x = 0; x < f->at.cw(); x++) for (int i = 0; i < 2; i++) f->px.get()[f->at.chroma() + (size_t)y * f->at.stride + 2 * x + i] = is(1 + i, 2 * x, 2 * y + 0.5); return f;
}

// ---- backend ----------------------------------------------------------------------------------------------------------

#ifdef __APPLE__
static const char kWrong[] = "This Mac's graphics chip calculates wrongly, so Beryl can not use it. A newer macOS may help.";
#else
static const char kWrong[] = "The driver of this computer's graphics chip calculates wrongly. Installing its newest version usually helps.";
#endif

class VulkanBackend : public Backend {
 public:
  explicit VulkanBackend(BackendOptions o) : opt_(std::move(o)), recorders_(gpu_), store_(std::make_shared<Store>()) {}
  std::string name() const override { return why_.empty() ? gpu_.name + " (Vulkan)" : ""; }
  std::string without() const override { return why_; }

  bool load(std::string& err, const std::function<void(double, const char*)>& progress) override {
    for (bool exact : {false, true}) { // the second time without short numbers, with which some drivers have trouble
      if (!gpu_.load(why_, exact)) return true; recorders_.clear(); enhance_ = std::make_shared<EnhanceModels>(gpu_, models()); restorer_ = std::make_unique<Restorer>(gpu_, opt_.lanes); std::atomic<int> done{0}; const double total = 9;
      std::string e1, e2; bool ok1 = false, ok2 = false; std::thread a([&] { ok1 = restorer_->load(models(), e1, [&](const char* w) { progress(++done / total, w); }); }), b([&] { ok2 = setDetector(opt_.detector, e2); progress(++done / total, "detector"); });
      a.join(); b.join(); if (!ok1 || !ok2) { err = ok1 ? e2 : e1; return false; } if (right()) return true; if (!gpu_.half) break;
    }
    why_ = kWrong; enhance_.reset(); restorer_.reset(); det_.reset(); return true;
  }

  bool setDetector(const std::string& which, std::string& err) override {
    if (!why_.empty()) return true; auto d = std::make_shared<Network>(); if (!d->load(gpu_, models() + "/detector_" + which + ".param", models() + "/detector_" + which + ".bin", err)) return false; std::lock_guard<std::mutex> l(m_); det_ = d; return true;
  }

  const AVCodec* findDecoder(int id) override { if (id == AV_CODEC_ID_AV1) if (auto* c = avcodec_find_decoder_by_name("libdav1d")) return c; return avcodec_find_decoder((AVCodecID)id); }
  bool setupDecoder(AVCodecContext*, const AVCodec*) override { return false; }

  FramePtr wrap(const AVFrame* f) override {
    auto r = std::make_shared<VulkanFrame>(); r->color = colorOf(f); r->width = f->width; r->height = f->height; r->at = Layout::of(f->width, f->height, r->color.bits); r->px = store_->get(r->at.bytes()); if (!r->px) return nullptr;
    uint8_t* to[4] = {r->px.get(), r->px.get() + r->at.chroma()}; int ts[4] = {r->at.stride, r->at.stride}; if (!repack(f->data, f->linesize, (AVPixelFormat)f->format, to, ts, r->color.bits > 8 ? AV_PIX_FMT_P010 : AV_PIX_FMT_NV12, f->width, f->height, r->color)) return nullptr;
    if (f->chroma_location == AVCHROMA_LOC_CENTER) r->chromaShift[0] = 0; else if (f->chroma_location == AVCHROMA_LOC_TOPLEFT) r->chromaShift[1] = 0.25f; return r;
  }

  Analysis analyse(const Frame& fr, float minConf) override {
    auto& f = static_cast<const VulkanFrame&>(fr); std::shared_ptr<Network> det; { std::lock_guard<std::mutex> l(m_); det = det_; } const Letterbox in = Letterbox::of(f.width, f.height); const int W = in.w, H = in.h, gw = W / 16, gh = H / 16; auto q = recorders_.get(); Analysis a;
    VkMat px = q->upload(f.px.get(), f.at.bytes()), img = q->room(W, H, 1), tiny = q->words((size_t)gw * gh); ToPlanar p = viewOf(f.at, f.color, f.chromaShift); p.scale[0] = (float)f.width / in.nw; p.scale[1] = (float)f.height / in.nh; p.size[0] = W; p.size[1] = H; p.from[0] = in.x; p.from[1] = in.y; p.to[0] = in.x + in.nw; p.to[1] = in.y + in.nh; p.pad = 114 / 255.f; p.how |= kBgr; // the detector is fed BGR, as Lada does
    gpu_.toPlanar(q->cmd, {px, px, img}, p, W, H); { const struct { int w, across, down; } s{W, gw, gh}; gpu_.signature(q->cmd, {img, tiny}, s, gw, gh); } const ncnn::Mat sig = q->download(tiny); static const char* const names[3][3] = {{"box3", "class3", "mask3"}, {"box4", "class4", "mask4"}, {"box5", "class5", "mask5"}}; VkMat out[3][3], proto; Planes got[3];
    a.skipped = minConf >= 1; if (!a.skipped) {
      if (!det->run(*q, {{"x", img}}, {{names[0][0], &out[0][0]}, {names[0][1], &out[0][1]}, {names[0][2], &out[0][2]}, {names[1][0], &out[1][0]}, {names[1][1], &out[1][1]}, {names[1][2], &out[1][2]}, {names[2][0], &out[2][0]}, {names[2][1], &out[2][1]}, {names[2][2], &out[2][2]}, {"proto", &proto}})) return a;
      for (int l = 0; l < 3; l++) got[l].m[1] = q->download(out[l][1]);
    }
    if (!q->go()) return a; const int y0 = (in.y + 15) / 16, y1 = (in.y + in.nh) / 16, x0 = (in.x + 15) / 16, x1 = (in.x + in.nw) / 16; for (int y = y0; y < y1; y++) for (int x = x0; x < x1; x++) a.signature.push_back(((const float*)sig.data)[y * gw + x]); if (a.skipped) return a;
    const float t = std::log(minConf / (1 - minConf)); bool any = false; for (int l = 0; l < 3; l++) { auto& g = got[l]; g.w = W >> (3 + l); g.h = H >> (3 + l); g.half = gpu_.half; for (int y = 0; y < g.h && !any; y++) for (int x = 0; x < g.w; x++) if (g.at(64, y, x) > t || g.at(65, y, x) > t) { any = true; break; } }
    if (!any) return a; for (int l = 0; l < 3; l++) for (int k = 0; k < 3; k += 2) got[l].m[k] = q->download(out[l][k]); Maps maps{q->download(proto), W / 4, gpu_.half}; if (q->go()) a.found = decodeDetector(got, maps, minConf, in, f.width, f.height); return a; // the rest is only fetched when there is something
  }

  CapturePtr capture(const Frame& fr, IRect r) override {
    auto& f = static_cast<const VulkanFrame&>(fr); auto c = std::make_shared<VulkanCapture>(); c->roi = r; std::copy(f.chromaShift, f.chromaShift + 2, c->chromaShift); const int longest = std::max(r.w, r.h), k = longest > 2048 ? 4 : longest > 1024 ? 2 : 1; c->scale = 1.f / k; c->at = Layout::of((r.w + k - 1) / k, (r.h + k - 1) / k, f.at.bits); c->px.resize(c->at.bytes());
    for (int plane = 0; plane < 2; plane++) { const size_t so = plane ? f.at.chroma() : 0, to = plane ? c->at.chroma() : 0; const int sw = plane ? f.at.cw() : f.at.w, sh = plane ? f.at.ch() : f.at.h, w = plane ? c->at.cw() : c->at.w, h = plane ? c->at.ch() : c->at.h, x = plane ? r.x / 2 : r.x, y = plane ? r.y / 2 : r.y; if (f.at.bits > 8) cut<uint16_t>(f.px.get() + so, f.at.stride, sw, sh, c->px.data() + to, c->at.stride, w, h, x, y, k, plane + 1); else cut<uint8_t>(f.px.get() + so, f.at.stride, sw, sh, c->px.data() + to, c->at.stride, w, h, x, y, k, plane + 1); }
    return c;
  }

  std::shared_ptr<Chain> makeChain() override { return restorer_->makeChain(); }
  bool restore(Window& w, const std::function<void(int, std::vector<uint8_t>&&)>& out, const std::atomic<bool>& cancel, int) override { return restorer_->restore(w, out, cancel); }

  FramePtr composite(const FramePtr& fp, const std::vector<PatchPtr>& patches, int bits) override {
    auto& f = static_cast<const VulkanFrame&>(*fp); const bool deep = bits > 8, was = f.at.bits > 8; if (patches.empty() && deep == was) return fp; auto o = std::make_shared<VulkanFrame>(f); o->color.bits = deep ? 10 : 8; o->at = Layout::of(f.width, f.height, o->color.bits); o->px = store_->get(o->at.bytes()); if (!o->px) return nullptr;
    if (deep == was) memcpy(o->px.get(), f.px.get(), f.at.bytes());
    else for (int y = 0; y < f.at.h + f.at.ch(); y++) { const uint8_t* s = f.px.get() + (size_t)y * f.at.stride; uint8_t* d = o->px.get() + (size_t)y * o->at.stride; const int n = f.at.cw() * 2; if (deep) for (int x = 0; x < n; x++) ((uint16_t*)d)[x] = (uint16_t)(s[x] << 8); else for (int x = 0; x < n; x++) d[x] = (uint8_t)std::min(255, (((const uint16_t*)s)[x] + 128) >> 8); }
    for (auto& p : patches) for (int plane = 0; plane < 2; plane++) {
      const IRect r = p->rect; const int size = plane ? kModelSize / 2 : kModelSize, step = plane + 1, by = p->bits > 8 ? 2 : 1; const size_t whole = (size_t)kModelSize * kModelSize * by; const uint8_t* b = p->yuv.data(); const uint8_t* src[2] = {plane ? b + whole : b, b + whole + whole / 4};
      const Reach X = reach(r.x, r.w, plane ? o->at.cw() : o->at.w, size, step, plane ? 2 * f.chromaShift[0] : 0), Y = reach(r.y, r.h, plane ? o->at.ch() : o->at.h, size, step, plane ? 2 * f.chromaShift[1] : 0); uint8_t* d = o->px.get() + (plane ? o->at.chroma() : 0);
      if (deep) { if (by > 1) blend((uint16_t*)d, o->at.stride / 2, step, X, Y, (const uint16_t* const*)src, size, p->mask); else blend((uint16_t*)d, o->at.stride / 2, step, X, Y, src, size, p->mask); } else { if (by > 1) blend(d, o->at.stride, step, X, Y, (const uint16_t* const*)src, size, p->mask); else blend(d, o->at.stride, step, X, Y, src, size, p->mask); }
    }
    return o;
  }

  FramePtr blank(const Frame& fr, int w, int h, const ColorInfo& c) override { auto o = std::make_shared<VulkanFrame>(static_cast<const VulkanFrame&>(fr)); o->width = w; o->height = h; o->color = c; o->at = Layout::of(w, h, o->color.bits); o->px = store_->get(o->at.bytes()); return o->px ? o : nullptr; }
  Pixels pixels(const Frame& fr, bool) override { auto& f = static_cast<const VulkanFrame&>(fr); Pixels p; p.hold = f.px; p.data[0] = f.px.get(); p.data[1] = f.px.get() + f.at.chroma(); p.stride[0] = p.stride[1] = f.at.stride; p.width = f.width; p.height = f.height; p.bits = f.color.bits; std::copy(f.chromaShift, f.chromaShift + 2, p.shift); return p; }

  std::unique_ptr<PictureMaker> makePictures(const EnhanceOptions& o, std::string& err) override { if (!enhance_) { err = why_; return nullptr; } if (!enhance_->load(o.upscale, o.between, err)) return nullptr; return makeVulkanMaker(enhance_, o); }
  std::unique_ptr<FinerNet> makeFiner(std::string& err) override { if (!enhance_) { err = why_; return nullptr; } return makeVulkanFiner(enhance_, err); }
  void warm(bool upscale, bool between) override {
    EnhanceOptions o; o.width = 2560; o.height = 1440; o.upscale = upscale; o.between = between; o.rate = 30; std::string err; auto maker = makePictures(o, err); if (!maker) return; EnhancedPtr last; for (int i = 0; i < 2; i++) { auto e = maker->prepare(grey(1280, 720)); if (!e) return; if (between && last) maker->between(*last, *e, 0.5f); else maker->finish(*e); last = e; }
  }

  AVFrame* toEncoder(const Frame& fr, const AVCodecContext* c) override {
    auto& f = static_cast<const VulkanFrame&>(fr); AVFrame* a = av_frame_alloc(); a->format = c->pix_fmt; a->width = f.width; a->height = f.height; a->color_range = c->color_range; a->colorspace = c->colorspace; a->color_primaries = c->color_primaries; a->color_trc = c->color_trc; a->chroma_location = c->chroma_sample_location; a->sample_aspect_ratio = c->sample_aspect_ratio; const AVPixelFormat have = f.at.bits > 8 ? AV_PIX_FMT_P010 : AV_PIX_FMT_NV12; uint8_t* px[4] = {f.px.get(), f.px.get() + f.at.chroma()}; int ls[4] = {f.at.stride, f.at.stride};
    if (c->pix_fmt == have) { a->buf[0] = av_buffer_create(px[0], f.at.bytes(), [](void* o, uint8_t*) { delete (std::shared_ptr<uint8_t>*)o; }, new std::shared_ptr<uint8_t>(f.px), AV_BUFFER_FLAG_READONLY); a->data[0] = px[0]; a->data[1] = px[1]; a->linesize[0] = a->linesize[1] = f.at.stride; }
    else if (av_frame_get_buffer(a, 0) >= 0) repack(px, ls, have, a->data, a->linesize, c->pix_fmt, f.width, f.height, f.color); return a;
  }
  /// Whether an encoder of the graphics chip is there and works. Tried once.
  bool works(const Maker& m, int bits) { std::lock_guard<std::mutex> l(tryM_); auto k = std::pair(std::string(m.name), bits); auto it = tried_.find(k); if (it == tried_.end()) it = tried_.emplace(k, avcodec_find_encoder_by_name(m.name) && proven(m, bits)).first; return it->second; }
  bool encodes(const std::string& codec, int bits) override { return std::any_of(std::begin(kMakers), std::end(kMakers), [&](auto& m) { return m.chip && codec == m.codec && works(m, bits); }); }
  const AVCodec* setupEncoder(AVCodecContext*& c, const std::string& codec, int bits, double quality, bool live, int n) override {
    for (auto& m : kMakers) { if (codec != m.codec) continue; if (m.chip && !works(m, bits)) continue; if (const AVCodec* k = avcodec_find_encoder_by_name(m.name); k && n-- == 0) return prepare(m, c, bits, quality, live); } return nullptr;
  }
  void trim() override { recorders_.trim(); if (enhance_) enhance_->recorders.trim(); if (restorer_) restorer_->trim(); store_->trim(); }
  Restorer& restorer() { return *restorer_; }

 private:
  BackendOptions opt_; Gpu gpu_; std::string why_; Recorders recorders_; std::shared_ptr<Store> store_; std::unique_ptr<Restorer> restorer_; std::shared_ptr<EnhanceModels> enhance_; std::mutex m_, tryM_; std::shared_ptr<Network> det_; std::map<std::pair<std::string, int>, bool> tried_;
  std::string models() const { return opt_.resources + "/models"; }
  FramePtr grey(int w, int h) { auto f = std::make_shared<VulkanFrame>(); f->width = w; f->height = h; f->at = Layout::of(w, h, 8); f->px = store_->get(f->at.bytes()); memset(f->px.get(), 128, f->at.bytes()); return f; }
  /// The first use of everything takes several times as long as the second, so let it not be the person's first video. And what it gives is known,
  /// as there are drivers that calculate wrongly: the mosaic has to be found in its place, and the waves behind it have to come back.
  bool right() {
    const IRect at{440, 220, 240, 240}, crop{400, 180, 320, 320}; Window w; w.count = 5; std::vector<uint8_t> made; Analysis a; constexpr int S = kModelSize; const double k = (double)crop.w / S; double off[2] = {99, 99};
    for (int i = 0; i < 5; i++) { auto f = Waves::picture(1280, 720, 3 * i, at); if (!i) a = analyse(*f, 0.5f); WindowFrame q; q.index = i; q.crop = crop; q.cap = capture(*f, crop); w.frames.push_back(std::move(q)); }
    if (restorer_->restore(w, [&](int i, std::vector<uint8_t>&& v) { if (i == 3) made = std::move(v); }, std::atomic<bool>{false}) && !made.empty()) for (int part = 0; part < 3; part++) {
      const int n = part ? S / 2 : S, s = S / n; const uint8_t* p = made.data() + (part ? S * S + (part - 1) * n * n : 0); double sum = 0; for (int y = 0; y < n; y++) for (int x = 0; x < n; x++) sum += std::fabs(p[y * n + x] - Waves::at(part, crop.x + (x + 0.5) * s * k - 0.5 - 3 * 3, crop.y + (y + 0.5) * s * k - 0.5)); off[part > 0] = part == 2 ? std::max(off[1], sum / n / n) : sum / n / n;
    }
    const bool found = a.found.size() == 1 && a.found[0].cls == 0 && std::fabs(a.found[0].box.l - at.x) + std::fabs(a.found[0].box.t - at.y) + std::fabs(a.found[0].box.r - at.x - at.w) + std::fabs(a.found[0].box.b - at.y - at.h) < 40, good = found && off[0] < 8 && off[1] < 8;
    logf("known picture: %s, %.1f and %.1f off%s", found ? "found" : "not found", off[0], off[1], good ? "" : ", which is wrong"); return good;
  }
  /// Part of a plane, each number the mean of k x k; beyond the picture its edge goes on.
  template <class T> static void cut(const uint8_t* src, int ss, int sw, int sh, uint8_t* dst, int ds, int w, int h, int x0, int y0, int k, int parts) {
    for (int y = 0; y < h; y++) {
      T* d = (T*)(dst + (size_t)y * ds); auto row = [&](int i) { return (const T*)(src + (size_t)clampv(y0 + y * k + i, 0, sh - 1) * ss); };
      if (k == 1) { const T* s = row(0); const int n = clampv(sw - x0, 0, w); memcpy(d, s + (size_t)x0 * parts, (size_t)n * parts * sizeof(T)); for (int x = n; x < w; x++) for (int c = 0; c < parts; c++) d[x * parts + c] = s[(sw - 1) * parts + c]; continue; }
      for (int x = 0; x < w; x++) for (int c = 0; c < parts; c++) { uint32_t sum = 0; for (int i = 0; i < k; i++) { const T* s = row(i); for (int j = 0; j < k; j++) sum += s[std::min(x0 + x * k + j, sw - 1) * parts + c]; } d[x * parts + c] = (T)((sum + k * k / 2) / (k * k)); }
    }
  }
};

std::unique_ptr<Backend> makeBackend(const BackendOptions& o) { return std::make_unique<VulkanBackend>(o); }
#ifdef LADA_TEST
Restorer& testRestorer(Backend& b) { return static_cast<VulkanBackend&>(b).restorer(); }
#endif

}  // namespace lp
