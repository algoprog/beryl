// SPDX-License-Identifier: AGPL-3.0
// Old videos and small files: takes away noise, blocks and what tapes do to a picture. Each picture is compared with those before and after
// it, moved to where they show the same thing. What they agree on is the picture, the rest is noise. What is left of that goes by small
// waves: those that are no larger than the noise are taken out. All of it is done by the processor, alike on every computer.
#pragma once
#include "backend.h"
#include <array>

namespace lp {

/// What the person switched on for a video.
struct Cleaning {
  double noise = 0;   // 0: it stays, 1: as much is taken away as there is, 1.5: that and more
  double blocks = 0;  // the same for the traces of coarse storing
  bool any() const { return noise > 0 || blocks > 0; }
  static Cleaning of(const Json& j);
};

class Cleaner {
 public:
  /// Takes clean pictures in the order they are shown, with all that `f` had. False: no more are wanted.
  using Out = std::function<bool(const FramePtr& f)>;
  /// For pictures of `w` x `h` (4:2:0), that come out with `bits`. `time`: how long one may take, in seconds; 0: as long as it needs.
  Cleaner(Backend& be, const Cleaning& c, int w, int h, int bits, double time = 0);
  ~Cleaner();
  /// The next picture. `coarse`: how large the errors are that storing it brought, in steps of 8 bits (Frame::coarse). False when it did not work, or no more are wanted.
  bool push(const FramePtr& f, double coarse, const Out& out);
  /// After the last one: gives those that are still missing.
  bool finish(const Out& out);
  /// The noise that was found, in steps of 8 bits.
  double noise() const { return sigma_[kBins]; }
 private:
  static constexpr int kEdge = 32, kMost = 5, kBins = 8, kFar = 3; // pixels around a picture; sizes of it; steps of brightness; pictures to either side
  struct Plane { int w = 0, h = 0, s = 0, unit = 1; std::vector<uint8_t> v; const uint8_t* at(int x, int y) const { return v.data() + (size_t)(y + kEdge) * s + (ptrdiff_t)(x + kEdge) * unit; } uint8_t* at(int x, int y) { return const_cast<uint8_t*>(std::as_const(*this).at(x, y)); } void size(int w, int h, int unit); };
  struct Seen { FramePtr f; double coarse = 0; std::array<Plane, kMost> grey; /* halved again and again */ Plane fine, colours; /* with all their bits, when those are more than 8 */ };
  struct Way { int w = 0, h = 0; std::vector<int16_t> x, y; }; // where each block of a picture is in another one, in its pixels
  struct Other { std::vector<uint8_t> y, c; std::vector<float> e, ec; std::vector<uint8_t> k; std::array<Way, kMost> way; }; // another picture, moved to where this one shows the same; how far off it is in each cell of 4 x 4, and how much it counts there
  template <class T> bool see(Seen& s); void find(const Seen& a, const Seen& b, Other& o); template <class T> void fetch(const Seen& a, const Seen& b, Other& o, int row);
  void guess(const Seen& a, size_t n); void weigh(const Seen& a, Other& o, int row); template <class T> void mix(const Seen& a, size_t n, int row); void put(const Pixels& d); bool make(size_t at, const Out& out);
  Backend& be_; Cleaning c_; const int w_, h_, bw_, bh_, bits_; const double time_; bool deep_ = false; int levels_ = 4, reach_, step_ = 4; double took_ = 0; int made_ = 0;
  std::deque<std::unique_ptr<Seen>> seen_; std::vector<std::unique_ptr<Seen>> spare_; std::vector<Other> others_; size_t next_ = 0;
  std::array<double, kBins + 1> sigma_{}, all_{}; double tint_ = 0, tintAll_ = 0; bool known_ = false; /* noise by brightness (the last: all of it), and in the colours; with what coarse storing adds */ std::array<float, 256> by_{};
  std::vector<uint16_t> grey_, colours_; std::vector<float> left_; // the mixed picture, 256 to a step of 8 bits, and how much of the noise is left in each cell
};

}  // namespace lp
