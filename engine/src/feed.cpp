// SPDX-License-Identifier: AGPL-3.0
#include "feed.h"
#include <algorithm>
extern "C" {
#include <libavformat/avio.h>
#include <libavutil/error.h>
#include <libavutil/mem.h>
}

namespace lp {

constexpr size_t kMost = 192u << 20 /* bytes kept of one video; browsers keep 150 */, kBox = 64u << 20 /* nothing in a page's video is larger */; constexpr double kGap = 0.25 /* seconds missing between two fragments that still go together */, kBehind = 45;
constexpr int64_t kWindow = 6 << 20, kPart = 3 << 19, kLeast = 1 << 18, kAhead = 9 << 19; constexpr double kSlow = 5e6; // a web file is fetched in parts of kWindow bytes, or in three smaller ones at a time from a server that gives less than kSlow bytes a second: about a second's worth each, from kLeast to kPart bytes; kAhead: what is on its way in front of the reader

static std::mutex registryM; static std::map<std::string, std::shared_ptr<Feed>> registry;
std::shared_ptr<Feed> Feed::make(const std::string& id, std::function<void(Json)> tell) { std::lock_guard<std::mutex> l(registryM); auto& f = registry[id]; if (!f) f = std::make_shared<Feed>(id, std::move(tell)); return f; }
std::shared_ptr<Feed> Feed::find(const std::string& id) { std::lock_guard<std::mutex> l(registryM); auto it = registry.find(id); return it == registry.end() ? nullptr : it->second; }
void Feed::drop(const std::string& id) { std::shared_ptr<Feed> f; { std::lock_guard<std::mutex> l(registryM); auto it = registry.find(id); if (it == registry.end()) return; f = std::move(it->second); registry.erase(it); } f->close(); }
void Feed::close() { { std::lock_guard<std::mutex> l(m_); closed_ = true; } cv_.notify_all(); }

// ---- reading headers and fragments: just enough to know when they are shown and whether one can start there ----
namespace {
uint32_t be32(const uint8_t* p) { return (uint32_t)p[0] << 24 | (uint32_t)p[1] << 16 | (uint32_t)p[2] << 8 | p[3]; }
uint64_t be64(const uint8_t* p) { return (uint64_t)be32(p) << 32 | be32(p + 4); }
constexpr uint32_t tag(const char (&s)[5]) { return (uint32_t)(uint8_t)s[0] << 24 | (uint32_t)(uint8_t)s[1] << 16 | (uint32_t)(uint8_t)s[2] << 8 | (uint8_t)s[3]; }
/// The MP4 boxes in a piece of memory: fn(type, contents, length).
template <class F> void boxes(const uint8_t* p, size_t n, F fn) { while (n >= 8) { size_t s = be32(p), h = 8; if (s == 1) { if (n < 16) return; s = be64(p + 8); h = 16; } else if (!s) s = n; if (s < h || s > n) return; fn(be32(p + 4), p + h, s - h); p += s; n -= s; } }
/// An EBML number; 0 bytes read when there is not enough. `raw` keeps the length mark, as in element names. All ones: not known.
int vint(const uint8_t* p, size_t n, uint64_t& v, bool raw) { if (!n || !p[0]) return 0; const int k = __builtin_clz((uint32_t)p[0] << 24) + 1; if ((size_t)k > n) return 0; v = raw ? p[0] : p[0] & (0xFF >> k); bool ones = (p[0] | (0xFF << (8 - k) & 0xFF)) == 0xFF; for (int i = 1; i < k; i++) { v = v << 8 | p[i]; ones = ones && p[i] == 0xFF; } if (!raw && ones) v = UINT64_MAX; return k; }
template <class F> void elements(const uint8_t* p, size_t n, F fn) { while (n) { uint64_t id, s; const int a = vint(p, n, id, true); if (!a) return; const int b = vint(p + a, n - (size_t)a, s, false); if (!b) return; const size_t h = (size_t)(a + b); if (s > n - h) s = n - h; if (!fn((uint32_t)id, p + h, (size_t)s)) return; p += h + s; n -= h + s; } }
uint64_t number(const uint8_t* p, size_t n) { uint64_t v = 0; for (size_t i = 0; i < n && i < 8; i++) v = v << 8 | p[i]; return v; }
}  // namespace

/// Uses up the complete boxes and returns how many bytes that were (locked).
size_t Feed::takeMp4(const uint8_t* p, size_t n, double offset) {
  size_t used = 0;
  while (n - used >= 8) {
    const uint8_t* b = p + used; size_t s = be32(b), h = 8; const uint32_t type = be32(b + 4); if (s == 1) { if (n - used < 16) break; s = be64(b + 8); h = 16; } if (s < h || s > kBox) return SIZE_MAX; if (s > n - used) break; used += s;
    if (type == tag("moov")) {
      auto head = std::make_shared<Header>(); static const uint8_t ftyp[] = {0, 0, 0, 20, 'f', 't', 'y', 'p', 'i', 's', 'o', '6', 0, 0, 2, 0, 'i', 's', 'o', '6'}; std::vector<uint8_t> all(ftyp, ftyp + 20); all.insert(all.end(), b, b + s); head->bytes = std::make_shared<std::vector<uint8_t>>(std::move(all));
      boxes(b + h, s - h, [&](uint32_t t, const uint8_t* q, size_t k) { if (t != tag("trak")) return; uint32_t id = 0; double unit = 0, edit = 0; bool video = false, locked = false;
        boxes(q, k, [&](uint32_t t, const uint8_t* q, size_t k) {
          if (t == tag("tkhd") && k >= 24) id = be32(q + (q[0] == 1 ? 20 : 12));
          if (t == tag("edts")) boxes(q, k, [&](uint32_t t, const uint8_t* q, size_t k) { if (t == tag("elst") && k >= (q[0] == 1 ? 24u : 16u) && be32(q + 4)) edit = std::max(0., q[0] == 1 ? (double)(int64_t)be64(q + 16) : (double)(int32_t)be32(q + 12)); }); // where its times begin, as Chrome reads it
          if (t == tag("mdia")) boxes(q, k, [&](uint32_t t, const uint8_t* q, size_t k) {
            if (t == tag("mdhd") && k >= 24) unit = 1.0 / std::max(1u, be32(q + (q[0] == 1 ? 20 : 12))); if (t == tag("hdlr") && k >= 12) video = be32(q + 8) == tag("vide");
            if (t == tag("minf")) boxes(q, k, [&](uint32_t t, const uint8_t* q, size_t k) { if (t == tag("stbl")) boxes(q, k, [&](uint32_t t, const uint8_t* q, size_t k) { if (t == tag("stsd") && k >= 16) locked = be32(q + 12) == tag("encv"); }); }); });
        });
        if (video && !head->track) { head->track = id; head->unit = unit; head->locked = locked; head->edit = edit * unit; } });
      boxes(b + h, s - h, [&](uint32_t t, const uint8_t* q, size_t k) { if (t == tag("mvex")) boxes(q, k, [&](uint32_t t, const uint8_t* q, size_t k) { if (t == tag("trex") && k >= 24 && be32(q + 4) == head->track) { head->duration = be32(q + 12); head->flags = be32(q + 20); } }); });
      setHead(head); moof_.reset();
    } else if (type == tag("moof") && head_ && head_->track) {
      next_ = {}; next_.offset = offset; bool any = false; double first = 1e18, length = 0; int count = 0;
      boxes(b + h, s - h, [&](uint32_t t, const uint8_t* q, size_t k) { if (t != tag("traf")) return; uint32_t id = 0, duration = head_->duration, flags = head_->flags; uint64_t base = 0; double at = 0;
        boxes(q, k, [&](uint32_t t, const uint8_t* q, size_t k) {
          if (k < 8) return; const uint32_t f = be32(q) & 0xFFFFFF; const uint8_t* e = q + k;
          if (t == tag("tfhd")) { id = be32(q + 4); const uint8_t* x = q + 8; if (f & 1) x += 8; if (f & 2) x += 4; if (f & 8) { if (x + 4 <= e) duration = be32(x); x += 4; } if (f & 16) x += 4; if ((f & 32) && x + 4 <= e) flags = be32(x); }
          if (id != head_->track) return; if (t == tag("tfdt")) base = q[0] == 1 && k >= 12 ? be64(q + 4) : be32(q + 4);
          if (t == tag("trun")) {
            const uint32_t c = be32(q + 4); const uint8_t* x = q + 8; if (f & 1) x += 4; uint32_t firstFlags = flags; if (f & 4) { if (x + 4 <= e) firstFlags = be32(x); x += 4; }
            for (uint32_t i = 0; i < c && x <= e; i++) { uint32_t d = duration, g = i ? flags : firstFlags; int32_t late = 0; if (f & 0x100) { if (x + 4 > e) break; d = be32(x); x += 4; } if (f & 0x200) x += 4; if (f & 0x400) { if (x + 4 > e) break; if (i || !(f & 4)) g = be32(x); x += 4; } if (f & 0x800) { if (x + 4 > e) break; late = (int32_t)be32(x); x += 4; }
              if (!any) { any = true; next_.key = !(g & 0x10000); next_.first = ((double)base + at + late) * head_->unit - head_->edit + offset; } first = std::min(first, ((double)base + at + late) * head_->unit); at += d; length += d * head_->unit; count++; }
          }
        }); });
      if (any) { next_.head = head_; next_.from = first - head_->edit + offset; next_.to = next_.from + length; if (length > 0) head_->frame = length / count; moof_ = std::make_shared<std::vector<uint8_t>>(b, b + s); } else moof_.reset();
    } else if (type == tag("mdat") && moof_) { std::vector<uint8_t> all; all.reserve(moof_->size() + s); all.insert(all.end(), moof_->begin(), moof_->end()); all.insert(all.end(), b, b + s); next_.bytes = std::make_shared<std::vector<uint8_t>>(std::move(all)); moof_.reset(); add(std::move(next_)); next_ = {}; }
  }
  return used;
}

/// The same for WebM: everything before the first cluster is the header.
size_t Feed::takeWebm(const uint8_t* p, size_t n, double offset) {
  size_t used = 0, start = SIZE_MAX /* of a header */;
  while (used < n) {
    uint64_t id, s; const int a = vint(p + used, n - used, id, true); if (!a) break; const int b = vint(p + used + a, n - used - (size_t)a, s, false); if (!b) break; const size_t h = (size_t)(a + b); const uint8_t* e = p + used; if (id == 0x1A45DFA3) start = used;
    if (id == 0x18538067) { used += h; continue; } // the segment: its parts follow
    const bool cluster = id == 0x1F43B675;
    if (cluster && s == UINT64_MAX) { // it ends where the next one begins
      size_t q = h; bool whole = false; while (used + q < n) { uint64_t i, k; const int x = vint(e + q, n - used - q, i, true); if (!x) break; if (i == 0x1F43B675 || i == 0x1A45DFA3 || i == 0x1C53BB6B) { whole = true; break; } const int y = vint(e + q + x, n - used - q - (size_t)x, k, false); if (!y || k > n - used - q - (size_t)(x + y)) break; q += (size_t)(x + y) + k; }
      if (!whole) break; s = q - h;
    }
    if (s > kBox) return SIZE_MAX; if (s > n - used - h) break; const uint8_t* q = e + h; used += h + s;
    if (id == 0x1654AE6B) { // the tracks
      auto head = std::make_shared<Header>(); head->webm = true; head->unit = 1e-3; const size_t from = start == SIZE_MAX ? 0 : start; std::vector<uint8_t> all(p + from, p + used);
      for (size_t o = 0; o < all.size();) { // how long the segment is, is not known here
        uint64_t i, k; const int x = vint(&all[o], all.size() - o, i, true), y = x ? vint(&all[o + (size_t)x], all.size() - o - (size_t)x, k, false) : 0; if (!y) break; const size_t in = o + (size_t)(x + y);
        if (i != 0x18538067) { o = in + k; continue; } all[o + (size_t)x] = (uint8_t)(0xFF >> (y - 1)); std::fill(all.begin() + (long)(o + (size_t)x + 1), all.begin() + (long)in, 0xFF);
        elements(&all[in], all.size() - in, [&](uint32_t i, const uint8_t* x, size_t k) { if (i == 0x1549A966) elements(x, k, [&](uint32_t i, const uint8_t* x, size_t k) { if (i == 0x2AD7B1) head->unit = (double)number(x, k) * 1e-9; return true; }); return true; }); break;
      }
      elements(q, (size_t)s, [&](uint32_t i, const uint8_t* x, size_t k) { if (i != 0xAE) return true; uint32_t track = 0, type = 0; double frame = 0; bool locked = false; elements(x, k, [&](uint32_t i, const uint8_t* x, size_t k) { if (i == 0xD7) track = (uint32_t)number(x, k); if (i == 0x83) type = (uint32_t)number(x, k); if (i == 0x23E383) frame = (double)number(x, k) * 1e-9; if (i == 0x6D80) elements(x, k, [&](uint32_t i, const uint8_t* x, size_t k) { if (i == 0x6240) elements(x, k, [&](uint32_t i, const uint8_t*, size_t) { if (i == 0x5035) locked = true; return true; }); return true; }); return true; }); if (type == 1 && !head->track) { head->track = track; head->frame = frame; head->locked = locked; } return true; });
      head->bytes = std::make_shared<std::vector<uint8_t>>(std::move(all)); setHead(head); start = SIZE_MAX;
    } else if (cluster && head_ && head_->track) {
      uint64_t base = 0; double first = 1e18, last = -1e18, begin = 0; bool key = false, any = false; int count = 0;
      auto block = [&](const uint8_t* x, size_t k, bool simple, bool whole) { uint64_t t; const int v = vint(x, k, t, false); if (!v || k < (size_t)v + 3 || t != head_->track) return; const double at = ((double)base + (int16_t)(x[v] << 8 | x[v + 1])) * head_->unit; if (!any) { any = true; begin = at; key = simple ? x[v + 2] & 0x80 : whole; } first = std::min(first, at); last = std::max(last, at); count++; };
      elements(q, (size_t)s, [&](uint32_t i, const uint8_t* x, size_t k) { if (i == 0xE7) base = number(x, k); else if (i == 0xA3) block(x, k, true, false); else if (i == 0xA0) { bool whole = true; elements(x, k, [&](uint32_t i, const uint8_t*, size_t) { if (i == 0xFB) whole = false; return true; }); elements(x, k, [&](uint32_t i, const uint8_t* x, size_t k) { if (i == 0xA1) block(x, k, false, whole); return true; }); } return true; });
      if (any) { if (count > 1) head_->frame = (last - first) / (count - 1); Fragment f; f.head = head_; f.offset = offset; f.key = key; f.from = first + offset; f.first = begin + offset; f.to = last + offset + (head_->frame > 0 ? head_->frame : 0.04); f.bytes = std::make_shared<std::vector<uint8_t>>(e, e + h + s); add(std::move(f)); }
    }
  }
  return start == SIZE_MAX ? used : start; // a header is only complete with its tracks
}

/// The header of what comes next. Pages send the same one again after a jump: that is no other quality (locked).
void Feed::setHead(const std::shared_ptr<Header>& h) { for (auto& o : heads_) if (*o->bytes == *h->bytes) { head_ = o; return; } heads_.push_back(h); head_ = h; }

/// Takes a fragment in, instead of what was there for the same time (locked).
void Feed::add(Fragment f) {
  ended_ = false; const double eps = 0.02; bool other = false; if (auto it = parts_.lower_bound(f.from - eps); it != parts_.begin()) { auto& p = std::prev(it)->second; other = p.head != f.head && p.to > f.from + eps; }
  for (auto it = parts_.lower_bound(f.from - eps); it != parts_.end() && it->first < f.to - eps;) { other = other || it->second.head != f.head; held_ -= it->second.bytes->size(); it = parts_.erase(it); }
  if (other && f.key && last_ != f.head && tell_) { last_ = f.head; tell_(Json::object({{"event", "better"}, {"source", id_}, {"time", f.from}})); }
  held_ += f.bytes->size(); parts_[f.from] = std::move(f); while (held_ > kMost && parts_.size() > 1) { auto it = parts_.begin(); if (it->second.to > read_ - 5) it = std::prev(parts_.end()); held_ -= it->second.bytes->size(); parts_.erase(it); } // what was watched goes first, then what is furthest away
}

void Feed::append(const uint8_t* p, size_t n, double offset) {
  { std::lock_guard<std::mutex> l(m_); rest_.insert(rest_.end(), p, p + n);
    if (rest_.size() >= 8) { const uint32_t a = be32(rest_.data()), b = be32(rest_.data() + 4); if (a == 0x1A45DFA3) webm_ = true; else for (uint32_t t : {tag("ftyp"), tag("styp"), tag("moov"), tag("moof"), tag("sidx"), tag("emsg"), tag("prft")}) if (b == t) webm_ = false; } // it always begins with something whole
    const size_t used = webm_ ? takeWebm(rest_.data(), rest_.size(), offset) : takeMp4(rest_.data(), rest_.size(), offset); if (used == SIZE_MAX || rest_.size() - used > 2 * kBox) rest_.clear(); else rest_.erase(rest_.begin(), rest_.begin() + (long)used); }
  cv_.notify_all();
}
void Feed::restart() { std::lock_guard<std::mutex> l(m_); rest_.clear(); moof_.reset(); }
void Feed::remove(double from, double to) { std::lock_guard<std::mutex> l(m_); for (auto it = parts_.lower_bound(from - 1e-3); it != parts_.end() && it->second.to <= to + 1e-3;) { held_ -= it->second.bytes->size(); it = parts_.erase(it); } }
void Feed::end() { { std::lock_guard<std::mutex> l(m_); ended_ = true; } cv_.notify_all(); }

// ---- a file on the web ----
void Feed::file(int64_t size, int64_t until) { { std::lock_guard<std::mutex> l(m_); size_ = size; const double t = now(); if (until > 0) asks_.push_back({0, std::min(size, until), 0, t, t}); } cv_.notify_all(); }
void Feed::data(int64_t at, std::vector<uint8_t>&& b) {
  { std::lock_guard<std::mutex> l(m_); held_ += b.size(); const int64_t to = at + (int64_t)b.size(); for (size_t i = 0; i < asks_.size();) if (auto& a = asks_[i]; at >= a.from && at < a.to) { a.when = now(); a.got += (int64_t)b.size(); const double t = std::max(0.01, a.when - a.began); if (to >= a.to ? a.got >= kLeast : t > 0.25 && (!pace_ || a.got >= kLeast || t > 0.6)) pace_ = (double)a.got / t; if (to >= a.to) asks_.erase(asks_.begin() + (long)i); else i++; } else i++; if (auto& p = pieces_[at]) held_ -= p->size(); pieces_[at] = std::make_shared<std::vector<uint8_t>>(std::move(b));
    while (held_ > kMost / 2 && pieces_.size() > 1) { auto a = pieces_.begin(), z = std::prev(pieces_.end()); auto it = std::llabs(at_ - a->first) > std::llabs(z->first - at_) ? a : z; held_ -= it->second->size(); pieces_.erase(it); } }
  cv_.notify_all();
}
/// The first byte from `at` on that is neither there nor under way (locked).
int64_t Feed::missing(int64_t at) const {
  for (bool more = true; more;) {
    more = false; auto it = pieces_.upper_bound(at); for (int i = 0; i < 4 && it != pieces_.begin(); i++) if (const int64_t end = (--it)->first + (int64_t)it->second->size(); at < end) { at = end; more = true; break; }
    for (auto& a : asks_) if (at >= a.from && at < a.to) { at = a.to; more = true; }
  }
  return at;
}
/// Has what comes after `at` fetched, as far as it is not under way (locked).
void Feed::ask(int64_t at) {
  const double t = now(); for (size_t i = 0; i < asks_.size();) if (t - asks_[i].when > 8) asks_.erase(asks_.begin() + (long)i); else i++;
  const bool slow = pace_ > 0 && pace_ < kSlow; const int64_t part = slow ? std::clamp((int64_t)pace_, kLeast, kPart) : kWindow; while (true) {
    int near = 0; for (auto& a : asks_) near += a.to > at && a.from < at + kAhead; const int64_t from = missing(at), to = std::min(size_, from + part); if (near >= (slow ? 3 : 1) || from >= size_ || from >= at + (slow ? kAhead : kWindow / 2)) return;
    asks_.push_back({from, to, 0, t, t}); if (tell_) tell_(Json::object({{"event", "want"}, {"source", id_}, {"at", from}, {"until", to}}));
  }
}

// ---- a reader ----
FeedReader::FeedReader(std::shared_ptr<Feed> f, double t, std::function<bool()> stopped) : f_(std::move(f)), t_(t), stopped_(std::move(stopped)) {
  { std::unique_lock<std::mutex> l(f_->m_); while (f_->size_ < 0 && f_->parts_.empty() && !f_->closed_ && !(stopped_ && stopped_())) f_->cv_.wait_for(l, std::chrono::milliseconds(50)); file_ = f_->size_ >= 0; } constexpr int kBuf = 1 << 16; auto* b = (uint8_t*)av_malloc(kBuf);
  io_ = avio_alloc_context(b, kBuf, 0, this, [](void* o, uint8_t* b, int n) { return ((FeedReader*)o)->read(b, n); }, nullptr, [](void* o, int64_t to, int how) { return ((FeedReader*)o)->seek(to, how); }); if (!file_) { io_->seekable = 0; io_->seek = nullptr; }
}
FeedReader::~FeedReader() { if (io_) { av_freep(&io_->buffer); avio_context_free(&io_); } }

int FeedReader::read(uint8_t* b, int n) { if (file_) return readFile(b, n); while (!piece_ || at_ >= piece_->size()) if (!advance()) return AVERROR_EOF; const size_t k = std::min((size_t)n, piece_->size() - at_); memcpy(b, piece_->data() + at_, k); at_ += k; return (int)k; }

/// The next piece: the header, then one fragment after the other for as long as they belong together. Waits for what is not there yet.
bool FeedReader::advance() {
  std::unique_lock<std::mutex> l(f_->m_); auto& parts = f_->parts_;
  while (true) {
    if (!head_) { // the last fragment up to `t` that one can start with
      const Feed::Fragment* s = nullptr; for (auto& [from, p] : parts) { if (from > t_ + (s ? 0 : 0.5)) break; if (p.key && (!s || p.from <= t_ + 1e-3)) s = &p; }
      if (s) { bool there = false; double to = s->to; for (auto it = parts.find(s->from); it != parts.end() && it->first <= to + kGap; ++it) { to = std::max(to, it->second.to); if (to > t_) { there = true; break; } } if (there) { head_ = s->head; offset_ = s->offset; from_ = to_ = s->from - 1e-6; piece_ = head_->bytes; at_ = 0; return true; } }
    } else if (auto it = parts.upper_bound(from_ + 1e-9); it != parts.end() && it->first <= std::max(to_, from_) + kGap) {
      auto& p = it->second; if (p.head != head_ || std::fabs(p.offset - offset_) > 1e-3) { more_ = p.from; return false; } if (piece_ == head_->bytes) first_ = p.first; from_ = p.from; to_ = p.to; f_->read_ = std::max(from_ - kBehind, 0.0); piece_ = p.bytes; at_ = 0; return true;
    }
    if (f_->closed_ || (f_->ended_ && head_) || (stopped_ && stopped_())) return false; f_->cv_.wait_for(l, std::chrono::milliseconds(50));
  }
}

int FeedReader::readFile(uint8_t* b, int n) {
  std::unique_lock<std::mutex> l(f_->m_);
  while (true) {
    if (f_->size_ > 0 && pos_ >= f_->size_) return AVERROR_EOF; f_->at_ = pos_; auto it = f_->pieces_.upper_bound(pos_); const Feed::Bytes* p = nullptr; int64_t at = 0; for (int i = 0; i < 4 && it != f_->pieces_.begin(); i++) { --it; if (pos_ < it->first + (int64_t)it->second->size()) { p = &it->second; at = it->first; break; } }
    if (p) { const int64_t in = pos_ - at; const int k = (int)std::min<int64_t>(n, (int64_t)(*p)->size() - in); memcpy(b, (*p)->data() + in, (size_t)k); pos_ += k; f_->ask(pos_); return k; }
    if (f_->closed_ || (stopped_ && stopped_())) return AVERROR_EXIT; f_->ask(pos_); f_->cv_.wait_for(l, std::chrono::milliseconds(50));
  }
}
int64_t FeedReader::seek(int64_t to, int how) { std::lock_guard<std::mutex> l(f_->m_); if (how & AVSEEK_SIZE) return f_->size_ > 0 ? f_->size_ : AVERROR(ENOSYS); how &= ~AVSEEK_FORCE; if (how == SEEK_CUR) to += pos_; else if (how == SEEK_END) to += f_->size_; if (to < 0) return AVERROR(EINVAL); return pos_ = to; }

}  // namespace lp
