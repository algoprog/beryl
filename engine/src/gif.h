// SPDX-License-Identifier: AGPL-3.0
// A part of a video as a moving picture (GIF): small and without sound, with the 255 colours that suit all of it best.
#pragma once
#include "backend.h"

struct SwsContext;

namespace lp {

class Gif {
 public:
  static constexpr double kMost = 15.5; // pictures a second: of 30 every second one, of 24 too
  /// Pictures of `width` by `height` will come. `pixel`: width by height of one of their pixels. `most`: how long its longer side may be.
  Gif(int width, int height, double pixel, int most);
  ~Gif();
  int width = 0, height = 0;
  /// The next picture, `time` seconds from the beginning. `transfer` and `primaries`: FFmpeg's numbers for how its light and colours are meant.
  bool add(const Pixels& p, const ColorInfo& c, int transfer, int primaries, double time);
  /// Finds the colours and writes the file. `end`: when its last picture goes, in seconds from the beginning.
  bool write(const std::string& path, double end, const std::function<void(double done)>& progress, const std::atomic<bool>& stop, std::string& err);
 private:
  struct Picture { std::vector<uint8_t> rgb; double time; }; std::vector<Picture> all_; SwsContext* sws_ = nullptr;
};

}  // namespace lp
