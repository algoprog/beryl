// SPDX-License-Identifier: AGPL-3.0
// Are the engine's pictures exactly those of the file?   engine/dist-test/reader CLIP...
// Compares the reader (the system's decoder, with FFmpeg taking over half way, and after jumps) with FFmpeg's plain decoder on the CPU.
#include "../engine/src/apple/apple.h"
#include <filesystem>
using namespace lp;

struct Pic { int64_t pts; double time; uint64_t sum; };
static uint64_t sum(const uint8_t* p, size_t stride, int w, int h, int bytes, int shift) {
  uint64_t s = 1469598103934665603ull; for (int y = 0; y < h; y += 3) for (int x = 0; x < w; x++) { const uint32_t v = bytes == 2 ? ((const uint16_t*)(p + (size_t)y * stride))[x] >> shift : p[(size_t)y * stride + (size_t)x]; s = (s ^ v) * 1099511628211ull; } return s;
}
static uint64_t sum(const Frame& fr) {
  CVPixelBufferRef b = static_cast<const AppleFrame&>(fr).pb; CVPixelBufferLockBaseAddress(b, kCVPixelBufferLock_ReadOnly); const int bytes = fr.color.bits > 8 ? 2 : 1;
  const uint64_t s = sum((const uint8_t*)CVPixelBufferGetBaseAddressOfPlane(b, 0), CVPixelBufferGetBytesPerRowOfPlane(b, 0), fr.width, fr.height, bytes, 6); CVPixelBufferUnlockBaseAddress(b, kCVPixelBufferLock_ReadOnly); return s;
}
static std::vector<Pic> plain(const char* path) {
  std::vector<Pic> r; AVFormatContext* f = nullptr; if (avformat_open_input(&f, path, nullptr, nullptr) < 0) return r; avformat_find_stream_info(f, nullptr); const int vs = av_find_best_stream(f, AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0); AVStream* s = f->streams[vs];
  const AVCodec* c = avcodec_find_decoder(s->codecpar->codec_id); AVCodecContext* d = avcodec_alloc_context3(c); avcodec_parameters_to_context(d, s->codecpar); d->pkt_timebase = s->time_base; d->thread_count = 0; avcodec_open2(d, c, nullptr); AVPacket* p = av_packet_alloc(); AVFrame* q = av_frame_alloc(); bool end = false;
  while (!end) { end = av_read_frame(f, p) < 0; if (!end && p->stream_index != vs) { av_packet_unref(p); continue; } avcodec_send_packet(d, end ? nullptr : p); av_packet_unref(p); while (avcodec_receive_frame(d, q) >= 0) { const int bytes = av_pix_fmt_desc_get((AVPixelFormat)q->format)->comp[0].depth > 8 ? 2 : 1; r.push_back({q->best_effort_timestamp, q->best_effort_timestamp * av_q2d(s->time_base), sum(q->data[0], (size_t)q->linesize[0], q->width, q->height, bytes, 0)}); av_frame_unref(q); } }
  av_packet_free(&p); av_frame_free(&q); avcodec_free_context(&d); avformat_close_input(&f); return r;
}
int main(int argc, char** argv) { @autoreleasepool {
  av_log_set_level(AV_LOG_FATAL); BackendOptions o; o.resources = std::filesystem::canonical(argv[0]).parent_path().string() + "/resources"; auto be = makeBackend(o); std::string err; if (!be->load(err, [](double, const char*) {})) { puts(err.c_str()); return 1; } int bad = 0;
  for (int i = 1; i < argc; i++) @autoreleasepool {
    const char* name = strrchr(argv[i], '/') ? strrchr(argv[i], '/') + 1 : argv[i]; const auto want = plain(argv[i]); std::string says; const bool exact = strcmp(name, "prores.mov") != 0; // (the two ProRes decoders round differently)
    auto same = [&](const Pic& w, const Frame& f) { return w.pts == f.pts && (!exact || w.sum == sum(f)); };
    auto all = [&](const char* what, bool keep) { Reader r; const double t = now(); size_t n = 0, wrong = 0; if (!r.open(argv[i], *be, err, keep)) { says += " | " + std::string(what) + ": " + err; bad++; return; } while (FramePtr f = r.next()) { if (n >= want.size() || !same(want[n], *f) || f->index != (int64_t)n) wrong++; n++; } const double s = now() - t; char b[160]; snprintf(b, sizeof b, " | %s %zu of %zu%s, %.0f/s", what, n, want.size(), wrong ? (", " + std::to_string(wrong) + " WRONG").c_str() : "", n / s); says += b; if (wrong || n != want.size()) bad++; };
    all("all", false); setenv("LADA_VT_FAIL", std::to_string(want.size() / 3).c_str(), 1); all("switch", false); unsetenv("LADA_VT_FAIL");
    int off = 0; double slowest = 0, total = 0; const int N = 24; std::string where;
    for (int k = 0; k < N; k++) { const Pic& to = want[(size_t)(k * 7919 + 3) % want.size()]; Reader r; const double t = now(); if (!r.open(argv[i], *be, err, true)) { off++; continue; } r.seek(to.time); size_t at = (size_t)(&to - want.data()); bool ok = true; for (int j = 0; j < 3 && at + (size_t)j < want.size(); j++) { FramePtr f = r.next(); if (j == 0) { const double ms = (now() - t) * 1000; slowest = std::max(slowest, ms); total += ms; } if (!f || !same(want[at + (size_t)j], *f)) { ok = false; if (where.empty()) where = " (first at " + std::to_string(to.time) + (f ? ", got " + std::to_string(f->time) : ", got nothing") + ")"; } } off += !ok; }
    char b[160]; snprintf(b, sizeof b, " | jumps %d of %d right, %.0f ms, at most %.0f", N - off, N, total / N, slowest); says += b + where; bad += off > 0; closeKept(); printf("%s %-14s%s\n", bad ? "BAD" : "ok ", name, says.c_str()); fflush(stdout);
  }
  return bad ? 1 : 0;
} }
