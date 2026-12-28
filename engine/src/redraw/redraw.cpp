// SPDX-License-Identifier: AGPL-3.0
// beryl-redraw: draws the pictures of a video again, larger and with their details, with FlashVSR+ (net.h). A program of its own, because it needs
// some gigabytes of memory, which are free again the moment it ends.
//
//   beryl-redraw --model FILE --from 640x360 --to 1280x720 [--bits 8] [--out 10] [--matrix 709] [--full 0] [--shift 0.25,0] [--first 0] [--warm 0]
//
// At its input come the pictures, each after the letter P: grey, then both colours in turn at half the size, 4:2:0, in 8 bits, or in 10 at the top of
// 16; after the last one the letter E. An input that just ends means that nobody wants them any more. At its output the finished ones come in the
// same way, without a letter. `first`: which 16 pictures of the whole these are, so that a video which was left off goes on as it would have;
// `warm`: how many times 16 are only there to be seen, to go on from: the first picture that comes out is number 16 * warm - 3. While others need the
// graphics chip more it rests: from the signal SIGUSR1 to SIGUSR2.
//
//   beryl-redraw --check      only sees whether it can work here: it has the graphics chip multiply something, and compares it with the processor
#include "net.h"
#include "../system.h"
#include <csignal>

namespace lp {
namespace {

struct Size { int w = 0, h = 0; };

/// Pictures as they are in a video, and as the network wants them: red, green and blue from -1 to 1, enlarged, with sides that are multiples of 128.
class Colours {
 public:
  Size in, to, all; int bits, out; // `all`: with what is added on the right and at the bottom, the last pixels again
  Colours(Size in, Size to, int bits, int out, int matrix, bool full, double left, double up) : in(in), to(to), all{(to.w + 127) / 128 * 128, (to.h + 127) / 128 * 128}, bits(bits), out(out) {
    kr_ = matrix == 601 ? 0.299f : matrix == 2020 ? 0.2627f : 0.2126f; kb_ = matrix == 601 ? 0.114f : matrix == 2020 ? 0.0593f : 0.0722f; full_ = full; const double sx = (double)in.w / to.w, sy = (double)in.h / to.h;
    const Size ic = small(in), oc = small(to); x_ = table(to.w, all.w, in.w, sx / 2 - 0.5, sx); y_ = table(to.h, all.h, in.h, sy / 2 - 0.5, sy); cx_ = table(to.w, all.w, ic.w, sx / 4 - 0.5 + left, sx / 2); cy_ = table(to.h, all.h, ic.h, sy / 4 - 0.5 + up, sy / 2);
    dx_ = table(oc.w, oc.w, to.w, 0.5 - 2 * left, 2); dy_ = table(oc.h, oc.h, to.h, 0.5 - 2 * up, 2); lx_ = soft(all.w); ly_ = soft(all.h); x_ = mx::transpose(x_); cx_ = mx::transpose(cx_); dx_ = mx::transpose(dx_); lx_ = mx::transpose(lx_); mx::eval(x_, y_, cx_, cy_, dx_, dy_, lx_, ly_);
  }
  static size_t bytes(Size s, int bits) { const Size c = small(s); return ((size_t)s.w * (size_t)s.h + 2 * (size_t)c.w * (size_t)c.h) * (bits > 8 ? 2 : 1); }
  A enlarge(const std::vector<uint8_t>& p) const {
    const Size c = small(in); const auto [black, white, middle, wide] = range(bits); const auto t = bits > 8 ? mx::uint16 : mx::uint8; auto plane = [&](size_t from, Shape s) { return as(bits > 8 ? A((const uint16_t*)p.data() + from, s, t) : A(p.data() + from, s, t), mx::float32); };
    const A y = mx::matmul(mx::matmul(y_, (plane(0, {in.h, in.w}) - real(black)) / real(white - black)), x_), both = mx::transpose((plane((size_t)in.w * (size_t)in.h, {c.h, c.w, 2}) - real(middle)) / real(wide), {2, 0, 1}), uv = mx::matmul(mx::matmul(cy_, both), cx_), u = mx::reshape(rows(uv, 0, 1), {all.h, all.w}), v = mx::reshape(rows(uv, 1, 2), {all.h, all.w});
    const float kg = 1 - kr_ - kb_; const A rgb = mx::stack({y + real(2 * (1 - kr_)) * v, y - real(2 * (1 - kb_) * kb_ / kg) * u - real(2 * (1 - kr_) * kr_ / kg) * v, y + real(2 * (1 - kb_)) * u}, -1); return as(mx::clip(rgb * real(2) - real(1), real(-1), real(1)), mx::float16);
  }
  /// `like`: the picture that came in, enlarged. It says how bright and in which colour a place is on the whole; the network's picture gives the details.
  std::vector<uint8_t> finish(const A& x, const A& like) const {
    auto planes = [](const A& a) { return mx::transpose(as(a, mx::float32), {2, 0, 1}); }; const A made = planes(x), low = mx::matmul(mx::matmul(ly_, planes(like) - made), lx_), rgb = mx::clip((mx::slice(made + low, {0, 0, 0}, {3, to.h, to.w}) + real(1)) * real(0.5f), real(0), real(1)); auto one = [&](int i) { return mx::reshape(rows(rgb, i, i + 1), {to.h, to.w}); };
    const A r = one(0), g = one(1), b = one(2), y = real(kr_) * r + real(1 - kr_ - kb_) * g + real(kb_) * b, uv = mx::matmul(mx::matmul(dy_, mx::stack({(b - y) / real(2 * (1 - kb_)), (r - y) / real(2 * (1 - kr_))}, 0)), dx_); const auto [black, white, middle, wide] = range(out);
    const auto t = out > 8 ? mx::uint16 : mx::uint8; const float unit = out > 8 ? 64 : 1, most = out > 8 ? 1023 : 255; auto whole = [&](const A& v) { return as(mx::clip(mx::round(v / real(unit)), real(0), real(most)) * real(unit), t); }; const A gy = mx::contiguous(whole(y * real(white - black) + real(black))), gc = mx::contiguous(mx::transpose(whole(uv * real(wide) + real(middle)), {1, 2, 0})); mx::eval(gy, gc);
    std::vector<uint8_t> p(bytes(to, out)); memcpy(p.data(), gy.data<uint8_t>(), gy.nbytes()); memcpy(p.data() + gy.nbytes(), gc.data<uint8_t>(), gc.nbytes()); return p;
  }
 private:
  float kr_, kb_; bool full_; A x_{0}, y_{0}, cx_{0}, cy_{0}, dx_{0}, dy_{0}, lx_{0}, ly_{0};
  static Size small(Size s) { return {(s.w + 1) / 2, (s.h + 1) / 2}; }
  struct Range { float black, white, middle, wide; };
  Range range(int b) const { const float u = b > 8 ? 256 : 1; if (full_) return {0, b > 8 ? 65472.f : 255.f, 128 * u, b > 8 ? 65472.f : 255.f}; return {16 * u, 235 * u, 128 * u, 224 * u}; } // (10 bits at the top of 16 are the same numbers times 256)
  /// How `n` pixels are made of `m`: number i is at the place first + i * step among them. Bicubic; when it gets smaller, of all that is in between.
  static A table(int n, int all, int m, double first, double step) {
    std::vector<float> t((size_t)all * (size_t)m); const double s = std::max(1.0, step); auto cubic = [](double x) { x = std::fabs(x); return x < 1 ? (1.5 * x - 2.5) * x * x + 1 : x < 2 ? ((-0.5 * x + 2.5) * x - 4) * x + 2 : 0; };
    for (int i = 0; i < all; i++) { const double at = first + std::min(i, n - 1) * step; double sum = 0; for (int k = (int)std::floor(at - 2 * s); k <= (int)std::ceil(at + 2 * s); k++) sum += cubic((k - at) / s); for (int k = (int)std::floor(at - 2 * s); k <= (int)std::ceil(at + 2 * s); k++) t[(size_t)i * (size_t)m + (size_t)clampv(k, 0, m - 1)] += (float)(cubic((k - at) / s) / sum); } return A(t.data(), {all, m}, mx::float32);
  }
  /// What is left of `n` pixels in a row when all that is smaller than about 32 of them is taken away.
  static A soft(int n) {
    std::vector<float> a((size_t)n * (size_t)n), b(a.size()); for (int i = 0; i < n; i++) a[(size_t)i * (size_t)n + (size_t)i] = 1;
    for (int d = 1; d < 32; d *= 2) { for (int i = 0; i < n; i++) { const float *p = &a[(size_t)std::max(0, i - d) * (size_t)n], *q = &a[(size_t)i * (size_t)n], *r = &a[(size_t)std::min(n - 1, i + d) * (size_t)n]; float* o = &b[(size_t)i * (size_t)n]; for (int k = 0; k < n; k++) o[k] = (p[k] + 2 * q[k] + r[k]) / 4; } std::swap(a, b); } return A(a.data(), {n, n}, mx::float32);
  }
};

/// The pictures that come in, read ahead on a thread of its own.
class Arrivals {
 public:
  explicit Arrivals(size_t bytes) : bytes_(bytes) { std::thread([this] { read(); }).detach(); }
  /// Waits for picture `i`, or the end. How many there are by then.
  int wait(int i) { std::unique_lock<std::mutex> l(m_); cv_.wait(l, [&] { return end_ || base_ + (int)all_.size() > i; }); return base_ + (int)all_.size(); }
  /// Picture `i`; after the end the last one.
  std::shared_ptr<const std::vector<uint8_t>> at(int i) { std::lock_guard<std::mutex> l(m_); return all_[(size_t)clampv(i - base_, 0, (int)all_.size() - 1)]; }
  /// Those before `i` are not needed any more.
  void drop(int i) { { std::lock_guard<std::mutex> l(m_); while (base_ < i && all_.size() > 1) { all_.pop_front(); base_++; } } cv_.notify_all(); }
 private:
  size_t bytes_; std::mutex m_; std::condition_variable cv_; std::deque<std::shared_ptr<const std::vector<uint8_t>>> all_; int base_ = 0; bool end_ = false;
  void read() {
    for (int c; (c = getc(stdin)) == 'P';) { auto p = std::make_shared<std::vector<uint8_t>>(bytes_); if (fread(p->data(), 1, bytes_, stdin) != bytes_) _exit(0); std::unique_lock<std::mutex> l(m_); cv_.wait(l, [&] { return all_.size() < 40; }); all_.push_back(std::move(p)); l.unlock(); cv_.notify_all(); }
    if (feof(stdin) || ferror(stdin)) _exit(0); { std::lock_guard<std::mutex> l(m_); end_ = true; } cv_.notify_all(); if (getc(stdin) == EOF) _exit(0); // (it stays open until all is done)
  }
};

int check() {
  constexpr int n = 96; std::vector<float> v(n * n); for (int i = 0; i < n * n; i++) v[(size_t)i] = std::sin(0.1f * (float)i); double own = 0; for (int i = 0; i < n; i++) for (int j = 0; j < n; j++) { double p = 0; for (int k = 0; k < n; k++) p += (double)v[(size_t)(i * n + k)] * v[(size_t)(j * n + k)]; own += p * v[(size_t)(i * n + j)]; }
  const A a(v.data(), {n, n}, mx::float32); const double chip = mx::sum(mx::matmul(a, mx::transpose(a)) * a).item<float>(); const auto& about = mx::device_info(); const auto name = about.find("device_name"); const std::string* is = name == about.end() ? nullptr : std::get_if<std::string>(&name->second);
  const bool same = std::fabs(chip - own) < 0.01 * std::fabs(own); printf("%s: %s, %.3f and %.3f\n", is ? is->c_str() : "the graphics chip", same ? "works" : "is wrong", chip, own); fflush(stdout); return !same;
}

int run(int argc, char** argv) {
  if (argc == 2 && !strcmp(argv[1], "--check")) return check();
  std::map<std::string, std::string> a{{"bits", "8"}, {"out", "8"}, {"matrix", "709"}, {"full", "0"}, {"shift", "0.25,0"}, {"first", "0"}, {"warm", "0"}, {"memory", "0"}, {"look", "60"}, {"say", "0"}}; for (int i = 1; i + 1 < argc; i += 2) a[argv[i] + (strncmp(argv[i], "--", 2) ? 0 : 2)] = argv[i + 1];
  auto size = [&](const char* k) { Size s; if (sscanf(a[k].c_str(), "%dx%d", &s.w, &s.h) != 2 || s.w < 16 || s.h < 16 || s.w > 8192 || s.h > 8192) throw std::runtime_error(std::string("What is --") + k + "?"); return s; }; double left = 0.25, up = 0; sscanf(a["shift"].c_str(), "%lf,%lf", &left, &up);
  signal(SIGUSR1, [](int) { resting = true; }); signal(SIGUSR2, [](int) { resting = false; }); sigset_t both; sigemptyset(&both); sigaddset(&both, SIGUSR1); sigaddset(&both, SIGUSR2); pthread_sigmask(SIG_UNBLOCK, &both, nullptr);
  const int fd = takeOutput(); mx::set_cache_limit((size_t)3e8); if (const double g = atof(a["memory"].c_str()); g > 0) mx::set_memory_limit((size_t)(g * 1e9)); const bool say = a["say"] == "1"; const double t0 = now(); auto gb = [](size_t n) { return (double)n / 1e9; };
  Weights w; std::string err; if (!w.open(a["model"], err)) throw std::runtime_error(err); const Colours c(size("from"), size("to"), atoi(a["bits"].c_str()), atoi(a["out"].c_str()), atoi(a["matrix"].c_str()), a["full"] == "1", left, up); Net net(w, c.all.w, c.all.h, atof(a["look"].c_str())); if (say) logf("%d x %d, ready after %.1f s, %.2f GB", c.all.w, c.all.h, now() - t0, gb(mx::get_active_memory()));
  Arrivals in(Colours::bytes(c.in, c.bits)); const int warm = atoi(a["warm"].c_str()); const uint64_t first = strtoull(a["first"].c_str(), nullptr, 10); std::atomic<bool> stop{false};
  for (int j = 0;; j++) {
    const int from = 16 * j - 3, have = in.wait(16 * j + 16); if (have <= std::max(0, from)) break; mx::reset_peak_memory(); const double t = now(); double drawn = 0; // no more pictures than came
    const Net::Take take = [&](int i) { return c.enlarge(*in.at(i)); }; const std::function<void(int, const A&)> out = [&](int i, const A& x) { if (!drawn) drawn = now(); if (j < warm || i >= have || stop) return; const auto p = c.finish(x, take(i)); if (!writeAll(fd, p.data(), p.size())) stop = true; };
    net.next(take, first + (uint64_t)j, j + 1 < warm ? nullptr : out, stop); if (stop) break; in.drop(from + 16); if (say) logf("%d: %.2f s, %.2f s of it for the pictures; at most %.2f GB, %.2f GB stay", j, now() - t, drawn ? now() - drawn : 0, gb(mx::get_peak_memory()), gb(mx::get_active_memory()));
  }
  return 0;
}

}  // namespace
}  // namespace lp

int main(int argc, char** argv) {
  lp::startProgram(true); int r = 1; try { r = lp::run(argc, argv); } catch (const std::exception& e) { fprintf(stderr, "%s\n", e.what()); } fflush(stderr); _exit(r); // (what it holds need not be taken apart first)
}
