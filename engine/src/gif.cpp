// SPDX-License-Identifier: AGPL-3.0
#include "gif.h"
#include "media.h"
#include <algorithm>
#include <array>
#include <cmath>

namespace lp {

namespace {
constexpr int kColours = 255, kNone = 255 /* "as it was before" */, kBits = 6, kCells = 1 << (3 * kBits), kSame = 5 /* of 255: a smaller change is left out */;
inline int cell(const uint8_t* c) { return (c[0] >> (8 - kBits)) << (2 * kBits) | (c[1] >> (8 - kBits)) << kBits | c[2] >> (8 - kBits); }

/// Colours the way eyes tell them apart (Oklab): the distance between two is how different they look.
struct Lab { float l = 0, a = 0, b = 0; float to(const Lab& o) const { const float x = l - o.l, y = a - o.a, z = b - o.b; return x * x + y * y + z * z; } };
Lab lab(float r, float g, float b) {
  auto in = [](float v) { v /= 255; return v <= 0.04045f ? v / 12.92f : std::pow((v + 0.055f) / 1.055f, 2.4f); }; r = in(r); g = in(g); b = in(b);
  const float l = std::cbrt(0.4122214708f * r + 0.5363325363f * g + 0.0514459929f * b), m = std::cbrt(0.2119034982f * r + 0.6806995451f * g + 0.1073969566f * b), s = std::cbrt(0.0883024619f * r + 0.2817188376f * g + 0.6299787005f * b);
  return {0.2104542553f * l + 0.7936177850f * m - 0.0040720468f * s, 1.9779984951f * l - 2.4285922050f * m + 0.4505937099f * s, 0.0259040371f * l + 0.7827717662f * m - 0.8086757660f * s};
}
struct Colour { Lab at; float weight = 0; float rgb[3] = {}; int cell = 0; };

/// The colours that stand for all others: boxes are divided until there are enough, then each moves to the middle of those that are nearest to it.
std::vector<Colour> palette(std::vector<Colour>& all) {
  if ((int)all.size() <= kColours) return all; struct Part { size_t from, to; int axis; double spread; }; std::vector<Part> parts;
  auto part = [&](size_t a, size_t b) { double w = 0, m[3] = {}, q[3] = {}; for (size_t i = a; i < b; i++) { const float v[3] = {all[i].at.l, all[i].at.a, all[i].at.b}; const double k = all[i].weight; w += k; for (int c = 0; c < 3; c++) { m[c] += k * v[c]; q[c] += k * v[c] * v[c]; } } int best = 0; double s[3]; for (int c = 0; c < 3; c++) { s[c] = q[c] - m[c] * m[c] / w; if (s[c] > s[best]) best = c; } return Part{a, b, best, b - a > 1 ? s[best] : -1}; };
  auto of = [&](const Colour& c, int axis) { return axis == 0 ? c.at.l : axis == 1 ? c.at.a : c.at.b; }; parts.push_back(part(0, all.size()));
  while ((int)parts.size() < kColours) {
    auto it = std::max_element(parts.begin(), parts.end(), [](const Part& a, const Part& b) { return a.spread < b.spread; }); if (it->spread <= 0) break; const Part p = *it; double w = 0, m = 0; for (size_t i = p.from; i < p.to; i++) { w += all[i].weight; m += all[i].weight * of(all[i], p.axis); } const float mid = (float)(m / w);
    size_t at = (size_t)(std::partition(all.begin() + (long)p.from, all.begin() + (long)p.to, [&](const Colour& c) { return of(c, p.axis) < mid; }) - all.begin()); at = clampv(at, p.from + 1, p.to - 1); *it = part(p.from, at); parts.push_back(part(at, p.to));
  }
  std::vector<Colour> out(parts.size()); std::vector<int> mine(all.size()); for (size_t k = 0; k < parts.size(); k++) for (size_t i = parts[k].from; i < parts[k].to; i++) mine[i] = (int)k;
  for (int round = 0; round < 7; round++) {
    std::vector<std::array<double, 7>> sum(out.size(), std::array<double, 7>{}); for (size_t i = 0; i < all.size(); i++) { auto& s = sum[(size_t)mine[i]]; const Colour& c = all[i]; const double w = c.weight; const double v[7] = {w, w * c.at.l, w * c.at.a, w * c.at.b, w * c.rgb[0], w * c.rgb[1], w * c.rgb[2]}; for (int k = 0; k < 7; k++) s[(size_t)k] += v[k]; }
    for (size_t k = 0; k < out.size(); k++) if (const auto& s = sum[k]; s[0] > 0) { out[k].at = {(float)(s[1] / s[0]), (float)(s[2] / s[0]), (float)(s[3] / s[0])}; for (int c = 0; c < 3; c++) out[k].rgb[c] = (float)(s[(size_t)c + 4] / s[0]); } if (round == 6) break;
    hands().run((int)((all.size() + 1023) / 1024), [&](int n) { for (size_t i = (size_t)n * 1024; i < std::min(all.size(), (size_t)(n + 1) * 1024); i++) { float best = 1e9f; for (size_t k = 0; k < out.size(); k++) if (const float d = all[i].at.to(out[k].at); d < best) { best = d; mine[i] = (int)k; } } });
  }
  return out;
}

/// Packs numbers of colours the way a GIF wants them (LZW). For a dot that stays as it is there are two numbers, and the one that fits is taken.
class Packer {
 public:
  explicit Packer(std::vector<uint8_t>& out) : out_(out), next_((size_t)4096 * 256) {}
  void begin() { out_.push_back(8); bits_ = 0; room_ = 0; size_ = 9; block_ = out_.size(); out_.push_back(0); clear(); code_ = -1; }
  void put(int c, int other) {
    if (code_ < 0) { code_ = c; return; } int n = next_[(size_t)code_ * 256 + (size_t)c]; if (!n && other >= 0) n = next_[(size_t)code_ * 256 + (size_t)other]; if (n) { code_ = n; return; }
    code(code_); if (count_ < 4096) { next_[(size_t)code_ * 256 + (size_t)c] = (int16_t)count_; grow(); } else clear(); code_ = c;
  }
  void end() { if (code_ >= 0) { code(code_); grow(); } code(257); if (room_) byte((uint8_t)bits_); if (out_.size() - block_ > 1) { out_[block_] = (uint8_t)(out_.size() - block_ - 1); out_.push_back(0); } else out_[block_] = 0; }
 private:
  std::vector<uint8_t>& out_; std::vector<int16_t> next_; uint32_t bits_ = 0; int room_ = 0, size_ = 9, count_ = 258, code_ = -1; size_t block_ = 0;
  void grow() { if (++count_ > (1 << size_) && size_ < 12) size_++; }
  void clear() { code(256); std::fill(next_.begin(), next_.end(), (int16_t)0); size_ = 9; count_ = 258; }
  void code(int c) { bits_ |= (uint32_t)c << room_; room_ += size_; while (room_ >= 8) { byte((uint8_t)bits_); bits_ >>= 8; room_ -= 8; } }
  void byte(uint8_t b) { out_.push_back(b); if (out_.size() - block_ == 256) { out_[block_] = 255; block_ = out_.size(); out_.push_back(0); } }
};

/// Light of a video with a high dynamic range, brought down to what a GIF can show; and its wider colours to the usual ones.
struct Light {
  std::vector<float> in; std::vector<uint8_t> out; bool hlg, wide;
  Light(bool hlg, bool wide) : in(65536), out(4097), hlg(hlg), wide(wide) {
    for (int i = 0; i < 65536; i++) { const double e = i / 65535.; if (hlg) in[(size_t)i] = (float)(e <= 0.5 ? e * e / 3 : (std::exp((e - 0.55991073) / 0.17883277) + 0.28466892) / 12); else { const double p = std::pow(e, 1 / 78.84375); in[(size_t)i] = (float)(10000 / 203. * std::pow(std::max(p - 0.8359375, 0.) / (18.8515625 - 18.6875 * p), 1 / 0.1593017578125)); } } // 1 is the white of a page
    for (int i = 0; i <= 4096; i++) { const double v = i / 4096.; out[(size_t)i] = (uint8_t)std::lround(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * std::pow(v, 1 / 2.4) - 0.055)); }
  }
  void operator()(const uint16_t* s, uint8_t* d) const {
    float r = in[s[0]], g = in[s[1]], b = in[s[2]]; if (hlg) { const float k = 1000 / 203.f * std::pow(std::max(1e-6f, 0.2627f * r + 0.678f * g + 0.0593f * b), 0.2f); r *= k; g *= k; b *= k; } if (wide) { const float x = 1.6605f * r - 0.5876f * g - 0.0728f * b, y = -0.1246f * r + 1.1329f * g - 0.0083f * b, z = -0.0182f * r - 0.1006f * g + 1.1187f * b; r = x; g = y; b = z; }
    const float most = std::max(r, std::max(g, b)), knee = 0.6f; if (most > knee) { const float t = (most - knee) / (1 - knee), top = (1000 / 203.f - knee) / (1 - knee), k = (knee + (1 - knee) * std::min(1.f, t * (1 + t / (top * top)) / (1 + t))) / most; r *= k; g *= k; b *= k; }
    d[0] = out[(size_t)(clampv(r, 0.f, 1.f) * 4096 + 0.5f)]; d[1] = out[(size_t)(clampv(g, 0.f, 1.f) * 4096 + 0.5f)]; d[2] = out[(size_t)(clampv(b, 0.f, 1.f) * 4096 + 0.5f)];
  }
};
}  // namespace

