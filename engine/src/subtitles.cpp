// SPDX-License-Identifier: AGPL-3.0
#include "subtitles.h"
#include "exporter.h"
#include "system.h"
#include <algorithm>
#include <fstream>

namespace lp {

namespace {
constexpr size_t kLargest = 64u << 20; // a text file with subtitles is never this large
constexpr double kBefore = 30; // seconds: a line that is shown at the start may have begun this much earlier

/// A file in memory, as an input for FFmpeg.
class Memory {
 public:
  explicit Memory(std::string text) : text_(std::move(text)) {
    io_ = avio_alloc_context((uint8_t*)av_malloc(1 << 15), 1 << 15, 0, this, [](void* o, uint8_t* b, int n) { auto* m = (Memory*)o; const size_t k = std::min((size_t)n, m->text_.size() - m->at_); if (!k) return AVERROR_EOF; memcpy(b, m->text_.data() + m->at_, k); m->at_ += k; return (int)k; }, nullptr,
      [](void* o, int64_t to, int how) -> int64_t { auto* m = (Memory*)o; const int64_t all = (int64_t)m->text_.size(); if (how & AVSEEK_SIZE) return all; to += how == SEEK_CUR ? (int64_t)m->at_ : how == SEEK_END ? all : 0; if (to < 0 || to > all) return AVERROR(EINVAL); m->at_ = (size_t)to; return to; });
  }
  ~Memory() { av_freep(&io_->buffer); avio_context_free(&io_); }
  AVIOContext* io() const { return io_; }
 private:
  std::string text_; size_t at_ = 0; AVIOContext* io_;
};

std::string lower(std::string s) { std::transform(s.begin(), s.end(), s.begin(), ::tolower); return s; }
std::string extension(const std::string& p) { const size_t d = p.find_last_of('.'), s = p.find_last_of('/'); return d == std::string::npos || (s != std::string::npos && d < s) ? "" : lower(p.substr(d + 1)); }

struct Input {
  AVFormatContext* f = nullptr; std::unique_ptr<Memory> text;
  ~Input() { avformat_close_input(&f); }
  /// `own`: a file with nothing but subtitles, which may be in any encoding.
  bool open(std::string path, bool own, const SubtitleSink& to, std::string& err, double fps = 0) {
    const std::string ext = extension(path); if (own && ext == "sub") { const std::string idx = path.substr(0, path.size() - 3) + "idx"; int64_t size, time; if (fileStamp(idx, size, time)) path = idx; } // VobSub comes in two files
    if (own && ext != "sup" && extension(path) != "idx") {
      std::ifstream in(path, std::ios::binary | std::ios::ate); if (!in) { err = "Can't open this file."; return false; } const auto size = (size_t)in.tellg(); if (size > kLargest) { err = "This is not a subtitle file."; return false; }
      std::vector<uint8_t> b(size); in.seekg(0); in.read((char*)b.data(), (std::streamsize)size); text = std::make_unique<Memory>(toUtf8(b, to.guess)); f = avformat_alloc_context(); f->pb = text->io(); f->flags |= AVFMT_FLAG_CUSTOM_IO;
    }
    AVDictionary* o = nullptr; if (own && fps > 0) av_dict_set(&o, "subfps", std::to_string(fps).c_str(), 0); int r = avformat_open_input(&f, path.c_str(), nullptr, &o); av_dict_free(&o); if (r < 0) { f = nullptr; err = own ? "This subtitle file could not be read." : "Can't open this file: " + avErr(r); return false; }
    if (own || !f->nb_streams) if ((r = avformat_find_stream_info(f, nullptr)) < 0) { err = "Can't read this file: " + avErr(r); return false; }
    return true;
  }
};

/// PNG of a picture whose dots are numbers of colours.
bool png(const AVSubtitleRect* r, std::vector<uint8_t>& out) {
  const AVCodec* c = avcodec_find_encoder(AV_CODEC_ID_PNG); if (!c || r->w <= 0 || r->h <= 0 || !r->data[0] || !r->data[1]) return false; AVCodecContext* e = avcodec_alloc_context3(c); e->width = r->w; e->height = r->h; e->pix_fmt = AV_PIX_FMT_RGBA; e->time_base = {1, 1}; e->compression_level = 1;
  AVFrame* f = av_frame_alloc(); AVPacket* p = av_packet_alloc(); f->width = r->w; f->height = r->h; f->format = AV_PIX_FMT_RGBA; bool ok = false;
  if (avcodec_open2(e, c, nullptr) >= 0 && av_frame_get_buffer(f, 0) >= 0) {
    auto* colours = (const uint32_t*)r->data[1]; for (int y = 0; y < r->h; y++) { const uint8_t* s = r->data[0] + y * r->linesize[0]; uint8_t* d = f->data[0] + y * f->linesize[0]; for (int x = 0; x < r->w; x++, d += 4) { const uint32_t v = s[x] < r->nb_colors ? colours[s[x]] : 0; d[0] = (uint8_t)(v >> 16); d[1] = (uint8_t)(v >> 8); d[2] = (uint8_t)v; d[3] = (uint8_t)(v >> 24); } }
    if (avcodec_send_frame(e, f) >= 0 && avcodec_send_frame(e, nullptr) >= 0 && avcodec_receive_packet(e, p) >= 0) { out.assign(p->data, p->data + p->size); ok = true; }
  }
  av_frame_free(&f); av_packet_free(&p); avcodec_free_context(&e); return ok;
}
}  // namespace

std::string toUtf8(const std::vector<uint8_t>& b, const std::function<std::string(const std::vector<uint8_t>&)>& guess) {
  const size_t n = b.size(); if (n >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF) return std::string((const char*)&b[3], n - 3);
  if (n >= 2 && ((b[0] == 0xFF && b[1] == 0xFE) || (b[0] == 0xFE && b[1] == 0xFF))) { // UTF-16
    const bool big = b[0] == 0xFE; std::string o; auto at = [&](size_t i) { return (uint32_t)(big ? b[i] << 8 | b[i + 1] : b[i + 1] << 8 | b[i]); };
    for (size_t i = 2; i + 1 < n; i += 2) { uint32_t c = at(i); if (c >= 0xD800 && c < 0xDC00 && i + 3 < n) { c = 0x10000 + ((c - 0xD800) << 10) + (at(i + 2) - 0xDC00); i += 2; } if (c < 0x80) o += (char)c; else if (c < 0x800) { o += (char)(0xC0 | c >> 6); o += (char)(0x80 | (c & 63)); } else if (c < 0x10000) { o += (char)(0xE0 | c >> 12); o += (char)(0x80 | ((c >> 6) & 63)); o += (char)(0x80 | (c & 63)); } else { o += (char)(0xF0 | c >> 18); o += (char)(0x80 | ((c >> 12) & 63)); o += (char)(0x80 | ((c >> 6) & 63)); o += (char)(0x80 | (c & 63)); } }
    return o;
  }
  size_t i = 0; while (i < n) { const uint8_t c = b[i]; const size_t k = c < 0x80 ? 1 : c >= 0xC2 && c < 0xE0 ? 2 : c >= 0xE0 && c < 0xF0 ? 3 : c >= 0xF0 && c < 0xF5 ? 4 : 0; if (!k || i + k > n) break; size_t j = 1; while (j < k && (b[i + j] & 0xC0) == 0x80) j++; if (j < k) break; i += k; }
  if (i + 3 >= n) return std::string((const char*)b.data(), n); std::string s = guess ? guess(b) : ""; if (s.empty()) for (uint8_t c : b) { if (c < 0x80) s += (char)c; else { s += (char)(0xC0 | c >> 6); s += (char)(0x80 | (c & 63)); } } return s;
}

const char* subtitleKind(AVCodecID id) {
  if (id == AV_CODEC_ID_ASS || id == AV_CODEC_ID_SSA) return "ass"; const AVCodecDescriptor* d = avcodec_descriptor_get(id); if (!d || !avcodec_find_decoder(id)) return "";
  return d->props & AV_CODEC_PROP_BITMAP_SUB ? "picture" : d->props & AV_CODEC_PROP_TEXT_SUB ? "text" : "";
}

std::string plainText(const std::string& line) {
  size_t at = 0; for (int i = 0; i < 8; i++) { at = line.find(',', at); if (at == std::string::npos) return ""; at++; } std::string o;
  for (size_t i = at; i < line.size(); i++) { if (line[i] == '{') { const size_t e = line.find('}', i); if (e == std::string::npos) break; if (const size_t p = line.find("\\p", i); p < e && p + 2 < e && line[p + 2] >= '1' && line[p + 2] <= '9') return ""; i = e; } else if (line[i] == '\\' && i + 1 < line.size() && strchr("Nnh", line[i + 1])) { o += ' '; i++; } else o += line[i]; }
  return o;
}

bool readSubtitles(const SubtitleSource& of, const SubtitleSink& to, const std::atomic<bool>& stop, std::string& err) {
  const bool own = of.own; const double from = of.from; int index = of.index; Input in; if (!in.open(of.path, own, to, err, of.fps)) return false; AVFormatContext* f = in.f; if (own && index < 0) index = av_find_best_stream(f, AVMEDIA_TYPE_SUBTITLE, -1, -1, nullptr, 0);
  if (index < 0 || index >= (int)f->nb_streams || f->streams[index]->codecpar->codec_type != AVMEDIA_TYPE_SUBTITLE) { err = "There are no subtitles in this file."; return false; }
  AVStream* s = f->streams[index]; const std::string kind = subtitleKind(s->codecpar->codec_id); const AVCodec* c = avcodec_find_decoder(s->codecpar->codec_id); if (kind.empty() || !c) { err = "This kind of subtitles can't be shown."; return false; }
  for (unsigned i = 0; i < f->nb_streams; i++) if ((int)i != index) f->streams[i]->discard = AVDISCARD_ALL;
  AVCodecContext* d = avcodec_alloc_context3(c); avcodec_parameters_to_context(d, s->codecpar); d->pkt_timebase = s->time_base; AVPacket* p = av_packet_alloc(); struct Free { AVCodecContext*& d; AVPacket*& p; ~Free() { avcodec_free_context(&d); av_packet_free(&p); } } freeAll{d, p};
  if (int r = avcodec_open2(d, c, nullptr); r < 0) { err = "These subtitles can't be read: " + avErr(r); return false; }
  Json head = Json::object({{"kind", kind}}); if (kind == "ass") head.set("header", d->subtitle_header ? std::string((const char*)d->subtitle_header, (size_t)d->subtitle_header_size) : ""); to.head(head);

  Json lines = Json::array(); double said = now(); auto flush = [&] { if (!lines.items().empty()) to.lines(lines); lines = Json::array(); said = now(); };
  // Blu-ray only says when the next picture comes, television gives a time after which a picture goes at the latest: both wait here for the next one.
  const bool atMost = s->codecpar->codec_id == AV_CODEC_ID_DVB_SUBTITLE; std::vector<SubtitlePicture> open; auto close = [&](double at) { for (auto& x : open) { x.to = std::max(x.from + 0.05, x.to > x.from ? std::min(x.to, at) : at); to.picture(x); } open.clear(); };
  auto take = [&] {
    if (p->pts == AV_NOPTS_VALUE) p->pts = p->dts; AVSubtitle sub{}; int got = 0; if (avcodec_decode_subtitle2(d, &sub, &got, p) < 0 || !got) return; const double at = p->pts * av_q2d(s->time_base), a = at + sub.start_display_time / 1000.;
    const bool ends = sub.end_display_time && sub.end_display_time != UINT32_MAX; const double b = ends ? at + sub.end_display_time / 1000. : p->duration > 0 ? at + p->duration * av_q2d(s->time_base) : 0; if (kind == "picture") close(a);
    for (unsigned i = 0; i < sub.num_rects; i++) {
      const AVSubtitleRect* r = sub.rects[i];
      if (r->ass && *r->ass) lines.push(Json::array().push(a).push(b > a ? b : a + 4).push(r->ass));
      else if (kind == "picture") { SubtitlePicture x; x.from = a; x.to = b; x.canvasWidth = d->width; x.canvasHeight = d->height; x.x = r->x; x.y = r->y; x.width = r->w; x.height = r->h; if (!png(r, x.png)) continue; if (b > a && !atMost) to.picture(x); else open.push_back(std::move(x)); }
    }
    avsubtitle_free(&sub); if (lines.items().size() >= 200 || now() - said > 0.15) flush();
  };

  double first = 1e18; int64_t begin = INT64_MAX; const double start = f->start_time != AV_NOPTS_VALUE ? f->start_time / (double)AV_TIME_BASE : 0; const bool later = !own && from > start + kBefore + 5;
  if (later) { const int64_t t = (int64_t)((from - kBefore) * AV_TIME_BASE); if (avformat_seek_file(f, -1, INT64_MIN, t, t, 0) < 0) av_seek_frame(f, -1, t, AVSEEK_FLAG_BACKWARD); begin = f->pb ? avio_tell(f->pb) : INT64_MAX; }
  for (int pass = later ? 0 : 1; pass < 2 && !stop; pass++) {
    if (pass && later) { flush(); close(1e6); avcodec_flush_buffers(d); const int64_t t = (int64_t)(start * AV_TIME_BASE); if (avformat_seek_file(f, -1, INT64_MIN, t, t, 0) < 0 && av_seek_frame(f, -1, t, AVSEEK_FLAG_BACKWARD) < 0) break; }
    while (!stop && av_read_frame(f, p) >= 0) {
      if (p->stream_index == index) { const double at = (p->pts != AV_NOPTS_VALUE ? p->pts : p->dts) * av_q2d(s->time_base); if (!pass) first = std::min(first, at); else if (later && at >= first - 1e-6) { av_packet_unref(p); break; } take(); }
      av_packet_unref(p); if (pass && later && f->pb && avio_tell(f->pb) > begin + (8 << 20) && first < 1e18 && !strstr(f->iformat->name, "mp4")) break; // the rest was read before
    }
  }
  flush(); close(later && first < 1e18 ? first : 1e6); return true; // what was open at the place where the first pass began ended there
}

bool attachment(const std::string& path, int index, std::vector<uint8_t>& out) {
  std::string err; Input in; if (!in.open(path, false, {}, err) || index < 0 || index >= (int)in.f->nb_streams) return false; const AVCodecParameters* q = in.f->streams[index]->codecpar; if (q->codec_type != AVMEDIA_TYPE_ATTACHMENT || q->extradata_size <= 0) return false; out.assign(q->extradata, q->extradata + q->extradata_size); return true;
}

bool join(JoinOptions& o, const std::function<void(double)>& progress, const std::atomic<bool>& stop, std::string& err) {
  if (o.sound) { Input in; if (o.inputs.empty() || !in.open(o.inputs[0], false, {}, err)) return false; avformat_find_stream_info(in.f, nullptr); const int i = av_find_best_stream(in.f, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0); if (i < 0) { err = "This video has no sound."; return false; } o.output += in.f->streams[i]->codecpar->codec_id == AV_CODEC_ID_MP3 ? ".mp3" : ".m4a"; }
  const std::string ext = extension(o.output), part = o.output + ".part." + ext; AVFormatContext* out = nullptr; int r = avformat_alloc_output_context2(&out, nullptr, ext == "mkv" ? "matroska" : ext == "mov" ? "mov" : ext == "m4a" ? "ipod" : ext == "webm" ? "webm" : ext == "mp3" ? "mp3" : "mp4", part.c_str()); if (r < 0) { err = "Can't make this kind of file."; return false; }
  struct Source { AVFormatContext* f = nullptr; std::vector<int> to; AVPacket* p = nullptr; bool over = false; double base = 0; }; std::vector<Source> in; bool header = false; std::unique_ptr<AudioTranscoder> again; // for sound that such a file can't hold
  auto done = [&](bool ok) { for (auto& x : in) { avformat_close_input(&x.f); av_packet_free(&x.p); } if (out->pb) avio_closep(&out->pb); avformat_free_context(out); if (ok && !replaceFile(part, o.output)) { err = "Can't write the file."; ok = false; } if (!ok) removeFile(part); return ok; };
  auto fail = [&](const std::string& what) { err = what; return done(false); }; bool video = false; double length = 0;
  for (auto& path : o.inputs) {
    in.emplace_back(); Source& x = in.back(); x.p = av_packet_alloc(); if ((r = avformat_open_input(&x.f, path.c_str(), nullptr, nullptr)) < 0) { x.f = nullptr; return fail("Can't open the downloaded file: " + avErr(r)); } x.f->flags |= AVFMT_FLAG_GENPTS; if ((r = avformat_find_stream_info(x.f, nullptr)) < 0) return fail("Can't read the downloaded file: " + avErr(r));
    x.base = x.f->start_time != AV_NOPTS_VALUE ? x.f->start_time / (double)AV_TIME_BASE : 0; length = std::max(length, x.f->duration > 0 ? x.f->duration / (double)AV_TIME_BASE : 0); const int best = av_find_best_stream(x.f, AVMEDIA_TYPE_VIDEO, -1, -1, nullptr, 0); if (!o.title.empty()) av_dict_set(&out->metadata, "title", o.title.c_str(), 0);
    for (unsigned i = 0; i < x.f->nb_streams; i++) {
      AVStream* s = x.f->streams[i]; const auto type = s->codecpar->codec_type; const bool cover = s->disposition & AV_DISPOSITION_ATTACHED_PIC; bool want = type == AVMEDIA_TYPE_AUDIO || (type == AVMEDIA_TYPE_VIDEO && (int)i == best && !video && !cover) || (type == AVMEDIA_TYPE_SUBTITLE && ext == "mkv"); if (o.sound) want = type == AVMEDIA_TYPE_AUDIO && (int)i == av_find_best_stream(x.f, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
      if (want && o.sound && s->codecpar->codec_id != AV_CODEC_ID_MP3 && s->codecpar->codec_id != AV_CODEC_ID_AAC && s->codecpar->codec_id != AV_CODEC_ID_ALAC) {
        again = std::make_unique<AudioTranscoder>(); std::string e; if (!again->open(s, out->oformat->flags & AVFMT_GLOBALHEADER, e)) return fail("The sound can't be taken out: " + e + "."); AVStream* t = avformat_new_stream(out, nullptr); avcodec_parameters_from_context(t->codecpar, again->encoder()); t->time_base = again->encoder()->time_base; av_dict_copy(&t->metadata, s->metadata, 0); x.to.push_back(t->index); continue;
      }
      if (want && avformat_query_codec(out->oformat, s->codecpar->codec_id, FF_COMPLIANCE_EXPERIMENTAL) == 0) return fail(std::string("A ") + (ext == "mp4" ? "MP4" : ext) + " file can't hold " + avcodec_get_name(s->codecpar->codec_id) + "."); x.to.push_back(want ? (int)out->nb_streams : -1); if (!want) { s->discard = AVDISCARD_ALL; continue; }
      if (type == AVMEDIA_TYPE_VIDEO) video = true; AVStream* t = avformat_new_stream(out, nullptr); avcodec_parameters_copy(t->codecpar, s->codecpar); t->codecpar->codec_tag = ext != "mkv" && s->codecpar->codec_id == AV_CODEC_ID_HEVC ? MKTAG('h', 'v', 'c', '1') : 0; t->time_base = s->time_base; t->avg_frame_rate = s->avg_frame_rate; t->sample_aspect_ratio = s->sample_aspect_ratio; t->disposition = s->disposition; av_dict_copy(&t->metadata, s->metadata, 0);
    }
  }
  if (!out->nb_streams) return fail("There is neither video nor sound in it."); if ((r = avio_open(&out->pb, part.c_str(), AVIO_FLAG_WRITE)) < 0) return fail("Can't create the file: " + avErr(r));
  AVDictionary* m = nullptr; if (ext == "mp4" || ext == "mov" || ext == "m4a") av_dict_set(&m, "movflags", "+faststart", 0); r = avformat_write_header(out, &m); av_dict_free(&m); if (r < 0) return fail("These streams don't fit into one file: " + avErr(r)); header = true;
  auto next = [&](Source& x) { while (true) { av_packet_unref(x.p); if (av_read_frame(x.f, x.p) < 0) { x.over = true; return; } if ((size_t)x.p->stream_index < x.to.size() && x.to[(size_t)x.p->stream_index] >= 0) return; } }; for (auto& x : in) next(x);
  auto encoded = [&](AVStream* t) { return [&, t](AVPacket* q) { av_packet_rescale_ts(q, again->encoder()->time_base, t->time_base); q->stream_index = t->index; if (const int e = av_interleaved_write_frame(out, q); e < 0) r = e; }; };
  auto when = [](const Source& x) { const int64_t t = x.p->dts != AV_NOPTS_VALUE ? x.p->dts : x.p->pts; return t == AV_NOPTS_VALUE ? -1e9 : t * av_q2d(x.f->streams[x.p->stream_index]->time_base) - x.base; }; double said = 0;
  while (!stop) {
    Source* x = nullptr; for (auto& y : in) if (!y.over && (!x || when(y) < when(*x))) x = &y; if (!x) break; const double at = when(*x); AVStream *s = x->f->streams[x->p->stream_index], *t = out->streams[x->to[(size_t)x->p->stream_index]];
    const int64_t base = (int64_t)std::llround(x->base / av_q2d(s->time_base)); if (x->p->pts != AV_NOPTS_VALUE) x->p->pts -= base; if (x->p->dts != AV_NOPTS_VALUE) x->p->dts -= base;
    if (again) { again->feed(x->p, encoded(t)); if (r < 0) return fail("Can't write the file: " + avErr(r)); if (now() - said > 0.25 && length > 0) { said = now(); progress(clampv(at / length, 0., 1.)); } next(*x); if (x->over) again->feed(nullptr, encoded(t)); continue; }
    av_packet_rescale_ts(x->p, s->time_base, t->time_base); x->p->stream_index = t->index; x->p->pos = -1;
    if ((r = av_interleaved_write_frame(out, x->p)) < 0) return fail("Can't write the file: " + avErr(r)); if (now() - said > 0.25 && length > 0) { said = now(); progress(clampv(at / length, 0., 1.)); } next(*x);
  }
  if (stop) return fail("Stopped."); if (header && (r = av_write_trailer(out)) < 0) return fail("Can't finish the file: " + avErr(r)); return done(true);
}

}  // namespace lp
