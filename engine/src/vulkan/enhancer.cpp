// SPDX-License-Identifier: AGPL-3.0
// Super-resolution and pictures in between on any graphics chip with Vulkan: the same steps as on the Mac (src/apple/enhancer.mm). Large
// pictures are enlarged in tiles, and motion is looked for in a working picture of at most 960x544 (or 544x960), which is then used at full size.
#include "vulkan.h"
#include "kernels.h"

namespace lp {

namespace {
#ifdef __APPLE__
constexpr char kWrong[] = "This Mac's graphics chip calculates wrongly. A newer macOS may help.";
#else
constexpr char kWrong[] = "The driver of this computer's graphics chip calculates wrongly. Installing its newest version usually helps.";
#endif
constexpr double kStuck = 1.5; // seconds: a chip that works on one thing for longer is stuck, says Windows, and starts it again
constexpr int kTileW = 640, kTileH = 360, kEdge = 8, kLooks = 5, kCell[kLooks] = {32, 16, 8, 4, 1}, kLong = 960, kShort = 544;
struct VulkanEnhanced : Enhanced { VkMat px, big /* its brightness enlarged: rows of 16-bit numbers without gaps. Empty: as it was */, rgb, feat; int w = 0, h = 0; /* of the brightness */ bool tall = false; float covers[2] = {0, 0}; };
}  // namespace

class VulkanMaker : public PictureMaker {
 public:
  VulkanMaker(std::shared_ptr<EnhanceModels> m, const EnhanceOptions& o) : m_(std::move(m)), o_(o) {}

  EnhancedPtr prepare(const FramePtr& fp) override {
    auto& f = static_cast<const VulkanFrame&>(*fp); auto q = m_->recorders.get(); auto e = std::make_shared<VulkanEnhanced>(); e->frame = fp; e->w = f.width; e->h = f.height; e->px = q->upload(f.px.get(), f.at.bytes()); ncnn::Mat sig; int across = 0, down = 0;
    const float times = o_.upscale ? std::min((float)o_.width / f.width, (float)o_.height / f.height) : 1; const int passes = times < 1.05f ? 0 : times < 2.8f ? 1 : 2;
    if (o_.between) {
      e->tall = f.height > f.width; const int W = e->tall ? kShort : kLong, H = e->tall ? kLong : kShort; const float s = std::max({(float)f.width / W, (float)f.height / H, 1.f}); e->covers[0] = f.width / s; e->covers[1] = f.height / s; e->rgb = q->room(W, H, 1);
      ToPlanar p = viewOf(f.at, f.color, f.chromaShift); p.scale[0] = p.scale[1] = s; p.size[0] = p.to[0] = W; p.size[1] = p.to[1] = H; if (s > 2.1f) p.how |= kStrong; m_->gpu.toPlanar(q->cmd, {e->px, e->px, e->rgb}, p, W, H);
      if (!m_->head.run(*q, {{"x", e->rgb}}, {{"y", &e->feat}})) return nullptr; across = (int)e->covers[0] / 16; down = (int)e->covers[1] / 16;
      if (across && down) { VkMat t = q->words((size_t)across * down); const struct { int w, across, down; } p{W, across, down}; m_->gpu.signature(q->cmd, {e->rgb, t}, p, across, down); sig = q->download(t); }
    }
    for (int i = 0; i < passes; i++) if (!enlarge(*q, f, *e)) return nullptr;
    if (!q->go()) return nullptr; if (!sig.empty()) e->signature.assign((const float*)sig.data, (const float*)sig.data + (size_t)across * down); return e;
  }

  FramePtr finish(const Enhanced& ea) override {
    auto& a = static_cast<const VulkanEnhanced&>(ea); auto& f = static_cast<const VulkanFrame&>(*a.frame); if (a.big.empty() && f.width == o_.width && f.height == o_.height) return a.frame;
    auto q = m_->recorders.get(); return draw(*q, a, a, nullptr, nullptr);
  }

