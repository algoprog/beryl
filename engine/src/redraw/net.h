// SPDX-License-Identifier: AGPL-3.0
// FlashVSR+ Turbo, a network that draws a video again, larger and with its details: github.com/OpenImagingLab/FlashVSR_Plus (Apache-2.0),
// arxiv.org/abs/2610.17552. Written anew for Apple's graphics chips, on MLX, so that a computer with 16 GB can do it:
//   - The weights are in 8 bits. They stay in their file, which the chip reads where it lies, so macOS can put away what is not in use.
//   - 8 x 8 words, two of time deep, are a window. The words lie window by window all the way through, so all of a window is in one piece, and
//     attention between windows is a kernel of its own (windows.h), which looks only at those that it has to.
//   - What never changes is worked out in the file: the prompt, the time step, and enlarging as part of the decoder's convolutions.
// Pictures come in enlarged to the finished size, and go out 16 at a time. What the network saw before goes on to count: up to six pictures of it
// everywhere, and up to twelve in five of its thirty layers, which look around in the whole picture.
#pragma once
#include <mlx/mlx.h> // (first: it has functions with the names of our macros)
#include "../util.h"
#include "windows.h"
#include <fcntl.h>
#include <optional>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

namespace lp {

namespace mx = mlx::core;
using A = mx::array;
using As = std::vector<A>;
using mx::Shape;

inline A half(float v) { return A(v, mx::float16); }
inline A real(float v) { return A(v, mx::float32); }
inline A as(const A& x, mx::Dtype t) { return mx::astype(x, t); }
inline A rows(const A& x, int a, int b) { Shape from(x.ndim(), 0), to = x.shape(); from[0] = a; to[0] = b; return mx::slice(x, from, to); }
inline A relu(const A& x) { return mx::maximum(x, half(0)); }
/// Hands work over to the chip, so that it always has the next piece at hand, and never more than three: all that is under way needs its memory at the same time.
inline void go(const A& x) { static std::deque<mx::Event> under; mx::async_eval(x); if (x.event().valid()) under.push_back(x.event()); while (under.size() > 2) { under.front().wait(); under.pop_front(); } }

/// Others need the chip more for now (redraw.cpp hears of it).
inline std::atomic<bool> resting{false};
inline void rest() { while (resting) std::this_thread::sleep_for(std::chrono::milliseconds(50)); }

/// The weights, by name. The file is laid out for this: every stage of the network on memory pages of its own.
class Weights {
 public:
  Weights() = default; Weights(const Weights&) = delete;
  ~Weights() { all_.clear(); mx::clear_cache(); if (at_) munmap(at_, size_); }
  bool open(const std::string& path, std::string& err) {
    const int fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC); struct stat s; err = "The model can’t be read."; if (fd < 0 || fstat(fd, &s) || s.st_size < 1 << 20) { if (fd >= 0) close(fd); return false; }
    size_ = (size_t)s.st_size; at_ = mmap(nullptr, size_, PROT_READ, MAP_SHARED, fd, 0); close(fd); if (at_ == MAP_FAILED) { at_ = nullptr; return false; }
    uint64_t n; memcpy(&n, at_, 8); Json head; const size_t page = (size_t)getpagesize(); if (n > size_ - 8 || (n + 8) % page || !Json::parse(std::string((const char*)at_ + 8, n), head)) return false;
    struct Part { std::string name; mx::Dtype type; Shape shape; size_t from, to; }; std::vector<Part> stage; const char* data = (const char*)at_ + 8 + n; const size_t all = size_ - 8 - n; size_t begins = 0;
    auto finish = [&](size_t end) { // two bytes are the smallest there is
      if (begins % page || end % page) return false; const A whole((void*)(data + begins), {(int)((end - begins) / 2)}, mx::uint16, [](void*) {});
      for (auto& p : stage) { const A x = mx::reshape(mx::view(mx::slice(whole, {(int)((p.from - begins) / 2)}, {(int)((p.to - begins) / 2)}), p.type), p.shape); all_.emplace(p.name, x); } stage.clear(); begins = end; return true;
    };
    for (auto& [name, v] : head.fields()) {
      if (name == "__metadata__") continue; const auto& o = v["data_offsets"].items(); if (o.size() != 2) return false; Part p{name, v["dtype"].str() == "U32" ? mx::uint32 : mx::float16, {}, (size_t)o[0].num(), (size_t)o[1].num()}; size_t count = p.type == mx::uint32 ? 4 : 2; for (auto& d : v["shape"].items()) { p.shape.push_back(d.integer()); count *= (size_t)d.integer(); }
      if (p.from > p.to || p.to > all) return false; if (name[0] == '_') { if (!finish(p.to)) return false; } else if (count == p.to - p.from) stage.push_back(std::move(p)); else return false; // (names with a line in front only fill up the page)
    }
    if (!stage.empty() && !finish(all)) return false; std::vector<A> v; for (auto& [k, x] : all_) v.push_back(x); mx::eval(v); err.clear(); return true;
  }
  const A& operator[](const std::string& n) const { auto it = all_.find(n); if (it == all_.end()) throw std::runtime_error("The model has no " + n); return it->second; }
  bool has(const std::string& n) const { return all_.count(n); }
 private:
  std::unordered_map<std::string, A> all_; void* at_ = nullptr; size_t size_ = 0;
};

