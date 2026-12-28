// SPDX-License-Identifier: AGPL-3.0
// Decode -> detect -> track -> restore, running ahead of the player or the exporter and delivering patches as they are ready.
#pragma once
#include "media.h"
#include "tracker.h"

namespace lp {

/// Threads that restore windows for everyone: what is being watched goes before what is being converted.
class RestorePool {
 public:
  RestorePool(Backend& be, int lanes);
  ~RestorePool();
  void add(int priority, std::function<void()> job);
 private:
  struct Job { int priority; int64_t order; std::function<void()> run; };
  std::mutex m_; std::condition_variable cv_; std::vector<Job> jobs_; int64_t order_ = 0; bool stop_ = false; std::vector<std::thread> threads_;
};

struct PipelineOptions {
  double start = -1, end = 0;   // seconds in container time; start < 0: from the beginning, end 0: to the end
  bool live = true;             // watching: start fast and stay in front of the playhead; converting: long windows
  double ahead = 20;            // always work this many seconds in front of the playhead,
  double reach = 0; int reserve = 0; // and go on, up to `reach` seconds, until `reserve` patches are ready: parts without mosaics cost none, so the next ones get a head start
  int detectors = 2, stride = 1; bool enabled = true, restore = true; // `restore` off: mosaics are only looked for
  Fields fields = Fields::Keep; // the same as where the pictures are shown from, or the patches would not find them
  bool coarse = false; // and so is this: the same decoder gives the same pictures
  std::function<bool()> busy;   // while others need the chips more: only the `ahead` seconds
  std::function<bool()> stopped; // for video from a browser: do not wait for it any longer
};
struct PipelineEvents {
  std::function<void(const PatchPtr&)> patch;                                       // any thread
  std::function<void(int64_t index, double time, bool done, bool rested)> ready;    // always the same thread: all patches of frames before `index` are out; rested: until a moment ago enough was ready
  std::function<void(const std::string&)> error;
  std::function<void(int64_t index, const Mosaic&)> stays;                          // one that is not restored; before `ready` says that its picture is
};

class Pipeline {
 public:
  Pipeline(Backend& be, RestorePool& pool, PipelineOptions o, PipelineEvents ev) : be_(be), pool_(pool), o_(o), ev_(std::move(ev)) {}
  ~Pipeline() { cancel(); join(); }
  bool start(const std::string& path, std::string& err);
  /// Where the player is (seconds) or what the exporter has written; frees the pipeline to run on.
  void setPlayhead(double t) { { std::lock_guard<std::mutex> l(m_); playhead_ = t; } cv_.notify_all(); }
  void cancel();
  void join();
  struct Stats { std::atomic<int64_t> decoded{0}, detected{0}, restored{0}, windows{0}, scenes{0}; } stats;
 private:
  struct Item { int64_t seq; FramePtr f; };
  Backend& be_; RestorePool& pool_; PipelineOptions o_; PipelineEvents ev_; Reader reader_; std::unique_ptr<Tracker> tracker_;
  std::atomic<bool> cancel_{false}; std::atomic<int64_t> hold_{INT64_MAX}; /* looking for mosaics further on only slows down the first picture */ std::mutex m_, trackM_; std::condition_variable cv_, told_; double playhead_ = 0; Queue<Item> detectQ_{8}; std::vector<std::thread> threads_;
  std::map<int64_t, std::pair<FramePtr, Analysis>> waiting_; int64_t nextSeq_ = 0; int detecting_ = 0; // guarded by trackM_
  struct Flight { std::shared_ptr<Window> w; int done = 0; }; std::map<int64_t, Flight> flights_; int64_t flightId_ = 0, settled_ = 0, reported_ = -1; std::vector<double> times_; int pending_ = 0, jobs_ = 0; bool news_ = false; double rested_ = -1e9; std::map<int64_t, int> made_; /* patches finished, by second */ // guarded by m_
  int inFront() const { int n = pending_; for (auto it = made_.lower_bound((int64_t)playhead_); it != made_.end(); ++it) n += it->second; return n; } // patches from the playhead on, finished or under way
  void decodeLoop(); void detectLoop(); void emit(std::shared_ptr<Window> w); void run(int64_t id, const std::shared_ptr<Window>& w); void report(); void reportLoop();
};

}  // namespace lp
