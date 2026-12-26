// SPDX-License-Identifier: AGPL-3.0
// VideoToolbox, fed directly. FFmpeg waits for every single picture before it hands over the next one; with a few under way
// at once the same chip is several times faster, which is what makes jumps into the middle of a long group of pictures quick.
#include "apple.h"
#import <VideoToolbox/VideoToolbox.h>

namespace lp {

namespace {
class VtDecoder : public PacketDecoder {
 public:
  explicit VtDecoder(Backend& be) : be_(be), info_(av_frame_alloc()) {}
  ~VtDecoder() override { close(); if (format_) CFRelease(format_); av_frame_free(&info_); }

  bool open(const AVStream* s) {
    const AVCodecParameters* p = s->codecpar; hevc_ = p->codec_id == AV_CODEC_ID_HEVC; const uint8_t* e = p->extradata; const int n = p->extradata_size;
    if ((!hevc_ && p->codec_id != AV_CODEC_ID_H264) || p->field_order > AV_FIELD_PROGRESSIVE) return false;
    if (!e || e[0] != 1 || n < (hevc_ ? 23 : 7) || (hevc_ && e[22] < 3)) return false; // parameter sets inside the pictures (broadcast streams): FFmpeg sorts those out
    const AVPixelFormat f = (AVPixelFormat)p->format; const bool full = p->color_range == AVCOL_RANGE_JPEG || f == AV_PIX_FMT_YUVJ420P;
    if (f == AV_PIX_FMT_YUV420P || f == AV_PIX_FMT_YUVJ420P) pixels_ = full ? kCVPixelFormatType_420YpCbCr8BiPlanarFullRange : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange;
    else if (f == AV_PIX_FMT_YUV420P10 && hevc_) pixels_ = full ? kCVPixelFormatType_420YpCbCr10BiPlanarFullRange : kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange; else return false;
    info_->format = AV_PIX_FMT_VIDEOTOOLBOX; info_->width = width_ = p->width; info_->height = height_ = p->height; info_->colorspace = p->color_space; info_->color_range = full ? AVCOL_RANGE_JPEG : p->color_range; info_->chroma_location = p->chroma_location;
    return describe(e, n) && session();
  }

  bool send(const AVPacket* p, bool show) override {
#ifdef LADA_TEST
    if (failAt_ && ++sent_ > atoi(failAt_)) return false; // to see that FFmpeg takes over well
#endif
    size_t n = 0; if (const uint8_t* e = av_packet_get_side_data(p, AV_PKT_DATA_NEW_EXTRADATA, &n); e && n > 6 && e[0] == 1) { VTDecompressionSessionWaitForAsynchronousFrames(vt_); if (!describe(e, (int)n) || (!VTDecompressionSessionCanAcceptFormatDescription(vt_, format_) && !session())) return false; }
    auto s = std::make_unique<Slot>(); s->owner = this; CMBlockBufferRef b = nullptr; CMSampleBufferRef q = nullptr; const size_t size = (size_t)p->size;
    OSStatus r = CMBlockBufferCreateWithMemoryBlock(nullptr, nullptr, size, nullptr, nullptr, 0, size, kCMBlockBufferAssureMemoryNowFlag, &b); if (!r) r = CMBlockBufferReplaceDataBytes(p->data, b, 0, size);
    if (!r) r = CMSampleBufferCreateReady(nullptr, b, format_, 1, 0, nullptr, 1, &size, &q);
    if (!r) r = VTDecompressionSessionDecodeFrame(vt_, q, kVTDecodeFrame_EnableAsynchronousDecompression | (show ? 0 : kVTDecodeFrame_DoNotOutputFrame), s.get(), nullptr);
    if (q) CFRelease(q); if (b) CFRelease(b);
    if (r) { if (r == kVTInvalidSessionErr || r == kVTVideoDecoderMalfunctionErr || r == kVTSessionMalfunctionErr) return false; s->done = true; s->status = r; } // no callback after an error
    slots_.push_back(std::move(s)); return bad_ < 12;
  }

  FramePtr receive() override {
    std::unique_ptr<Slot> s = std::move(slots_.front()); slots_.pop_front(); { std::unique_lock<std::mutex> l(m_); cv_.wait(l, [&] { return s->done; }); }
    if (s->status) { bad_++; return nullptr; } bad_ = 0; if (!s->pb) return nullptr;
    info_->data[3] = (uint8_t*)s->pb; FramePtr f = be_.wrap(info_); info_->data[3] = nullptr; CVPixelBufferRelease(s->pb); return f;
  }

