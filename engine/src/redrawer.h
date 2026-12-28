// SPDX-License-Identifier: AGPL-3.0
// Pictures drawn again with FlashVSR+, larger and with their details. A program of its own does it (redraw/redraw.cpp), only on Macs with Apple's chips.
#pragma once
#include "backend.h"

namespace lp {

struct RedrawOptions {
  std::string model; int width = 0, height = 0; // of the finished pictures
  int64_t first = 0; int warm = 0;              // to go on in the middle: which 16 pictures of the whole come first, and how many times 16 are only there to be seen
};

class Redrawer {
 public:
  /// Finished pictures in order, on a thread of its own, each with the number and the times of the one it was made from. False: no more are wanted.
  using Out = std::function<bool(const FramePtr&)>;
  Redrawer(Backend& be, RedrawOptions o, Out out) : be_(be), o_(std::move(o)), out_(std::move(out)) {}
  ~Redrawer() { stop(); }
  /// Why this computer has none; empty when it does.
  static std::string without();
  /// Takes pictures in the order they are shown, 4:2:0 as Backend::composite makes them. Waits while enough is under way. False when it has stopped.
  bool push(const FramePtr& f);
  /// After the last one: waits until all have come back.
  bool finish(std::string& err);
  /// From any thread: it ends at once.
  void end();
  /// From any thread: whether it lets others have the graphics chip for now.
  void rest(bool on);
  void stop();
  /// What went wrong, when push() was false.
  std::string why();
 private:
  struct Shown { int64_t index, pts, lasts; double time; };
  Backend& be_; RedrawOptions o_; Out out_; std::thread reader_, listener_; std::mutex m_; std::deque<Shown> line_; FramePtr like_; std::string said_; int64_t given_ = 0, got_ = 0; int pid_ = 0, in_ = -1, back_ = -1, told_ = -1, status_ = 0; bool resting_ = false, unwanted_ = false; // from line_ on guarded by m_
  bool start(const FramePtr& like); void read(); void reap();
};

}  // namespace lp
