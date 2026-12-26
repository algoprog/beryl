// SPDX-License-Identifier: AGPL-3.0
// beryl-listen: writes down what is said in a video, word by word, with the times. A program of its own, so that the memory it needs is
// free again when it ends, and a fault in it never reaches the player.
//
//   beryl-listen --speech MODEL --voice MODEL --input FILE [--sound STREAM] [--from S] [--language xx] [--likely xx] [--known a-b,c-d]
//
// It begins where the person is, goes on to the end and then does what comes before. Out come lines of JSON, times in seconds of the file:
//   {"event":"language","language":"es","sure":0.97}   what is spoken; with "again": all that was said so far is void
//   {"event":"said","from":a,"to":b,"words":[[from,to," Word",sure,begins],...]}   all there is between a and b. No words: nobody speaks.
//                                                      `begins`: 1 where the model began a new line
//   {"event":"done"}  {"event":"failed","error":"..."}
// In go {"cmd":"at","time":s}: where the person is now; {"cmd":"rest","times":x}: how long to pause after each piece, for each second it
// took, below 0 until told otherwise; {"cmd":"quit"}, which is also what the end of the input means.
#include "../system.h"
#include <algorithm>
#include <set>
#include <unistd.h>
#include <ggml-backend.h>
#include <whisper.h>
extern "C" {
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/opt.h>
#include <libswresample/swresample.h>
}

