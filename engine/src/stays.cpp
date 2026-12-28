// SPDX-License-Identifier: AGPL-3.0
#include "stays.h"
#include <algorithm>

namespace lp {

namespace {
/// Two places in a row of `n` to mix for the one at `p`, and how much of the second.
struct Between { int a, b, part; Between(double p, int n) { p = clampv(p, 0., n - 1.); a = (int)p; b = std::min(a + 1, n - 1); part = (int)std::lround((p - a) * 256); } };
template <class T> int mixed(const T* v, int wide, const Between& x, const Between& y, int step = 1, int c = 0) {
  auto at = [&](int i, int j) { return (int64_t)v[((size_t)j * (size_t)wide + (size_t)i) * (size_t)step + (size_t)c]; };
  return (int)(((at(x.a, y.a) * (256 - x.part) + at(x.b, y.a) * x.part) * (256 - y.part) + (at(x.a, y.b) * (256 - x.part) + at(x.b, y.b) * x.part) * y.part + 32768) >> 16);
}
template <class T> void plane(uint8_t* data, ptrdiff_t stride, int width, int height, const IRect& at, const std::vector<uint16_t>& from, const std::vector<uint8_t>& seen, int whole, double sx, double sy, int step) {
  const int shift = sizeof(T) > 1 ? 6 : 8, half = 1 << (shift - 1), most = sizeof(T) > 1 ? 1023 : 255; const int x0 = clampv((int)std::floor(at.x * sx), 0, width), x1 = clampv((int)std::ceil((at.x + at.w) * sx), x0, width), y0 = clampv((int)std::floor(at.y * sy), 0, height), y1 = clampv((int)std::ceil((at.y + at.h) * sy), y0, height);
  for (int y = y0; y < y1; y++) { T* q = (T*)(data + y * stride); const Between v((y + 0.5) / sy - 0.5 - at.y, at.h);
    for (int x = x0; x < x1; x++) { const Between u((x + 0.5) / sx - 0.5 - at.x, at.w); const int k = mixed(seen.data(), whole, step > 1 ? Between(2 * (u.a + u.part / 256.) + 0.5, whole) : u, step > 1 ? Between(2 * (v.a + v.part / 256.) + 0.5, (int)(seen.size() / (size_t)whole)) : v); if (!k) continue;
      for (int c = 0; c < step; c++) { T& p = q[x * step + c]; const int now = (int)p << (sizeof(T) > 1 ? 0 : 8), was = mixed(from.data(), at.w, u, v, step, c); p = (T)(std::min(most, (now + (int)((int64_t)(was - now) * k / 255) + half) >> shift) << (sizeof(T) > 1 ? 6 : 0)); } } }
}
}  // namespace

bool stays(Backend& be, const Looker& look, const Frame& c, const std::vector<Mosaic>& m, int w, int h, std::vector<Stay>& r) {
  r.clear(); if (m.empty()) return true; const Pixels p = be.pixels(c, false); if (!p.data[0]) return false;
  for (auto& a : m) {
    const float cell = a.mask ? std::max(a.mask->sx, a.mask->sy) : (float)std::max(w, h) / 160, room = 4 * cell + 0.1f * std::max(a.box.w(), a.box.h()); /* for its soft edge */ WindowFrame f; f.box = a.box; if (a.mask) f.masks = {a.mask}; f.crop.x = clampv((int)std::floor(a.box.l - room), 0, w - 1); f.crop.y = clampv((int)std::floor(a.box.t - room), 0, h - 1); f.crop.w = clampv((int)std::ceil(a.box.r + room), f.crop.x + 1, w) - f.crop.x; f.crop.h = clampv((int)std::ceil(a.box.b + room), f.crop.y + 1, h) - f.crop.y;
    const std::vector<uint8_t> soft = blendMask(f, w, h); const Box b = look.where({(float)f.crop.x, (float)f.crop.y, (float)(f.crop.x + f.crop.w), (float)(f.crop.y + f.crop.h)});
    const int x0 = clampv((int)std::floor(b.l), 0, c.width) & ~1, y0 = clampv((int)std::floor(b.t), 0, c.height) & ~1, x1 = std::min(c.width, ((int)std::ceil(b.r) + 1) & ~1), y1 = std::min(c.height, ((int)std::ceil(b.b) + 1) & ~1); if (x1 <= x0 || y1 <= y0) continue; // it is not in the part that is seen
    Stay s; s.at = {x0, y0, x1 - x0, y1 - y0}; const size_t W = (size_t)s.at.w, H = (size_t)s.at.h, cw = (W + 1) / 2, ch = (H + 1) / 2; s.grey.resize(W * H); s.seen.resize(W * H); s.colours.resize(2 * cw * ch); const bool deep = p.bits > 8;
    auto take = [&](const uint8_t* from, size_t n, uint16_t* to) { if (deep) memcpy(to, from, 2 * n); else for (size_t i = 0; i < n; i++) to[i] = (uint16_t)(from[i] << 8); }; const ptrdiff_t unit = deep ? 2 : 1;
    for (size_t y = 0; y < H; y++) take(p.data[0] + (y0 + (ptrdiff_t)y) * p.stride[0] + x0 * unit, W, &s.grey[y * W]); for (size_t y = 0; y < ch; y++) take(p.data[1] + (y0 / 2 + (ptrdiff_t)y) * p.stride[1] + x0 * unit, 2 * cw, &s.colours[2 * y * cw]);
    for (size_t y = 0; y < H; y++) for (size_t x = 0; x < W; x++) { double u, v; look.back((double)x + x0, (double)y + y0, u, v); u = (u + 0.5 - f.crop.x) / f.crop.w; v = (v + 0.5 - f.crop.y) / f.crop.h; if (u >= 0 && u <= 1 && v >= 0 && v <= 1) s.seen[y * W + x] = (uint8_t)mixed(soft.data(), kMaskSize, Between(u * kMaskSize - 0.5, kMaskSize), Between(v * kMaskSize - 0.5, kMaskSize)); }
    r.push_back(std::move(s));
  }
  return true;
}

bool putBack(Backend& be, const Frame& f, const std::vector<Stay>& s, int w, int h) {
  if (s.empty()) return true; const Pixels p = be.pixels(f, true); if (!p.data[0]) return false; const double sx = (double)f.width / w, sy = (double)f.height / h;
  for (auto& k : s) { const IRect half{k.at.x / 2, k.at.y / 2, (k.at.w + 1) / 2, (k.at.h + 1) / 2}; const int cw = (f.width + 1) / 2, ch = (f.height + 1) / 2;
    if (p.bits > 8) { plane<uint16_t>(p.data[0], p.stride[0], f.width, f.height, k.at, k.grey, k.seen, k.at.w, sx, sy, 1); plane<uint16_t>(p.data[1], p.stride[1], cw, ch, half, k.colours, k.seen, k.at.w, sx, sy, 2); }
    else { plane<uint8_t>(p.data[0], p.stride[0], f.width, f.height, k.at, k.grey, k.seen, k.at.w, sx, sy, 1); plane<uint8_t>(p.data[1], p.stride[1], cw, ch, half, k.colours, k.seen, k.at.w, sx, sy, 2); } } return true;
}

}  // namespace lp
