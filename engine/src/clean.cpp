// SPDX-License-Identifier: AGPL-3.0
#include "clean.h"
#include <algorithm>

namespace lp {

namespace {

constexpr int kWhole = 32;                   // how much the picture itself counts, and another one that agrees with it: 7 of them fit into 16 bits
constexpr double kLeast = 0.35;              // below that it is taken for this much
constexpr double kWaves = 2.6;               // waves up to so many times the noise are taken out
constexpr double kUnknown = 3;               // errors of storing, where nothing says how large they are
constexpr double kStored = 0.4;              // of the step in which a wave was stored: up to so much of it is its error (measured: more takes away fine lines, too)
constexpr double kTime = 0.7;                // while watching, all steps together may take so much of the time that a picture is shown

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
EIGHT void turned(N8* a) { for (int n = 0; n < 3; n++) { N8 t[8]; for (int i = 0; i < 4; i++) { t[2 * i] = PICK(Y8, a[i], a[i + 4], 0, 8, 1, 9, 2, 10, 3, 11); t[2 * i + 1] = PICK(Y8, a[i], a[i + 4], 4, 12, 5, 13, 6, 14, 7, 15); } for (int i = 0; i < 8; i++) a[i] = t[i]; } }

}  // namespace

Cleaning Cleaning::of(const Json& j) { Cleaning c; c.noise = clampv(j["noise"].num(0), 0., 2.); c.blocks = clampv(j["blocks"].num(0), 0., 2.); c.fine = j["fine"].boolean(); c.tape = j["tape"].boolean(); return c; }

bool Cleaning::keepsUp(int width, int height, double rate) { return (double)width * height * rate <= 18.5e6 * many().size(); } // (measured with all of it on, while other programs were busy, too: seven do 1080p with 60 pictures a second)

Cleaner::Cleaner(Backend& be, const Cleaning& c, int w, int h, int bits, double time) : Follower(w, h), be_(be), c_(c), bits_(bits), time_(time), reach_(kFar) {
  const size_t cells = (size_t)bw_ * 2 * bh_ * 2, all = cells * 16; grey_.resize(all); colours_.resize(all / 2); left_.resize(cells); others_.resize(2 * kFar); if (time_ > 0) { const double busy = (double)w * h / time_ / 1e6; reach_ = busy < 35 ? 3 : busy < 90 ? 2 : 1; if (busy > 90) step_ = 8; }
}
Cleaner::~Cleaner() = default;

/// How much noise there is, by brightness: what is left between neighbours where they agree best. It is known better with every picture.
void Cleaner::guess(const Seen& a, size_t n) {
  constexpr int kSteps = 512; constexpr double kFine = 24; std::array<std::array<int, kSteps>, kBins + 1> l{}; std::array<int, kSteps> lc{}; const int cw = bw_ * 2, by = w_ > 1000 ? 2 : 1; auto step = [](float v) { return std::min(kSteps - 1, (int)(kFine * std::sqrt(v / 2))); };
  for (size_t i = 0; i < std::min<size_t>(2, n); i++) { const Other& o = others_[i]; for (int y = 1; y + 1 < bh_ * 2; y += by) for (int x = 1; x + 1 < cw; x += by) { const size_t at = (size_t)y * cw + x; const auto e = (size_t)step((o.e[at] + o.e[at + 1] + o.e[at + cw] + o.e[at + cw + 1]) / 4); l[(size_t)(*a.grey[2].at(x, y) * kBins / 256)][e]++; l[kBins][e]++; lc[(size_t)step((o.ec[at] + o.ec[at + 1] + o.ec[at + cw] + o.ec[at + cw + 1]) / 4)]++; } }
  auto low = [](const std::array<int, kSteps>& h, int all) { int c = 0; for (int i = 0; i < kSteps; i++) { c += h[(size_t)i]; if (c && c >= all * 0.3) return (i + 0.5) / kFine * 1.06; } return 0.; }; auto sum = [](const std::array<int, kSteps>& h) { int s = 0; for (int v : h) s += v; return s; };
  const double k = known_ ? 0.15 : 1; const int all = sum(l[kBins]); const double whole = low(l[kBins], all); for (size_t i = 0; i <= kBins; i++) { const int c = sum(l[i]); const double v = c < all / 60 ? whole : std::min(low(l[i], c), 1.6 * whole + 0.5); sigma_[i] += k * (v - sigma_[i]); } tint_ += k * (low(lc, sum(lc)) - tint_); known_ = all > 0;
}

/// The same for a picture that has no neighbours: the noise is what its quietest squares of 8 x 8 have in them, those aside that are quite flat. A camera smooths it, so that there is more of it in long waves than in short ones: how much, these squares show as well.
void Cleaner::alone(const Seen& a) {
  for (size_t which = 0; which < 2; which++) {
    const Plane& p = which ? a.colours : deep_ ? a.fine : a.grey[0]; const int each = which ? 2 : 1, by = 8 * std::max(1, (int)std::sqrt(p.w / 8. * p.h / 8 * each / 40000)); constexpr double kMore = 1.5; /* the quietest have less of it than the others */ struct Square { int x, y, c; float e; size_t shade; }; std::vector<Square> all; std::array<std::vector<float>, kBins> of; std::vector<float> any; N8 w[8]; float v[64];
    const auto see = [&](int x, int y, int c) { // its waves, from the longest to the shortest; returns its brightness
      const auto one = [&](int i, int j) { const uint8_t* r = p.at(0, y + j); const int k = (x + i) * each + c; return deep_ ? (float)((const uint16_t*)r)[k] / 4 : (float)r[k]; };
      const float mid = one(4, 4); for (int j = 0; j < 8; j++) { Num t[8]; for (int i = 0; i < 8; i++) t[i] = (Num)(one(i, j) - mid); w[j] = load<N8>(t); } waves(w); turned(w); waves(w); for (int j = 0; j < 8; j++) { Num t[8]; store(t, w[j]); for (int i = 0; i < 8; i++) v[8 * j + i] = (float)t[i]; } return mid + v[0] / 8; };
    for (int y = 4; y + 8 <= p.h; y += by) for (int x = 4; x + 8 <= p.w; x += by) for (int c = 0; c < each; c++) { const float m = see(x, y, c); if (!which && (m < 3 || m > 252)) continue; /* no noise is seen in what is black or white */ float e = 0; for (int i = 1; i < 64; i++) e += v[i] * v[i]; if (e < 1) continue; const size_t k = which ? 0 : (size_t)clampv((int)m * kBins / 256, 0, kBins - 1); all.push_back({x, y, c, e / 63, k}); of[k].push_back(e / 63); any.push_back(e / 63); }
    const auto quiet = [](std::vector<float>& l, float& most) { if (l.empty()) return 0.; const size_t n = std::min(l.size() - 1, std::max<size_t>(10, l.size() / 25)); std::nth_element(l.begin(), l.begin() + (ptrdiff_t)n, l.end()); most = l[n]; double s = 0; for (size_t i = 0; i <= n; i++) s += l[i]; return kMore * std::sqrt(s / (double)(n + 1)); };
    float most[kBins] = {}, whole = 0; double level[kBins] = {}, sum[64] = {}; const double noise = quiet(any, whole); int n = 0; for (size_t k = 0; k < kBins; k++) if (of[k].size() < any.size() / 60 + 1) { level[k] = noise; most[k] = -1; } else level[k] = std::min(quiet(of[k], most[k]), 1.6 * noise + 0.5);
    for (const Square& q : all) if (q.e <= most[q.shade] && level[q.shade] > 0.03) { see(q.x, q.y, q.c); for (int i = 1; i < 64; i++) sum[i] += v[i] * v[i] / (level[q.shade] * level[q.shade]) * kMore * kMore; n++; } sum[0] = (sum[1] + sum[8]) / 2;
    if (which) tint_ = noise; else { std::copy(level, level + kBins, sigma_.begin()); sigma_[kBins] = noise; }
    // Up to what size each wave goes, for each shade: what is noise in it, and what storing it did to it.
    const size_t shades = which ? 1 : 256; const bool known = steps_.size() == 128; limits_[which].resize(shades * 64);
    for (size_t s = 0; s < shades; s++) { const double f = clampv(((double)s + 0.5) * kBins / 256 - 0.5, 0., kBins - 1.); const auto k = (size_t)f; const double l = which ? noise : level[k] + (f - (double)k) * (level[std::min(k + 1, (size_t)kBins - 1)] - level[k]);
      for (size_t i = 0; i < 64; i++) { const double g = std::max(kLeast * kLeast, l * l * c_.noise * c_.noise * (n ? sum[i] / n : 1)), e = c_.blocks * (known ? kStored * steps_[64 * which + (i & 7) * 8 + (i >> 3)] : kWaves * (a.f->coarse < 0 ? kUnknown : a.f->coarse) * (which ? 0.3 : 1)); limits_[which][64 * s + i] = (Num)std::sqrt(kWaves * kWaves * g + e * e); } }
  }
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
void Cleaner::put(const Pixels& d, bool alone) {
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
            waves(c); turned(c); waves(c); const Num dc = c[0][0]; const auto shade = (size_t)clampv((middle >> 8) + (int)(dc / 8), 0, 255); const Num* const own = alone ? limits_[which].data() + (which ? 0 : 64 * shade) : nullptr; const Num lim = own ? own[0] : (Num)left_[(size_t)gy * cw + std::min(cw - 1, (x + 4) >> shift)] * (which ? tint : most[shade]);
            Y8 n{}; if (own) for (int r = 0; r < 8; r++) { const Y8 in = (c[r] < 0 ? -c[r] : c[r]) > load<N8>(own + 8 * r); n -= in; c[r] = in ? N8{} : c[r]; } else for (auto& v : c) { const Y8 in = (v < 0 ? -v : v) > lim; n -= in; v = in ? N8{} : v; } int kept = n[0] + n[1] + n[2] + n[3] + n[4] + n[5] + n[6] + n[7]; if ((dc < 0 ? -dc : dc) <= lim) kept++; c[0][0] = 0; // the brightness of all of it stays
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
  const Seen& a = *seen_[at]; const double t0 = now(), coarse = (a.f->coarse < 0 ? kUnknown : a.f->coarse) * c_.blocks; ColorInfo c = a.f->color; c.bits = bits_; const FramePtr o = be_.blank(*a.f, w_, h_, c); if (!o) return false; std::vector<size_t> who; for (int d = 1; d <= reach_; d++) { if (at >= (size_t)d) who.push_back(at - (size_t)d); if (at + (size_t)d < seen_.size()) who.push_back(at + (size_t)d); } const size_t n = who.size(); for (size_t i = 0; i < n; i++) ready(others_[i], deep_); const int rows = bh_;
  many().run((int)n, [&](int i) { find(a, *seen_[who[(size_t)i]], others_[(size_t)i]); }); many().run((int)n * rows, [&](int i) { const Seen& b = *seen_[who[(size_t)(i / rows)]]; Other& q = others_[(size_t)(i / rows)]; if (deep_) fetch<uint16_t>(a, b, q, i % rows); else fetch<uint8_t>(a, b, q, i % rows); }); if (n) guess(a, n); else alone(a);
  // How much is to go: the noise, and what coarse storing brought.
  for (size_t i = 0; i <= kBins; i++) all_[i] = std::sqrt(std::pow(sigma_[i] * c_.noise, 2) + std::pow(coarse, 2)); noise_ = all_[kBins]; tintAll_ = std::sqrt(std::pow(tint_ * c_.noise, 2) + std::pow(coarse * 0.3, 2));
  for (int i = 0; i < 256; i++) { const double f = clampv((i + 0.5) * kBins / 256 - 0.5, 0., kBins - 1.); const auto k = (size_t)f; by_[(size_t)i] = (float)(16 / std::pow(std::max(kLeast, all_[k] + (f - (double)k) * (all_[std::min(k + 1, (size_t)kBins - 1)] - all_[k])), 2)); }
  many().run((int)n * rows, [&](int i) { weigh(a, others_[(size_t)(i / rows)], i % rows); }); many().run(rows, [&](int j) { if (deep_) mix<uint16_t>(a, n, j); else mix<uint8_t>(a, n, j); });
  { const Pixels d = be_.pixels(*o, true); if (!d.data[0]) return false; put(d, !n); }
  if (time_ > 0) { const double took = now() - t0; took_ = made_ ? took_ + 0.1 * (took - took_) : took; if (++made_ % 24 == 0 && took_ > 0.8 * time_ && (reach_ > 1 || step_ < 8)) { if (reach_ > 1) reach_--; else step_ = 8; logf("cleaning takes %.1f ms: less of it", took_ * 1000); } } // a computer that is too slow for all of it
  return out(o);
}

bool Cleaner::push(const FramePtr& f, const Out& out) {
  std::unique_ptr<Seen> s; if (!spare_.empty()) { s = std::move(spare_.back()); spare_.pop_back(); } else s = std::make_unique<Seen>(); s->f = f; const bool deep = f->color.bits > 8; if (seen_.empty()) deep_ = deep; if (deep != deep_ || f->width != w_ || f->height != h_) return false; const Pixels p = be_.pixels(*f, false); if (!p.data[0]) return false; if (deep) see<uint16_t>(p, *s); else see<uint8_t>(p, *s);
  seen_.push_back(std::move(s)); while (next_ + kFar < seen_.size()) { if (!make(next_, out)) return false; if (next_ >= kFar) { seen_.front()->f.reset(); spare_.push_back(std::move(seen_.front())); seen_.pop_front(); } else next_++; } return true;
}

bool Cleaner::finish(const Out& out) { while (next_ < seen_.size()) if (!make(next_++, out)) return false; seen_.clear(); next_ = 0; return true; }

Beside::~Beside() { { std::lock_guard<std::mutex> l(m_); stop_ = true; } cv_.notify_all(); th_.join(); }
bool Beside::give(std::unique_lock<std::mutex>& l, const Out& out) { while (!done_.empty()) { const FramePtr f = std::move(done_.front()); done_.pop_front(); l.unlock(); const bool more = out(f); l.lock(); if (!more) return false; } return !bad_; }
bool Beside::push(const FramePtr& f, const Out& out) {
  std::unique_lock<std::mutex> l(m_); while (true) { if (!give(l, out)) return false; if (todo_.size() < kMost) break; cv_.wait(l, [&] { return bad_ || !done_.empty() || todo_.size() < kMost; }); } todo_.push_back(f); cv_.notify_all(); return true;
}
bool Beside::finish(const Out& out) { std::unique_lock<std::mutex> l(m_); last_ = true; cv_.notify_all(); while (true) { if (!give(l, out)) return false; if (over_) return true; cv_.wait(l, [&] { return bad_ || over_ || !done_.empty(); }); } }
void Beside::work() {
  const OwnHands own(clampv((int)std::thread::hardware_concurrency() / 3, 1, 3)); const Out out = [this](const FramePtr& f) { { std::lock_guard<std::mutex> l(m_); if (stop_) return false; done_.push_back(f); } cv_.notify_all(); return true; };
  for (std::unique_lock<std::mutex> l(m_); !over_ && !bad_;) {
    cv_.wait(l, [&] { return stop_ || last_ || !todo_.empty(); }); if (stop_) return; FramePtr f; if (!todo_.empty()) { f = std::move(todo_.front()); todo_.pop_front(); cv_.notify_all(); }
    l.unlock(); const bool ok = f ? each_(f, out) : rest_(out), end = !f; f.reset(); l.lock(); if (ok) over_ = end; else bad_ = true; cv_.notify_all();
  }
}

Refresher::~Refresher() { second_.reset(); if (many_) logf("cleaning %d x %d took for each of %lld pictures: %.1f ms for flicker, %.1f for noise, %.1f for fine lines, %.1f for the colours of tapes", w_, h_, (long long)many_, took_[0] * 1000 / many_, took_[1] * 1000 / many_, took_[2] * 1000 / many_, took_[3] * 1000 / many_); }

bool Refresher::push(const FramePtr& f, const Out& out) {
  many_++;
  if (f->width != w_ || f->height != h_ || f->color.bits != in_) { // the first one, or a video that goes on in another size
    if (w_ && !finish(out)) return false; w_ = f->width; h_ = f->height; in_ = f->color.bits; if (c_.tape) { even_ = std::make_unique<Evener>(be_, rate_); tints_ = std::make_unique<Tints>(be_, bits_); }
    if (c_.fine) { fine_ = Finer::make(be_, w_, h_, c_.tape ? 10 : bits_, rate_, live_, others_, without_); if (!fine_) { logf("no fine lines: %s", without_.c_str()); c_.fine = false; c_.blocks = std::max(c_.blocks, 1.5); } } if (c_.noise > 0 || c_.blocks > 0 || (c_.fine && in_ < 10)) clean_ = std::make_unique<Cleaner>(be_, c_, w_, h_, c_.tape || c_.fine ? 10 : bits_, live_ ? kTime / rate_ : 0);
    if (clean_ && (fine_ || tints_)) second_ = std::make_unique<Beside>([this](const FramePtr& p, const Out& o) { return fine(p, o); }, [this](const Out& o) { return rest(o); });
  }
  return even_ ? timed(0, [&](const Out& next) { return even_->push(f, next); }, [&](const FramePtr& p) { return clean(p, out); }) : clean(f, out);
}
/// Runs a step, and counts how long it takes without what comes after it.
template <class F> bool Refresher::timed(int which, const F& step, const Out& next) { const double t = now(); double other = 0; const bool ok = step([&](const FramePtr& p) { const double u = now(); const bool more = next(p); other += now() - u; return more; }); const double spent = now() - t - other; took_[which] += spent; lately_[which] += 0.1 * (spent - lately_[which]); return ok; }
bool Refresher::clean(const FramePtr& f, const Out& out) { if (clean_ && many_ % 24 == 0) clean_->within(std::max(0.2, kTime - rate_ * lately_[0]) / rate_); return clean_ ? timed(1, [&](const Out& next) { return clean_->push(f, next); }, [&](const FramePtr& p) { return after(p, out); }) : fine(f, out); }
bool Refresher::after(const FramePtr& f, const Out& out) { return second_ ? second_->push(f, out) : fine(f, out); }
bool Refresher::fine(const FramePtr& f, const Out& out) { return fine_ ? timed(2, [&](const Out& next) { return fine_->push(f, next); }, [&](const FramePtr& p) { return last(p, out); }) : last(f, out); }
bool Refresher::last(const FramePtr& f, const Out& out) { return tints_ ? timed(3, [&](const Out& next) { const FramePtr p = tints_->make(f); return p && next(p); }, out) : out(f); }
bool Refresher::finish(const Out& out) {
  if (even_ && !even_->finish([&](const FramePtr& p) { return clean(p, out); })) return false; if (clean_ && !clean_->finish([&](const FramePtr& p) { return after(p, out); })) return false; const bool ok = second_ ? second_->finish(out) : rest(out); second_.reset(); in_ = 0; return ok;
}
bool Refresher::rest(const Out& out) { return !fine_ || fine_->finish([&](const FramePtr& p) { return last(p, out); }); }

}  // namespace lp
