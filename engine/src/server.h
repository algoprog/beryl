// SPDX-License-Identifier: AGPL-3.0
// The app talks to the engine over its standard input and output.
//   in:  one JSON object per line, {"id": 7, "cmd": "probe", ...}; with "bytes": N, that many bytes follow the line
//   out: messages of  u32 length | u8 kind | payload.  Kind 'J' is JSON, 'P' a restored patch, 'T' a preview picture (after its time when that was asked for) or another
//        file asked for by its number, 'M' media data, 'H' a piece of a video for a TV, 'S' a subtitle that is a picture.
#pragma once
#include "exporter.h"
#include "stream.h"
#include "subtitles.h"
#include "tv.h"

namespace lp {

class Server {
 public:
  Server(Backend& be, int lanes, int outFd, std::string detector) : be_(be), pool_(be, lanes), fd_(outFd), detector_(std::move(detector)) {}
  int run();                       // until the app closes the pipe
  void loaded();                   // the models are in memory: carry on with what had to wait for them
  void say(const Json& j) { const std::string s = j.dump(); send('J', nullptr, 0, s.data(), s.size()); }
 private:
  struct Job { std::string id; std::shared_ptr<Exporter> ex; std::thread th; bool patient = false; /* can wait while a video needs the graphics chip */ };
  struct Task { std::atomic<bool> stop{false}; std::thread th; };
  Backend& be_; RestorePool pool_; int fd_; std::string detector_; std::mutex outM_, m_; std::unique_ptr<Pipeline> live_; std::map<std::string, std::shared_ptr<MediaStream>> media_; /* by place: "" is the player, "beside" the original next to it, others are videos in the browser */ std::shared_ptr<TvStream> tv_; std::atomic<uint32_t> gen_{0}; std::map<std::string, Job> jobs_; int stride_ = 1;
  Queue<std::function<void()>> background_, pictures_, stills_; Hold hold_; /* for stills_ */ bool resting_ = false; /* guarded by m_ */ std::unique_ptr<Thumbnailer> thumbs_; std::string thumbPath_; /* only for the thread of pictures_ */ std::mutex handleM_; std::vector<Json> early_; bool loaded_ = false; // guarded by handleM_
  void send(char kind, const void* head, size_t headLen, const void* body, size_t bodyLen, const void* tail = nullptr, size_t tailLen = 0);
  void patch(uint32_t gen, const Patch& p); void handle(const Json& j); void unwatch(); void stream(const Json& j); void endStream(const std::string& place); void tv(const Json& j); void endTv(); void convert(const Json& j); void still(const Json& j); void feed(const Json& j); void subtitles(const Json& j);
  std::map<std::string, std::shared_ptr<Task>> tasks_; /* readers of subtitles, downloads being put together, a part being cut out: by name */ void task(const std::string& name, std::function<void(const std::atomic<bool>&)> run); void endTask(const std::string& name);
};

}  // namespace lp
