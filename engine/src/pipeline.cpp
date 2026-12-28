// SPDX-License-Identifier: AGPL-3.0
#include "pipeline.h"
#include <algorithm>

namespace lp {

RestorePool::RestorePool(Backend&, int lanes) {
  for (int i = 0; i < lanes; i++) threads_.emplace_back([this] {
    while (true) {
      Job j; { std::unique_lock<std::mutex> l(m_); cv_.wait(l, [&] { return stop_ || !jobs_.empty(); }); if (stop_) return;
        auto it = std::min_element(jobs_.begin(), jobs_.end(), [](const Job& a, const Job& b) { return a.priority != b.priority ? a.priority > b.priority : a.order < b.order; }); j = std::move(*it); jobs_.erase(it); }
      j.run();
    }
  });
}
RestorePool::~RestorePool() { { std::lock_guard<std::mutex> l(m_); stop_ = true; } cv_.notify_all(); for (auto& t : threads_) t.join(); }
void RestorePool::add(int priority, std::function<void()> job) { { std::lock_guard<std::mutex> l(m_); jobs_.push_back({priority, order_++, std::move(job)}); } cv_.notify_one(); }

/// After a jump so many seconds before the place are looked at as well, though nothing in them is restored. There the tracker sees what it would
/// know if the video had been watched up to here: what a mosaic covers, and that one is there which is hard to find in the pictures that follow.
constexpr double kEarly = 0.5;

bool Pipeline::start(const std::string& path, std::string& err) {
  if (o_.enabled && !(err = be_.without()).empty()) return false; if (!reader_.open(path, be_, err, o_.live, std::max(0., o_.start), [this] { return cancel_ || (o_.stopped && o_.stopped()); }, o_.fields, o_.coarse)) return false; if (o_.start >= 0) reader_.seek(o_.start, kEarly); trace("opened"); playhead_ = std::max(0.0, o_.start);
  TrackerOptions t; t.fps = reader_.fps(); t.live = o_.live; t.window = o_.live ? 40 : 60; t.restore = o_.restore; tracker_ = std::make_unique<Tracker>(be_, t, [this](std::shared_ptr<Window> w) { emit(std::move(w)); }, ev_.stays);
  detecting_ = o_.detectors; threads_.emplace_back([this] { decodeLoop(); }); threads_.emplace_back([this] { reportLoop(); }); for (int i = 0; i < o_.detectors; i++) threads_.emplace_back([this] { detectLoop(); }); return true;
}

void Pipeline::cancel() {
  { std::lock_guard<std::mutex> l(m_); cancel_ = true; for (auto& f : flights_) { if (f.second.w->prev) f.second.w->prev->abort(); if (f.second.w->next) f.second.w->next->abort(); } } cv_.notify_all(); told_.notify_all(); detectQ_.abort();
}
void Pipeline::join() { for (auto& t : threads_) if (t.joinable()) t.join(); threads_.clear(); std::unique_lock<std::mutex> l(m_); cv_.wait(l, [&] { return jobs_ == 0; }); }

void Pipeline::decodeLoop() {
  int64_t seq = 0, index = 0; double t = playhead_; auto room = [&](double part) { return t <= playhead_ + o_.ahead || (t <= playhead_ + o_.reach * part && inFront() < o_.reserve * part && !(o_.busy && o_.busy())); };
  while (!cancel_) {
    { std::unique_lock<std::mutex> l(m_);
      if (!room(1)) { cv_.wait(l, [&] { return cancel_ || room(0.9); }); rested_ = now(); } // enough is ready: rest until a tenth of it is used, instead of following picture by picture
      cv_.wait(l, [&] { return cancel_ || (pending_ < 360 && (index < hold_ || stats.restored > 0)); }); if (cancel_) break; } // do not pile up work faster than it is restored
    FramePtr f = reader_.next(); if (!f || (o_.end > 0 && f->time >= o_.end)) break;
    const bool early = o_.start >= 0 && f->time < o_.start - 0.25 / reader_.fps(); f->index = early ? seq - 1000000000 : index++; /* the first one that is wanted is number 0 */ t = f->time; if (!early) { std::lock_guard<std::mutex> l(m_); times_.push_back(f->time); } stats.decoded++; if (seq < 2 || seq % 10 == 0) trace("decoded %lld", (long long)seq); if (!detectQ_.push({seq++, std::move(f)})) break;
  }
  detectQ_.close();
}

void Pipeline::detectLoop() {
  Item it;
  while (detectQ_.pop(it)) {
    Analysis a; if (o_.enabled) a = be_.analyse(*it.f, it.seq % o_.stride ? 1.f : 0.06f); stats.detected++; if (it.seq < 2 || it.seq % 10 == 0) trace("looked at %lld", (long long)it.seq);
    std::lock_guard<std::mutex> l(trackM_); waiting_[it.seq] = {std::move(it.f), std::move(a)};
    while (!waiting_.empty() && waiting_.begin()->first == nextSeq_ && !cancel_) { auto n = std::move(waiting_.begin()->second); waiting_.erase(waiting_.begin()); nextSeq_++; tracker_->push(n.first, std::move(n.second)); }
    { std::lock_guard<std::mutex> k(m_); settled_ = tracker_->settled(); } report();
  }
  std::lock_guard<std::mutex> l(trackM_); if (--detecting_ == 0 && !cancel_) { tracker_->finish(); { std::lock_guard<std::mutex> k(m_); settled_ = INT64_MAX; } report(); }
}

void Pipeline::emit(std::shared_ptr<Window> w) {
  if (o_.live && hold_ == INT64_MAX) hold_ = w->frames.back().index + (w->count > 12 ? 60 : 40); // enough for the next window, which can start meanwhile
  int64_t id; { std::lock_guard<std::mutex> l(m_); if (cancel_) { if (w->next) w->next->abort(); return; } id = flightId_++; flights_[id] = {w, 0}; pending_ += w->count; jobs_++; } stats.windows++; trace("window %d.%d: %d pictures (%d)", w->scene, w->seq, w->count, (int)w->frames.size()); if (w->seq == 0) stats.scenes++;
  pool_.add(o_.live ? 1 : 0, [this, id, w] { run(id, w); });
}

static void fade(std::vector<uint8_t>& to, const std::vector<uint8_t>& from, float t, bool wide) {
  if (from.size() != to.size()) return; const int k = (int)std::lround(t * 256);
  if (wide) { auto *a = (uint16_t*)to.data(); auto* b = (const uint16_t*)from.data(); for (size_t i = 0; i < to.size() / 2; i++) a[i] = (uint16_t)((a[i] * k + b[i] * (256 - k) + 128) >> 8); }
  else for (size_t i = 0; i < to.size(); i++) to[i] = (uint8_t)((to[i] * k + from[i] * (256 - k) + 128) >> 8);
}

void Pipeline::run(int64_t id, const std::shared_ptr<Window>& w) {
#ifdef LADA_TEST
  if (getenv("LADA_WINDOWS")) logf("scene %d window %d: frames %lld-%lld +%d +%d, crop %dx%d at %d,%d", w->scene, w->seq, (long long)w->frames[0].index, (long long)w->frames[(size_t)w->count - 1].index, w->tail, (int)w->frames.size() - w->count - w->tail, w->frames[0].crop.w, w->frames[0].crop.h, w->frames[0].crop.x, w->frames[0].crop.y);
#endif
  int done = 0; bool ok = !cancel_; const int fw = reader_.decoder()->width, fh = reader_.decoder()->height;
  if (ok) ok = be_.restore(*w, [&](int i, std::vector<uint8_t>&& yuv) {
    if (i >= w->count) { if (w->next) w->next->addTail(std::move(yuv)); return; }
    if (w->prev && i < w->fadeIn) { std::vector<uint8_t> old; if (w->prev->waitTail((size_t)i, old)) fade(yuv, old, (i + 1.f) / (w->fadeIn + 1), w->color.bits > 8); }
    const WindowFrame& f = w->frames[(size_t)i]; auto p = std::make_shared<Patch>(); p->index = f.index; p->pts = f.pts; p->time = f.time; p->scene = w->scene; p->rect = f.crop; p->bits = w->color.bits; p->yuv = std::move(yuv); p->mask = blendMask(f, fw, fh);
    if (!cancel_ && ev_.patch) ev_.patch(p); stats.restored++; done = i + 1; { std::lock_guard<std::mutex> l(m_); flights_[id].done = done; pending_--; made_[(int64_t)f.time]++; } cv_.notify_all(); report();
  }, cancel_, o_.live ? 1 : 0);
  if (!ok && w->next) w->next->abort();
  if (!ok && !cancel_ && ev_.error) ev_.error("The restoration of a scene failed.");
  { std::lock_guard<std::mutex> l(m_); flights_.erase(id); pending_ -= w->count - done; } report();
  { std::lock_guard<std::mutex> l(m_); jobs_--; cv_.notify_all(); }
}

void Pipeline::report() { { std::lock_guard<std::mutex> l(m_); news_ = true; } told_.notify_one(); }

/// Says how far everything is, at most every 30 ms. A thread of its own does it, so that they come in order and the last one is never left out:
/// when nothing else is under way, nobody would make up for it, and a player that waits for it would wait forever.
void Pipeline::reportLoop() {
  std::unique_lock<std::mutex> l(m_);
  while (true) {
    told_.wait(l, [&] { return cancel_ || news_; }); if (cancel_) return; news_ = false;
    int64_t idx = settled_; for (auto& f : flights_) if (f.second.done < f.second.w->count) idx = std::min(idx, f.second.w->frames[(size_t)f.second.done].index);
    if (idx == reported_ || idx <= 0) continue; reported_ = idx; const bool done = idx == INT64_MAX, rested = now() - rested_ < 1;
    const double t = done ? (times_.empty() ? 0 : times_.back() + 1 / reader_.fps()) : idx < (int64_t)times_.size() ? times_[(size_t)idx] : times_.back(); if (done) idx = (int64_t)times_.size();
    l.unlock(); if (ev_.ready) ev_.ready(idx, t, done, rested); if (done) return; l.lock();
    told_.wait_for(l, std::chrono::milliseconds(30), [&] { return cancel_ || (settled_ == INT64_MAX && flights_.empty()); });
  }
}

}  // namespace lp
