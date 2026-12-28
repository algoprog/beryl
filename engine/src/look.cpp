// SPDX-License-Identifier: AGPL-3.0
#include "look.h"

namespace lp {

constexpr int kCurve = 4096, kRows = 32;

Look Look::of(const Json& j) {
  Look l; l.gain = clampv(j["gain"].num(1), 0., 8.); l.power = clampv(j["power"].num(1), 0.1, 10.); l.lift = clampv(j["lift"].num(0), -4., 4.); l.turn = ((int)std::lround(j["turn"].num(0) / 90) * 90 % 360 + 360) % 360; l.mirror = j["mirror"].boolean(); l.shape = clampv(j["shape"].num(0), 0., 10.);
  if (auto& m = j["mix"].items(); m.size() == 9) for (size_t i = 0; i < 9; i++) l.mix[i] = clampv(m[i].num(), -8., 8.);
  if (auto& s = j["seen"].items(); s.size() == 4) { l.left = clampv(s[0].num(), 0., 1.); l.top = clampv(s[1].num(), 0., 1.); l.width = clampv(s[2].num(), 0., 1 - l.left); l.height = clampv(s[3].num(), 0., 1 - l.top); }
  return l;
}

Looker::Looker(Backend& be, const Look& l, int w, int h, int rotation) : be_(be), l_(l), w_(w), h_(h) {
  width = w; height = h; for (int i = 0; l.colours() && i < kCurve; i++) curve_.push_back((float)clampv(l.gain * std::pow(i / (kCurve - 1.), l.power) + l.lift, 0., 1.)); if (!l.moves()) return;
  q_ = (rotation + l.turn) / 90 % 4; auto part = [](double at, double size, int all, int& x, int& n) { all &= ~1; n = clampv((int)std::lround(size * all / 2) * 2, std::min(64, all), all); x = clampv((int)std::lround(at * all / 2) * 2, 0, all - n); }; // encoders want even numbers
  part(l.left, l.width, q_ % 2 ? h : w, x_, width); part(l.top, l.height, q_ % 2 ? w : h, y_, height);
}

double Looker::pixel(double sar) const { const bool across = l_.moves() && q_ % 2; return l_.shape > 0 ? l_.shape * (across ? w_ : h_) / (across ? h_ : w_) : across ? 1 / sar : sar; }

FramePtr Looker::make(const FramePtr& f) {
  if (!l_.moves() && curve_.empty()) return f; FramePtr o = be_.blank(*f, width, height); if (!o) return nullptr; const Pixels s = be_.pixels(*f, false), d = be_.pixels(*o, true); if (!s.data[0] || !d.data[0]) return nullptr;
  if (l_.moves()) place(*f, s, d); if (!curve_.empty()) colour(*f, l_.moves() ? d : s, d); return o;
}

namespace {
/// Goes through a plane of the finished picture in small squares, because one that is turned reads its rows from columns.
template <class F> void squares(int w, int h, const F& f) { hands().run((h + kRows - 1) / kRows, [&](int part) { const int y0 = part * kRows, y1 = std::min(h, y0 + kRows); for (int x0 = 0; x0 < w; x0 += kRows) f(x0, std::min(w, x0 + kRows), y0, y1); }); }
template <class T> void grey(const Pixels& s, const Pixels& d, double x, double y, const int m[4]) {
  const ptrdiff_t row = s.stride[0] / (ptrdiff_t)sizeof(T), right = m[0] + m[2] * row, down = m[1] + m[3] * row; const T* from = (const T*)s.data[0] + (ptrdiff_t)std::lround(y) * row + (ptrdiff_t)std::lround(x);
  squares(d.width, d.height, [&](int x0, int x1, int y0, int y1) { for (int v = y0; v < y1; v++) { const T* p = from + v * down + x0 * right; T* q = (T*)(d.data[0] + v * d.stride[0]) + x0; if (right == 1) memcpy(q, p, (size_t)(x1 - x0) * sizeof(T)); else for (int u = x0; u < x1; u++, p += right) *q++ = *p; } });
}
/// Colours are stored for every second pixel, a little beside it. Turned or mirrored they would be on its other side: they are taken from between.
template <class T> void colours(const Pixels& s, const Pixels& d, double x, double y, const int m[4]) {
  const int w = (s.width + 1) / 2, h = (s.height + 1) / 2, bx = (int)std::floor(x + 1e-6), by = (int)std::floor(y + 1e-6), fx = (int)std::lround((x - bx) * 4), fy = (int)std::lround((y - by) * 4), k[4] = {(4 - fx) * (4 - fy), fx * (4 - fy), (4 - fx) * fy, fx * fy};
  squares((d.width + 1) / 2, (d.height + 1) / 2, [&](int x0, int x1, int y0, int y1) {
    for (int v = y0; v < y1; v++) { T* q = (T*)(d.data[1] + v * d.stride[1]) + 2 * x0;
      for (int u = x0; u < x1; u++, q += 2) { const int a = bx + m[0] * u + m[1] * v, b = by + m[2] * u + m[3] * v, xa = clampv(a, 0, w - 1), xb = clampv(a + 1, 0, w - 1); const T *up = (const T*)(s.data[1] + clampv(b, 0, h - 1) * s.stride[1]), *lo = (const T*)(s.data[1] + clampv(b + 1, 0, h - 1) * s.stride[1]);
        for (int c = 0; c < 2; c++) q[c] = (T)((k[0] * up[2 * xa + c] + k[1] * up[2 * xb + c] + k[2] * lo[2 * xa + c] + k[3] * lo[2 * xb + c] + 8) >> 4); } }
  });
}
}  // namespace

void Looker::back(double u, double v, double& x, double& y) const {
  if (!l_.moves()) { x = u; y = v; return; } double a = x_ + u, b = y_ + v; if (l_.mirror) a = (q_ % 2 ? h_ : w_) - 1 - a; x = q_ == 0 ? a : q_ == 1 ? b : q_ == 2 ? w_ - 1 - a : w_ - 1 - b; y = q_ == 0 ? b : q_ == 1 ? h_ - 1 - a : q_ == 2 ? h_ - 1 - b : a;
}
Box Looker::where(const Box& b) const { // each step along the file's picture is one along the finished one, some other way
  double x, y, x1, y1, x2, y2; back(-0.5, -0.5, x, y); back(0.5, -0.5, x1, y1); back(-0.5, 0.5, x2, y2); x1 -= x; y1 -= y; x2 -= x; y2 -= y; x += 0.5; y += 0.5; auto u = [&](double p, double q) { return (float)(x1 * (p - x) + y1 * (q - y)); }; auto v = [&](double p, double q) { return (float)(x2 * (p - x) + y2 * (q - y)); };
  const float a = u(b.l, b.t), c = u(b.r, b.b), d = v(b.l, b.t), e = v(b.r, b.b); return {std::min(a, c), std::min(d, e), std::max(a, c), std::max(d, e)};
}

/// Cuts out the part that is seen, turns and mirrors it.
void Looker::place(const Frame&, const Pixels& s, const Pixels& d) {
  double x, y, x1, y1, x2, y2; back(0, 0, x, y); back(1, 0, x1, y1); back(0, 1, x2, y2); const int m[4] = {(int)std::lround(x1 - x), (int)std::lround(x2 - x), (int)std::lround(y1 - y), (int)std::lround(y2 - y)};
  double cx, cy; const double ox = 0.5 - 2 * s.shift[0], oy = 0.5 - 2 * s.shift[1]; back(ox, oy, cx, cy); cx = (cx - ox) / 2; cy = (cy - oy) / 2;
  if (s.bits > 8) { grey<uint16_t>(s, d, x, y, m); colours<uint16_t>(s, d, cx, cy, m); } else { grey<uint8_t>(s, d, x, y, m); colours<uint8_t>(s, d, cx, cy, m); }
}

void Looker::colour(const Frame& f, const Pixels& s, const Pixels& d) {
  const float kr = f.color.matrix == 709 ? 0.2126f : f.color.matrix == 2020 ? 0.2627f : 0.299f, kb = f.color.matrix == 709 ? 0.0722f : f.color.matrix == 2020 ? 0.0593f : 0.114f, kg = 1 - kr - kb; const bool deep = s.bits > 8, full = f.color.full; const float unit = deep ? 256 : 1, most = deep ? 65472 : 255; // 10 bits sit at the top of 16
  const float black = full ? 0 : 16 * unit, range = full ? most : 219 * unit, middle = 128 * unit, wide = full ? most : 224 * unit, rv = 2 * (1 - kr), bu = 2 * (1 - kb), gu = -bu * kb / kg, gv = -rv * kr / kg; float m[9]; for (int i = 0; i < 9; i++) m[i] = (float)l_.mix[(size_t)i]; const float* curve = curve_.data(); const int w = d.width, h = d.height;
  auto run = [&]<class T>(T) {
    auto put = [most](float v) { v = v < 0 ? 0 : v > most ? most : v; if constexpr (sizeof(T) > 1) return (T)((int)(v / 64 + 0.5f) << 6); else return (T)(v + 0.5f); }; auto at = [curve](float v) { return curve[(int)((v < 0 ? 0 : v > 1 ? 1 : v) * (kCurve - 1) + 0.5f)]; }; auto in = [](float v) { return v < 0 ? 0.f : v > 1 ? 1.f : v; };
    hands().run(((h + 1) / 2 + kRows / 2 - 1) / (kRows / 2), [&](int part) {
      for (int j = part * kRows / 2; j < std::min((h + 1) / 2, (part + 1) * kRows / 2); j++) {
        const T* c = (const T*)(s.data[1] + j * s.stride[1]); T* o = (T*)(d.data[1] + j * d.stride[1]); const int rows = std::min(2, h - 2 * j);
        for (int i = 0; i < (w + 1) / 2; i++) {
          const float cb = ((float)c[2 * i] - middle) / wide, cr = ((float)c[2 * i + 1] - middle) / wide, r0 = rv * cr, g0 = gu * cb + gv * cr, b0 = bu * cb; const int cols = std::min(2, w - 2 * i); float rs = 0, bs = 0, ys = 0;
          for (int y = 0; y < rows; y++) { const T* p = (const T*)(s.data[0] + (2 * j + y) * s.stride[0]) + 2 * i; T* q = (T*)(d.data[0] + (2 * j + y) * d.stride[0]) + 2 * i;
            for (int x = 0; x < cols; x++) { const float l = ((float)p[x] - black) / range, r = at(l + r0), g = at(l + g0), b = at(l + b0), R = in(m[0] * r + m[1] * g + m[2] * b), G = in(m[3] * r + m[4] * g + m[5] * b), B = in(m[6] * r + m[7] * g + m[8] * b), Y = kr * R + kg * G + kb * B; q[x] = put(Y * range + black); rs += R; bs += B; ys += Y; } }
          const float n = 1.f / (float)(rows * cols); o[2 * i] = put((bs - ys) * n / bu * wide + middle); o[2 * i + 1] = put((rs - ys) * n / rv * wide + middle);
        }
      }
    });
  };
  if (deep) run(uint16_t()); else run(uint8_t());
}

}  // namespace lp
