// SPDX-License-Identifier: AGPL-3.0
// The same video for a TV: finished, so restored, enlarged and at 60 pictures a second as far as each is switched on, with the colours and the
// sound the person has set. It is H.264 with stereo sound, which every TV can play, in pieces of two seconds that each begin with a key picture.
// The app keeps them for the TV, which fetches them over the home network (app/main/tv.js).
#pragma once
#include "exporter.h"

namespace lp {

struct TvOptions : PictureOptions {
  Extras extras; SoundLook sound;
  double zero = 0, length = 0;                       // where the video begins, as the file counts, and how long it is
  int first = 0, pieces = 0;                         // the piece to begin with, and how many there are in all: the last one gets what is left
  int lead = 5;                                      // so many are made after the one that was asked for last
  int width = 1920, height = 1080; double most = 60; // what the TV can show: the largest picture, and pictures a second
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
