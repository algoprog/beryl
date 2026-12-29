// SPDX-License-Identifier: AGPL-3.0
#include "cut.h"
#include "photo.h"
#include "server.h"
#include "system.h"
#include <algorithm>
#include <unistd.h>

using namespace lp;
#ifdef LADA_VULKAN
static const char* const kLanes = "2"; // windows that are restored at once: one chip does everything, and the second one fills its gaps
#else
static const char* const kLanes = "4"; // here two chips share the work
#endif

static int usage() {
  fputs("lada-engine: finds pixelated regions in videos and restores them\n\n"
        "  lada-engine convert IN OUT [--codec hevc|h264|prores] [--quality 0.65] [--start S] [--end S] [--upscale 1] [--smooth 1] [--restore 0]\n"
        "      [--fields auto|on|off]                       old recordings with stripes: made whole where the file says so, always or never\n"
        "      [--look JSON] [--sound JSON]                 picture and sound settings, as the app sends them (src/look.h, src/sound.h)\n"
        "      [--clean JSON]                               old videos: {\"noise\": 1, \"blocks\": 1, \"fine\": true, \"tape\": true} (src/clean.h)\n"
        "      a GIF as OUT: only the pictures                [--size 480]\n"
        "      a PNG as OUT: the one picture at --start, with FlashVSR\n"
        "      a picture as IN (JPEG, PNG, WebP, HEIC ...), a PNG or JPEG as OUT: the same for it, --times 2 or 4 as large (src/photo.h)\n"
        "      with FlashVSR, on a Mac with an Apple chip     --redraw MODEL --pieces FOLDER [--box 1920x1080] [--compare 1]   the same command again goes on from FOLDER\n"
        "      [--parts 1-2.5,7-9]                          instead of --start and --end: several parts, which become one video in this order\n"
        "  lada-engine cut IN OUT [--start S] [--end S]       a part as a file of its own, without converting; also with --parts\n"
        "  lada-engine search IN                              is there anything to restore in it?\n"
        "  lada-engine still IN OUT.jpg [--time S] [--width 960]   a small picture for an overview, when there is something to restore in it\n"
        "  lada-engine probe IN\n  lada-engine bench IN [--time S] [--seconds S]      how fast watching would run\n  lada-engine bench IN --jumps 20                    how soon there is a picture after a jump\n  lada-engine bench IN --finish restore,upscale,smooth [--screen 3024x1964] [--out FILE.mp4]   how fast finished video is made\n  lada-engine serve [--locked 1]                     used by the app; locked: for video from web pages\n\n"
        "  common: --detector fast|accurate  --lanes N  --resources DIR\n", stderr);
  return 2;
}