namespace lp {
namespace {

constexpr int kRate = 16000, kChunk = 512;      // samples a second; what the voice model looks at in one go
constexpr double kStep = (double)kChunk / kRate; // seconds
constexpr int steps(double s) { return (int)(s / kStep + 0.5); }

void say(const Json& j) { static std::mutex m; std::lock_guard<std::mutex> l(m); const std::string s = j.dump() + "\n"; fwrite(s.data(), 1, s.size(), stdout); fflush(stdout); }

/// The sound of a file as these models want it: one channel, 16000 samples a second. Where there is none, it is silent.
class Sound {
 public:
  ~Sound() { avcodec_free_context(&dec_); swr_free(&swr_); av_frame_free(&frm_); av_packet_free(&pkt_); avformat_close_input(&fmt_); }
  double start = 0, end = 0; // of the file, in seconds
  bool open(const std::string& path, int index, std::string& err) {
    AVDictionary* o = nullptr; av_dict_set(&o, "ignore_editlist", "0", 0); const int r = avformat_open_input(&fmt_, path.c_str(), nullptr, &o); av_dict_free(&o);
    if (r < 0 || avformat_find_stream_info(fmt_, nullptr) < 0) { err = "This file can’t be opened."; return false; }
    if (index < 0 || index >= (int)fmt_->nb_streams || fmt_->streams[index]->codecpar->codec_type != AVMEDIA_TYPE_AUDIO) index = av_find_best_stream(fmt_, AVMEDIA_TYPE_AUDIO, -1, -1, nullptr, 0);
    if (index < 0) { err = "This video has no sound."; return false; }
    for (unsigned i = 0; i < fmt_->nb_streams; i++) fmt_->streams[i]->discard = (int)i == index ? AVDISCARD_DEFAULT : AVDISCARD_ALL; s_ = fmt_->streams[index];
    const AVCodec* d = avcodec_find_decoder(s_->codecpar->codec_id); dec_ = d ? avcodec_alloc_context3(d) : nullptr; if (dec_) { avcodec_parameters_to_context(dec_, s_->codecpar); dec_->pkt_timebase = s_->time_base; }
    if (!dec_ || avcodec_open2(dec_, d, nullptr) < 0) { err = "The sound of this video can’t be read."; return false; }
    frm_ = av_frame_alloc(); pkt_ = av_packet_alloc(); start = fmt_->start_time != AV_NOPTS_VALUE ? fmt_->start_time / (double)AV_TIME_BASE : 0; end = fmt_->duration > 0 ? start + fmt_->duration / (double)AV_TIME_BASE : 1e9; return true;
  }
  /// The next read() gives what is heard from `t` on. Files without an index land anywhere, so it looks where it came to.
  void seek(double t) {
    head_ = std::llround(t * kRate); for (double back : {0.3, 4., 30., 1e9}) {
      const double to = std::max(start, t - back); if (av_seek_frame(fmt_, s_->index, (int64_t)std::floor(to / av_q2d(s_->time_base)), AVSEEK_FLAG_BACKWARD) < 0) av_seek_frame(fmt_, -1, (int64_t)(to * AV_TIME_BASE), AVSEEK_FLAG_BACKWARD);
      avcodec_flush_buffers(dec_); swr_free(&swr_); fifo_.clear(); held_.clear(); zeros_ = 0; over_ = false; next_ = AV_NOPTS_VALUE; first_ = AV_NOPTS_VALUE; while (first_ == AV_NOPTS_VALUE && !over_) fill();
      if (first_ == AV_NOPTS_VALUE || first_ <= head_ || to <= start) break;
    }
  }
  /// Adds the next `n` samples to `out`; fewer at the end.
  size_t read(size_t n, std::vector<float>& out) { while (fifo_.size() < n && (!over_ || zeros_)) fill(); n = std::min(n, fifo_.size()); out.insert(out.end(), fifo_.begin(), fifo_.begin() + (long)n); fifo_.erase(fifo_.begin(), fifo_.begin() + (long)n); head_ += (int64_t)n; return n; }
 private:
  AVFormatContext* fmt_ = nullptr; AVStream* s_ = nullptr; AVCodecContext* dec_ = nullptr; SwrContext* swr_ = nullptr; AVFrame* frm_ = nullptr; AVPacket* pkt_ = nullptr; AVChannelLayout from_ = {}; int rate_ = 0, format_ = -1;
  std::deque<float> fifo_; std::vector<float> held_; /* comes after so many zeros: */ int64_t zeros_ = 0; int64_t head_ = 0; /* number of the first sample in fifo_ */ int64_t next_ = 0, first_ = 0; bool over_ = false;
  void add(const float* p, size_t n) { const int64_t skip = std::min<int64_t>((int64_t)n, std::max<int64_t>(0, head_ + (int64_t)fifo_.size() - next_)); fifo_.insert(fifo_.end(), p + skip, p + n); next_ += (int64_t)n; }
  void fill() {
    if (zeros_ > 0) { const int64_t k = std::min<int64_t>(zeros_, kRate * 10); fifo_.insert(fifo_.end(), (size_t)k, 0.f); zeros_ -= k; if (!zeros_) { const auto h = std::move(held_); held_.clear(); add(h.data(), h.size()); } return; }
    if (avcodec_receive_frame(dec_, frm_) >= 0) { take(); av_frame_unref(frm_); return; } if (over_) return;
    const int r = av_read_frame(fmt_, pkt_); if (r == AVERROR(EAGAIN)) return; if (r < 0) { avcodec_send_packet(dec_, nullptr); while (avcodec_receive_frame(dec_, frm_) >= 0) { take(); av_frame_unref(frm_); } over_ = true; return; }
    if (pkt_->stream_index == s_->index) avcodec_send_packet(dec_, pkt_); av_packet_unref(pkt_);
  }
  void take() {
    if (frm_->nb_samples <= 0 || frm_->sample_rate <= 0) return; const int64_t p = frm_->best_effort_timestamp, now = p == AV_NOPTS_VALUE ? (next_ == AV_NOPTS_VALUE ? head_ : next_) : std::llround((double)p * av_q2d(s_->time_base) * kRate), long_ = av_rescale(frm_->nb_samples, kRate, frm_->sample_rate);
    if (first_ == AV_NOPTS_VALUE) first_ = now; if (fifo_.empty() && !swr_ && now + long_ < head_ - kRate / 50) { next_ = now + long_; return; } // before what is wanted
    if (!swr_ || rate_ != frm_->sample_rate || format_ != frm_->format || av_channel_layout_compare(&from_, &frm_->ch_layout)) {
      swr_free(&swr_); AVChannelLayout mono = AV_CHANNEL_LAYOUT_MONO; swr_alloc_set_opts2(&swr_, &mono, AV_SAMPLE_FMT_FLT, kRate, &frm_->ch_layout, (AVSampleFormat)frm_->format, frm_->sample_rate, 0, nullptr); if (!swr_) return;
      av_opt_set_double(swr_, "center_mix_level", 1, 0); av_opt_set_double(swr_, "surround_mix_level", 0.35, 0); av_opt_set_double(swr_, "rematrix_maxval", 1, 0); if (swr_init(swr_) < 0) { swr_free(&swr_); return; } // people speak in the middle
      rate_ = frm_->sample_rate; format_ = frm_->format; av_channel_layout_copy(&from_, &frm_->ch_layout);
    }
    std::vector<float> b((size_t)std::max(1, swr_get_out_samples(swr_, frm_->nb_samples))); uint8_t* o = (uint8_t*)b.data(); const int got = swr_convert(swr_, &o, (int)b.size(), (const uint8_t**)frm_->extended_data, frm_->nb_samples); if (got <= 0) return;
    if (next_ == AV_NOPTS_VALUE || (fifo_.empty() && next_ <= head_ && now >= next_)) next_ = now; const int64_t have = head_ + (int64_t)fifo_.size(); if (now > next_ + kRate / 10) next_ = now; // a hole
    if (next_ > have) { zeros_ = next_ - have; held_.assign(b.begin(), b.begin() + got); } else add(b.data(), (size_t)got);
  }
};

struct Word { double from, to; std::string text; float sure; bool begins; };
struct Heard { std::vector<Word> words; double upTo = 0; float sure = 0; };

/// Languages that are written without spaces between the words.
bool unspaced(const std::string& l) { for (const char* x : {"zh", "yue", "ja", "th", "lo", "my", "km", "bo"}) if (l == x) return true; return false; }
/// A text to compare with others: small letters, without spaces and signs.
std::string bare(const std::string& s) { std::string o; for (const char c : s) if ((unsigned char)c >= 0x80 || isalnum((unsigned char)c)) o += (char)tolower((unsigned char)c); return o; }
/// A sound, but not a word.
bool noise(const std::string& s) { for (const char* x : {"", "um", "umm", "uh", "uhh", "ugh", "oh", "ohh", "ooh", "ah", "ahh", "aah", "eh", "hm", "hmm", "mm", "mmm", "huh"}) if (s == x) return true; return false; }
/// Whether there is a sign at its end that says it is one.
bool closed(const std::string& s) { for (const char* x : {".", "!", "?", "…", "。", "！", "？", "।", "؟"}) { const size_t n = strlen(x); if (s.size() >= n && !s.compare(s.size() - n, n, x)) return true; } return false; }
bool whole(const std::string& s) { // no character of it is cut
  size_t i = s.size(); int n = 0; while (i > 0 && n < 4 && ((unsigned char)s[i - 1] & 0xC0) == 0x80) { i--; n++; } if (!i) return s.empty(); const unsigned char c = (unsigned char)s[i - 1]; return n == (c >= 0xF0 ? 3 : c >= 0xE0 ? 2 : c >= 0xC0 ? 1 : 0);
}

/// Without a graphics chip the processor does it all, with each of its cores.
int hands() { return ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_GPU) || ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_IGPU) ? 4 : clampv((int)std::thread::hardware_concurrency() / 2, 4, 12); }