Gif::Gif(int w, int h, double pixel, int most) { double a = w * (pixel > 0 ? pixel : 1), b = h; const double k = std::min(1., most / std::max(a, b)); width = std::max(2, (int)std::lround(a * k)); height = std::max(2, (int)std::lround(b * k)); }
Gif::~Gif() { sws_freeContext(sws_); }

bool Gif::add(const Pixels& p, const ColorInfo& c, int transfer, int primaries, double time) {
  const bool pq = transfer == AVCOL_TRC_SMPTE2084, hlg = transfer == AVCOL_TRC_ARIB_STD_B67, hdr = pq || hlg; if (!p.data[0]) return false; sws_ = sws_getCachedContext(sws_, p.width, p.height, p.bits > 8 ? AV_PIX_FMT_P010 : AV_PIX_FMT_NV12, width, height, hdr ? AV_PIX_FMT_RGB48 : AV_PIX_FMT_RGB24, SWS_AREA | SWS_ACCURATE_RND | SWS_FULL_CHR_H_INT, nullptr, nullptr, nullptr); if (!sws_) return false;
  const int* m = sws_getCoefficients(c.matrix == 709 ? SWS_CS_ITU709 : c.matrix == 2020 ? SWS_CS_BT2020 : SWS_CS_ITU601); sws_setColorspaceDetails(sws_, m, c.full, m, 1, 0, 1 << 16, 1 << 16); const uint8_t* s[4] = {p.data[0], p.data[1]}; const int row[4] = {(int)p.stride[0], (int)p.stride[1]}; Picture o; o.time = time; o.rgb.resize((size_t)width * (size_t)height * 3);
  if (!hdr) { uint8_t* d[4] = {o.rgb.data()}; const int line[4] = {width * 3}; sws_scale(sws_, s, row, 0, p.height, d, line); }
  else { static const Light one(false, true), two(true, true), three(false, false), four(true, false); const bool wide = primaries == AVCOL_PRI_BT2020; const Light& light = pq ? (wide ? one : three) : (wide ? two : four); std::vector<uint16_t> deep((size_t)width * (size_t)height * 3); uint8_t* d[4] = {(uint8_t*)deep.data()}; const int line[4] = {width * 6}; sws_scale(sws_, s, row, 0, p.height, d, line); for (size_t i = 0; i < deep.size(); i += 3) light(&deep[i], &o.rgb[i]); }
  all_.push_back(std::move(o)); return true;
}

