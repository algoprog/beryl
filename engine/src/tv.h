// SPDX-License-Identifier: AGPL-3.0
// The same video for a TV: finished, so restored, enlarged and at 60 pictures a second as far as each is switched on, with the colours and the
// sound the person has set, in pieces of two seconds that each begin with a key picture. The app keeps them for the TV, which fetches them over
// the home network (app/main/hls.js). It can be made in up to three ways, and the TV takes the best one that it can show:
//   high    the light of an HDR video as it is, up to 4K. HEVC with 10 bits.
//   large   the usual colours, up to 4K. HEVC. Only where there is more to see than in Full HD.
//   plain   the usual colours, up to Full HD. H.264, which every TV can play.
// The first two need a chip that encodes HEVC. One is made at a time: that of the piece which was asked for last. The sound is stereo in all.
#pragma once
#include "exporter.h"

namespace lp {

struct TvOptions : PictureOptions {
  Extras extras; SoundLook sound;
  double zero = 0, length = 0;                       // where the video begins, as the file counts, and how long it is
  int first = 0, pieces = 0;                         // the piece to begin with, and how many there are in all: the last one gets what is left
  int lead = 5;                                      // so many are made after the one that was asked for last
  std::string way; bool better = true;               // which of the ways; none: the best there is. And whether there is any but "plain"
  double speed = 0;                                  // so many pixels a second are what this computer can make, or 0: the better ones get no larger than that
  int width = 1920, height = 1080; double most = 60; // what "plain" has at most: the largest picture, and pictures a second
};

class TvStream {
 public:
  static constexpr int kPiece = 2; // seconds
  /// A piece with its number, or what every player reads first (-1). From any thread, but one after the other.
  using Out = std::function<void(int piece, const uint8_t* data, size_t size)>;
  TvStream(Backend& be, RestorePool& pool, Out out, std::function<void(const Json&)> info) : be_(be), pool_(pool), out_(std::move(out)), info_(std::move(info)) {}
  ~TvStream() { stop(); }
  void start(const TvOptions& o);
  /// The TV has asked for this one.
  void want(int piece) { { std::lock_guard<std::mutex> l(hold_.m); wanted_ = piece; } hold_.cv.notify_all(); }
  void cancel() { hold_.set(hold_.cancel); }
  void stop() { cancel(); if (th_.joinable()) th_.join(); }
 private:
  Backend& be_; RestorePool& pool_; Out out_; std::function<void(const Json&)> info_; TvOptions o_; Hold hold_; std::atomic<int> wanted_{0}, made_{0} /* the one that is being made */; std::thread th_;
  enum class End { Fine, Wrong, Nothing /* no picture was there */ }; End run(double before, std::string& err);
};

}  // namespace lp
