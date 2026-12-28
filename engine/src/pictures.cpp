// SPDX-License-Identifier: AGPL-3.0
#include "pictures.h"

namespace lp {

bool Pictures::open(double early, double at) {
  const auto stopped = [this] { return h_.cancel.load(); }; if (!rd.open(o_.input, be_, err, false, 0, stopped, o_.fields)) return false; const AVFormatContext* in = rd.format(); base = in->start_time != AV_NOPTS_VALUE ? in->start_time / (double)AV_TIME_BASE : 0; from = !std::isnan(at) ? at : o_.start > 0 ? base + o_.start : -1; to = o_.end > 0 ? base + o_.end : 0; if (from >= 0) rd.seek(from - early);
  const int turned = rotationOf(rd.video()); Look as = o_.look; as.upright = o_.upright && turned; look = std::make_unique<Looker>(be_, as, rd.decoder()->width, rd.decoder()->height, turned); if (!o_.restore && !o_.redrawn) { ready_ = INT64_MAX; return true; }
  // The pipeline runs ahead with a decoder of its own. Its patches meet their pictures in next().
  PipelineOptions po; po.live = o_.live; po.reach = o_.reach; po.reserve = o_.reserve; po.busy = o_.busy; po.stopped = stopped; po.start = from; po.end = to; po.ahead = o_.ahead; po.detectors = o_.detectors; po.stride = o_.stride; po.fields = o_.fields; po.restore = o_.restore; PipelineEvents ev;
  ev.patch = [this](const PatchPtr& p) { std::lock_guard<std::mutex> l(h_.m); patches_[p->index].push_back(p); };
  if (o_.redrawn) ev.stays = [this](int64_t i, const Mosaic& m) { std::lock_guard<std::mutex> l(h_.m); if (i >= 0) stays_[i].push_back(m); };
  ev.ready = [this](int64_t i, double, bool done, bool) { { std::lock_guard<std::mutex> l(h_.m); ready_ = done ? INT64_MAX : std::max(ready_, i); } h_.cv.notify_all(); };
  ev.error = [this](const std::string& e) { { std::lock_guard<std::mutex> l(h_.m); error_ = e; } h_.cv.notify_all(); };
  pipe_ = std::make_unique<Pipeline>(be_, pool_, po, ev); return pipe_->start(o_.input, err);
}

FramePtr Pictures::next() {
  FramePtr f; do f = rd.next(); while (f && from >= 0 && f->time < from - 0.25 / rd.fps()); if (!f) return nullptr; f->index = seen_++; if (to > 0 && f->time >= to) { over = true; return nullptr; } if (pipe_) pipe_->setPlayhead(f->time);
  std::unique_lock<std::mutex> l(h_.m); h_.cv.wait(l, [&] { return h_.cancel || h_.bad || !error_.empty() || (!h_.paused && ready_ > f->index); }); if (!error_.empty()) err = error_; if (h_.cancel || h_.bad || !err.empty()) return nullptr;
  auto it = patches_.find(f->index); if (it != patches_.end()) now_ = std::move(it->second); else now_.clear(); patches_.erase(patches_.begin(), patches_.upper_bound(f->index));
  auto s = stays_.find(f->index); if (s != stays_.end()) left_ = std::move(s->second); else left_.clear(); stays_.erase(stays_.begin(), stays_.upper_bound(f->index)); return f;
}

FramePtr Pictures::finish(const FramePtr& f, int bits) { FramePtr c = be_.composite(f, now_, bits); if (c) c = look->make(c); if (!c) err = "Compositing failed."; return c; }

}  // namespace lp