class Listener {
 public:
  struct Options { std::string speech, voice, input, language, likely, known; int sound = -1, beam = 1; double from = 0; bool times = true; };
  bool open(const Options& o, std::string& err) {
    if (!sound_.open(o.input, o.sound, err)) return false; at_ = o.from; beam_ = o.beam; given_ = !o.language.empty(); language_ = given_ ? whisper_lang_id(o.language.c_str()) : -1; likely_ = o.likely.empty() ? -1 : whisper_lang_id(o.likely.c_str()); if (language_ < 0) given_ = false; sum_.assign((size_t)whisper_lang_max_id() + 1, 0);
    for (const char* p = o.known.c_str(); *p;) { char* e = nullptr; const double a = strtod(p, &e); if (e == p || *e != '-') break; p = e + 1; const double b = strtod(p, &e); if (e == p) break; cover(a, b); p = *e == ',' ? e + 1 : e; }
    auto c = whisper_context_default_params(); c.flash_attn = !o.times; c.dtw_token_timestamps = o.times; c.dtw_aheads_preset = WHISPER_AHEADS_LARGE_V3_TURBO; ctx_ = whisper_init_from_file_with_params_no_state(o.speech.c_str(), c); state_ = ctx_ ? whisper_init_state(ctx_) : nullptr;
    auto v = whisper_vad_default_context_params(); v.n_threads = 1; v.use_gpu = false; voice_ = whisper_vad_init_from_file_with_params(o.voice.c_str(), v); if (!state_ || !voice_) { err = "The speech model can’t be loaded."; return false; } return true;
  }
  void tell(const Json& j) { const std::string c = j["cmd"].str(); std::lock_guard<std::mutex> l(m_); if (c == "at") at_ = j["time"].num(); else if (c == "rest") { rest_ = j["times"].num(); cv_.notify_all(); } }
  void run() { double t; while ((t = place()) > -1e17) { begin(t); while (step()) {} } say(Json::object({{"event", "done"}})); }

