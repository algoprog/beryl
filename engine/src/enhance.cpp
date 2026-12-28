// SPDX-License-Identifier: AGPL-3.0
#include "enhance.h"
#include "tracker.h"
#include <algorithm>

namespace lp {

constexpr int kThreads = 3, kLine = 10 /* finished pictures waiting for their turn */, kRaw = 4 /* pictures not yet prepared */;
constexpr double kSame = 0.04 /* closer than this part of the way to a picture of the video, that one is shown */, kHold = 0.26 /* a picture that stays longer is meant to */;

Target targetFor(const Extras& x, int w, int h, double fps, int rotation) {
  Target t; t.width = w; t.height = h; double k = x.most; const bool turned = rotation % 180 != 0;
  if (x.maxWidth > 0) k = std::min(k, (double)x.maxWidth / (turned ? h : w)); if (x.maxHeight > 0) k = std::min(k, (double)x.maxHeight / (turned ? w : h));
  t.upscale = x.upscale && k >= 1.15; t.smooth = x.smooth && fps > 1 && fps < 50; if (t.upscale || (t.smooth && x.fit && k < 1)) { t.width = (int)std::lround(w * k / 2) * 2; t.height = (int)std::lround(h * k / 2) * 2; }
  if (t.smooth) { const double r = fps * 1.001; if (std::fabs(r - std::round(r)) < 0.002 && std::fabs(fps - std::round(fps)) > 0.005) t.step = 1001; } // 23.976 and 29.97 become 59.94
  return t;
}

bool Enhancer::start(std::string& err) {
  EnhanceOptions o; o.width = t_.width; o.height = t_.height; o.upscale = t_.upscale; o.between = t_.smooth; o.rate = fps_; maker_ = be_.makePictures(o, err); if (!maker_) return false;
  for (int i = 0; i < kThreads; i++) threads_.emplace_back([this] {
    while (true) { std::function<void()> f; { std::unique_lock<std::mutex> l(m_); work_.wait(l, [&] { return stop_ || !jobs_.empty(); }); if (stop_) return; f = std::move(jobs_.begin()->second); jobs_.erase(jobs_.begin()); } f(); }
  });
  threads_.emplace_back([this] { deliver(); }); return true;
}

bool Enhancer::push(const FramePtr& f) {
  std::unique_lock<std::mutex> l(m_); room_.wait(l, [&] { return stop_ || (line_.size() < kLine && raw_ < kRaw); }); if (stop_) return false;
  auto s = std::make_shared<Source>(); s->n = count_++; s->f = f; raw_++;
  if (t_.smooth) { if (last_) between(last_, s); else if (next_ == INT64_MIN) next_ = std::llround(f->time * Target::kClock); last_ = s; }
  else { auto g = std::make_shared<Gap>(); g->a = s; want(*g, f->pts, 0); gaps_.push_back(g); }
  add(2 * s->n + 1, [this, s] { // what is wanted sooner goes first: pictures before preparations for later ones
    auto e = maker_->prepare(s->f); std::lock_guard<std::mutex> k(m_); raw_--; s->e = e; room_.notify_one(); if (!e) { failed_ = stop_ = true; work_.notify_all(); room_.notify_all(); front_.notify_all(); return; }
    for (size_t i = 0; i < gaps_.size();) { auto g = gaps_[i]; if (g->a->e && (!g->b || g->b->e)) { launch(g); gaps_.erase(gaps_.begin() + (long)i); } else i++; }
  });
  return true;
}

/// Everything shown from `a` until `b` takes over (locked).
void Enhancer::between(const std::shared_ptr<Source>& a, const std::shared_ptr<Source>& b, double until) {
  const double from = a->f->time, d = b ? b->f->time - from : until > from ? until - from : 1 / fps_, to = (from + d * (b ? 1 - kSame : 1)) * Target::kClock; if (d <= 0) return; auto g = std::make_shared<Gap>(); g->a = a; g->b = b; bool held = false;
  for (; (double)next_ < to - (b ? 0 : t_.step * 0.5); next_ += t_.step) if (!held) { want(*g, next_, (float)clampv(((double)next_ / Target::kClock - from) / d, 0.0, 1.0)); held = d > kHold; }
  if (g->wants.empty()) return; if (a->e && (!b || b->e)) launch(g); else gaps_.push_back(g);
}

/// Both ends are prepared: have the pictures made (locked).
void Enhancer::launch(const std::shared_ptr<Gap>& g) {
  auto &a = g->a, &b = g->b; const bool still = !b || a->f->width != b->f->width || a->f->height != b->f->height || b->f->time - a->f->time > kHold || Tracker::isCut(a->e->signature, b->e->signature); std::vector<std::shared_ptr<Slot>> same;
  for (auto& w : g->wants) if (still || w.second <= kSame) same.push_back(w.first); else add(2 * a->n, [this, a, b, w] { fill({w.first}, maker_->between(*a->e, *b->e, w.second)); });
  if (!same.empty()) add(2 * a->n, [this, a, same] { fill(same, maker_->finish(*a->e)); }); g->wants.clear();
}

void Enhancer::fill(const std::vector<std::shared_ptr<Slot>>& s, const FramePtr& f) {
  { std::lock_guard<std::mutex> l(m_); for (auto& k : s) { k->f = f; k->done = true; } if (!f) { failed_ = stop_ = true; work_.notify_all(); room_.notify_all(); } } front_.notify_all();
}

void Enhancer::deliver() {
  while (true) {
    std::shared_ptr<Slot> s; { std::unique_lock<std::mutex> l(m_); front_.wait(l, [&] { return stop_ || (line_.empty() ? ended_ : line_.front()->done); }); if (stop_ || line_.empty()) break; s = std::move(line_.front()); line_.pop_front(); } room_.notify_all();
    if (!out_(s->f, s->pts)) { std::lock_guard<std::mutex> l(m_); stop_ = true; break; }
  }
  { std::lock_guard<std::mutex> l(m_); stop_ = true; } work_.notify_all(); room_.notify_all(); front_.notify_all();
}

bool Enhancer::finish(double until) {
  { std::lock_guard<std::mutex> l(m_); if (t_.smooth && last_ && !stop_) between(last_, nullptr, until); last_.reset(); ended_ = true; } front_.notify_all();
  { std::unique_lock<std::mutex> l(m_); room_.wait(l, [&] { return stop_; }); } stop(); return !failed_;
}

void Enhancer::stop() { { std::lock_guard<std::mutex> l(m_); stop_ = true; } work_.notify_all(); room_.notify_all(); front_.notify_all(); for (auto& t : threads_) if (t.joinable()) t.join(); threads_.clear(); jobs_.clear(); line_.clear(); gaps_.clear(); last_.reset(); }

}  // namespace lp
