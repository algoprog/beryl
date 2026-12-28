// SPDX-License-Identifier: AGPL-3.0
// A fragmented MP4 made while it plays. Two uses: the same video and sound for files the app's own player cannot open, and
// finished video, that is restored, cleaned, enlarged and at 60 pictures a second, as far as each is switched on.
#pragma once
#include "exporter.h"

namespace lp {

struct StreamOptions {
  double ahead = 30;                                    // stays at most this many seconds in front of the playhead
  bool finished = false, restore = false; Cleaning cleaning; Extras extras; // finished: every picture goes through here instead of being shown by the player with patches on top
  double reach = 0; int reserve = 0, stride = 1;        // how much may be restored ahead of time, as in PipelineOptions
  int audio = -1; double delay = 0;                     // which sound track (-1: the best one), and seconds it comes later than in the file
  bool sound = true, exact = false;                     // exact: with the first picture at or after the given time, not the one on screen then
  Fields fields = Fields::Keep;                         // what happens with the two halves in pictures of old recordings
  bool hevc = true;                                     // the player understands HEVC, also with 10 bits; everyone understands H.264
};

class MediaStream {
 public:
  using Out = std::function<bool(const uint8_t*, size_t)>;
  MediaStream(Backend& be, RestorePool& pool, Out data, std::function<void(const Json&)> info) : be_(be), pool_(pool), data_(std::move(data)), info_(std::move(info)) {}
  ~MediaStream() { stop(); }
  /// Starts at the key picture before `t` (container seconds), or exactly there when finished.
  void start(const std::string& path, double t, const StreamOptions& o);
  void setPlayhead(double t) { { std::lock_guard<std::mutex> l(m_); playhead_ = t; } cv_.notify_all(); }
  void cancel() { { std::lock_guard<std::mutex> l(m_); stop_ = true; } cv_.notify_all(); }
  void stop() { cancel(); if (th_.joinable()) th_.join(); }
 private:
  Backend& be_; RestorePool& pool_; Out data_; std::function<void(const Json&)> info_; std::thread th_; std::mutex m_; std::condition_variable cv_; std::atomic<double> playhead_{0}, at_{0} /* read up to here */; std::atomic<bool> stop_{false}; StreamOptions o_;
  std::map<int64_t, std::vector<PatchPtr>> patches_; /* by time stamp */ double ready_ = -1e18; std::string error_; // guarded by m_
  bool run(const std::string& path, double t, std::string& err);
};

}  // namespace lp
