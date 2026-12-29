// SPDX-License-Identifier: AGPL-3.0
// Pictures that are not videos: photos, drawings, what was saved from a page. The networks for videos make them better, too: to them such a
// picture is a video that stands still. It is kept with all of its colours meanwhile, and only what the networks change goes into it: where
// nothing is restored, cleaned or enlarged, every pixel stays as it was.
#pragma once
#include "exporter.h"

namespace lp {

struct Photo {
  int width = 0, height = 0, bits = 8;   // `bits`: of a colour, in the file
  std::vector<uint16_t> rgb, clear;      // red, green and blue in turn, from 0 to 65535; how much of each pixel can not be seen through, where the file says so of any
  std::vector<uint8_t> profile, notes;   // what its colours mean (ICC), and what the camera wrote down (EXIF)
  int primaries = 2, transfer = 2;       // the same as the first of these, in FFmpeg's numbers. 2: not said
  std::vector<float> steps;              // of a JPEG: in what steps its waves were stored, see Cleaner::stored
  std::string kind;                      // "jpeg", "png", "webp", ...
  const uint16_t* at(int x, int y) const { return &rgb[3 * ((size_t)y * (size_t)width + (size_t)x)]; }
};

/// Whether a file is a picture, by how it begins: JPEG, PNG, WebP, HEIC, AVIF, TIFF or BMP.
bool isPhoto(const std::string& path);
/// The right way up, whichever way the camera was held.
bool readPhoto(const std::string& path, Photo& p, std::string& err);
/// As PNG or JPEG, by the name of the file. `quality`: from 0 to 1, for JPEG.
bool writePhoto(const Photo& p, const std::string& path, double quality, std::string& err);
/// How many times as wide and high one of this size can become: 1, 2 or 4.
int timesFor(int width, int height, int wanted);
/// What the app needs to know about one; see probe().
Json aboutPhoto(const std::string& path, std::string& err);

}  // namespace lp
