// SPDX-License-Identifier: AGPL-3.0
#pragma once
#include "media.h"

namespace lp {

/// Sound that is a file of its own, as many websites have it.
class OtherSound {
 public:
  ~OtherSound() { av_packet_free(&p_); avformat_close_input(&f_); }
  bool open(const std::string& path, std::function<bool()> stopped, std::string& err) {
    stopped_ = std::move(stopped); f_ = openInput(path, err, nullptr, &stopped_); if (!f_) return false; i_ = av_find_best_stream(f_, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0); if (i_ < 0) { err = "The sound of this video can't be read."; return false; }
    for (unsigned k = 0; k < f_->nb_streams; k++) if ((int)k != i_) f_->streams[k]->discard = AVDISCARD_ALL; p_ = av_packet_alloc(); return true;
  }
  AVStream* stream() const { return f_->streams[i_]; }
  /// From here on (seconds, the same clock as the pictures).
  void seek(double t) { av_packet_unref(p_); there_ = over_ = false; from_ = t; const double tb = av_q2d(stream()->time_base); if (av_seek_frame(f_, i_, (int64_t)std::floor(t / tb), AVSEEK_FLAG_BACKWARD) < 0) avformat_seek_file(f_, i_, INT64_MIN, (int64_t)std::floor(t / tb), INT64_MAX, 0); }
  /// Gives what is heard before `t` and was not given yet.
  void upTo(double t, const std::function<void(AVPacket*)>& give) {
    while (!over_) {
      if (!there_) { if (av_read_frame(f_, p_) < 0) { over_ = true; return; } if (p_->stream_index != i_ || p_->pts == AV_NOPTS_VALUE) { av_packet_unref(p_); continue; } there_ = true; }
      const double at = p_->pts * av_q2d(stream()->time_base); if (at > t) return; if (at >= from_ - 0.05) give(p_); av_packet_unref(p_); there_ = false;
    }
  }
 private:
  AVFormatContext* f_ = nullptr; AVPacket* p_ = nullptr; int i_ = -1; bool there_ = false, over_ = false; double from_ = -1e18; std::function<bool()> stopped_;
};

}  // namespace lp
