// SPDX-License-Identifier: AGPL-3.0
// What the person has set for the picture of one video, for its copies: colours, the part that is seen, turned, mirrored, its shape. While
// watching, app/ui/tone.js and app/ui/render.js do the same.
#pragma once
#include "backend.h"
#include <array>

namespace lp {

struct Look {
  double gain = 1, power = 1, lift = 0; std::array<double, 9> mix{1, 0, 0, 0, 1, 0, 0, 0, 1}; // each of red, green and blue becomes gain * x^power + lift; then each row of `mix` makes one of all three
  int turn = 0; bool mirror = false;               // degrees clockwise on top of what the file says, and after that left and right changed over
  double left = 0, top = 0, width = 1, height = 1; // the part that is seen, of the picture as it is seen
  double shape = 0;                                // width by height of the whole picture as it is seen; 0: as in the file
  bool upright = false;                            // turned as the file says, too: for files that can not say it
  bool colours() const { return gain != 1 || power != 1 || lift != 0 || mix != Look().mix; }
  bool moves() const { return turn || mirror || upright || left > 0 || top > 0 || width < 1 || height < 1; }
  bool any() const { return colours() || moves() || shape > 0; }
  static Look of(const Json& j);
};

/// Makes the pictures of one video look that way.
class Looker {
 public:
  /// `w` and `h`: of its pictures as they are stored; `rotation`: how the file says they are to be turned.
  Looker(Backend& be, const Look& l, int w, int h, int rotation);
  int width = 0, height = 0; // of the pictures that come out
  /// They come out as they are seen, so the file must not turn them again.
  bool turned() const { return l_.moves(); }
  /// Width by height of one of their pixels, from that of the file's.
  double pixel(double sar) const;
  /// Null when it did not work.
  FramePtr make(const FramePtr& f);
  /// From a place in a finished picture to the one in the file's, and where a part of the file's is in the finished one.
  void back(double u, double v, double& x, double& y) const;
  Box where(const Box& b) const;
 private:
  Backend& be_; Look l_; int w_, h_, q_ = 0 /* quarter turns */, x_ = 0, y_ = 0; std::vector<float> curve_;
  void place(const Frame& from, const Pixels& s, const Pixels& d); void colour(const Frame& f, const Pixels& s, const Pixels& d);
};

}  // namespace lp
