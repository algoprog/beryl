// SPDX-License-Identifier: AGPL-3.0
// Recordings from TV and camcorders hold two halves in every picture, its even lines and its odd ones, taken a moment apart. Shown as
// they are, whatever moves has stripes like a comb. Here every half becomes a picture of its own: the stripes are gone, and movement is
// as smooth as it was filmed.
#pragma once
#include "media.h"

namespace lp {

/// Whether a file says that its pictures hold two halves.
bool inHalves(const AVStream* s);

class Halves {
 public:
  explicit Halves(Fields how) : how_(how) {}
  ~Halves() { clear(); av_frame_free(&made_); }
  /// A picture, when it is shown and for how long, both in halves of the unit that goes in. It is only there during the call.
  using Out = std::function<void(const AVFrame*, int64_t at, int64_t lasts)>;
  /// Takes the next picture of the video, or null after the last one, and gives those that can be made by now. `lasts`: as long as pictures usually do.
  void push(const AVFrame* f, int64_t pts, int64_t lasts, const Out& out);
  /// Before a jump.
  void clear();
 private:
  struct Whole { AVFrame* f = nullptr; int64_t pts = 0; };
  Fields how_; Whole prev_, cur_, next_; AVFrame* made_ = nullptr; double order_ = 0; /* above 0: the even lines come first, as far as it shows */
  void make(int64_t lasts, const Out& out); bool half(const AVFrame* a, const AVFrame* b, const AVFrame* c, bool even, bool first); void look();
};

}  // namespace lp