 private:
  Sound sound_; whisper_context* ctx_ = nullptr; whisper_state* state_ = nullptr; whisper_vad_context* voice_ = nullptr; int beam_ = 1; const int hands_ = hands();
  std::mutex m_; std::condition_variable cv_; double at_ = 0, rest_ = 0; std::vector<std::pair<double, double>> done_; // stretches that were listened to
  int language_ = -1, likely_ = -1, looked_ = 0; bool given_ = false; std::vector<double> sum_;
  // The stretch it is at: sound from sample `first_` on, and how likely somebody speaks in each step of it. `pos_`: steps of it that are done.
  int64_t first_ = 0; std::vector<float> pcm_, talk_; int pos_ = 0; double limit_ = 0; bool end_ = false;

  double time(int step) const { return (double)first_ / kRate + step * kStep; }
  double person() { std::lock_guard<std::mutex> l(m_); return clampv(at_, sound_.start, std::max(sound_.start, sound_.end - 1)); }
  void cover(double a, double b) { if (b <= a) return; done_.push_back({a, b}); std::sort(done_.begin(), done_.end()); std::vector<std::pair<double, double>> o; for (auto& d : done_) if (!o.empty() && d.first <= o.back().second + 0.06) o.back().second = std::max(o.back().second, d.second); else o.push_back(d); done_ = o; }
  /// Where to go on: where the person is, or after that, or else what is still missing before.
  double place() {
    const double p = person(); double first = -1e18, t = sound_.start; auto open = [&](double a, double b) { if (b - a < 0.5) return false; if (first < -1e17) first = a; return b > p; };
    for (auto& d : done_) { if (open(t, d.first)) return std::max(t, p); t = std::max(t, d.second); } if (open(t, sound_.end)) return std::max(t, p); return first;
  }
  void begin(double t) {
    double low = sound_.start; limit_ = sound_.end; for (auto& d : done_) { if (d.second <= t + 0.06) low = std::max(low, d.second); else if (d.first > t) { limit_ = std::min(limit_, d.first); break; } }
    const double from = std::max(low, t - 6); first_ = std::llround(from * kRate); pcm_.clear(); talk_.clear(); pos_ = 0; end_ = false; sound_.seek(from); whisper_vad_reset_state(voice_); if (from <= low) return;
    fill(steps(t - from) + 1); int quiet = 0, best = 0; for (int i = 0; i < (int)talk_.size() && time(i) <= t; i++) { quiet = talk_[(size_t)i] < 0.35f ? quiet + 1 : 0; if (quiet >= 8) best = i - 3; } pos_ = best; // in the last pause before it, so that no word is cut
  }
  /// Has sound until `step`, if there is so much.
  void fill(int step) {
    const int64_t last = std::llround(limit_ * kRate) - first_; // samples of this stretch there are at most
    while ((int)talk_.size() < step && !end_) {
      const size_t want = (size_t)std::max<int64_t>(0, std::min<int64_t>(kChunk * 32, last - (int64_t)pcm_.size())), got = want ? sound_.read(want, pcm_) : 0; if (got < want || !want) end_ = true;
      const size_t have = pcm_.size() / kChunk + (end_ && pcm_.size() % kChunk ? 1 : 0), from = talk_.size(); if (have <= from) continue; const float* p = pcm_.data() + from * kChunk; const size_t n = std::min(pcm_.size() - from * kChunk, (have - from) * kChunk);
      float loud = 0; for (size_t i = 0; i < n; i++) loud = std::max(loud, std::fabs(p[i])); talk_.resize(have, 0); if (loud < 1e-4f) continue; // silence
      if (whisper_vad_detect_speech_no_reset(voice_, p, (int)n)) std::copy_n(whisper_vad_probs(voice_), std::min<size_t>(have - from, (size_t)whisper_vad_n_probs(voice_)), talk_.begin() + (long)from);
    }
  }
  /// Lets go of what is before `pos_`.
  void drop() { if (pos_ < steps(20)) return; pcm_.erase(pcm_.begin(), pcm_.begin() + std::min<long>((long)pcm_.size(), (long)pos_ * kChunk)); talk_.erase(talk_.begin(), talk_.begin() + pos_); first_ += (int64_t)pos_ * kChunk; pos_ = 0; }
  /// Where somebody speaks from step `from` on: [from, to). A pause is at least 0.13 s.
  std::vector<std::pair<int, int>> speech(int from) const {
    std::vector<std::pair<int, int>> o; int a = -1, quiet = 0; const int n = (int)talk_.size();
    for (int i = from; i < n; i++) { const float p = talk_[(size_t)i]; if (a < 0) { if (p >= 0.5f) { a = i; quiet = 0; } } else if (p < 0.35f) { if (++quiet >= 4) { if (i + 1 - quiet - a >= 3) o.push_back({a, i + 1 - quiet}); a = -1; } } else quiet = 0; } if (a >= 0 && n - quiet - a >= 3) o.push_back({a, n - quiet}); return o;
  }
  /// The quietest place between two steps, to cut there.
  int calm(int a, int b) const {
    int best = b; double low = 1e18; for (int i = a; i <= b; i++) { double e = 0; for (size_t k = (size_t)std::max(0, i - 6) * kChunk; k < std::min(pcm_.size(), (size_t)(i + 6) * kChunk); k += 3) e += (double)pcm_[k] * pcm_[k]; if (e < low) { low = e; best = i; } } return best;
  }
  int voiced(int a, int b) const { int n = 0; for (int i = std::max(0, a); i < b && i < (int)talk_.size(); i++) n += talk_[(size_t)i] >= 0.35f; return n; }