bool Gif::write(const std::string& path, double end, const std::function<void(double)>& progress, const std::atomic<bool>& stop, std::string& err) {
  if (all_.empty()) { err = "No pictures could be read from this part."; return false; } const size_t n = (size_t)width * (size_t)height;
  // Which colours there are. One that is seen a lot counts more, but not as much more as it is seen: small things keep theirs.
  std::vector<uint32_t> count((size_t)kCells); std::vector<std::array<double, 3>> sum((size_t)kCells); for (auto& f : all_) for (size_t i = 0; i < n; i++) { const uint8_t* c = &f.rgb[i * 3]; const auto k = (size_t)cell(c); count[k]++; for (size_t j = 0; j < 3; j++) sum[k][j] += c[j]; }
  std::vector<Colour> used; for (int k = 0; k < kCells; k++) if (const double c = count[(size_t)k]; c > 0) { Colour u; for (int j = 0; j < 3; j++) u.rgb[j] = (float)(sum[(size_t)k][(size_t)j] / c); u.at = lab(u.rgb[0], u.rgb[1], u.rgb[2]); u.weight = (float)std::pow(c, 0.7); u.cell = k; used.push_back(u); }
  sum = {}; const std::vector<Colour> before = used; const std::vector<Colour> colours = palette(used); std::vector<Lab> pal; for (auto& c : colours) pal.push_back(lab(std::round(c.rgb[0]), std::round(c.rgb[1]), std::round(c.rgb[2])));
  // For each colour the nearest of them, one on its other side, and how far it is on the way there: dots of both, mixed by a pattern, look like it.
  struct Mix { uint8_t a, b; float part; }; std::vector<Mix> mix((size_t)kCells); hands().run((int)((before.size() + 255) / 256), [&](int part) { for (size_t i = (size_t)part * 256; i < std::min(before.size(), (size_t)(part + 1) * 256); i++) {
    const Lab& c = before[i].at; auto nearest = [&](const Lab& x, int not_) { int best = 0; float d = 1e9f; for (int k = 0; k < (int)pal.size(); k++) if (const float e = k == not_ ? 1e8f : x.to(pal[(size_t)k]); e < d) { d = e; best = k; } return best; }; const int a = nearest(c, -1); const Lab& p = pal[(size_t)a]; const int b = nearest({2 * c.l - p.l, 2 * c.a - p.a, 2 * c.b - p.b}, a); const Lab& q = pal[(size_t)b];
    const float far = p.to(q), t = far > 0 ? ((c.l - p.l) * (q.l - p.l) + (c.a - p.a) * (q.a - p.a) + (c.b - p.b) * (q.b - p.b)) / far : 0; mix[(size_t)before[i].cell] = {(uint8_t)a, (uint8_t)b, far > 0.02f || pal.size() < 2 ? 0 : clampv(t, 0.f, 0.5f)};
  } });
  std::vector<float> pattern(n); for (int y = 0; y < height; y++) for (int x = 0; x < width; x++) { const double v = 52.9829189 * std::fmod(0.06711056 * x + 0.00583715 * y, 1); pattern[(size_t)(y * width + x)] = (float)(v - std::floor(v)); }

  std::vector<uint8_t> out; auto two = [&](int v) { out.push_back((uint8_t)v); out.push_back((uint8_t)(v >> 8)); }; for (char c : {'G', 'I', 'F', '8', '9', 'a'}) out.push_back((uint8_t)c); two(width); two(height); out.push_back(0xF7); out.push_back(0); out.push_back(0); // 256 colours for all of it
  for (int k = 0; k < 256; k++) for (int j = 0; j < 3; j++) out.push_back(k < (int)colours.size() ? (uint8_t)std::lround(colours[(size_t)k].rgb[j]) : 0); out.push_back(0x21); out.push_back(0xFF); for (const char* c = "\x0BNETSCAPE2.0\x03\x01"; *c; c++) out.push_back((uint8_t)*c); two(0); out.push_back(0); // again and again
  std::vector<uint8_t> seen(n * 3), shown(n), now_(n); Packer packer(out); size_t wait = 0; int64_t since = 0; const double zero = all_[0].time; auto when = [&](double t) { return (int64_t)std::llround((t - zero) * 100); }; auto lasts = [&](int64_t until) { const int v = (int)clampv<int64_t>(until - since, 2, 6000); out[wait] = (uint8_t)v; out[wait + 1] = (uint8_t)(v >> 8); }; // in hundredths of a second
  for (size_t f = 0; f < all_.size(); f++) {
    if (stop) { err = "Stopped."; return false; } const uint8_t* rgb = all_[f].rgb.data(); int l = width, r = -1, t = height, b = -1; std::vector<uint8_t> same(n);
    for (int y = 0; y < height; y++) for (int x = 0; x < width; x++) { const auto i = (size_t)(y * width + x); const uint8_t *c = rgb + i * 3, *was = &seen[i * 3]; if (f && std::abs(c[0] - was[0]) <= kSame && std::abs(c[1] - was[1]) <= kSame && std::abs(c[2] - was[2]) <= kSame) { same[i] = 1; continue; } const Mix& m = mix[(size_t)cell(c)]; const uint8_t k = pattern[i] < m.part ? m.b : m.a; memcpy(&seen[i * 3], c, 3); if (f && k == shown[i]) { same[i] = 1; continue; } now_[i] = k; l = std::min(l, x); r = std::max(r, x); t = std::min(t, y); b = std::max(b, y); }
    if (r < 0) continue; /* nothing has changed: the one before stays for longer */ const int64_t at = when(all_[f].time); if (f) lasts(at); since = at;
    for (int c : {0x21, 0xF9, 4, 1 << 2 | 1}) out.push_back((uint8_t)c); wait = out.size(); two(0); out.push_back(kNone); out.push_back(0); out.push_back(0x2C); two(l); two(t); two(r - l + 1); two(b - t + 1); out.push_back(0); packer.begin();
    for (int y = t; y <= b; y++) for (int x = l; x <= r; x++) { const auto i = (size_t)(y * width + x); if (same[i]) packer.put(kNone, shown[i]); else { shown[i] = now_[i]; packer.put(now_[i], -1); } } packer.end(); progress((double)(f + 1) / (double)all_.size());
  }
  lasts(when(end)); out.push_back(0x3B); FILE* o = fopen(path.c_str(), "wb"); if (!o) { err = "Can't create the file."; return false; } const bool ok = fwrite(out.data(), 1, out.size(), o) == out.size(); if (fclose(o) || !ok) { err = "Can't write the file. Is there enough free space?"; return false; } return true;
}

}  // namespace lp
