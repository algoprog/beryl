// SPDX-License-Identifier: AGPL-3.0
// From the numbers of the detector (YOLO11-seg) to mosaics. The backends differ only in how they keep these numbers.
#pragma once
#include "backend.h"
#include <algorithm>

namespace lp {

/// How a picture sits in what the detector sees: `w` x `h`, of which the picture takes `nw` x `nh` from (x, y) on.
struct Letterbox {
  int w, h, nw, nh, x, y;
  static Letterbox of(int width, int height) { Letterbox l; const bool wide = width * 3 >= height * 5, tall = width * 5 <= height * 3; l.w = tall ? 384 : 640; l.h = wide ? 384 : 640; const float s = std::min((float)l.w / width, (float)l.h / height); l.nw = std::min(l.w, (int)std::lround(width * s)); l.nh = std::min(l.h, (int)std::lround(height * s)); l.x = (l.w - l.nw) / 2; l.y = (l.h - l.nh) / 2; return l; }
  int shape() const { return h == 384 ? 0 : w == 384 ? 1 : 2; }
};

/// Boxes in pixels of the picture, with a small probability map each. `p`: for cells of 8, 16 and 32 pixels, `w` x `h` of them, at(c, y, x) gives
/// 64 numbers for the box, 2 for the kind and 32 for the mask; `proto` the 32 maps masks are mixed from.
template <class P, class Q> std::vector<Detection> decodeDetector(const P* p, const Q& proto, float minConf, const Letterbox& in, int fw, int fh) {
  const int W = in.w, H = in.h, px = in.x, py = in.y; const float sx = (float)in.nw / fw, sy = (float)in.nh / fh;
  struct Cand { Box b; float conf; int cls, lvl, x, y; }; std::vector<Cand> cs; const float t = std::log(minConf / (1 - minConf));
  for (int l = 0; l < 3; l++) {
    const P& a = p[l]; const int s = 8 << l;
    for (int c = 0; c < 2; c++) for (int y = 0; y < a.h; y++) for (int x = 0; x < a.w; x++) if (const float v = a.at(64 + c, y, x); v > t && v >= a.at(65 - c, y, x)) {
      float d[4]; for (int k = 0; k < 4; k++) { float e[16], m = -1e9f, z = 0, u = 0; for (int i = 0; i < 16; i++) { e[i] = a.at(k * 16 + i, y, x); m = std::max(m, e[i]); } for (int i = 0; i < 16; i++) { const float q = std::exp(e[i] - m); z += q; u += q * i; } d[k] = u / z * s; }
      const float cx = (x + 0.5f) * s, cy = (y + 0.5f) * s; cs.push_back({{cx - d[0], cy - d[1], cx + d[2], cy + d[3]}, 1 / (1 + std::exp(-v)), c, l, x, y}); }
  }
  std::sort(cs.begin(), cs.end(), [](const Cand& a, const Cand& b) { return a.conf > b.conf; }); std::vector<Cand> keep;
  for (auto& c : cs) { bool ok = true; for (auto& k : keep) if (k.cls == c.cls) { const float iw = std::min(k.b.r, c.b.r) - std::max(k.b.l, c.b.l), ih = std::min(k.b.b, c.b.b) - std::max(k.b.t, c.b.t); if (iw > 0 && ih > 0 && iw * ih > 0.7f * (k.b.w() * k.b.h() + c.b.w() * c.b.h() - iw * ih)) { ok = false; break; } } if (ok) keep.push_back(c); if (keep.size() >= 50) break; }
  std::vector<Detection> r;
  for (auto& c : keep) {
    Detection d; d.conf = c.conf; d.cls = c.cls; d.box = {clampv((c.b.l - px) / sx, 0.f, (float)fw), clampv((c.b.t - py) / sy, 0.f, (float)fh), clampv((c.b.r - px) / sx, 0.f, (float)fw), clampv((c.b.b - py) / sy, 0.f, (float)fh)}; if (d.box.w() < 4 || d.box.h() < 4) continue;
    float co[32]; for (int i = 0; i < 32; i++) co[i] = p[c.lvl].at(66 + i, c.y, c.x);
    const int x0 = clampv((int)std::floor(c.b.l / 4), 0, W / 4 - 1), x1 = clampv((int)std::ceil(c.b.r / 4), x0 + 1, W / 4), y0 = clampv((int)std::floor(c.b.t / 4), 0, H / 4 - 1), y1 = clampv((int)std::ceil(c.b.b / 4), y0 + 1, H / 4);
    auto m = std::make_shared<MaskMap>(); m->w = x1 - x0; m->h = y1 - y0; m->sx = 4 / sx; m->sy = 4 / sy; m->ox = ((x0 + 0.5f) * 4 - px) / sx; m->oy = ((y0 + 0.5f) * 4 - py) / sy; m->v.resize((size_t)m->w * m->h); std::vector<float> row(m->w);
    for (int y = y0; y < y1; y++) { std::fill(row.begin(), row.end(), 0.f); for (int i = 0; i < 32; i++) for (int x = 0; x < m->w; x++) row[x] += co[i] * proto.at(i, y, x0 + x); for (int x = 0; x < m->w; x++) m->v[(size_t)(y - y0) * m->w + x] = (uint8_t)(255 / (1 + std::exp(-row[x])) + 0.5f); }
    d.mask = m; r.push_back(std::move(d));
  }
  return r;
}

}  // namespace lp
