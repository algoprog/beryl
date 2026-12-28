// SPDX-License-Identifier: AGPL-3.0
#include "tape.h"
#include "clean.h"
#include <algorithm>

namespace lp {

namespace {
constexpr double kMost = 0.15;      // so much brighter or darker a picture may become
constexpr int kSquare = 16;
/// How much brighter `b` is than `a` in the middle of all squares, as a logarithm, and how far the squares are from saying the same.
std::pair<double, double> between(const std::vector<float>& a, const std::vector<float>& b) {
  std::vector<float> d; d.reserve(a.size()); for (size_t i = 0; i < a.size(); i++) if (a[i] >= 0 && b[i] >= 0) d.push_back(b[i] - a[i]); if (d.size() < std::max<size_t>(12, a.size() / 20)) return {0, 9};
  auto middle = [&] { auto m = d.begin() + (long)(d.size() / 2); std::nth_element(d.begin(), m, d.end()); return *m; }; const float m = middle(); for (auto& v : d) v = std::fabs(v - m); return {m, middle()};
}
/// A row of numbers as it is, but with as many bits as are wanted.
template <class T> void line(const T* __restrict s, uint8_t* __restrict d, int n, int y, bool deep) {
  if constexpr (sizeof(T) == 1) { if (deep) for (int x = 0; x < n; x++) ((uint16_t*)d)[x] = (uint16_t)(s[x] << 8); else memcpy(d, s, (size_t)n); }
  else if (deep) memcpy(d, s, (size_t)n * 2); else { uint16_t add[8]; for (int k = 0; k < 8; k++) add[k] = kGrain[y & 7][k]; auto put = [&](int x, int k) { const int v = ((s[x] & 0xffc0) + add[k]) >> 8; d[x] = (uint8_t)(v > 255 ? 255 : v); }; int x = 0; for (; x + 8 <= n; x += 8) for (int k = 0; k < 8; k++) put(x + k, k); for (; x < n; x++) put(x, x & 7); }
}
}  // namespace

bool Evener::push(const FramePtr& f, const Out& out) {
  const Pixels p = be_.pixels(*f, false); if (!p.data[0]) return false; Seen s; s.f = f; const int cw = f->width / kSquare, ch = f->height / kSquare; s.light.resize((size_t)(cw * ch)); const bool deep = p.bits > 8; const float black = f->color.full ? 0 : 16;
  many().run(ch, [&](int j) {
    for (int i = 0; i < cw; i++) {
      uint32_t sum = 0; for (int y = 0; y < kSquare; y += 2) { const uint8_t* r = p.data[0] + (j * kSquare + y) * p.stride[0]; if (deep) { auto* q = (const uint16_t*)r + i * kSquare; for (int x = 0; x < kSquare; x++) sum += q[x] >> 6; } else { r += i * kSquare; for (int x = 0; x < kSquare; x++) sum += r[x]; } }
      const float v = (float)sum / (kSquare * kSquare / 2) / (deep ? 4 : 1); s.light[(size_t)(j * cw + i)] = v < black + 8 || v > 225 ? -1 : std::log(v - black);
    }
  });
  seen_.push_back(std::move(s)); while (next_ + (size_t)reach_ < seen_.size()) { if (!make(next_, out)) return false; if (next_ >= (size_t)reach_) seen_.pop_front(); else next_++; } return true;
}

bool Evener::finish(const Out& out) { while (next_ < seen_.size()) if (!make(next_++, out)) return false; seen_.clear(); next_ = 0; return true; }

bool Evener::make(size_t at, const Out& out) {
  double sum = 0; int n = 1; for (size_t k = 1; k <= (size_t)reach_ && k <= at && at + k < seen_.size(); k++) { // the same way to both sides: then a fade stays one
    const auto [a, p] = between(seen_[at].light, seen_[at - k].light); const auto [b, q] = between(seen_[at].light, seen_[at + k].light); if (std::max(p, q) > 0.12 || std::max(std::fabs(a), std::fabs(b)) > 0.4) break; sum += a + b; n += 2;
  }
  const Frame& f = *seen_[at].f; const double gain = std::exp(clampv(sum / n, std::log(1 - kMost), std::log(1 + kMost))), black = f.color.full ? 0 : 64; ColorInfo c = f.color; c.bits = 10; const FramePtr o = be_.blank(f, f.width, f.height, c); if (!o) return false; const Pixels s = be_.pixels(f, false), d = be_.pixels(*o, true); if (!s.data[0] || !d.data[0]) return false; const bool deep = s.bits > 8;
  std::array<uint16_t, 1024> to; for (int i = 0; i < 1024; i++) { const double v = deep ? i : std::min(i, 255) * 4; to[(size_t)i] = (uint16_t)(clampv((int)std::lround(black + (v - black) * gain), 0, 1023) << 6); }
  many().run((s.height + 31) / 32, [&](int part) {
    for (int y = part * 32; y < std::min(s.height, part * 32 + 32); y++) { auto* q = (uint16_t*)(d.data[0] + y * d.stride[0]); const uint8_t* r = s.data[0] + y * s.stride[0]; if (deep) for (int x = 0; x < s.width; x++) q[x] = to[((const uint16_t*)r)[x] >> 6]; else for (int x = 0; x < s.width; x++) q[x] = to[r[x]]; }
    for (int y = part * 16, n = (s.width + 1) / 2 * 2; y < std::min((s.height + 1) / 2, part * 16 + 16); y++) { auto* q = (uint16_t*)(d.data[1] + y * d.stride[1]); const uint8_t* r = s.data[1] + y * s.stride[1]; if (deep) memcpy(q, r, (size_t)n * 2); else for (int x = 0; x < n; x++) q[x] = (uint16_t)(r[x] << 8); }
  });
  return out(o);
}

FramePtr Tints::make(const FramePtr& f) {
  ColorInfo c = f->color; c.bits = bits_; const FramePtr o = be_.blank(*f, f->width, f->height, c); if (!o) return nullptr; const Pixels s = be_.pixels(*f, false), d = be_.pixels(*o, true); if (!s.data[0] || !d.data[0]) return nullptr;
  if (made_++ % 8 == 0) { if (s.bits > 8) measure<uint16_t>(s); else measure<uint8_t>(s); } if (s.bits > 8) draw<uint16_t>(s, d); else draw<uint8_t>(s, d); return o;
}

/// Where the colours fit best to what the brightness shows: there, more of them follows from it than anywhere else.
template <class T> void Tints::measure(const Pixels& s) {
  constexpr int kWindow = 6, kRow = 4; const int w = s.width / 2, h = s.height / 2, rows = (h - 8) / kRow, n = 2 * kAcross + 1; if (rows < 4) return; const float unit = sizeof(T) > 1 ? 1 / 256.f : 1; std::vector<std::array<double, (2 * kAcross + 1) * (2 * kDown + 1)>> got((size_t)rows);
  many().run(rows, [&](int r) {
    std::vector<float> room((size_t)w * 3); float* Y = room.data(); auto& to = got[(size_t)r]; to.fill(0); const int y = 4 + r * kRow; // each time the middle of three rows
    for (int k = -2; k < 4; k++) { const T* p = (const T*)(s.data[0] + (2 * y + k) * s.stride[0]); for (int x = 0; x < w; x++) Y[x] += (float)(p[2 * x] + p[2 * x + 1]) * unit / 12; }
    std::vector<double> sums((size_t)(w + 1) * 5); double *a = sums.data(), *aa = a + w + 1, *b = aa + w + 1, *bb = b + w + 1, *ab = bb + w + 1; for (int x = 0; x < w; x++) { const double v = Y[x] - 100; a[x + 1] = a[x] + v; aa[x + 1] = aa[x] + v * v; }
    for (int dy = -kDown; dy <= kDown; dy++) for (int c = 0; c < 2; c++) {
      float* q = Y + w * (1 + c); std::fill(q, q + w, 0.f); for (int k = -1; k < 2; k++) { const T* p = (const T*)(s.data[1] + (y + dy + k) * s.stride[1]) + c; for (int x = 0; x < w; x++) q[x] += (float)p[2 * x] * unit / 3; }
      for (int dx = -kAcross; dx <= kAcross; dx++) {
        for (int x = 0; x < w; x++) { const double v = q[clampv(x + dx, 0, w - 1)] - 128; b[x + 1] = b[x] + v; ab[x + 1] = ab[x] + v * (Y[x] - 100); }
        double sum = 0; constexpr double k = 1. / (2 * kWindow + 1); for (int x = kWindow + kAcross + 2; x + kWindow + kAcross + 2 < w; x += 2) { const int l = x - kWindow, e = x + kWindow + 1; const double A = (a[e] - a[l]) * k, B = (b[e] - b[l]) * k, v = (aa[e] - aa[l]) * k - A * A, c = (ab[e] - ab[l]) * k - A * B; sum += c * c / (v + 30); } to[(size_t)((dy + kDown) * n + dx + kAcross)] += sum;
      }
    }
  });
  double all = 0; for (size_t i = 0; i < fits_.size(); i++) { double v = 0; for (auto& g : got) v += g[i]; fits_[i] = 0.9 * fits_[i] + v / (double)(rows * w); all = std::max(all, fits_[i]); } if (all < 0.02) return; // nothing is to be seen that would say it
  const size_t here = (size_t)(kDown * n + kAcross), best = (size_t)(std::max_element(fits_.begin(), fits_.end()) - fits_.begin()); double x = 0, y = 0; if (fits_[best] > 1.02 * fits_[here]) { const int i = (int)best % n, j = (int)best / n; x = i - kAcross; y = j - kDown; if (i > 0 && i + 1 < n) { const double l = fits_[best - 1], r = fits_[best + 1], e = l - 2 * fits_[best] + r; if (e < 0) x += clampv(0.5 * (l - r) / e, -0.5, 0.5); } }
  if (!known_) { x_ = x; y_ = y; known_ = true; } else { x_ += clampv(x - x_, -0.1, 0.1); y_ += clampv(y - y_, -0.1, 0.1); } // slowly, so that nobody sees it
}

namespace {
/// The least and the most of `n` numbers around each of `w` places, of rows that go on for `n / 2` to both sides. The stretches that are compared become twice as long each time.
void around(std::vector<int16_t> (&v)[4], int w, int n) {
  const int all = w + n - 1; int k = 1; int16_t *l = v[0].data(), *m = v[1].data(), *a = v[2].data(), *b = v[3].data();
  auto step = [&](int far, int count) { const int16_t *__restrict p = l, *__restrict q = m; int16_t *__restrict x = a, *__restrict y = b; for (int i = 0; i < count; i++) { x[i] = std::min(p[i], p[i + far]); y[i] = std::max(q[i], q[i + far]); } std::swap(l, a); std::swap(m, b); };
  for (; 2 * k <= n; k *= 2) step(k, all - 2 * k + 1); step(n - k, w); if (l != v[0].data()) { std::swap(v[0], v[2]); std::swap(v[1], v[3]); }
}
/// `n` numbers of which each stands for `D` places, and back: straight between them. The longer row needs room for `D` more at both ends.
template <int D> void fewer(const float* __restrict a, float* __restrict o, int n) { for (int i = 0; i < n; i++, a += D) { float v = 0; for (int k = 0; k < D; k++) v += a[k]; o[i] = v / D; } }
template <int D> void between(const float* __restrict a, float* __restrict o, int n) { float by[D]; for (int k = 0; k < D; k++) by[k] = ((float)k + (D > 1 ? 0.5f : 0)) / D; o += D / 2 - D; for (int i = -1; i < n; i++, o += D) { const float p = a[i < 0 ? 0 : i], q = a[i + 1 < n ? i + 1 : n - 1] - p; for (int k = 0; k < D; k++) o[k] = p + q * by[k]; } }
/// Room that a thread keeps for the next time.
template <int> float* room(size_t n) { static thread_local std::vector<float> v; if (v.size() < n) v.resize(n); return v.data(); }
}  // namespace

template <class T> void Tints::draw(const Pixels& s, const Pixels& d) {
  constexpr int kBand = 16, kDownwards = 2, kSums = 8, kSide = 16; constexpr float kPart = 0.6f; const int w = (s.width + 1) / 2, h = (s.height + 1) / 2, W = s.width; const bool deep = d.bits > 8; const float unit = sizeof(T) > 1 ? 1 / 256.f : 1, soft = std::max(1.2f, 3.f * (float)W / 704), px = (float)x_, py = (float)y_; const int ix = (int)std::floor(px), iy = (int)std::floor(py); const float fx = px - (float)ix, fy = py - (float)iy;
  // What changes slowly is worked out only for every D-th place of a large picture.
  const int D = soft < 4 ? 1 : soft < 8 ? 2 : soft < 16 ? 4 : 8, n = (w + D - 1) / D, reach = std::max(2, (int)std::lround(10. * W / 704)), near = std::max(2, (reach + D / 2) / D); const auto less = D == 1 ? fewer<1> : D == 2 ? fewer<2> : D == 4 ? fewer<4> : fewer<8>, more = D == 1 ? between<1> : D == 2 ? between<2> : D == 4 ? between<4> : between<8>;
  const float wide = D > 1 ? std::sqrt(soft * soft - (float)(3 * D * D - 1) / 12) / (float)D : soft; const int R = (int)std::ceil(2.5f * wide); std::vector<float> bell((size_t)R + 1); { float sum = 0; for (int i = 0; i <= R; i++) sum += (i ? 2 : 1) * (bell[(size_t)i] = std::exp(-0.5f * (float)(i * i) / (wide * wide))); for (auto& v : bell) v /= sum; }
  std::vector<float> by((size_t)n); for (int x = 0; x < n; x++) by[(size_t)x] = 1.f / (float)((2 * kDownwards + 1) * (std::min(n, x + near + 1) - std::max(0, x - near)));
  many().run((s.height + 31) / 32, [&](int part) { for (int y = part * 32; y < std::min(s.height, part * 32 + 32); y++) line<T>((const T*)(s.data[0] + y * s.stride[0]), d.data[0] + y * d.stride[0], W, y, deep); });
  many().run((h + kBand - 1) / kBand, [&](int part) { // all numbers are counted from grey, 128
    const int y0 = part * kBand, y1 = std::min(h, y0 + kBand), rows = y1 - y0 + 2 * kDownwards, side = std::max(R, kSide); const size_t N = (size_t)w + 2 * kSide, M = (size_t)n; auto on = [](float* m, int w, int side) { for (int k = 1; k <= side; k++) { m[-k] = m[0]; m[w - 1 + k] = m[w - 1]; } };
    // The brightness of all rows, half as large, and both colours; then, for few places, the brightness softened like the colours, and those.
    float *const half = room<0>(N * (size_t)(3 * rows + 2)) + N + kSide, *const tint = half + (size_t)(rows + 1) * N, *const few = room<1>(M * (size_t)(3 * rows + 2 * kSums + 2)), *const five = few + 3 * (size_t)rows * M, *const means = five + kSums * M, *const slope = means + kSums * M, *const line = room<2>(6 * (N + 2 * (size_t)side)) + side + kSide, *const slow[3] = {line + N + 2 * (size_t)side, line + 2 * (N + 2 * (size_t)side), line + 3 * (N + 2 * (size_t)side)}, *const out = line + 4 * (N + 2 * (size_t)side);
    auto K = [&](int k, int r) { return few + ((size_t)k * (size_t)rows + (size_t)r) * M; }; auto C = [&](int c, int r) { return tint + ((size_t)c * (size_t)rows + (size_t)r) * N; };
    static thread_local std::vector<int16_t> edge[4]; for (auto& e : edge) if (e.size() < (size_t)(w + 2 * reach)) e.resize((size_t)(w + 2 * reach)); static thread_local std::vector<double> sums; if (sums.size() < (M + 1) * kSums) sums.resize((M + 1) * kSums);
    for (int r = -1; r <= rows; r++) { const int y = clampv(y0 - kDownwards + r, 0, h - 1); const T *__restrict a = (const T*)(s.data[0] + std::min(2 * y, s.height - 1) * s.stride[0]), *__restrict b = (const T*)(s.data[0] + std::min(2 * y + 1, s.height - 1) * s.stride[0]); float* __restrict o = half + r * (ptrdiff_t)N; const float k = unit / 4; for (int x = 0; x < W / 2; x++) o[x] = k * (float)((int)a[2 * x] + a[2 * x + 1] + b[2 * x] + b[2 * x + 1]) - 128; if (W & 1) o[w - 1] = 2 * k * (float)((int)a[W - 1] + b[W - 1]) - 128; }
    for (int r = 0; r < rows; r++) {
      { const float *__restrict a = half + (r - 1) * (ptrdiff_t)N, *__restrict b = a + N, *__restrict c = b + N; float* __restrict o = line; for (int x = 0; x < w; x++) o[x] = (a[x] + 4 * b[x] + c[x]) / 6; } on(line, w, D); less(line, slow[0], n); on(slow[0], n, R);
      { const float* __restrict e = slow[0]; float* __restrict o = K(0, r); for (int x = 0; x < n; x++) o[x] = e[x] * bell[0]; for (int k = 1; k <= R; k++) { const float b = bell[(size_t)k]; for (int x = 0; x < n; x++) o[x] += (e[x - k] + e[x + k]) * b; } }
      const int y = clampv(y0 - kDownwards + r, 0, h - 1); const T *__restrict a = (const T*)(s.data[1] + clampv(y + iy, 0, h - 1) * s.stride[1]), *__restrict b = (const T*)(s.data[1] + clampv(y + iy + 1, 0, h - 1) * s.stride[1]); const float k0 = (1 - fy) * unit, k1 = fy * unit;
      for (int c = 0; c < 2; c++) { { float* __restrict o = line; for (int x = 0; x < w; x++) o[x] = k0 * (float)a[2 * x + c] + k1 * (float)b[2 * x + c] - 128; } on(line, w, kSide - 1); const float* __restrict e = line + ix; float* __restrict q = C(c, r); for (int x = 0; x < w; x++) q[x] = (1 - fx) * e[x] + fx * e[x + 1]; on(q, w, D); less(q, K(1 + c, r), n); }
    }
    for (int y = y0; y < y1; y++) {
      const int r = y - y0 + kDownwards; std::fill(five, five + kSums * M, 0.f);
      for (int i = -kDownwards; i <= kDownwards; i++) { const float* __restrict g = K(0, r + i); { float *__restrict o = five, *__restrict p = five + M; for (int x = 0; x < n; x++) { o[x] += g[x]; p[x] += g[x] * g[x]; } } for (int c = 0; c < 2; c++) { const float* __restrict u = K(1 + c, r + i); float *__restrict o = five + (size_t)(2 + 3 * c) * M, *__restrict p = o + M, *__restrict q = p + M; for (int x = 0; x < n; x++) { o[x] += u[x]; p[x] += u[x] * u[x]; q[x] += g[x] * u[x]; } } }
      double* const S = sums.data(); std::fill(S, S + kSums, 0.); for (size_t x = 0; x < M; x++) for (size_t k = 0; k < kSums; k++) S[(x + 1) * kSums + k] = S[x * kSums + k] + (double)five[k * M + x];
      for (int x = 0; x < n; x++) { const double *l = S + (size_t)std::max(0, x - near) * kSums, *e = S + (size_t)std::min(n, x + near + 1) * kSums; for (size_t k = 0; k < kSums; k++) means[k * M + (size_t)x] = (float)(e[k] - l[k]) * by[(size_t)x]; }
      more(K(0, r), slow[0], n);
      for (int c = 0; c < 2; c++) {
        { const float *__restrict m = means, *__restrict mm = m + M, *__restrict B = means + (size_t)(2 + 3 * c) * M, *__restrict bb = B + M, *__restrict mb = bb + M; float* __restrict o = slope + (size_t)c * M; for (int x = 0; x < n; x++) { const float v = mm[x] - m[x] * m[x] + 4, t0 = bb[x] - B[x] * B[x] + 0.5f, t = t0 > 0.5f ? t0 : 0.5f, e = mb[x] - m[x] * B[x], f = std::fabs(e) / std::sqrt(v * t); o[x] = kPart * e / v * (f < 1 ? f : 1); } } more(slope + (size_t)c * M, slow[1 + c], n); // as far as they go together
        { const float *__restrict a = C(c, r - 1), *__restrict b = C(c, r), *__restrict e = C(c, r + 1); int16_t *__restrict l = edge[0].data() + reach, *__restrict g = edge[1].data() + reach; auto put = [](float v) { return (int16_t)(int)((v + 128) * 64 + 0.5f); }; for (int x = 0; x < w; x++) { const int16_t p = put(a[x]), q = put(b[x]), t = put(e[x]); l[x] = std::min(std::min(p, q), t); g[x] = std::max(std::max(p, q), t); } for (int i = 0; i < 2; i++) { int16_t* t = edge[i].data() + reach; std::fill(t - reach, t, t[0]); std::fill(t + w, t + w + reach, t[w - 1]); } } around(edge, w, 2 * reach + 1); // never beyond what is around it
        const float *__restrict q = C(c, r), *__restrict Y = half + r * (ptrdiff_t)N, *__restrict k = slow[0], *__restrict by = slow[1 + c]; const int16_t *__restrict l = edge[0].data(), *__restrict g = edge[1].data(); float* __restrict o = out + (size_t)c * (size_t)w;
        for (int x = 0; x < w; x++) { const float z = q[x] + 128 + by[x] * (Y[x] - k[x]), low = (float)l[x] / 64, high = (float)g[x] / 64, z1 = z > low ? z : low; o[x] = z1 < high ? z1 : high; }
      }
      const float *__restrict u = out, *__restrict v = u + w; if (deep) { auto* __restrict to = (uint16_t*)(d.data[1] + y * d.stride[1]); auto put = [](float z) { const int i = (int)(z * 4 + 0.5f); return (uint16_t)((i > 1023 ? 1023 : i) << 6); }; for (int x = 0; x < w; x++) { to[2 * x] = put(u[x]); to[2 * x + 1] = put(v[x]); } }
      else { uint8_t* __restrict to = d.data[1] + y * d.stride[1]; float add[8]; for (int k = 0; k < 8; k++) add[k] = (float)kGrain[y & 7][k] / 256; auto put = [](float z) { const int i = (int)z; return (uint8_t)(i > 255 ? 255 : i); }; int x = 0; for (; x + 8 <= w; x += 8) for (int k = 0; k < 8; k++) { to[2 * (x + k)] = put(u[x + k] + add[k]); to[2 * (x + k) + 1] = put(v[x + k] + add[k]); } for (; x < w; x++) { to[2 * x] = put(u[x] + add[x & 7]); to[2 * x + 1] = put(v[x] + add[x & 7]); } }
    }
  });
}

}  // namespace lp
