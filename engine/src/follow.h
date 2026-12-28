// SPDX-License-Identifier: AGPL-3.0
// Where the parts of a picture are in another one of the same video, to an eighth of a pixel, and what is there. For cleaning (clean.h) and for
// drawing fine lines (finer.h). The processor does it, in blocks of 8 x 8 pixels.
#pragma once
#include "backend.h"
#include <array>
#include <utility>

namespace lp {

/// More of them than hands(), because this is far more work than anything else the processor does here.
Hands& many();
/// As long as there is one, the thread that made it has `n` hands of its own instead, and does not wait until another one needs them no more.
struct OwnHands { explicit OwnHands(int n); ~OwnHands(); Hands h; };

class Follower {
 public:
  static constexpr int kEdge = 32, kMost = 5; // pixels around a picture; sizes of it
  struct Plane { int w = 0, h = 0, s = 0, unit = 1; std::vector<uint8_t> v; const uint8_t* at(int x, int y) const { return v.data() + (size_t)(y + kEdge) * s + (ptrdiff_t)(x + kEdge) * unit; } uint8_t* at(int x, int y) { return const_cast<uint8_t*>(std::as_const(*this).at(x, y)); } void size(int w, int h, int unit); };
  struct Seen { FramePtr f; std::array<Plane, kMost> grey; /* halved again and again */ Plane fine, colours; /* with all their bits, when those are more than 8 */ };
  struct Way { int w = 0, h = 0; std::vector<int16_t> x, y; }; // where each block of a picture is in another one, in its pixels
  struct Other { std::vector<uint8_t> y, c; std::vector<float> e, ec; std::vector<uint8_t> k; std::array<Way, kMost> way; std::vector<int16_t> vx, vy; /* the same in full size, in 8ths */ }; // another picture, moved to where this one shows the same; how far off it is in each cell of 4 x 4, and how much it counts there
  /// For pictures of `w` x `h` (4:2:0).
  Follower(int w, int h);
 protected:
  const int w_, h_, bw_, bh_, levels_; double noise_ = 4; // how much two pictures of the same differ, in steps of 8 bits
  template <class T> void see(const Pixels& p, Seen& s) const; void ready(Other& o, bool deep) const; void find(const Seen& a, const Seen& b, Other& o) const; template <class T> void fetch(const Seen& a, const Seen& b, Other& o, int row) const;
  /// For one row of blocks: what lies in `y` and `c` (numbers of 10 bits), which belong to the picture that `o` came from.
  void bring(const Plane& y, const Plane& c, const Other& o, int row, uint16_t* to, uint16_t* colours) const;
  /// Repeats the edges of a plane of 16 bits all around it. `each`: how many numbers belong to one place.
  static void around(Plane& p, int each);
};

}  // namespace lp
