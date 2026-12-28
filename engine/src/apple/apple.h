// SPDX-License-Identifier: AGPL-3.0
// Shared pieces of the Apple backend: memory both the GPU and the Neural Engine can use, Core ML calls, Metal set-up.
#pragma once
#import <CoreML/CoreML.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <simd/simd.h>
#include "../media.h"
#include <array>
#include <deque>

namespace lp {

/// Half-precision tensor (1,c,h,w) that Core ML, the Neural Engine, Metal and the CPU all see without copies.
struct Buf { MLMultiArray* arr = nil; id<MTLBuffer> mtl = nil; __fp16* ptr = nullptr; size_t stride = 0 /* elements per row */; int c = 0, h = 0, w = 0; };
using BufPtr = std::shared_ptr<Buf>;

class BufPool : public std::enable_shared_from_this<BufPool> {
 public:
  explicit BufPool(id<MTLDevice> d) : dev_(d) {}
  ~BufPool() { trim(); }
  BufPtr get(int c, int h, int w);
  void trim() { std::lock_guard<std::mutex> l(m_); for (auto& p : free_) for (Buf* b : p.second) delete b; free_.clear(); }
 private:
  id<MTLDevice> dev_; std::mutex m_; std::map<std::array<int, 3>, std::vector<Buf*>> free_;
};

/// Textures are expensive to create, so captures and patches reuse them.
class TexturePool : public std::enable_shared_from_this<TexturePool> {
 public:
  explicit TexturePool(id<MTLDevice> d) : dev_(d) {}
  std::shared_ptr<void> get(MTLPixelFormat f, int w, int h, bool shared, id<MTLTexture> __strong& out);
  void trim() { std::lock_guard<std::mutex> l(m_); free_.clear(); }
 private:
  id<MTLDevice> dev_; std::mutex m_; std::map<std::array<int, 4>, std::vector<id<MTLTexture>>> free_;
};

struct AppleFrame : Frame { CVPixelBufferRef pb = nullptr; id<MTLTexture> y = nil, c = nil; float chromaShift[2] = {0.25f, 0}; ~AppleFrame() override { if (pb) CVPixelBufferRelease(pb); } };
struct AppleCapture : Capture { id<MTLTexture> y = nil, c = nil; std::shared_ptr<void> keepY, keepC; float scale = 1; int texW = 0, texH = 0; uint64_t ticket = 0; float chromaShift[2] = {0.25f, 0}; };

/// Mirrors `ToPlanar` in gpu.metal.
struct ToPlanar { simd_float2 scale, offset, lumaInv, chromaMul, chromaAdd; simd_float4 coef, range; simd_uint2 size, lo, hi; float pad; uint32_t bgr; };
void setColour(ToPlanar& p, const ColorInfo& c);

std::unique_ptr<PacketDecoder> makeVtDecoder(Backend& be, const AVStream* s);
void wakeVideoToolbox(Backend& be);

struct Gpu {
  id<MTLDevice> dev; id<MTLLibrary> lib; id<MTLSharedEvent> captured; // captures are ready once this reaches their ticket
  id<MTLComputePipelineState> toPlanar, signature, interleave, warp, compose, dcn, shrink, workPicture, planes4, placeTile, motionFirst, motionAdd, motionNext, finishPlane;
  std::shared_ptr<BufPool> bufs; std::shared_ptr<TexturePool> textures;
  bool load(const std::string& metallib, std::string& err);
};

struct Model { MLModel* m = nil; bool load(const std::string& path, MLComputeUnits units, const char* function, std::string& err); bool run(NSDictionary* in, NSDictionary* out) const; };

/// A few hands for work that a lane would otherwise wait for. What they have no room for the lane does itself.
class Helper {
 public:
  explicit Helper(int hands) { for (int i = 0; i < hands; i++) threads_.emplace_back([this] { work(); }); }
  ~Helper() { { std::lock_guard<std::mutex> l(m_); stop_ = true; } cv_.notify_all(); for (auto& t : threads_) t.join(); }
  bool offer(std::function<void()> f) { { std::lock_guard<std::mutex> l(m_); if (busy_ >= (int)threads_.size()) return false; busy_++; jobs_.push_back(std::move(f)); } cv_.notify_one(); return true; }
 private:
  std::mutex m_; std::condition_variable cv_; std::deque<std::function<void()>> jobs_; int busy_ = 0; bool stop_ = false; std::vector<std::thread> threads_;
  void work() { while (true) { std::function<void()> f; { std::unique_lock<std::mutex> l(m_); cv_.wait(l, [&] { return stop_ || !jobs_.empty(); }); if (jobs_.empty()) return; f = std::move(jobs_.front()); jobs_.pop_front(); } @autoreleasepool { f(); f = nullptr; } std::lock_guard<std::mutex> l(m_); busy_--; } }
};

/// The networks behind super-resolution and pictures in between, loaded when first asked for and then kept.
class EnhanceModels {
 public:
  explicit EnhanceModels(std::string dir) : dir_(std::move(dir)) {}
  bool load(bool upscale, bool between, std::string& err);
  /// The one that draws fine lines (finer.h), for pictures of this size. Null when it can't be loaded.
  const Model* finer(int w, int h, std::string& err);
  struct Look { Model m; int c = 0, h = 0, w = 0; /* of what it gives */ };
  Model up[2] /* small, medium */, head[2] /* wide, tall pictures */; Look look[2][5];
 private:
  std::string dir_; std::mutex m_; bool up_ = false, motion_ = false; std::map<std::pair<int, int>, Model> finer_;
};
using Blank = std::function<std::shared_ptr<AppleFrame>(const AppleFrame& like, int w, int h, int bits)>; // an empty picture to draw into
std::unique_ptr<FinerNet> makeAppleFiner(Gpu& g, std::shared_ptr<EnhanceModels> m);
std::unique_ptr<PictureMaker> makeAppleMaker(Gpu& g, std::shared_ptr<EnhanceModels> m, const EnhanceOptions& o, Blank blank);

class Restorer {
 public:
  Restorer(Gpu& g, int lanes);
  ~Restorer();
  bool load(const std::string& dir, std::string& err, const std::function<void(const char*)>& step);
  std::shared_ptr<Chain> makeChain();
  bool restore(Window& w, const std::function<void(int, std::vector<uint8_t>&&)>& out, const std::atomic<bool>& cancel);
  struct Stats { std::atomic<int64_t> crop{0}, encode{0}, flow{0}, step{0}, wait{0}, upsample{0}, chain{0}, frames{0}; void reset() { crop = encode = flow = step = wait = upsample = chain = frames = 0; } } stats;
#ifdef LADA_TEST
  std::function<bool(int64_t index, Buf& x)> testInput;                    // feeds network inputs directly
  std::function<void(int64_t index, const Buf& img)> testOutput;
#endif
 private:
  struct Lane; friend struct Lane;
  Gpu& gpu_; int lanes_; Model encode_, flow_, step_[4], up_, gpuEncode_, gpuUp_; // the last two are the same networks, for the GPU
   id<MTLBuffer> weights_[4], bias_[4]; BufPtr zeroF_, zeroFlow_; id<MTLTexture> zeroTex_;
  std::mutex m_; std::condition_variable cv_; std::vector<Lane*> idle_; std::vector<std::unique_ptr<Lane>> all_; std::unique_ptr<Helper> onGpu_, flows_;
};

}  // namespace lp
