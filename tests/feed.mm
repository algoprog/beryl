// SPDX-License-Identifier: AGPL-3.0
// Is video that comes piece by piece from a browser read exactly like the file it was made from?   engine/dist-test/feed CLIP...
// Each clip is packed the way web players get it (a header, then fragments) and handed over in pieces of random size; also with
// another quality from the middle on, and as a file on the web whose parts are fetched on request.
#include "../engine/src/apple/apple.h"
#include "../engine/src/media.h"
#include <filesystem>
#include <fstream>
#include <random>
using namespace lp;

struct Pic { double time; uint64_t sum; };
static uint64_t sum(const Frame& fr) {
  CVPixelBufferRef b = static_cast<const AppleFrame&>(fr).pb; CVPixelBufferLockBaseAddress(b, kCVPixelBufferLock_ReadOnly); const auto* p = (const uint8_t*)CVPixelBufferGetBaseAddressOfPlane(b, 0); const size_t stride = CVPixelBufferGetBytesPerRowOfPlane(b, 0); const size_t row = (size_t)fr.width * (fr.color.bits > 8 ? 2 : 1);
  uint64_t s = 1469598103934665603ull; for (int y = 0; y < fr.height; y += 5) for (size_t x = 0; x + 8 <= row; x += 8) { uint64_t v; memcpy(&v, p + (size_t)y * stride + x, 8); s = (s ^ v) * 1099511628211ull; } CVPixelBufferUnlockBaseAddress(b, kCVPixelBufferLock_ReadOnly); return s;
}
/// The clip as a web player gets it, from the first key picture at or after `from` on. MP4: with an edit list when it is from the beginning, else with every time `lead` seconds later.
static std::vector<uint8_t> packed(const char* path, double from, double& began, double& lead) {
  const bool webm = std::string(path).ends_with(".webm"), edit = !webm && from < 0; lead = webm || edit ? 0 : 10;
  std::vector<uint8_t> all; AVFormatContext *i = nullptr, *o = nullptr; avformat_open_input(&i, path, nullptr, nullptr); avformat_find_stream_info(i, nullptr); avformat_alloc_output_context2(&o, nullptr, webm ? "webm" : "mp4", nullptr); const int vs = av_find_best_stream(i, AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0), as = av_find_best_stream(i, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0); int to[16]; std::fill(to, to + 16, -1);
  for (int s : {as, vs}) if (s >= 0) { AVStream* n = avformat_new_stream(o, nullptr); avcodec_parameters_copy(n->codecpar, i->streams[s]->codecpar); n->codecpar->codec_tag = 0; n->time_base = i->streams[s]->time_base; to[s] = n->index; }
  auto* b = (uint8_t*)av_malloc(65536); o->pb = avio_alloc_context(b, 65536, 1, &all, nullptr, [](void* v, const uint8_t* p, int n) { auto* a = (std::vector<uint8_t>*)v; a->insert(a->end(), p, p + n); return n; }, nullptr); o->flags |= AVFMT_FLAG_CUSTOM_IO; AVDictionary* d = nullptr; if (webm) av_dict_set(&d, "cluster_time_limit", "900", 0); else { av_dict_set(&d, "movflags", edit ? "frag_keyframe+delay_moov+default_base_moof" : "frag_keyframe+empty_moov+delay_moov+default_base_moof+frag_discont+negative_cts_offsets", 0); av_dict_set(&d, "frag_duration", "700000", 0); if (!edit) { av_dict_set(&d, "avoid_negative_ts", "disabled", 0); av_dict_set(&d, "use_editlist", "0", 0); } } if (avformat_write_header(o, &d) < 0) return all; av_dict_free(&d);
  AVPacket* p = av_packet_alloc(); bool on = false; while (av_read_frame(i, p) >= 0) { const int s = p->stream_index; AVStream* is = i->streams[s]; if (s == vs && !on && (p->flags & AV_PKT_FLAG_KEY) && p->pts * av_q2d(is->time_base) >= from) { on = true; began = p->pts * av_q2d(is->time_base); } if (on && s < 16 && to[s] >= 0) { av_packet_rescale_ts(p, is->time_base, o->streams[to[s]]->time_base); const int64_t late = std::llround(lead / av_q2d(o->streams[to[s]]->time_base)); p->pts += late; p->dts += late; p->stream_index = to[s]; p->pos = -1; av_interleaved_write_frame(o, p); } else av_packet_unref(p); }
  av_write_trailer(o); av_packet_free(&p); avio_flush(o->pb); av_freep(&o->pb->buffer); avio_context_free(&o->pb); avformat_free_context(o); avformat_close_input(&i); return all;
}
static void give(Feed& f, const std::vector<uint8_t>& b, double offset, unsigned seed, bool slow) { std::mt19937 r(seed); for (size_t at = 0; at < b.size();) { const size_t n = std::min(b.size() - at, (size_t)(1 << (r() % 19)) + r() % 1000); f.append(b.data() + at, n, offset); at += n; if (slow) std::this_thread::sleep_for(std::chrono::microseconds(r() % 1500)); } }

