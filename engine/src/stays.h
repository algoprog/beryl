// SPDX-License-Identifier: AGPL-3.0
// What stays pixelated in pictures that are drawn again from nothing. FlashVSR+ would put something of its own in place of a mosaic. Where Beryl
// leaves one as it is, over a face or because nothing is to be restored, the finished picture gets that part back as it was.
#pragma once
#include "look.h"
#include "tracker.h"

namespace lp {

/// A part of a picture: its pixels, grey and then both colours in turn at half the size, in 16 bits, and for each how much of it is to be seen.
struct Stay { IRect at; std::vector<uint16_t> grey, colours; std::vector<uint8_t> seen; };

/// What is to stay of `c`, which `look` has made of a picture of `w` x `h` with these mosaics. False when the picture can not be read.
bool stays(Backend& be, const Looker& look, const Frame& c, const std::vector<Mosaic>& m, int w, int h, std::vector<Stay>& s);
/// Puts it into `f`, the same picture in another size: it was `w` x `h`.
bool putBack(Backend& be, const Frame& f, const std::vector<Stay>& s, int w, int h);

}  // namespace lp
