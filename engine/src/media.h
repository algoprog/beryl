// SPDX-License-Identifier: AGPL-3.0
// Reading video files: probing, exact seeking, decoding (hardware when possible) and preview pictures.
#pragma once
#include "backend.h"
#include "feed.h"
extern "C" {
#include <libavcodec/avcodec.h>
#include <libavcodec/bsf.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/display.h>
#include <libavutil/hwcontext.h>
#include <libavutil/imgutils.h>
#include <libavutil/opt.h>
#include <libavutil/pixdesc.h>
#include <libswresample/swresample.h>
#include <libswscale/swscale.h>
}

namespace lp {

std::string avErr(int e);
/// A video on the web is read from an address of the app on this computer, which fetches it (app/main/web.js). Where the sound is a file
/// of its own, as on many websites, the path is both addresses, a line each. These give the one; both are the path itself for other files.
bool onWeb(const std::string& path);
std::string pictureOf(const std::string& path);
std::string soundOf(const std::string& path);
/// Opens a file and finds out what is in it. `stopped` ends waiting for what comes from the web, and has to be there as long as the file is open.
AVFormatContext* openInput(const std::string& path, std::string& err, AVIOContext* io = nullptr, const std::function<bool()>* stopped = nullptr);
/// YCbCr matrix, range and bit depth of decoded pictures, with the usual guesses when a file does not say.
ColorInfo colorOf(const AVFrame* f);
/// Whether black and white lie at the ends of the numbers. Mostly there is some room left.
bool fullRange(AVPixelFormat f, AVColorRange r);
/// An open encoder, or null. `fill` sets the size, times and colours of the video; it is asked again when one encoder does not open and another is tried.
AVCodecContext* openEncoder(Backend& be, const std::string& codec, int bits, double quality, bool live, const std::function<void(AVCodecContext*)>& fill, std::string& err);
/// VideoToolbox can keep to a quality only on Apple's own chips. On other Macs this tells it how much to write, once it knows the size of the pictures.
void giveRate(AVCodecContext* c, double quality);
/// What a file says about the pictures an opened encoder makes. `extra`: they were made before, and this is what the encoder has said about them then.
void encoderParameters(AVCodecParameters* p, const AVCodecContext* c, const std::vector<uint8_t>* extra = nullptr);
/// The kind of H.264 as web pages and playlists name it, "avc1.640028", from what an encoder made or a file says.
std::string h264Name(const AVCodecParameters* p);
/// The same for HEVC, "hvc1.2.4.L153.B0". `made`: by an encoder here.
std::string hevcName(const AVCodecParameters* p, bool made);
/// And what it will be, before there is an encoder: with so many bits, pictures of this size, and so many of them a second.
std::string nameFor(bool hevc, int bits, int width, int height, double fps);
/// Clockwise rotation in degrees a player should apply (0, 90, 180, 270).
int rotationOf(const AVStream* s);
/// The number of the video among a file's tracks, and not of a cover; below 0 when there is none.
int videoStream(AVFormatContext* f);
/// Goes to the last key picture at or before `t` (container seconds), also in files without an index, where a plain seek lands anywhere.
void seekToKey(AVFormatContext* f, int stream, double t);
/// Everything the app needs to know about a file. An empty `err` means success. `keep`: it will be watched next, so leave it open for that.
Json probe(const std::string& path, std::string& err, bool keep = false);
/// A part of a video, in seconds from its beginning. `end` 0: up to its end.
struct Span { double start = 0, end = 0; };
/// What becomes of it in a file that is put together from parts: what lies from `from` to `to` begins there at `at`.
struct Placed { double from = 0, to = 0, at = 0; };
/// The chapters of the video in such a file. `base`: what the video's clock says at its beginning.
void placeChapters(const AVFormatContext* in, double base, const std::vector<Placed>& parts, AVFormatContext* out);
/// What a program noted about the whole file does not hold for a part of it.
void forgetSizes(AVDictionary** d);
/// Moves a packet by so many seconds.
void later(AVPacket* p, AVRational tb, double s);
/// Takes away what a subtitle has outside of `from` and `to`, in seconds of its own clock. False when nothing is left.
bool trim(AVPacket* p, AVRational tb, double from, double to);

/// Sound comes in packets that can't be divided. Where two parts meet, one that would begin more than half of itself too early is left out, and the
/// ones after it come the little bit later that is missing then.
class Joint {
 public:
  double late = 0; // seconds, for every packet of this part
  /// The next part begins at `at` in the new file.
  void part(double at) { from_ = at; first_ = true; }
  /// Whether a packet that would come at `at` is taken.
  bool takes(double at, double lasts) { if (first_) { if (at < std::max(from_, ends_) - lasts / 2 - 1e-6) return false; late = std::max(0., ends_ - at); first_ = false; } ends_ = at + late + lasts; return true; }
 private:
  double from_ = -1e18, ends_ = -1e18; bool first_ = true;
};

/// The subtitles of a Blu-ray are pictures that stay until the next one comes, and that can lie in a part that is left out. This knows whether one is on
/// the screen, and makes the packet that takes it away.
class Wiper {
 public:
  void saw(const AVPacket* p);
  /// Null when there is nothing to take away. Its times are not set.
  AVPacket* wipe();
 private:
  uint8_t size_[5] = {}; /* of the picture they lie on */ bool on_ = false;
};

/// Opens a file a second time, so that the next jump in it does not have to wait for that.
void keepSpare(const std::string& path);
/// Closes the files that were left open for the next jump.
void closeKept();

/// Pictures of old recordings that hold two halves (fields.h): they stay as they are, become two where the file says it of them, or all do.
enum class Fields { Keep, Marked, All };
Fields fieldsOf(const std::string& name); // "off", "auto" or "on"
class Halves;

class Reader {
 public:
  Reader(); ~Reader();
  /// `keep`: only the pictures are wanted, and the file stays open for the next reader of it (jumps while watching). "feed:ID" is
  /// video from a browser: `from` is where it will be read from first, `stopped` ends waiting for more of it.
  /// `coarse`: also say how large the errors are that storing each picture brought (Frame::coarse). For H.264 and VP9 only FFmpeg's own decoders
  /// know that, so up to Full HD these are used.
  bool open(const std::string& path, Backend& be, std::string& err, bool keep = false, double from = 0, std::function<bool()> stopped = {}, Fields fields = Fields::Keep, bool coarse = false);
  void close();
  /// Following next() calls return frames shown at or after `t` seconds (container time). `early`: and those of so many seconds before it that
  /// have to be decoded anyway.
  void seek(double t, double early = 0);
  /// Next picture in display order, or null at the end.
  FramePtr next();
  /// No more pictures are wanted: goes on up to `t` (seconds) for the other streams only.
  void rest(double t);
  AVFormatContext* format() const { return fmt_; }
  AVStream* video() const { return vs_ < 0 ? nullptr : fmt_->streams[vs_]; }
  /// Size and colour of the pictures; not always what decodes them.
  AVCodecContext* decoder() const { return dec_; }
  /// Pictures a second; twice as many as in the file when each half becomes one.
  double fps() const { return halves_ ? 2 * fps_ : fps_; }
  /// What the pictures' times count: as in the file, or half of that where one picture becomes two.
  AVRational unit() const { AVRational r = video()->time_base; if (halves_) av_reduce(&r.num, &r.den, r.num, (int64_t)r.den * 2, INT32_MAX); return r; }
  bool halved() const { return !!halves_; }
  /// It ended because the browser's video goes on in another quality.
  double more() const { return feed_ ? feed_->more() : -1; }
  /// Packets of the other streams, in file order (used when converting).
  std::function<void(AVPacket*)> onPacket;
 private:
  Backend* be_ = nullptr; AVFormatContext* fmt_ = nullptr; AVCodecContext* dec_ = nullptr; AVPacket* pkt_ = nullptr; AVFrame* frm_ = nullptr;
  int vs_ = -1; double fps_ = 30, from_ = -1e18; int64_t index_ = 0, lastPts_ = AV_NOPTS_VALUE; int skip_ = 0 /* packets to pass over at most while looking for a key picture */;
  bool draining_ = false, fresh_ = true /* nothing was read yet */, keep_ = false; std::string path_; std::vector<int64_t> heard_, again_; // last packet of each stream given to onPacket; those up to again_ are read a second time
  std::unique_ptr<FeedReader> feed_; std::function<bool()> stopped_; int64_t shift_ = 0; // from the times in it to those of the page
  bool told_ = false, own_ = false; double coarse_ = -1; std::unique_ptr<Halves> halves_; std::deque<FramePtr> made_; bool over_ = false; // two pictures from one
  std::unique_ptr<PacketDecoder> native_; std::deque<int64_t> flight_; std::map<int64_t, FramePtr> ready_; int64_t safe_ = INT64_MIN; // no later packet is shown before this
  bool openFeed(double from, std::string& err); bool openDecoder(std::string& err); bool read(); void fallBack(); FramePtr give(FramePtr f, int64_t pts); FramePtr nextNative(); FramePtr nextFFmpeg(); FramePtr nextHalf(); bool decode(double from, int64_t& pts);
};

/// How large a small picture of a video becomes: `width` across, as the file turns it.
void smallSize(AVFormatContext* f, AVStream* s, AVFrame* p, int width, int& w, int& h);
/// A decoded picture as a JPEG of this size. `sws` is kept for the next one.
bool smallJpeg(const AVFrame* f, const ColorInfo& c, int w, int h, SwsContext*& sws, std::vector<uint8_t>& out);
/// The coefficients of a matrix, as swscale wants them.
const int* coefficients(int matrix);

/// Small JPEG previews for the seek bar and the library; keeps the file open between calls.
class Thumbnailer {
 public:
  ~Thumbnailer();
  bool open(const std::string& path, std::string& err);
  /// The key picture at or before `t` (container seconds); when that is more than `near` before it, the one after `t` - `near`. `at`: when it really is.
  bool jpeg(double t, int width, std::vector<uint8_t>& out, double& at, double near = 1e9);
 private:
  AVFormatContext* fmt_ = nullptr; AVCodecContext* dec_ = nullptr; SwsContext* sws_ = nullptr; int vs_ = -1;
};

}  // namespace lp