int main(int argc, char** argv) { @autoreleasepool {
  av_log_set_level(AV_LOG_FATAL); BackendOptions o; o.resources = std::filesystem::canonical(argv[0]).parent_path().string() + "/resources"; auto be = makeBackend(o); std::string err; if (!be->load(err, [](double, const char*) {})) { puts(err.c_str()); return 1; } int bad = 0;
  for (int i = 1; i < argc; i++) @autoreleasepool {
    const std::string path = argv[i], name = path.substr(path.rfind('/') + 1); std::string says; auto note = [&](const char* what, bool ok, const std::string& more = "") { says += std::string(" | ") + what + (ok ? "" : " WRONG") + more; bad += !ok; };
    std::vector<Pic> want; { Reader r; if (!r.open(path, *be, err)) { puts(err.c_str()); return 1; } while (FramePtr f = r.next()) want.push_back({f->time, sum(*f)}); } double began = 0, lead = 0; const auto whole = packed(argv[i], -1, began, lead);
    /// Reads on from `n` until the end and compares; how many were right.
    auto compare = [&](Reader& r, size_t n, double shift, bool pictures = true) { size_t ok = 0; while (FramePtr f = r.next()) { if (n < want.size() && std::fabs(f->time - shift - want[n].time) < 2e-3 && (!pictures || sum(*f) == want[n].sum)) ok++; n++; } return ok; };
    auto late = [] { return [until = now() + 6] { return now() > until; }; }; auto of = [](size_t a, size_t b) { return " " + std::to_string(a) + " of " + std::to_string(b); };
    { auto f = Feed::make("a", nullptr); std::thread t([&] { give(*f, whole, 100, 1, true); f->end(); }); Reader r; if (r.open("feed:a", *be, err, true, 100, late())) { r.seek(100); const size_t n = compare(r, 0, 100); note("whole", n == want.size(), of(n, want.size())); } else note("whole", false, " " + err); t.join();
      const size_t mid = want.size() * 5 / 9; Reader q; const double at = now(); if (q.open("feed:a", *be, err, true, want[mid].time + 100, late())) { q.seek(want[mid].time + 100); FramePtr p = q.next(); const double ms = (now() - at) * 1000; const bool first = p && std::fabs(p->time - 100 - want[mid].time) < 2e-3 && sum(*p) == want[mid].sum; const size_t n = 1 + compare(q, mid + 1, 100); note("from the middle", first && n == want.size() - mid, of(n, want.size() - mid) + ", first after " + std::to_string((int)ms) + " ms"); } else note("from the middle", false, " " + err); r.close(); q.close(); Feed::drop("a"); }
    { double better = -1, from = 0; auto f = Feed::make("b", [&](Json j) { if (j["event"].str() == "better") better = j["time"].num(); }); give(*f, whole, 0, 2, false); f->restart(); const std::string other = argv[i == 1 ? argc - 1 : i - 1]; { const auto b = packed(other.c_str(), want.back().time * 0.4, from, lead); give(*f, b, -lead, 3, false); } f->end();
      Reader r; size_t n = 0; if (r.open("feed:b", *be, err, true, 0, late())) while (FramePtr p = r.next()) { n++; if (n > want.size() * 2) break; } const bool more = std::fabs(r.more() - from) < 0.15; Reader q; double first = -1; size_t m = 0; if (q.open("feed:b", *be, err, true, from, late())) { q.seek(from); while (FramePtr p = q.next()) { if (!m++) first = p->time; } }
      if (argc > 2) note("other quality", more && std::fabs(better - from) < 0.15 && std::fabs(first - from) < 0.05 && n < want.size() && m > 10, " from " + std::to_string(from).substr(0, 5) + " s (told " + std::to_string(better).substr(0, 5) + ", seen " + std::to_string(first).substr(0, 5) + ")," + of(n, want.size()) + " + " + std::to_string(m)); r.close(); q.close(); Feed::drop("b"); }
    { std::ifstream in(path, std::ios::binary); const std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(in)), {}); std::vector<std::thread> th; std::mutex m; int asks = 0; auto f = Feed::make("c", [&](Json j) { const auto at = (size_t)j["at"].num(), to = (size_t)j["until"].num(); std::lock_guard<std::mutex> l(m); asks++; th.emplace_back([&, at, to] { std::this_thread::sleep_for(std::chrono::milliseconds(20)); for (size_t p = at; p < to; p += 50000) if (auto x = Feed::find("c")) x->data((int64_t)p, std::vector<uint8_t>(bytes.begin() + (long)p, bytes.begin() + (long)std::min(to, p + 50000))); }); }); f->file((int64_t)bytes.size());
      Reader r; if (r.open("feed:c", *be, err, true, 0, late())) { r.seek(0); const size_t n = compare(r, 0, 0); note("web file", n == want.size(), of(n, want.size())); const size_t k = want.size() / 3; r.seek(want[k].time); FramePtr p = r.next(); note("jump", p && sum(*p) == want[k].sum, ", " + std::to_string(asks) + " requests"); } else note("web file", false, " " + err); r.close(); { std::lock_guard<std::mutex> l(m); for (auto& t : th) t.detach(); } std::this_thread::sleep_for(std::chrono::milliseconds(60)); Feed::drop("c"); }
    { auto f = Feed::make("d", nullptr); f->append(whole.data(), std::min(whole.size(), (size_t)3000), 0); const double t = now(); Reader r; const bool opened = r.open("feed:d", *be, err, true, 0, [&] { return now() - t > 0.2; }); note("stops waiting", !opened && now() - t < 0.5); Feed::drop("d"); }
    printf("%s %-14s%s\n", bad ? "BAD" : "ok ", name.c_str(), says.c_str()); fflush(stdout);
  }
  fflush(nullptr); _exit(bad ? 1 : 0);
} }
