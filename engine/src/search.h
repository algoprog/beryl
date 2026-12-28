// SPDX-License-Identifier: AGPL-3.0
// Is there anything in a video that would be restored? Whole folders are converted, and those with nothing pixelated in them need no copy.
#pragma once
#include "pictures.h"

namespace lp {

/// Looks at pictures from all over the video first, then at three of each second, and ends at once when there is something: `at` says when that is shown,
/// in seconds from the beginning, or -1. What counts is what restoring would do, so mosaics over heads and faces do not. False when it was stopped or could
/// not go on, with `err`. A scene of less than a third of a second can be missed.
bool search(Backend& be, RestorePool& pool, const PictureOptions& o, Hold& hold, const std::function<void(double done)>& progress, double& at, std::string& err);

}  // namespace lp
