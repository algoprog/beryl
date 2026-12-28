// SPDX-License-Identifier: AGPL-3.0
#include "tracker.h"
#include <algorithm>
#include <numeric>

namespace lp {

namespace {
float area(const Box& b) { return std::max(0.f, b.w()) * std::max(0.f, b.h()); }
float inter(const Box& a, const Box& b) { const float w = std::min(a.r, b.r) - std::max(a.l, b.l), h = std::min(a.b, b.b) - std::max(a.t, b.t); return w > 0 && h > 0 ? w * h : 0; }
float iou(const Box& a, const Box& b) { const float i = inter(a, b); return i > 0 ? i / (area(a) + area(b) - i) : 0; }
float cover(const Box& a, const Box& b) { const float m = std::min(area(a), area(b)); return m > 0 ? inter(a, b) / m : 0; }
Box unite(const Box& a, const Box& b) { return {std::min(a.l, b.l), std::min(a.t, b.t), std::max(a.r, b.r), std::max(a.b, b.b)}; }
Box lerp(const Box& a, const Box& b, float t) { return {a.l + (b.l - a.l) * t, a.t + (b.t - a.t) * t, a.r + (b.r - a.r) * t, a.b + (b.b - a.b) * t}; }
std::shared_ptr<MaskMap> shifted(const std::shared_ptr<MaskMap>& m, float dx, float dy) { if (std::fabs(dx) < 0.5f && std::fabs(dy) < 0.5f) return m; auto r = std::make_shared<MaskMap>(*m); r->ox += dx; r->oy += dy; return r; }

/// Size of the crop for a mosaic of w x h: some surroundings for context, and small mosaics grow towards the network's own resolution.
void cropSize(float w, float h, float& cw, float& ch) {
  const float border = std::max(20.f, 0.06f * std::max(w, h)); w += 2 * border; h += 2 * border; const float side = std::max({w, h, (float)kModelSize});
  cw = w + std::min((side - w) / 2, w); ch = h + std::min((side - h) / 2, h);
}
constexpr int kMax = 6, kMean = 5, kCentre = 4, kReach = kMax + kMean; // smoothing radii of crop size and position, in frames
}  // namespace

bool Tracker::isCut(const std::vector<float>& a, const std::vector<float>& b) {
  if (a.size() != b.size() || a.empty()) return false; const double n = (double)a.size(); double ma = 0, mb = 0, d = 0, sa = 0, sb = 0, c = 0;
  for (size_t i = 0; i < a.size(); i++) { ma += a[i]; mb += b[i]; d += std::fabs(a[i] - b[i]); } ma /= n; mb /= n; d /= n;
  for (size_t i = 0; i < a.size(); i++) { sa += (a[i] - ma) * (a[i] - ma); sb += (b[i] - mb) * (b[i] - mb); c += (a[i] - ma) * (b[i] - mb); }
  return d > 0.05 && c < 0.6 * std::sqrt(std::max(sa * sb, 1e-12));
}

void Tracker::add(Scene& s, const Frame& f, const Box& b, bool seen, std::vector<std::shared_ptr<MaskMap>> m, bool front) {
  float cw, ch; cropSize(b.w(), b.h(), cw, ch); const float grow = seen ? 1.3f : 1.5f; cw = cw * grow + 16; ch = ch * grow + 16; const float cx = (b.l + b.r) / 2, cy = (b.t + b.b) / 2;
  int x0 = clampv((int)std::floor(cx - cw / 2), 0, f.width - 2) & ~1, y0 = clampv((int)std::floor(cy - ch / 2), 0, f.height - 2) & ~1, x1 = clampv((int)std::ceil(cx + cw / 2), x0 + 2, f.width), y1 = clampv((int)std::ceil(cy + ch / 2), y0 + 2, f.height);
  Obs o{f.index, f.pts, f.time, b, seen, f.index < 0 ? nullptr : be_.capture(f, {x0, y0, (x1 - x0 + 1) & ~1, (y1 - y0 + 1) & ~1}), std::move(m)};
  if (front) s.obs.push_front(std::move(o)); else s.obs.push_back(std::move(o));
}

void Tracker::push(const FramePtr& fp, Analysis&& a) {
  const Frame& f = *fp; if (first_ < 0) first_ = f.index;
  const bool cut = isCut(sig_, a.signature) || (lastW_ && (lastW_ != f.width || lastH_ != f.height)); sig_ = std::move(a.signature); lastW_ = f.width; lastH_ = f.height; last_ = f.index;
  if (cut) { closeAll(); past_.clear(); blockBefore_ = f.index; left_.clear(); shot_.clear(); }
  auto remember = [&](std::vector<Detection> d, bool skipped) { past_.push_back({fp, std::move(d), skipped}); while (past_.size() > 3) past_.pop_front(); };
  if (a.skipped) { for (auto& s : scenes_) add(*s, f, s->last, false, {}); leave(f.index, {}); remember({}, true); return; }

  std::vector<Detection> found, heads;
#ifdef LADA_TEST
  if (getenv("LADA_FINDS")) { std::string s; for (auto& d : a.found) { char c[120]; snprintf(c, sizeof c, " [%.2f: %.0f,%.0f %.0fx%.0f %s]", d.conf, d.box.l, d.box.t, d.box.w(), d.box.h(), d.cls ? "head" : "body"); s += c; } logf("picture %lld%s:%s", (long long)f.index, cut ? " after a cut" : "", s.c_str()); }
#endif
#ifdef LADA_TEST_CLASSES
  found = std::move(a.found); // test builds only: neutral test footage is mostly classified as class 1
#else
  for (auto& d : a.found) (d.cls == 0 ? found : heads).push_back(std::move(d)); // mosaics over heads and faces are never restored
#endif
  if (!o_.restore) { for (auto& d : found) heads.push_back(std::move(d)); found.clear(); }
  auto headOver = [&](const Box& b) { float c = 0; for (auto& h : heads) if (iou(h.box, b) > 0.4f) c = std::max(c, h.conf); return c; };

  // Give every detection to the scene it overlaps most; uncertain ones may only continue a scene.
  std::vector<int> owner(found.size(), -1);
  for (size_t i = 0; i < found.size(); i++) { float best = 0; for (size_t k = 0; k < scenes_.size(); k++) { const float v = found[i].conf >= o_.startConf ? cover(scenes_[k]->last, found[i].box) : iou(scenes_[k]->last, found[i].box) >= 0.3f ? cover(scenes_[k]->last, found[i].box) : 0; if (v > best) { best = v; owner[i] = (int)k; } } }
  std::vector<bool> ended(scenes_.size(), false); const int64_t now = f.index; std::vector<Box> turned;
  for (size_t k = 0; k < scenes_.size(); k++) {
    Scene& s = *scenes_[k]; Box b{}; std::vector<std::shared_ptr<MaskMap>> m; int n = 0; float sum = 0, conf = 0;
    for (size_t i = 0; i < found.size(); i++) if (owner[i] == (int)k) { b = n++ ? unite(b, found[i].box) : found[i].box; sum += area(found[i].box); conf = std::max(conf, found[i].conf); if (found[i].mask) m.push_back(found[i].mask); }
    const float hc = headOver(n ? b : s.last); s.body = s.body * 0.95 + conf; s.head = s.head * 0.95 + hc;
    if (s.head > s.body) { ended[k] = true; for (auto& o : owner) if (o == (int)k) o = -2; turned.push_back(n ? b : s.last); continue; } // it is a face after all: leave it alone
    if (n) {
      s.apart = n > 1 && area(b) > 1.8f * sum ? s.apart + 1 : 0;
      if (s.apart > maxGap_) { ended[k] = true; blockBefore_ = now; for (auto& o : owner) if (o == (int)k) o = -1; continue; } // it has split into mosaics far apart: follow each on its own
      int64_t q = s.total() - 1; while (q >= s.base && !s.at(q).seen) q--;
      if (q >= s.base) for (int64_t j = q + 1; j < s.total(); j++) s.at(j).box = lerp(s.at(q).box, b, (float)(j - q) / (float)(s.total() - q)); // fill a short gap
      add(s, f, b, true, std::move(m)); s.last = b; s.missed = 0; s.seenCount++;
    } else { if (++s.missed > maxGap_) { s.missed--; ended[k] = true; continue; } add(s, f, s.last, false, {}); }
  }
  for (size_t a = 0; a < scenes_.size(); a++) for (size_t b = a + 1; b < scenes_.size(); b++) if (!ended[a] && !ended[b] && !scenes_[a]->missed && !scenes_[b]->missed && cover(scenes_[a]->last, scenes_[b]->last) > 0.6f) { // two scenes became one mosaic: the older one goes on
    Obs &x = scenes_[a]->obs.back(), &y = scenes_[b]->obs.back(); x.box = scenes_[a]->last = unite(x.box, y.box); for (auto& m : y.masks) x.masks.push_back(m); ended[b] = true; }
  for (size_t k = scenes_.size(); k-- > 0;) if (ended[k]) { close(*scenes_[k]); scenes_.erase(scenes_.begin() + (long)k); }

  // New scenes from what is left, joined where they overlap, looking back a few frames for an uncertain beginning.
  std::vector<Detection*> fresh; for (size_t i = 0; i < found.size(); i++) if (owner[i] == -1 && found[i].conf >= o_.startConf && headOver(found[i].box) <= found[i].conf) fresh.push_back(&found[i]);
  while (!fresh.empty()) {
    Box b = fresh.back()->box; std::vector<std::shared_ptr<MaskMap>> m{fresh.back()->mask}; float conf = fresh.back()->conf; fresh.pop_back();
    for (bool more = true; more;) { more = false; for (size_t i = 0; i < fresh.size(); i++) if (overlaps(b, fresh[i]->box)) { b = unite(b, fresh[i]->box); m.push_back(fresh[i]->mask); conf = std::max(conf, fresh[i]->conf); fresh.erase(fresh.begin() + (long)i); more = true; break; } }
    auto s = std::make_unique<Scene>(); s->id = nextId_++; s->W = f.width; s->H = f.height; s->color = f.color; s->last = b; s->body = conf; s->head = headOver(b); s->seenCount = 1; add(*s, f, b, true, std::move(m)); Box ref = b;
    for (size_t i = past_.size(); i-- > 0;) {
      Past& p = past_[i]; if (p.f->index < blockBefore_) break; const Detection* d = nullptr; for (auto& q : p.found) if (iou(q.box, ref) >= 0.3f && (!d || q.conf > d->conf)) d = &q;
      if (d) { ref = d->box; add(*s, *p.f, ref, true, {d->mask}, true); } else if (p.skipped) add(*s, *p.f, ref, false, {}, true); else break;
    }
    scenes_.push_back(std::move(s));
  }
  for (auto& b : turned) if (headOver(b) <= 0) heads.push_back({b, 1, 1, nullptr}); else for (auto& h : heads) if (iou(h.box, b) > 0.4f) h.conf = 1; // sure enough by now
  leave(f.index, heads); remember(std::move(found), false);
  for (auto& s : scenes_) release(*s, false);
}

/// Follows the mosaics that stay. What is wrong here is a part of a picture that is not drawn again, or one that should not have been: so rather too much than too little over a head.
/// The others only stay because nothing is to be restored. Films without any mosaics have weak finds of that kind, so these have to be surer at first.
void Tracker::leave(int64_t i, const std::vector<Detection>& heads) {
  if (!stays_) return; came_++;
  for (auto& d : heads) {
    bool restored = false; for (auto& s : scenes_) restored |= !s->missed && iou(s->last, d.box) > 0.4f; if (restored) continue; Left* k = nullptr; float most = 0.2f; bool known = false;
    for (auto& x : left_) if (const float v = cover(x.m.box, d.box); v > 0.2f) { known = true; if (x.seen < came_ && v > most) { most = v; k = &x; } } if (!known && d.conf < (d.cls ? 1 : 2) * o_.startConf) continue; if (!k) { left_.push_back({{}, INT64_MIN / 2}); k = &left_.back(); }
    const Mosaic m{d.box, d.mask}; for (size_t n = 0; n < shot_.size(); n++) if (came_ - (int64_t)(shot_.size() - n) > k->seen) stays_(shot_[n], m); // before it was found, or while it was lost: it may have been here already
    k->m = m; k->seen = came_; stays_(i, m);
  }
  for (size_t n = left_.size(); n-- > 0;) if (left_[n].seen < came_) { stays_(i, left_[n].m); if (came_ - left_[n].seen >= around_) left_.erase(left_.begin() + (long)n); }
  shot_.push_back(i); while ((int)shot_.size() > around_) shot_.pop_front();
}

IRect Tracker::cropFor(Scene& s, int64_t i) {
  const int64_t lo = s.base, hi = s.total() - 1; auto box = [&](int64_t j) -> const Box& { return s.at(clampv(j, lo, hi)).box; };
  float w = 0, h = 0; for (int64_t j = i - kMean; j <= i + kMean; j++) { float mw = 0, mh = 0; for (int64_t k = j - kMax; k <= j + kMax; k++) { mw = std::max(mw, box(k).w()); mh = std::max(mh, box(k).h()); } w += mw; h += mh; }
  float cx = 0, cy = 0, n = 0; for (int k = -kCentre; k <= kCentre; k++) { const float q = kCentre + 1 - std::abs(k); const Box& b = box(i + k); cx += q * (b.l + b.r) / 2; cy += q * (b.t + b.b) / 2; n += q; }
  float cw, ch; cropSize(w / (2 * kMean + 1), h / (2 * kMean + 1), cw, ch); cx /= n; cy /= n; const Box& b = box(i); const float m = 12; cw = std::max(cw, b.w() + 2 * m); ch = std::max(ch, b.h() + 2 * m);
  float x = clampv(cx - cw / 2, b.r + m - cw, b.l - m), y = clampv(cy - ch / 2, b.b + m - ch, b.t - m); // the mosaic itself is always inside
  int iw = std::min((int)std::lround(cw), s.W), ih = std::min((int)std::lround(ch), s.H); return {clampv((int)std::lround(x), 0, s.W - iw), clampv((int)std::lround(y), 0, s.H - ih), iw, ih};
}

std::vector<std::shared_ptr<MaskMap>> Tracker::masksFor(Scene& s, int64_t i) {
  std::vector<std::shared_ptr<MaskMap>> r; const Box& b = s.at(i).box;
  auto take = [&](int64_t j) { if (j < s.base || j >= s.total() || !s.at(j).seen) return false; const Box& q = s.at(j).box; for (auto& m : s.at(j).masks) r.push_back(shifted(m, (b.l + b.r - q.l - q.r) / 2, (b.t + b.b - q.t - q.b) / 2)); return true; };
  const bool own = take(i); int64_t j = i - 1, k = i + 1; if (own) { take(j); take(k); } else { while (j >= s.base && !take(j)) j--; while (k < s.total() && !take(k)) k++; }
  return r;
}

void Tracker::release(Scene& s, bool closing) {
  while (s.next < s.total() && s.at(s.next).index < 0) s.next++; // these were only looked at
  while (true) {
    const int64_t known = s.total() - s.missed, left = known - s.next; if (left <= 0) return;
    int want = o_.window, fade = o_.fade, look = o_.look, reach = kReach;
    if (o_.live) { // after a jump, what is shown soon comes in short ones, so that playback can start early; the very first shorter still when the next is sure to be ready in time
      const int64_t since = s.at(s.next).index - first_; const int start = scenes_.size() > 1 || o_.fps > 35 ? 12 : 8;
      if (since < 4) { want = start; fade = 2; look = 3; reach = 0; } else if (since < start + 10) want = 16; else if (since < start + 36) want = 24;
    }
    if (!closing && left < want + fade + look + reach) return;
    const bool final = closing && left <= want + 8; auto w = std::make_shared<Window>(); w->scene = s.id; w->seq = s.seq++; w->color = s.color; w->prev = s.chain; w->fadeIn = s.fadeIn;
    w->count = final ? (int)left : want; w->tail = final ? 0 : (int)std::min<int64_t>(fade, left - w->count); look = final ? 0 : (int)std::min<int64_t>(look, left - w->count - w->tail);
    for (int k = 0; k < w->count + w->tail + look; k++) { const int64_t i = s.next + k; Obs& o = s.at(i); if (!o.crop.w) o.crop = cropFor(s, i); w->frames.push_back({o.index, o.pts, o.time, o.cap, o.crop, o.box, masksFor(s, i)}); } // (windows that share a frame have to cut it out alike)
    if (!final) w->next = be_.makeChain(); s.chain = w->next; s.fadeIn = w->tail; const int64_t from = s.next; s.next += w->count;
    for (int64_t i = from; i < s.next; i++) s.at(i).cap.reset(); while (s.base < s.next - kReach - 2) { s.obs.pop_front(); s.base++; }
    emit_(w); if (final) return;
  }
}

void Tracker::close(Scene& s, bool shot) {
  while (s.missed > 0 && !s.obs.empty()) { s.obs.pop_back(); s.missed--; } while (!s.obs.empty() && !s.obs.back().seen && s.total() > s.next) s.obs.pop_back();
  // What is seen so seldom is a blink of the detector. But where the shot itself is over after a picture or two (a flash, or two shots mixed in one picture) nothing can be seen more often.
  if (s.seq == 0 && s.seenCount < minSeen_ && !(shot && s.body > 0.4 * s.seenCount)) return;
  release(s, true);
}
void Tracker::closeAll() { for (auto& s : scenes_) close(*s, true); scenes_.clear(); }
void Tracker::finish() { closeAll(); past_.clear(); left_.clear(); shot_.clear(); last_ = INT64_MAX - 1; }

int64_t Tracker::settled() const {
  if (last_ == INT64_MAX - 1) return INT64_MAX; int64_t r = past_.empty() ? last_ + 1 : past_.front().f->index;
  if (stays_ && !shot_.empty()) r = std::min(r, shot_.front()); for (auto& s : scenes_) if (s->next < s->total()) r = std::min(r, s->obs[(size_t)(s->next - s->base)].index); return r;
}

std::vector<uint8_t> blendMask(const WindowFrame& f, int W, int H) {
  constexpr int N = kMaskSize; std::vector<uint8_t> v(N * N, 0), t(N * N); const float px = f.crop.w / (float)N, py = f.crop.h / (float)N; float cell = 0; // frame pixels per mask cell
  for (auto& m : f.masks) {
    if (!m || m->w < 1 || m->h < 1) continue; cell = std::max({cell, m->sx, m->sy}); int ix[N]; float fx[N];
    auto axis = [](float p, int n, int& i, float& fr) { if (p < -0.75f || p > n - 0.25f) { i = -1; return; } p = clampv(p, 0.f, (float)n - 1); i = std::min((int)p, std::max(0, n - 2)); fr = n > 1 ? p - i : 0; };
    for (int x = 0; x < N; x++) axis((f.crop.x + (x + 0.5f) * px - m->ox) / m->sx, m->w, ix[x], fx[x]);
    for (int y = 0; y < N; y++) { int j; float g = 0; axis((f.crop.y + (y + 0.5f) * py - m->oy) / m->sy, m->h, j, g); if (j < 0) continue; const uint8_t *a = &m->v[(size_t)j * m->w], *b = m->h > 1 ? a + m->w : a;
      for (int x = 0; x < N; x++) if (ix[x] >= 0) { const int i = ix[x], k = m->w > 1 ? i + 1 : i; const float q = (a[i] * (1 - fx[x]) + a[k] * fx[x]) * (1 - g) + (b[i] * (1 - fx[x]) + b[k] * fx[x]) * g; if (q > 100) v[(size_t)y * N + x] = 255; } }
  }
  const int bx0 = clampv((int)std::floor((f.box.l - f.crop.x) / px), 0, N - 1), bx1 = clampv((int)std::ceil((f.box.r - f.crop.x) / px), bx0 + 1, N), by0 = clampv((int)std::floor((f.box.t - f.crop.y) / py), 0, N - 1), by1 = clampv((int)std::ceil((f.box.b - f.crop.y) / py), by0 + 1, N);
  int64_t on = std::count(v.begin(), v.end(), 255); if (on < 0.25 * (bx1 - bx0) * (by1 - by0)) for (int y = by0; y < by1; y++) std::fill(&v[(size_t)y * N + bx0], &v[(size_t)y * N + bx0] + (bx1 - bx0), 255); // the detector gave no usable outline
  if (cell <= 0) cell = std::max(W, H) / 160.f;
  const float feather = 0.8f * cell, grow = 1.25f * cell + feather; auto cells = [](float d, float p) { return clampv((int)std::lround(d / p), 1, N / 4); };
  auto spread = [&](std::vector<uint8_t>& a, int rx, int ry) { // largest value within the radius
    for (int y = 0; y < N; y++) { const uint8_t* s = &a[(size_t)y * N]; uint8_t* d = &t[(size_t)y * N]; int reach = -1; for (int x = 0; x < N; x++) { if (s[x]) reach = x + rx; d[x] = x <= reach ? 255 : 0; } reach = N; for (int x = N - 1; x >= 0; x--) { if (s[x]) reach = x - rx; if (x >= reach) d[x] = 255; } }
    std::vector<int> down(N, -1), up(N, N); for (int y = 0; y < N; y++) for (int x = 0; x < N; x++) { if (t[(size_t)y * N + x]) down[x] = y + ry; a[(size_t)y * N + x] = y <= down[x] ? 255 : 0; } for (int y = N - 1; y >= 0; y--) for (int x = 0; x < N; x++) { if (t[(size_t)y * N + x]) up[x] = y - ry; if (y >= up[x]) a[(size_t)y * N + x] = 255; } };
  auto blur = [&](std::vector<uint8_t>& a, int rx, int ry) {
    for (int y = 0; y < N; y++) { const uint8_t* s = &a[(size_t)y * N]; int sum = 0; for (int x = -rx; x <= rx; x++) sum += s[clampv(x, 0, N - 1)]; for (int x = 0; x < N; x++) { t[(size_t)y * N + x] = (uint8_t)((sum + rx) / (2 * rx + 1)); sum += s[std::min(N - 1, x + rx + 1)] - s[std::max(0, x - rx)]; } }
    std::vector<int> sum(N, 0); for (int y = -ry; y <= ry; y++) for (int x = 0; x < N; x++) sum[x] += t[(size_t)clampv(y, 0, N - 1) * N + x];
    for (int y = 0; y < N; y++) { const uint8_t *in = &t[(size_t)std::min(N - 1, y + ry + 1) * N], *out = &t[(size_t)std::max(0, y - ry) * N]; for (int x = 0; x < N; x++) { a[(size_t)y * N + x] = (uint8_t)((sum[x] + ry) / (2 * ry + 1)); sum[x] += in[x] - out[x]; } } };
  spread(v, cells(grow, px), cells(grow, py)); const int fx = cells(feather / 2, px), fy = cells(feather / 2, py); blur(v, fx, fy); blur(v, fx, fy);
  const int e = 5; for (int i = 0; i < e; i++) { const int k = (i + 1) * 255 / (e + 1); // soft crop border, except where the crop ends with the picture
    for (int j = 0; j < N; j++) { auto cap = [&](int y, int x) { auto& q = v[(size_t)y * N + x]; q = std::min<int>(q, k); }; if (f.crop.x > 0) cap(j, i); if (f.crop.x + f.crop.w < W) cap(j, N - 1 - i); if (f.crop.y > 0) cap(i, j); if (f.crop.y + f.crop.h < H) cap(N - 1 - i, j); } }
  return v;
}

}  // namespace lp
