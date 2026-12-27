// SPDX-License-Identifier: AGPL-3.0
// A part of a video as a file of its own. Nothing is converted: every track stays exactly as it is, so it takes seconds.
#pragma once
#include "media.h"

namespace lp {

struct CutOptions { std::string input, output; double start = 0, end = 0; }; // the container follows the output's extension: mp4, mov, mkv or webm; seconds from the beginning, end 0: to the end
/// A video can only be cut where a whole picture is stored. An MP4 or MOV can say that it is to be played from later than that; any other
/// file begins there: `early` seconds before `start`.
bool cut(const CutOptions& o, const std::function<void(double done)>& progress, const std::atomic<bool>& stop, double& early, std::string& err);

}  // namespace lp
