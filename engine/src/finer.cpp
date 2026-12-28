// SPDX-License-Identifier: AGPL-3.0
#include "finer.h"
#include "clean.h"
#include "eight.h"
#include <algorithm>

namespace lp {

namespace {
constexpr int kSizes[][2] = {{336, 256}, {368, 304}, {496, 376}, {656, 376}, {736, 592}, {864, 496}}, kShare = 16; // the squares that the network takes; where several are needed, so much of each is only for its neighbour
constexpr double kPixels = 460e3;   // a large picture is made smaller, so that the network has no more than this: it is quicker, and what coarse storing does to such a picture is larger, too
constexpr float kPart = 0.5f;       // how much of what the network changes is taken: all of it would wipe out what it does not know
constexpr double kBusy = 0.55, kShared = 0.15; // while watching the network works for so much of the time, and when others need the chip, too
constexpr double kPatience = 0.04;  // and for a copy so many seconds for each picture
constexpr int kSeldom = 12;         // every how many pictures it sees one, at most
constexpr double kRun = 0.7;        // so many seconds one square may take: some drivers take a chip that works on something for longer for one that is stuck
constexpr int kNothing = 512;
struct Colours { float kr, kb, kg, rv, bu, black, range, wide; explicit Colours(const ColorInfo& c) { kr = c.matrix == 709 ? 0.2126f : c.matrix == 2020 ? 0.2627f : 0.299f; kb = c.matrix == 709 ? 0.0722f : c.matrix == 2020 ? 0.0593f : 0.114f; kg = 1 - kr - kb; rv = 2 * (1 - kr); bu = 2 * (1 - kb); black = c.full ? 0 : 64; range = c.full ? 1023 : 876; wide = c.full ? 1023 : 896; } };
}  // namespace

/// Smaller: the average of what lies there. Larger: what lies in between.
Finer::Side::Side(int in, int out) {
  const double k = (double)in / out, reach = std::max(1., k); n = k > 1 ? ((int)std::ceil(reach) * 2 + 3) / 4 * 4 : 2;
  for (int i = 0; i < out; i++) { const double c = (i + 0.5) * k - 0.5; const int a = (int)std::floor(c - reach) + 1; std::vector<double> v; double sum = 0; for (int u = 0; u < n; u++) { v.push_back(std::max(0., 1 - std::abs(a + u - c) / reach)); sum += v.back(); } from.push_back(a); for (double x : v) by.push_back((float)(x / sum)); }
}

/// Which squares cover the picture so that the network sees it as large as it can, with so many pixels in all, and in one square.
Finer::View Finer::look(int w, int h, double most, double one) {
  View v; double large = 0, least = 1e18; for (auto& s : kSizes) for (bool turned : {false, true}) for (int a = 1; a <= 8; a++) for (int d = 1; d <= 8; d++) {
    const double cost = a * d * (s[0] * s[1] + 20000.), k = std::min({1., (double)(s[turned] * a - 2 * kShare * (a - 1)) / w, (double)(s[!turned] * d - 2 * kShare * (d - 1)) / h}); if ((cost > most || s[0] * s[1] > one) && (a > 1 || d > 1 || &s != kSizes)) continue; if (k < large - 1e-6 || (k < large + 1e-6 && cost >= least)) continue;
    large = k; least = cost; auto even = [&](int n) { return k < 1 ? std::max(16, (int)(n * k + 1e-6) / 2 * 2) : n; }; v = {even(w), even(h), s[0], s[1], a, d, turned};
  }
  return v;
}

std::unique_ptr<Finer> Finer::make(Backend& be, int w, int h, int bits, double rate, bool live, bool others, std::string& err) {
  auto net = be.makeFiner(err); if (!net) return nullptr; const double speed = net->speed(); if (live && speed * 2 * kSeldom * kBusy / rate < kSizes[0][0] * kSizes[0][1]) { err = "This computer's graphics chip is too slow to draw them while a video plays."; return nullptr; }
  const View v = look(w, h, std::min(kPixels, live ? speed * kSeldom * kBusy / rate : 1e18), speed * kRun); std::unique_ptr<Finer> f(new Finer(be, v, w, h, bits, rate, live, others ? kShared : kBusy, std::move(net)));
  auto once = [&] { const double t = now(); return f->net_->run(v.W, v.H, f->x_.data(), f->y_.data()) ? (now() - t) * v.across * v.down : -1; }; if (once() < 0) { err = "The network for fine lines does not work on this computer."; return nullptr; }
  f->took_ = once(); f->pace(); logf("fine lines: %d x %d of %d x %d, every %d pictures", v.w, v.h, w, h, f->every_); f->th_ = std::thread([p = f.get()] { p->work(); }); return f;
}
Finer::Finer(Backend& be, const View& v, int w, int h, int bits, double rate, bool live, double share, std::unique_ptr<FinerNet> net) : Follower(v.w, v.h), be_(be), v_(v), fw_(w), fh_(h), bits_(bits), rate_(rate), share_(share), live_(live), less_(v.w < w || v.h < h), net_(std::move(net)),
  sx_(w, v.w), sy_(h, v.h), scx_((w + 1) / 2, (v.w + 1) / 2), scy_((h + 1) / 2, (v.h + 1) / 2), lx_(v.w, w), ly_(v.h, h), lcx_((v.w + 1) / 2, (w + 1) / 2), lcy_((v.h + 1) / 2, (h + 1) / 2), others_(2) { noise_ = 2; x_.assign((size_t)v.W * v.H * 3, 0.5f); y_.resize(x_.size()); }
Finer::~Finer() { { std::lock_guard<std::mutex> l(m_); stop_ = true; } cv_.notify_all(); if (th_.joinable()) th_.join(); }

/// Every how many pictures one goes through the network, by how long that takes. For a copy at most every second one, which is as good as each and flickers less.
void Finer::pace() { every_ = live_ ? clampv((int)std::ceil(took_ * rate_ / share_), 1, 2 * kSeldom) : clampv((int)std::ceil(took_ / kPatience), 2, kSeldom); }

void Finer::work() {
  std::unique_lock<std::mutex> l(m_); while (true) {
    cv_.wait(l, [&] { return stop_ || !jobs_.empty(); }); if (stop_) return; auto k = std::move(jobs_.front()); jobs_.pop_front(); l.unlock(); const double t = now(); const bool ok = draw(*k); const double took = now() - t; l.lock();
    k->done = true; k->bad = !ok; busy_--; took_ += 0.3 * (took - took_); pace(); cv_.notify_all();
  }
}

/// What the network changes in a picture.
bool Finer::draw(Key& k) {
  const Seen& s = *k.seen; const Colours q(k.color); const int w = w_, h = h_, W = v_.W, H = v_.H; const size_t n = (size_t)w * h; rgb_.resize(3 * n); sum_.assign(3 * n, 0.f); many_.assign(n, 0.f); const float gu = -q.bu * q.kb / q.kg, gv = -q.rv * q.kr / q.kg;
  hands().run(h, [&](int y) {
    const auto* l = (const uint16_t*)s.fine.at(0, y); const float cy = ((float)y + 0.5f) / 2 - 0.5f + shift_[1]; const int y0 = (int)std::floor(cy); const float fy = cy - (float)y0; const auto *a = (const uint16_t*)s.colours.at(0, y0), *b = (const uint16_t*)s.colours.at(0, y0 + 1); float *R = rgb_.data() + (size_t)y * w, *G = R + n, *B = G + n;
    for (int x = 0; x < w; x++) { const float cx = ((float)x + 0.5f) / 2 - 0.5f + shift_[0]; const int i = (int)std::floor(cx); const float fx = cx - (float)i; auto at = [&](int c) { return ((1 - fy) * ((1 - fx) * a[2 * i + c] + fx * a[2 * i + 2 + c]) + fy * ((1 - fx) * b[2 * i + c] + fx * b[2 * i + 2 + c]) - 512) / q.wide; }; const float Y = ((float)l[x] - q.black) / q.range, u = at(0), v = at(1); R[x] = clampv(Y + q.rv * v, 0.f, 1.f); G[x] = clampv(Y + gu * u + gv * v, 0.f, 1.f); B[x] = clampv(Y + q.bu * u, 0.f, 1.f); }
  });
  const int tw = v_.turned ? H : W, th = v_.turned ? W : H; auto place = [](int i, int all, int size, int square) { return all < 2 ? 0 : std::max(0, (int)std::lround((double)i * (size - square) / (all - 1))); };
  // How much a square counts at `v` of `square`: less and less where another one lies beside it.
  auto counts = [](int v, int i, int all, int square) { float c = 1; if (i > 0) c = std::min(c, ((float)v + 0.5f) / (2 * kShare)); if (i + 1 < all) c = std::min(c, ((float)(square - v) - 0.5f) / (2 * kShare)); return c; };
  for (int j = 0; j < v_.down; j++) for (int i = 0; i < v_.across; i++) {
    const int x0 = place(i, v_.across, w, tw), y0 = place(j, v_.down, h, th); hands().run(3 * H, [&](int r) { const float* from = rgb_.data() + (size_t)(r / H) * n; float* d = x_.data() + (size_t)r * W; const int v = r % H; for (int u = 0; u < W; u++) d[u] = from[(size_t)std::min(h - 1, y0 + (v_.turned ? u : v)) * w + std::min(w - 1, x0 + (v_.turned ? v : u))]; });
    { std::lock_guard<std::mutex> l(m_); if (stop_) return false; } if (!net_->run(W, H, x_.data(), y_.data())) return false;
    hands().run(std::min(th, h - y0), [&](int b) { const float cy = counts(b, j, v_.down, th); const size_t row = (size_t)(y0 + b) * w + x0; for (int a = 0; a < std::min(tw, w - x0); a++) { const float c = cy * counts(a, i, v_.across, tw); const size_t at = v_.turned ? (size_t)a * W + b : (size_t)b * W + a; many_[row + a] += c; for (size_t p = 0; p < 3; p++) sum_[p * n + row + a] += c * (y_[p * W * H + at] - x_[p * W * H + at]); } });
  }
  k.y.size(bw_ * 8, bh_ * 8, 2); k.c.size(bw_ * 4, bh_ * 4, 4); const float *R = sum_.data(), *G = R + n, *B = G + n; auto put = [](float v) { return (uint16_t)clampv(kNothing + (int)std::lround(v), 0, 1023); };
  hands().run(bh_ * 4, [&](int row) {
    for (int y = 2 * row; y < 2 * row + 2; y++) { auto* d = (uint16_t*)k.y.at(0, y); const size_t at = (size_t)std::min(y, h - 1) * w; for (int x = 0; x < bw_ * 8; x++) { const size_t i = at + (size_t)std::min(x, w - 1); d[x] = put((q.kr * R[i] + q.kg * G[i] + q.kb * B[i]) / many_[i] * q.range); } }
    auto* d = (uint16_t*)k.c.at(0, row); for (int x = 0; x < bw_ * 4; x++) { float u = 0, v = 0; for (int e = 0; e < 4; e++) { const size_t i = (size_t)std::min(2 * row + (e >> 1), h - 1) * w + (size_t)std::min(2 * x + (e & 1), w - 1); const float l = q.kr * R[i] + q.kg * G[i] + q.kb * B[i]; u += (B[i] - l) / many_[i]; v += (R[i] - l) / many_[i]; } d[2 * x] = put(u / 4 / q.bu * q.wide); d[2 * x + 1] = put(v / 4 / q.rv * q.wide); }
  });
  around(k.y, 1); around(k.c, 2); return true;
}

/// The picture as large as the network sees it: brightness, or colours.
void Finer::smaller(const Pixels& p, int which) {
  const Side &sx = which ? scx_ : sx_, &sy = which ? scy_ : sy_; const int each = 1 + which, w = which ? (fw_ + 1) / 2 : fw_, h = which ? (fh_ + 1) / 2 : fh_, W = which ? (w_ + 1) / 2 : w_, H = which ? (h_ + 1) / 2 : h_, row = W * each; small_[which].resize((size_t)row * H);
  const int side = sx.n + 2; many().run((H + 15) / 16, [&](int part) { // first the rows that make up one, then along it
    std::vector<float> room((size_t)((w + 2 * side) * each)); float* const v = room.data() + side * each; const auto sum = [](F4 a) { return (a[0] + a[1]) + (a[2] + a[3]); };
    for (int y = part * 16; y < std::min(H, part * 16 + 16); y++) {
      std::fill(v, v + w * each, 0.f); for (int u = 0; u < sy.n; u++) { const float k = sy.by[(size_t)(y * sy.n + u)]; if (k == 0) continue; const auto* __restrict r = (const uint16_t*)(p.data[which] + clampv(sy.from[(size_t)y] + u, 0, h - 1) * p.stride[which]); float* __restrict o = v; for (int x = 0; x < w * each; x++) o[x] += k * (float)r[x]; }
      for (int k = 1; k <= side; k++) for (int c = 0; c < each; c++) { v[c - k * each] = v[c]; v[(w - 1 + k) * each + c] = v[(w - 1) * each + c]; }
      uint16_t* d = small_[which].data() + (size_t)y * row; const auto put = [&](float x) { return (uint16_t)std::min(65535.f, x + 32); }; // the lowest 6 bits do not count
      for (int x = 0; x < W; x++) { const float *r = v + sx.from[(size_t)x] * each, *k = &sx.by[(size_t)(x * sx.n)]; F4 a{}, b{}; for (int u = 0; u < sx.n; u += 4) { const F4 f = load<F4>(k + u); if (which) { const F4 p = load<F4>(r + 2 * u), q = load<F4>(r + 2 * u + 4); a += __builtin_shufflevector(p, q, 0, 2, 4, 6) * f; b += __builtin_shufflevector(p, q, 1, 3, 5, 7) * f; } else a += load<F4>(r + u) * f; } d[x * each] = put(sum(a)); if (which) d[2 * x + 1] = put(sum(b)); }
    }
  });
}

bool Finer::push(const FramePtr& f, const Out& out) {
  if (f->width != fw_ || f->height != fh_ || f->color.bits < 10) return false; const Pixels p = be_.pixels(*f, false); if (!p.data[0]) return false; shift_[0] = p.shift[0] * (float)w_ / (float)fw_; shift_[1] = p.shift[1] * (float)h_ / (float)fh_; std::shared_ptr<Seen> s; for (auto& p : seen_) if (p.use_count() == 1) { std::atomic_thread_fence(std::memory_order_acquire); s = p; break; } if (!s) seen_.push_back(s = std::make_shared<Seen>()); // one that nobody needs any more
  if (less_) { Pixels q; for (int i = 0; i < 2; i++) { smaller(p, i); q.data[i] = (uint8_t*)small_[i].data(); q.stride[i] = (i ? (w_ + 1) / 2 * 2 : w_) * 2; } q.width = w_; q.height = h_; q.bits = 10; see<uint16_t>(q, *s); } else see<uint16_t>(p, *s);
  const int64_t n = count_++; line_.push_back({n, s, f}); if (n == due_) { auto k = std::make_shared<Key>(); k->n = n; k->seen = s; k->color = f->color; keys_.push_back(k); { std::lock_guard<std::mutex> l(m_); jobs_.push_back(k); busy_++; due_ = n + every_; } cv_.notify_all(); } return give(false, out);
}
bool Finer::finish(const Out& out) {
  if (!line_.empty() && line_.back().n - keys_.back()->n > 1) { auto k = std::make_shared<Key>(); k->n = line_.back().n; k->seen = line_.back().seen; k->color = line_.back().f->color; keys_.push_back(k); { std::lock_guard<std::mutex> l(m_); jobs_.push_back(k); busy_++; } cv_.notify_all(); }
  if (!give(true, out)) return false; keys_.clear(); count_ = due_ = 0; return true;
}

/// Makes what can be made by now. `over`: no more pictures come.
bool Finer::give(bool over, const Out& out) {
  while (!line_.empty()) {
    const Given& g = line_.front(); while (keys_.size() > 1 && keys_[1]->n <= g.n) keys_.pop_front(); const Key* a = keys_[0].get(); const Key* b = keys_.size() > 1 && a->n != g.n ? keys_[1].get() : nullptr; const bool alone = a->n == g.n || (live_ && !a->n); // while watching the first ones do not wait for the next one that the network sees
    if (!b && !alone && !over) return true; { std::unique_lock<std::mutex> l(m_); const auto there = [&] { return a->done && (!b || b->done || (alone && !over)); }; if (!there() && !over && busy_ < 2) return true; cv_.wait(l, [&] { return stop_ || there(); }); if (stop_ || a->bad || (b && b->done && b->bad)) return false; if (b && !b->done) b = nullptr; }
    if (!make(g, *a, b, out)) return false; line_.pop_front();
  }
  return true;
}

bool Finer::make(const Given& g, const Key& a, const Key* b, const Out& out) {
  const Seen& s = *g.seen; ColorInfo ci = g.f->color; ci.bits = bits_; const FramePtr o = be_.blank(*g.f, fw_, fh_, ci); if (!o) return false; const Pixels in = be_.pixels(*g.f, false), d = be_.pixels(*o, true); if (!d.data[0] || !in.data[0]) return false; const int row = bw_ * 8, cw = bw_ * 2, ch = bh_ * 2;
  // The changes come from one or two pictures. `part`: how much each of them counts, cell by cell.
  const Key* from[2] = {&a, b}; const int n = a.n == g.n ? 0 : b ? 2 : 1; std::vector<float> part[2]; const float late = b ? (float)(g.n - a.n) / (float)(b->n - a.n) : 0;
  if (n) {
    for (int i = 0; i < n; i++) { ready(others_[(size_t)i], true); moved_[i][0].resize((size_t)row * bh_ * 8); moved_[i][1].resize(moved_[i][0].size() / 2); part[i].resize((size_t)cw * ch); }
    many().run(n, [&](int i) { find(s, *from[i]->seen, others_[(size_t)i]); }); many().run(n * bh_, [&](int k) { const int i = k / bh_, j = k % bh_; fetch<uint16_t>(s, *from[i]->seen, others_[(size_t)i], j); bring(from[i]->y, from[i]->c, others_[(size_t)i], j, moved_[i][0].data() + (size_t)j * 8 * row, moved_[i][1].data() + (size_t)j * 4 * row); });
    many().run((ch + 15) / 16, [&](int band) { for (int y = band * 16; y < std::min(ch, band * 16 + 16); y++) for (int x = 0; x < cw; x++) {
      float m[2] = {0, 0}; for (int i = 0; i < n; i++) { const float* e = others_[(size_t)i].e.data(); float v = 0; for (int k = -1; k < 2; k++) { const float* r = e + (size_t)clampv(y + k, 0, ch - 1) * cw; v += (r[std::max(0, x - 1)] + 2 * r[x] + r[std::min(cw - 1, x + 1)]) * (k ? 1.f : 2.f); } m[i] = std::exp(-std::max(0.f, v / 16 / 32 - 1)); } // where it shows something else, its lines do not belong here
      const float p0 = m[0] * (1 - late), p1 = m[1] * late, all = p0 + p1, most = std::max(m[0], m[1]); for (int i = 0; i < n; i++) part[i][(size_t)y * cw + x] = all > 1e-4f ? most * (i ? p1 : p0) / all : 0;
    } });
  }
  for (int which = 0; which < 2; which++) {
    // All of the change, as large as the network sees the picture.
    const int H = which ? (h_ + 1) / 2 : h_, cells = which ? 2 : 4 /* rows of a cell */; auto& c = change_[which]; c.resize((size_t)row * H); many().run((H + 15) / 16, [&](int band) {
      std::vector<float> k((size_t)cw + 2); for (int y = band * 16; y < std::min(H, band * 16 + 16); y++) {
        float* v = c.data() + (size_t)y * row; if (!n) { const auto* r = (const uint16_t*)(which ? a.c : a.y).at(0, y); for (int x = 0; x < row; x++) v[x] = kPart * (float)((int)r[x] - kNothing); continue; }
        std::fill(v, v + row, 0.f); const float at = ((float)y + 0.5f) / (float)cells - 0.5f; const int y0 = clampv((int)std::floor(at), 0, ch - 1), y1 = std::min(ch - 1, y0 + 1); const float f = clampv(at - (float)y0, 0.f, 1.f);
        for (int i = 0; i < n; i++) { const float *p = part[i].data() + (size_t)y0 * cw, *q = part[i].data() + (size_t)y1 * cw; for (int x = 0; x < cw; x++) k[(size_t)x + 1] = kPart * ((1 - f) * p[x] + f * q[x]); k[0] = k[1]; k[(size_t)cw + 1] = k[(size_t)cw]; const uint16_t* r = moved_[i][which].data() + (size_t)y * row;
          for (int x = 0; x < cw; x++) { const float l = k[(size_t)x], m = k[(size_t)x + 1], e = k[(size_t)x + 2]; const float each[4] = {(3 * l + 5 * m) / 8, (l + 7 * m) / 8, (7 * m + e) / 8, (5 * m + 3 * e) / 8}, both[4] = {(l + 3 * m) / 4, (l + 3 * m) / 4, (3 * m + e) / 4, (3 * m + e) / 4}; const float* t = which ? both : each; for (int u = 0; u < 4; u++) v[4 * x + u] += t[u] * (float)((int)r[4 * x + u] - kNothing); } }
      }
    });
    // It is added to the picture itself.
    const int each = 1 + which, W = which ? (fw_ + 1) / 2 : fw_, full = which ? (fh_ + 1) / 2 : fh_; const Side &lx = which ? lcx_ : lx_, &ly = which ? lcy_ : ly_; const int edge = (which ? (w_ + 1) / 2 : w_) - 1; const bool deep = d.bits > 8; many().run((full + 15) / 16, [&](int band) {
      const int y0 = band * 16, y1 = std::min(full, y0 + 16), n = W * each; std::vector<float> v((size_t)n), wide; float add8[16]; int r0 = 0; const auto at = [&](int y) { return clampv(y, 0, H - 1); };
      if (less_) { r0 = at(ly.from[(size_t)y0]); const int r1 = at(ly.from[(size_t)y1 - 1] + 1); wide.resize((size_t)(r1 - r0 + 1) * (size_t)n); for (int r = r0; r <= r1; r++) { const float* t = c.data() + (size_t)r * row; float* o = wide.data() + (size_t)(r - r0) * (size_t)n; for (int x = 0; x < W; x++) { const int i = lx.from[(size_t)x], i0 = clampv(i, 0, edge) * each, i1 = clampv(i + 1, 0, edge) * each; const float f0 = lx.by[(size_t)x * 2], f1 = lx.by[(size_t)x * 2 + 1]; for (int u = 0; u < each; u++) o[x * each + u] = f0 * t[i0 + u] + f1 * t[i1 + u]; } } }
      for (int y = y0; y < y1; y++) {
        const float* __restrict add = c.data() + (size_t)y * row; if (less_) { const float *__restrict a = wide.data() + (size_t)(at(ly.from[(size_t)y]) - r0) * (size_t)n, *__restrict b = wide.data() + (size_t)(at(ly.from[(size_t)y] + 1) - r0) * (size_t)n; const float k0 = ly.by[(size_t)y * 2], k1 = ly.by[(size_t)y * 2 + 1]; float* __restrict o = v.data(); for (int x = 0; x < n; x++) o[x] = k0 * a[x] + k1 * b[x]; add = o; }
        const auto* __restrict r = (const uint16_t*)(in.data[which] + y * in.stride[which]); uint8_t* __restrict to = d.data[which] + y * d.stride[which];
        if (deep) { auto* __restrict q = (uint16_t*)to; for (int x = 0; x < n; x++) { const int i = (int)((float)(r[x] >> 6) + add[x] + 0.5f); q[x] = (uint16_t)((i < 0 ? 0 : i > 1023 ? 1023 : i) << 6); } continue; }
        for (int k = 0; k < 16; k++) add8[k] = (float)kGrain[y & 7][k / each & 7] / 256; const auto put = [&](int x, int k) { const int i = (int)(((float)(r[x] >> 6) + add[x]) / 4 + add8[k]); to[x] = (uint8_t)(i < 0 ? 0 : i > 255 ? 255 : i); }; int x = 0; for (; x + 16 <= n; x += 16) for (int k = 0; k < 16; k++) put(x + k, k); for (; x < n; x++) put(x, x & 15);
      }
    });
  }
  return out(o);
}

}  // namespace lp
