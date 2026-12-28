// SPDX-License-Identifier: AGPL-3.0
// Super-resolution and pictures in between on Apple silicon: the networks run on the Neural Engine, everything that shifts,
// blends or resizes pictures on the GPU. Sizes never change what the networks see: large pictures are enlarged in tiles, and
// motion is looked for in a working picture of at most 960x544 (or 544x960), which is then used at full size.
#include "apple.h"
#include <algorithm>

namespace lp {

namespace {
constexpr int kTileW = 640, kTileH = 360, kEdge = 8, kLooks = 5, kCell[kLooks] = {32, 16, 8, 4, 1}, kLong = 960, kShort = 544;
struct AppleEnhanced : Enhanced { id<MTLTexture> y = nil /* brightness, enlarged or as it was */, rgb = nil, feat = nil; bool tall = false; simd_float2 covers{}; std::vector<std::shared_ptr<void>> keep; };
// as in gpu.metal
struct Tile { simd_uint2 size, from, to, count; simd_float4 colour; simd_float2 chromaMul, chromaAdd, chroma; };
struct Motion { simd_uint2 size, prev, cells; float k, kPrev, t; uint32_t last; };
struct Finish { simd_float2 step, first, shift, covers, work; float levels; uint32_t between; };

ToPlanar viewOf(id<MTLTexture> y, id<MTLTexture> c, const ColorInfo& ci, const float* shift) {
  ToPlanar p{}; setColour(p, ci); const float lw = y.width, lh = y.height, cw = c.width, ch = c.height, rx = cw / lw, ry = ch / lh; p.scale = {1, 1}; p.lumaInv = {1 / lw, 1 / lh}; p.chromaMul = {rx / cw, ry / ch}; p.chromaAdd = {rx < 1 ? shift[0] / cw : 0, ry < 1 ? shift[1] / ch : 0}; return p;
}
}  // namespace

bool EnhanceModels::load(bool upscale, bool between, std::string& err) {
  std::lock_guard<std::mutex> l(m_); struct Item { Model* m; std::string file; const char* fn; }; std::vector<Item> items; static const char* const fn[2] = {"s960x544", "s544x960"};
  if (upscale && !up_) { items.push_back({&up[0], "up_small", nullptr}); items.push_back({&up[1], "up_medium", nullptr}); }
  if (between && !motion_) for (int t = 0; t < 2; t++) { items.push_back({&head[t], "motion_head", fn[t]}); for (int i = 0; i < kLooks; i++) items.push_back({&look[t][i].m, "motion_" + std::to_string(i), fn[t]}); }
  std::vector<std::thread> th; std::mutex m; bool ok = true; for (auto& it : items) th.emplace_back([&, it] { @autoreleasepool { std::string e; if (!it.m->load(dir_ + "/" + it.file + ".mlmodelc", MLComputeUnitsCPUAndNeuralEngine, it.fn, e)) { std::lock_guard<std::mutex> k(m); ok = false; err = e; } } }); for (auto& t : th) t.join(); if (!ok) return false;
  if (between && !motion_) for (auto& t : look) for (auto& k : t) { NSArray<NSNumber*>* s = k.m.m.modelDescription.outputDescriptionsByName[@"y"].multiArrayConstraint.shape; k.c = s[1].intValue; k.h = s[2].intValue; k.w = s[3].intValue; }
  up_ = up_ || upscale; motion_ = motion_ || between; return true;
}

const Model* EnhanceModels::finer(int w, int h, std::string& err) {
  std::lock_guard<std::mutex> l(m_); Model& m = finer_[{w, h}]; if (m.m) return &m; const std::string fn = "s" + std::to_string(w) + "x" + std::to_string(h); @autoreleasepool { return m.load(dir_ + "/finer.mlmodelc", MLComputeUnitsCPUAndNeuralEngine, fn.c_str(), err) ? &m : nullptr; }
}

class AppleFiner : public FinerNet {
 public:
  AppleFiner(Gpu& g, std::shared_ptr<EnhanceModels> m) : g_(g), m_(std::move(m)) {}
  bool run(int w, int h, const float* x, float* y) override {
    @autoreleasepool {
      std::string err; const Model* m = m_->finer(w, h, err); if (!m) { logf("%s", err.c_str()); return false; } const BufPtr in = g_.bufs->get(3, h, w), out = g_.bufs->get(3, h, w);
      for (int r = 0; r < 3 * h; r++) { __fp16* d = in->ptr + (size_t)r * in->stride; const float* s = x + (size_t)r * w; for (int i = 0; i < w; i++) d[i] = (__fp16)s[i]; } if (!m->run(@{@"x": in->arr}, @{@"y": out->arr})) return false;
      for (int r = 0; r < 3 * h; r++) { const __fp16* s = out->ptr + (size_t)r * out->stride; float* d = y + (size_t)r * w; for (int i = 0; i < w; i++) d[i] = s[i]; } return true;
    }
  }
  double speed() const override { return 2.5e6; } // the Neural Engine of the first of these computers; later ones do up to twice that
 private:
  Gpu& g_; std::shared_ptr<EnhanceModels> m_;
};
std::unique_ptr<FinerNet> makeAppleFiner(Gpu& g, std::shared_ptr<EnhanceModels> m) { return std::make_unique<AppleFiner>(g, std::move(m)); }

class AppleMaker : public PictureMaker {
 public:
  AppleMaker(Gpu& g, std::shared_ptr<EnhanceModels> m, const EnhanceOptions& o, Blank blank) : g_(g), m_(std::move(m)), o_(o), blank_(std::move(blank)), q_([g.dev newCommandQueue]) {}

