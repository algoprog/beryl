// SPDX-License-Identifier: AGPL-3.0
// Super-resolution and 60 pictures a second, for watching and converting alike. This part is the same on every platform: it
// decides which pictures are wanted, has several made at once and hands them on in order. The backend's PictureMaker makes them.
#pragma once
#include "backend.h"

namespace lp {

/// What the person switched on.
struct Extras { bool upscale = false, smooth = false; int maxWidth = 0, maxHeight = 0; /* the screen; 0: no limit */ double most = 4; /* times as large as the video, at most */ bool fit = false; /* for a video larger than the screen: only as many pixels as can be seen */ };

/// What that means for one video. Extras that would change nothing are off: a picture as large as the screen, a video with 50 pictures a second.
struct Target {
  static constexpr int kClock = 60000; // finished pictures of a smooth video are timed in 60000ths of a second, in which both 60 and 59.94 a second come out even
  int width = 0, height = 0; bool upscale = false, smooth = false; int step = 1000; /* between two pictures of a smooth video */
  bool any() const { return upscale || smooth; }
};
Target targetFor(const Extras& x, int width, int height, double fps, int rotation = 0);

class Enhancer {
 public:
  /// Finished pictures in order, on a thread of the enhancer, with their time: in 1/kClock seconds when smooth, else as in the file. False: no more are wanted.
  using Out = std::function<bool(const FramePtr&, int64_t pts)>;
  Enhancer(Backend& be, const Target& t, double fps, Out out) : be_(be), t_(t), fps_(fps), out_(std::move(out)) {}
  ~Enhancer() { stop(); }
  bool start(std::string& err);
  /// Before the first picture, when a smooth video goes on in the middle: when its next picture is shown, so that all of them stay evenly apart.
  void goOn(int64_t next) { next_ = next; }
  /// Takes restored pictures in the order they are shown; waits while enough is under way. False when it has stopped.
  bool push(const FramePtr& f);
  /// After the last picture: waits until everything went out. False when something failed. `until`: from when on that one is no longer shown (seconds, 0: not known).
  bool finish(double until = 0);
  void stop();
 private:
  struct Slot { FramePtr f; int64_t pts = 0; bool done = false; };
  struct Source { int64_t n = 0; FramePtr f; EnhancedPtr e; };
  struct Gap { std::shared_ptr<Source> a, b; std::vector<std::pair<std::shared_ptr<Slot>, float>> wants; }; // the pictures from `a` up to `b` (null: `a` alone)
  Backend& be_; Target t_; double fps_; Out out_; std::unique_ptr<PictureMaker> maker_; std::vector<std::thread> threads_;
  std::mutex m_; std::condition_variable work_, room_, front_; std::multimap<int64_t, std::function<void()>> jobs_; std::deque<std::shared_ptr<Slot>> line_; std::vector<std::shared_ptr<Gap>> gaps_; /* waiting for a picture to be prepared */ std::shared_ptr<Source> last_; int64_t count_ = 0, next_ = INT64_MIN; int raw_ = 0; bool stop_ = false, ended_ = false, failed_ = false;
  void add(int64_t order, std::function<void()> f) { jobs_.emplace(order, std::move(f)); work_.notify_one(); }
  void want(Gap& g, int64_t pts, float t) { auto s = std::make_shared<Slot>(); s->pts = pts; line_.push_back(s); g.wants.push_back({s, t}); }
  void between(const std::shared_ptr<Source>& a, const std::shared_ptr<Source>& b, double until = 0); void launch(const std::shared_ptr<Gap>& g); void fill(const std::vector<std::shared_ptr<Slot>>& s, const FramePtr& f); void deliver();
};

}  // namespace lp
