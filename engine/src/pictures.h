// SPDX-License-Identifier: AGPL-3.0
// The pictures of a video one after the other, as they go into a copy of it: restored, and looking the way the person set them.
#pragma once
#include "look.h"
#include "pipeline.h"

namespace lp {

struct PictureOptions {
  std::string input; double start = 0, end = 0;                          // seconds from the beginning; end 0: everything
  int detectors = 2, stride = 1; bool restore = true; Fields fields = Fields::Marked;
  Look look; bool upright = false;                                       // also turned as only the file says: for what can not say it
  double ahead = 1e12;                                                   // seconds that the restoring may run ahead: less for what takes long, because its patches are kept
};

/// What stops the making of something, from any thread.
struct Hold {
  std::mutex m; std::condition_variable cv; std::atomic<bool> cancel{false}, paused{false}, bad{false}; /* something else went wrong */
  void set(std::atomic<bool>& what, bool on = true) { { std::lock_guard<std::mutex> l(m); what = on; } cv.notify_all(); }
};

class Pictures {
 public:
  Reader rd; std::string err; std::unique_ptr<Looker> look; double base = 0, from = -1, to = 0; /* where the file, the first picture and what comes after the last one begin, as the file counts */ bool over = false; // it ended there, and not because the file did
  Pictures(Backend& be, RestorePool& pool, const PictureOptions& o, Hold& h) : be_(be), pool_(pool), o_(o), h_(h) {}
  ~Pictures() { if (pipe_) { pipe_->cancel(); pipe_->join(); } }
  /// `early`: the other tracks are read from so many seconds before. `at`: another place to begin at, as the file counts.
  bool open(double early = 0, double at = NAN);
  /// The next one, as it is in the file, once all that is restored in it is there. Null at the end, when it is stopped, or with `err`.
  FramePtr next();
  /// The one that came last, finished. Null, with `err`, when that did not work.
  FramePtr finish(const FramePtr& f, int bits);
  int scenes() const { return pipe_ ? (int)pipe_->stats.scenes : 0; }
 private:
  Backend& be_; RestorePool& pool_; const PictureOptions& o_; Hold& h_; std::unique_ptr<Pipeline> pipe_; std::map<int64_t, std::vector<PatchPtr>> patches_; int64_t ready_ = 0, seen_ = 0; std::string error_; std::vector<PatchPtr> now_; // the first three guarded by h_.m
};

}  // namespace lp