  /// The next piece, of up to 28 seconds. All is gone over, also where the voice model hears nobody: it misses what is said in loud noise,
  /// and the speech model often does not. A piece begins shortly before somebody speaks, and what follows until the next one does belongs to it.
  bool step() {
    drop(); constexpr int most = steps(28), lead = steps(1.2); fill(pos_ + most + steps(4)); const auto parts = speech(pos_); const int have = (int)talk_.size(), before = pos_, first = parts.empty() ? have : parts[0].first; int a = pos_, b = 0;
    if (first - pos_ > steps(5)) { // nobody seems to speak for a while
      const int to = parts.empty() ? have : first - lead; b = to - a <= most ? to : calm(a + most - steps(5), a + most); if (parts.empty() && !end_ && b == to) b = std::max(a + 1, have - lead); float loud = 0; for (size_t i = (size_t)a * kChunk; i < std::min(pcm_.size(), (size_t)b * kChunk); i++) loud = std::max(loud, std::fabs(pcm_[i]));
      if (loud < 0.01f || language_ < 0) { pos_ = b; const bool last = end_ && b >= have; tell({}, before, last ? limit_ : time(b)); return !last && goOn(0); }
    } else if (parts.empty()) { pos_ = have; tell({}, before, end_ ? limit_ : time(have)); return !end_ && goOn(0); } else {
      a = std::max(pos_, first - lead); // It ends in a pause: a long one if there is one, else the best of those that keep it below 28 seconds.
      double best = -1; for (size_t i = 0; i < parts.size() && parts[i].second - a <= most; i++) {
        const bool more = i + 1 < parts.size(); const int e = parts[i].second, to = more ? parts[i + 1].first : have, gap = to - e; const double s = std::min(1., gap * kStep) + 0.03 * (e - a) * kStep; if (s >= best) { best = s; b = e + std::min(gap / 2 + (gap > 1), steps(0.6)); }
        if (gap >= steps(2.5) || (!more && end_)) { b = std::min(a + most, more ? std::max(e + steps(0.6), to - lead) : have); break; }
      }
      if (!b) { b = std::min(have, a + most); float low = 2; for (int i = a + steps(16); i < a + most && i < have; i++) if (talk_[(size_t)i] <= low) { low = talk_[(size_t)i]; b = i; } } // nobody stops to breathe
    }
    const double t = now(); Heard h; hear(a, std::min(b, have), h); int next = std::min(b, have);
    if (const int e = (int)std::ceil((h.upTo - time(0)) / kStep); !h.words.empty() && e > a + steps(3) && voiced(e + steps(0.2), next) >= steps(0.45)) next = e; // the model stopped in the middle
    pos_ = next; const bool last = end_ && have - pos_ < steps(5) && speech(pos_).empty(); if (last) pos_ = have; tell(h.words, before, last ? limit_ : time(pos_)); return !last && goOn(now() - t);
  }
  /// Tells what was said from step `from` until second `to`.
  void tell(const std::vector<Word>& words, int from, double to) {
    Json w = Json::array(); for (auto& x : words) { Json j = Json::array(); j.push(std::round(x.from * 100) / 100).push(std::round(x.to * 100) / 100).push(x.text).push(std::round(x.sure * 100) / 100); if (x.begins) j.push(1); w.push(j); } cover(time(from), to);
    double all = 0; for (auto& d : done_) all += d.second - d.first; Json j = Json::object({{"event", "said"}, {"from", time(from)}, {"to", to}, {"done", std::min(1., all / std::max(0.1, sound_.end - sound_.start))}, {"words", w}}); if (!words.empty() && now_ != language_) j.set("language", whisper_lang_str(now_)); say(j);
  }
  /// Rests as it was told to. False when it is better to begin somewhere else: the person has gone there.
  bool goOn(double took) {
    { std::unique_lock<std::mutex> l(m_); const double t = now(); while (rest_ < 0 || now() - t < took * rest_) cv_.wait_for(l, std::chrono::milliseconds(rest_ < 0 ? 500 : 20)); }
    const double p = person(), here = time(pos_); for (auto& d : done_) if (p >= d.first - 0.1 && p < d.second) return true; return p >= here - 0.1 && p < here + 45;
  }

