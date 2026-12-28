// SPDX-License-Identifier: AGPL-3.0
// What an ordinary screen can show of pictures that were made for others: less light, fewer colours, and stored the way every TV expects it.
#pragma once
#include "backend.h"

namespace lp {

/// How the light and the colours of a video are meant, and what becomes of them on an ordinary screen.
struct Light {
  bool pq = false, hlg = false, wide = false; // the two ways to store a high dynamic range; the wide colours of BT.2020
  /// `transfer` and `primaries`: FFmpeg's numbers for them.
  static Light of(int transfer, int primaries);
  bool high() const { return pq || hlg; }
  /// How much light a number from 0 to 1 stands for. 1 is the white of a page.
  double from(double e) const;
  /// Red, green and blue as light, brought down to the usual colours and to what is brightest on such a screen.
  void tame(float& r, float& g, float& b) const;
};

/// Makes pictures the way every TV expects them: 8 bits, BT.709, without the ends of the range. From a table, as it is the same for every pixel.
class Ordinary {
 public:
  /// For pictures that are stored like `c`.
  Ordinary(Backend& be, const ColorInfo& c, const Light& l);
  /// Whether there is something to do. Otherwise they are fine once they have 8 bits.
  bool any() const { return !table_.empty(); }
  /// Null when it did not work.
  FramePtr make(const FramePtr& f);
 private:
  Backend& be_; std::vector<uint16_t> table_; // for 33 steps of red's colour, 33 of blue's and 65 of the brightness: the finished three, 128 for each step of 8 bits
};

}  // namespace lp
