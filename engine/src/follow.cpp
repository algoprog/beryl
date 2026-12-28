// SPDX-License-Identifier: AGPL-3.0
#include "follow.h"
#include "eight.h"
#include <algorithm>

namespace lp {

static thread_local Hands* mine = nullptr;
Hands& many() { static Hands h(clampv((int)std::thread::hardware_concurrency() - 3, 1, 7)); return mine ? *mine : h; }
OwnHands::OwnHands(int n) : h(n) { mine = &h; }
OwnHands::~OwnHands() { mine = nullptr; }

namespace {

constexpr int kSub = 8;                      // movement is known to an eighth of a pixel
constexpr double kAlike = 1.128;             // how far two pictures with noise of 1 are apart, on average

/// The sum of what two squares are apart; with S = 2 from every second row.
template <int W, int H, int S = 1> inline int apart(const uint8_t* __restrict a, ptrdiff_t as, const uint8_t* __restrict b, ptrdiff_t bs) { uint32_t s = 0; for (int y = 0; y < H; y += S, a += S * as, b += S * bs) for (int x = 0; x < W; x++) { const int d = a[x] - b[x]; s += (uint32_t)(d < 0 ? -d : d); } return (int)s * S; }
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

}  // namespace

void Follower::Plane::size(int width, int height, int u) { w = width; h = height; unit = u; s = (w + 2 * kEdge) * u; v.resize((size_t)s * (h + 2 * kEdge)); }

Follower::Follower(int w, int h) : w_(w), h_(h), bw_(std::max(2, (w + 7) / 8)), bh_(std::max(2, (h + 7) / 8)), levels_(std::max(w, h) > 1000 ? 5 : 4) {}

void Follower::ready(Other& q, bool deep) const {
  const size_t cells = (size_t)bw_ * 2 * bh_ * 2, all = cells * 16 * (deep ? 2 : 1); if (q.y.size() == all) return; q.y.resize(all); q.c.resize(all / 2); q.e.resize(cells); q.ec.resize(cells); q.k.resize(cells); q.vx.resize(cells / 4); q.vy.resize(cells / 4);
}

/// Copies a picture, with its edges repeated all around, and makes it smaller again and again.
template <class T> void Follower::see(const Pixels& p, Seen& s) const {
  constexpr bool deep = sizeof(T) > 1; const int w = bw_ * 8, h = bh_ * 8; for (int i = 0, a = w, b = h; i < levels_; i++, a = (a + 1) / 2, b = (b + 1) / 2) s.grey[(size_t)i].size(a, b, 1); if (deep) s.fine.size(w, h, 2); s.colours.size(w / 2, h / 2, 2 * (int)sizeof(T));
  auto sides = []<class U>(U* r, int w, int n) { for (int k = 1; k <= kEdge; k++) for (int u = 0; u < n; u++) { r[-k * n + u] = r[u]; r[(w + k - 1) * n + u] = r[(w - 1) * n + u]; } }; auto ends = [](Plane& l) { for (int k = 1; k <= kEdge; k++) { memcpy(l.at(-kEdge, -k), l.at(-kEdge, 0), (size_t)l.s); memcpy(l.at(-kEdge, l.h - 1 + k), l.at(-kEdge, l.h - 1), (size_t)l.s); } };
  many().run((bh_ + 7) / 8, [&](int part) {
    for (int y = part * 64; y < std::min(h, part * 64 + 64); y++) { const T* r = (const T*)(p.data[0] + std::min(y, h_ - 1) * p.stride[0]); uint8_t* d = s.grey[0].at(0, y);
      if constexpr (deep) { auto* e = (uint16_t*)s.fine.at(0, y); for (int x = 0; x < w_; x++) { e[x] = (uint16_t)(r[x] >> 6); d[x] = (uint8_t)std::min(255, (r[x] + 128) >> 8); } for (int x = w_; x < w; x++) { e[x] = e[w_ - 1]; d[x] = d[w_ - 1]; } sides(e, w, 1); } else { memcpy(d, r, (size_t)w_); for (int x = w_; x < w; x++) d[x] = d[w_ - 1]; } sides(d, w, 1); }
    const int cw = (w_ + 1) / 2; for (int y = part * 32; y < std::min(h / 2, part * 32 + 32); y++) { const T* r = (const T*)(p.data[1] + std::min(y, (h_ + 1) / 2 - 1) * p.stride[1]); T* d = (T*)s.colours.at(0, y); for (int x = 0; x < 2 * cw; x++) d[x] = deep ? (T)(r[x] >> 6) : r[x]; for (int x = cw; x < w / 2; x++) { d[2 * x] = d[2 * cw - 2]; d[2 * x + 1] = d[2 * cw - 1]; } sides(d, w / 2, 2); }
  });
  ends(s.grey[0]); if (deep) ends(s.fine); ends(s.colours);
  for (int i = 1; i < levels_; i++) { const Plane& a = s.grey[(size_t)i - 1]; Plane& b = s.grey[(size_t)i];
    many().run((b.h + 63) / 64, [&](int part) { for (int y = part * 64; y < std::min(b.h, part * 64 + 64); y++) { const uint8_t *p0 = a.at(0, 2 * y), *p1 = p0 + a.s; uint8_t* d = b.at(0, y); for (int x = 0; x < b.w; x++) d[x] = (uint8_t)((p0[2 * x] + p0[2 * x + 1] + p1[2 * x] + p1[2 * x + 1] + 2) >> 2); sides(d, b.w, 1); } }); ends(b); }
}

/// Where the blocks of `a` are in `b`, from the smallest size up to half of the full one: at each, a little around where the size before says, and where the neighbours are.
void Follower::find(const Seen& a, const Seen& b, Other& o) const {
  for (int i = levels_ - 1; i >= 1; i--) {
    const Plane &p = a.grey[(size_t)i], &q = b.grey[(size_t)i]; Way& m = o.way[(size_t)i]; m.w = (p.w + 7) / 8; m.h = (p.h + 7) / 8; m.x.resize((size_t)m.w * m.h); m.y.resize(m.x.size()); const Way* up = i + 1 < levels_ ? &o.way[(size_t)i + 1] : nullptr; const int smooth = (int)(8 * std::max(0.5, noise_ / (1 << i))) + 2; // what it takes to go another way than the blocks around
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
template <class T> void Follower::fetch(const Seen& a, const Seen& b, Other& o, int j) const {
  const Plane &p = a.grey[0], &q = b.grey[0]; const Way& u = o.way[1]; const int s = bw_ * 8; const int smooth = (int)(16 * std::max(0.7, noise_)), enough = (int)(256 * kAlike * 1.05 * noise_) /* two pictures of the same with that noise are as far apart: there is no better place */; int lx = 0, ly = 0;
  const Plane &pf = sizeof(T) > 1 ? a.fine : p, &qf = sizeof(T) > 1 ? b.fine : q; const ptrdiff_t ps = pf.s / (ptrdiff_t)sizeof(T), qs = qf.s / (ptrdiff_t)sizeof(T), pc = a.colours.s / (ptrdiff_t)sizeof(T), qc = b.colours.s / (ptrdiff_t)sizeof(T);
  for (int k = 0; k < bw_; k++) {
    const int x = k * 8, y = j * 8, wx = clampv(x - 4, -4, p.w - 12), wy = clampv(y - 4, -4, p.h - 12), ux = std::min(k / 2, u.w - 1), uy = std::min(j / 2, u.h - 1), x0 = -x - 20, x1 = p.w - x + 8, y0 = -y - 20, y1 = p.h - y + 8, px = 2 * u.x[(size_t)(uy * u.w + ux)], py = 2 * u.y[(size_t)(uy * u.w + ux)]; const uint8_t* c = p.at(wx, wy); int bx = clampv(px, x0, x1), by = clampv(py, y0, y1);
    auto far = [&](int dx, int dy) { return apart<16, 16, 2>(c, p.s, q.at(wx + dx, wy + dy), q.s); }; auto cost = [&](int dx, int dy, int f) { return f + smooth * (std::abs(dx - px) + std::abs(dy - py)); }; int here = far(bx, by), best = cost(bx, by, here);
    auto look = [&](int dx, int dy) { dx = clampv(dx, x0, x1); dy = clampv(dy, y0, y1); if (dx == bx && dy == by) return; const int f = far(dx, dy), v = cost(dx, dy, f); if (v < best) { best = v; here = f; bx = dx; by = dy; } };
    if (best > enough) { look(0, 0); if (k) look(lx, ly); const int sx = k & 1 ? 1 : -1, sy = j & 1 ? 1 : -1; for (auto [ex, ey] : {std::pair{sx, 0}, {0, sy}}) { const size_t n = (size_t)(clampv(uy + ey, 0, u.h - 1) * u.w + clampv(ux + ex, 0, u.w - 1)); look(2 * u.x[n], 2 * u.y[n]); } }
    int side[4] = {}; bool still = false; for (int n = 0; n < 6 && !still; n++) { const int ox = bx, oy = by; still = true; int i = 0; for (auto [ex, ey] : {std::pair{-1, 0}, {1, 0}, {0, -1}, {0, 1}}) { const int dx = clampv(ox + ex, x0, x1), dy = clampv(oy + ey, y0, y1), f = far(dx, dy), v = cost(dx, dy, f); side[i++] = f; if (v < best) { best = v; here = f; bx = dx; by = dy; still = false; } } }
    lx = bx; ly = by; auto part = [&](int e, int f) { const int m = std::max(e, f) - here; return m > 0 ? clampv((int)std::lround(kSub * 0.5 * (e - f) / m), -kSub / 2, kSub / 2) : 0; }; // around the best place the difference grows evenly to both sides
    const int vx = clampv(bx * kSub + (still ? part(side[0], side[1]) : 0), (x0 - 4) * kSub, (x1 + 4) * kSub), vy = clampv(by * kSub + (still ? part(side[2], side[3]) : 0), (y0 - 4) * kSub, (y1 + 4) * kSub);
    o.vx[(size_t)(j * bw_ + k)] = (int16_t)vx; o.vy[(size_t)(j * bw_ + k)] = (int16_t)vy; T *d = (T*)o.y.data() + (size_t)y * s + x, *e = (T*)o.c.data() + (size_t)(y / 2) * s + x; between<T>(d, s, (const T*)qf.at(x + (vx >> 3), y + (vy >> 3)), qs, vx & 7, vy & 7); tints<T>(e, s, (const T*)b.colours.at(x / 2 + (vx >> 4), y / 2 + (vy >> 4)), qc, vx & 15, vy & 15);
    const T *me = (const T*)pf.at(x, y), *tint = (const T*)a.colours.at(x / 2, y / 2); for (int v = 0; v < 2; v++) { const size_t at = (size_t)(2 * j + v) * bw_ * 2 + 2 * k; squares<T, 4>(me + 4 * v * ps, ps, d + 4 * v * s, s, &o.e[at]); squares<T, 2>(tint + 2 * v * pc, pc, e + 2 * v * s, s, &o.ec[at]); }
  }
}


void Follower::bring(const Plane& y, const Plane& c, const Other& o, int j, uint16_t* to, uint16_t* colours) const {
  const int s = bw_ * 8; const ptrdiff_t ys = y.s / 2, cs = c.s / 2; for (int k = 0; k < bw_; k++) { const int vx = o.vx[(size_t)(j * bw_ + k)], vy = o.vy[(size_t)(j * bw_ + k)]; between<uint16_t>(to + 8 * k, s, (const uint16_t*)y.at(8 * k + (vx >> 3), 8 * j + (vy >> 3)), ys, vx & 7, vy & 7); tints<uint16_t>(colours + 8 * k, s, (const uint16_t*)c.at(4 * k + (vx >> 4), 4 * j + (vy >> 4)), cs, vx & 15, vy & 15); }
}

void Follower::around(Plane& p, int each) {
  for (int y = 0; y < p.h; y++) { auto* r = (uint16_t*)p.at(0, y); for (int k = 1; k <= kEdge; k++) for (int u = 0; u < each; u++) { r[-k * each + u] = r[u]; r[(p.w + k - 1) * each + u] = r[(p.w - 1) * each + u]; } }
  for (int k = 1; k <= kEdge; k++) { memcpy(p.at(-kEdge, -k), p.at(-kEdge, 0), (size_t)p.s); memcpy(p.at(-kEdge, p.h - 1 + k), p.at(-kEdge, p.h - 1), (size_t)p.s); }
}

template void Follower::see<uint8_t>(const Pixels&, Seen&) const; template void Follower::see<uint16_t>(const Pixels&, Seen&) const;
template void Follower::fetch<uint8_t>(const Seen&, const Seen&, Other&, int) const; template void Follower::fetch<uint16_t>(const Seen&, const Seen&, Other&, int) const;

}  // namespace lp
