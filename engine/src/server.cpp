// SPDX-License-Identifier: AGPL-3.0
#include "server.h"
#include "cut.h"
#include "photo.h"
#include "system.h"
#include <algorithm>
#include <unistd.h>

namespace lp {

void Server::send(char kind, const void* head, size_t headLen, const void* body, size_t bodyLen, const void* tail, size_t tailLen) {
  std::lock_guard<std::mutex> l(outM_); const uint32_t n = (uint32_t)(headLen + bodyLen + tailLen); uint8_t h[5]; memcpy(h, &n, 4); h[4] = (uint8_t)kind;
  if (!writeAll(fd_, h, 5) || (headLen && !writeAll(fd_, head, headLen)) || (bodyLen && !writeAll(fd_, body, bodyLen)) || (tailLen && !writeAll(fd_, tail, tailLen))) _exit(0); // the app is gone
}

void Server::patch(uint32_t gen, const Patch& p) {
  std::vector<uint8_t> low; const std::vector<uint8_t>* yuv = &p.yuv;
  if (p.bits > 8) { auto* s = (const uint16_t*)p.yuv.data(); low.resize(p.yuv.size() / 2); for (size_t i = 0; i < low.size(); i++) low[i] = (uint8_t)std::min(255, (s[i] + 128) >> 8); yuv = &low; } // screens get 8 bits
  struct Head { uint32_t gen, scene; double time; int64_t pts; int32_t x, y, w, h; uint32_t yuv, mask; } h{gen, (uint32_t)p.scene, p.time, p.pts, p.rect.x, p.rect.y, p.rect.w, p.rect.h, (uint32_t)yuv->size(), (uint32_t)p.mask.size()};
  static_assert(sizeof(Head) == 48); if (gen == gen_) send('P', &h, sizeof h, yuv->data(), yuv->size(), p.mask.data(), p.mask.size());
}

int Server::run() {
  std::thread bg([this] { std::function<void()> f; while (background_.pop(f)) f(); }), pics([this] { std::function<void()> f; while (pictures_.pop(f)) f(); }), stills([this] { std::function<void()> f; while (stills_.pop(f)) f(); });
  std::string text;
  while (readLine(text)) { if (text.empty()) continue; Json j; if (!Json::parse(text, j)) { say(Json::object({{"event", "log"}, {"text", "bad request"}})); continue; } const std::string c = j["cmd"].str(); if (c == "quit") break; if (c == "feed") { feed(j); continue; }
    std::lock_guard<std::mutex> l(handleM_); static const std::vector<std::string> soon{"probe", "thumb", "subtitles", "subtitlesStop", "attachment", "fonts", "join", "joinStop", "cut", "cutEarly", "cutStop"}; if (!loaded_ && (std::find(soon.begin(), soon.end(), c) == soon.end() || j["restore"].boolean())) early_.push_back(std::move(j)); else handle(j); }
  std::unique_lock<std::mutex> hl(handleM_); gen_ = 0; while (!tasks_.empty()) endTask(tasks_.begin()->first); if (live_) live_->cancel(); for (auto& s : media_) s.second->cancel(); if (tv_) tv_->cancel(); media_.clear(); tv_.reset(); live_.reset(); { std::lock_guard<std::mutex> l(m_); for (auto& p : jobs_) p.second.ex->cancel(); } for (auto& p : jobs_) if (p.second.th.joinable()) p.second.th.join(); background_.close(); pictures_.close(); hold_.set(hold_.cancel); stills_.abort(); bg.join(); pics.join(); stills.join(); return 0;
}

void Server::loaded() { std::lock_guard<std::mutex> l(handleM_); loaded_ = true; for (auto& j : early_) handle(j); early_.clear(); }

/// What the person switched on, as the app says it. `width` and `height`: the screen's.
/// Parts of a video: [[start, end], ...]
static std::vector<Span> partsOf(const Json& j) { std::vector<Span> l; for (auto& p : j["parts"].items()) if (p.items().size() == 2) l.push_back({p.items()[0].num(), p.items()[1].num()}); return l; }
static Json listOf(const std::vector<double>& v) { Json l = Json::array(); for (double x : v) l.push(x); return l; }
static Extras extrasOf(const Json& j) { Extras x; x.upscale = j["upscale"].boolean(); x.smooth = j["smooth"].boolean(); x.maxWidth = j["width"].integer(); x.maxHeight = j["height"].integer(); x.fit = true; return x; }

void Server::handle(const Json& j) {
  const std::string cmd = j["cmd"].str(); const Json id = j["id"]; auto reply = [this, id](Json r) { r.set("id", id); say(r); };
  if (cmd == "probe") {
    const std::string path = j["path"].str(); const bool keep = j["watch"].boolean(); Extras x = extrasOf(j); x.upscale = x.smooth = true;
    std::thread([=] {
      std::string err; Json i = isPhoto(path) ? aboutPhoto(path, err) : probe(path, err, keep); if (!err.empty()) { reply(Json::object({{"ok", false}, {"error", err}})); return; }
      const Target t = targetFor(x, i["width"].integer(), i["height"].integer(), i["fps"].num(), i["rotation"].integer()); i.set("can", Json::object({{"upscale", t.upscale}, {"smooth", t.smooth}, {"clean", Cleaning::keepsUp(i["width"].integer(), i["height"].integer(), i["fps"].num())}})); reply(Json::object({{"ok", true}, {"info", i}}));
    }).detach();
  }
  else if (cmd == "watch") {
    const uint32_t g = (uint32_t)j["gen"].integer(1); gen_ = g; // the app numbers its requests, so it knows a patch's before the reply is there
    unwatch(); PipelineOptions o; o.start = j["time"].num(); o.live = true; o.ahead = j["ahead"].num(20); o.reach = j["reach"].num(0); o.reserve = (int)j["reserve"].integer(0); o.stride = stride_; o.fields = fieldsOf(j["fields"].str("off")); PipelineEvents ev;
    ev.patch = [this, g](const PatchPtr& p) { patch(g, *p); }; ev.ready = [this, g](int64_t, double t, bool done, bool rested) { if (g == gen_) say(Json::object({{"event", "restored"}, {"gen", (int)g}, {"time", t}, {"done", done}, {"rested", rested}})); }; ev.error = [this, g](const std::string& e) { if (g == gen_) say(Json::object({{"event", "watchFailed"}, {"gen", (int)g}, {"error", e}})); };
    live_ = std::make_unique<Pipeline>(be_, pool_, o, ev); std::string err; reply(Json::object({{"ok", true}})); const std::string path = j["path"].str(); if (!live_->start(path, err)) { say(Json::object({{"event", "watchFailed"}, {"gen", (int)g}, {"error", err}})); live_.reset(); } else background_.push([path] { keepSpare(path); });
  }
  else if (cmd == "warm") { const Extras x = extrasOf(j); if (x.upscale || x.smooth) background_.push([this, x] { be_.warm(x.upscale, x.smooth); }); reply(Json::object({{"ok", true}})); }
  else if (cmd == "unwatch") { gen_ = 0; unwatch(); reply(Json::object({{"ok", true}})); }
  else if (cmd == "playhead") { const double t = j["time"].num(); const std::string place = j["place"].str(); if (live_ && place.empty()) live_->setPlayhead(t); if (auto it = media_.find(place); it != media_.end()) it->second->setPlayhead(t); }
  else if (cmd == "stop") { gen_ = 0; for (auto it = tasks_.begin(); it != tasks_.end();) { const std::string name = (it++)->first; if (name.rfind("subtitles ", 0) == 0) endTask(name); } if (live_) { live_->cancel(); auto old = std::shared_ptr<Pipeline>(std::move(live_)); background_.push([this, old]() mutable { old->join(); old.reset(); closeKept(); be_.trim(); }); } else background_.push([] { closeKept(); }); pictures_.push([this] { thumbs_.reset(); thumbPath_.clear(); }); endStream(""); endStream("beside"); reply(Json::object({{"ok", true}})); }
  else if (cmd == "stream") stream(j);
  else if (cmd == "tv") tv(j);
  else if (cmd == "tvWant") { if (tv_) tv_->want(j["piece"].integer()); }
  else if (cmd == "tvStop") { endTv(); reply(Json::object({{"ok", true}})); }
  else if (cmd == "subtitles") subtitles(j);
  else if (cmd == "subtitlesStop") { endTask("subtitles " + std::to_string(j["track"].integer())); reply(Json::object({{"ok", true}})); }
  else if (cmd == "attachment") { const std::string path = j["path"].str(); const int index = j["index"].integer(-1); const uint32_t n = (uint32_t)id.integer(); std::thread([=, this] { std::vector<uint8_t> b; if (attachment(path, index, b)) send('T', &n, 4, b.data(), b.size()); else reply(Json::object({{"ok", false}, {"error", "It could not be read."}})); }).detach(); }
  else if (cmd == "fonts") { const std::string name = j["name"].str(); std::thread([=] { Json files = Json::array(); for (auto& f : fontFiles(name)) files.push(f); reply(Json::object({{"ok", true}, {"files", files}})); }).detach(); }
  else if (cmd == "join") {
    JoinOptions o; for (auto& x : j["inputs"].items()) o.inputs.push_back(x.str()); o.output = j["output"].str(); o.title = j["title"].str(); o.sound = j["sound"].boolean(); const std::string name = j["job"].str();
    task("join " + name, [=, this](const std::atomic<bool>& stop) mutable { std::string err; const bool ok = join(o, [&](double done) { say(Json::object({{"event", "joining"}, {"download", name}, {"done", done}})); }, stop, err); reply(ok ? Json::object({{"ok", true}, {"output", o.output}}) : Json::object({{"ok", false}, {"error", err}})); });
  }
  else if (cmd == "cut") {
    CutOptions o{j["input"].str(), j["output"].str(), partsOf(j)}; if (o.parts.empty()) o.parts.push_back({j["start"].num(), j["end"].num()}); const std::string job = j["job"].str(); reply(Json::object({{"ok", true}}));
    task("cut", [=, this](const std::atomic<bool>& stop) { std::string err; std::vector<double> early; const bool ok = cut(o, [&](double done) { say(Json::object({{"event", "progress"}, {"job", job}, {"done", done}})); }, stop, early, err); say(Json::object({{"event", "converted"}, {"job", job}, {"ok", ok}, {"cancelled", !ok && stop}, {"error", err}, {"early", listOf(early)}})); });
  }
  else if (cmd == "cutEarly") { const CutOptions o{j["input"].str(), j["output"].str(), partsOf(j)}; task("cutEarly", [=](const std::atomic<bool>& stop) { std::string err; std::vector<double> early; const bool ok = cutEarly(o, stop, early, err); reply(ok ? Json::object({{"ok", true}, {"early", listOf(early)}}) : Json::object({{"ok", false}, {"error", err}})); }); }
  else if (cmd == "cutStop") { if (auto it = tasks_.find("cut"); it != tasks_.end()) it->second->stop = true; reply(Json::object({{"ok", true}})); }
  else if (cmd == "joinStop") { endTask("join " + j["job"].str()); reply(Json::object({{"ok", true}})); }
  else if (cmd == "streamStop") { endStream(j["place"].str()); reply(Json::object({{"ok", true}})); }
  else if (cmd == "thumb" && j["restore"].boolean()) still(j);
  else if (cmd == "thumb") {
    const std::string path = j["path"].str(); const double t = j["time"].num(); const int w = clampv(j["width"].integer(240), 32, 1920); const uint32_t n = (uint32_t)id.integer(); const bool stamp = j["stamp"].boolean(); /* its true time comes first */ const double near = j["near"].num(1e9);
    pictures_.push([=, this] { auto& th = thumbs_; std::string err; std::vector<uint8_t> jpg; if (thumbPath_ != path) { th = std::make_unique<Thumbnailer>(); thumbPath_ = path; if (!th->open(path, err)) { th.reset(); thumbPath_.clear(); } } if (double at = t; th && th->jpeg(t, w, jpg, at, near)) { if (stamp) { uint8_t b[8]; memcpy(b, &at, 8); jpg.insert(jpg.begin(), b, b + 8); } send('T', &n, 4, jpg.data(), jpg.size()); } else reply(Json::object({{"ok", false}, {"error", err}})); });
  }
  else if (cmd == "convert") convert(j);
  else if (cmd == "rest") { std::lock_guard<std::mutex> l(m_); resting_ = j["on"].boolean(); for (auto& p : jobs_) if (p.second.patient) p.second.ex->rest(resting_); reply(Json::object({{"ok", true}})); } // for what can wait
  else if (cmd == "cancel" || cmd == "pause" || cmd == "resume") { std::lock_guard<std::mutex> l(m_); auto it = jobs_.find(j["job"].str()); if (it != jobs_.end()) { if (cmd == "cancel") it->second.ex->cancel(); else it->second.ex->pause(cmd == "pause"); } reply(Json::object({{"ok", true}})); }
  else if (cmd == "settings") { const std::string d = j["detector"].str(); if (!d.empty() && d != detector_) { std::string err; if (!be_.setDetector(d, err)) { reply(Json::object({{"ok", false}, {"error", err}})); return; } detector_ = d; } reply(Json::object({{"ok", true}})); }
  else reply(Json::object({{"ok", false}, {"error", "unknown command: " + cmd}}));
}

// Both wind down in the background while the next one starts.
void Server::unwatch() { if (!live_) return; live_->cancel(); auto old = std::shared_ptr<Pipeline>(std::move(live_)); background_.push([old] { old->join(); }); }
void Server::endStream(const std::string& place) { auto it = media_.find(place); if (it == media_.end()) return; auto old = std::move(it->second); media_.erase(it); old->cancel(); background_.push([old] { old->stop(); }); }

void Server::stream(const Json& j) {
  const int s = j["stream"].integer(); const std::string place = j["place"].str(); endStream(place); StreamOptions o; o.finished = j["finished"].boolean(); o.ahead = j["ahead"].num(30); o.stride = stride_;
  if (o.finished) { o.restore = j["restore"].boolean(true); o.cleaning = Cleaning::of(j["clean"]); o.extras = extrasOf(j); o.reach = j["reach"].num(0); o.reserve = (int)j["reserve"].integer(0); o.sound = j["sound"].boolean(true); o.exact = j["exact"].boolean(); }
  o.hevc = j["hevc"].boolean(true); o.fields = fieldsOf(j["fields"].str("off")); o.audio = j["audio"].integer(-1); o.delay = clampv(j["delay"].num(), -8., 60.);
  if (const std::string p = j["path"].str(); p.rfind("feed:", 0) == 0) Feed::make(p.substr(5), [this](Json e) { say(e); }); // its data may still be on the way
  auto& m = media_[place]; m = std::make_shared<MediaStream>(be_, pool_, [this, s](const uint8_t* b, size_t n) { const uint32_t h = (uint32_t)s; send('M', &h, 4, b, n); return true; }, [this, s](const Json& i) { Json k = i; k.set("stream", s); say(k); });
  m->start(j["path"].str(), j["time"].num(), o); say(Json::object({{"id", j["id"]}, {"ok", true}}));
}

/// See tv.h.
void Server::tv(const Json& j) {
  endTv(); TvOptions o; o.input = j["path"].str(); o.zero = j["zero"].num(); o.length = j["length"].num(); o.first = std::max(0, j["first"].integer()); o.pieces = j["pieces"].integer(); o.way = j["way"].str(); o.better = j["better"].boolean(); o.speed = j["speed"].num(); o.most = clampv(j["most"].num(60), 20., 60.);
  o.extras = extrasOf(j); o.restore = j["restore"].boolean(); o.reach = j["reach"].num(); o.reserve = j["reserve"].integer(); o.stride = stride_; o.fields = fieldsOf(j["fields"].str("off")); o.cleaning = Cleaning::of(j["look"]["clean"]); o.look = Look::of(j["look"]); o.sound = SoundLook::of(j["sound"]); const auto s = (uint32_t)j["stream"].integer();
  tv_ = std::make_shared<TvStream>(be_, pool_, [this, s](int piece, const uint8_t* b, size_t n) { const struct { uint32_t stream; int32_t piece; } h{s, piece}; send('H', &h, sizeof h, b, n); }, [this, s](const Json& i) { Json k = i; k.set("stream", (int)s); say(k); }); tv_->start(o); say(Json::object({{"id", j["id"]}, {"ok", true}}));
}
void Server::endTv() { if (!tv_) return; auto old = std::move(tv_); old->cancel(); background_.push([old] { old->stop(); }); }

void Server::endTask(const std::string& name) { auto it = tasks_.find(name); if (it == tasks_.end()) return; auto t = it->second; tasks_.erase(it); t->stop = true; if (t->th.joinable()) t->th.join(); }
void Server::task(const std::string& name, std::function<void(const std::atomic<bool>&)> run) { endTask(name); auto t = tasks_[name] = std::make_shared<Task>(); t->th = std::thread([t, run] { run(t->stop); }); }

void Server::subtitles(const Json& j) {
  const int track = j["track"].integer(); const SubtitleSource of{j["path"].str(), j["own"].boolean(), j["index"].integer(-1), j["from"].num(), j["fps"].num()}; say(Json::object({{"id", j["id"]}, {"ok", true}}));
  task("subtitles " + std::to_string(track), [=, this](const std::atomic<bool>& stop) {
    std::string sample; SubtitleSink to; to.guess = readText; to.head = [&](const Json& h) { Json k = h; k.set("event", "subtitleHead"); k.set("track", track); say(k); }; to.lines = [&](const Json& l) { if (sample.size() < 6000) for (auto& x : l.items()) sample += plainText(x.items()[2].str()) + "\n"; say(Json::object({{"event", "subtitleLines"}, {"track", track}, {"lines", l}})); };
    to.picture = [&](const SubtitlePicture& p) { struct Head { uint32_t track, none; double from, to; int32_t cw, ch, x, y, w, h; } h{(uint32_t)track, 0, p.from, p.to, p.canvasWidth, p.canvasHeight, p.x, p.y, p.width, p.height}; static_assert(sizeof(Head) == 48); send('S', &h, sizeof h, p.png.data(), p.png.size()); };
    std::string err; readSubtitles(of, to, stop, err); if (!stop) say(Json::object({{"event", "subtitleEnd"}, {"track", track}, {"error", err}, {"language", languageOf(sample)}}));
  });
}

/// A small picture for an overview, with what is pixelated in it restored. As in "thumb", its true time can come first.
void Server::still(const Json& j) {
  const std::string path = j["path"].str(); const double t = j["time"].num(), near = j["near"].num(1e9); const int w = clampv(j["width"].integer(240), 32, 1920); const uint32_t n = (uint32_t)j["id"].integer(); const bool stamp = j["stamp"].boolean(); const Fields fields = fieldsOf(j["fields"].str("auto"));
  stills_.push([=, this] {
    Thumbnailer th; std::string err; std::vector<uint8_t> jpg; double at = t; if (!th.open(path, err) || !th.jpeg(t, w, jpg, at, near)) { say(Json::object({{"id", (int)n}, {"ok", false}, {"error", err}})); return; }
    if (be_.without().empty()) { std::vector<uint8_t> better; if (restoredJpeg(be_, pool_, path, at, w, fields, hold_, better)) jpg = std::move(better); } if (stamp) { uint8_t b[8]; memcpy(b, &at, 8); jpg.insert(jpg.begin(), b, b + 8); } send('T', &n, 4, jpg.data(), jpg.size());
  });
}

/// Video from the browser, as it comes in. See feed.h.
void Server::feed(const Json& j) {
  std::vector<uint8_t> b((size_t)clampv(j["bytes"].num(), 0., 256e6)); if (!b.empty() && fread(b.data(), 1, b.size(), stdin) != b.size()) return; const std::string id = j["source"].str(), op = j["op"].str(); if (op == "drop") { Feed::drop(id); return; }
  auto f = Feed::make(id, [this](Json e) { say(e); });
  if (op == "append") f->append(b.data(), b.size(), j["offset"].num()); else if (op == "restart") f->restart(); else if (op == "remove") f->remove(j["from"].num(), j["to"].num(1e18)); else if (op == "end") f->end(); else if (op == "file") f->file((int64_t)j["size"].num(), (int64_t)j["until"].num()); else if (op == "data") f->data((int64_t)j["at"].num(), std::move(b));
}

void Server::convert(const Json& j) {
  const std::string id = j["job"].str(); ExportOptions o; o.input = j["input"].str(); o.output = j["output"].str(); o.codec = j["codec"].str("hevc"); o.quality = j["quality"].num(0.65); o.size = clampv(j["size"].integer(480), 16, 1280); o.start = j["start"].num(); o.end = j["end"].num(); o.parts = partsOf(j); o.stride = stride_; o.restore = j["restore"].boolean(true); o.fields = fieldsOf(j["fields"].str("auto")); o.cleaning = Cleaning::of(j["look"]["clean"]); o.look = Look::of(j["look"]); o.sound = SoundLook::of(j["sound"]); o.extras = extrasOf(j); o.extras.maxWidth = o.extras.maxHeight = 3840; o.extras.most = clampv(j["times"].num(2), 1., 4.); o.extras.fit = false; o.only = j["only"].boolean(); const bool still = isPhoto(o.input); if (!still) o.extras.most = 2;
  if (auto& r = j["redraw"]; r.type() == Json::Obj) { o.redraw.model = r["model"].str(); o.redraw.folder = r["folder"].str(); o.redraw.longer = clampv(r["longer"].integer(), 0, 8192); o.redraw.shorter = clampv(r["shorter"].integer(), 0, 8192); o.redraw.pace = r["pace"].num(); o.redraw.compare = r["compare"].boolean(); } // FlashVSR+
  std::lock_guard<std::mutex> l(m_); if (auto it = jobs_.find(id); it != jobs_.end()) { if (it->second.th.joinable()) it->second.th.join(); jobs_.erase(it); } auto ex = std::make_shared<Exporter>(be_, pool_); Job& job = jobs_[id]; job.id = id; job.ex = ex; job.patient = !o.redraw.folder.empty(); if (job.patient) ex->rest(resting_); // for a sample or a single picture somebody waits
  job.th = std::thread([this, id, o, ex, still] {
    std::string err; if (double at = 0; o.only && !still) {
      const bool ok = ex->search(o, [&](double done) { say(Json::object({{"event", "progress"}, {"job", id}, {"looking", true}, {"done", done}})); }, at, err); if (!ok || at < 0) { say(Json::object({{"event", "converted"}, {"job", id}, {"ok", ok}, {"nothing", ok}, {"cancelled", ex->cancelled()}, {"error", ok ? std::string() : err}})); return; }
    }
    ExportProgress last; const bool ok = ex->run(o, [&](const ExportProgress& p) { last = p; say(Json::object({{"event", "progress"}, {"job", id}, {"done", p.done}, {"time", p.time}, {"fps", p.fps}, {"frames", p.frames}, {"scenes", p.scenes}, {"left", p.left}, {"pace", p.pace}})); }, err);
    Json end = Json::object({{"event", "converted"}, {"job", id}, {"ok", ok}, {"cancelled", ex->cancelled()}, {"error", err}}); if (ok && ex->nothing()) end.set("nothing", true); if (last.width) { end.set("width", last.width); end.set("height", last.height); end.set("restored", last.scenes); } say(end);
  });
  say(Json::object({{"id", j["id"]}, {"ok", true}}));
}

}  // namespace lp
