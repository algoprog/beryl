// SPDX-License-Identifier: AGPL-3.0
#include "clean.h"
#include <algorithm>

namespace lp {

namespace {

constexpr int kSub = 8;                      // movement is known to an eighth of a pixel
constexpr int kWhole = 32;                   // how much the picture itself counts, and another one that agrees with it: 7 of them fit into 16 bits
constexpr double kAlike = 1.128;             // how far two pictures with noise of 1 are apart, on average
constexpr double kLeast = 0.35;              // below that it is taken for this much
constexpr double kWaves = 2.6;               // waves up to so many times the noise are taken out
constexpr double kUnknown = 3;               // errors of storing, where nothing says how large they are

/// The sum of what two squares are apart; with S = 2 from every second row.
template <int W, int H, int S = 1> inline int apart(const uint8_t* __restrict a, ptrdiff_t as, const uint8_t* __restrict b, ptrdiff_t bs) { uint32_t s = 0; for (int y = 0; y < H; y += S, a += S * as, b += S * bs) for (int x = 0; x < W; x++) { const int d = a[x] - b[x]; s += (uint32_t)(d < 0 ? -d : d); } return (int)s * S; }
// Eight numbers at once. The compilers make of it whatever the processor has for that; left to themselves they do one after the other here.
#if defined(__ARM_FEATURE_FP16_VECTOR_ARITHMETIC)
using Num = _Float16; using Yes = int16_t; // enough bits for what is taken out of a picture, and twice as quick
#else
using Num = float; using Yes = int32_t;
#endif
typedef uint8_t B8 __attribute__((vector_size(8))); typedef int16_t S8 __attribute__((vector_size(16))); typedef uint16_t W8 __attribute__((vector_size(16))); typedef int32_t I8 __attribute__((vector_size(32))); typedef Num N8 __attribute__((vector_size(8 * sizeof(Num)))); typedef Yes Y8 __attribute__((vector_size(8 * sizeof(Yes))));
#define EIGHT static inline __attribute__((always_inline))
template <class V> EIGHT V load(const void* p) { V v; memcpy(&v, p, sizeof v); return v; }
template <class V> EIGHT void store(void* p, const V& v) { memcpy(p, &v, sizeof v); }
template <class T> struct Kind; template <> struct Kind<uint8_t> { using In = B8; using Sum = S8; using One = int16_t; static constexpr One most = 255; }; template <> struct Kind<uint16_t> { using In = W8; using Sum = I8; using One = int32_t; static constexpr One most = 1023; }; // 16 bits are enough to add up 8

/// How far apart two rows of cells are: 4 x `H` numbers each.
template <class T, int H> EIGHT void squares(const T* a, ptrdiff_t as, const T* b, ptrdiff_t bs, float* out) {
  I8 sum{}; for (int y = 0; y < H; y++, a += as, b += bs) { const I8 d = __builtin_convertvector(load<typename Kind<T>::In>(a), I8) - __builtin_convertvector(load<typename Kind<T>::In>(b), I8); sum += d * d; } constexpr float unit = 1.f / (4 * H * (sizeof(T) > 1 ? 16 : 1));
  out[0] = (float)(sum[0] + sum[1] + sum[2] + sum[3]) * unit; out[1] = (float)(sum[4] + sum[5] + sum[6] + sum[7]) * unit;
}

/// Between four pixels in a row or a column (Catmull-Rom), in 64ths.
constexpr int16_t kCubic[kSub][4] = {{0, 64, 0, 0}, {-4, 62, 7, -1}, {-5, 55, 17, -3}, {-5, 46, 28, -5}, {-4, 36, 36, -4}, {-5, 28, 46, -5}, {-3, 17, 55, -5}, {-1, 7, 62, -4}};
template <class T> EIGHT void four(T* d, ptrdiff_t ds, const T* s, ptrdiff_t ss, int rows, ptrdiff_t k, const int16_t* c) {
  using K = Kind<T>; using In = typename K::In; using Sum = typename K::Sum; using One = typename K::One; const Sum least{}, most = least + K::most; auto at = [](const T* p) { return __builtin_convertvector(load<In>(p), Sum); };
  for (int y = 0; y < rows; y++, d += ds, s += ss) { Sum v = (at(s) * (One)c[1] + at(s + k) * (One)c[2] + at(s - k) * (One)c[0] + at(s + 2 * k) * (One)c[3] + (One)32) >> (One)6; v = v < least ? least : v; v = v > most ? most : v; store(d, __builtin_convertvector(v, In)); }
}
template <class T> void between(T* d, ptrdiff_t ds, const T* s, ptrdiff_t ss, int fx, int fy) {
  if (!fx && !fy) { for (int y = 0; y < 8; y++) memcpy(d + y * ds, s + y * ss, 8 * sizeof(T)); return; } if (!fy) return four<T>(d, ds, s, ss, 8, 1, kCubic[fx]); if (!fx) return four<T>(d, ds, s, ss, 8, ss, kCubic[fy]);
  T t[11 * 8]; four<T>(t, 8, s - ss, ss, 11, 1, kCubic[fx]); four<T>(d, ds, t + 8, 8, 8, 8, kCubic[fy]);
}
/// 4 x 4 colours, both in turn, straight between two, in 16ths.
template <class T> EIGHT void tints(T* d, ptrdiff_t ds, const T* s, ptrdiff_t ss, int fx, int fy) {
  using In = typename Kind<T>::In; using Sum = std::conditional_t<sizeof(T) == 1, W8, I8>; using One = std::conditional_t<sizeof(T) == 1, uint16_t, int32_t>; const One a = (One)((16 - fx) * (16 - fy)), b = (One)(fx * (16 - fy)), c = (One)((16 - fx) * fy), e = (One)(fx * fy); auto at = [](const T* p) { return __builtin_convertvector(load<In>(p), Sum); };
  for (int y = 0; y < 4; y++, d += ds, s += ss) store(d, __builtin_convertvector((at(s) * a + at(s + 2) * b + at(s + ss) * c + at(s + ss + 2) * e + (One)128) >> (One)8, In));
}

/// Eight columns of 8 into waves (cosines, from the longest to the shortest), and back.
constexpr Num k1 = (Num)0.490392640, k2 = (Num)0.461939766, k3 = (Num)0.415734806, k4 = (Num)0.353553391, k5 = (Num)0.277785117, k6 = (Num)0.191341716, k7 = (Num)0.097545161;
EIGHT void waves(N8* a) {
  const N8 s0 = a[0] + a[7], s1 = a[1] + a[6], s2 = a[2] + a[5], s3 = a[3] + a[4], d0 = a[0] - a[7], d1 = a[1] - a[6], d2 = a[2] - a[5], d3 = a[3] - a[4], p0 = s0 + s3, p1 = s1 + s2, m0 = s0 - s3, m1 = s1 - s2;
  a[0] = (p0 + p1) * k4; a[4] = (p0 - p1) * k4; a[2] = m0 * k2 + m1 * k6; a[6] = m0 * k6 - m1 * k2; a[1] = d0 * k1 + d1 * k3 + d2 * k5 + d3 * k7; a[3] = d0 * k3 - d1 * k7 - d2 * k1 - d3 * k5; a[5] = d0 * k5 - d1 * k1 + d2 * k7 + d3 * k3; a[7] = d0 * k7 - d1 * k5 + d2 * k3 - d3 * k1;
}
EIGHT void unwave(N8* b) {
  const N8 e0 = (b[0] + b[4]) * k4, e1 = (b[0] - b[4]) * k4, f0 = b[2] * k2 + b[6] * k6, f1 = b[2] * k6 - b[6] * k2, s0 = e0 + f0, s3 = e0 - f0, s1 = e1 + f1, s2 = e1 - f1;
  const N8 d0 = b[1] * k1 + b[3] * k3 + b[5] * k5 + b[7] * k7, d1 = b[1] * k3 - b[3] * k7 - b[5] * k1 - b[7] * k5, d2 = b[1] * k5 - b[3] * k1 + b[5] * k7 + b[7] * k3, d3 = b[1] * k7 - b[3] * k5 + b[5] * k3 - b[7] * k1;
  b[0] = s0 + d0; b[7] = s0 - d0; b[1] = s1 + d1; b[6] = s1 - d1; b[2] = s2 + d2; b[5] = s2 - d2; b[3] = s3 + d3; b[4] = s3 - d3;
}
/// Rows become columns.
EIGHT void turned(N8* a) { for (int n = 0; n < 3; n++) { N8 t[8]; for (int i = 0; i < 4; i++) { t[2 * i] = __builtin_shufflevector(a[i], a[i + 4], 0, 8, 1, 9, 2, 10, 3, 11); t[2 * i + 1] = __builtin_shufflevector(a[i], a[i + 4], 4, 12, 5, 13, 6, 14, 7, 15); } for (int i = 0; i < 8; i++) a[i] = t[i]; } }

}  // namespace

Hands& many() { static Hands h(clampv((int)std::thread::hardware_concurrency() - 3, 1, 7)); return h; }

Cleaning Cleaning::of(const Json& j) { Cleaning c; c.noise = clampv(j["noise"].num(0), 0., 2.); c.blocks = clampv(j["blocks"].num(0), 0., 2.); c.tape = j["tape"].boolean(); return c; }

void Cleaner::Plane::size(int width, int height, int u) { w = width; h = height; unit = u; s = (w + 2 * kEdge) * u; v.resize((size_t)s * (h + 2 * kEdge)); }

Cleaner::Cleaner(Backend& be, const Cleaning& c, int w, int h, int bits, double time) : be_(be), c_(c), w_(w), h_(h), bw_(std::max(2, (w + 7) / 8)), bh_(std::max(2, (h + 7) / 8)), bits_(bits), time_(time), levels_(std::max(w, h) > 1000 ? 5 : 4), reach_(kFar) {
  const size_t cells = (size_t)bw_ * 2 * bh_ * 2, all = cells * 16; grey_.resize(all); colours_.resize(all / 2); left_.resize(cells); others_.resize(2 * kFar); if (time_ > 0) { const double busy = (double)w * h / time_ / 1e6; reach_ = busy < 35 ? 3 : busy < 90 ? 2 : 1; if (busy > 90) step_ = 8; }
}
Cleaner::~Cleaner() = default;

/// Copies a picture, with its edges repeated all around, and makes it smaller again and again.
template <class T> bool Cleaner::see(Seen& s) {
  const Pixels p = be_.pixels(*s.f, false); if (!p.data[0]) return false; constexpr bool deep = sizeof(T) > 1; const int w = bw_ * 8, h = bh_ * 8; for (int i = 0, a = w, b = h; i < levels_; i++, a = (a + 1) / 2, b = (b + 1) / 2) s.grey[(size_t)i].size(a, b, 1); if (deep) s.fine.size(w, h, 2); s.colours.size(w / 2, h / 2, 2 * (int)sizeof(T));
  auto sides = []<class U>(U* r, int w, int n) { for (int k = 1; k <= kEdge; k++) for (int u = 0; u < n; u++) { r[-k * n + u] = r[u]; r[(w + k - 1) * n + u] = r[(w - 1) * n + u]; } }; auto ends = [](Plane& l) { for (int k = 1; k <= kEdge; k++) { memcpy(l.at(-kEdge, -k), l.at(-kEdge, 0), (size_t)l.s); memcpy(l.at(-kEdge, l.h - 1 + k), l.at(-kEdge, l.h - 1), (size_t)l.s); } };
  many().run((bh_ + 7) / 8, [&](int part) {
    for (int y = part * 64; y < std::min(h, part * 64 + 64); y++) { const T* r = (const T*)(p.data[0] + std::min(y, h_ - 1) * p.stride[0]); uint8_t* d = s.grey[0].at(0, y);
      if constexpr (deep) { auto* e = (uint16_t*)s.fine.at(0, y); for (int x = 0; x < w_; x++) { e[x] = (uint16_t)(r[x] >> 6); d[x] = (uint8_t)std::min(255, (r[x] + 128) >> 8); } for (int x = w_; x < w; x++) { e[x] = e[w_ - 1]; d[x] = d[w_ - 1]; } sides(e, w, 1); } else { memcpy(d, r, (size_t)w_); for (int x = w_; x < w; x++) d[x] = d[w_ - 1]; } sides(d, w, 1); }
    const int cw = (w_ + 1) / 2; for (int y = part * 32; y < std::min(h / 2, part * 32 + 32); y++) { const T* r = (const T*)(p.data[1] + std::min(y, (h_ + 1) / 2 - 1) * p.stride[1]); T* d = (T*)s.colours.at(0, y); for (int x = 0; x < 2 * cw; x++) d[x] = deep ? (T)(r[x] >> 6) : r[x]; for (int x = cw; x < w / 2; x++) { d[2 * x] = d[2 * cw - 2]; d[2 * x + 1] = d[2 * cw - 1]; } sides(d, w / 2, 2); }
  });
  ends(s.grey[0]); if (deep) ends(s.fine); ends(s.colours);
  for (int i = 1; i < levels_; i++) { const Plane& a = s.grey[(size_t)i - 1]; Plane& b = s.grey[(size_t)i];
    many().run((b.h + 63) / 64, [&](int part) { for (int y = part * 64; y < std::min(b.h, part * 64 + 64); y++) { const uint8_t *p0 = a.at(0, 2 * y), *p1 = p0 + a.s; uint8_t* d = b.at(0, y); for (int x = 0; x < b.w; x++) d[x] = (uint8_t)((p0[2 * x] + p0[2 * x + 1] + p1[2 * x] + p1[2 * x + 1] + 2) >> 2); sides(d, b.w, 1); } }); ends(b); }
  return true;
}

/// Where the blocks of `a` are in `b`, from the smallest size up to half of the full one: at each, a little around where the size before says, and where the neighbours are.
void Cleaner::find(const Seen& a, const Seen& b, Other& o) {
  for (int i = levels_ - 1; i >= 1; i--) {
    const Plane &p = a.grey[(size_t)i], &q = b.grey[(size_t)i]; Way& m = o.way[(size_t)i]; m.w = (p.w + 7) / 8; m.h = (p.h + 7) / 8; m.x.resize((size_t)m.w * m.h); m.y.resize(m.x.size()); const Way* up = i + 1 < levels_ ? &o.way[(size_t)i + 1] : nullptr; const int smooth = (int)(8 * std::max(0.5, (known_ ? all_[kBins] : 4) / (1 << i))) + 2; // what it takes to go another way than the blocks around
    for (int j = 0; j < m.h; j++) for (int k = 0; k < m.w; k++) {
      const int x = std::min(k * 8, std::max(0, p.w - 8)), y = std::min(j * 8, std::max(0, p.h - 8)), at = j * m.w + k; const uint8_t* s = p.at(x, y); int px = 0, py = 0, bx = 0, by = 0, ux = 0, uy = 0; if (up) { ux = std::min(k / 2, up->w - 1); uy = std::min(j / 2, up->h - 1); px = 2 * up->x[(size_t)(uy * up->w + ux)]; py = 2 * up->y[(size_t)(uy * up->w + ux)]; }
      const int x0 = -x - 24, x1 = p.w - x + 16, y0 = -y - 24, y1 = p.h - y + 16; auto cost = [&](int dx, int dy) { return apart<8, 8>(s, p.s, q.at(x + dx, y + dy), q.s) + smooth * (std::abs(dx - px) + std::abs(dy - py)) / 2; }; int best = cost(0, 0);
      auto look = [&](int dx, int dy) { dx = clampv(dx, x0, x1); dy = clampv(dy, y0, y1); if (dx == bx && dy == by) return false; const int c = cost(dx, dy); if (c >= best) return false; best = c; bx = dx; by = dy; return true; };
      if (!up) { for (int dy = -7; dy <= 7; dy++) for (int dx = -9; dx <= 9; dx++) look(dx, dy); }
      else {
        look(px, py); const int sx = k & 1 ? 1 : -1, sy = j & 1 ? 1 : -1; for (auto [ex, ey] : {std::pair{sx, 0}, {0, sy}, {sx, sy}}) { const size_t n = (size_t)(clampv(uy + ey, 0, up->h - 1) * up->w + clampv(ux + ex, 0, up->w - 1)); look(2 * up->x[n], 2 * up->y[n]); }
        if (k) look(m.x[(size_t)at - 1], m.y[(size_t)at - 1]); if (j) look(m.x[(size_t)(at - m.w)], m.y[(size_t)(at - m.w)]);
      }
      for (int n = 0; n < 8; n++) { const int ox = bx, oy = by; bool better = false; for (auto [ex, ey] : {std::pair{1, 0}, {-1, 0}, {0, 1}, {0, -1}}) better |= look(ox + ex, oy + ey); if (!better) break; }
      m.x[(size_t)at] = (int16_t)bx; m.y[(size_t)at] = (int16_t)by;
    }
  }
}

/// One row of blocks of 8 x 8 in full size: where exactly they are in `b`, going by 16 x 16 pixels each, what is there, and how far that is from what `a` has.
template <class T> void Cleaner::fetch(const Seen& a, const Seen& b, Other& o, int j) {
  const Plane &p = a.grey[0], &q = b.grey[0]; const Way& u = o.way[1]; const int s = bw_ * 8; const double noise = known_ ? all_[kBins] : 4; const int smooth = (int)(16 * std::max(0.7, noise)), enough = (int)(256 * kAlike * 1.05 * noise) /* two pictures of the same with that noise are as far apart: there is no better place */; int lx = 0, ly = 0;
  const Plane &pf = sizeof(T) > 1 ? a.fine : p, &qf = sizeof(T) > 1 ? b.fine : q; const ptrdiff_t ps = pf.s / (ptrdiff_t)sizeof(T), qs = qf.s / (ptrdiff_t)sizeof(T), pc = a.colours.s / (ptrdiff_t)sizeof(T), qc = b.colours.s / (ptrdiff_t)sizeof(T);
  for (int k = 0; k < bw_; k++) {
    const int x = k * 8, y = j * 8, wx = clampv(x - 4, -4, p.w - 12), wy = clampv(y - 4, -4, p.h - 12), ux = std::min(k / 2, u.w - 1), uy = std::min(j / 2, u.h - 1), x0 = -x - 20, x1 = p.w - x + 8, y0 = -y - 20, y1 = p.h - y + 8, px = 2 * u.x[(size_t)(uy * u.w + ux)], py = 2 * u.y[(size_t)(uy * u.w + ux)]; const uint8_t* c = p.at(wx, wy); int bx = clampv(px, x0, x1), by = clampv(py, y0, y1);
    auto far = [&](int dx, int dy) { return apart<16, 16, 2>(c, p.s, q.at(wx + dx, wy + dy), q.s); }; auto cost = [&](int dx, int dy, int f) { return f + smooth * (std::abs(dx - px) + std::abs(dy - py)); }; int here = far(bx, by), best = cost(bx, by, here);
    auto look = [&](int dx, int dy) { dx = clampv(dx, x0, x1); dy = clampv(dy, y0, y1); if (dx == bx && dy == by) return; const int f = far(dx, dy), v = cost(dx, dy, f); if (v < best) { best = v; here = f; bx = dx; by = dy; } };
    if (best > enough) { look(0, 0); if (k) look(lx, ly); const int sx = k & 1 ? 1 : -1, sy = j & 1 ? 1 : -1; for (auto [ex, ey] : {std::pair{sx, 0}, {0, sy}}) { const size_t n = (size_t)(clampv(uy + ey, 0, u.h - 1) * u.w + clampv(ux + ex, 0, u.w - 1)); look(2 * u.x[n], 2 * u.y[n]); } }
    int side[4] = {}; bool still = false; for (int n = 0; n < 6 && !still; n++) { const int ox = bx, oy = by; still = true; int i = 0; for (auto [ex, ey] : {std::pair{-1, 0}, {1, 0}, {0, -1}, {0, 1}}) { const int dx = clampv(ox + ex, x0, x1), dy = clampv(oy + ey, y0, y1), f = far(dx, dy), v = cost(dx, dy, f); side[i++] = f; if (v < best) { best = v; here = f; bx = dx; by = dy; still = false; } } }
    lx = bx; ly = by; auto part = [&](int e, int f) { const int m = std::max(e, f) - here; return m > 0 ? clampv((int)std::lround(kSub * 0.5 * (e - f) / m), -kSub / 2, kSub / 2) : 0; }; // around the best place the difference grows evenly to both sides
    const int vx = clampv(bx * kSub + (still ? part(side[0], side[1]) : 0), (x0 - 4) * kSub, (x1 + 4) * kSub), vy = clampv(by * kSub + (still ? part(side[2], side[3]) : 0), (y0 - 4) * kSub, (y1 + 4) * kSub);
    T *d = (T*)o.y.data() + (size_t)y * s + x, *e = (T*)o.c.data() + (size_t)(y / 2) * s + x; between<T>(d, s, (const T*)qf.at(x + (vx >> 3), y + (vy >> 3)), qs, vx & 7, vy & 7); tints<T>(e, s, (const T*)b.colours.at(x / 2 + (vx >> 4), y / 2 + (vy >> 4)), qc, vx & 15, vy & 15);
    const T *me = (const T*)pf.at(x, y), *tint = (const T*)a.colours.at(x / 2, y / 2); for (int v = 0; v < 2; v++) { const size_t at = (size_t)(2 * j + v) * bw_ * 2 + 2 * k; squares<T, 4>(me + 4 * v * ps, ps, d + 4 * v * s, s, &o.e[at]); squares<T, 2>(tint + 2 * v * pc, pc, e + 2 * v * s, s, &o.ec[at]); }
  }
}

/// How much noise there is, by brightness: what is left between neighbours where they agree best. It is known better with every picture.
void Cleaner::guess(const Seen& a, size_t n) {
  constexpr int kSteps = 512; constexpr double kFine = 24; std::array<std::array<int, kSteps>, kBins + 1> l{}; std::array<int, kSteps> lc{}; const int cw = bw_ * 2, by = w_ > 1000 ? 2 : 1; auto step = [](float v) { return std::min(kSteps - 1, (int)(kFine * std::sqrt(v / 2))); };
  for (size_t i = 0; i < std::min<size_t>(2, n); i++) { const Other& o = others_[i]; for (int y = 1; y + 1 < bh_ * 2; y += by) for (int x = 1; x + 1 < cw; x += by) { const size_t at = (size_t)y * cw + x; const auto e = (size_t)step((o.e[at] + o.e[at + 1] + o.e[at + cw] + o.e[at + cw + 1]) / 4); l[(size_t)(*a.grey[2].at(x, y) * kBins / 256)][e]++; l[kBins][e]++; lc[(size_t)step((o.ec[at] + o.ec[at + 1] + o.ec[at + cw] + o.ec[at + cw + 1]) / 4)]++; } }
  auto low = [](const std::array<int, kSteps>& h, int all) { int c = 0; for (int i = 0; i < kSteps; i++) { c += h[(size_t)i]; if (c && c >= all * 0.3) return (i + 0.5) / kFine * 1.06; } return 0.; }; auto sum = [](const std::array<int, kSteps>& h) { int s = 0; for (int v : h) s += v; return s; };
  const double k = known_ ? 0.15 : 1; const int all = sum(l[kBins]); const double whole = low(l[kBins], all); for (size_t i = 0; i <= kBins; i++) { const int c = sum(l[i]); const double v = c < all / 60 ? whole : std::min(low(l[i], c), 1.6 * whole + 0.5); sigma_[i] += k * (v - sigma_[i]); } tint_ += k * (low(lc, sum(lc)) - tint_); known_ = all > 0;
}

/// How much another picture counts, cell by cell: all of it where it is no further off than noise, less and less beyond that.
void Cleaner::weigh(const Seen& a, Other& o, int j) {
  static const auto table = [] { std::array<uint8_t, 257> t; for (int i = 0; i <= 256; i++) t[(size_t)i] = (uint8_t)std::lround(255 * std::exp(-std::max(0., i / 32. - 1))); return t; }(); const float tint = (float)(16 / std::pow(std::max(kLeast, tintAll_ * 1.3), 2)); const int cw = bw_ * 2, ch = bh_ * 2;
  for (int y = 2 * j; y < 2 * j + 2; y++) {
    const float *r = o.e.data() + (size_t)y * cw, *u = y ? r - cw : r, *d = y + 1 < ch ? r + cw : r, *rc = o.ec.data() + (size_t)y * cw, *uc = y ? rc - cw : rc, *dc = y + 1 < ch ? rc + cw : rc; uint8_t* k = o.k.data() + (size_t)y * cw; const uint8_t* g = a.grey[2].at(0, y);
    for (int x = 0; x < cw; x++) { const int l = x ? x - 1 : 0, m = x + 1 < cw ? x + 1 : x; auto even = [&](const float* u, const float* r, const float* d) { return (4 * r[x] + 2 * (r[l] + r[m] + u[x] + d[x]) + u[l] + u[m] + d[l] + d[m]) / 16; }; k[x] = (uint8_t)((table[(size_t)std::min(256.f, even(u, r, d) * by_[g[x]])] * table[(size_t)std::min(256.f, even(uc, rc, dc) * tint)] * kWhole + 32512) / 65025); }
  }
}

/// The average of all of them, by how much they count, for one row of blocks.
template <class T> void Cleaner::mix(const Seen& a, size_t n, int j) {
  using U = std::conditional_t<sizeof(T) == 1, uint16_t, uint32_t>; const int cw = bw_ * 2, ch = bh_ * 2, s = bw_ * 8; std::vector<U> room((size_t)s * 3); U *__restrict A = room.data(), *__restrict B = A + s, *__restrict q = B + s; std::vector<uint8_t> line((size_t)cw + 2); uint8_t* k = line.data() + 1; constexpr float unit = sizeof(T) == 1 ? 256 : 64;
  // How much a cell counts is taken from the four around each pixel. `y8`, `rows`: the place in cells, in 8ths.
  auto weights = [&](const Other& o, int y8) { y8 = clampv(y8, 0, 8 * (ch - 1)); const int y0 = y8 >> 3, f = y8 & 7; const uint8_t *u = o.k.data() + (size_t)y0 * cw, *d = o.k.data() + (size_t)std::min(y0 + 1, ch - 1) * cw; for (int x = 0; x < cw; x++) k[x] = (uint8_t)((u[x] * (8 - f) + d[x] * f + 4) >> 3); k[-1] = k[0]; k[cw] = k[cw - 1]; };
  for (int y = j * 8; y < j * 8 + 8; y++) {
    const T* __restrict r = (const T*)(sizeof(T) > 1 ? a.fine : a.grey[0]).at(0, y); for (int x = 0; x < s; x++) { A[x] = (U)(r[x] * kWhole); B[x] = kWhole; }
    for (size_t i = 0; i < n; i++) { weights(others_[i], 2 * y - 3); for (int x = 0; x < cw; x++) { const int l = k[x - 1], c = k[x], m = k[x + 1]; q[4 * x] = (U)((3 * l + 5 * c + 4) >> 3); q[4 * x + 1] = (U)((l + 7 * c + 4) >> 3); q[4 * x + 2] = (U)((7 * c + m + 4) >> 3); q[4 * x + 3] = (U)((5 * c + 3 * m + 4) >> 3); } const T* __restrict v = (const T*)others_[i].y.data() + (size_t)y * s; for (int x = 0; x < s; x++) { A[x] = (U)(A[x] + (U)(q[x] * (U)v[x])); B[x] = (U)(B[x] + q[x]); } }
    uint16_t* __restrict d = grey_.data() + (size_t)y * s; for (int x = 0; x < s; x++) d[x] = (uint16_t)((float)A[x] / (float)B[x] * unit + 0.5f);
  }
  for (int y = j * 4; y < j * 4 + 4; y++) {
    const T* __restrict r = (const T*)a.colours.at(0, y); for (int x = 0; x < s; x++) { A[x] = (U)(r[x] * kWhole); B[x] = kWhole; }
    for (size_t i = 0; i < n; i++) { weights(others_[i], 4 * y - 2); for (int x = 0; x < cw; x++) { const int l = k[x - 1], c = k[x], m = k[x + 1]; q[4 * x] = q[4 * x + 1] = (U)((l + 3 * c + 2) >> 2); q[4 * x + 2] = q[4 * x + 3] = (U)((3 * c + m + 2) >> 2); } const T* __restrict v = (const T*)others_[i].c.data() + (size_t)y * s; for (int x = 0; x < s; x++) { A[x] = (U)(A[x] + (U)(q[x] * (U)v[x])); B[x] = (U)(B[x] + q[x]); } }
    uint16_t *__restrict U1 = colours_.data() + (size_t)y * s / 2, *__restrict V1 = U1 + colours_.size() / 2; for (int x = 0; x < s / 2; x++) { U1[x] = (uint16_t)((float)A[2 * x] / (float)B[2 * x] * unit + 0.5f); V1[x] = (uint16_t)((float)A[2 * x + 1] / (float)B[2 * x + 1] * unit + 0.5f); }
  }
  for (int y = j * 2; y < j * 2 + 2; y++) for (int x = 0; x < cw; x++) { int sum = kWhole, sq = kWhole * kWhole; for (size_t i = 0; i < n; i++) { const int v = others_[i].k[(size_t)y * cw + x]; sum += v; sq += v * v; } left_[(size_t)y * cw + x] = std::sqrt((float)sq) / (float)sum; }
}

/// What is left of the noise is taken out of the mixed picture, which goes where it belongs: every place is in several squares of 8 x 8, and what is no more than noise in their waves goes.
void Cleaner::put(const Pixels& d) {
  constexpr int step = 4, rows = 64; const int s = bw_ * 8, cw = bw_ * 2, ch = bh_ * 2, across = step_; std::array<Num, 256> most; for (int i = 0; i < 256; i++) most[(size_t)i] = (Num)(kWaves / std::sqrt(by_[(size_t)i] / 16)); const Num tint = (Num)(kWaves * std::max(kLeast, tintAll_)); const bool deep = d.bits > 8;
  auto plane = [&](int which) {
    const int w = which ? s / 2 : s, h = which ? bh_ * 4 : bh_ * 8, W = which ? (d.width + 1) / 2 : d.width, H = which ? (d.height + 1) / 2 : d.height, shift = which ? 1 : 2; const uint16_t* const from[2] = {which ? colours_.data() : grey_.data(), colours_.data() + colours_.size() / 2};
    many().run((H + rows - 1) / rows, [&, which, w, h, W, H, shift](int part) {
      const int y0 = part * rows, y1 = std::min(H, y0 + rows); std::vector<Num> room((size_t)w * 16 * (size_t)(1 + which)); std::vector<float> line((size_t)w * 2); const Y8 all = Y8{} == Y8{};
      for (int y = std::max(0, (y0 - 8 + step) / step * step);; y += step) {
        const int top = std::min(y, h - 8), gy = std::min(ch - 1, (top + 4) >> shift);
        for (int u = 0; u <= which; u++) {
          Num *acc = room.data() + (size_t)w * 16 * (size_t)u, *sum = acc + (size_t)w * 8; // eight rows, used in turn
          for (int q = across > step && (y / step & 1) ? 4 : 0;; q += across) {
            const int x = std::min(q, w - 8); const uint16_t* i = from[u] + (size_t)top * w + x; const int middle = i[3 * w + 3]; const S8 mid = S8{} + (int16_t)(middle >> 1); N8 c[8]; for (int r = 0; r < 8; r++) c[r] = __builtin_convertvector((S8)(load<W8>(i + r * w) >> (uint16_t)1) - mid, N8) * (Num)(1 / 128.); // as steps of 8 bits
            waves(c); turned(c); waves(c); const Num dc = c[0][0], lim = (Num)left_[(size_t)gy * cw + std::min(cw - 1, (x + 4) >> shift)] * (which ? tint : most[(size_t)clampv((middle >> 8) + (int)(dc / 8), 0, 255)]);
            Y8 n{}; for (auto& v : c) { const Y8 in = (v < 0 ? -v : v) > lim; n -= in; v = in ? N8{} : v; } int kept = n[0] + n[1] + n[2] + n[3] + n[4] + n[5] + n[6] + n[7]; if ((dc < 0 ? -dc : dc) <= lim) kept++; c[0][0] = 0; // the brightness of all of it stays
            const Num g = (Num)(1.f / (float)kept); if (kept < 64) { unwave(c); turned(c); unwave(c); }
            for (int r = 0; r < 8; r++) { Num *m = acc + (size_t)((top + r) & 7) * w + x, *o = sum + (size_t)((top + r) & 7) * w + x; if (kept < 64) store(m, load<N8>(m) + c[r] * g); store(o, load<N8>(o) + (all ? N8{} + g : N8{})); } if (x + 8 >= w) break;
          }
        }
        const bool last = top + 8 >= h || y + step >= y1; for (int r = top, end = top + 8 >= h ? h : y + step; r < end; r++) { // these are finished
          if (r >= y0 && r < y1) {
            const float unit = deep ? 4 : 1; uint8_t* to = d.data[which] + r * d.stride[which]; const uint8_t* add = kGrain[r & 7];
            for (int u = 0; u <= which; u++) {
              const Num *__restrict m = room.data() + (size_t)w * 16 * (size_t)u + (size_t)(r & 7) * w, *__restrict o = m + (size_t)w * 8; const uint16_t* __restrict i = from[u] + (size_t)r * w; float* __restrict v = line.data(); for (int x = 0; x < W; x++) v[x] = ((float)i[x] / 256 - (float)(m[x] / o[x])) * unit;
              const int k = 1 + which; if (deep) { auto* e = (uint16_t*)to + u; for (int x = 0; x < W; x++) { const int n = (int)(v[x] + 0.5f); e[x * k] = (uint16_t)((n < 0 ? 0 : n > 1023 ? 1023 : n) << 6); } } else for (int x = 0; x < W; x++) { const int n = (int)(v[x] + (float)add[x & 7] / 256); to[x * k + u] = (uint8_t)(n < 0 ? 0 : n > 255 ? 255 : n); }
            }
          }
          for (int u = 0; u <= which; u++) for (Num* m : {room.data() + (size_t)w * 16 * (size_t)u + (size_t)(r & 7) * w, room.data() + (size_t)w * 16 * (size_t)u + (size_t)w * 8 + (size_t)(r & 7) * w}) std::fill(m, m + w, (Num)0);
        }
        if (last) break;
      }
    });
  };
  plane(0); plane(1);
}

bool Cleaner::make(size_t at, const Out& out) {
  const Seen& a = *seen_[at]; const double t0 = now(), coarse = (a.f->coarse < 0 ? kUnknown : a.f->coarse) * c_.blocks; ColorInfo c = a.f->color; c.bits = bits_; const FramePtr o = be_.blank(*a.f, w_, h_, c); if (!o) return false; std::vector<size_t> who; for (int d = 1; d <= reach_; d++) { if (at >= (size_t)d) who.push_back(at - (size_t)d); if (at + (size_t)d < seen_.size()) who.push_back(at + (size_t)d); } const size_t n = who.size(), all = (size_t)bw_ * 8 * bh_ * 8 * (deep_ ? 2 : 1), cells = left_.size();
  for (size_t i = 0; i < n; i++) { Other& q = others_[i]; if (q.y.size() != all) { q.y.resize(all); q.c.resize(all / 2); q.e.resize(cells); q.ec.resize(cells); q.k.resize(cells); } } const int rows = bh_;
  many().run((int)n, [&](int i) { find(a, *seen_[who[(size_t)i]], others_[(size_t)i]); }); many().run((int)n * rows, [&](int i) { const Seen& b = *seen_[who[(size_t)(i / rows)]]; Other& q = others_[(size_t)(i / rows)]; if (deep_) fetch<uint16_t>(a, b, q, i % rows); else fetch<uint8_t>(a, b, q, i % rows); }); if (n) guess(a, n);
  // How much is to go: the noise, and what coarse storing brought.
  for (size_t i = 0; i <= kBins; i++) all_[i] = std::sqrt(std::pow(sigma_[i] * c_.noise, 2) + std::pow(coarse, 2)); tintAll_ = std::sqrt(std::pow(tint_ * c_.noise, 2) + std::pow(coarse * 0.6, 2));
  for (int i = 0; i < 256; i++) { const double f = clampv((i + 0.5) * kBins / 256 - 0.5, 0., kBins - 1.); const auto k = (size_t)f; by_[(size_t)i] = (float)(16 / std::pow(std::max(kLeast, all_[k] + (f - (double)k) * (all_[std::min(k + 1, (size_t)kBins - 1)] - all_[k])), 2)); }
  many().run((int)n * rows, [&](int i) { weigh(a, others_[(size_t)(i / rows)], i % rows); }); many().run(rows, [&](int j) { if (deep_) mix<uint16_t>(a, n, j); else mix<uint8_t>(a, n, j); });
  { const Pixels d = be_.pixels(*o, true); if (!d.data[0]) return false; put(d); }
  if (time_ > 0) { const double took = now() - t0; took_ = made_ ? took_ + 0.1 * (took - took_) : took; if (++made_ % 24 == 0 && took_ > 0.8 * time_ && (reach_ > 1 || step_ < 8)) { if (reach_ > 1) reach_--; else step_ = 8; logf("cleaning takes %.1f ms: less of it", took_ * 1000); } } // a computer that is too slow for all of it
  return out(o);
}

bool Cleaner::push(const FramePtr& f, const Out& out) {
  std::unique_ptr<Seen> s; if (!spare_.empty()) { s = std::move(spare_.back()); spare_.pop_back(); } else s = std::make_unique<Seen>(); s->f = f; const bool deep = f->color.bits > 8; if (seen_.empty()) deep_ = deep; if (deep != deep_ || f->width != w_ || f->height != h_ || !(deep ? see<uint16_t>(*s) : see<uint8_t>(*s))) return false;
  seen_.push_back(std::move(s)); while (next_ + kFar < seen_.size()) { if (!make(next_, out)) return false; if (next_ >= kFar) { seen_.front()->f.reset(); spare_.push_back(std::move(seen_.front())); seen_.pop_front(); } else next_++; } return true;
}

bool Cleaner::finish(const Out& out) { while (next_ < seen_.size()) if (!make(next_++, out)) return false; seen_.clear(); next_ = 0; return true; }

bool Refresher::push(const FramePtr& f, const Out& out) {
  if (f->width != w_ || f->height != h_ || f->color.bits != in_) { // the first one, or a video that goes on in another size
    if (w_ && !finish(out)) return false; w_ = f->width; h_ = f->height; in_ = f->color.bits; if (c_.tape) { even_ = std::make_unique<Evener>(be_, rate_); tints_ = std::make_unique<Tints>(be_, bits_); } if (c_.noise > 0 || c_.blocks > 0) clean_ = std::make_unique<Cleaner>(be_, c_, w_, h_, c_.tape ? 10 : bits_, live_ ? 0.7 / rate_ : 0);
  }
  return even_ ? even_->push(f, [&](const FramePtr& p) { return clean(p, out); }) : clean(f, out);
}
bool Refresher::clean(const FramePtr& f, const Out& out) { return clean_ ? clean_->push(f, [&](const FramePtr& p) { return last(p, out); }) : last(f, out); }
bool Refresher::last(const FramePtr& f, const Out& out) { if (!tints_) return out(f); const FramePtr p = tints_->make(f); return p && out(p); }
bool Refresher::finish(const Out& out) { if (even_ && !even_->finish([&](const FramePtr& p) { return clean(p, out); })) return false; return !clean_ || clean_->finish([&](const FramePtr& p) { return last(p, out); }); }

}  // namespace lp
