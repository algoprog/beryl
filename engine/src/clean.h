// SPDX-License-Identifier: AGPL-3.0
// Old videos and small files: takes away noise, blocks and what tapes do to a picture. Each picture is compared with those before and after
// it, moved to where they show the same thing. What they agree on is the picture, the rest is noise. What is left of that goes by small
// waves: those that are no larger than the noise are taken out. All of it is done by the processor, alike on every computer.
#pragma once
#include "eight.h"
#include "finer.h"
#include "tape.h"

namespace lp {

/// What the person switched on for a video.
struct Cleaning {
  double noise = 0;   // 0: it stays, 1: as much is taken away as there is, 1.5: that and more
  double blocks = 0;  // the same for the traces of coarse storing
  bool fine = false;  // fine lines are drawn again (finer.h)
  bool tape = false;  // what tapes do besides (tape.h)
  bool any() const { return noise > 0 || blocks > 0 || fine || tape; }
  static Cleaning of(const Json& j);
  /// Whether this computer does it for pictures of this size while they are watched.
  static bool keepsUp(int width, int height, double rate);
};

/// 8 bits hold fewer steps than a clean picture has. These numbers, in 256ths, are added before rounding: they keep steps from being seen in skies and dark walls.
constexpr uint8_t kGrain[8][8] = {{0, 128, 32, 160, 8, 136, 40, 168}, {192, 64, 224, 96, 200, 72, 232, 104}, {48, 176, 16, 144, 56, 184, 24, 152}, {240, 112, 208, 80, 248, 120, 216, 88}, {12, 140, 44, 172, 4, 132, 36, 164}, {204, 76, 236, 108, 196, 68, 228, 100}, {60, 188, 28, 156, 52, 180, 20, 148}, {252, 124, 220, 92, 244, 116, 212, 84}};

/// Noise and blocks.
class Cleaner : Follower {
 public:
  /// Takes clean pictures in the order they are shown, with all that `f` had. False: no more are wanted.
  using Out = std::function<bool(const FramePtr& f)>;
  /// For pictures of `w` x `h` (4:2:0), that come out with `bits`. `time`: how long one may take, in seconds; 0: as long as it needs.
  Cleaner(Backend& be, const Cleaning& c, int w, int h, int bits, double time = 0);
  ~Cleaner();
  /// The next picture. False when it did not work, or no more are wanted.
  bool push(const FramePtr& f, const Out& out);
  /// After the last one: gives those that are still missing.
  bool finish(const Out& out);
  /// How long one may take from now on, where there is a limit at all.
  void within(double time) { if (time_ > 0) time_ = time; }
  /// The noise that was found, in steps of 8 bits.
  double noise() const { return sigma_[kBins]; }
  /// For a picture that has no neighbours: in what steps its waves were stored, 8 x 8 for the brightness and as many for the colours, from the longest to the shortest, line by line. That says better how large their errors are than Frame::coarse.
  void stored(const std::vector<float>& steps) { steps_ = steps; }
 private:
  static constexpr int kBins = 8, kFar = 3; // steps of brightness; pictures to either side
  void guess(const Seen& a, size_t n); void alone(const Seen& a); void weigh(const Seen& a, Other& o, int row); template <class T> void mix(const Seen& a, size_t n, int row); void put(const Pixels& d, bool alone); bool make(size_t at, const Out& out);
  Backend& be_; Cleaning c_; const int bits_; double time_; bool deep_ = false; int reach_, step_ = 4; double took_ = 0; int made_ = 0;
  std::deque<std::unique_ptr<Seen>> seen_; std::vector<std::unique_ptr<Seen>> spare_; std::vector<Other> others_; size_t next_ = 0;
  std::array<double, kBins + 1> sigma_{}, all_{}; double tint_ = 0, tintAll_ = 0; bool known_ = false; /* noise by brightness (the last: all of it), and in the colours; with what coarse storing adds */ std::array<float, 256> by_{};
  std::vector<uint16_t> grey_, colours_; std::vector<float> left_; // the mixed picture, 256 to a step of 8 bits, and how much of the noise is left in each cell
  std::vector<float> steps_; std::vector<Num> limits_[2]; // where a picture has no neighbours: up to what size its waves are taken out, for each shade and for the colours
};

/// Does the second half of the work in a thread of its own, so that two pictures are worked on at the same time. What comes out is given to whoever brings the next one.
class Beside {
 public:
  using Out = Cleaner::Out;
  /// `each`: the work for a picture. `rest`: what is left to do after the last one. The other thread calls both.
  Beside(std::function<bool(const FramePtr&, const Out&)> each, std::function<bool(const Out&)> rest) : each_(std::move(each)), rest_(std::move(rest)), th_([this] { work(); }) {}
  ~Beside();
  /// As in Cleaner. Nothing more can be brought after finish().
  bool push(const FramePtr& f, const Out& out);
  bool finish(const Out& out);
 private:
  static constexpr size_t kMost = 3; // so many wait
  bool give(std::unique_lock<std::mutex>& l, const Out& out); void work();
  const std::function<bool(const FramePtr&, const Out&)> each_; const std::function<bool(const Out&)> rest_; std::mutex m_; std::condition_variable cv_; std::deque<FramePtr> todo_, done_; bool last_ = false, over_ = false, bad_ = false, stop_ = false; std::thread th_;
};

/// All that was switched on, one after the other, for the pictures of one video.
class Refresher {
 public:
  using Out = Cleaner::Out;
  /// `rate`: pictures a second. `live`: they are watched while this is done, so it has to keep up. `others`: other networks need the chip then, too.
  Refresher(Backend& be, const Cleaning& c, int bits, double rate, bool live, bool others = false) : be_(be), c_(c), bits_(bits), rate_(rate), live_(live), others_(others) {}
  ~Refresher();
  /// As in Cleaner. The first pictures come out only when some more have gone in.
  bool push(const FramePtr& f, const Out& out);
  bool finish(const Out& out);
  /// Why no fine lines are drawn although they were to be. More of the blocks goes away instead.
  const std::string& without() const { return without_; }
 private:
  std::string without_; double took_[4] = {}, lately_[4] = {}; int64_t many_ = 0; /* seconds for each step: all of them, and for one picture; pictures */ Backend& be_; Cleaning c_; const int bits_; const double rate_; const bool live_, others_; int w_ = 0, h_ = 0, in_ = 0; std::unique_ptr<Evener> even_; std::unique_ptr<Cleaner> clean_; std::unique_ptr<Finer> fine_; std::unique_ptr<Tints> tints_;
  std::unique_ptr<Beside> second_; // for fine lines and the colours of tapes, when there is something to do before
  template <class F> bool timed(int which, const F& step, const Out& next); bool clean(const FramePtr& f, const Out& out); bool after(const FramePtr& f, const Out& out); bool rest(const Out& out); bool fine(const FramePtr& f, const Out& out); bool last(const FramePtr& f, const Out& out);
};

}  // namespace lp