  EnhancedPtr prepare(const FramePtr& fp) override {
    @autoreleasepool {
      auto& f = static_cast<const AppleFrame&>(*fp); auto e = std::make_shared<AppleEnhanced>(); e->frame = fp; e->y = f.y; auto& pool = *g_.bufs; BufPtr rgb, feat; std::vector<Piece> ps;
      const float times = o_.upscale ? std::min((float)o_.width / f.width, (float)o_.height / f.height) : 1; const int passes = times < 1.05f ? 0 : times < 2.8f ? 1 : 2; const bool tall = f.height > f.width; const int W = tall ? kShort : kLong, H = tall ? kLong : kShort;
      id<MTLCommandBuffer> c = [q_ commandBuffer]; id<MTLComputeCommandEncoder> k = [c computeCommandEncoder];
      if (o_.between) {
        const float s = std::max({(float)f.width / W, (float)f.height / H, 1.f}); e->tall = tall; e->covers = {f.width / s, f.height / s}; rgb = pool.get(3, H, W); e->keep.push_back(g_.textures->get(MTLPixelFormatRGBA16Float, W, H, false, e->rgb)); ToPlanar p = viewOf(f.y, f.c, f.color, f.chromaShift); p.scale = {s, s}; p.size = {(uint32_t)rgb->stride, (uint32_t)H};
        [k setComputePipelineState:g_.workPicture]; [k setTexture:f.y atIndex:0]; [k setTexture:f.c atIndex:1]; [k setTexture:e->rgb atIndex:2]; [k setBytes:&p length:sizeof p atIndex:0]; [k setBuffer:rgb->mtl offset:0 atIndex:1]; run(k, W, H);
      }
      if (passes) cut(k, f, e->y, ps);
      [k endEncoding]; [c commit]; [c waitUntilCompleted];
      if (o_.between) { feat = pool.get(4, H, W); if (!m_->head[tall].run(@{@"x": rgb->arr}, @{@"y": feat->arr})) return nullptr; e->signature = tiny(*rgb, (int)e->covers.x, (int)e->covers.y); e->keep.push_back(g_.textures->get(MTLPixelFormatRGBA16Float, W, H, false, e->feat)); }
      for (int pass = 0; pass < std::max(1, passes); pass++) {
        if (pass) { c = [q_ commandBuffer]; k = [c computeCommandEncoder]; cut(k, f, e->y, ps); [k endEncoding]; [c commit]; [c waitUntilCompleted]; }
        const Model& net = m_->up[(double)e->y.width * e->y.height * o_.rate < 30e6]; /* the better one takes nearly twice as long */ for (auto& p : ps) if (!net.run(@{@"x": p.in->arr}, @{@"y": p.out->arr})) return nullptr;
        c = [q_ commandBuffer]; k = [c computeCommandEncoder];
        if (feat && !pass) { simd_uint2 z = {(uint32_t)feat->stride, (uint32_t)H}; [k setComputePipelineState:g_.planes4]; [k setBuffer:feat->mtl offset:0 atIndex:0]; [k setBytes:&z length:sizeof z atIndex:1]; [k setTexture:e->feat atIndex:0]; run(k, W, H); }
        if (passes) { id<MTLTexture> big; e->keep.push_back(g_.textures->get(MTLPixelFormatR16Unorm, (int)e->y.width * 2, (int)e->y.height * 2, false, big)); place(k, f, e->y, big, ps); e->y = big; }
        [k endEncoding]; [c commit]; [c waitUntilCompleted]; ps.clear();
      }
      return e;
    }
  }

