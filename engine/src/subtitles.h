// SPDX-License-Identifier: AGPL-3.0
// Subtitles: the tracks inside a video and files of their own (SRT, ASS, WebVTT, SAMI, MicroDVD, VobSub, PGS...), and putting
// the parts of a download together.
#pragma once
#include "media.h"

namespace lp {

/// A subtitle that is a picture (DVD, Blu-ray, television), as PNG, and where it lies on a canvas of that size.
struct SubtitlePicture { double from = 0, to = 0; int canvasWidth = 0, canvasHeight = 0, x = 0, y = 0, width = 0, height = 0; std::vector<uint8_t> png; };

struct SubtitleSink {
  /// First of all, what they are: { kind: "text" | "ass" | "picture", header: the styles of an ASS track }.
  std::function<void(const Json&)> head;
  /// Lines, some at a time: [[from, to, "ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text"], ...], in seconds of the file.
  std::function<void(const Json&)> lines;
  std::function<void(const SubtitlePicture&)> picture;
  /// For a file of its own that is not in Unicode: finds out its encoding and makes UTF-8 of it.
  std::function<std::string(const std::vector<uint8_t>&)> guess;
};

/// Text as UTF-8. `guess` is asked when it is not Unicode.
std::string toUtf8(const std::vector<uint8_t>& b, const std::function<std::string(const std::vector<uint8_t>&)>& guess);
/// "text", "ass" or "picture"; empty when it can not be read.
const char* subtitleKind(AVCodecID id);
/// `own`: a file with nothing but subtitles. `index`: which stream of it; -1 for the best one. `from`: read from there on first, then what comes
/// before that. `fps`: the video's pictures a second, for the kind that counts pictures instead of seconds.
struct SubtitleSource { std::string path; bool own = false; int index = -1; double from = 0, fps = 0; };
bool readSubtitles(const SubtitleSource& of, const SubtitleSink& to, const std::atomic<bool>& stop, std::string& err);
/// What a line says, without its styles: from "ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text". Empty for drawings.
std::string plainText(const std::string& line);
/// The contents of a file inside a video, such as a font.
bool attachment(const std::string& path, int index, std::vector<uint8_t>& out);

/// Puts the streams of several files into one, unchanged. `title`: what the file says it is. `sound`: only the best sound of the first
/// one, as .mp3 if it is that already and as .m4a otherwise; that ending is added to `output`.
struct JoinOptions { std::vector<std::string> inputs; std::string output, title; bool sound = false; };
bool join(JoinOptions& o, const std::function<void(double done)>& progress, const std::atomic<bool>& stop, std::string& err);

}  // namespace lp
