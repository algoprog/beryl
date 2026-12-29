// SPDX-License-Identifier: AGPL-3.0
#include "photo.h"
#include "system.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <future>
#include <zlib.h>
extern "C" {
#include <libavcodec/exif.h>
}

namespace lp {

namespace {
constexpr int kTimes = 5, kMiddle = 2;                 // to the restoring it is a video of so many pictures, and this one of them is taken
constexpr int kLooked = 1920;                           // a larger one is made smaller before mosaics are looked for: the detector sees no more of it, and lines would turn into patterns
constexpr int kSide = 16384;                            // pixels, along the longer side: graphics chips take no more
constexpr double kMost = 100e6;                         // pixels of a finished picture
constexpr size_t kNotes = 65527;                        // bytes of what the camera wrote down: a JPEG has no room for more
constexpr int kBlockW = 1280, kBlockH = 720, kRoom = 16; // it is enlarged in blocks, each with some of what lies around it, so that no chip is busy with one for too long
constexpr float kLines = 0.5f;                          // how much of what the network for fine lines changes is taken, as in finer.cpp
constexpr float kR = 0.2126f, kB = 0.0722f, kG = 1 - kR - kB, kRV = 2 * (1 - kR), kBU = 2 * (1 - kB), kGV = -kRV * kR / kG, kGU = -kBU * kB / kG; // BT.709

uint16_t whole(float v) { return (uint16_t)(v <= 0 ? 0 : v >= 65535 ? 65535 : v + 0.5f); }
template <class F> void rows(int n, const F& f) { many().run((n + 15) / 16, [&](int part) { for (int y = part * 16; y < std::min(n, part * 16 + 16); y++) f(y); }); }

/// How much the four around a place count (Catmull and Rom's curve). `t`: how far it is from the second one to the third.
struct Four { int at; float k[4]; explicit Four(double p) { at = (int)std::floor(p); const float t = (float)(p - at), a = t * t, b = a * t; k[0] = (-b + 2 * a - t) / 2; k[1] = (3 * b - 5 * a + 2) / 2; k[2] = (-3 * b + 4 * a + t) / 2; k[3] = (b - a) / 2; } };

struct Opened { AVFormatContext* f = nullptr; std::map<int, AVCodecContext*> d; AVPacket* p = av_packet_alloc(); AVFrame *a = av_frame_alloc(), *whole = nullptr; ~Opened() { for (auto& k : d) avcodec_free_context(&k.second); av_packet_free(&p); av_frame_free(&a); av_frame_free(&whole); if (f) avformat_close_input(&f); } };

/// In what steps a JPEG has its waves, which it says at its beginning: 8 x 8 for the brightness, and as many for the colours at half the size, which is how framed() makes them.
std::vector<float> stepsOf(const uint8_t* d, int n) {
  constexpr uint8_t kOrder[64] = {0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63}; float of[4][64] = {}; int which[2] = {}, across = 2, down = 2; bool any = false;
  for (int i = 2; i + 4 < n && d[i] == 0xFF && d[i + 1] != 0xDA;) {
    const int mark = d[i + 1], size = d[i + 2] << 8 | d[i + 3], end = std::min(n, i + 2 + size); if (mark == 0xDB) for (int k = i + 4; k < end;) { const int by = d[k] >> 4 ? 2 : 1, t = d[k] & 3; if (k + 1 + 64 * by > end) break; for (int c = 0; c < 64; c++) of[t][kOrder[c]] = (float)(by > 1 ? d[k + 1 + 2 * c] << 8 | d[k + 2 + 2 * c] : d[k + 1 + c]); any = true; k += 1 + 64 * by; }
    if (mark >= 0xC0 && mark <= 0xC2 && i + 12 < end) { which[0] = which[1] = d[i + 12] & 3; if (d[i + 9] > 1 && i + 15 < end) { which[1] = d[i + 15] & 3; across = std::max(1, (d[i + 11] >> 4) / std::max(1, d[i + 14] >> 4)); down = std::max(1, (d[i + 11] & 15) / std::max(1, d[i + 14] & 15)); } } i += 2 + size;
  }
  std::vector<float> r; if (!any) return r; r.resize(128); for (size_t v = 0; v < 8; v++) for (size_t h = 0; h < 8; h++) { r[8 * v + h] = of[which[0]][8 * v + h]; r[64 + 8 * v + h] = of[which[1]][8 * (down > 1 ? v : v / 2) + (across > 1 ? h : h / 2)] * (across > 1 ? 1 : 0.7071f) * (down > 1 ? 1 : 0.7071f); } return r;
}

/// What the camera wrote down, as far as it holds for a copy: not which way it was held, not how the old file is laid out, and no small picture of the old one.
std::vector<uint8_t> noted(const uint8_t* d, size_t n) {
  constexpr uint16_t kStays[] = {0x10E, 0x10F, 0x110, 0x11A, 0x11B, 0x128, 0x131, 0x132, 0x13B, 0x13C, 0x4746, 0x8298, 0x8769, 0x8825, 0x9C9B, 0x9C9C, 0x9C9D, 0x9C9E, 0x9C9F}; // what it shows, with what, by whom and when it was made, where, and what it is called
  AVExifMetadata m{}; if (av_exif_parse_buffer(nullptr, d, n, &m, AV_EXIF_TIFF_HEADER) < 0) return {}; std::vector<uint16_t> go = {0xA002, 0xA003}; for (unsigned i = 0; i < m.count; i++) if (std::find(std::begin(kStays), std::end(kStays), m.entries[i].id) == std::end(kStays)) go.push_back(m.entries[i].id);
  for (size_t i = 0; i < go.size(); i++) av_exif_remove_entry(nullptr, &m, go[i], i < 2 ? AV_EXIF_FLAG_RECURSIVE : 0);
  auto written = [&] { AVBufferRef* b = nullptr; std::vector<uint8_t> r; if (m.count && av_exif_write(nullptr, &m, &b, AV_EXIF_TIFF_HEADER) >= 0 && b) r.assign(b->data, b->data + b->size); av_buffer_unref(&b); return r; };
  std::vector<uint8_t> r = written(); if (r.size() > kNotes) { av_exif_remove_entry(nullptr, &m, 0x927C, AV_EXIF_FLAG_RECURSIVE); r = written(); } if (r.size() > kNotes) r.clear(); av_exif_free(&m); return r; // the maker's own notes can be large
}

const char* const kNotWritten = "The picture can't be written. Is the disk full?";
std::string wrongWith(int e) { return "This picture can not be read: " + (e == AVERROR_INVALIDDATA || e == AVERROR_EOF ? "it is damaged." : avErr(e)); }

/// Turned and mirrored as EXIF's number for it says, so that it is upright.
template <class T> std::vector<T> upright(const std::vector<T>& v, int w, int h, int each, int how) {
  if (how < 2 || v.empty()) return v; const bool side = how > 4; const int W = side ? h : w, H = side ? w : h; std::vector<T> r(v.size());
  rows(H, [&](int y) { for (int x = 0; x < W; x++) { int a = side ? y : x, b = side ? x : y; if (how == 2 || how == 3 || how == 7 || how == 8) a = w - 1 - a; if (how == 3 || how == 4 || how == 6 || how == 7) b = h - 1 - b; const size_t from = ((size_t)b * w + a) * each, to = ((size_t)y * W + x) * each; for (int c = 0; c < each; c++) r[to + c] = v[from + c]; } }); return r;
}

/// A decoded picture as red, green and blue. What has 8 bits of these goes in exactly.
bool take(const AVFrame* a, Photo& p) {
  const auto format = (AVPixelFormat)a->format; const AVPixFmtDescriptor* d = av_pix_fmt_desc_get(format); if (!d || a->width < 1 || a->height < 1) return false; const int w = p.width = a->width, h = p.height = a->height; const size_t n = (size_t)w * h; const bool indexed = d->flags & AV_PIX_FMT_FLAG_PAL, clear = d->flags & AV_PIX_FMT_FLAG_ALPHA || indexed; p.bits = d->comp[0].depth > 8 ? 16 : 8; p.rgb.resize(3 * n); if (clear) p.clear.resize(n);
  if (format == AV_PIX_FMT_GRAY8 || format == AV_PIX_FMT_YA8) { const int by = clear ? 2 : 1; rows(h, [&](int y) { const uint8_t* s = a->data[0] + (ptrdiff_t)y * a->linesize[0]; for (int x = 0; x < w; x++) { const size_t i = (size_t)y * w + x; p.rgb[3 * i] = p.rgb[3 * i + 1] = p.rgb[3 * i + 2] = (uint16_t)(s[x * by] * 257); if (clear) p.clear[i] = (uint16_t)(s[2 * x + 1] * 257); } }); }
  else {
    const bool exact = p.bits == 8 && (d->flags & AV_PIX_FMT_FLAG_RGB || indexed); const AVPixelFormat to = exact ? AV_PIX_FMT_RGBA : AV_PIX_FMT_RGBA64; const size_t row = (size_t)w * (exact ? 4 : 8); std::vector<uint8_t> v(row * h + 64); SwsContext* s = sws_getContext(w, h, format, w, h, to, SWS_BICUBIC | SWS_ACCURATE_RND | SWS_FULL_CHR_H_INT | SWS_FULL_CHR_H_INP, nullptr, nullptr, nullptr); if (!s) return false;
    const int* co = coefficients(a->colorspace == AVCOL_SPC_BT709 ? 709 : a->colorspace == AVCOL_SPC_BT2020_NCL || a->colorspace == AVCOL_SPC_BT2020_CL ? 2020 : 601); /* where nothing is said, pictures count like JPEG does */ if (!(d->flags & AV_PIX_FMT_FLAG_RGB) && !indexed) sws_setColorspaceDetails(s, co, fullRange(format, a->color_range) || d->nb_components < 3, co, 1, 0, 1 << 16, 1 << 16);
    uint8_t* out[4] = {v.data()}; const int stride[4] = {(int)row}; const int got = sws_scale(s, a->data, a->linesize, 0, h, out, stride); sws_freeContext(s); if (got != h) return false;
    rows(h, [&](int y) { const uint8_t* b = v.data() + (size_t)y * row; const auto* q = (const uint16_t*)b; for (int x = 0; x < w; x++) { const size_t i = (size_t)y * w + x; for (int c = 0; c < 3; c++) p.rgb[3 * i + c] = exact ? (uint16_t)(b[4 * x + c] * 257) : q[4 * x + c]; if (clear) p.clear[i] = exact ? (uint16_t)(b[4 * x + 3] * 257) : q[4 * x + 3]; } });
  }
  if (std::all_of(p.clear.begin(), p.clear.end(), [](uint16_t v) { return v == 65535; })) p.clear.clear(); return true;
}

/// A part of it the way the networks for videos take pictures: brightness, and the colours at half the size. What lies outside looks like its edge.
FramePtr framed(Backend& be, const Photo& p, const IRect& r) {
  AVFrame* a = av_frame_alloc(); a->format = AV_PIX_FMT_P010; a->width = r.w; a->height = r.h; a->color_range = AVCOL_RANGE_JPEG; a->colorspace = AVCOL_SPC_BT709; a->chroma_location = AVCHROMA_LOC_CENTER; FramePtr f; constexpr float k = 1023 / 65535.f;
  if (av_frame_get_buffer(a, 0) >= 0) {
    auto put = [](float v) { return (uint16_t)(clampv((int)(v + 0.5f), 0, 1023) << 6); }; rows(r.h / 2, [&](int j) {
      std::vector<float> sum((size_t)r.w, 0.f); for (int y = 2 * j; y < 2 * j + 2; y++) { auto* d = (uint16_t*)(a->data[0] + (ptrdiff_t)y * a->linesize[0]); const uint16_t* s = p.at(0, clampv(r.y + y, 0, p.height - 1)); for (int x = 0; x < r.w; x++) { const uint16_t* q = s + 3 * clampv(r.x + x, 0, p.width - 1); const float R = q[0] * k, G = q[1] * k, B = q[2] * k, Y = kR * R + kG * G + kB * B; d[x] = put(Y); sum[(size_t)(x & ~1)] += B - Y; sum[(size_t)(x | 1)] += R - Y; } }
      auto* d = (uint16_t*)(a->data[1] + (ptrdiff_t)j * a->linesize[1]); for (int x = 0; x < r.w; x += 2) { d[x] = put(512 + sum[(size_t)x] / 4 / kBU); d[x + 1] = put(512 + sum[(size_t)x + 1] / 4 / kRV); }
    }); f = be.wrap(a);
  }
  av_frame_free(&a); return f;
}
int even(int v) { return std::max(64, (v + 1) & ~1); } // networks and chips take no odd sizes, and nothing very small

/// Half as large, or less: the average of what lies there.
Photo smaller(const Photo& p, int by) {
  Photo q; q.width = std::max(1, p.width / by); q.height = std::max(1, p.height / by); q.rgb.resize((size_t)q.width * q.height * 3);
  rows(q.height, [&](int y) { for (int x = 0; x < q.width; x++) { uint64_t s[3] = {}; for (int b = 0; b < by; b++) for (int a = 0; a < by; a++) { const uint16_t* v = p.at(x * by + a, y * by + b); for (int c = 0; c < 3; c++) s[c] += v[c]; } for (int c = 0; c < 3; c++) q.rgb[3 * ((size_t)y * q.width + x) + c] = (uint16_t)((s[c] + by * by / 2) / (by * by)); } }); return q;
}

/// Puts what a network has made of the area around a mosaic into the picture. `b`: 256 x 256 numbers for the brightness, a quarter as many for each colour.
void put(Photo& p, const WindowFrame& f, const std::vector<uint8_t>& b, int bits) {
  constexpr int S = kModelSize, C = S / 2; std::vector<float> v((size_t)S * S * 3 / 2); const float unit = bits > 8 ? 1 / 65472.f : 1 / 255.f; for (size_t i = 0; i < v.size(); i++) v[i] = (bits > 8 ? (float)((const uint16_t*)b.data())[i] : (float)b[i]) * unit; const float *Y = v.data(), *U = Y + S * S, *V = U + C * C; const std::vector<uint8_t> mask = blendMask(f, p.width, p.height);
  auto part = [&](const float* t, int n, const Four& x, const Four& y) { float s = 0; for (int j = 0; j < 4; j++) { const float* r = t + (size_t)clampv(y.at - 1 + j, 0, n - 1) * n; float l = 0; for (int i = 0; i < 4; i++) l += x.k[i] * r[clampv(x.at - 1 + i, 0, n - 1)]; s += y.k[j] * l; } return s; };
  rows(f.crop.h, [&](int y) { // to the network a picture has an even number of columns and rows: the last ones may not be there
    if (f.crop.y + y < 0 || f.crop.y + y >= p.height) return; const double cy = (y + 0.5) / f.crop.h; const double my = clampv(cy * kMaskSize - 0.5, 0., kMaskSize - 1.); const int m0 = (int)my, m1 = std::min(m0 + 1, kMaskSize - 1); const float mf = (float)(my - m0); const Four ty(cy * S - 0.5), cyy(cy * C - 0.5);
    for (int x = std::max(0, -f.crop.x); x < std::min(f.crop.w, p.width - f.crop.x); x++) {
      const double cx = (x + 0.5) / f.crop.w, mx = clampv(cx * kMaskSize - 0.5, 0., kMaskSize - 1.); const int n0 = (int)mx, n1 = std::min(n0 + 1, kMaskSize - 1); const float nf = (float)(mx - n0); auto seen = [&](int i, int j) { return (float)mask[(size_t)j * kMaskSize + i]; };
      const float a = ((seen(n0, m0) * (1 - nf) + seen(n1, m0) * nf) * (1 - mf) + (seen(n0, m1) * (1 - nf) + seen(n1, m1) * nf) * mf) / 255; if (a <= 0) continue;
      const Four tx(cx * S - 0.5), cxx(cx * C - 0.5); const float l = part(Y, S, tx, ty), u = part(U, C, cxx, cyy) - 512 / 1023.f, w = part(V, C, cxx, cyy) - 512 / 1023.f, to[3] = {l + kRV * w, l + kGU * u + kGV * w, l + kBU * u}; uint16_t* d = &p.rgb[3 * ((size_t)(f.crop.y + y) * p.width + f.crop.x + x)]; for (int c = 0; c < 3; c++) d[c] = whole(d[c] + a * (65535 * to[c] - d[c]));
    }
  });
}

/// How much a finished picture differs from the one it was made of goes into `p`, which has all of its colours. `calm`: how much of the noise goes that only these have, because the others are made smaller.
void add(Photo& p, const Pixels& was, const Pixels& now, double calm) {
  auto at = [](const Pixels& q, int plane, int x, int y) { return (float)(((const uint16_t*)(q.data[plane] + (ptrdiff_t)y * q.stride[plane]))[x] >> 6); }; const int cw = was.width / 2, ch = was.height / 2, across = (p.width + 3) / 4, down = (p.height + 3) / 4; constexpr float k = 65535 / 1023.f; std::vector<float> stay;
  // Every pixel of a row: how much is added to its brightness and colours, and what it has of these beyond the smaller picture.
  auto row = [&](int y, const auto& f) {
    const float cy = clampv((y + 0.5f) / 2 - 0.5f, 0.f, ch - 1.f); const int y0 = (int)cy, y1 = std::min(y0 + 1, ch - 1); const float fy = cy - y0; std::vector<float> c((size_t)cw * 4); for (int x = 0; x < 2 * cw; x++) { const float a = (1 - fy) * at(was, 1, x, y0) + fy * at(was, 1, x, y1); c[(size_t)x] = (1 - fy) * at(now, 1, x, y0) + fy * at(now, 1, x, y1) - a; c[(size_t)(x + 2 * cw)] = a - 512; }
    const uint16_t* s = p.at(0, y); for (int x = 0; x < p.width; x++, s += 3) { const float cx = clampv((x + 0.5f) / 2 - 0.5f, 0.f, cw - 1.f); const int x0 = (int)cx, x1 = std::min(x0 + 1, cw - 1); const float fx = cx - x0; auto mid = [&](int i) { return (1 - fx) * c[(size_t)(2 * x0 + i)] + fx * c[(size_t)(2 * x1 + i)]; }; const float l = (kR * s[0] + kG * s[1] + kB * s[2]) / k; f(x, at(now, 0, x, y) - at(was, 0, x, y), mid(0), mid(1), (s[2] / k - l) / kBU - mid(2 * cw), (s[0] / k - l) / kRV - mid(2 * cw + 1)); }
  };
  if (calm > 0) { // where these differ no more than in the quietest places, it is noise
    stay.resize((size_t)across * down); many().run(down, [&](int j) { float* e = &stay[(size_t)j * across]; for (int y = 4 * j; y < std::min(p.height, 4 * j + 4); y++) row(y, [&](int x, float, float, float, float u, float v) { e[x / 4] += (u * u + v * v) / (float)(std::min(4, p.height - 4 * j) * std::min(4, p.width - x / 4 * 4)); }); });
    std::vector<float> all = stay; const auto low = all.begin() + (ptrdiff_t)(all.size() * 3 / 10); std::nth_element(all.begin(), low, all.end()); const float most = (float)(2.6 * calm * calm) * *low; for (float& e : stay) e = e > most ? 1 - most / e : 0;
  }
  rows(p.height, [&](int y) {
    const float sy = clampv((y + 0.5f) / 4 - 0.5f, 0.f, down - 1.f); const int s0 = (int)sy, s1 = std::min(s0 + 1, down - 1); const float gy = sy - s0; uint16_t* const d = &p.rgb[3 * (size_t)y * p.width];
    row(y, [&](int x, float l, float u, float v, float du, float dv) {
      if (!stay.empty()) { const float sx = clampv((x + 0.5f) / 4 - 0.5f, 0.f, across - 1.f); const int t0 = (int)sx, t1 = std::min(t0 + 1, across - 1); const float gx = sx - t0; auto of = [&](int j) { return (1 - gx) * stay[(size_t)j * across + t0] + gx * stay[(size_t)j * across + t1]; }; const float less = (1 - gy) * of(s0) + gy * of(s1) - 1; u += less * du; v += less * dv; }
      uint16_t* q = d + 3 * x; q[0] = whole(q[0] + k * (l + kRV * v)); q[1] = whole(q[1] + k * (l + kGU * u + kGV * v)); q[2] = whole(q[2] + k * (l + kBU * u)); });
  });
}

constexpr const char* kStopped = "Stopped."; constexpr const char* kNotRead = "The picture could not be read by the graphics chip.";

/// What is pixelated in it. `left`: what stays that way. Returns how many places were restored, or -1.
int restored(Backend& be, RestorePool& pool, Photo& p, bool restore, std::vector<Mosaic>& left, const std::atomic<bool>& cancel, std::string& err) {
  if (!(err = be.without()).empty()) return -1; const int W = even(p.width), H = even(p.height), by = (int)std::ceil((double)std::max(W, H) / kLooked); const FramePtr f = framed(be, p, {0, 0, W, H}); if (!f) { err = kNotRead; return -1; } Analysis a;
  if (by > 1) { const Photo s = smaller(p, by); const FramePtr g = framed(be, s, {0, 0, even(s.width), even(s.height)}); if (!g) { err = kNotRead; return -1; } a = be.analyse(*g, 0.06f); const auto k = (float)by; for (auto& d : a.found) { d.box = {d.box.l * k, d.box.t * k, d.box.r * k, d.box.b * k}; if (d.mask) { auto& m = *d.mask; for (float* v : {&m.ox, &m.oy, &m.sx, &m.sy}) *v *= k; } } } else a = be.analyse(*f, 0.06f);
  std::vector<std::shared_ptr<Window>> windows; TrackerOptions t; t.live = false; t.window = 60; t.restore = restore; Tracker tracker(be, t, [&](std::shared_ptr<Window> w) { windows.push_back(std::move(w)); }, [&](int64_t i, const Mosaic& m) { if (i == kMiddle) left.push_back(m); });
  for (int i = 0; i < kTimes; i++) { f->index = f->pts = i; f->time = i / t.fps; Analysis b = a; tracker.push(f, std::move(b)); } tracker.finish(); int n = 0;
  for (auto& w : windows) {
    if (w->count <= kMiddle) continue; std::vector<uint8_t> made; std::promise<bool> ready; const WindowFrame at = w->frames[kMiddle]; pool.add(1, [&] { ready.set_value(be.restore(*w, [&](int i, std::vector<uint8_t>&& v) { if (i == kMiddle) made = std::move(v); }, cancel, 0)); }); // (somebody waits for it)
    if (!ready.get_future().get() || made.empty()) { err = cancel ? kStopped : "The restoration failed."; return -1; } put(p, at, made, w->color.bits); n++;
  }
  return n;
}

/// Fine lines, drawn again by the network for them: in squares, of each of which only the middle is taken.
bool finer(Backend& be, Photo& p, const std::function<void(double)>& say, const std::atomic<bool>& cancel, std::string& err) {
  constexpr int kSizes[][2] = {{864, 496}, {736, 592}, {656, 376}, {496, 376}, {368, 304}, {336, 256}}, kEdge = 28; const auto net = be.makeFiner(err); if (!net) return false; int w = 336, h = 256; for (auto& s : kSizes) if (s[0] * s[1] <= net->speed() * 0.7) { w = s[0]; h = s[1]; break; }
  const int inW = w - 2 * kEdge, inH = h - 2 * kEdge, across = (p.width + inW - 1) / inW, down = (p.height + inH - 1) / inH; const size_t n = (size_t)w * h; std::vector<float> x(3 * n), y(3 * n); const Photo was = [&] { Photo q; q.width = p.width; q.height = p.height; q.rgb = p.rgb; return q; }();
  for (int j = 0; j < down; j++) for (int i = 0; i < across; i++) {
    if (cancel) { err = kStopped; return false; } const int x0 = i * inW, y0 = j * inH; rows(h, [&](int b) { for (int a = 0; a < w; a++) { const uint16_t* v = was.at(clampv(x0 - kEdge + a, 0, p.width - 1), clampv(y0 - kEdge + b, 0, p.height - 1)); for (size_t c = 0; c < 3; c++) x[c * n + (size_t)b * w + a] = v[c] / 65535.f; } });
    if (!net->run(w, h, x.data(), y.data())) { err = "The fine lines could not be drawn."; return false; }
    rows(std::min(inH, p.height - y0), [&](int b) { uint16_t* d = &p.rgb[3 * ((size_t)(y0 + b) * p.width + x0)]; for (int a = 0; a < std::min(inW, p.width - x0); a++, d += 3) { const size_t at = (size_t)(b + kEdge) * w + a + kEdge; for (size_t c = 0; c < 3; c++) d[c] = whole(d[c] + kLines * 65535 * (y[c * n + at] - x[c * n + at])); } }); say((double)(j * across + i + 1) / (across * down));
  }
  return true;
}

bool cleaned(Backend& be, Photo& p, Cleaning c, const std::function<void(double)>& say, const std::atomic<bool>& cancel, std::string& err) {
  std::string why; if (c.fine && !be.makeFiner(why)) { logf("no fine lines: %s", why.c_str()); c.fine = false; c.blocks = std::max(c.blocks, 1.5); }
  if (c.noise > 0 || c.blocks > 0) {
    const int W = even(p.width), H = even(p.height); const FramePtr f = framed(be, p, {0, 0, W, H}); if (!f) { err = kNotRead; return false; } FramePtr o; const auto keep = [&](const FramePtr& g) { o = g; return true; }; Cleaner k(be, c, W, H, 10); k.stored(p.steps); if (!k.push(f, keep) || !k.finish(keep) || !o) { err = "The picture could not be cleaned."; return false; } add(p, be.pixels(*f, false), be.pixels(*o, false), c.noise); logf("noise of the picture: %.1f", k.noise());
  }
  return !c.fine || finer(be, p, say, cancel, err);
}

/// `k` times as wide and high. The network draws the brightness; the colours are those of the picture itself, enlarged.
bool larger(Backend& be, Photo& p, int k, const std::function<void(double)>& say, const std::atomic<bool>& cancel, std::string& err) {
  Photo q = Photo(); q.width = p.width * k; q.height = p.height * k; q.rgb.resize((size_t)q.width * q.height * 3); const int bw = std::min(kBlockW, even(p.width)), bh = std::min(kBlockH, even(p.height)), across = (p.width + bw - 1) / bw, down = (p.height + bh - 1) / bh; EnhanceOptions o; o.width = (bw + 2 * kRoom) * k; o.height = (bh + 2 * kRoom) * k; o.upscale = true; o.rate = 1; const auto maker = be.makePictures(o, err); if (!maker) return false; std::vector<Four> along; for (int x = 0; x < q.width; x++) along.emplace_back((x + 0.5) / k - 0.5);
  auto place = [&](int v, int n) { return clampv(v, 0, n - 1); };
  for (int j = 0; j < down; j++) for (int i = 0; i < across; i++) {
    if (cancel) { err = kStopped; return false; } const int x0 = i * bw, y0 = j * bh, w = std::min(bw, p.width - x0), h = std::min(bh, p.height - y0); const FramePtr f = framed(be, p, {x0 - kRoom, y0 - kRoom, bw + 2 * kRoom, bh + 2 * kRoom}); const EnhancedPtr e = f ? maker->prepare(f) : nullptr; const FramePtr g = e ? maker->finish(*e) : nullptr; const Pixels made = g ? be.pixels(*g, false) : Pixels(); if (!made.data[0]) { err = "The picture could not be enlarged."; return false; } const bool deep = made.bits > 8;
    rows(h * k, [&](int b) {
      const Four v((b + y0 * k + 0.5) / k - 0.5); const uint16_t* s[4]; for (int u = 0; u < 4; u++) s[u] = p.at(0, place(v.at - 1 + u, p.height)); const int from = std::max(0, x0 - 2), to = std::min(p.width, x0 + w + 3); std::vector<float> line((size_t)(to - from) * 3); for (int u = 0; u < 4; u++) for (int x = from * 3; x < to * 3; x++) line[(size_t)(x - from * 3)] += v.k[u] * s[u][x];
      const uint8_t* m = made.data[0] + (ptrdiff_t)(b + kRoom * k) * made.stride[0]; uint16_t* d = &q.rgb[3 * ((size_t)(b + y0 * k) * q.width + x0 * k)];
      for (int a = 0; a < w * k; a++, d += 3) { const Four& t = along[(size_t)(a + x0 * k)]; float c[3] = {}; for (int u = 0; u < 4; u++) { const float* l = &line[(size_t)(clampv(t.at - 1 + u, from, to - 1) - from) * 3]; for (int z = 0; z < 3; z++) c[z] += t.k[u] * l[z]; } const float y = deep ? (((const uint16_t*)m)[a + kRoom * k] >> 6) * (65535 / 1023.f) : m[a + kRoom * k] * 257.f, more = y - (kR * c[0] + kG * c[1] + kB * c[2]); for (int z = 0; z < 3; z++) d[z] = whole(c[z] + more); }
    }); say((double)(j * across + i + 1) / (across * down));
  }
  p.rgb.swap(q.rgb); const int w = p.width, h = p.height; p.width = q.width; p.height = q.height; if (p.clear.empty()) return true; std::vector<uint16_t> c((size_t)p.width * p.height);
  rows(p.height, [&](int y) { const Four v((y + 0.5) / k - 0.5); for (int x = 0; x < p.width; x++) { const Four& t = along[(size_t)x]; float s = 0; for (int b = 0; b < 4; b++) for (int a = 0; a < 4; a++) s += v.k[b] * t.k[a] * p.clear[(size_t)place(v.at - 1 + b, h) * w + place(t.at - 1 + a, w)]; c[(size_t)y * p.width + x] = whole(s); } }); p.clear.swap(c); return true;
}

/// A finished picture of another size becomes `p`, with all else that `p` had. `w` x `h`: what it was made of, which can have been a little more than `p`.
void become(Photo& p, const Pixels& s, int w, int h) {
  const int W = std::max(1, (int)std::lround((double)s.width * p.width / w)), H = std::max(1, (int)std::lround((double)s.height * p.height / h)); const Photo old = std::move(p); p = Photo(); p.width = W; p.height = H; p.bits = old.bits; p.profile = old.profile; p.notes = old.notes; p.primaries = old.primaries; p.transfer = old.transfer; p.kind = old.kind; p.rgb.resize((size_t)W * H * 3); const bool deep = s.bits > 8; const int cw = (s.width + 1) / 2, ch = (s.height + 1) / 2;
  auto at = [&](int plane, int x, int y) { const uint8_t* r = s.data[plane] + (ptrdiff_t)y * s.stride[plane]; return deep ? (((const uint16_t*)r)[x] >> 6) * (65535 / 1023.f) : r[x] * 257.f; }; const float zero = deep ? 512 * (65535 / 1023.f) : 128 * 257.f;
  rows(H, [&](int y) { const float cy = clampv((y + 0.5f) / 2 - 0.5f, 0.f, ch - 1.f); const int y0 = (int)cy, y1 = std::min(y0 + 1, ch - 1); const float fy = cy - y0; uint16_t* d = &p.rgb[3 * (size_t)y * W]; for (int x = 0; x < W; x++, d += 3) { const float cx = clampv((x + 0.5f) / 2 - 0.5f, 0.f, cw - 1.f); const int x0 = (int)cx, x1 = std::min(x0 + 1, cw - 1); const float fx = cx - x0, l = at(0, x, y); auto c = [&](int i) { return (1 - fy) * ((1 - fx) * at(1, 2 * x0 + i, y0) + fx * at(1, 2 * x1 + i, y0)) + fy * ((1 - fx) * at(1, 2 * x0 + i, y1) + fx * at(1, 2 * x1 + i, y1)) - zero; }; const float u = c(0), v = c(1); d[0] = whole(l + kRV * v); d[1] = whole(l + kGU * u + kGV * v); d[2] = whole(l + kBU * u); } });
  if (!old.clear.empty()) { p.clear.resize((size_t)W * H); rows(H, [&](int y) { const int b = std::min(old.height - 1, (int)((y + 0.5) * old.height / H)); for (int x = 0; x < W; x++) p.clear[(size_t)y * W + x] = old.clear[(size_t)b * old.width + std::min(old.width - 1, (int)((x + 0.5) * old.width / W))]; }); }
}
}  // namespace

bool isPhoto(const std::string& path) {
  if (onWeb(path) || path.rfind("feed:", 0) == 0) return false; FILE* f = fopen(path.c_str(), "rb"); if (!f) return false; uint8_t b[64] = {}; const size_t n = fread(b, 1, sizeof b, f); fclose(f); if (n < 16) return false; auto is = [&](size_t at, const char* s) { return !memcmp(b + at, s, strlen(s)); };
  if ((b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF) || is(0, "\x89PNG") || (is(0, "RIFF") && is(8, "WEBP")) || (is(0, "BM") && !b[6] && !b[7] && !b[8] && !b[9]) || (is(0, "II*") && !b[3]) || (is(0, "MM") && !b[2] && b[3] == '*')) return true;
  if (!is(4, "ftyp")) return false; const size_t size = std::min<size_t>(n, (size_t)b[2] << 8 | b[3]); for (size_t i = 8; i + 4 <= size; i += 4) if (i != 12) for (const char* k : {"heic", "heix", "heim", "heis", "mif1", "avif"}) if (is(i, k)) return true; return false; // (not "hevc" and "avis": these are short films)
}

bool readPhoto(const std::string& path, Photo& p, std::string& err) {
  Opened o; o.f = openInput(path, err); if (int64_t size, time; !o.f && fileStamp(path, size, time)) err = wrongWith(AVERROR_EOF); if (!o.f) return false; AVFormatContext* f = o.f; const AVStreamGroup* group = nullptr; for (unsigned i = 0; i < f->nb_stream_groups; i++) if (AVStreamGroup* g = f->stream_groups[i]; g->type == AV_STREAM_GROUP_PARAMS_TILE_GRID && (!group || g->disposition & AV_DISPOSITION_DEFAULT)) group = g; // photos of a phone are put together from squares
  int one = -1; for (unsigned i = 0; i < f->nb_streams && one < 0; i++) if (f->streams[i]->codecpar->codec_type == AVMEDIA_TYPE_VIDEO && f->streams[i]->disposition & AV_DISPOSITION_DEFAULT) one = (int)i; if (one < 0) one = av_find_best_stream(f, AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0); if (one < 0) { err = "There is no picture in this file."; return false; }
  const AVStreamGroupTileGrid* grid = group ? group->params.tile_grid : nullptr; auto square = [&](unsigned i) { return i < group->nb_entries && group->entries[i]->type == AV_STREAM_GROUP_ENTRY_STREAM ? group->entries[i]->stream->index : -1; };
  if (grid && !(group->disposition & AV_DISPOSITION_DEFAULT) && f->streams[one]->disposition & AV_DISPOSITION_DEFAULT) { bool part = false; for (unsigned i = 0; i < group->nb_entries; i++) part |= square(i) == one; if (!part) grid = nullptr; } std::map<int, std::vector<unsigned>> places; if (grid) for (unsigned i = 0; i < grid->nb_tiles; i++) if (const int n = square(grid->offsets[i].idx); n >= 0) places[n].push_back(i);
  if (grid ? grid->coded_width > kSide || grid->coded_height > kSide : f->streams[one]->codecpar->width > kSide || f->streams[one]->codecpar->height > kSide) { err = "This picture is too large: at most " + std::to_string(kSide) + " pixels along a side."; return false; }
  size_t got = 0; int wrong = 0; while ((grid ? got < places.size() : !o.whole) && av_read_frame(f, o.p) >= 0) {
    const int n = o.p->stream_index; if (grid ? !places.count(n) || o.d.count(n) : n != one) { av_packet_unref(o.p); continue; } const AVCodecParameters* q = f->streams[n]->codecpar; const AVCodec* k = avcodec_find_decoder(q->codec_id); if (!k) { err = std::string("There is no decoder for ") + avcodec_get_name(q->codec_id) + " pictures."; return false; }
    AVCodecContext*& d = o.d[n]; if (!d) { d = avcodec_alloc_context3(k); avcodec_parameters_to_context(d, q); d->pkt_timebase = f->streams[n]->time_base; d->thread_count = grid ? 1 : 0; d->thread_type = FF_THREAD_SLICE; if (const int r = avcodec_open2(d, k, nullptr); r < 0) { err = wrongWith(r); return false; } }
    if (q->codec_id == AV_CODEC_ID_MJPEG) p.steps = stepsOf(o.p->data, o.p->size); int r = avcodec_send_packet(d, o.p); av_packet_unref(o.p); if (r >= 0) r = avcodec_send_packet(d, nullptr); if (r >= 0) r = avcodec_receive_frame(d, o.a); if (r < 0) { wrong = r; if (!grid) break; got++; continue; } got++;
    if (!grid) { o.whole = av_frame_clone(o.a); av_frame_unref(o.a); continue; }
    if (!o.whole) { o.whole = av_frame_alloc(); o.whole->format = o.a->format; o.whole->width = grid->coded_width; o.whole->height = grid->coded_height; if (av_frame_get_buffer(o.whole, 0) < 0) { err = "There is not enough memory for this picture."; return false; } av_frame_copy_props(o.whole, o.a); } if (o.a->format != o.whole->format) { err = "The parts of this picture don't fit together."; return false; }
    const AVPixFmtDescriptor* s = av_pix_fmt_desc_get((AVPixelFormat)o.a->format); for (unsigned i : places[n]) for (int c = 0; c < av_pix_fmt_count_planes((AVPixelFormat)o.a->format); c++) { const int sx = c == 1 || c == 2 ? s->log2_chroma_w : 0, sy = c == 1 || c == 2 ? s->log2_chroma_h : 0, by = s->comp[c].step, x = grid->offsets[i].horizontal >> sx, y = grid->offsets[i].vertical >> sy, w = std::min((o.a->width + (1 << sx) - 1) >> sx, ((grid->coded_width + (1 << sx) - 1) >> sx) - x), h = std::min((o.a->height + (1 << sy) - 1) >> sy, ((grid->coded_height + (1 << sy) - 1) >> sy) - y); if (x < 0 || y < 0 || w <= 0 || h <= 0) continue; av_image_copy_plane(o.whole->data[c] + (ptrdiff_t)y * o.whole->linesize[c] + (ptrdiff_t)x * by, o.whole->linesize[c], o.a->data[c], o.a->linesize[c], w * by, h); }
    av_frame_unref(o.a);
  }
  if (!o.whole || (grid && wrong)) { err = wrongWith(wrong ? wrong : AVERROR_EOF); return false; } if (grid) { AVFrame* a = o.whole; a->crop_left = (size_t)grid->horizontal_offset; a->crop_top = (size_t)grid->vertical_offset; a->crop_right = (size_t)std::max(0, grid->coded_width - grid->horizontal_offset - grid->width); a->crop_bottom = (size_t)std::max(0, grid->coded_height - grid->vertical_offset - grid->height); av_frame_apply_cropping(a, AV_FRAME_CROP_UNALIGNED); }
  if (!take(o.whole, p)) { err = "This kind of picture can not be read."; return false; } p.kind = extension(path); p.primaries = o.whole->color_primaries; p.transfer = o.whole->color_trc; const auto* own = f->streams[one]->codecpar;
  // What belongs to it can be said of the whole, of the file's part it is in, or in the picture.
  auto side = [&](AVPacketSideDataType t, AVFrameSideDataType u) { std::pair<const uint8_t*, size_t> r{nullptr, 0}; if (const auto* s = av_frame_get_side_data(o.whole, u)) r = {s->data, s->size}; const auto* s = grid ? av_packet_side_data_get(group->coded_side_data, group->nb_coded_side_data, t) : nullptr; if (!s) s = av_packet_side_data_get(own->coded_side_data, own->nb_coded_side_data, t); if (s && (!r.first || grid)) r = {s->data, s->size}; return r; };
  if (const auto [d, n] = side(AV_PKT_DATA_ICC_PROFILE, AV_FRAME_DATA_ICC_PROFILE); n > 132 && !memcmp(d + 16, "RGB ", 4)) p.profile.assign(d, d + n); if (const auto [d, n] = side(AV_PKT_DATA_EXIF, AV_FRAME_DATA_EXIF); n > 8) p.notes = noted(d, n);
  int how = 1; if (const auto [d, n] = side(AV_PKT_DATA_DISPLAYMATRIX, AV_FRAME_DATA_DISPLAYMATRIX); n >= 36) { int32_t m[9]; memcpy(m, d, 36); how = av_exif_matrix_to_orientation(m); } if (how > 1) { if (how > 4) for (size_t i = 0; i < p.steps.size(); i++) if (const size_t v = i / 8 % 8, h = i % 8; v < h) std::swap(p.steps[i], p.steps[i - 8 * v - h + 8 * h + v]); p.rgb = upright(p.rgb, p.width, p.height, 3, how); p.clear = upright(p.clear, p.width, p.height, 1, how); if (how > 4) std::swap(p.width, p.height); } return true;
}

/// A PNG, packed on all processors at once: its rows go in pieces, each packed knowing the end of the one before it, so that they join to one stream.
static bool png(const Photo& p, const std::string& path) {
  struct Piece { std::vector<uint8_t> packed; uLong check = 1; size_t size = 0; }; const bool deep = p.bits > 8, clear = !p.clear.empty(); const int w = p.width, h = p.height, colours = clear ? 4 : 3; const size_t each = (size_t)colours * (deep ? 2 : 1), wide = w * each, line = wide + 1; const int tall = (int)std::max<size_t>(1, (1 << 20) / line), n = (h + tall - 1) / tall; std::vector<Piece> all((size_t)n);
  auto row = [&](int y, uint8_t* d) { if (y < 0) return; const uint16_t* s = p.at(0, y); const uint16_t* c = clear ? &p.clear[(size_t)y * w] : nullptr; for (int x = 0; x < w; x++, s += 3) for (int i = 0; i < colours; i++) { const uint16_t v = i < 3 ? s[i] : c[x]; if (deep) { *d++ = (uint8_t)(v >> 8); *d++ = (uint8_t)v; } else *d++ = (uint8_t)((v * 255u + 32767) / 65535); } };
  many().run(n, [&](int i) {
    const int from = i * tall, to = std::min(h, from + tall), before = i ? std::max(0, from - (int)(32768 / line) - 1) : 0; std::vector<uint8_t> up(each + wide), now(each + wide), tried(5 * line), out((size_t)(to - before) * line); row(before - 1, &up[each]);
    for (int y = before; y < to; y++, std::swap(up, now)) {
      row(y, &now[each]); const uint8_t *c = &now[each], *a = &now[0], *b = &up[each], *d = &up[0]; uint64_t least = UINT64_MAX; int best = 0; // each, the one left of it, the one above it, and the one left of that
      for (int k = 0; k < 5; k++) {
        uint8_t* t = &tried[k * line]; *t++ = (uint8_t)k; if (!k) memcpy(t, c, wide); if (k == 1) for (size_t x = 0; x < wide; x++) t[x] = (uint8_t)(c[x] - a[x]); if (k == 2) for (size_t x = 0; x < wide; x++) t[x] = (uint8_t)(c[x] - b[x]); if (k == 3) for (size_t x = 0; x < wide; x++) t[x] = (uint8_t)(c[x] - ((a[x] + b[x]) >> 1));
        if (k == 4) for (size_t x = 0; x < wide; x++) { const int e = b[x] - d[x], g = a[x] - d[x], q = std::abs(e), r = std::abs(g), v = std::abs(e + g); t[x] = (uint8_t)(c[x] - (q <= r && q <= v ? a[x] : r <= v ? b[x] : d[x])); }
        uint64_t sum = 0; for (size_t x = 0; x < wide; x++) sum += t[x] < 128 ? t[x] : 256 - t[x]; if (sum < least) { least = sum; best = k; }
      }
      memcpy(&out[(size_t)(y - before) * line], &tried[best * line], line);
    }
    Piece& o = all[(size_t)i]; const size_t begin = (size_t)(from - before) * line, known = std::min<size_t>(32768, begin); o.size = out.size() - begin; o.check = adler32(1, &out[begin], (uInt)o.size); z_stream z{}; if (deflateInit2(&z, 5, Z_DEFLATED, -15, 8, Z_FILTERED) != Z_OK) return; if (known) deflateSetDictionary(&z, &out[begin - known], (uInt)known);
    o.packed.resize(deflateBound(&z, (uLong)o.size) + 64); z.next_in = &out[begin]; z.avail_in = (uInt)o.size; z.next_out = o.packed.data(); z.avail_out = (uInt)o.packed.size(); const int r = deflate(&z, i + 1 < n ? Z_SYNC_FLUSH : Z_FINISH); o.packed.resize(o.packed.size() - z.avail_out); if (r != (i + 1 < n ? Z_OK : Z_STREAM_END) || z.avail_in) o.packed.clear(); deflateEnd(&z);
  });
  FILE* f = fopen(path.c_str(), "wb"); if (!f) return false; bool ok = fwrite("\x89PNG\r\n\x1a\n", 1, 8, f) == 8; auto four = [](uint8_t* d, size_t v) { for (int i = 0; i < 4; i++) d[i] = (uint8_t)(v >> (24 - 8 * i)); };
  auto chunk = [&](const char* kind, const std::vector<uint8_t>& d) { uint8_t a[8], b[4]; four(a, d.size()); memcpy(a + 4, kind, 4); uLong c = crc32(0, a + 4, 4); if (!d.empty()) c = crc32(c, d.data(), (uInt)d.size()); four(b, c); ok = ok && fwrite(a, 1, 8, f) == 8 && fwrite(d.data(), 1, d.size(), f) == d.size() && fwrite(b, 1, 4, f) == 4; };
  std::vector<uint8_t> head(13); four(&head[0], (size_t)w); four(&head[4], (size_t)h); head[8] = deep ? 16 : 8; head[9] = clear ? 6 : 2; chunk("IHDR", head);
  if (!p.profile.empty()) { std::vector<uint8_t> v = {'i', 'c', 'c', 0, 0}; uLongf size = compressBound((uLong)p.profile.size()); v.resize(5 + size); if (compress(&v[5], &size, p.profile.data(), (uLong)p.profile.size()) == Z_OK) { v.resize(5 + size); chunk("iCCP", v); } }
  else if (p.primaries == AVCOL_PRI_BT709 && p.transfer == AVCOL_TRC_IEC61966_2_1) chunk("sRGB", {0}); else if (p.primaries != AVCOL_PRI_UNSPECIFIED && p.transfer != AVCOL_TRC_UNSPECIFIED) chunk("cICP", {(uint8_t)p.primaries, (uint8_t)p.transfer, 0, 1});
  if (!p.notes.empty()) chunk("eXIf", p.notes); uLong check = 1; for (const Piece& o : all) { ok = ok && !o.packed.empty(); check = adler32_combine(check, o.check, (z_off_t)o.size); } auto& first = all.front().packed; first.insert(first.begin(), {0x78, 0x9C}); uint8_t last[4]; four(last, check); all.back().packed.insert(all.back().packed.end(), last, last + 4);
  for (const Piece& o : all) chunk("IDAT", o.packed); chunk("IEND", {}); return !fclose(f) && ok;
}

bool writePhoto(const Photo& p, const std::string& path, double quality, std::string& err) {
  if (extension(path) == "png") { const bool ok = png(p, path); if (!ok) err = kNotWritten; return ok; }
  const int w = p.width, h = p.height; const AVCodec* k = avcodec_find_encoder(AV_CODEC_ID_MJPEG); AVCodecContext* e = k ? avcodec_alloc_context3(k) : nullptr; AVFrame* a = av_frame_alloc(); AVPacket* q = av_packet_alloc(); bool ok = false; int r = AVERROR(ENOMEM);
  if (e) {
    a->format = e->pix_fmt = AV_PIX_FMT_YUVJ444P; a->width = e->width = w; a->height = e->height = h; e->time_base = {1, 25}; e->thread_count = 0; a->pts = 0; a->color_range = e->color_range = AVCOL_RANGE_JPEG; a->colorspace = e->colorspace = AVCOL_SPC_BT470BG; e->flags |= AV_CODEC_FLAG_QSCALE; e->qmin = 1; e->global_quality = clampv((int)std::lround((0.85 - quality) * 14), 1, 12) * FF_QP2LAMBDA; a->quality = e->global_quality;
    if (av_frame_get_buffer(a, 0) >= 0) {
      rows(h, [&](int y) {
        const uint16_t* s = p.at(0, y); const uint16_t* c = p.clear.empty() ? nullptr : &p.clear[(size_t)y * w]; uint8_t* d[3]; for (int i = 0; i < 3; i++) d[i] = a->data[i] + (ptrdiff_t)y * a->linesize[i]; auto b = [](float x) { return (uint8_t)clampv((int)(x + 0.5f), 0, 255); };
        for (int x = 0; x < w; x++, s += 3) { float t[3]; for (int i = 0; i < 3; i++) { t[i] = s[i] / 257.f; if (c) t[i] = 255 + (t[i] - 255) * (c[x] / 65535.f); } /* what can be seen through gets white behind it */ const float l = 0.299f * t[0] + 0.587f * t[1] + 0.114f * t[2]; d[0][x] = b(l); d[1][x] = b(128 + (t[2] - l) / 1.772f); d[2][x] = b(128 + (t[0] - l) / 1.402f); }
      });
      auto with = [&](AVFrameSideDataType t, const std::vector<uint8_t>& v) { if (v.empty()) return; if (AVFrameSideData* s = av_frame_new_side_data(a, t, v.size())) memcpy(s->data, v.data(), v.size()); }; with(AV_FRAME_DATA_ICC_PROFILE, p.profile);
      if ((r = avcodec_open2(e, k, nullptr)) >= 0 && (r = avcodec_send_frame(e, a)) >= 0 && (r = avcodec_send_frame(e, nullptr)) >= 0 && (r = avcodec_receive_packet(e, q)) >= 0) if (FILE* f = fopen(path.c_str(), "wb")) {
        std::vector<uint8_t> head(q->data, q->data + 2); if (const size_t n = p.notes.size() + 8; n > 8) { head.insert(head.end(), {0xFF, 0xE1, (uint8_t)(n >> 8), (uint8_t)n, 'E', 'x', 'i', 'f', 0, 0}); head.insert(head.end(), p.notes.begin(), p.notes.end()); } // FFmpeg leaves this out
        const size_t rest = (size_t)q->size - 2; ok = fwrite(head.data(), 1, head.size(), f) == head.size() && fwrite(q->data + 2, 1, rest, f) == rest; ok = !fclose(f) && ok;
      }
    }
  }
  if (!ok) err = r < 0 ? "The picture can't be stored: " + avErr(r) : kNotWritten; av_packet_free(&q); av_frame_free(&a); avcodec_free_context(&e); return ok;
}

int timesFor(int w, int h, int wanted) { int k = wanted >= 4 ? 4 : wanted >= 2 ? 2 : 1; while (k > 1 && ((double)w * h * k * k > kMost || std::max(w, h) * k > 4 * kSide)) k /= 2; return k; }

Json aboutPhoto(const std::string& path, std::string& err) {
  Photo p; if (!readPhoto(path, p, err)) return Json(); int64_t size = 0, time = 0; fileStamp(path, size, time);
  return Json::object({{"path", path}, {"picture", true}, {"container", p.kind}, {"duration", 0}, {"size", size}, {"width", p.width}, {"height", p.height}, {"sar", 1}, {"rotation", 0}, {"fps", 0}, {"frames", 1}, {"bits", p.bits}, {"clear", !p.clear.empty()}, {"times", timesFor(p.width, p.height, 4)}, {"title", ""}, {"chapters", Json::array()}, {"audio", Json::array()}, {"subtitles", Json::array()}, {"fonts", Json::array()}});
}

/// Reads it, and does all that was asked for, one after the other.
bool Exporter::photo(const ExportOptions& o, const Progress& progress, std::string& err) {
  auto awake = stayAwake("Making a picture better"); const double t0 = now(); ExportProgress pr; pr.frames = 1; auto say = [&](double d) { pr.done = d; progress(pr); }; Photo p; say(0.02); if (!readPhoto(o.input, p, err)) return false; say(0.1); const bool again = !o.redraw.model.empty(); if (again && !(err = Redrawer::without()).empty()) return false;
  std::vector<Mosaic> left; if (o.restore || again) { const int n = restored(be_, pool_, p, o.restore, left, hold_.cancel, err); if (n < 0) return false; pr.scenes = n; } say(0.35); const int k = again || !o.extras.upscale ? 1 : timesFor(p.width, p.height, (int)std::lround(o.extras.most)); Cleaning c = o.cleaning; c.tape = false;
  if (o.restore && !pr.scenes && (o.only || (!again && k == 1 && !c.any()))) { nothing_ = true; say(1); return true; } // a copy of it would be the same
  if (c.any() && !cleaned(be_, p, c, [&](double d) { say(0.4 + 0.2 * d); }, hold_.cancel, err)) return false; say(0.6);
  if (again) {
    const int W = even(p.width), H = even(p.height); const FramePtr f = framed(be_, p, {0, 0, W, H}); if (!f) { err = kNotRead; return false; } const Looker same(be_, Look(), W, H, 0); std::vector<Stay> stay; if (!lp::stays(be_, same, *f, left, W, H, stay)) { err = kNotRead; return false; }
    const FramePtr g = drawn(f, stay, o.redraw, progress, err); if (!g) return false; become(p, be_.pixels(*g, false), W, H);
  }
  if (k > 1 && !larger(be_, p, k, [&](double d) { say(0.6 + 0.3 * d); }, hold_.cancel, err)) return false; be_.trim(); if (hold_.cancel) return false; pr.width = p.width; pr.height = p.height; say(again ? 0.995 : 0.92);
  const std::string part = o.output + ".part." + extension(o.output); bool ok = writePhoto(p, part, o.quality, err); if (ok && (hold_.cancel || !replaceFile(part, o.output))) { ok = false; if (!hold_.cancel) err = "The finished file can't get its name. Is the old one open somewhere?"; } if (!ok) removeFile(part); if (ok) { pr.fps = 1 / (now() - t0); say(1); } return ok;
}

}  // namespace lp
