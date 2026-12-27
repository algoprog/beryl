// SPDX-License-Identifier: AGPL-3.0
// What the person has set for the sound of one video, for its copies: an equaliser, clearer voices, and louder than the file. While watching,
// app/ui/sound-worklet.js does the same, line by line.
#pragma once
#include "util.h"

namespace lp {

struct SoundLook {
  enum Kind { LowShelf, Peak, HighShelf, HighPass }; struct Band { Kind kind; double hz, q, db; };
  double gain = 1; bool voices = false; std::vector<Band> bands;
  int track = -1; double delay = 0; // the track that is heard (its number in the file; -1: the usual one), and seconds the sound comes later
  bool shapes() const { return gain != 1 || voices || !bands.empty(); }
  static SoundLook of(const Json& j);
};

/// One step of an equaliser, after the formulas of Robert Bristow-Johnson's "Audio EQ Cookbook".
struct Biquad { double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0; void set(const SoundLook::Band& b, double rate); double run(double x) { const double y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; } };

class SoundShaper {
 public:
  /// `centre`: which channel has the voices, or -1.
  SoundShaper(const SoundLook& l, int channels, int centre, double rate);
  /// Changes the samples of all channels in place. They come out held() samples later.
  void run(std::vector<std::vector<float>>& v, size_t from, size_t n);
  int held() const { return ahead_; }
 private:
  int channels_, centre_; bool voices_; double gain_, back_; std::vector<std::vector<Biquad>> bands_; std::vector<Biquad> voice_; // of each channel; of the voices
  int ahead_; std::vector<std::vector<float>> wait_; std::vector<double> ease_; std::deque<std::pair<int64_t, double>> low_; int64_t n_ = 0; double now_ = 1, sum_; // so that peaks are turned down before they come
};

}  // namespace lp
