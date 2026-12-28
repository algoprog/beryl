// SPDX-License-Identifier: AGPL-3.0
// What tapes do to a picture besides noise: its brightness flickers, and the colours run to the side and lie beside what they belong to.
#pragma once
#include "backend.h"
#include <array>

namespace lp {

/// Evens out the brightness of pictures that follow each other. Fades and cuts stay what they are.
class Evener {
 public:
  using Out = std::function<bool(const FramePtr&)>;
  Evener(Backend& be, double fps) : be_(be), reach_(clampv((int)std::lround(0.12 * fps), 2, 8)) {}
  /// Takes pictures in the order they are shown, and gives them a few pictures later, with 10 bits. False when that did not work, or no more are wanted.
  bool push(const FramePtr& f, const Out& out);
  bool finish(const Out& out);
 private:
  struct Seen { FramePtr f; std::vector<float> light; /* of squares of 16 x 16 pixels, as logarithms. Below 0: too dark or too bright to say */ };
  bool make(size_t at, const Out& out);
  Backend& be_; const int reach_; std::deque<Seen> seen_; size_t next_ = 0;
};

/// Moves the colours to where they belong, and gives them the edges back that the brightness still has.
class Tints {
 public:
  /// The pictures come out with `bits`.
  Tints(Backend& be, int bits) : be_(be), bits_(bits) {}
  /// Null when it did not work.
  FramePtr make(const FramePtr& f);
  /// How far they are moved to the left and up, in pixels of the colours.
  double across() const { return x_; }
  double down() const { return y_; }
 private:
  static constexpr int kAcross = 5, kDown = 1;
  Backend& be_; const int bits_; int made_ = 0; bool known_ = false; double x_ = 0, y_ = 0; std::array<double, (2 * kAcross + 1) * (2 * kDown + 1)> fits_{};
  template <class T> void measure(const Pixels& s); template <class T> void draw(const Pixels& s, const Pixels& d);
};

}  // namespace lp
