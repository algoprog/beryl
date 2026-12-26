// SPDX-License-Identifier: AGPL-3.0
// BasicVSR++ on Apple silicon: convolutions on the Neural Engine, deformable sampling on the GPU, handing over through
// shared events and shared memory. A lane restores one window at a time; a few lanes together keep both units busy. What no
// other step waits for (encoding, the final enlargement) goes to the GPU as well whenever it has room, which is about a fifth.
#include "apple.h"

namespace lp {

namespace {
struct Memory { BufPtr h1, h2, offs, fl1, fl2; bool ready = false; };      // what a forward pass needs to carry on from the previous window
struct Prepared { std::vector<BufPtr> x, lr, feat, fb, ff; bool ready = false; }; // look-ahead frames the previous window already encoded
struct AppleChain : Chain { Memory pass[2]; Prepared pre; };
struct Timer { std::atomic<int64_t>& a; double t = now(); ~Timer() { a += (int64_t)((now() - t) * 1e9); } };
}

struct Restorer::Lane {
  Restorer& r; Gpu& g; id<MTLCommandQueue> q; id<MTLSharedEvent> evA, evG; uint64_t tick = 0; id<MTLTexture> tex[3];
  explicit Lane(Restorer& r) : r(r), g(r.gpu_) {
    q = [g.dev newCommandQueue]; evA = [g.dev newSharedEvent]; evG = [g.dev newSharedEvent];
    MTLTextureDescriptor* d = [MTLTextureDescriptor new]; d.textureType = MTLTextureType2DArray; d.pixelFormat = MTLPixelFormatRGBA16Float; d.width = d.height = 64; d.arrayLength = 16; d.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite; d.storageMode = MTLStorageModePrivate;
    for (auto& t : tex) t = [g.dev newTextureWithDescriptor:d];
  }
  bool run(Window& w, const std::function<void(int, std::vector<uint8_t>&&)>& out, const std::atomic<bool>& cancel);
  void crops(Window& w, int from, std::vector<BufPtr>& x);
};

static void dispatch(id<MTLComputeCommandEncoder> e, id<MTLComputePipelineState> p, int d) { [e setComputePipelineState:p]; [e dispatchThreads:MTLSizeMake(64, 64, d) threadsPerThreadgroup:d > 1 ? MTLSizeMake(8, 8, 4) : MTLSizeMake(32, 8, 1)]; }

/// Planar BGR in [0,1] -> I420 in the source's own matrix and range (chroma centred).
static std::vector<uint8_t> toI420(const Buf& img, const ColorInfo& ci) {
  constexpr int S = kModelSize, H = S / 2; const int bytes = ci.bits > 8 ? 2 : 1; std::vector<uint8_t> o(S * S * 3 / 2 * bytes);
  const float kr = ci.matrix == 709 ? 0.2126f : ci.matrix == 2020 ? 0.2627f : 0.299f, kb = ci.matrix == 709 ? 0.0722f : ci.matrix == 2020 ? 0.0593f : 0.114f, kg = 1 - kr - kb;
  const float top = ci.bits > 8 ? 1023 : 255, unit = ci.bits > 8 ? 4 : 1, ys = ci.full ? top : 219 * unit, yo = ci.full ? 0 : 16 * unit, cs = ci.full ? top : 224 * unit, co = 128 * unit;
  const float cbs = cs / (2 * (1 - kb)), crs = cs / (2 * (1 - kr));
  const __fp16 *B = img.ptr, *G = B + (size_t)S * img.stride, *R = G + (size_t)S * img.stride;
  float yy[2][S], cb[H], cr[H];
  for (int y = 0; y < S; y += 2) {
    float sb[S], sr[S];
    for (int k = 0; k < 2; k++) {
      const __fp16 *b = B + (y + k) * img.stride, *gr = G + (y + k) * img.stride, *rr = R + (y + k) * img.stride;
      for (int x = 0; x < S; x++) {
        float bb = b[x], gg = gr[x], r1 = rr[x]; bb = bb < 0 ? 0 : bb > 1 ? 1 : bb; gg = gg < 0 ? 0 : gg > 1 ? 1 : gg; r1 = r1 < 0 ? 0 : r1 > 1 ? 1 : r1;
        const float l = kr * r1 + kg * gg + kb * bb; yy[k][x] = l * ys + yo + 0.5f; sb[x] = (k ? sb[x] : 0) + bb - l; sr[x] = (k ? sr[x] : 0) + r1 - l;
      }
    }
    for (int x = 0; x < H; x++) { cb[x] = (sb[2 * x] + sb[2 * x + 1]) * 0.25f * cbs + co + 0.5f; cr[x] = (sr[2 * x] + sr[2 * x + 1]) * 0.25f * crs + co + 0.5f; }
    if (bytes == 1) {
      uint8_t *py = o.data() + y * S, *pu = o.data() + S * S + y / 2 * H, *pv = pu + H * H;
      for (int k = 0; k < 2; k++) for (int x = 0; x < S; x++) py[k * S + x] = (uint8_t)yy[k][x];
      for (int x = 0; x < H; x++) { pu[x] = (uint8_t)(cb[x] > 255 ? 255 : cb[x]); pv[x] = (uint8_t)(cr[x] > 255 ? 255 : cr[x]); }
    } else {
      auto* p = (uint16_t*)o.data(); uint16_t *py = p + y * S, *pu = p + S * S + y / 2 * H, *pv = pu + H * H;
      for (int k = 0; k < 2; k++) for (int x = 0; x < S; x++) py[k * S + x] = (uint16_t)((uint16_t)yy[k][x] << 6);
      for (int x = 0; x < H; x++) { pu[x] = (uint16_t)((uint16_t)(cb[x] > 1023 ? 1023 : cb[x]) << 6); pv[x] = (uint16_t)((uint16_t)(cr[x] > 1023 ? 1023 : cr[x]) << 6); }
    }
  }
  return o;
}

void Restorer::Lane::crops(Window& w, int from, std::vector<BufPtr>& x) {
  const int T = (int)w.frames.size(); if (from >= T) return;
#ifdef LADA_TEST
  if (r.testInput) { for (int t = from; t < T; t++) r.testInput(w.frames[t].index, *x[t]); return; }
#endif
  uint64_t ticket = 0; for (int t = from; t < T; t++) ticket = std::max(ticket, ((AppleCapture*)w.frames[t].cap.get())->ticket);
  id<MTLCommandBuffer> c = [q commandBuffer]; [c encodeWaitForEvent:g.captured value:ticket]; id<MTLComputeCommandEncoder> e = [c computeCommandEncoder]; [e setComputePipelineState:g.toPlanar];
  for (int t = from; t < T; t++) {
    auto& f = w.frames[t]; auto& cap = *(AppleCapture*)f.cap.get(); ToPlanar p{}; setColour(p, w.color); const float S = kModelSize;
    p.scale = {f.crop.w / S * cap.scale, f.crop.h / S * cap.scale}; p.offset = {(f.crop.x - cap.roi.x) * cap.scale, (f.crop.y - cap.roi.y) * cap.scale};
    const float lw = cap.y.width, lh = cap.y.height, cw = cap.c.width, ch = cap.c.height; p.lumaInv = {1 / lw, 1 / lh};
    const float rx = cw / lw, ry = ch / lh; p.chromaMul = {rx / cw, ry / ch}; p.chromaAdd = {rx < 1 ? cap.chromaShift[0] / cw : 0, ry < 1 ? cap.chromaShift[1] / ch : 0};
    p.size = p.hi = {(uint32_t)kModelSize, (uint32_t)kModelSize}; p.lo = {0, 0}; p.bgr = 1;
    [e setTexture:cap.y atIndex:0]; [e setTexture:cap.c atIndex:1]; [e setBytes:&p length:sizeof p atIndex:0]; [e setBuffer:x[t]->mtl offset:0 atIndex:1];
    [e dispatchThreads:MTLSizeMake(kModelSize, kModelSize, 1) threadsPerThreadgroup:MTLSizeMake(32, 8, 1)];
  }
  [e endEncoding]; [c commit]; [c waitUntilCompleted];
}

bool Restorer::Lane::run(Window& w, const std::function<void(int, std::vector<uint8_t>&&)>& out, const std::atomic<bool>& cancel) {
  const int T = (int)w.frames.size(), outs = w.count + w.tail, B = w.count; auto &pool = *g.bufs; auto& S = r.stats;
  auto* prev = static_cast<AppleChain*>(w.prev.get()); auto* next = static_cast<AppleChain*>(w.next.get());
  std::vector<BufPtr> x(T), lr(T), fb(T), ff(T), cb(T), cf(T); std::array<std::vector<BufPtr>, 5> f; for (auto& v : f) v.resize(T);
  [[maybe_unused]] const int sc = w.scene, sq = w.seq; trace("  %d.%d starts", sc, sq);
  // The previous window usually has the first few frames encoded already, because they were its look-ahead.
  int have = 0;
  if (prev) { std::lock_guard<std::mutex> l(prev->m); if (prev->pre.ready) { auto& p = prev->pre; have = std::min<int>(T, (int)p.x.size()); for (int t = 0; t < have; t++) { x[t] = p.x[t]; lr[t] = p.lr[t]; f[0][t] = p.feat[t]; if (t + 1 < have) { fb[t] = p.fb[t]; ff[t] = p.ff[t]; } } p = Prepared(); } }
  { Timer z{S.crop}; for (int t = have; t < T; t++) x[t] = pool.get(3, 256, 256); crops(w, have, x); }
  struct Count { std::mutex m; std::condition_variable cv; int n = 0; bool ok = true; void add() { std::lock_guard<std::mutex> l(m); n++; } void done(bool k) { std::lock_guard<std::mutex> l(m); n--; ok = ok && k; cv.notify_all(); } bool wait() { std::unique_lock<std::mutex> l(m); cv.wait(l, [&] { return n == 0; }); return ok; } } count;
  auto share = [&](Helper& h, const Model& theirs, const Model& mine, NSDictionary* in, NSDictionary* o) { count.add(); if (!h.offer([&count, &theirs, in, o] { count.done(theirs.run(in, o)); })) count.done(mine.run(in, o)); };
  { Timer z{S.encode}; for (int t = have; t < T && !cancel; t++) { lr[t] = pool.get(3, 64, 64); f[0][t] = pool.get(64, 64, 64); share(*r.onGpu_, r.gpuEncode_, r.encode_, @{@"x": x[t]->arr}, @{@"feat": f[0][t]->arr, @"lowres": lr[t]->arr}); } if (!count.wait() || cancel) return false; }
  { Timer z{S.flow}; for (int t = 0; t + 1 < T && !cancel; t++) { if (fb[t]) continue; fb[t] = pool.get(2, 64, 64); ff[t] = pool.get(2, 64, 64); share(*r.flows_, r.flow_, r.flow_, @{@"a": lr[t]->arr, @"b": lr[t + 1]->arr}, @{@"fb": fb[t]->arr, @"ff": ff[t]->arr}); } if (!count.wait() || cancel) return false; }
  trace("  %d.%d encoded, motion known", sc, sq);
  { id<MTLCommandBuffer> c = [q commandBuffer]; id<MTLComputeCommandEncoder> e = [c computeCommandEncoder];
    auto compose = [&](Buf& a, Buf& p, BufPtr& d) { d = pool.get(2, 64, 64); [e setBuffer:a.mtl offset:0 atIndex:0]; [e setBuffer:p.mtl offset:0 atIndex:1]; [e setBuffer:d->mtl offset:0 atIndex:2]; dispatch(e, g.compose, 1); };
    for (int t = 0; t + 2 < T; t++) compose(*fb[t], *fb[t + 1], cb[t]);
    for (int t = 2; t < T; t++) compose(*ff[t - 1], *ff[t - 2], cf[t]);
    [e endEncoding]; [c commit]; [c waitUntilCompleted]; }
  if (next) { { std::lock_guard<std::mutex> l(next->m); auto& p = next->pre; for (int t = B; t < T; t++) { p.x.push_back(x[t]); p.lr.push_back(lr[t]); p.feat.push_back(f[0][t]); p.fb.push_back(fb[t]); p.ff.push_back(ff[t]); } p.ready = true; } }
  for (auto& fr : w.frames) fr.cap.reset(); // the network inputs are made: let the pictures go

  // Pictures may be finished by others and out of turn; this thread hands them on in order (`out` can wait for another window, a helper must not).
  struct Finished { std::mutex m; std::condition_variable cv; std::map<int, std::vector<uint8_t>> pics; bool ok = true; }; auto fin = std::make_shared<Finished>(); int given = 0;
  auto deliver = [&](bool all) { while (given < outs) { std::vector<uint8_t> v; { std::unique_lock<std::mutex> l(fin->m); if (all) fin->cv.wait(l, [&] { return !fin->ok || fin->pics.count(given); }); if (!fin->ok) return false; auto it = fin->pics.find(given); if (it == fin->pics.end()) return true; v = std::move(it->second); fin->pics.erase(it); } S.frames++; if (!given || given + 1 == w.count) trace("  %d.%d picture %d", sc, sq, given + 1); out(given++, std::move(v)); } return true; };
  static NSString* const names[] = {@"o0", @"o1", @"o2"};
  std::array<BufPtr, 2> p{pool.get(64, 64, 64), pool.get(64, 64, 64)}, c2{pool.get(64, 64, 64), pool.get(64, 64, 64)}, off{pool.get(432, 64, 64), pool.get(432, 64, 64)}; std::vector<BufPtr> keep;
  for (int b = 0; b < 4; b++) {
    const bool back = b % 2 == 0; const int steps = b == 3 ? outs : T; auto at = [&](int i) { return back ? T - 1 - i : i; }; auto& o = f[b + 1];
    Memory mem; // copy of the state left by the previous window
    if (!back && prev) {
      Timer z{S.chain}; { std::unique_lock<std::mutex> l(prev->m); prev->cv.wait(l, [&] { return prev->aborted || prev->pass[b / 2].ready; }); if (!prev->pass[b / 2].ready) return false; mem = prev->pass[b / 2]; prev->pass[b / 2] = Memory(); }
      if (T > 1) { cf[1] = pool.get(2, 64, 64); id<MTLCommandBuffer> c = [q commandBuffer]; id<MTLComputeCommandEncoder> e = [c computeCommandEncoder]; [e setBuffer:ff[0]->mtl offset:0 atIndex:0]; [e setBuffer:mem.fl1->mtl offset:0 atIndex:1]; [e setBuffer:cf[1]->mtl offset:0 atIndex:2]; dispatch(e, g.compose, 1); [e endEncoding]; [c commit]; [c waitUntilCompleted]; }
    }
    const bool M = mem.ready;
    auto fl1 = [&](int i) -> Buf& { if (i >= T || (i < 1 && !M)) return *r.zeroFlow_; if (i == 0) return *mem.fl1; return back ? *fb[at(i)] : *ff[at(i) - 1]; };
    auto fl2 = [&](int i) -> Buf& { if (i >= T || (i < 2 && !M)) return *r.zeroFlow_; if (i == 0) return *mem.fl2; return back ? *cb[at(i)] : *cf[at(i)]; };
    // GPU work before Neural Engine call i: aligned features p(i), and the second-order warped features call i needs to predict step i+1.
    auto gpu = [&](int i) -> id<MTLCommandBuffer> {
      id<MTLCommandBuffer> c = [q commandBufferWithUnretainedReferences]; [c encodeWaitForEvent:evA value:tick + i]; id<MTLComputeCommandEncoder> e = [c computeCommandEncoder];
      auto load = [&](Buf& s, id<MTLTexture> t) { [e setBuffer:s.mtl offset:0 atIndex:0]; [e setTexture:t atIndex:0]; dispatch(e, g.interleave, 16); };
      id<MTLTexture> t1 = tex[(i + 2) % 3], t2 = i >= 2 || M ? tex[(i + 1) % 3] : r.zeroTex_;
      load(i ? *o[at(i - 1)] : *mem.h1, t1); if (i == 0) load(*mem.h2, t2);
      [e setTexture:t1 atIndex:0]; [e setTexture:t2 atIndex:1]; Buf* bs[] = {off[i % 2].get(), &fl1(i), &fl2(i)}; if (i == 0) bs[0] = mem.offs.get();
      for (int k = 0; k < 3; k++) [e setBuffer:bs[k]->mtl offset:0 atIndex:k]; [e setBuffer:r.weights_[b] offset:0 atIndex:3]; [e setBuffer:r.bias_[b] offset:0 atIndex:4]; [e setBuffer:p[i % 2]->mtl offset:0 atIndex:5];
      [e setComputePipelineState:g.dcn]; [e dispatchThreadgroups:MTLSizeMake(64, 1, 1) threadsPerThreadgroup:MTLSizeMake(256, 1, 1)];
      if (i + 1 < T) { [e setTexture:t1 atIndex:0]; [e setBuffer:fl2(i + 1).mtl offset:0 atIndex:0]; [e setBuffer:c2[(i + 1) % 2]->mtl offset:0 atIndex:1]; dispatch(e, g.warp, 16); }
      [e endEncoding]; [c encodeSignalEvent:evG value:tick + i]; [c commit]; return c;
    };
    evA.signaledValue = tick; id<MTLCommandBuffer> last = M ? gpu(0) : nil; bool ok = true;
    for (int i = 0; i < steps && ok; i++) @autoreleasepool {
      const int t = at(i); const bool more = i + 1 < T, warm = i > 0 || M; o[t] = pool.get(64, 64, 64); if (i + 1 < steps) last = gpu(i + 1);
      if (warm) { Timer z{S.wait}; while (evG.signaledValue < tick + i) __builtin_arm_yield(); }
      NSMutableDictionary* in = [NSMutableDictionary dictionaryWithDictionary:@{@"p": (warm ? p[i % 2] : r.zeroF_)->arr, @"cur": f[0][t]->arr, @"c2": (more && warm ? c2[(i + 1) % 2] : r.zeroF_)->arr, @"ncur": f[0][more ? at(i + 1) : t]->arr, @"fl1": fl1(i + 1).arr, @"fl2": fl2(i + 1).arr}];
      for (int k = 0; k < b; k++) in[names[k]] = f[k + 1][t]->arr;
      { Timer z{S.step}; ok = !cancel && r.step_[b].run(in, @{@"out": o[t]->arr, @"offs": off[(i + 1) % 2]->arr}); }
      if (!ok) break;
      evA.signaledValue = tick + i + 1;
      if (next && !back && i == B - 1) { // hand the recurrent state to the next window
        { std::lock_guard<std::mutex> l(next->m); auto& n = next->pass[b / 2]; n.h1 = o[t]; n.h2 = i ? o[at(i - 1)] : mem.h1; n.offs = off[(i + 1) % 2]; n.fl1 = ff[B - 1]; n.fl2 = B >= 2 || M ? cf[B] : r.zeroFlow_; if (!n.h2) n.h2 = r.zeroF_; n.ready = true; }
        next->cv.notify_all(); keep.push_back(off[(i + 1) % 2]); off[(i + 1) % 2] = pool.get(432, 64, 64);
      }
      if (b == 3) {
        std::array<BufPtr, 7> k{x[t], f[0][t], f[1][t], f[2][t], f[3][t], o[t], pool.get(3, 256, 256)}; Restorer* R = &r; const ColorInfo color = w.color; [[maybe_unused]] const int64_t index = w.frames[t].index;
        auto enlarge = [=](const Model& m) {
          bool good = m.run(@{@"x": k[0]->arr, @"f0": k[1]->arr, @"f1": k[2]->arr, @"f2": k[3]->arr, @"f3": k[4]->arr, @"f4": k[5]->arr}, @{@"img": k[6]->arr}); std::vector<uint8_t> yuv; if (good) yuv = toI420(*k[6], color);
#ifdef LADA_TEST
          if (good && R->testOutput) R->testOutput(index, *k[6]);
#endif
          std::lock_guard<std::mutex> l(fin->m); fin->ok = fin->ok && good; fin->pics[t] = std::move(yuv); fin->cv.notify_all(); };
        { Timer z{S.upsample}; if (!r.onGpu_->offer([=] { enlarge(R->gpuUp_); })) enlarge(r.up_); } if (!deliver(false)) { ok = false; break; }
        if (i >= 3) o[t - 3].reset();
      }
    }
    trace("  %d.%d pass %d done", sc, sq, b); evA.signaledValue = tick + steps + 1; if (last) [last waitUntilCompleted]; tick += steps + 2; if (evA.signaledValue < tick) evA.signaledValue = tick;
    if (!ok) return false;
  }
  return deliver(true);
}

Restorer::Restorer(Gpu& g, int lanes) : gpu_(g), lanes_(lanes) {}
Restorer::~Restorer() = default;

std::shared_ptr<Chain> Restorer::makeChain() { return std::make_shared<AppleChain>(); }

bool Restorer::load(const std::string& dir, std::string& err, const std::function<void(const char*)>& step) {
  struct Item { Model* m; std::string file; }; std::vector<Item> items{{&encode_, "encode"}, {&flow_, "flow"}, {&up_, "upsample"}}; for (int i = 0; i < 4; i++) items.push_back({&step_[i], "step" + std::to_string(i)});
  std::mutex m; bool ok = true; std::vector<std::thread> th;
  items.push_back({&gpuEncode_, "encode"}); items.push_back({&gpuUp_, "upsample"}); onGpu_ = std::make_unique<Helper>(2); flows_ = std::make_unique<Helper>(2);
  for (auto& it : items) th.emplace_back([&, it] { @autoreleasepool { std::string e; const bool gpu = it.m == &gpuEncode_ || it.m == &gpuUp_; bool k = it.m->load(dir + "/" + it.file + ".mlmodelc", gpu ? MLComputeUnitsCPUAndGPU : MLComputeUnitsCPUAndNeuralEngine, nullptr, e); std::lock_guard<std::mutex> l(m); if (!k) { ok = false; err = e; } step(it.file.c_str()); } });
  for (auto& t : th) t.join(); if (!ok) return false;
  NSData* d = [NSData dataWithContentsOfFile:@((dir + "/dcn.bin").c_str())]; const size_t w = 64 * 1152 * 2, bs = 128; if (d.length != 4 * (w + bs)) { err = "dcn.bin is missing or damaged"; return false; }
  for (int b = 0; b < 4; b++) { weights_[b] = [gpu_.dev newBufferWithBytes:(const char*)d.bytes + b * (w + bs) length:w options:0]; bias_[b] = [gpu_.dev newBufferWithBytes:(const char*)d.bytes + b * (w + bs) + w length:bs options:0]; }
  zeroF_ = gpu_.bufs->get(64, 64, 64); zeroFlow_ = gpu_.bufs->get(2, 64, 64); memset(zeroF_->ptr, 0, 64 * 4096 * 2); memset(zeroFlow_->ptr, 0, 2 * 4096 * 2);
  for (int i = 0; i < lanes_; i++) { all_.push_back(std::make_unique<Lane>(*this)); idle_.push_back(all_.back().get()); }
  MTLTextureDescriptor* td = [MTLTextureDescriptor new]; td.textureType = MTLTextureType2DArray; td.pixelFormat = MTLPixelFormatRGBA16Float; td.width = td.height = 64; td.arrayLength = 16; td.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite; td.storageMode = MTLStorageModePrivate; zeroTex_ = [gpu_.dev newTextureWithDescriptor:td];
  id<MTLCommandBuffer> c = [all_[0]->q commandBuffer]; id<MTLComputeCommandEncoder> e = [c computeCommandEncoder]; [e setBuffer:zeroF_->mtl offset:0 atIndex:0]; [e setTexture:zeroTex_ atIndex:0]; dispatch(e, gpu_.interleave, 16); [e endEncoding]; [c commit]; [c waitUntilCompleted];
  return true;
}

bool Restorer::restore(Window& w, const std::function<void(int, std::vector<uint8_t>&&)>& out, const std::atomic<bool>& cancel) {
  Lane* l; { std::unique_lock<std::mutex> k(m_); cv_.wait(k, [&] { return !idle_.empty(); }); l = idle_.back(); idle_.pop_back(); }
  bool ok; @autoreleasepool { ok = l->run(w, out, cancel); }
  { std::lock_guard<std::mutex> k(m_); idle_.push_back(l); } cv_.notify_one();
  if (!ok) { if (w.next) w.next->abort(); }
  return ok;
}

}  // namespace lp