  void flush() override { if (vt_) VTDecompressionSessionWaitForAsynchronousFrames(vt_); for (auto& s : slots_) if (s->pb) CVPixelBufferRelease(s->pb); slots_.clear(); bad_ = 0; }

 private:
  struct Slot { VtDecoder* owner; bool done = false; OSStatus status = 0; CVPixelBufferRef pb = nullptr; };
  Backend& be_; AVFrame* info_; CMVideoFormatDescriptionRef format_ = nullptr; VTDecompressionSessionRef vt_ = nullptr; OSType pixels_ = 0; bool hevc_ = false; int width_ = 0, height_ = 0, bad_ = 0 /* damaged ones in a row */;
  std::mutex m_; std::condition_variable cv_; std::deque<std::unique_ptr<Slot>> slots_;
#ifdef LADA_TEST
  const char* failAt_ = getenv("LADA_VT_FAIL"); int sent_ = 0;
#endif

  static void finished(void*, void* ref, OSStatus status, VTDecodeInfoFlags, CVImageBufferRef pb, CMTime, CMTime) {
    auto* s = (Slot*)ref; auto* o = s->owner; { std::lock_guard<std::mutex> l(o->m_); s->status = status; if (!status && pb) s->pb = CVPixelBufferRetain(pb); s->done = true; o->cv_.notify_all(); }
  }
  bool describe(const uint8_t* e, int n) {
    if (format_) CFRelease(format_); format_ = nullptr; NSDictionary* x = @{(id)kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms: @{hevc_ ? @"hvcC" : @"avcC": [NSData dataWithBytes:e length:(NSUInteger)n]}};
    return CMVideoFormatDescriptionCreate(nullptr, hevc_ ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264, width_, height_, (__bridge CFDictionaryRef)x, &format_) == noErr;
  }
  bool session() {
    close(); VTDecompressionOutputCallbackRecord cb{finished, nullptr}; NSDictionary* spec = @{(id)kVTVideoDecoderSpecification_RequireHardwareAcceleratedVideoDecoder: @YES};
    NSDictionary* out = @{(id)kCVPixelBufferPixelFormatTypeKey: @(pixels_), (id)kCVPixelBufferIOSurfacePropertiesKey: @{}, (id)kCVPixelBufferMetalCompatibilityKey: @YES};
    return VTDecompressionSessionCreate(nullptr, format_, (__bridge CFDictionaryRef)spec, (__bridge CFDictionaryRef)out, &cb, &vt_) == noErr;
  }
  void close() { if (!vt_) return; flush(); VTDecompressionSessionInvalidate(vt_); CFRelease(vt_); vt_ = nullptr; }
};
}  // namespace

/// The first session of a process takes a tenth of a second: better before the first video than when it is opened.
void wakeVideoToolbox(Backend& be) {
  static const uint8_t avcC[] = {0x01, 0x64, 0x00, 0x1f, 0xff, 0xe1, 0x00, 0x1b, 0x67, 0x64, 0x00, 0x1f, 0xac, 0xd9, 0x40, 0x50, 0x05, 0xba, 0x6a, 0x02, 0x02, 0x02, 0x80, 0x00, 0x00, 0x03, 0x00, 0x80, 0x00, 0x00, 0x1e, 0x07, 0x8c, 0x18, 0xcb, 0x01, 0x00, 0x05, 0x68, 0xef, 0x82, 0xbc, 0xb0, 0xfd, 0xf8, 0xf8, 0x00}; // of a 720p H.264 file
  AVFormatContext* f = avformat_alloc_context(); AVStream* s = avformat_new_stream(f, nullptr); AVCodecParameters* p = s->codecpar; p->codec_type = AVMEDIA_TYPE_VIDEO; p->codec_id = AV_CODEC_ID_H264; p->format = AV_PIX_FMT_YUV420P; p->width = 1280; p->height = 720;
  p->extradata = (uint8_t*)av_mallocz(sizeof avcC + AV_INPUT_BUFFER_PADDING_SIZE); memcpy(p->extradata, avcC, sizeof avcC); p->extradata_size = sizeof avcC; makeVtDecoder(be, s); avformat_free_context(f);
}

std::unique_ptr<PacketDecoder> makeVtDecoder(Backend& be, const AVStream* s) { auto d = std::make_unique<VtDecoder>(be); if (!d->open(s)) return nullptr; return d; }

}  // namespace lp