/// The last stage: makes pictures of what the network says, with the pictures that came in as a guide.
class Painter {
 public:
  explicit Painter(const Weights& w) : w_(w) {}
  void begin() { mem_.clear(); }
  /// `z`: (4, h, w, 16), four of them in time, each for 8 x 8 pixels of four pictures; `v`: those 16 pictures, (16, 8 h, 8 w, 3). The finished ones are given one by one.
  void make(const A& z, const A& v, const std::function<void(int, const A&)>& out) {
    const int H = z.shape(1), W = z.shape(2); A c = mx::reshape(mx::transpose(mx::reshape(v, {4, 4, H, 8, W, 8, 3}), {0, 2, 4, 6, 1, 3, 5}), {4, H, W, 768}), x = mx::concatenate({c, z}, -1);
    x = mx::tanh(x / half(3)) * half(3); go(x);
    for (int i = 0; i < 4; i++) {
      A y = relu(conv(relu(conv(rows(x, i, i + 1), "1")), "3")); for (const char* n : {"5", "6", "7"}) y = memory(y, n); y = larger(y, "u1.0"); for (const char* n : {"11", "12", "13"}) y = memory(y, n);
      for (int t : {0, 1}) { rest(); A u = larger(y, t ? "u2.1" : "u2.0"); for (const char* n : {"17", "18", "19"}) u = memory(u, n); for (int j : {0, 1}) out(i * 4 + t * 2 + j, last(u, j ? "u3.1" : "u3.0")); }
    }
  }
 private:
  const Weights& w_; std::map<std::string, A> mem_;
  /// 3 x 3. Large pictures go band by band, each with the row before and after it.
  A conv(const A& x, const std::string& n, bool now = true) const {
    const std::string p = "dec." + n; const A& w = w_[p + ".weight"]; auto one = [&](const A& v) { const A y = mx::conv2d(v, w, {1, 1}, {1, 1}); return w_.has(p + ".bias") ? y + w_[p + ".bias"] : y; }; if (!now) return one(x);
    const int H = x.shape(1), W = x.shape(2), C = x.shape(3), most = std::max(16, (int)(4e7 / ((double)W * C))), many = (H + most - 1) / most, band = (H + many - 1) / many; As parts;
    for (int a = 0; a < H; a += band) { const int b = std::min(H, a + band), a0 = std::max(0, a - 1), b0 = std::min(H, b + 1); const A y = many > 1 ? one(mx::slice(x, {0, a0, 0, 0}, {1, b0, W, C})) : one(x); parts.push_back(many > 1 ? mx::contiguous(mx::slice(y, {0, a - a0, 0, 0}, {1, b - a0, W, y.shape(3)})) : y); go(parts.back()); } return many > 1 ? mx::concatenate(parts, 1) : parts[0];
  }
  /// Twice as wide and high, with the convolution that follows.
  A larger(const A& x, const std::string& k) const { const A y = mx::conv2d(x, w_["dec." + k], {1, 1}, {1, 1}); go(y); const int N = y.shape(0), h = y.shape(1), w = y.shape(2), C = y.shape(3) / 4; return mx::reshape(mx::transpose(mx::reshape(y, {N, h, w, 2, 2, C}), {0, 1, 3, 2, 4, 5}), {N, 2 * h, 2 * w, C}); }
  /// A picture together with the one before it.
  A memory(const A& x, const std::string& n) {
    auto it = mem_.find(n); const A before = it == mem_.end() ? mx::zeros_like(x) : it->second; mem_.insert_or_assign(n, x); A y = relu(conv(mx::concatenate({x, before}, -1), n + ".conv.0")); y = relu(conv(y, n + ".conv.2")); y = relu(conv(y, n + ".conv.4") + x); go(y); return y;
  }
  /// From half the size to a finished picture (H, W, 3), band by band. What is next to a band counts for its edge.
  A last(const A& y, const std::string& k) const {
    const int H = y.shape(1), W = y.shape(2), band = std::max(8, 30720 / W); As parts;
    for (int a = 0; a < H; a += band) {
      const int b = std::min(H, a + band), a0 = std::max(0, a - 3), b0 = std::min(H, b + 3); A x = relu(larger(mx::slice(y, {0, a0, 0, 0}, {1, b0, W, y.shape(3)}), k)); x = conv(relu(conv(x, "24")), "26", false);
      parts.push_back(mx::reshape(mx::slice(x, {0, 2 * (a - a0), 0, 0}, {1, 2 * (b - a0), 2 * W, 3}), {2 * (b - a), 2 * W, 3})); go(parts.back());
    }
    A o = (parts.size() > 1 ? mx::concatenate(parts, 0) : parts[0]) * half(2) - half(1); return o;
  }
};

