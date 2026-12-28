// SPDX-License-Identifier: AGPL-3.0
#include "light.h"
extern "C" {
#include <libavutil/pixfmt.h>
}

namespace lp {

Light Light::of(int transfer, int primaries) { Light l; l.pq = transfer == AVCOL_TRC_SMPTE2084; l.hlg = transfer == AVCOL_TRC_ARIB_STD_B67; l.wide = primaries == AVCOL_PRI_BT2020; return l; }

double Light::from(double e) const {
  if (hlg) return e <= 0.5 ? e * e / 3 : (std::exp((e - 0.55991073) / 0.17883277) + 0.28466892) / 12;
  if (pq) { const double p = std::pow(e, 1 / 78.84375); return 10000 / 203. * std::pow(std::max(p - 0.8359375, 0.) / (18.8515625 - 18.6875 * p), 1 / 0.1593017578125); }
  return std::pow(e, 2.4);
}

void Light::tame(float& r, float& g, float& b) const {
  if (hlg) { const float k = 1000 / 203.f * std::pow(std::max(1e-6f, 0.2627f * r + 0.678f * g + 0.0593f * b), 0.2f); r *= k; g *= k; b *= k; }
  if (wide) { const float x = 1.6605f * r - 0.5876f * g - 0.0728f * b, y = -0.1246f * r + 1.1329f * g - 0.0083f * b, z = -0.0182f * r - 0.1006f * g + 1.1187f * b; r = x; g = y; b = z; }
  const float most = std::max(r, std::max(g, b)), knee = 0.6f; if (!high() || most <= knee) return;
  const float t = (most - knee) / (1 - knee), top = (1000 / 203.f - knee) / (1 - knee), k = (knee + (1 - knee) * std::min(1.f, t * (1 + t / (top * top)) / (1 + t))) / most; r *= k; g *= k; b *= k;
}

namespace {
constexpr int kColours = 33, kGreys = 65;
struct Matrix { double r, b; double g() const { return 1 - r - b; } };
Matrix matrixOf(int m) { return m == 709 ? Matrix{0.2126, 0.0722} : m == 2020 ? Matrix{0.2627, 0.0593} : Matrix{0.299, 0.114}; }
}  // namespace

Ordinary::Ordinary(Backend& be, const ColorInfo& c, const Light& l) : be_(be) {
  const bool light = l.high() || l.wide; if (!light && c.matrix == 709 && !c.full) return; const Matrix m = matrixOf(c.matrix), n = matrixOf(709); table_.resize((size_t)kColours * kColours * kGreys * 4); uint16_t* t = table_.data();
  for (int i = 0; i < kColours; i++) for (int j = 0; j < kColours; j++) for (int k = 0; k < kGreys; k++, t += 4) {
    const double most = c.bits > 8 ? 1023 : 1020, y = c.full ? k * 16 / most : (k * 16 - 64) / 876., span = c.full ? most : 896, cr = (i * 32 - 512) / span, cb = (j * 32 - 512) / span; double v[3] = {y + 2 * (1 - m.r) * cr, 0, y + 2 * (1 - m.b) * cb}; v[1] = (y - m.r * v[0] - m.b * v[2]) / m.g();
    if (light) { float q[3]; for (int x = 0; x < 3; x++) q[x] = (float)l.from(clampv(v[x], 0., 1.)); l.tame(q[0], q[1], q[2]); for (int x = 0; x < 3; x++) v[x] = std::pow(clampv(q[x], 0.f, 1.f), 1 / 2.4); } // (else it is all in proportion, and what lies between two steps comes out exactly)
    const double Y = n.r * v[0] + n.g() * v[1] + n.b * v[2], o[3] = {16 + 219 * Y, 128 + 224 * (v[2] - Y) / (2 * (1 - n.b)), 128 + 224 * (v[0] - Y) / (2 * (1 - n.r))}; for (int x = 0; x < 3; x++) t[x] = (uint16_t)std::lround(clampv(o[x], 0., 255.) * 128); t[3] = 0;
  }
}

FramePtr Ordinary::make(const FramePtr& f) {
  if (!any()) return f; const FramePtr o = be_.blank(*f, f->width, f->height, {709, false, 8}); if (!o) return nullptr; const Pixels s = be_.pixels(*f, false), d = be_.pixels(*o, true); if (!s.data[0] || !d.data[0]) return nullptr;
  auto run = [&]<class T>(T) {
    constexpr uint32_t unit = sizeof(T) > 1 ? 1 : 256; const int w = f->width, h = f->height, rows = (h + 1) / 2, cols = (w + 1) / 2;
    hands().run((rows + 15) / 16, [&](int part) {
      for (int j = part * 16; j < std::min(rows, part * 16 + 16); j++) {
        const T* c = (const T*)(s.data[1] + j * s.stride[1]); uint8_t* q = d.data[1] + j * d.stride[1]; const int down = std::min(2, h - 2 * j);
        for (int i = 0; i < cols; i++) {
          const uint32_t cb = c[2 * i] * unit, cr = c[2 * i + 1] * unit, a = cb >> 11, b = cr >> 11, fa = (cb >> 6) & 31, fb = (cr >> 6) & 31, k[4] = {(32 - fa) * (32 - fb), fa * (32 - fb), (32 - fa) * fb, fa * fb}; // the four columns of the table around these colours
          const uint16_t *t = table_.data() + ((size_t)b * kColours + a) * kGreys * 4, *at[4] = {t, t + kGreys * 4, t + (size_t)kColours * kGreys * 4, t + (size_t)(kColours + 1) * kGreys * 4}; const int across = std::min(2, w - 2 * i); uint32_t u = 0, v = 0;
          for (int y = 0; y < down; y++) {
            const T* p = (const T*)(s.data[0] + (2 * j + y) * s.stride[0]) + 2 * i; uint8_t* e = d.data[0] + (2 * j + y) * d.stride[0] + 2 * i;
            for (int x = 0; x < across; x++) {
              const uint32_t g = p[x] * unit, n = g >> 10, fg = (g >> 6) & 15; uint32_t sum[4] = {}; for (int z = 0; z < 4; z++) { const uint16_t* r = at[z] + n * 4; const uint32_t lo = k[z] * (16 - fg), hi = k[z] * fg; for (int m = 0; m < 4; m++) sum[m] += lo * r[m] + hi * r[m + 4]; }
              e[x] = (uint8_t)((sum[0] + (1u << 20)) >> 21); u += sum[1] >> 10; v += sum[2] >> 10;
            }
          }
          const uint32_t count = (uint32_t)(down * across); q[2 * i] = (uint8_t)((u / count + (1u << 10)) >> 11); q[2 * i + 1] = (uint8_t)((v / count + (1u << 10)) >> 11);
        }
      }
    });
  };
  if (s.bits > 8) run(uint16_t()); else run(uint8_t()); return o;
}

}  // namespace lp