  int now_ = -1; // the language of the last piece
  /// What is spoken there. Adds to what it found before if `count`.
  int languageOf(const float* p, int n, float& sure, bool count) {
    std::vector<float> l(sum_.size()); if (whisper_pcm_to_mel_with_state(ctx_, state_, p, n, 4) || whisper_lang_auto_detect_with_state(ctx_, state_, 0, 4, l.data()) < 0) { sure = 0; return std::max(0, language_); }
    std::vector<double> s(sum_.size()); for (size_t i = 0; i < s.size(); i++) { s[i] = std::log(l[i] + 1e-5) + (count ? sum_[i] : 0) + (count && !looked_ && (int)i == likely_ ? 1.5 : 0); if (count) sum_[i] = s[i]; }
    const size_t best = (size_t)(std::max_element(s.begin(), s.end()) - s.begin()); double all = 0; for (double x : s) all += std::exp(x - s[best]); sure = (float)(1 / all); return (int)best;
  }
  void hear(int a, int b, Heard& h) {
    const float* p = pcm_.data() + (size_t)a * kChunk; const int n = (int)std::min<int64_t>((int64_t)(b - a) * kChunk, (int64_t)pcm_.size() - (int64_t)a * kChunk); if (n <= 0) return;
    if (!given_ && looked_ < 4) { // until it is sure
      float sure; const int l = languageOf(p, n, sure, true); looked_ = sure > 0.9f ? 4 : looked_ + 1; if (l != language_) { const bool again = language_ >= 0; language_ = l; if (again) { const auto keep = pos_; done_.clear(); pos_ = keep; } say(Json::object({{"event", "language"}, {"language", whisper_lang_str(l)}, {"sure", sure}, {"again", again}})); }
    }
    const bool empty = voiced(a, b) < 3; now_ = language_; read(p, n, a, b, now_, h, empty);
    if (!given_ && !empty && !h.words.empty() && h.sure < 0.5f && n > kRate * 2) { float sure; const int l = languageOf(p, n, sure, false); if (l != language_ && sure > 0.8f) { Heard o; read(p, n, a, b, l, o); if (o.sure > h.sure + 0.1f) { h = o; now_ = l; } } } // somebody says something in another one
  }
  /// Has the model write down one piece. `empty`: nobody seems to speak in all of it. Then it is asked only once: what it is not sure of does not count.
  void read(const float* p, int n, int a, int b, int language, Heard& h, bool empty = false) {
    auto w = whisper_full_default_params(beam_ > 1 ? WHISPER_SAMPLING_BEAM_SEARCH : WHISPER_SAMPLING_GREEDY); w.n_threads = hands_; w.print_progress = w.print_realtime = w.print_timestamps = false; w.no_context = true; w.suppress_nst = true; w.greedy.best_of = 2; w.beam_search.beam_size = beam_; w.temperature_inc = empty ? 0 : 0.4f; const std::string lang = whisper_lang_str(language); w.language = lang.c_str();
    int passes = 0; w.encoder_begin_callback = [](whisper_context*, whisper_state*, void* u) { return (*(int*)u)++ == 0; }; w.encoder_begin_callback_user_data = &passes; if (whisper_full_with_state(ctx_, state_, w, p, n)) return; // one pass; what it leaves out is in the next piece
    const double t0 = time(a), t1 = time(b); const bool close = unspaced(lang); struct Bit { double at; std::string text; float p; bool begins, voice; }; std::vector<Bit> bits; double sum = 0; int count = 0; h.upTo = t0;
    const int all = whisper_full_n_segments_from_state(state_); std::vector<std::string> said; for (int i = 0; i < all; i++) said.push_back(bare(whisper_full_get_segment_text_from_state(state_, i)));
    for (int i = 0; i < all; i++) {
      const double from = t0 + whisper_full_get_segment_t0_from_state(state_, i) * 0.01, to = std::min(t1, t0 + whisper_full_get_segment_t1_from_state(state_, i) * 0.01); h.upTo = std::max(h.upTo, to); const int m = whisper_full_n_tokens_from_state(state_, i);
      const bool voice = voiced((int)((from - time(0)) / kStep) - 2, (int)((to - time(0)) / kStep) + 3) >= 3; const std::string& me = said[(size_t)i];
      double s = 0; int c = 0; std::set<whisper_token> kinds; for (int k = 0; k < m; k++) { const auto d = whisper_full_get_token_data_from_state(state_, i, k); if (d.id < whisper_token_eot(ctx_)) { s += d.plog; c++; kinds.insert(d.id); } } s = c ? std::exp(s / c) : 0;
      if (!voice && (s < 0.6 || (s < 0.72 && c < 9) || noise(me) || (c < 3 && !closed(whisper_full_get_segment_text_from_state(state_, i))))) continue; // nobody seems to speak there: it is only believed when it is sure, or else it makes things up
      int nth = 0, run = 1; for (int k = i - 1; k >= 0 && said[(size_t)k] == me; k--) nth++; for (int k = i + 1; k < all && said[(size_t)k] == me; k++) run++; run += nth;
      if ((c > 24 && kinds.size() * 4 < (size_t)c) || (run > 2 && !voice) || (run > 4 && nth && me.size() > 12)) continue; // it is stuck, and says the same again and again
      std::string text; double at = -1; float worst = 1; bool begins = true;
      auto flush = [&] { if (!text.empty()) { bits.push_back({at < 0 ? from : at, text, worst, begins, voice}); begins = false; } text.clear(); at = -1; worst = 1; };
      for (int k = 0; k < m; k++) {
        const auto d = whisper_full_get_token_data_from_state(state_, i, k); if (d.id >= whisper_token_eot(ctx_)) continue; const std::string s = whisper_full_get_token_text_from_state(ctx_, state_, i, k); if (s.empty()) continue;
        if (!text.empty() && (close ? whole(text) : s[0] == ' ' && whole(text))) flush(); text += s; if (at < 0 && d.t_dtw >= 0) at = t0 + (double)d.t_dtw * 0.01; worst = std::min(worst, d.p); sum += d.plog; count++;
      }
      flush();
    }
    if (count) h.sure = (float)std::exp(sum / count); if (!count || h.sure < 0.2f) return; // it was guessing
    for (size_t i = 0; i < bits.size(); i++) { // a word ends where the next one begins, or at a pause before that
      const double next = i + 1 < bits.size() ? std::max(bits[i].at, bits[i + 1].at) : t1; int s = clampv((int)((bits[i].at - time(0)) / kStep), a, b), e = clampv((int)std::ceil((next - time(0)) / kStep), s + 1, std::max(b, s + 1)); double from = bits[i].at, to = next;
      int k = s; while (k < e && k < (int)talk_.size() && talk_[(size_t)k] < 0.35f) k++; if (k > s + 2 && k < e) { from = std::max(from, time(k) - 0.06); s = k; } // it begins after the silence
      if (!bits[i].voice) to = std::min(to, from + 0.4 + 0.08 * (double)bits[i].text.size()); int quiet = bits[i].voice ? 0 : -1 << 20; for (k = s + 3; k < e && k < (int)talk_.size(); k++) { quiet = talk_[(size_t)k] < 0.35f ? quiet + 1 : 0; if (quiet >= 6) { to = std::min(to, time(k + 1 - quiet) + 0.03); break; } }
      h.words.push_back({from, std::max(to, from + 0.04), bits[i].text, bits[i].p, bits[i].begins});
    }
  }
};