class Net {
 public:
  /// The size of the finished pictures; both are multiples of 128. `look`: with more windows than this in a step of time, each looks at as many as with this number.
  Net(const Weights& w, int width, int height, double look = 60) : w_(w), paint_(w), W_(width), H_(height), tw_(width / 16), th_(height / 16), S_(tw_ / 8 * (th_ / 8)) {
    const int nw = tw_ / 8, nh = th_ / 8, n = 4 * th_ * tw_; std::vector<int> order, back((size_t)n); // the words, window by window
    for (int t = 0; t < 2; t++) for (int r = 0; r < nh; r++) for (int c = 0; c < nw; c++) for (int f = 0; f < 2; f++) for (int y = 0; y < 8; y++) for (int x = 0; x < 8; x++) { back[(size_t)(((t * 2 + f) * th_ + r * 8 + y) * tw_ + c * 8 + x)] = (int)order.size(); order.push_back(((t * 2 + f) * th_ + r * 8 + y) * tw_ + c * 8 + x); }
    order_ = A(order.data(), {n}, mx::int32); back_ = A(back.data(), {n}, mx::int32); where_ = std::move(order);
    auto near = [&](int reach) { std::vector<uint8_t> m; for (int a = 0; a < S_; a++) for (int b = 0; b < S_; b++) m.push_back(std::abs(a / nw - b / nw) <= reach && std::abs(a % nw - b % nw) <= reach); return A(m.data(), {S_, S_}, mx::uint8); };
    const A next = near(1), none = mx::zeros({S_, S_}, mx::uint8); for (bool old : {false, true}) { const A one = mx::concatenate({none, none, old ? next : none, next, next}, 1); next_.push_back(mx::expand_dims(mx::concatenate({one, one}, 0), 0)); } wide_ = as(near(5), mx::bool_);
    most_ = (double)S_ * S_ * 2.5 * std::min(1.0, look / S_) - 1; // how many pairs of windows count
    for (int b = 0; b < 30; b++) { const std::string p = "b" + std::to_string(b) + ".cross."; auto split = [](const A& x) { return mx::expand_dims(mx::transpose(mx::reshape(x, {-1, 12, 128}), {1, 0, 2}), 0); }; words_.push_back({split(rms(line(w_["context"], p + "k"), w_[p + "norm_k"])), split(line(w_["context"], p + "v"))}); }
    std::vector<float> m(62, 0.f); m[61] = std::log(451.f); many_ = as(A(m.data(), {62}, mx::float32), mx::float16); As all{order_, back_, many_, wide_, next_[0], next_[1]}; for (auto& [k, v] : words_) { all.push_back(k); all.push_back(v); } mx::eval(all);
    attend_ = mx::fast::metal_kernel("beryl_windows", {"q", "k0", "k1", "k2", "k3", "k4", "v0", "v1", "v2", "v3", "v4", "mask", "first"}, {"out"}, kWindows, kWindowsHead); begin();
  }
  /// What comes next has nothing to do with what was before.
  void begin() { old_.assign(30, {}); count_ = 0; seen1_.clear(); seen2_.clear(); paint_.begin(); }
  /// Picture `i` since begin(): (H, W, 3), from -1 to 1.
  using Take = std::function<A(int)>;
  /// Does the next 16 pictures (the first time 13, up to number 12), and needs those up to four further on. `seed`: the same one gives the same
  /// pictures. Without `out` it only takes in what they show. Each finished picture comes with its number.
  void next(const Take& take, uint64_t seed, const std::function<void(int, const A&)>& out, const std::atomic<bool>& stop) {
    const int j = count_; if (!j) read({take(0)}); As c; for (int i = 0; i < 4 && !stop; i++) { As four; for (int k = 0; k < 4; k++) four.push_back(take(16 * j + 4 * i + k + 1)); c.push_back(*read(four)); go(c.back()); } if (stop) return;
    const A noise = as(mx::random::normal({4, H_ / 8, W_ / 8, 16}, mx::float32, std::nullopt, std::nullopt, mx::random::key(seed)), mx::float16), z = dream(noise, mx::concatenate(c, 0), stop); c.clear(); count_++; if (stop) return; mx::eval(z); if (!out) return;
    As v; for (int i = 16 * j - 3; i < 16 * j + 13; i++) v.push_back(take(std::max(0, i))); paint_.make(z, mx::stack(v, 0), [&](int i, const A& x) { if (!stop && 16 * j - 3 + i >= 0) out(16 * j - 3 + i, x); });
  }
  /// For tests: what the network says to this noise, and its pictures.
  A say(const A& noise, const A& cond) { const std::atomic<bool> go{false}; const A z = dream(noise, cond, go); count_++; mx::eval(z); return z; }
  std::optional<A> read(const As& v) { // the blurred pictures: four, or the very first one alone
    As f; for (auto& x : v) f.push_back(mx::reshape(mx::transpose(mx::reshape(x, {th_, 16, tw_, 16, 3}), {0, 2, 4, 1, 3}), {th_, tw_, 768})); const bool first = seen1_.empty(); if (first) { f = As(4, f[0]); seen1_ = {f[0], f[0]}; }
    As a = seen1_; a.insert(a.end(), f.begin(), f.end()); seen1_ = {a[4], a[5]}; As o; for (int i : {0, 2}) o.push_back(around(mx::concatenate({a[(size_t)i], a[(size_t)i + 1], a[(size_t)i + 2], a[(size_t)i + 3]}, -1), "1")); if (first) { seen2_ = o; mx::eval(seen1_[0], seen2_[0], seen2_[1]); return std::nullopt; }
    const A all = mx::concatenate({seen2_[0], seen2_[1], o[0], o[1]}, -1); seen2_ = o; return line(mx::reshape(around(all, "2"), {-1, 3072}), "proj.out");
  }
 private:
  static constexpr int kSlab = 32; // windows whose words go through a layer together: enough to be quick, few enough that the screen never waits
  struct Slot { A k, v, mean; };   // the keys and values of one step of time, and the average key of each window
  const Weights& w_; Painter paint_; int W_, H_, tw_, th_, S_ /* windows in a step of time */, count_ = 0; double most_; A order_{0}, back_{0}, wide_{0}, many_{0}; As next_; std::vector<int> where_; std::vector<std::pair<A, A>> words_; std::vector<std::vector<Slot>> old_; As seen1_, seen2_; mx::fast::CustomKernelFunction attend_;

