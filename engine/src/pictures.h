// SPDX-License-Identifier: AGPL-3.0
// The pictures of a video one after the other, as they go into a copy of it: restored, cleaned, and looking the way the person set them.
#pragma once
#include "clean.h"
#include "pipeline.h"
#include "stays.h"

namespace lp {

struct PictureOptions {
  std::string input; double start = 0, end = 0;                          // seconds from the beginning; end 0: everything
  int detectors = 2, stride = 1; bool restore = true; Fields fields = Fields::Marked;
  Cleaning cleaning; int bits = 0;                                       // what is taken away of noise and the like; so many bits come out of that (0: as many as before)
  Look look; bool upright = false;                                       // also turned as only the file says: for what can not say it
  bool redrawn = false;                                                  // drawn again after that, by a network that would put something in the place of every mosaic: see stays()
  double ahead = 1e12;                                                   // seconds that the restoring may run ahead: less for what takes long, because its patches are kept
  bool live = false; double reach = 0; int reserve = 0; std::function<bool()> busy; // for what is watched while it is made: as in PipelineOptions
};

/// What stops the making of something, from any thread.
struct Hold {
  std::mutex m; std::condition_variable cv; std::atomic<bool> cancel{false}, paused{false}, bad{false}; /* something else went wrong */
  void set(std::atomic<bool>& what, bool on = true) { { std::lock_guard<std::mutex> l(m); what = on; } cv.notify_all(); }
};

class Pictures {
 public:
  Reader rd; std::string err; std::unique_ptr<Looker> look; double base = 0, from = -1, to = 0; /* where the file, the first picture and what comes after the last one begin, as the file counts */ bool over = false; // it ended there, and not because the file did
  Pictures(Backend& be, RestorePool& pool, const PictureOptions& o, Hold& h) : bits(o.bits), be_(be), pool_(pool), o_(o), h_(h) {}
  ~Pictures() { if (pipe_) { pipe_->cancel(); pipe_->join(); } }
  /// `early`: the other tracks are read from so many seconds before. `at`: another place to begin at, as the file counts.
  bool open(double early = 0, double at = NAN);
  int bits = 0;                                                          // as in the options. Can be changed before the first picture
  bool others = false;                                                   // what is done with the pictures afterwards needs networks, too. To be said before the first picture
  /// The next one, as it is in the file, once all that is restored in it is there. When something is cleaned, that is done with it already, and what is restored
  /// is in it. Null at the end, when it is stopped, or with `err`.
  FramePtr next();
  /// The one that came last, finished. Null, with `err`, when that did not work.
  FramePtr finish(const FramePtr& f, int bits);
  /// What has to stay as it is in `c`, which finish() has just made. False, with `err`, when that did not work.
  bool stays(const Frame& c, std::vector<Stay>& s) { if (lp::stays(be_, *look, c, left_, rd.decoder()->width, rd.decoder()->height, s)) return true; err = "A picture could not be read."; return false; }
  int scenes() const { return pipe_ ? (int)pipe_->stats.scenes : 0; }
 private:
  Backend& be_; RestorePool& pool_; const PictureOptions& o_; Hold& h_; std::unique_ptr<Pipeline> pipe_; std::map<int64_t, std::vector<PatchPtr>> patches_; std::map<int64_t, std::vector<Mosaic>> stays_; int64_t ready_ = 0; std::string error_; /* up to here guarded by h_.m */ int64_t seen_ = 0; std::vector<PatchPtr> now_; std::vector<Mosaic> left_;
  std::unique_ptr<Refresher> fresh_; std::deque<FramePtr> line_; std::map<int64_t, std::vector<Mosaic>> kept_; bool ended_ = false; // cleaned ones that wait for their turn, and what has to stay in them
  FramePtr raw();
};

}  // namespace lp
