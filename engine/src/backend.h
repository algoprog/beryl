// SPDX-License-Identifier: AGPL-3.0
// What a platform has to provide. Everything else (tracking, windows, blending masks, export, protocol) is shared code.
#pragma once
#include "util.h"
struct AVFrame;
struct AVPacket;
struct AVStream;
struct AVCodec;
struct AVCodecContext;

namespace lp {

struct IRect { int x = 0, y = 0, w = 0, h = 0; };
struct Box { float l = 0, t = 0, r = 0, b = 0; float w() const { return r - l; } float h() const { return b - t; } };
inline bool overlaps(const Box& a, const Box& b) { return a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b; }

/// How the source stores colour. Patches use the same convention, so they match the surrounding picture exactly.
struct ColorInfo { int matrix = 709; bool full = false; int bits = 8; };

/// A decoded picture. Backends derive from it and keep the pixels wherever is fastest (GPU surface, system memory).
struct Frame { virtual ~Frame() = default; int width = 0, height = 0; int64_t index = 0, pts = 0, lasts = 0; /* for how long, in the same unit; 0: not known */ double time = 0; double coarse = -1; /* how large the errors are that storing it brought, in steps of 8 bits; below 0: not known */ ColorInfo color; bool hardware = false; };
using FramePtr = std::shared_ptr<Frame>;

/// The pixels of a picture in normal memory: grey, then both colours in turn, at half the size. 10 bits sit at the top of 16. `hold` keeps them there.
struct Pixels { uint8_t* data[2] = {}; ptrdiff_t stride[2] = {}; int width = 0, height = 0, bits = 8; float shift[2] = {0.25f, 0}; /* how far left and above of the middle of its four pixels a colour is, in its own size */ std::shared_ptr<void> hold; };

/// Probability map of one detection at the detector's mask resolution. Cell (i,j) is centred at frame pixel (ox + i*sx, oy + j*sy).
struct MaskMap { int w = 0, h = 0; float ox = 0, oy = 0, sx = 1, sy = 1; std::vector<uint8_t> v; };
struct Detection { Box box; float conf = 0; int cls = 0; std::shared_ptr<MaskMap> mask; };

/// What one look at a frame gives: mosaics (weak ones included) and a tiny greyscale picture used to notice cuts.
struct Analysis { std::vector<Detection> found; std::vector<float> signature; bool skipped = false; };

/// Native-resolution copy of the area around a mosaic, so full frames can be released early.
struct Capture { virtual ~Capture() = default; IRect roi; };
using CapturePtr = std::shared_ptr<Capture>;

constexpr int kModelSize = 256;   // the restoration network works on 256x256 crops
constexpr int kMaskSize = 128;    // resolution of a patch's blend mask

struct WindowFrame { int64_t index = 0, pts = 0; double time = 0; CapturePtr cap; IRect crop; Box box; std::vector<std::shared_ptr<MaskMap>> masks; };

/// Recurrent memory handed from one window of a scene to the next, plus the frames both render for the cross-fade.
struct Chain {
  virtual ~Chain() = default;
  std::mutex m; std::condition_variable cv; bool aborted = false;
  std::vector<std::vector<uint8_t>> tail; // finished cross-fade frames (I420), in order
  void abort() { { std::lock_guard<std::mutex> l(m); aborted = true; } cv.notify_all(); }
  void addTail(std::vector<uint8_t> v) { { std::lock_guard<std::mutex> l(m); tail.push_back(std::move(v)); } cv.notify_all(); }
  bool waitTail(size_t i, std::vector<uint8_t>& out) { std::unique_lock<std::mutex> l(m); cv.wait(l, [&] { return aborted || tail.size() > i; }); if (tail.size() <= i) return false; out = tail[i]; return true; }
};

/// Consecutive frames of one mosaic. Frames [0,count) are output, [count, count+tail) are rendered for the next window's
/// cross-fade, anything after that is look-ahead only.
struct Window {
  int scene = 0, seq = 0, count = 0, tail = 0, fadeIn = 0 /* the previous window's tail */; ColorInfo color; std::vector<WindowFrame> frames;
  std::shared_ptr<Chain> prev, next; // null at the start / end of a scene
};

/// One restored region of one frame: a 256x256 I420 picture (8 or 16 bit) that covers `rect`, and where to show it.
struct Patch { int64_t index = 0, pts = 0; double time = 0; int scene = 0; IRect rect; int bits = 8; std::vector<uint8_t> yuv; std::vector<uint8_t> mask; }; // 16 bit samples keep their 10 bits at the top, like P010
using PatchPtr = std::shared_ptr<Patch>;

/// What to do with pictures besides restoring them: more detail at a larger size, and pictures in between for slower videos.
struct EnhanceOptions { int width = 0, height = 0; /* of the finished pictures */ bool upscale = false, between = false; double rate = 30; /* pictures a second that come in */ };

/// A picture with what has to be worked out only once for it.
struct Enhanced { virtual ~Enhanced() = default; FramePtr frame; std::vector<float> signature; /* tiny greyscale picture, for noticing cuts */ };
using EnhancedPtr = std::shared_ptr<Enhanced>;

/// Makes finished pictures from restored ones (4:2:0). Thread-safe; null means that it did not work.
class PictureMaker {
 public:
  virtual ~PictureMaker() = default;
  virtual EnhancedPtr prepare(const FramePtr& f) = 0;
  /// The picture itself at the finished size.
  virtual FramePtr finish(const Enhanced& a) = 0;
  /// The picture at `t` (0 to 1) of the way from `a` to `b`.
  virtual FramePtr between(const Enhanced& a, const Enhanced& b, float t) = 0;
};

/// A network that draws fine lines again which coarse storing has wiped out (finer.h). For one thread at a time.
class FinerNet {
 public:
  virtual ~FinerNet() = default;
  /// `x`: red, then green, then blue of `w` x `h` pixels, from 0 to 1. The same picture comes in `y`, better. Only the sizes in finer.cpp. False when it did not work.
  virtual bool run(int w, int h, const float* x, float* y) = 0;
  /// About how many pixels it does in a second.
  virtual double speed() const = 0;
};

/// The system's own video decoder, where it can be used better than through FFmpeg. Takes packets in the order of the file and
/// gives back their pictures in that same order; putting them in display order is up to the caller.
class PacketDecoder {
 public:
  virtual ~PacketDecoder() = default;
  /// Starts on a packet without waiting for it. `show` false: only later pictures need it. Returns false when it can not go on.
  virtual bool send(const AVPacket* p, bool show) = 0;
  /// The picture of the earliest packet not yet received, waiting for it if need be. Null when it was damaged or not to be shown.
  virtual FramePtr receive() = 0;
  /// Forgets everything under way, before a jump.
  virtual void flush() = 0;
};

struct BackendOptions { std::string resources; std::string detector = "fast"; int lanes = 4; bool verbose = false; };
/// Whether the pictures are to be left alone: the app asks for that after the engine has stopped while it got the graphics chip ready.
inline bool leaveAlone() { const char* g = getenv("BERYL_GPU"); return g && !strcmp(g, "none"); }

class Backend {
 public:
  virtual ~Backend() = default;
  virtual std::string name() const = 0;
  /// Loads models; may take a while the first time because the system compiles them for the chip.
  virtual bool load(std::string& err, const std::function<void(double done, const char* what)>& progress) = 0;
  /// Why this computer can not restore, enlarge or smooth pictures. Empty when it can; everything else works either way.
  virtual std::string without() const { return ""; }
  /// Select "fast" or "accurate".
  virtual bool setDetector(const std::string& which, std::string& err) = 0;
  /// The system's own decoder for a stream, or null to use FFmpeg's.
  virtual std::unique_ptr<PacketDecoder> makeDecoder(const AVStream*) { return nullptr; }
  /// Otherwise: FFmpeg's decoder to use for a codec id, and hardware set-up for it (false = decode in software).
  virtual const AVCodec* findDecoder(int codecId) = 0;
  virtual bool setupDecoder(AVCodecContext* c, const AVCodec* codec) = 0;
  virtual FramePtr wrap(const AVFrame* f) = 0;
  /// Thread-safe. Finds mosaics down to `minConf`; class 0 is a mosaic over a body, class 1 one over a head or face.
  /// With `minConf` >= 1 only the signature is made.
  virtual Analysis analyse(const Frame& f, float minConf) = 0;
  virtual CapturePtr capture(const Frame& f, IRect roi) = 0;
  virtual std::shared_ptr<Chain> makeChain() = 0;
  /// Restores a window. `out(i, i420)` is called in order for frames [0, count+tail). Returns false if cancelled.
  virtual bool restore(Window& w, const std::function<void(int, std::vector<uint8_t>&&)>& out, const std::atomic<bool>& cancel, int priority) = 0;
  /// The picture to encode: `f` with patches blended in, as 4:2:0 with `bits` per sample. Returns `f` itself when nothing changes.
  virtual FramePtr composite(const FramePtr& f, const std::vector<PatchPtr>& patches, int bits) = 0;
  /// For what the processor does with pictures that come from composite(): an empty one like `f` of another size, and what is in one.
  FramePtr blank(const Frame& f, int width, int height) { return blank(f, width, height, f.color); }
  virtual FramePtr blank(const Frame& f, int width, int height, const ColorInfo& c) = 0;
  virtual Pixels pixels(const Frame& f, bool write) = 0;
  /// Super-resolution and pictures in between; null where a platform has neither. The networks load with the first call.
  virtual std::unique_ptr<PictureMaker> makePictures(const EnhanceOptions&, std::string& err) { err = "Super-resolution and 60 fps are not available on this computer."; return nullptr; }
  virtual std::unique_ptr<FinerNet> makeFiner(std::string& err) { err = "Drawing fine lines is not available on this computer."; return nullptr; }
  /// Gets these ready ahead of time: their first use takes much longer than the second.
  virtual void warm(bool /*upscale*/, bool /*between*/) {}
  /// Hands a frame to FFmpeg's encoder without copying where possible.
  virtual AVFrame* toEncoder(const Frame& f, const AVCodecContext* encoder) = 0;
  /// The encoder for "h264", "hevc" or "prores", with the settings it needs before opening. A computer can have several of them: `n` counts
  /// from the best one on, and null means that there are no more. `live`: it has to keep up with watching. See openEncoder.
  virtual const AVCodec* setupEncoder(AVCodecContext*& c, const std::string& codec, int bits, double quality, bool live, int n) = 0;
  /// Whether the graphics chip encodes this ("hevc") with so many bits. Only that is quick enough for the large pictures of a TV.
  virtual bool encodes(const std::string& /*codec*/, int /*bits*/) { return false; }
  /// Frees cached memory that is not in use.
  virtual void trim() {}
};

std::unique_ptr<Backend> makeBackend(const BackendOptions& o);
/// Before video from web pages is read: this process gives up the network, the person's files and starting programs, for good.
bool lockDown(const std::string& resources, std::string& err);

}  // namespace lp