  FramePtr between(const Enhanced& ea, const Enhanced& eb, float t) override {
    auto &a = static_cast<const VulkanEnhanced&>(ea), &b = static_cast<const VulkanEnhanced&>(eb); if (a.rgb.empty() || b.rgb.empty() || a.tall != b.tall) return finish(t < 0.5f ? ea : eb);
    auto q = m_->recorders.get(); const int W = a.rgb.w, H = a.rgb.h; VkMat flow[2] = {q->room(W, H, 1), q->room(W, H, 1)}, blend = q->words((size_t)W * H), seen;
    for (int i = 0; i <= kLooks; i++) {
      const bool last = i == kLooks; const VkMat& now = flow[(i + 1) % 2]; const int before = i ? kCell[i - 1] : 0, cw = i ? W / before : 0, ch = i ? H / before : 0;
      if (i) { const struct { int W, H, cw, ch, pw, step, last; float k; } p{W, H, cw, ch, seen.w, (int)seen.cstep, last, (float)before}; m_->motionAdd(q->cmd, {seen, flow[i % 2], now, blend}, p, W, H); } // what the look before found
      if (last) break;
      const int k = kCell[i], w = W / k, h = H / k; VkMat in = q->room(w, h, i ? 7 : 4);
      if (i) { const struct { int W, H, w, h, to, cw, ch, pw, step; float k, before, t; } p{W, H, w, h, (int)in.cstep, cw, ch, seen.w, (int)seen.cstep, (float)k, (float)before, t}; m_->motionNext(q->cmd, {a.rgb, b.rgb, a.feat, b.feat, now, seen, in}, p, w, h); }
      else { const struct { int W, H, w, h, step; float k, t; } p{W, H, w, h, (int)in.cstep, (float)k, t}; m_->motionFirst(q->cmd, {a.rgb, b.rgb, a.feat, b.feat, in}, p, w, h); }
      VkMat out; if (!m_->look[i].run(*q, {{"x", in}}, {{"y", &out}})) return nullptr; seen = out;
    }
    return draw(*q, a, b, &flow[(kLooks + 1) % 2], &blend);
  }

 private:
  std::shared_ptr<EnhanceModels> m_; EnhanceOptions o_;

  /// The brightness at twice the size.
  bool enlarge(Recorder& q, const VulkanFrame& f, VulkanEnhanced& e) {
    const int W = e.w, H = e.h, w = kTileW + 2 * kEdge, h = kTileH + 2 * kEdge; const Network& net = m_->up[(double)W * H * o_.rate < m_->pixels * 0.25]; /* the better one takes nearly twice as long */ ToPlanar p = viewOf(f.at, f.color, f.chromaShift);
    const VkMat y = e.big.empty() ? e.px : e.big; if (!e.big.empty()) { p.how |= kDeepLuma; p.stride = W * 2; p.luma[0] = W; p.luma[1] = H; for (float& m : p.chromaMul) m *= (float)f.width / W; } p.size[0] = p.to[0] = w; p.size[1] = p.to[1] = h; VkMat big = q.words((size_t)W * 2 * H); // two numbers in each word, twice as many both ways
    const float kr = 0.2126f, kb = 0.0722f, kg = 1 - kr - kb; const bool hd = f.color.matrix == 709; // the networks give the brightness as BT.709 counts it
    struct { float c[4], mul[2], add[2], r2, r3; int across, fromx, fromy, tox, toy, w, h, how, cstride, chroma, cw, ch, row; } t{{1 / p.range[0], -p.range[1] / p.range[0], hd ? 0 : kg * p.coef[1] - kb * p.coef[3], hd ? 0 : kg * p.coef[2] - kr * p.coef[0]}, {p.chromaMul[0], p.chromaMul[1]}, {p.chromaAdd[0], p.chromaAdd[1]}, p.range[2], p.range[3], w, kEdge, kEdge, 0, 0, 0, 0, p.how, p.cstride, p.chroma, p.half[0], p.half[1], W};
    for (int ty = 0; ty < H; ty += kTileH) for (int tx = 0; tx < W; tx += kTileW) {
      VkMat in = q.room(w, h, 1), out; p.offset[0] = (float)(tx - kEdge); p.offset[1] = (float)(ty - kEdge); m_->gpu.toPlanar(q.cmd, {y, e.px, in}, p, w, h); if (!net.run(q, {{"x", in}}, {{"y", &out}})) return false;
      t.tox = tx; t.toy = ty; t.w = std::min(kTileW, W - tx); t.h = std::min(kTileH, H - ty); m_->placeTile(q.cmd, {out, e.px, big}, t, t.w, t.h);
    }
    e.big = big; e.w = W * 2; e.h = H * 2; return true;
  }