  FramePtr finish(const Enhanced& ea) override {
    @autoreleasepool {
      auto& a = static_cast<const AppleEnhanced&>(ea); auto& f = static_cast<const AppleFrame&>(*a.frame); if (a.y == f.y && f.width == o_.width && f.height == o_.height) return a.frame;
      auto o = blank_(f, o_.width, o_.height, f.color.bits); if (!o) return nullptr; id<MTLCommandBuffer> c = [q_ commandBuffer]; id<MTLComputeCommandEncoder> k = [c computeCommandEncoder]; draw(k, a, a, nil, nil, *o); [k endEncoding]; [c commit]; [c waitUntilCompleted]; return o;
    }
  }

  FramePtr between(const Enhanced& ea, const Enhanced& eb, float t) override {
    @autoreleasepool {
      auto &a = static_cast<const AppleEnhanced&>(ea), &b = static_cast<const AppleEnhanced&>(eb); auto& f = static_cast<const AppleFrame&>(*a.frame); if (!a.rgb || !b.rgb || a.tall != b.tall) return finish(t < 0.5f ? ea : eb);
      const int W = (int)a.rgb.width, H = (int)a.rgb.height; auto& pool = *g_.bufs; id<MTLTexture> flow[2], mask; std::shared_ptr<void> keep[3] = {g_.textures->get(MTLPixelFormatRGBA16Float, W, H, false, flow[0]), g_.textures->get(MTLPixelFormatRGBA16Float, W, H, false, flow[1]), g_.textures->get(MTLPixelFormatR16Float, W, H, false, mask)};
      BufPtr seen; auto o = blank_(f, o_.width, o_.height, f.color.bits); if (!o) return nullptr;
      for (int i = 0; i <= kLooks; i++) {
        const bool last = i == kLooks; id<MTLCommandBuffer> c = [q_ commandBuffer]; id<MTLComputeCommandEncoder> k = [c computeCommandEncoder]; Motion m{}; m.t = t; BufPtr in;
        if (i) { // what the look before found
          m.prev = {(uint32_t)seen->stride, (uint32_t)seen->h}; m.cells = {(uint32_t)(W / kCell[i - 1]), (uint32_t)(H / kCell[i - 1])}; m.kPrev = kCell[i - 1]; m.last = last;
          [k setComputePipelineState:g_.motionAdd]; [k setBuffer:seen->mtl offset:0 atIndex:0]; [k setBytes:&m length:sizeof m atIndex:1]; [k setTexture:flow[i % 2] atIndex:0]; [k setTexture:flow[(i + 1) % 2] atIndex:1]; [k setTexture:mask atIndex:2]; run(k, W, H);
        }
        id<MTLTexture> now = flow[(i + 1) % 2];
        if (last) draw(k, a, b, now, mask, *o);
        else {
          const int w = W / kCell[i], h = H / kCell[i]; in = pool.get(i ? 28 : 15, h, w); m.size = {(uint32_t)in->stride, (uint32_t)h}; m.k = kCell[i]; id<MTLTexture> tx[] = {a.rgb, b.rgb, a.feat, b.feat, now}; [k setComputePipelineState:i ? g_.motionNext : g_.motionFirst]; for (int j = 0; j < 4 + (i > 0); j++) [k setTexture:tx[j] atIndex:j];
          if (i) { [k setBuffer:seen->mtl offset:0 atIndex:0]; [k setBytes:&m length:sizeof m atIndex:1]; [k setBuffer:in->mtl offset:0 atIndex:2]; } else { [k setBytes:&m length:sizeof m atIndex:0]; [k setBuffer:in->mtl offset:0 atIndex:1]; } run(k, w, h);
        }
        [k endEncoding]; [c commit]; [c waitUntilCompleted]; if (last) break;
        auto& net = m_->look[a.tall][i]; seen = pool.get(net.c, net.h, net.w); if (!net.m.run(@{@"x": in->arr}, @{@"y": seen->arr})) return nullptr;
      }
      return o;
    }
  }

 private:
  struct Piece { BufPtr in, out; int x, y, w, h; };
  Gpu& g_; std::shared_ptr<EnhanceModels> m_; EnhanceOptions o_; Blank blank_; id<MTLCommandQueue> q_;
  static void run(id<MTLComputeCommandEncoder> k, int w, int h) { [k dispatchThreads:MTLSizeMake(w, h, 1) threadsPerThreadgroup:MTLSizeMake(16, 16, 1)]; }

