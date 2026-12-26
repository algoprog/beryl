// SPDX-License-Identifier: AGPL-3.0
// BasicVSR++ on any graphics chip with Vulkan. Everything for a window is recorded ahead and runs on the chip without coming back,
// in parts of a few pictures, so that the screen stays alive. A lane restores one window at a time; a second one fills the gaps.
#include "vulkan.h"
#include "kernels.h"

namespace lp {

namespace {
constexpr int S = kModelSize, F = S / 4 /* size of the features */;
struct Memory { VkMat h1, h2, f1, f2; bool ready = false; };                // what a forward pass needs to carry on from the previous window: its last two results, the flows to them
struct Prepared { std::vector<VkMat> x, lr, feat, fb, ff; bool ready = false; }; // look-ahead frames the previous window already encoded
struct VulkanChain : Chain { Memory pass[2]; Prepared pre; };
}

struct Restorer::Lane {
  Restorer& r; Recorder q; explicit Lane(Restorer& r) : r(r), q(r.gpu_) {}
  bool run(Window& w, const std::function<void(int, std::vector<uint8_t>&&)>& out, const std::atomic<bool>& cancel);
  VkMat crop(const Window& w, int t);
};

/// The network's input: the surroundings of the mosaic at 256x256.
VkMat Restorer::Lane::crop(const Window& w, int t) {
  auto& f = w.frames[t]; VkMat x = q.room(S, S, 1);
#ifdef LADA_TEST
  if (std::vector<float> v; r.testInput && r.testInput(f.index, v)) { VkMat m; q.cmd.record_upload(ncnn::Mat(S, S, 1, v.data(), 16u, 4), m, q.opt); return m; }
#endif
  auto& c = static_cast<const VulkanCapture&>(*f.cap); ToPlanar p = viewOf(c.at, w.color, c.chromaShift); p.scale[0] = f.crop.w / (float)S * c.scale; p.scale[1] = f.crop.h / (float)S * c.scale; p.offset[0] = (f.crop.x - c.roi.x) * c.scale; p.offset[1] = (f.crop.y - c.roi.y) * c.scale;
  p.size[0] = p.size[1] = p.to[0] = p.to[1] = S; p.how |= kBgr; const VkMat px = q.upload(c.px.data(), c.at.bytes()); r.gpu_.toPlanar(q.cmd, {px, px, x}, p, S, S); return x;
}

bool Restorer::Lane::run(Window& w, const std::function<void(int, std::vector<uint8_t>&&)>& out, const std::atomic<bool>& cancel) {
  const int T = (int)w.frames.size(), outs = w.count + w.tail, B = w.count; auto* prev = static_cast<VulkanChain*>(w.prev.get()); auto* next = static_cast<VulkanChain*>(w.next.get());
  std::vector<VkMat> x(T), lr(T), fb(T), ff(T); std::array<std::vector<VkMat>, 5> f; for (auto& v : f) v.resize(T); int waiting = 0; [[maybe_unused]] const int sc = w.scene, sq = w.seq; trace("  %d.%d starts", sc, sq);
  auto pace = [&](int weight) { if ((waiting += weight) < 24) return true; waiting = 0; return q.go() && !cancel; }; // a picture weighs about 8, a step 2
  // The previous window usually has the first few frames encoded already, because they were its look-ahead.
  int have = 0; if (prev) { std::lock_guard<std::mutex> l(prev->m); if (prev->pre.ready) { auto& p = prev->pre; have = std::min<int>(T, (int)p.x.size()); for (int t = 0; t < have; t++) { x[t] = p.x[t]; lr[t] = p.lr[t]; f[0][t] = p.feat[t]; if (t + 1 < have) { fb[t] = p.fb[t]; ff[t] = p.ff[t]; } } p = Prepared(); } }
  for (int t = 0; t < T; t++) {
    if (t >= have) { x[t] = crop(w, t); if (!r.encode_.run(q, {{"x", x[t]}}, {{"lowres", &lr[t]}, {"feat", &f[0][t]}})) return false; }
    if (t && fb[t - 1].empty()) { if (!r.flow_.run(q, {{"a", lr[t - 1]}, {"b", lr[t]}}, {{"flow", &fb[t - 1]}}) || !r.flow_.run(q, {{"a", lr[t]}, {"b", lr[t - 1]}}, {{"flow", &ff[t - 1]}})) return false; }
    if (t >= have && !pace(3)) return false;
  }
  if (!q.go() || cancel) return false; waiting = 0; trace("  %d.%d encoded, motion known", sc, sq);
  if (next) { std::lock_guard<std::mutex> l(next->m); auto& p = next->pre; for (int t = B; t < T; t++) { p.x.push_back(x[t]); p.lr.push_back(lr[t]); p.feat.push_back(f[0][t]); p.fb.push_back(fb[t]); p.ff.push_back(ff[t]); } p.ready = true; }
  for (auto& fr : w.frames) fr.cap.reset(); // the network inputs are made: let the pictures go

  std::vector<std::pair<int, ncnn::Mat>> made; auto deliver = [&] { for (auto& [t, m] : made) { std::vector<uint8_t> v((uint8_t*)m.data, (uint8_t*)m.data + m.w * 4); out(t, std::move(v)); } made.clear(); };
  const float kr = w.color.matrix == 709 ? 0.2126f : w.color.matrix == 2020 ? 0.2627f : 0.299f, kb = w.color.matrix == 709 ? 0.0722f : w.color.matrix == 2020 ? 0.0593f : 0.114f; const bool deep = w.color.bits > 8; const float top = deep ? 1023 : 255, u = deep ? 4 : 1, cs = w.color.full ? top : 224 * u;
  const struct { float kb, kg, kr, ys, yo, cbs, crs, co, top; int bits; } paint{kb, 1 - kr - kb, kr, w.color.full ? top : 219 * u, w.color.full ? 0 : 16 * u, cs / (2 * (1 - kb)), cs / (2 * (1 - kr)), 128 * u, top, deep ? 16 : 8};
  for (int b = 0; b < 4; b++) {
    const bool back = b % 2 == 0; const int steps = b == 3 ? outs : T; auto at = [&](int i) { return back ? T - 1 - i : i; }; auto& o = f[b + 1]; Memory mem;
    if (!back && prev) {
      if (waiting && !q.go()) return false; waiting = 0; std::unique_lock<std::mutex> l(prev->m); prev->cv.wait(l, [&] { return prev->aborted || prev->pass[b / 2].ready; }); if (!prev->pass[b / 2].ready) return false; mem = prev->pass[b / 2]; prev->pass[b / 2] = Memory(); trace("  %d.%d carries on", sc, sq);
    }
    auto way = [&](int i) -> const VkMat& { static const VkMat none; return i > 0 ? (back ? fb[at(i)] : ff[at(i) - 1]) : i == 0 ? mem.f1 : mem.f2; }; // from picture i to the one before it
    auto past = [&](int i) -> const VkMat& { return i >= 0 ? o[at(i)] : i == -1 ? mem.h1 : mem.h2; };
    for (int i = 0; i < steps; i++) {
      const int t = at(i); bool ok;
      if (i || mem.ready) {
        const bool second = i > 1 || mem.ready; VkMat fl = q.room(F, F, 1), none = r.zero_; const struct { int second; } p{second && !way(i - 1).empty()}; r.compose_(q.cmd, {way(i), p.second ? way(i - 1) : way(i), fl}, p, F, F); const VkMat& h2 = p.second && !past(i - 2).empty() ? past(i - 2) : none;
        ok = b == 0 ? r.step_[0].run(q, {{"h1", past(i - 1)}, {"h2", h2}, {"cur", f[0][t]}, {"fl", fl}}, {{"out", &o[t]}}) : b == 1 ? r.step_[1].run(q, {{"h1", past(i - 1)}, {"h2", h2}, {"cur", f[0][t]}, {"o0", f[1][t]}, {"fl", fl}}, {{"out", &o[t]}})
           : b == 2 ? r.step_[2].run(q, {{"h1", past(i - 1)}, {"h2", h2}, {"cur", f[0][t]}, {"o0", f[1][t]}, {"o1", f[2][t]}, {"fl", fl}}, {{"out", &o[t]}}) : r.step_[3].run(q, {{"h1", past(i - 1)}, {"h2", h2}, {"cur", f[0][t]}, {"o0", f[1][t]}, {"o1", f[2][t]}, {"o2", f[3][t]}, {"fl", fl}}, {{"out", &o[t]}});
      } else
        ok = b == 0 ? r.step_[0].run(q, {{"p", r.zero_}, {"cur", f[0][t]}}, {{"out", &o[t]}}) : b == 1 ? r.step_[1].run(q, {{"p", r.zero_}, {"cur", f[0][t]}, {"o0", f[1][t]}}, {{"out", &o[t]}})
           : b == 2 ? r.step_[2].run(q, {{"p", r.zero_}, {"cur", f[0][t]}, {"o0", f[1][t]}, {"o1", f[2][t]}}, {{"out", &o[t]}}) : r.step_[3].run(q, {{"p", r.zero_}, {"cur", f[0][t]}, {"o0", f[1][t]}, {"o1", f[2][t]}, {"o2", f[3][t]}}, {{"out", &o[t]}});
      if (!ok) return false;
      if (b == 3) {
        VkMat img, yuv = q.words((size_t)S * S * 3 / 2 * (deep ? 2 : 1) / 4); if (!r.up_.run(q, {{"x", x[t]}, {"f0", f[0][t]}, {"f1", f[1][t]}, {"f2", f[2][t]}, {"f3", f[3][t]}, {"f4", o[t]}}, {{"img", &img}})) return false;
        r.toI420_(q.cmd, {img, yuv}, paint, yuv.w); made.push_back({t, q.download(yuv)});
#ifdef LADA_TEST
        if (r.testOutput) { ncnn::Mat m; ncnn::Option p = q.opt; q.cmd.record_download(img, m, p); if (!q.go()) return false; std::vector<float> v((float*)m.data, (float*)m.data + S * S * 4); r.testOutput(w.frames[t].index, v); }
#endif
      }
      const bool hand = next && !back && i == B - 1;
      if (hand) { if (!q.go()) return false; waiting = 0; } else if (!pace(b == 3 ? 4 : 2)) return false;
      if (hand) { // the recurrent state goes on to the next window
        { std::lock_guard<std::mutex> l(next->m); auto& n = next->pass[b / 2]; n.h1 = o[t]; n.h2 = past(i - 1); n.f1 = ff[B - 1]; n.f2 = way(i); n.ready = true; } next->cv.notify_all();
      }
      if (!waiting) deliver();
    }
    trace("  %d.%d pass %d recorded", sc, sq, b); if (b == 3 || prev || next) { if (!q.go()) return false; waiting = 0; deliver(); } // what came from another window is given back only when it is no longer read
  }
  return !cancel;
}

Restorer::Restorer(Gpu& g, int lanes) : gpu_(g), lanes_(lanes) {}
Restorer::~Restorer() = default;
void Restorer::trim() { std::lock_guard<std::mutex> k(m_); for (auto* l : idle_) l->q.trim(); }
std::shared_ptr<Chain> Restorer::makeChain() { return std::make_shared<VulkanChain>(); }

bool Restorer::load(const std::string& dir, std::string& err, const std::function<void(const char*)>& step) {
  if (!compose_.make(gpu_, kCompose) || !toI420_.make(gpu_, kToI420, 64, 1, 1)) { err = "The graphics chip does not take Beryl's programs."; return false; }
  struct Item { Network* n; std::string file; }; std::vector<Item> items{{&encode_, "encode"}, {&flow_, "flow"}, {&up_, "upsample"}}; for (int i = 0; i < 4; i++) items.push_back({&step_[i], "step" + std::to_string(i)});
  for (auto& i : items) { if (!i.n->load(gpu_, dir + "/" + i.file + ".param", dir + "/" + i.file + ".bin", err)) return false; step(i.file.c_str()); }
  own_ = std::make_unique<Recorder>(gpu_); zero_ = own_->room(F, F, 16); std::vector<uint8_t> none(zero_.total() * zero_.elemsize); own_->cmd.record_clone(ncnn::Mat(F, F, 16, none.data(), zero_.elemsize, 4), zero_, own_->opt); if (!own_->go()) { err = "The graphics chip did not answer."; return false; }
  for (int i = 0; i < lanes_; i++) { all_.push_back(std::make_unique<Lane>(*this)); idle_.push_back(all_.back().get()); } return true;
}

bool Restorer::restore(Window& w, const std::function<void(int, std::vector<uint8_t>&&)>& out, const std::atomic<bool>& cancel) {
  Lane* l; { std::unique_lock<std::mutex> k(m_); cv_.wait(k, [&] { return !idle_.empty(); }); l = idle_.back(); idle_.pop_back(); }
  const bool ok = l->run(w, out, cancel); l->q.go(); { std::lock_guard<std::mutex> k(m_); idle_.push_back(l); } cv_.notify_one();
  if (!ok && w.next) w.next->abort(); return ok;
}

}  // namespace lp
