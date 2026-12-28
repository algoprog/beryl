// SPDX-License-Identifier: AGPL-3.0
// What is finished of a long conversion, kept in a folder while the rest is made. Each piece is a file with the encoded pictures that belong to
// kPiece of the video's own, and needs nothing from the others. So whatever ends the work, it goes on after the last whole one.
#pragma once
#include "util.h"

namespace lp {

constexpr int kPiece = 48; // three times what FlashVSR+ draws at once

struct Piece {
  struct Packet { int64_t pts = 0, dts = 0, lasts = 0; bool key = false; std::vector<uint8_t> data; };
  std::vector<uint8_t> extra;                 // what the encoder says about all its pictures
  std::vector<Packet> packets;                // in the order in which they are decoded
  double time = 0; int64_t pts = 0;           // of the picture in the video from which the work goes on after this piece
  int64_t next = 0; double until = 0;         // when the first picture after this piece is shown, and when the last one in it is in the video
  bool last = false;
};

class Pieces {
 public:
  /// `key` says what they are pieces of. Those of something else, or of what the video was before it changed, are taken away.
  Pieces(std::string folder, std::string key);
  /// How many there are, and the last of them (without its packets).
  int count() const { return count_; }
  const Piece& tail() const { return tail_; }
  bool read(int i, Piece& p) const { return get(i, p, true); }
  bool add(const Piece& p, std::string& err);
  void clear();
 private:
  std::string folder_, key_; int count_ = 0; Piece tail_;
  std::string file(int i) const { return folder_ + "/" + std::to_string(i) + ".piece"; } bool get(int i, Piece& p, bool all) const;
};

}  // namespace lp