  void cut(id<MTLComputeCommandEncoder> k, const AppleFrame& f, id<MTLTexture> y, std::vector<Piece>& ps) {
    ToPlanar p = viewOf(y, f.c, f.color, f.chromaShift); const int W = (int)y.width, H = (int)y.height, w = kTileW + 2 * kEdge, h = kTileH + 2 * kEdge; [k setComputePipelineState:g_.toPlanar]; [k setTexture:y atIndex:0]; [k setTexture:f.c atIndex:1];
    for (int ty = 0; ty < H; ty += kTileH) for (int tx = 0; tx < W; tx += kTileW) {
      Piece q{g_.bufs->get(3, h, w), g_.bufs->get(4, h, w), tx, ty, std::min(kTileW, W - tx), std::min(kTileH, H - ty)}; p.offset = {(float)(tx - kEdge), (float)(ty - kEdge)}; p.size = {(uint32_t)q.in->stride, (uint32_t)h}; p.hi = {(uint32_t)w, (uint32_t)h};
      [k setBytes:&p length:sizeof p atIndex:0]; [k setBuffer:q.in->mtl offset:0 atIndex:1]; run(k, w, h); ps.push_back(std::move(q));
    }
  }
  void place(id<MTLComputeCommandEncoder> k, const AppleFrame& f, id<MTLTexture> y, id<MTLTexture> big, const std::vector<Piece>& ps) {
    const ToPlanar p = viewOf(y, f.c, f.color, f.chromaShift); Tile t{}; const float kr = 0.2126f, kb = 0.0722f, kg = 1 - kr - kb; const bool hd = f.color.matrix == 709; // the networks give the brightness as BT.709 counts it
    t.colour = {1 / p.range.x, -p.range.y / p.range.x, hd ? 0 : kg * p.coef.y - kb * p.coef.w, hd ? 0 : kg * p.coef.z - kr * p.coef.x}; t.chromaMul = p.chromaMul; t.chromaAdd = p.chromaAdd; t.chroma = {p.range.z, p.range.w}; t.from = {kEdge, kEdge};
    [k setComputePipelineState:g_.placeTile]; [k setTexture:f.c atIndex:0]; [k setTexture:big atIndex:1];
    for (auto& q : ps) { t.size = {(uint32_t)q.out->stride, (uint32_t)q.out->h}; t.to = {(uint32_t)q.x, (uint32_t)q.y}; t.count = {(uint32_t)q.w * 2, (uint32_t)q.h * 2}; [k setBuffer:q.out->mtl offset:0 atIndex:0]; [k setBytes:&t length:sizeof t atIndex:1]; run(k, q.w * 2, q.h * 2); }
  }
  void draw(id<MTLComputeCommandEncoder> k, const AppleEnhanced& a, const AppleEnhanced& b, id<MTLTexture> flow, id<MTLTexture> mask, const AppleFrame& o) {
    auto &fa = static_cast<const AppleFrame&>(*a.frame), &fb = static_cast<const AppleFrame&>(*b.frame); [k setComputePipelineState:g_.finishPlane];
    for (int plane = 0; plane < 2; plane++) {
      id<MTLTexture> d = plane ? o.c : o.y; Finish p{}; p.between = flow != nil; p.levels = o.color.bits > 8 ? 65535 / 64.f : 0; p.step = {(plane ? 2.f : 1.f) / o.width, (plane ? 2.f : 1.f) / o.height}; p.first = {plane ? 0.5f - o.chromaShift[0] : 0.5f, plane ? 0.5f - o.chromaShift[1] : 0.5f};
      if (plane) p.shift = {fa.chromaShift[0] / fa.c.width, fa.chromaShift[1] / fa.c.height}; if (flow) { p.covers = a.covers; p.work = {1.f / a.rgb.width, 1.f / a.rgb.height}; }
      [k setTexture:plane ? fa.c : a.y atIndex:0]; [k setTexture:plane ? fb.c : b.y atIndex:1]; [k setTexture:flow ? flow : d atIndex:2]; [k setTexture:mask ? mask : d atIndex:3]; [k setTexture:d atIndex:4]; [k setBytes:&p length:sizeof p atIndex:0]; run(k, (int)d.width, (int)d.height);
    }
  }
  /// Mean green of 16x16 blocks, from every other row and column.
  static std::vector<float> tiny(const Buf& rgb, int w, int h) {
    std::vector<float> v; v.reserve((size_t)(w / 16) * (h / 16)); const __fp16* g = rgb.ptr + (size_t)rgb.h * rgb.stride;
    for (int y = 0; y + 16 <= h; y += 16) for (int x = 0; x + 16 <= w; x += 16) { float s = 0; for (int j = 1; j < 16; j += 2) { const __fp16* r = g + (size_t)(y + j) * rgb.stride + x; for (int i = 1; i < 16; i += 2) s += r[i]; } v.push_back(s / 64); }
    return v;
  }
};

std::unique_ptr<PictureMaker> makeAppleMaker(Gpu& g, std::shared_ptr<EnhanceModels> m, const EnhanceOptions& o, Blank blank) { return std::make_unique<AppleMaker>(g, std::move(m), o, std::move(blank)); }

}  // namespace lp