int main(int argc, char** argv) {
  if (argc > 2 && !strcmp(argv[1], "alone")) { becomeAlone(argv + 2); return 127; } // for app/main/updates.js: an AppImage goes away only when nothing that it started holds on to it
  startProgram(); std::vector<std::string> pos; std::map<std::string, std::string> opt;
  for (int i = 1; i < argc; i++) { std::string a = argv[i]; if (a.rfind("--", 0) == 0 && i + 1 < argc) opt[a.substr(2)] = argv[++i]; else pos.push_back(a); } if (pos.empty()) return usage();
  auto get = [&](const char* k, const char* d) { auto it = opt.find(k); return it == opt.end() ? std::string(d) : it->second; }; const std::string cmd = pos[0]; av_log_set_level(getenv("LADA_VERBOSE") ? AV_LOG_INFO : AV_LOG_FATAL);
  if (cmd == "probe" && pos.size() > 1) { std::string err; Json j = isPhoto(pos[1]) ? aboutPhoto(pos[1], err) : probe(pos[1], err); if (!err.empty()) { fprintf(stderr, "%s\n", err.c_str()); return 1; } puts(j.dump().c_str()); return 0; }
  auto cleaning = [&] { Json c; Json::parse(get("clean", "{}"), c); return Cleaning::of(c); };
  std::vector<Span> parts; const std::string list = get("parts", ""); for (const char* p = list.c_str(); *p;) { Span a; int n = 0; if (sscanf(p, "%lf-%lf%n", &a.start, &a.end, &n) < 2) return usage(); parts.push_back(a); p += n; if (*p == ',') p++; }
  if (cmd == "cut" && pos.size() > 2) {
    if (parts.empty()) parts.push_back({atof(get("start", "0").c_str()), atof(get("end", "0").c_str())}); std::string err, said; std::vector<double> early; const std::atomic<bool> stop{false}; const double t = now(); if (!cut({pos[1], pos[2], parts}, [](double) {}, stop, early, err)) { fprintf(stderr, "failed: %s\n", err.c_str()); return 1; }
    for (double e : early) { char s[32]; snprintf(s, sizeof s, "%s%.3f", said.empty() ? "" : ", ", e); said += s; } printf("%s: in %.2f s, begins %s s earlier\n", pos[2].c_str(), now() - t, said.c_str()); return 0;
  }

  BackendOptions bo; bo.detector = get("detector", "fast"); bo.lanes = clampv(atoi(get("lanes", kLanes).c_str()), 1, 8); bo.resources = get("resources", "");
  if (bo.resources.empty()) for (std::string p : {programFolder() + "/resources", programFolder() + "/../resources"}) if (isFolder(p + "/models")) { bo.resources = p; break; }
  const bool serve = cmd == "serve"; std::string err; if (serve && get("locked", "0") == "1" && !lockDown(bo.resources, err)) { fprintf(stderr, "%s\n", err.c_str()); return 3; } // (3: trying again will not help)
  int fd = 1; if (serve) fd = takeOutput(); // nothing but the protocol may reach the app
  auto be = makeBackend(bo); const double t0 = now();
  if (serve) { // questions about files are answered while the models load, which takes a while the first time
#ifdef __APPLE__
    if (get("locked", "0") != "1") askForSound();
#endif
    Server server(*be, bo.lanes, fd, bo.detector);
    std::thread loader([&] { std::string e; const bool ok = be->load(e, [&](double d, const char* w) { server.say(Json::object({{"event", "loading"}, {"done", d}, {"what", w}})); }); if (!ok) { server.say(Json::object({{"event", "fatal"}, {"error", e}})); return; }
      logf("%s, ready in %.2f s", be->name().c_str(), now() - t0); Json r = Json::object({{"event", "ready"}, {"device", be->name()}, {"seconds", now() - t0}, {"without", be->without()}, {"withoutRedraw", Redrawer::without()}});
#ifdef __APPLE__
      r.set("cores", graphicsCores());
#endif
      server.say(r); server.loaded(); });
    server.run(); fflush(nullptr); _exit(0); // everything is written; a model that is still compiling can not be waited for
  }
  if (!be->load(err, [](double, const char*) {})) { fprintf(stderr, "%s\n", err.c_str()); return 1; } logf("%s, ready in %.2f s", be->name().c_str(), now() - t0);

  RestorePool pool(*be, bo.lanes);
  if (cmd == "convert" && pos.size() > 2) {
    ExportOptions o; o.input = pos[1]; o.output = pos[2]; o.codec = get("codec", "hevc"); o.quality = atof(get("quality", "0.65").c_str()); o.size = clampv(atoi(get("size", "480").c_str()), 16, 1280); o.start = atof(get("start", "0").c_str()); o.end = atof(get("end", "0").c_str()); o.parts = parts; o.restore = atoi(get("restore", "1").c_str()); o.fields = fieldsOf(get("fields", "auto")); { Json l, s; if (!Json::parse(get("look", "{}"), l) || !Json::parse(get("sound", "{}"), s)) return usage(); o.look = Look::of(l); o.sound = SoundLook::of(s); } o.cleaning = cleaning(); o.extras.upscale = atoi(get("upscale", "0").c_str()); o.extras.smooth = atoi(get("smooth", "0").c_str()); o.extras.maxWidth = o.extras.maxHeight = 3840; o.extras.most = isPhoto(o.input) ? atoi(get("times", "2").c_str()) : 2; o.redraw.model = get("redraw", ""); o.redraw.folder = get("pieces", ""); sscanf(get("box", "0x0").c_str(), "%dx%d", &o.redraw.longer, &o.redraw.shorter); o.redraw.compare = atoi(get("compare", "0").c_str()); if (!o.redraw.model.empty() && !o.redraw.compare && extension(o.output) != "png" && !isPhoto(o.input) && !isFolder(o.redraw.folder)) return usage(); Exporter ex(*be, pool); const double t = now(); ExportProgress last;
    const bool ok = ex.run(o, [&](const ExportProgress& p) { last = p; fprintf(stderr, "\r%5.1f%%  %.*f fps  %d scenes ", p.done * 100, p.fps < 10 ? 1 : 0, p.fps, p.scenes); if (p.left > 0) fprintf(stderr, " %.0f s left (%.1f s for 16) ", p.left, p.pace); }, err); fputc('\n', stderr); if (!ok) { fprintf(stderr, "failed: %s\n", err.c_str()); return 1; } if (ex.nothing()) { printf("nothing to restore in it: no copy was made\n"); return 0; }
    if (last.width) { printf("%s: %d x %d, %d places restored, in %.2f s\n", o.output.c_str(), last.width, last.height, last.scenes, now() - t); return 0; } printf("%s: %lld frames in %.2f s (%.1f fps)\n", o.output.c_str(), (long long)last.frames, now() - t, (double)last.frames / (now() - t)); return 0;
  }
  if (cmd == "search" && pos.size() > 1) { PictureOptions o; o.input = pos[1]; o.fields = fieldsOf(get("fields", "auto")); Hold hold; double at; const double t = now(); if (!search(*be, pool, o, hold, [](double d) { fprintf(stderr, "\r%5.1f%% ", d * 100); }, at, err)) { fprintf(stderr, "failed: %s\n", err.c_str()); return 1; } if (at < 0) printf("nothing to restore"); else printf("something to restore at %.2f s", at); printf(", found in %.2f s\n", now() - t); return 0; }
  if (cmd == "still" && pos.size() > 2) { // a small picture as in an overview
    std::vector<uint8_t> b; Hold hold; const double t = now(); const bool ok = restoredJpeg(*be, pool, pos[1], atof(get("time", "0").c_str()), atoi(get("width", "960").c_str()), fieldsOf(get("fields", "auto")), hold, b); printf("%s in %.2f s\n", ok ? "restored" : "nothing to restore", now() - t); if (FILE* f = ok ? fopen(pos[2].c_str(), "wb") : nullptr) { fwrite(b.data(), 1, b.size(), f); fclose(f); } return 0;
  }
  if (cmd == "bench" && pos.size() > 1 && opt.count("jumps")) { // jumps around like a person looking for a scene
    std::vector<double> first, smooth; Json info = probe(pos[1], err); const double length = info["duration"].num(), base = info["startTime"].num();
    for (int k = 0; k < atoi(opt["jumps"].c_str()); k++) {
      PipelineOptions o; o.live = true; o.ahead = atof(get("ahead", "15").c_str()); o.start = base + std::fmod(3.1 + k * 7.37, std::max(1.0, length - 4)); const double start = o.start, t = now(); PipelineEvents ev;
      struct Jump { std::mutex m; std::condition_variable cv; double f = 0, e = 0, upTo = 0; bool done = false; std::string err; }; auto j = std::make_shared<Jump>(); j->upTo = start; // shared: a straggler may still say something while the next jump is under way
#ifdef LADA_TEST
      traceZero = t; trace("jump to %.2f", o.start);
#endif
      // `e`: how long playback would have had to wait, if it goes on as soon as the parts allow
      ev.patch = [j, t](const PatchPtr&) { std::lock_guard<std::mutex> l(j->m); if (!j->f) j->f = now() - t; }; ev.ready = [j, t, start](int64_t, double at, bool d, bool) { std::lock_guard<std::mutex> l(j->m); if (!j->done) j->e = std::max(j->e, now() - t - (j->upTo - start)); j->upTo = at; if (d || at >= start + 2.5) { j->done = true; j->cv.notify_all(); } };
      ev.error = [j](const std::string& s) { std::lock_guard<std::mutex> l(j->m); j->err = s; j->done = true; j->cv.notify_all(); };
      auto p = std::make_shared<Pipeline>(*be, pool, o, ev); if (!p->start(pos[1], err)) break; if (!k) keepSpare(pos[1]); { std::unique_lock<std::mutex> l(j->m); if (!j->cv.wait_for(l, std::chrono::seconds(20), [&] { return j->done; })) { char s[200]; snprintf(s, sizeof s, "The jump to %.2f s does not come to an end: %lld pictures read, %lld looked at, %lld windows, %lld restored, ready up to %.2f s", start, (long long)p->stats.decoded, (long long)p->stats.detected, (long long)p->stats.windows, (long long)p->stats.restored, j->upTo); j->err = s; } err = j->err; if (j->f) first.push_back(j->f * 1000); smooth.push_back(j->e * 1000); } if (!err.empty()) break;
      p->cancel(); std::thread([p]() mutable { p->join(); }).detach(); p.reset(); // it winds down while the next one starts
    }
    if (!err.empty()) { fprintf(stderr, "%s\n", err.c_str()); return 1; } auto mid = [](std::vector<double> v, double q) { if (v.empty()) return 0.; std::sort(v.begin(), v.end()); return v[(size_t)(q * (double)(v.size() - 1))]; };
    printf("%zu jumps, %zu of them to a mosaic: first restored picture after %.0f ms (slowest %.0f); could play on without a pause after %.0f ms (slowest %.0f)\n", smooth.size(), first.size(), mid(first, 0.5), mid(first, 1), mid(smooth, 0.5), mid(smooth, 1)); std::this_thread::sleep_for(std::chrono::milliseconds(400)); fflush(stdout); _exit(0);
  }
  if (cmd == "bench" && pos.size() > 1 && opt.count("finish")) { // the stream the player gets when super-resolution or 60 fps are on, as fast as it can be made
    const std::string what = opt["finish"], out = get("out", ""); StreamOptions o; o.finished = true; o.ahead = 1e9; auto has = [&](const char* k) { return what.find(k) != std::string::npos; }; o.restore = has("restore"); o.extras.upscale = has("upscale"); o.extras.smooth = has("smooth"); o.cleaning = cleaning(); sscanf(get("screen", "3024x1964").c_str(), "%dx%d", &o.extras.maxWidth, &o.extras.maxHeight);
    std::mutex m; std::condition_variable cv; bool done = false; double first = 0; size_t bytes = 0; FILE* f = out.empty() ? nullptr : fopen(out.c_str(), "wb"); const Json info = probe(pos[1], err); const double from = atof(get("time", "0").c_str()), length = info["duration"].num() - from, t = now();
#ifdef LADA_TEST
    traceZero = t;
#endif
    MediaStream s(*be, pool, [&](const uint8_t* b, size_t n) { std::lock_guard<std::mutex> l(m); if (!first && bytes > 2000) first = now() - t; bytes += n; if (f) fwrite(b, 1, n, f); return true; }, [&](const Json& j) { std::lock_guard<std::mutex> l(m); const std::string e = j["event"].str(); if (e == "streamInfo") printf("%s\n", j["mime"].str().c_str()); if (e == "streamFailed") err = j["error"].str(); if (e != "streamInfo") { done = true; cv.notify_all(); } });
    s.start(pos[1], info["startTime"].num() + from, o); { std::unique_lock<std::mutex> l(m); cv.wait(l, [&] { return done; }); } const double secs = now() - t; s.stop(); if (f) fclose(f); if (!err.empty()) { fprintf(stderr, "%s\n", err.c_str()); return 1; }
    printf("%s: %.1f s of video in %.2f s: %.2fx real time | first pictures after %.0f ms | %.0f Mbit/s\n", what.c_str(), length, secs, length / secs, first * 1000, (double)bytes * 8 / length / 1e6); fflush(stdout); _exit(0);
  }
  if (cmd == "bench" && pos.size() > 1) {
    PipelineOptions o; o.start = atof(get("time", "-1").c_str()); o.live = true; o.ahead = 1e9; const double secs = atof(get("seconds", "0").c_str()); if (secs > 0) o.end = std::max(0.0, o.start) + secs; std::mutex m; std::condition_variable cv; bool done = false; double first = 0, end = 0; int n = 0; const double t = now();
#ifdef LADA_TEST
    traceZero = t;
#endif
    std::vector<std::pair<double, double>> marks; PipelineEvents ev;
    ev.patch = [&](const PatchPtr&) { std::lock_guard<std::mutex> l(m); if (!n++) first = now() - t; }; ev.ready = [&](int64_t, double at, bool d, bool) { std::lock_guard<std::mutex> l(m); marks.push_back({now() - t, at}); end = at; if (d) { done = true; cv.notify_all(); } }; ev.error = [&](const std::string& e) { std::lock_guard<std::mutex> l(m); err = e; done = true; cv.notify_all(); };
    Pipeline p(*be, pool, o, ev); if (!p.start(pos[1], err)) { fprintf(stderr, "%s\n", err.c_str()); return 1; } { std::unique_lock<std::mutex> l(m); cv.wait(l, [&] { return done; }); } const double s = now() - t, played = end - std::max(0.0, o.start);
    printf("%.1f s of video in %.2f s: %.2fx real time | %lld frames, %d restored patches (%.1f/s), %lld windows in %lld scenes | first patch after %.0f ms\n", played, s, played / s, (long long)p.stats.decoded, n, n / s, (long long)p.stats.windows, (long long)p.stats.scenes, first * 1000);
    double worst = 0; for (auto& k : marks) worst = std::max(worst, k.first - (k.second - std::max(0.0, o.start))); printf("playback could start %.0f ms after opening and never wait\n", std::max(0.0, worst) * 1000); return err.empty() ? 0 : 1;
  }
  return usage();
}
