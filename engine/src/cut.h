// SPDX-License-Identifier: AGPL-3.0
// Parts of a video as a file of their own. Nothing is converted: every track stays exactly as it is, so it takes seconds.
#pragma once
#include "media.h"

namespace lp {

struct CutOptions { std::string input, output; std::vector<Span> parts; }; // the container follows the output's extension: mp4, mov, mkv or webm. Several parts become one video, in the order they have here
/// A video can only be cut where a whole picture is stored. An MP4 or MOV can say that it is to be played from later than that, but only for its first
/// part. Every other one begins there: `early` says for each part how many seconds before its start. At its end each can be a few pictures longer,
/// because those before its end need them.
bool cut(const CutOptions& o, const std::function<void(double done)>& progress, const std::atomic<bool>& stop, std::vector<double>& early, std::string& err);
/// Only how early they would begin.
bool cutEarly(const CutOptions& o, const std::atomic<bool>& stop, std::vector<double>& early, std::string& err);

/// A part as a row of pictures, in seconds from the beginning: the first one, from when on it is shown here, and when the last one is no longer shown.
struct Shot { double picture = 0, start = 0, end = 0; };
/// Each part begins with the picture that is on the screen at its start, and ends after the one at its end.
bool toPictures(const std::string& input, const std::vector<Span>& parts, std::vector<Shot>& shots, const std::function<bool()>& stopped, std::string& err);

}  // namespace lp
