// SPDX-License-Identifier: AGPL-3.0
#include "fields.h"

namespace lp {

Fields fieldsOf(const std::string& name) { return name == "on" ? Fields::All : name == "off" ? Fields::Keep : Fields::Marked; }
bool inHalves(const AVStream* s) { return s->codecpar->field_order > AV_FIELD_PROGRESSIVE || (s->codecpar->codec_id == AV_CODEC_ID_DVVIDEO && s->codecpar->field_order == AV_FIELD_UNKNOWN); }

namespace {
/// The missing lines of a half, from the lines above and below and from the halves before and after: where nothing moves the picture keeps
/// all its detail. This is the method of FFmpeg's "bwdif" (Thomas Mundt, after yadif by Michael Niedermayer), with the filters of BBC PH-2071 (Weston).
struct Lines { ptrdiff_t up, down, up2, down2, up3, down3, up4, down4; }; // from a line to those near it; at the edges they are mirrored
/// `Edge`: 0 with all eight lines near it, 1 and 2 close to the upper or lower edge.
template <class T, int Edge> void fill(T* __restrict d, const T* prev, const T* cur, const T* next, const T* before, const T* after, const int w, const Lines l, const int top) {
  const T *cu = cur + l.up, *cd = cur + l.down, *pu = prev + l.up, *pd = prev + l.down, *nu = next + l.up, *nd = next + l.down, *bu2 = before + l.up2, *bd2 = before + l.down2, *au2 = after + l.up2, *ad2 = after + l.down2, *cu3 = cur + l.up3, *cd3 = cur + l.down3, *bu4 = before + l.up4, *bd4 = before + l.down4, *au4 = after + l.up4, *ad4 = after + l.down4;
  auto more = [](int a, int b) { return a > b ? a : b; }; auto less = [](int a, int b) { return a < b ? a : b; }; auto size = [](int a) { return a < 0 ? -a : a; };
  for (int x = 0; x < w; x++) {
    const int c = cu[x], e = cd[x], p0 = before[x], n0 = after[x], mid = (p0 + n0) >> 1, t0 = size(p0 - n0), t1 = (size(pu[x] - c) + size(pd[x] - e)) >> 1, t2 = (size(nu[x] - c) + size(nd[x] - e)) >> 1, still = more(more(t0 >> 1, t1), t2); int far = still, v = (c + e) >> 1;
    if constexpr (Edge < 2) { const int b = ((bu2[x] + au2[x]) >> 1) - c, f = ((bd2[x] + ad2[x]) >> 1) - e, dc = mid - c, de = mid - e, hi = more(more(de, dc), less(b, f)), lo = less(less(de, dc), more(b, f)); far = more(more(far, lo), -hi); }
    if constexpr (Edge == 0) {
      const int c3 = cu3[x] + cd3[x], moves = (((5570 * (p0 + n0) - 3801 * (bu2[x] + au2[x] + bd2[x] + ad2[x]) + 1016 * (bu4[x] + au4[x] + bd4[x] + ad4[x])) >> 2) + 4309 * (c + e) - 213 * c3) >> 13, flat = (5077 * (c + e) - 981 * c3) >> 13;
      v = size(c - e) > t0 ? moves : flat;
    }
    v = less(more(v, mid - far), mid + far); v = less(more(v, 0), top); d[x] = (T)(still ? v : mid);
  }
}
/// `a`, `b`, `c`: the pictures before, now and after. The lines of one half are kept, the others made. `first`: that half comes first in its picture.
template <class T> void plane(uint8_t* out, ptrdiff_t os, const uint8_t* a, ptrdiff_t as, const uint8_t* b, ptrdiff_t bs, const uint8_t* c, ptrdiff_t cs, int w, int h, bool even, bool first, int top) {
  const ptrdiff_t s = bs / (ptrdiff_t)sizeof(T); const bool same = as == bs && cs == bs; constexpr int kPart = 32;
  hands().run((h + kPart - 1) / kPart, [&](int part) {
    for (int y = part * kPart; y < std::min(h, (part + 1) * kPart); y++) {
      const T* now = (const T*)(b + y * bs); T* d = (T*)(out + y * os); if ((y & 1) != (even ? 1 : 0) || h < 4 || !same) { memcpy(d, now, (size_t)w * sizeof(T)); continue; }
      const T *p = (const T*)(a + y * as), *n = (const T*)(c + y * cs); const bool near = y < 4 || y + 5 > h; const ptrdiff_t up = y > 0 ? -s : s, down = y + 1 < h ? s : -s;
      const Lines l = near ? Lines{up, down, y < 2 || y + 3 > h ? 0 : -2 * s, y < 2 || y + 3 > h ? 0 : 2 * s, 0, 0, 0, 0} : Lines{-s, s, -2 * s, 2 * s, -3 * s, 3 * s, -4 * s, 4 * s};
      const T *before = first ? p : now, *after = first ? now : n; (!near ? fill<T, 0> : y < 2 || y + 3 > h ? fill<T, 2> : fill<T, 1>)(d, p, now, n, before, after, w, l, top);
    }
  });
}
bool alike(const AVFrame* a, const AVFrame* b) { return a && b && a->format == b->format && a->width == b->width && a->height == b->height; }
}  // namespace

void Halves::clear() { for (Whole* w : {&prev_, &cur_, &next_}) av_frame_free(&w->f); } // which half comes first stays the same in all of a file

void Halves::push(const AVFrame* f, int64_t pts, int64_t lasts, const Out& out) {
  av_frame_free(&prev_.f); prev_ = cur_; cur_ = next_; next_ = {f ? av_frame_clone(f) : nullptr, pts}; if (cur_.f) make(lasts, out);
}

void Halves::make(int64_t lasts, const Out& out) {
  const AVFrame* f = cur_.f; int64_t whole = next_.f ? next_.pts - cur_.pts : lasts; if (whole <= 0 || whole > 2 * lasts) whole = lasts; const int64_t at = 2 * cur_.pts; const bool marked = f->flags & AV_FRAME_FLAG_INTERLACED; if (!marked && how_ != Fields::All) { out(f, at, 2 * whole); return; }
  const AVFrame *a = alike(prev_.f, f) ? prev_.f : f, *c = alike(next_.f, f) ? next_.f : f; if (how_ == Fields::All) look();
  const bool even = marked && (how_ != Fields::All || std::fabs(order_) < 0.15) ? (f->flags & AV_FRAME_FLAG_TOP_FIELD_FIRST) != 0 : order_ >= 0; // some files name the wrong half: who asks for all pictures gets what can be seen in them
  if (!half(a, f, c, even, true)) { out(f, at, 2 * whole); return; } out(made_, at, whole); if (half(a, f, c, !even, false)) out(made_, at + whole, whole);
}

/// Makes a whole picture of the even or the odd lines of `b`.
bool Halves::half(const AVFrame* a, const AVFrame* b, const AVFrame* c, bool even, bool first) {
  const auto format = (AVPixelFormat)b->format; const AVPixFmtDescriptor* d = av_pix_fmt_desc_get(format); if (!d || (d->flags & (AV_PIX_FMT_FLAG_HWACCEL | AV_PIX_FMT_FLAG_BITSTREAM | AV_PIX_FMT_FLAG_PAL | AV_PIX_FMT_FLAG_BE | AV_PIX_FMT_FLAG_FLOAT))) return false;
  if (!alike(made_, b)) { av_frame_free(&made_); made_ = av_frame_alloc(); made_->format = b->format; made_->width = b->width; made_->height = b->height; if (av_frame_get_buffer(made_, 0) < 0) { av_frame_free(&made_); return false; } }
  av_frame_side_data_free(&made_->side_data, &made_->nb_side_data); av_frame_copy_props(made_, b) /* adds to what is there: captions of hours */; made_->flags &= ~(AV_FRAME_FLAG_INTERLACED | AV_FRAME_FLAG_TOP_FIELD_FIRST); const bool deep = d->comp[0].depth > 8;
  for (int i = 0; i < 4 && b->data[i]; i++) { // only lines are mixed with lines, so it does not matter which numbers of a row are which colour
    const int w = av_image_get_linesize(format, b->width, i), h = i == 1 || i == 2 ? AV_CEIL_RSHIFT(b->height, d->log2_chroma_h) : b->height, top = (1 << (d->comp[0].depth + d->comp[0].shift)) - 1; if (w <= 0) return false;
    if (deep) plane<uint16_t>(made_->data[i], made_->linesize[i], a->data[i], a->linesize[i], b->data[i], b->linesize[i], c->data[i], c->linesize[i], w / 2, h, even, first, top); else plane<uint8_t>(made_->data[i], made_->linesize[i], a->data[i], a->linesize[i], b->data[i], b->linesize[i], c->data[i], c->linesize[i], w, h, even, first, 255);
  }
  return true;
}

/// Which half came first, as it shows: lines of one picture fit best between those of the half that was taken next to them.
void Halves::look() {
  const AVFrame *a = prev_.f, *b = cur_.f, *c = next_.f; const AVPixFmtDescriptor* d = av_pix_fmt_desc_get((AVPixelFormat)b->format); if (!alike(a, b) || !alike(b, c) || !d || d->comp[0].depth > 8 + 8) return; const bool deep = d->comp[0].depth > 8; double off[2] = {0, 0};
  auto sum = [&](const AVFrame* o, int y) { double n = 0; const uint8_t *p = b->data[0] + (ptrdiff_t)(y - 1) * b->linesize[0], *q = p + 2 * (ptrdiff_t)b->linesize[0], *m = o->data[0] + (ptrdiff_t)y * o->linesize[0]; int64_t k = 0; if (deep) { for (int x = 0; x < b->width; x++) k += std::abs(2 * ((const uint16_t*)m)[x] - ((const uint16_t*)p)[x] - ((const uint16_t*)q)[x]); } else for (int x = 0; x < b->width; x++) k += std::abs(2 * m[x] - p[x] - q[x]); return n + (double)k; };
  for (int y = 2; y + 2 < b->height; y += y & 1 ? 5 : 1) { off[y & 1] += sum(a, y); off[(y ^ 1) & 1] += sum(c, y); } // two lines of six are enough
  if (off[0] + off[1] > 0) order_ = 0.9 * order_ + (off[0] - off[1]) / (off[0] + off[1]);
}

}  // namespace lp