  A line(const A& x, const std::string& n) const { const A &w = w_[n + ".weight"], &b = w_[n + ".bias"]; if (w.dtype() == mx::float16) return mx::addmm(b, x, mx::transpose(w)); return mx::quantized_matmul(x, w, w_[n + ".scales"], w_[n + ".biases"], true, 64, 8) + b; }
  static A rms(const A& x, const A& w) { return mx::fast::rms_norm(x, w, 1e-6f); }
  static A even(const A& x, const A& scale, const A& move) { static const auto f = mx::compile([](const As& i) -> As { return {i[0] * (half(1) + i[1]) + i[2]}; }, true); return f({mx::fast::layer_norm(x, std::nullopt, std::nullopt, 1e-6f), scale, move})[0]; }
  static A gelu(const A& x) { static const auto f = mx::compile([](const As& i) -> As { const A& x = i[0]; return {half(0.5f) * x * (half(1) + mx::tanh(half(0.7978845608f) * (x + half(0.044715f) * x * x * x)))}; }, true); return f({x})[0]; }
  /// Where a word is, as a turn of its numbers.
  static A turn(const A& x, const A& cos, const A& sin) {
    static const auto f = mx::compile([](const As& i) -> As { return {i[0] * i[2] - i[1] * i[3], i[1] * i[2] + i[0] * i[3]}; }, true); const As p = mx::split(as(mx::reshape(x, {-1, 12, 64, 2}), mx::float32), 2, -1), o = f({p[0], p[1], cos, sin}); return as(mx::reshape(mx::concatenate(o, -1), {-1, 1536}), mx::float16);
  }
  std::pair<A, A> places(int chunk) const {
    std::vector<float> c, s; c.reserve(where_.size() * 64); s.reserve(where_.size() * 64); std::vector<double> f[2]; for (int d : {0, 1}) for (int i = 0; i < 22 - d; i++) f[d].push_back(std::pow(10000.0, -(double)i / (22 - d)));
    auto table = [&](int n, double first, const std::vector<double>& by) { std::vector<float> r; for (int i = 0; i < n; i++) for (double x : by) { r.push_back((float)std::cos((first + i) * x)); r.push_back((float)std::sin((first + i) * x)); } return r; };
    const auto t = table(4, 4.0 * chunk, f[0]), y = table(th_, 0, f[1]), x = table(tw_, 0, f[1]); auto add = [&](const std::vector<float>& v, int at, int n) { for (int i = 0; i < n; i++) { c.push_back(v[(size_t)((at * n + i) * 2)]); s.push_back(v[(size_t)((at * n + i) * 2 + 1)]); } };
    for (int i : where_) { add(t, i / (th_ * tw_), 22); add(y, i / tw_ % th_, 21); add(x, i % tw_, 21); } const Shape shape{(int)where_.size(), 1, 64, 1}; return {A(c.data(), shape, mx::float32), A(s.data(), shape, mx::float32)};
  }
  /// A convolution over the nine places around each word, as nine products. x: (h, w, four steps of time behind each other).
  A around(const A& x, const std::string& n) const {
    auto edge = [](int s) { std::vector<int> v; for (int i = -1; i <= s; i++) v.push_back(clampv(i, 0, s - 1)); return A(v.data(), {s + 2}, mx::int32); }; const std::string p = "proj.conv" + n; const int c = x.shape(2); const A big = mx::take(mx::take(x, edge(th_), 0), edge(tw_), 1), &w = w_[p + ".weight"], &sc = w_[p + ".scales"], &bi = w_[p + ".biases"]; A o = w_[p + ".bias"];
    auto part = [](const A& a, int i) { return mx::reshape(rows(a, i, i + 1), {a.shape(1), a.shape(2)}); };
    for (int i = 0; i < 9; i++) o = o + mx::quantized_matmul(mx::reshape(mx::slice(big, {i / 3, i % 3, 0}, {i / 3 + th_, i % 3 + tw_, c}), {-1, c}), part(w, i), part(sc, i), part(bi, i), true, 64, 8);
    o = as(o, mx::float32); o = o / mx::maximum(mx::sqrt(mx::sum(o * o, -1, true)), real(1e-12f)) * w_["proj.norm" + n]; return as(mx::reshape(o * mx::sigmoid(o), {th_, tw_, -1}), mx::float16);
  }
  /// For the layers that look around in the whole picture: which windows each window looks at. The best ones by their averages.
  A choose(const A& q, const std::vector<Slot>& slots) const {
    const int n = (int)slots.size(), all = n * S_; As means; for (auto& s : slots) means.push_back(s.mean); const A qa = mx::transpose(mx::mean(as(mx::reshape(q, {-1, 128, 12, 128}), mx::float32), 1), {1, 0, 2}), ka = mx::transpose(mx::concatenate(means, 0), {1, 2, 0}), may = mx::tile(wide_, {2, n});
    const A s = mx::softmax(mx::where(may, mx::matmul(qa, ka) * real(0.08838834764831845f), real(-INFINITY)), -1), sorted = mx::sort(mx::reshape(s, {12, -1}), -1); const int total = 2 * S_ * all, at = total - 1 - std::min(total - 1, (int)most_);
    const A good = mx::logical_and(mx::greater(s, mx::reshape(mx::slice(sorted, {0, at}, {12, at + 1}), {12, 1, 1})), may), none = mx::logical_not(mx::any(good, -1, true)), one = mx::equal(mx::arange(0, all, mx::int32), as(mx::argmax(as(may, mx::uint8), -1, true), mx::int32));
    const A sees = as(mx::logical_or(good, mx::logical_and(none, one)), mx::uint8); return n == 5 ? sees : mx::concatenate({mx::zeros({12, 2 * S_, (5 - n) * S_}, mx::uint8), sees}, -1);
  }
  A layer(int b, const A& x, const A& cos, const A& sin) {
    const std::string p = "b" + std::to_string(b) + "."; const bool whole = b % 6 == 0 && b < 25; auto& old = old_[(size_t)b]; const A& m = w_[p + "mod"]; auto mod = [&](int i) { return rows(m, i, i + 1); }; const int per = S_ * 128, all = 2 * S_; static const A nothing = mx::zeros({128}, mx::float16);
    A a = even(x, mod(1), mod(0)); const A q = turn(rms(line(a, p + "self.q"), w_[p + "self.norm_q"]), cos, sin); auto slots = old;
    for (int i : {0, 1}) { const A h = rows(a, i * per, (i + 1) * per), k = turn(rms(line(h, p + "self.k"), w_[p + "self.norm_k"]), rows(cos, i * per, (i + 1) * per), rows(sin, i * per, (i + 1) * per)); slots.push_back({k, line(h, p + "self.v"), whole ? mx::mean(as(mx::reshape(k, {-1, 128, 12, 128}), mx::float32), 1) : nothing}); }
    const A sees = whole ? choose(q, slots) : next_[old.empty() ? 0 : 1]; As in{q}; for (int v : {0, 1}) for (int i = 0; i < 5; i++) { const int at = i - (5 - (int)slots.size()); in.push_back(at < 0 ? nothing : v ? slots[(size_t)at].v : slots[(size_t)at].k); } in.push_back(sees); in.push_back(A(0)); As out;
    for (int first = 0; first < all; first += kSlab) {
      const int n = std::min(kSlab, all - first), from = first * 128, to = (first + n) * 128; in[0] = rows(q, from, to); in.back() = A(first); const A o = attend_(in, {{n * 128, 1536}}, {mx::float16}, {n * 512, 12, 1}, {256, 1, 1}, {{"HEADS", 12}, {"WINDOWS", S_}}, std::nullopt, false, {})[0]; A y = rows(x, from, to) + mod(2) * line(o, p + "self.o");
      a = mx::fast::layer_norm(y, w_[p + "norm.weight"], w_[p + "norm.bias"], 1e-6f); const A cq = mx::expand_dims(mx::transpose(mx::reshape(rms(line(a, p + "cross.q"), w_[p + "cross.norm_q"]), {-1, 12, 128}), {1, 0, 2}), 0); // the prompt; its 451 empty words are the same, and count as one with that weight
      const A c = mx::fast::scaled_dot_product_attention(cq, words_[(size_t)b].first, words_[(size_t)b].second, 0.08838834764831845f, -1, "array", many_); y = y + line(mx::reshape(mx::transpose(mx::squeeze(c, 0), {1, 0, 2}), {-1, 1536}), p + "cross.o");
      y = y + mod(5) * line(gelu(line(even(y, mod(4), mod(3)), p + "up")), p + "down"); out.push_back(y); go(y); rest();
    }
    const size_t keep = whole ? 3 : 1; if (slots.size() > keep) slots.erase(slots.begin(), slots.end() - (long)keep); old = std::move(slots); return out.size() > 1 ? mx::concatenate(out, 0) : out[0];
  }
  A dream(const A& noise, const A& cond, const std::atomic<bool>& stop) {
    A x = mx::take(line(mx::reshape(mx::transpose(mx::reshape(noise, {4, th_, 2, tw_, 2, 16}), {0, 1, 3, 5, 2, 4}), {-1, 64}), "patch") + cond, order_, 0); const auto [cos, sin] = places(count_);
    for (int b = 0; b < 30 && !stop; b++) { x = layer(b, x, cos, sin); go(x); }
    const A& m = w_["head.mod"]; x = mx::take(line(even(x, rows(m, 1, 2), rows(m, 0, 1)), "head"), back_, 0); return noise - mx::reshape(mx::transpose(mx::reshape(x, {4, th_, tw_, 2, 2, 16}), {0, 1, 3, 2, 4, 5}), noise.shape());
  }
};

}  // namespace lp
