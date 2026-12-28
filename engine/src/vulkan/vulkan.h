// SPDX-License-Identifier: AGPL-3.0
// Shared pieces of the Vulkan backend: memory on the graphics chip, small programs for it, and networks, which ncnn runs.
#pragma once
#include <ncnn/command.h>
#include <ncnn/gpu.h>
#include <ncnn/layer.h>
#include <ncnn/net.h>
#include <ncnn/pipeline.h>
#include <ncnn/pipelinecache.h>
#include "../media.h"
#include <array>

namespace lp {

using ncnn::VkMat;

/// Memory on the chip. Others may give back what they were handed, so it is locked. What is given back is soon used for something else, so
/// whoever writes there first has to wait for everything before: ncnn would only wait for what wrote the same thing.
class Pool : public ncnn::VkBlobAllocator {
 public:
  explicit Pool(const ncnn::VulkanDevice* d) : VkBlobAllocator(d) {}
  ncnn::VkBufferMemory* fastMalloc(size_t n) override {
    std::lock_guard<std::mutex> l(m_); auto* p = VkBlobAllocator::fastMalloc(n);
    if (p) { live_++; p->access_flags = VK_ACCESS_SHADER_READ_BIT | VK_ACCESS_SHADER_WRITE_BIT | VK_ACCESS_TRANSFER_READ_BIT | VK_ACCESS_TRANSFER_WRITE_BIT; p->stage_flags = VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT | VK_PIPELINE_STAGE_TRANSFER_BIT; } return p;
  }
  void fastFree(ncnn::VkBufferMemory* p) override { std::lock_guard<std::mutex> l(m_); if (p) live_--; VkBlobAllocator::fastFree(p); }
  /// Gives everything back to the system, unless some of it is still in use.
  void trim() { std::lock_guard<std::mutex> l(m_); if (!live_) VkBlobAllocator::clear(); }
  using VkBlobAllocator::fastMalloc; using VkBlobAllocator::fastFree;
 private:
  std::mutex m_; int live_ = 0;
};

struct Gpu;
/// A program for the chip, written in GLSL with ncnn's helpers (sfpvec4: four numbers as they are stored, buffer_ld4, buffer_st4).
class Kernel {
 public:
  bool make(const Gpu& g, const char* code, int x = 8, int y = 8, int z = 1, const std::vector<int>& constants = {});
  template <class P> void operator()(ncnn::VkCompute& c, std::initializer_list<VkMat> b, const P& push, int w, int h = 1, int d = 1) const { std::vector<ncnn::vk_constant_type> k(sizeof(P) / 4); memcpy(k.data(), &push, sizeof(P)); run(c, b, k, w, h, d); }
 private:
  std::unique_ptr<ncnn::Pipeline> p_; void run(ncnn::VkCompute& c, const std::vector<VkMat>& b, const std::vector<ncnn::vk_constant_type>& k, int w, int h, int d) const;
};

/// The graphics chip that is used, and the programs everyone needs.
struct Gpu {
  ncnn::VulkanDevice* dev = nullptr; ncnn::Option opt; bool half = false; /* numbers of 16 bits */ std::string name; Kernel toPlanar, signature;
  bool load(std::string& err, bool exact /* without numbers of 16 bits */);
};

/// One thread's way to the chip. What is recorded runs in order, and not before go().
class Recorder {
 public:
  explicit Recorder(Gpu& g) : gpu(g), pool(g.dev), sent(g.dev), staging(g.dev), cmd(g.dev), opt(g.opt) { opt.blob_vkallocator = opt.workspace_vkallocator = &pool; opt.staging_vkallocator = &staging; }
  /// Room for `c` slices of four channels.
  VkMat room(int w, int h, int c) { VkMat m; m.create(w, h, c, gpu.half ? 8u : 16u, 4, &pool); return m; }
  /// Room for `n` numbers of 32 bits, which a program divides as it likes.
  VkMat words(size_t n) { VkMat m; m.create((int)n, 4u, 1, &pool); return m; }
  VkMat upload(const void* p, size_t bytes) { return upload(ncnn::Mat((int)((bytes + 3) / 4), const_cast<void*>(p), 4u, 1)); }
  VkMat upload(const ncnn::Mat& from) { VkMat m; ncnn::Option o = opt; o.blob_vkallocator = &sent; cmd.record_clone(from, m, o); held_.push_back(m); return m; } // (from a pool of its own, as nothing waits before copying there)
  /// Its bytes are there after go().
  ncnn::Mat download(const VkMat& m) { ncnn::Mat r; cmd.record_clone(m, r, opt); return r; }
  /// Runs what was recorded and waits for it.
  bool go() { const bool ok = !cmd.submit_and_wait(); cmd.reset(); held_.clear(); return ok; }
  void trim() { pool.trim(); sent.trim(); staging.clear(); }
  Gpu& gpu; Pool pool, sent; ncnn::VkStagingAllocator staging; ncnn::VkCompute cmd; ncnn::Option opt;
 private:
  std::vector<VkMat> held_;
};

/// Recorders for whoever needs one for a moment.
class Recorders {
 public:
  explicit Recorders(Gpu& g) : gpu_(g) {}
  std::shared_ptr<Recorder> get() {
    std::unique_ptr<Recorder> r; { std::lock_guard<std::mutex> l(m_); if (!idle_.empty()) { r = std::move(idle_.back()); idle_.pop_back(); } } if (!r) r = std::make_unique<Recorder>(gpu_);
    return {r.release(), [this](Recorder* q) { std::lock_guard<std::mutex> l(m_); idle_.emplace_back(q); }};
  }
  void trim() { std::lock_guard<std::mutex> l(m_); for (auto& r : idle_) r->trim(); }
  void clear() { std::lock_guard<std::mutex> l(m_); idle_.clear(); }
 private:
  Gpu& gpu_; std::mutex m_; std::vector<std::unique_ptr<Recorder>> idle_;
};

/// A network from NAME.param and NAME.bin.
struct Network {
  ncnn::Net net; bool load(const Gpu& g, const std::string& param, const std::string& bin, std::string& err);
  /// Records a run: `in` by name, `out` is filled in.
  bool run(Recorder& q, std::initializer_list<std::pair<const char*, VkMat>> in, std::initializer_list<std::pair<const char*, VkMat*>> out) const;
};

/// A picture as bytes: rows of brightness, then rows of both colour differences side by side at half the size (NV12, or P010 with 16 bits).
struct Layout { int w = 0, h = 0, bits = 8, stride = 0 /* bytes */; int cw() const { return (w + 1) / 2; } int ch() const { return (h + 1) / 2; } size_t chroma() const { return (size_t)stride * h; } size_t bytes() const { return chroma() + (size_t)stride * ch(); }
  static Layout of(int w, int h, int bits) { Layout l; l.w = w; l.h = h; l.bits = bits > 8 ? 16 : 8; l.stride = ((w + 1) / 2 * 2 * (l.bits / 8) + 15) / 16 * 16; return l; } };

struct VulkanFrame : Frame { Layout at; std::shared_ptr<uint8_t> px; float chromaShift[2] = {0.25f, 0}; }; // in the computer's memory: decoders put it there and encoders want it there
struct VulkanCapture : Capture { Layout at; std::vector<uint8_t> px; float scale = 1; float chromaShift[2] = {0.25f, 0}; };

/// As in kernels.h: a part of a picture -> RGB or BGR.
struct ToPlanar { float scale[2], offset[2], chromaMul[2], chromaAdd[2], coef[4], range[4]; int32_t size[2], from[2], to[2]; float pad; int32_t how, stride, cstride, chroma, luma[2], half[2]; };
enum { kDeepLuma = 1, kDeepChroma = 2, kBgr = 4, kStrong = 8 };
ToPlanar viewOf(const Layout& at, const ColorInfo& c, const float* shift);

/// A picture that can be worked out, to see whether a chip calculates as it should: waves that have moved `along` to the right, and a square of coarse pixels.
struct Waves {
  static double at(int part /* brightness, blue, red */, double x, double y) { return part == 0 ? 126 + 46 * std::sin(x / 31) * std::cos(y / 23) + 24 * std::sin((x + 1.7 * y) / 13) : part == 1 ? 128 + 30 * std::sin((x - y) / 41) : 128 + 30 * std::cos((x + y) / 53); }
  static std::shared_ptr<VulkanFrame> picture(int w, int h, double along, IRect coarse = {});
};

/// The networks for super-resolution, pictures in between and fine lines; loaded with the first use.
struct EnhanceModels {
  EnhanceModels(Gpu& g, std::string dir) : gpu(g), dir_(std::move(dir)), recorders(g) {}
  bool load(bool upscale, bool between, std::string& err); bool loadFiner(std::string& err);
  /// See FinerNet.
  bool redraw(int w, int h, const float* x, float* y);
  Gpu& gpu; private: std::string dir_, wrong_, wrongLines_; std::mutex m_; bool up_ = false, motion_ = false; bool right(bool upscale, bool between); public:
  Network up[2] /* fast, better */, head, look[5]; Kernel placeTile, motionFirst, motionAdd, motionNext, finish; double pixels = 0; /* the better one makes this many of in a second */ Network finer; double lines = 0; /* so many pixels a second go through this one */ Recorders recorders;
};
std::unique_ptr<PictureMaker> makeVulkanMaker(std::shared_ptr<EnhanceModels> m, const EnhanceOptions& o);
std::unique_ptr<FinerNet> makeVulkanFiner(std::shared_ptr<EnhanceModels> m, std::string& err);

class Restorer {
 public:
  Restorer(Gpu& g, int lanes); ~Restorer();
  bool load(const std::string& dir, std::string& err, const std::function<void(const char*)>& step);
  std::shared_ptr<Chain> makeChain();
  bool restore(Window& w, const std::function<void(int, std::vector<uint8_t>&&)>& out, const std::atomic<bool>& cancel);
  void trim();
#ifdef LADA_TEST
  std::function<bool(int64_t index, std::vector<float>& x)> testInput; std::function<void(int64_t index, const std::vector<float>& img)> testOutput; // 256x256 pictures of four numbers a pixel: blue, green, red, nothing
#endif
 private:
  struct Lane; friend struct Lane;
  Gpu& gpu_; int lanes_; Network encode_, flow_, step_[4], up_; Kernel compose_, toI420_; std::unique_ptr<Recorder> own_; VkMat zero_; /* from its memory */
  std::mutex m_; std::condition_variable cv_; std::vector<Lane*> idle_; std::vector<std::unique_ptr<Lane>> all_;
};

}  // namespace lp