  FramePtr draw(Recorder& q, const VulkanEnhanced& a, const VulkanEnhanced& b, const VkMat* flow, const VkMat* blend) {
    auto& fa = static_cast<const VulkanFrame&>(*a.frame); auto o = std::make_shared<VulkanFrame>(fa); o->width = o_.width; o->height = o_.height; o->at = Layout::of(o_.width, o_.height, fa.at.bits); o->px.reset(); VkMat px = q.words(o->at.bytes() / 4);
    for (int plane = 0; plane < 2; plane++) {
      const bool big = !plane && !a.big.empty(); struct { float step[2], first[2], shift[2], covers[2]; int W, H, between, plane, iw, ih, deep, istride, iat, ow, oh, odeep, ostride, oat; } p{};
      for (int i = 0; i < 2; i++) { p.step[i] = (plane ? 2.f : 1.f) / (i ? o->height : o->width); p.first[i] = plane ? 0.5f - fa.chromaShift[i] : 0.5f; if (plane) p.shift[i] = fa.chromaShift[i] / (i ? fa.at.ch() : fa.at.cw()); p.covers[i] = a.covers[i]; }
      p.between = flow != nullptr; if (flow) { p.W = flow->w; p.H = flow->h; } p.plane = plane; p.iw = plane ? fa.at.cw() : a.w; p.ih = plane ? fa.at.ch() : a.h; p.deep = big || fa.at.bits > 8; p.istride = big ? a.w * 2 : fa.at.stride; p.iat = plane ? (int)fa.at.chroma() : 0;
      p.ow = plane ? o->at.cw() : o->at.w; p.oh = plane ? o->at.ch() : o->at.h; p.odeep = o->at.bits > 8; p.ostride = o->at.stride; p.oat = plane ? (int)o->at.chroma() : 0;
      const int per = 4 >> (plane + p.odeep); m_->finish(q.cmd, {big ? a.big : a.px, big ? b.big : b.px, flow ? *flow : a.px, blend ? *blend : a.px, px}, p, (p.ow + per - 1) / per, p.oh);
    }
    ncnn::Mat m = q.download(px); if (!q.go()) return nullptr; o->px = std::shared_ptr<uint8_t>((uint8_t*)m.data, [m](uint8_t*) {}); return o;
  }
};

/// Do known pictures come out as they should? Waves twice as large, and half way between two pictures of them.
bool EnhanceModels::right(bool upscale, bool between) {
  constexpr int W = 960, H = 544, move = 8; const int k = upscale ? 2 : 1; EnhanceOptions o; o.width = W * k; o.height = H * k; o.upscale = upscale; o.between = between; VulkanMaker maker(std::shared_ptr<EnhanceModels>(this, [](EnhanceModels*) {}), o);
  const auto a = maker.prepare(Waves::picture(W, H, 0)), b = between ? maker.prepare(Waves::picture(W, H, move)) : nullptr; const FramePtr made = !a || (between && !b) ? nullptr : between ? maker.between(*a, *b, 0.5f) : maker.finish(*a); double off[2] = {99, 99};
  if (made) { auto& f = static_cast<const VulkanFrame&>(*made); for (int part = 0; part < 3; part++) {
    const int w = part ? f.at.cw() : f.width, h = part ? f.at.ch() : f.height; double sum = 0; int n = 0; for (int y = 32; y < h - 32; y += 3) for (int x = 32; x < w - 32; x += 3) { const uint8_t* p = f.px.get() + (part ? f.at.chroma() + (size_t)y * f.at.stride + 2 * x + part - 1 : (size_t)y * f.at.stride + x); sum += std::fabs(*p - Waves::at(part, (part ? 2 * x + 0.5 : x + 0.5) / k - 0.5 - (between ? move / 2. : 0), (part ? 2 * y + 1 : y + 0.5) / k - 0.5)); n++; } off[part > 0] = part == 2 ? std::max(off[1], sum / n) : sum / n; } }
  const bool good = off[0] < 4 && off[1] < 4; logf("known picture%s%s: %.1f and %.1f off%s", upscale ? ", larger" : "", between ? ", in between" : "", off[0], off[1], good ? "" : ", which is wrong"); return good;
}

bool EnhanceModels::load(bool upscale, bool between, std::string& err) {
  std::lock_guard<std::mutex> l(m_); if (!wrong_.empty()) { err = wrong_; return false; } if ((up_ || !upscale) && (motion_ || !between)) return true; auto get = [&](Network& n, const std::string& f) { return n.load(gpu, dir_ + "/" + f + ".param", dir_ + "/" + f + ".bin", err); };
  if (!up_ && !motion_ && (!finish.make(gpu, kFinish) || !placeTile.make(gpu, kPlaceTile) || !motionFirst.make(gpu, kMotionFirst) || !motionAdd.make(gpu, kMotionAdd) || !motionNext.make(gpu, kMotionNext))) { err = "The graphics chip does not take Beryl's programs."; return false; }
  if (upscale && !up_) {
    if (!get(up[0], "up_small") || !get(up[1], "up_medium")) return false; auto q = recorders.get(); VkMat x = q->room(kTileW + 2 * kEdge, kTileH + 2 * kEdge, 1), y; double best = 1e9; // how fast is this chip?
    for (int i = 0; i < 4; i++) { const double t = now(); if (!up[1].run(*q, {{"x", x}}, {{"y", &y}}) || !q->go()) { err = "The graphics chip did not answer."; return false; } best = std::min(best, now() - t); } pixels = kTileW * kTileH / best;
  }
  if (between && !motion_) { if (!get(head, "motion_head")) return false; for (int i = 0; i < kLooks; i++) if (!get(look[i], "motion_" + std::to_string(i))) return false; }
  if (!right(upscale, between)) { err = wrong_ = kWrong; return false; } up_ |= upscale; motion_ |= between; return true;
}

std::unique_ptr<PictureMaker> makeVulkanMaker(std::shared_ptr<EnhanceModels> m, const EnhanceOptions& o) { return std::make_unique<VulkanMaker>(std::move(m), o); }

// ---- fine lines ---------------------------------------------------------------------------------------------------------------

bool EnhanceModels::redraw(int w, int h, const float* x, float* y) {
  auto q = recorders.get(); const size_t n = (size_t)w * h; ncnn::Mat in; in.create(w, h, 1, gpu.half ? 8u : 16u, 4); if (in.empty()) return false; auto* s = (unsigned short*)in.data; auto* f = (float*)in.data;
  for (size_t i = 0; i < n; i++) for (size_t c = 0; c < 4; c++) { const float v = c < 3 ? x[c * n + i] : 0; if (gpu.half) s[4 * i + c] = ncnn::float32_to_float16(v); else f[4 * i + c] = v; }
  VkMat out; if (!finer.run(*q, {{"x", q->upload(in)}}, {{"y", &out}})) return false; const ncnn::Mat got = q->download(out); if (!q->go() || got.empty()) return false; const auto* t = (const unsigned short*)got.data; const auto* g = (const float*)got.data;
  for (size_t i = 0; i < n; i++) for (size_t c = 0; c < 3; c++) y[c * n + i] = gpu.half ? ncnn::float16_to_float32(t[4 * i + c]) : g[4 * i + c]; return true;
}

/// Loads it, and tries it: how fast is this chip, and does the noise go from a known picture?
bool EnhanceModels::loadFiner(std::string& err) {
  std::lock_guard<std::mutex> l(m_); if (lines > 0) return true; if (!wrongLines_.empty()) { err = wrongLines_; return false; } if (!finer.load(gpu, dir_ + "/finer.param", dir_ + "/finer.bin", err)) return false;
  constexpr int W = 336, H = 256; constexpr size_t n = (size_t)W * H; std::vector<float> clean(3 * n), x(3 * n), y(3 * n); uint32_t seed = 1; double best = 1e9, off[2] = {0, 0};
  for (size_t i = 0; i < 3 * n; i++) { const auto at = (int)(i % n); clean[i] = (float)(Waves::at((int)(i / n), at % W, at / W) / 255); seed = seed * 1664525 + 1013904223; x[i] = clean[i] + (float)((int)((seed >> 16) % 25) - 12) / 255; }
  for (int i = 0; i < 3; i++) { const double t = now(); if (!redraw(W, H, x.data(), y.data())) { err = wrongLines_ = "The graphics chip did not answer."; return false; } best = std::min(best, now() - t); if (i && best > kStuck) break; }
  for (size_t i = 0; i < 3 * n; i++) { off[0] += std::fabs(x[i] - clean[i]) * 255 / (3 * n); off[1] += std::fabs(y[i] - clean[i]) * 255 / (3 * n); } const bool good = off[1] < off[0] / 3; logf("known picture, noise: %.1f before and %.1f after%s; %.0f ms", off[0], off[1], good ? "" : ", which is wrong", best * 1000);
  if (!good) err = wrongLines_ = kWrong; else if (best > kStuck) err = wrongLines_ = "This computer's graphics chip is too slow for it."; if (!wrongLines_.empty()) return false; lines = n / best; return true;
}

class VulkanFiner : public FinerNet {
 public:
  explicit VulkanFiner(std::shared_ptr<EnhanceModels> m) : m_(std::move(m)) {}
  bool run(int w, int h, const float* x, float* y) override { return m_->redraw(w, h, x, y); }
  double speed() const override { return m_->lines; }
 private:
  std::shared_ptr<EnhanceModels> m_;
};
std::unique_ptr<FinerNet> makeVulkanFiner(std::shared_ptr<EnhanceModels> m, std::string& err) { if (!m->loadFiner(err)) return nullptr; return std::make_unique<VulkanFiner>(std::move(m)); }

}  // namespace lp
