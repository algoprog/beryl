// SPDX-License-Identifier: AGPL-3.0
#include "search.h"

namespace lp {

bool search(Backend& be, RestorePool& pool, const PictureOptions& o, Hold& hold, const std::function<void(double done)>& progress, double& at, std::string& err) {
  const auto stopped = [&hold] { return hold.cancel.load(); }; const auto go = [&hold] { std::unique_lock<std::mutex> l(hold.m); hold.cv.wait(l, [&] { return hold.cancel || !hold.paused; }); return !hold.cancel; }; at = -1;
  Reader r; if (!r.open(o.input, be, err, false, 0, stopped, o.fields)) return false; const AVFormatContext* f = r.format(); const double base = f->start_time != AV_NOPTS_VALUE ? f->start_time / (double)AV_TIME_BASE : 0, whole = f->duration > 0 ? f->duration / (double)AV_TIME_BASE : 0;
  // A few pictures around one in which something was found, looked at as for restoring: only what is seen in several of them is restored.
  int wrong = 0; double known = -1e18; const auto sure = [&](const Frame& p) {
    if (p.time < known) return false; const float least = wrong < 20 ? 0.06f : TrackerOptions().startConf; bool may = false; for (auto& d : be.analyse(p, least).found)
#ifndef LADA_TEST_CLASSES
      if (d.cls == 0)
#endif
        may = may || d.conf >= least;
    if (!may) return false; PipelineOptions po; po.live = false; po.start = std::max(base, p.time - 0.7); po.end = p.time + 0.7; po.fields = o.fields; po.stopped = stopped; po.detectors = 1; std::atomic<bool> over{false}; PipelineEvents ev; ev.ready = [&](int64_t, double, bool done, bool) { if (done) over = true; }; ev.error = [&](const std::string&) { over = true; };
    Pipeline x(be, pool, po, ev); std::string e; if (!x.start(o.input, e)) return false; while (!over && !x.stats.windows && !hold.cancel) std::this_thread::sleep_for(std::chrono::milliseconds(5)); x.cancel(); x.join(); if (x.stats.windows) { at = p.time - base; return true; } wrong++; known = po.end; return false;
  };
  if (constexpr int kPlaces = 24; whole > 20) { // whole pictures, which need no others: what is pixelated for a good part of the video is found in a second
    double was = -1; for (int k = 0; k < kPlaces; k++) { if (!go()) break; known = -1e18; r.seek(base + ((k * 7) % kPlaces + 0.5) / kPlaces * whole, 1e9); const FramePtr p = r.next(); if (p && p->time != was && sure(*p)) return true; if (p) was = p->time; } r.seek(base);
  }
  // Then everything, with a thread of its own for looking, so that decoding goes on meanwhile.
  known = -1e18; Queue<FramePtr> queue(4); std::thread looks([&] { FramePtr p; while (queue.pop(p)) if (at < 0 && sure(*p)) { queue.abort(); break; } }); double due = -1e18, said = 0;
  while (go()) { FramePtr p = r.next(); if (!p) break; if (p->time < due) continue; due = p->time + 1. / 3 - 0.5 / r.fps(); if (!queue.push(p)) break; if (whole > 0 && now() - said > 0.1) { said = now(); progress(clampv((p->time - base) / whole, 0., 0.999)); } }
  queue.close(); looks.join(); if (hold.cancel) { err = "Stopped."; return false; } return true;
}

}  // namespace lp
