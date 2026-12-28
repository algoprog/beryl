// SPDX-License-Identifier: AGPL-3.0
// Small files have lost their fine lines. A network that was made for that draws them again (engine/models/convert_finer.py). It takes longer for a
// picture than there is while watching, so it sees only some of them, and what it changes in those moves along to the ones in between.
#pragma once
#include "follow.h"

namespace lp {

class Finer : Follower {
 public:
  /// Takes finished pictures in the order they are shown. False: no more are wanted.
  using Out = std::function<bool(const FramePtr&)>;
  /// For pictures of `w` x `h`, of which `rate` come in a second. They come out with `bits`. `live`: they are watched meanwhile, so it has to keep up,
  /// and leaves most of the chip to the `others`, if there are any: restoring, enlarging, pictures in between.
  /// Gets the network ready, which takes a while the first time. Null when it does not work here.
  static std::unique_ptr<Finer> make(Backend& be, int w, int h, int bits, double rate, bool live, bool others, std::string& err);
  ~Finer();
  /// Takes pictures with 10 bits. They come out later. False when it did not work, or no more are wanted.
  bool push(const FramePtr& f, const Out& out);
  bool finish(const Out& out);
 private:
  struct View { int w = 0, h = 0, W = 0, H = 0, across = 1, down = 1; bool turned = false; }; // in which size the network sees a picture, the square that it takes, how many of them cover the picture, and whether they lie on their side
  struct Side { std::vector<int> from; std::vector<float> by; int n = 0; Side(int in, int out); }; // which places of a row count for one of a row in another size, and how much
  struct Key { int64_t n = 0; std::shared_ptr<Seen> seen; ColorInfo color; Plane y, c; /* what the network changes: numbers of 10 bits, and 512 for nothing */ bool done = false, bad = false; };
  struct Given { int64_t n = 0; std::shared_ptr<Seen> seen; FramePtr f; };
  Backend& be_; const View v_; const int fw_, fh_, bits_; const double rate_, share_; const bool live_, less_; std::unique_ptr<FinerNet> net_; const Side sx_, sy_, scx_, scy_, lx_, ly_, lcx_, lcy_; // smaller, and larger again: brightness, colours
  std::deque<Given> line_; std::deque<std::shared_ptr<Key>> keys_; /* the first one is the one of the next picture, or before it */ int64_t count_ = 0, due_ = 0; float shift_[2] = {0.25f, 0}; std::vector<Other> others_; std::vector<uint16_t> small_[2], moved_[2][2]; std::vector<float> change_[2]; std::vector<std::shared_ptr<Seen>> seen_; // all that there are
  std::mutex m_; std::condition_variable cv_; std::deque<std::shared_ptr<Key>> jobs_; int busy_ = 0, every_ = 1; double took_ = 0; bool stop_ = false; std::thread th_; // up to here guarded by m_
  std::vector<float> rgb_, sum_, many_, x_, y_; // only for the thread
  Finer(Backend& be, const View& v, int w, int h, int bits, double rate, bool live, double share, std::unique_ptr<FinerNet> net);
  static View look(int w, int h, double most, double one); void smaller(const Pixels& p, int which); void pace(); void work(); bool draw(Key& k); bool give(bool over, const Out& out); bool make(const Given& g, const Key& a, const Key* b, const Out& out);
};

}  // namespace lp
