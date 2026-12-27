// SPDX-License-Identifier: AGPL-3.0
// Converting: restored video + the original's sound, subtitles, chapters and tags into a new file; or a part of it into a moving picture.
#pragma once
#include "enhance.h"
#include "look.h"
#include "pipeline.h"
#include "sound.h"

namespace lp {

struct ExportOptions {
  std::string input, output;            // the container follows the output's extension: mp4, mov or mkv; gif: only its pictures (gif.h)
  std::string codec = "hevc";           // hevc, h264 or prores
  double quality = 0.65;                // 0..1, constant quality
  int size = 480;                       // of a GIF: how long its longer side may be
  double start = 0, end = 0;            // seconds from the beginning; end 0: everything
  int detectors = 2, stride = 1; bool restore = true; Extras extras; Fields fields = Fields::Marked;
  Look look; SoundLook sound;           // the picture and sound settings of this video, when its copy is to get them
};
struct ExportProgress { double done = 0, time = 0, fps = 0; int64_t frames = 0; int scenes = 0; };

class Exporter {
 public:
  Exporter(Backend& be, RestorePool& pool) : be_(be), pool_(pool) {}
  /// Blocks until the file is written. Cancelled or failed runs leave nothing behind.
  bool run(const ExportOptions& o, const std::function<void(const ExportProgress&)>& progress, std::string& err);
  void cancel() { cancel_ = true; cv_.notify_all(); }
  void pause(bool p) { paused_ = p; cv_.notify_all(); }
  bool cancelled() const { return cancel_; }
 private:
  Backend& be_; RestorePool& pool_; std::atomic<bool> cancel_{false}, paused_{false}; std::mutex m_; std::condition_variable cv_; std::map<int64_t, std::vector<PatchPtr>> patches_; int64_t ready_ = 0; std::string error_;
};

/// Decodes one audio stream and encodes it again (AAC), for containers or players that cannot take the original.
class AudioTranscoder {
 public:
  ~AudioTranscoder();
  bool open(const AVStream* in, bool globalHeader, std::string& err, const SoundLook* look = nullptr);
  /// Feed a packet (null = end); finished packets go to `out`, in the encoder's time base.
  bool feed(const AVPacket* p, const std::function<void(AVPacket*)>& out);
  AVCodecContext* encoder() const { return enc_; }
 private:
  AVCodecContext *dec_ = nullptr, *enc_ = nullptr; SwrContext* swr_ = nullptr; AVFrame* frm_ = nullptr; AVPacket* pkt_ = nullptr; std::vector<std::vector<float>> fifo_; int64_t next_ = AV_NOPTS_VALUE; AVRational tb_{1, 1}; std::unique_ptr<SoundShaper> shaper_; size_t skip_ = 0; // samples that it gives before the first ones
  void add(std::vector<std::vector<float>>& v, size_t n); void drain(bool flush, const std::function<void(AVPacket*)>& out);
};

/// Subtitles that are text, written in the way another kind of file wants them.
class TextTranscoder {
 public:
  ~TextTranscoder();
  bool open(const AVStream* in, AVCodecID to);
  /// The same line, at the same time; null when there is nothing in it.
  AVPacket* make(const AVPacket* p);
  AVCodecContext* encoder() const { return enc_; }
 private:
  AVCodecContext *dec_ = nullptr, *enc_ = nullptr;
};

}  // namespace lp
