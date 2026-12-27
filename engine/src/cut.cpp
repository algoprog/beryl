// SPDX-License-Identifier: AGPL-3.0
#include "cut.h"
#include "exporter.h"
#include "system.h"

namespace lp {

namespace {
struct Track { AVStream* out = nullptr; std::unique_ptr<AudioTranscoder> audio; std::unique_ptr<TextTranscoder> text; int64_t last = AV_NOPTS_VALUE; /* when the packet before is decoded */ bool begun = false, over = false; };

/// A file that is read. There are two for a video on the web whose sound comes from elsewhere.
struct Source {
  AVFormatContext* f = nullptr; std::vector<Track> tracks; double base = 0; /* what its clock says at the beginning */ std::deque<AVPacket*> ahead; bool over = false;
  ~Source() { for (auto* p : ahead) av_packet_free(&p); avformat_close_input(&f); }
  double unit(const AVPacket* p) const { return av_q2d(f->streams[p->stream_index]->time_base); }
  /// Seconds from the beginning at which a packet is shown, and at which it is decoded.
  double shown(const AVPacket* p) const { return (double)(p->pts != AV_NOPTS_VALUE ? p->pts : p->dts) * unit(p) - base; }
  double decoded(const AVPacket* p) const { return (double)(p->dts != AV_NOPTS_VALUE ? p->dts : p->pts) * unit(p) - base; }
  /// Reads on. Null at the end.
  AVPacket* read() {
    AVPacket* p = av_packet_alloc(); while (true) { const int r = av_read_frame(f, p); if (r == AVERROR(EAGAIN)) continue; if (r < 0) { av_packet_free(&p); over = true; return nullptr; } if ((size_t)p->stream_index < tracks.size() && (p->pts != AV_NOPTS_VALUE || p->dts != AV_NOPTS_VALUE)) return p; av_packet_unref(p); }
  }
  /// The next packet, without taking it.
  AVPacket* next() { if (ahead.empty() && !over) if (AVPacket* p = read()) ahead.push_back(p); return ahead.empty() ? nullptr : ahead.front(); }
  /// After a jump some files do not say when the first pictures are decoded: one after the other, before the first one of which it is known.
  void settle(int stream) {
    std::vector<AVPacket*> early; int64_t known = INT64_MAX, step = 0; for (auto* p : ahead) if (p->stream_index == stream) { if (!step) step = std::max<int64_t>(1, p->duration); if (p->dts != AV_NOPTS_VALUE) { known = p->dts; break; } early.push_back(p); }
    if (known == INT64_MAX) for (auto* p : early) known = std::min(known, p->pts); for (size_t i = 0; i < early.size(); i++) early[i]->dts = known - (int64_t)(early.size() - i) * step;
  }
};
/// What a program noted about the whole file does not hold for a part of it.
void tidy(AVDictionary** d) {
  const AVDictionaryEntry* e = nullptr; std::vector<std::string> gone; while ((e = av_dict_iterate(*d, e))) for (const char* k : {"timecode", "DURATION", "NUMBER_OF_", "BPS", "_STATISTICS", "major_brand", "minor_version", "compatible_brands"}) if (!strncmp(e->key, k, strlen(k))) gone.push_back(e->key); for (auto& k : gone) av_dict_set(d, k.c_str(), nullptr, 0);
}
bool noted(const AVStream* s, const char* key) { return av_dict_get(s->metadata, key, nullptr, 0); }
}  // namespace

bool cut(const CutOptions& o, const std::function<void(double)>& progress, const std::atomic<bool>& stop, double& early, std::string& err) {
  const std::string ext = extension(o.output), part = o.output + ".part." + ext, kind = ext == "mkv" ? "An MKV" : ext == "webm" ? "A WebM" : ext == "mov" ? "A MOV" : "An MP4"; const bool hides = ext != "mkv" && ext != "webm"; // it can say from where on it is to be played
  const double from = std::max(0., o.start), to = o.end > 0 ? o.end : 1e18; early = 0; const std::function<bool()> stopped = [&] { return stop.load(); }; std::vector<std::unique_ptr<Source>> in; std::vector<std::string> paths{pictureOf(o.input)}; if (soundOf(o.input) != paths[0]) paths.push_back(soundOf(o.input));
  for (auto& p : paths) { auto x = std::make_unique<Source>(); if (!(x->f = openInput(p, err, nullptr, &stopped))) return false; x->base = x->f->start_time != AV_NOPTS_VALUE ? (double)x->f->start_time / AV_TIME_BASE : 0; x->tracks.resize(x->f->nb_streams); in.push_back(std::move(x)); }
  Source& film = *in[0]; const int video = videoStream(film.f); if (video < 0) { err = "There is no video in this file."; return false; }

  // It begins with the last whole picture before the start: the one that is on the screen at the start needs all that came since.
  if (from > 0) seekToKey(film.f, video, film.base + from + 1e-4); double whole = NAN, first = NAN;
  while (AVPacket* p = stop ? nullptr : film.read()) {
    film.ahead.push_back(p); if (p->stream_index != video) continue; const double at = film.shown(p); if (std::isnan(whole)) { if (!(p->flags & AV_PKT_FLAG_KEY)) continue; whole = first = at; } if (at >= whole && at <= from + 1e-4) first = std::max(first, at); if (p->dts != AV_NOPTS_VALUE ? film.decoded(p) > from : at > from + 3) break;
  }
  if (std::isnan(whole)) { err = stop ? "Stopped." : "No pictures could be read from this part."; return false; } film.settle(video); const double zero = std::min(hides ? first : whole, from) /* where the new file's clock begins */; early = std::max(0., std::min(first, from) - zero);
  if (in.size() > 1 && from > 0) { Source& x = *in[1]; if (const int i = av_find_best_stream(x.f, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0); i >= 0) av_seek_frame(x.f, i, (int64_t)((x.base + whole - 0.2) / av_q2d(x.f->streams[i]->time_base)), AVSEEK_FLAG_BACKWARD); }

  AVFormatContext* out = nullptr; int r = avformat_alloc_output_context2(&out, nullptr, ext == "mkv" ? "matroska" : ext == "webm" ? "webm" : ext == "mov" ? "mov" : "mp4", part.c_str()); if (r < 0) { err = "Can't make this kind of file."; return false; } out->strict_std_compliance = FF_COMPLIANCE_EXPERIMENTAL; out->avoid_negative_ts = AVFMT_AVOID_NEG_TS_DISABLED;
  auto done = [&](bool ok) { if (out->pb) avio_closep(&out->pb); avformat_free_context(out); if (ok && !replaceFile(part, o.output)) { err = "The finished file can't get its name. Is the old one open somewhere?"; ok = false; } if (!ok) removeFile(part); return ok; }; auto fail = [&](const std::string& what) { err = what; return done(false); };
  int sounds = 0; std::string lost; // sound that it can't hold
  for (auto& x : in) for (unsigned i = 0; i < x->f->nb_streams; i++) {
    AVStream* s = x->f->streams[i]; s->discard = AVDISCARD_ALL; const auto type = s->codecpar->codec_type; const AVCodecID id = s->codecpar->codec_id; Track& t = x->tracks[i]; const bool picture = x.get() == &film && (int)i == video, holds = avformat_query_codec(out->oformat, id, FF_COMPLIANCE_EXPERIMENTAL) != 0;
    if (!picture && type != AVMEDIA_TYPE_AUDIO && type != AVMEDIA_TYPE_SUBTITLE && !(type == AVMEDIA_TYPE_ATTACHMENT && ext == "mkv" && noted(s, "filename") && noted(s, "mimetype"))) continue;
    if (picture && !holds) return fail(kind + " file can't hold this kind of video (" + avcodec_get_name(id) + ")."); if (type == AVMEDIA_TYPE_SUBTITLE && !holds) { t.text = std::make_unique<TextTranscoder>(); if (ext == "webm" || !t.text->open(s, hides ? AV_CODEC_ID_MOV_TEXT : AV_CODEC_ID_SUBRIP)) { t.text.reset(); logf("subtitle track %u left out: %s can't hold it", i, ext.c_str()); continue; } }
    if (type == AVMEDIA_TYPE_AUDIO && !holds) { t.audio = std::make_unique<AudioTranscoder>(); std::string e; if (ext == "webm" || !t.audio->open(s, out->oformat->flags & AVFMT_GLOBALHEADER, e)) { t.audio.reset(); lost = avcodec_get_name(id); continue; } }
    t.out = avformat_new_stream(out, nullptr); s->discard = AVDISCARD_DEFAULT; if (type == AVMEDIA_TYPE_AUDIO) sounds++; t.out->disposition = s->disposition; av_dict_copy(&t.out->metadata, s->metadata, 0); tidy(&t.out->metadata);
    if (t.audio) { avcodec_parameters_from_context(t.out->codecpar, t.audio->encoder()); t.out->time_base = t.audio->encoder()->time_base; continue; } if (t.text) { avcodec_parameters_from_context(t.out->codecpar, t.text->encoder()); t.out->time_base = s->time_base; continue; }
    avcodec_parameters_copy(t.out->codecpar, s->codecpar); t.out->time_base = s->time_base; t.out->avg_frame_rate = s->avg_frame_rate; t.out->r_frame_rate = s->r_frame_rate; t.out->sample_aspect_ratio = s->sample_aspect_ratio;
    auto* tags = out->oformat->codec_tag; uint32_t& tag = t.out->codecpar->codec_tag; uint32_t usual = 0; if (tags && av_codec_get_id(tags, tag) != id && av_codec_get_tag2(tags, id, &usual)) tag = 0; if (hides && id == AV_CODEC_ID_HEVC && (!tag || tag == MKTAG('h', 'e', 'v', '1'))) tag = MKTAG('h', 'v', 'c', '1'); // with the other one Apple's programs show nothing
  }
  if (!sounds && !lost.empty()) return fail(kind + " file can't hold the sound of this video (" + lost + ")."); av_dict_copy(&out->metadata, film.f->metadata, 0); tidy(&out->metadata);
  if (const unsigned n = film.f->nb_chapters; n > 1) { out->chapters = (AVChapter**)av_calloc(n, sizeof(AVChapter*)); for (unsigned i = 0; i < n; i++) {
    const AVChapter* a = film.f->chapters[i]; const double tb = av_q2d(a->time_base), b = std::max((double)a->start * tb - film.base, zero), e = std::min((double)a->end * tb - film.base, to); if (e < b + 0.05) continue;
    auto* c = (AVChapter*)av_mallocz(sizeof(AVChapter)); c->id = a->id; c->time_base = {1, 1000}; c->start = std::llround((b - zero) * 1000); c->end = std::llround((e - zero) * 1000); av_dict_copy(&c->metadata, a->metadata, 0); out->chapters[out->nb_chapters++] = c;
  } }
  if ((r = avio_open(&out->pb, part.c_str(), AVIO_FLAG_WRITE)) < 0) return fail("Can't create the file: " + avErr(r)); AVDictionary* m = nullptr; if (hides) av_dict_set(&m, "movflags", "+faststart", 0); r = avformat_write_header(out, &m); av_dict_free(&m); if (r < 0) return fail(kind + " file can't hold these tracks: " + avErr(r));

  auto put = [&](AVPacket* p, AVRational tb, const Source& x, Track& t) {
    const int64_t d = std::llround((zero + x.base) / av_q2d(tb)); if (p->pts != AV_NOPTS_VALUE) p->pts -= d; if (p->dts != AV_NOPTS_VALUE) p->dts -= d; av_packet_rescale_ts(p, tb, t.out->time_base); if (p->dts == AV_NOPTS_VALUE) p->dts = p->pts; if (p->pts == AV_NOPTS_VALUE) p->pts = p->dts;
    // One after the other, and nothing is shown before it is decoded. When a file breaks that, the time it is shown at counts.
    const int64_t least = t.last == AV_NOPTS_VALUE ? INT64_MIN : t.last + !(out->oformat->flags & AVFMT_TS_NONSTRICT); p->dts = std::max(std::min(p->dts, p->pts), least); p->pts = std::max(p->pts, p->dts); t.last = p->dts; p->stream_index = t.out->index; p->pos = -1; if (const int e = av_interleaved_write_frame(out, p); e < 0) r = e;
  };
  std::vector<AVPacket*> held; auto drop = [&] { for (auto* p : held) av_packet_free(&p); held.clear(); }; // pictures after the end: one before it may need them
  const double length = std::min(to, film.f->duration > 0 ? (double)film.f->duration / AV_TIME_BASE : to) - zero; double said = 0; auto over = [&] { for (auto& x : in) for (size_t i = 0; i < x->tracks.size(); i++) if (const auto type = x->f->streams[i]->codecpar->codec_type; x->tracks[i].out && !x->tracks[i].over && (type == AVMEDIA_TYPE_VIDEO || type == AVMEDIA_TYPE_AUDIO)) return false; return true; };
  while (!stop && r >= 0) {
    Source* x = nullptr; for (auto& y : in) if (AVPacket* p = y->next()) if (!x || y->decoded(p) < x->decoded(x->ahead.front())) x = y.get(); if (!x) break; AVPacket* p = x->ahead.front(); x->ahead.pop_front(); struct Free { AVPacket*& p; ~Free() { av_packet_free(&p); } } freeP{p};
    Track& t = x->tracks[(size_t)p->stream_index]; if (!t.out) continue; AVStream* s = x->f->streams[p->stream_index]; const double at = x->shown(p), due = x->decoded(p), lasts = (double)p->duration * x->unit(p); if (due >= to) { t.over = true; if (over() || due > to + 8) break; } if (t.over) continue;
    switch (s->codecpar->codec_type) {
      case AVMEDIA_TYPE_VIDEO:
        if (!t.begun && !(p->flags & AV_PKT_FLAG_KEY)) continue; t.begun = true; if (at < whole - 1e-6) continue; /* shown before that whole picture, and in need of what came before it */ if (at >= to - 1e-6) { held.push_back(av_packet_clone(p)); continue; }
        for (auto* h : held) put(h, s->time_base, *x, t); drop(); put(p, s->time_base, *x, t); if (now() - said > 0.1 && length > 0) { said = now(); progress(clampv((due - zero) / length, 0., 0.99)); } break;
      case AVMEDIA_TYPE_SUBTITLE:
        if (at >= to || (at < zero && at + lasts <= zero)) continue; if (at < zero) { p->duration -= std::llround((zero - at) / x->unit(p)); p->pts = p->dts = std::llround((zero + x->base) / x->unit(p)); } if (lasts > 0 && at + lasts > to) p->duration = std::max<int64_t>(1, std::llround((to - std::max(at, zero)) / x->unit(p))); if (!t.text) put(p, s->time_base, *x, t); else if (AVPacket* q = t.text->make(p)) { put(q, s->time_base, *x, t); av_packet_free(&q); } break;
      default: // sound: as far back as the pictures, so that they also fit together in players that begin with the first ones; and one packet more, because the next one leans on it
        if (hides ? at + 2 * lasts <= whole + 1e-6 && at < whole : at < zero - 1e-6) continue; if (t.audio) t.audio->feed(p, [&](AVPacket* q) { put(q, t.audio->encoder()->time_base, *x, t); }); else put(p, s->time_base, *x, t);
    }
  }
  drop(); if (!stop && r >= 0) for (auto& x : in) for (auto& t : x->tracks) if (t.audio) t.audio->feed(nullptr, [&](AVPacket* q) { put(q, t.audio->encoder()->time_base, *x, t); });
  if (stop) return fail("Stopped."); if (r < 0) return fail("Can't write the file: " + avErr(r)); if ((r = av_write_trailer(out)) < 0) return fail("Can't finish the file: " + avErr(r)); return done(true);
}

}  // namespace lp
