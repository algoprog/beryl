// SPDX-License-Identifier: AGPL-3.0
// Video that comes piece by piece from a browser instead of from a file on this computer. Two kinds:
// - What a page hands its player (Media Source Extensions): a header, then fragments that carry their own times. They may come in
//   any order, in pieces of any size, and again in another quality.
// - A file on the web, of which the browser fetches the parts that are asked for.
#pragma once
#include "util.h"
struct AVIOContext;

namespace lp {

class Feed {
 public:
  /// `tell`: events for the page. {"event": "want", "at", "until"}: bytes of a file that are needed; {"event": "better", "time"}: from there on it now has another quality.
  Feed(std::string id, std::function<void(Json)> tell) : id_(std::move(id)), tell_(std::move(tell)) {}
  // What a page hands its player, in its order. `offset`: seconds the page adds to the times in it.
  void append(const uint8_t* p, size_t n, double offset); void restart(); void remove(double from, double to); void end();
  // A file on the web.
  void file(int64_t size, int64_t until = 0 /* so much of its beginning is on its way already */); void data(int64_t at, std::vector<uint8_t>&& b);
  void close(); // the page is gone: readers come to an end

  static std::shared_ptr<Feed> make(const std::string& id, std::function<void(Json)> tell);
  static std::shared_ptr<Feed> find(const std::string& id);
  static void drop(const std::string& id);
 private:
  friend class FeedReader; using Bytes = std::shared_ptr<const std::vector<uint8_t>>;
  struct Header { Bytes bytes; bool webm = false, locked = false /* copy-protected */; uint32_t track = 0, flags = 0, duration = 0; double unit = 0 /* seconds */, edit = 0, frame = 0; };
  struct Fragment { std::shared_ptr<Header> head; double from = 0, to = 0, first = 0 /* of the picture that is decoded first */, offset = 0; bool key = false; Bytes bytes; };
  const std::string id_; std::function<void(Json)> tell_; std::mutex m_; std::condition_variable cv_; bool closed_ = false, ended_ = false;
  std::vector<uint8_t> rest_; /* not complete yet */ bool webm_ = false; std::shared_ptr<Header> head_, last_; std::vector<std::shared_ptr<Header>> heads_; std::map<double, Fragment> parts_; Bytes moof_; Fragment next_; size_t held_ = 0; double read_ = 0; // of the first kind
  struct Ask { int64_t from, to, got; double began, when; }; int64_t size_ = -1, at_ = 0; double pace_ = 0; /* bytes a second for each request, lately */ std::vector<Ask> asks_; /* on their way */ std::map<int64_t, Bytes> pieces_; // of the second
  size_t takeMp4(const uint8_t* p, size_t n, double offset); size_t takeWebm(const uint8_t* p, size_t n, double offset); void setHead(const std::shared_ptr<Header>& h); void add(Fragment f); void ask(int64_t at); int64_t missing(int64_t at) const;
};

/// One reader's way through a feed, as FFmpeg wants it.
class FeedReader {
 public:
  /// `t`: where to begin (seconds, as the page counts them). `stopped`: give up waiting for more.
  FeedReader(std::shared_ptr<Feed> f, double t, std::function<bool()> stopped); ~FeedReader();
  AVIOContext* io() const { return io_; }
  bool file() const { return file_; }
  bool locked() const { return head_ && head_->locked; }
  double first() const { return first_; }                     // when the first picture in it is shown, as the page counts
  double frame() const { return head_ ? head_->frame : 0; }   // seconds a picture is shown; 0: not known
  double more() const { return more_; }                       // >= 0: it ended because the video goes on in another quality, from this time on
 private:
  std::shared_ptr<Feed> f_; double t_; std::function<bool()> stopped_; AVIOContext* io_ = nullptr; bool file_ = false; double more_ = -1; std::shared_ptr<Feed::Header> head_; Feed::Bytes piece_; size_t at_ = 0; double from_ = 0, to_ = 0, first_ = 0, offset_ = 0; int64_t pos_ = 0;
  int read(uint8_t* b, int n); int readFile(uint8_t* b, int n); int64_t seek(int64_t to, int how); bool advance();
};

}  // namespace lp
