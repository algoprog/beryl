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
/// A row of numbers as it is, but with as many bits as are wanted. `each`: how many of them belong to one place.
template <class T> void line(const T* s, uint8_t* d, int n, int y, bool deep, int each) {
  if constexpr (sizeof(T) > 1) { if (deep) memcpy(d, s, (size_t)n * 2); else for (int x = 0; x < n; x++) d[x] = (uint8_t)std::min(255, ((s[x] >> 6 << 6) + kGrain[y & 7][x / each & 7]) >> 8); } else if (deep) for (int x = 0; x < n; x++) ((uint16_t*)d)[x] = (uint16_t)(s[x] << 8); else memcpy(d, s, (size_t)n);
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

template <class T> void Tints::draw(const Pixels& s, const Pixels& d) {
  constexpr int kBand = 16, kDownwards = 2; constexpr float kPart = 0.6f; const int w = (s.width + 1) / 2, h = (s.height + 1) / 2, W = s.width; const float unit = sizeof(T) > 1 ? 1 / 256.f : 1, soft = std::max(1.2f, 3.f * (float)W / 704), px = (float)x_, py = (float)y_; const int R = (int)std::ceil(2.5f * soft), rx = std::max(2, (int)std::lround(10. * W / 704)), ix = (int)std::floor(px), iy = (int)std::floor(py); const float fx = px - (float)ix, fy = py - (float)iy; const bool deep = d.bits > 8;
  std::vector<float> bell((size_t)R + 1); { float sum = 0; for (int i = 0; i <= R; i++) sum += (i ? 2 : 1) * (bell[(size_t)i] = std::exp(-0.5f * (float)(i * i) / (soft * soft))); for (auto& v : bell) v /= sum; }
  many().run((s.height + 31) / 32, [&](int part) { for (int y = part * 32; y < std::min(s.height, part * 32 + 32); y++) line<T>((const T*)(s.data[0] + y * s.stride[0]), d.data[0] + y * d.stride[0], W, y, deep, 1); });
  many().run((h + kBand - 1) / kBand, [&](int part) {
    const int y0 = part * kBand, y1 = std::min(h, y0 + kBand), rows = y1 - y0 + 2 * kDownwards, side = std::max(R, rx); const size_t n = (size_t)w; std::vector<float> room(n * (size_t)rows * 4), more(n + 2 * (size_t)side), out(2 * n); std::vector<double> sums((n + 1) * 5), all(n * (size_t)rows * 8); auto at = [&](int k, int r) { return room.data() + ((size_t)(k * rows + r)) * n; }; // the brightness, softened like the colours, and both of them
    auto half = [&](int y, float* o, float k) { const T *a = (const T*)(s.data[0] + clampv(2 * y, 0, s.height - 1) * s.stride[0]), *b = (const T*)(s.data[0] + clampv(2 * y + 1, 0, s.height - 1) * s.stride[0]); for (int x = 0; x < W / 2; x++) o[x] += k * (float)(a[2 * x] + a[2 * x + 1] + b[2 * x] + b[2 * x + 1]); if (W & 1) o[w - 1] += 2 * k * (float)(a[W - 1] + b[W - 1]); };
    for (int r = 0; r < rows; r++) {
      const int y = clampv(y0 - kDownwards + r, 0, h - 1); half(y, at(0, r), unit / 4); float *m = more.data() + side, *K = at(1, r); std::fill(m, m + w, 0.f); half(clampv(y - 1, 0, h - 1), m, unit / 24); half(y, m, unit / 6); half(clampv(y + 1, 0, h - 1), m, unit / 24); for (int k = 1; k <= side; k++) { m[-k] = m[0]; m[w - 1 + k] = m[w - 1]; }
      for (int x = 0; x < w; x++) K[x] = m[x] * bell[0]; for (int k = 1; k <= R; k++) { const float b = bell[(size_t)k]; for (int x = 0; x < w; x++) K[x] += (m[x - k] + m[x + k]) * b; }
      const T *a = (const T*)(s.data[1] + clampv(y + iy, 0, h - 1) * s.stride[1]), *b = (const T*)(s.data[1] + clampv(y + iy + 1, 0, h - 1) * s.stride[1]); const float k0 = (1 - fx) * (1 - fy) * unit, k1 = fx * (1 - fy) * unit, k2 = (1 - fx) * fy * unit, k3 = fx * fy * unit;
      for (int c = 0; c < 2; c++) { float* q = at(2 + c, r); for (int x = 0; x < w; x++) { const int l = 2 * clampv(x + ix, 0, w - 1) + c, e = 2 * clampv(x + ix + 1, 0, w - 1) + c; q[x] = k0 * (float)a[l] + k1 * (float)a[e] + k2 * (float)b[l] + k3 * (float)b[e]; } }
      // the sums over what is around each place, first along the row
      auto run = [&](int k, auto v) { double* S = sums.data(); S[0] = 0; for (int x = 0; x < w; x++) S[x + 1] = S[x] + v(x); double* o = all.data() + (size_t)(k * rows + r) * n; for (int x = 0; x < w; x++) { const int l = std::max(0, x - rx), e = std::min(w, x + rx + 1); o[x] = (S[e] - S[l]) / (e - l); } }; const float *u = at(2, r), *v = at(3, r);
      run(0, [&](int x) { return (double)K[x]; }); run(1, [&](int x) { return (double)K[x] * K[x]; }); run(2, [&](int x) { return (double)u[x]; }); run(3, [&](int x) { return (double)u[x] * u[x]; }); run(4, [&](int x) { return (double)K[x] * u[x]; }); run(5, [&](int x) { return (double)v[x]; }); run(6, [&](int x) { return (double)v[x] * v[x]; }); run(7, [&](int x) { return (double)K[x] * v[x]; });
    }
    std::vector<float> low(n), high(n), edge(n + 2 * (size_t)rx);
    for (int y = y0; y < y1; y++) {
      const int r = y - y0 + kDownwards; const float *Y = at(0, r), *K = at(1, r); auto mean = [&](int k, int x) { double v = 0; for (int i = -kDownwards; i <= kDownwards; i++) v += all[(size_t)(k * rows + r + i) * n + (size_t)x]; return v / (2 * kDownwards + 1); };
      for (int c = 0; c < 2; c++) {
        const float* q = at(2 + c, r); std::copy(q, q + w, low.begin()); std::copy(q, q + w, high.begin()); // never beyond what is around it
        for (int i = -1; i <= 1; i++) { const float* p = at(2 + c, r + i); float* e = edge.data() + rx; std::copy(p, p + w, e); for (int k = 1; k <= rx; k++) { e[-k] = e[0]; e[w - 1 + k] = e[w - 1]; } for (int k = -rx; k <= rx; k++) { const float *__restrict g = e + k; float *__restrict l = low.data(), *__restrict m = high.data(); for (int x = 0; x < w; x++) { l[x] = l[x] < g[x] ? l[x] : g[x]; m[x] = m[x] > g[x] ? m[x] : g[x]; } } }
        for (int x = 0; x < w; x++) {
          const double A = mean(0, x), B = mean(2 + 3 * c, x), v = mean(1, x) - A * A + 4, t = mean(3 + 3 * c, x) - B * B + 0.5, e = mean(4 + 3 * c, x) - A * B; const float slope = (float)(e / v * std::min(1., std::fabs(e) / std::sqrt(v * std::max(t, 0.5)))); // as far as they go together
          out[2 * (size_t)x + (size_t)c] = clampv(q[x] + kPart * slope * (Y[x] - K[x]), low[(size_t)x], high[(size_t)x]);
        }
      }
      uint8_t* to = d.data[1] + y * d.stride[1]; if (deep) for (int x = 0; x < 2 * w; x++) ((uint16_t*)to)[x] = (uint16_t)(clampv((int)(out[(size_t)x] * 4 + 0.5f), 0, 1023) << 6); else for (int x = 0; x < 2 * w; x++) to[x] = (uint8_t)clampv((int)(out[(size_t)x] + (float)kGrain[y & 7][x >> 1 & 7] / 256), 0, 255);
    }
  });
}

}  // namespace lp
