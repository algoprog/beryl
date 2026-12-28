// SPDX-License-Identifier: AGPL-3.0
// Turns per-frame detections into scenes (one mosaic followed through time) and scenes into restoration windows.
#pragma once
#include "backend.h"
#include <deque>

namespace lp {

struct TrackerOptions {
  double fps = 30; bool live = true;      // live: short first windows, so playback can start quickly
  int window = 40, look = 5, fade = 4;    // output frames per window, look-ahead, cross-fade
  float startConf = 0.15f, keepConf = 0.06f;
};

class Tracker {
 public:
  Tracker(Backend& be, TrackerOptions o, std::function<void(std::shared_ptr<Window>)> emit) : be_(be), o_(o), emit_(std::move(emit)) { maxGap_ = std::max(4, (int)std::lround(o.fps * 0.2)); minSeen_ = o.fps > 45 ? 4 : 3; }
  /// Frames must come in display order. Those with a number below 0 are only to be known: they get no windows.
  void push(const FramePtr& f, Analysis&& a);
  void finish();
  /// All frames before this index have their windows emitted, or need none.
  int64_t settled() const;
  static bool isCut(const std::vector<float>& a, const std::vector<float>& b);
 private:
  struct Obs { int64_t index, pts; double time; Box box; bool seen; CapturePtr cap /* none when it was only to be known */; std::vector<std::shared_ptr<MaskMap>> masks; IRect crop; /* once a window has used the frame */ };
  struct Scene {
    int id = 0, seq = 0, seenCount = 0, missed = 0, apart = 0, W = 0, H = 0; int64_t base = 0 /* frames already dropped from obs */, next = 0 /* first frame not in a window */; std::deque<Obs> obs; Box last; double body = 0, head = 0;
    std::shared_ptr<Chain> chain; int fadeIn = 0; ColorInfo color; int64_t total() const { return base + (int64_t)obs.size(); } Obs& at(int64_t i) { return obs[(size_t)(i - base)]; }
  };
  struct Past { FramePtr f; std::vector<Detection> found; bool skipped; };
  Backend& be_; TrackerOptions o_; std::function<void(std::shared_ptr<Window>)> emit_; std::vector<std::unique_ptr<Scene>> scenes_; std::deque<Past> past_; std::vector<float> sig_;
  int maxGap_, minSeen_, nextId_ = 1, lastW_ = 0, lastH_ = 0; int64_t first_ = -1, last_ = -1, blockBefore_ = INT64_MIN;
  void add(Scene& s, const Frame& f, const Box& b, bool seen, std::vector<std::shared_ptr<MaskMap>> m, bool front = false);
  void release(Scene& s, bool closing); void close(Scene& s, bool shot = false /* because the shot is over */); void closeAll();
  IRect cropFor(Scene& s, int64_t i); std::vector<std::shared_ptr<MaskMap>> masksFor(Scene& s, int64_t i);
};

/// 128x128 alpha for a patch: the mosaic itself plus a small safety margin and a soft edge, so untouched picture around it stays as it is.
std::vector<uint8_t> blendMask(const WindowFrame& f, int frameW, int frameH);

}  // namespace lp
