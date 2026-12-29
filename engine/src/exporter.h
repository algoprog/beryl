// SPDX-License-Identifier: AGPL-3.0
// Converting: restored video + the original's sound, subtitles, chapters and tags into a new file; or a part of it into a moving picture, or one
// picture of it into a large one.
#pragma once
#include "enhance.h"
#include "pictures.h"
#include "redrawer.h"
#include "search.h"
#include "sound.h"

namespace lp {

/// Drawing the pictures again with FlashVSR+ (redrawer.h), which takes about a second for each. `model` empty: not that.
struct Redraw {
  std::string model, folder;            // `folder`: where what is finished is kept until all of it is. The next run with the same options goes on from there
  int longer = 0, shorter = 0;          // the finished pictures are as large as fits into these sides, whichever way they stand; 0: as large as they were
  double pace = 0;                      // how many seconds 16 pictures of that size are expected to take
  bool compare = false;                 // a sample: about two seconds, and above them the same ones as without FlashVSR+
  /// The size for a video with pictures of this one.
  void size(int w, int h, int& width, int& height) const;
};

struct ExportOptions : PictureOptions {
  std::vector<Span> parts;              // several parts, which become one video in this order, instead of `start` and `end`. Not for a GIF, and not with FlashVSR+
  std::string output;                   // the container follows its extension: mp4, mov or mkv; gif: only the pictures (gif.h); png: with FlashVSR+, the one picture that is shown at `start`
  std::string codec = "hevc";           // hevc, h264 or prores
  double quality = 0.65;                // 0..1, constant quality
  int size = 480;                       // of a GIF: how long its longer side may be
  Extras extras; Redraw redraw; SoundLook sound; // (with those of the picture, what was set for this video, when its copy is to get it)
  // Where `input` is a picture and no video (photo.h), `output` ends in png or jpg, `quality` is that of a JPEG, and Extras::most how many times as large it gets, 2 or 4.
  bool only = false;                    // for such a picture: no copy when nothing in it is pixelated, whatever else is asked for. For a video, search() below tells
};
struct ExportProgress { double done = 0, time = 0, fps = 0, left = 0, pace = 0; /* for FlashVSR+: the seconds that are left, and those that 16 pictures take */ int64_t frames = 0; int scenes = 0, width = 0, height = 0; /* of a finished picture that is no video */ };

class Pieces;
class Exporter {
 public:
  Exporter(Backend& be, RestorePool& pool) : be_(be), pool_(pool) {}
  using Progress = std::function<void(const ExportProgress&)>;
  /// Whether there is something to restore in it at all: see search.h. Can be paused and cancelled as well.
  bool search(const ExportOptions& o, const std::function<void(double done)>& progress, double& at, std::string& err) { return lp::search(be_, pool_, o, hold_, progress, at, err); }
  /// Blocks until the file is written. Cancelled or failed runs leave nothing behind but what is in Redraw::folder.
  bool run(const ExportOptions& o, const Progress& progress, std::string& err);
  void cancel() { hold_.set(hold_.cancel); std::lock_guard<std::mutex> l(m_); if (redrawer_) redrawer_->end(); }
  void pause(bool p) { hold_.set(hold_.paused, p); }
  /// Something else needs the graphics chip more: FlashVSR+ waits for so long.
  void rest(bool on) { std::lock_guard<std::mutex> l(m_); resting_ = on; if (redrawer_) redrawer_->rest(on); }
  bool cancelled() const { return hold_.cancel; }
  /// After run(): nothing in this picture was to be changed, so there is no file.
  bool nothing() const { return nothing_; }
 private:
  Backend& be_; RestorePool& pool_; Hold hold_; std::mutex m_; Redrawer* redrawer_ = nullptr; bool resting_ = false; /* the last two guarded by m_ */ bool nothing_ = false;
  void use(Redrawer* r) { std::lock_guard<std::mutex> l(m_); redrawer_ = r; if (r) { r->rest(resting_); if (hold_.cancel) r->end(); } }
  bool redraw(const ExportOptions& o, const Progress& progress, std::string& err); bool draw(const ExportOptions& o, Pieces& kept, const Progress& progress, bool& other, std::string& err); bool join(const ExportOptions& o, const Pieces& kept, std::string& err); bool sample(const ExportOptions& o, const Progress& progress, std::string& err); bool picture(const ExportOptions& o, const Progress& progress, std::string& err);
  bool photo(const ExportOptions& o, const Progress& progress, std::string& err); FramePtr drawn(const FramePtr& f, const std::vector<Stay>& s, const Redraw& r, const Progress& progress, std::string& err);
};

/// A picture of a video for an overview: a small JPEG of the one shown at `at` (as the file counts), with what is pixelated in it restored. False when there is nothing
/// of that kind in it, and the plain one is as good.
bool restoredJpeg(Backend& be, RestorePool& pool, const std::string& path, double at, int width, Fields fields, Hold& hold, std::vector<uint8_t>& out);

/// Decodes one audio stream and encodes it again (AAC), for containers or players that cannot take the original.
class AudioTranscoder {
 public:
  ~AudioTranscoder();
  bool open(const AVStream* in, bool globalHeader, std::string& err, const SoundLook* look = nullptr, int most = 6 /* channels */);
  /// Makes sound without a hole: it begins with sample `first`, what comes before that is left out, and where there is none it is silent. `late`: seconds
  /// that everything comes later than in the file.
  void steady(int64_t first, double late) { steady_ = fresh_ = true; next_ = first; late_ = late; }
  /// In that case: nothing more comes for the time before `t` (seconds, with `late`).
  void upTo(double t, const std::function<void(AVPacket*)>& out);
  /// What comes next is from another place of the file, and goes exactly where its time says.
  void again() { avcodec_flush_buffers(dec_); if (next_ != AV_NOPTS_VALUE) steady_ = fresh_ = true; }
  /// Sound from `t` on (seconds) is left out.
  void until(double t) { until_ = t > 1e12 ? INT64_MAX : (int64_t)std::llround(t * enc_->sample_rate); }
  /// And how far it has got.
  double heard() const { return (double)due() / enc_->sample_rate; }
  /// Feed a packet (null = end); finished packets go to `out`, in the encoder's time base.
  bool feed(const AVPacket* p, const std::function<void(AVPacket*)>& out);
  AVCodecContext* encoder() const { return enc_; }
 private:
  AVCodecContext *dec_ = nullptr, *enc_ = nullptr; SwrContext* swr_ = nullptr; AVFrame* frm_ = nullptr; AVPacket* pkt_ = nullptr; std::vector<std::vector<float>> fifo_; int64_t next_ = AV_NOPTS_VALUE; AVRational tb_{1, 1}; std::unique_ptr<SoundShaper> shaper_; size_t skip_ = 0; // samples that it gives before the first ones
  bool steady_ = false, fresh_ = false; double late_ = 0; int64_t until_ = INT64_MAX;
  /// When the next sample is heard that comes in.
  int64_t due() const { return next_ + (int64_t)fifo_[0].size() + (shaper_ ? shaper_->held() - (int64_t)skip_ : 0); }
  void quiet(int64_t n, const std::function<void(AVPacket*)>& out); void add(std::vector<std::vector<float>>& v, size_t n); void drain(bool flush, const std::function<void(AVPacket*)>& out);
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