/// Elsewhere than on a Mac, what runs on the graphics chip and on this kind of processor are libraries beside this program.
void loadChips() {
#ifdef LADA_VULKAN
  ggml_backend_load_all_from_path(programFolder().c_str());
#endif
}

}  // namespace
}  // namespace lp

int main(int argc, char** argv) {
  using namespace lp; startProgram(true); std::map<std::string, std::string> opt; for (int i = 1; i + 1 < argc; i += 2) if (!strncmp(argv[i], "--", 2)) opt[argv[i] + 2] = argv[i + 1];
  if (!opt.count("speech") || !opt.count("voice") || !opt.count("input")) { fputs("beryl-listen --speech MODEL --voice MODEL --input FILE [--sound STREAM] [--from S] [--language xx] [--likely xx] [--known a-b,c-d]\n", stderr); return 2; }
  const bool loud = getenv("LADA_VERBOSE"); av_log_set_level(loud ? AV_LOG_WARNING : AV_LOG_FATAL); if (!loud) whisper_log_set([](ggml_log_level, const char*, void*) {}, nullptr); loadChips();
  Listener::Options o; o.speech = opt["speech"]; o.voice = opt["voice"]; o.input = opt["input"]; o.language = opt["language"]; o.likely = opt["likely"]; o.known = opt["known"]; if (opt.count("sound")) o.sound = atoi(opt["sound"].c_str()); o.from = atof(opt["from"].c_str()); if (opt.count("beam")) o.beam = clampv(atoi(opt["beam"].c_str()), 1, 8); if (opt.count("times")) o.times = atoi(opt["times"].c_str());
  static Listener l; std::string err; const double t = now(); const bool asked = !opt.count("alone");
  if (asked) std::thread([] { std::string s; int c; while ((c = getchar()) != EOF) { if (c != '\n') { s += (char)c; continue; } Json j; if (Json::parse(s, j)) { if (j["cmd"].str() == "quit") break; l.tell(j); } s.clear(); } _exit(0); }).detach(); // nobody wants to know any more
  if (!l.open(o, err)) { say(Json::object({{"event", "failed"}, {"error", err}})); fflush(stdout); _exit(1); }
  say(Json::object({{"event", "ready"}, {"seconds", now() - t}})); l.run(); if (loud) fprintf(stderr, "all in %.1f s\n", now() - t); fflush(stdout); _exit(0);
}
