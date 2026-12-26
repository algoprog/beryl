// SPDX-License-Identifier: AGPL-3.0
// beryl-translate: a language model that translates subtitles. A program of its own, so that the memory it needs is free again when it
// ends, and a fault in it never reaches the player. How it is asked is up to the app (app/main/speech.js).
//
//   beryl-translate --model FILE
//
// In go lines of JSON: {"id":1,"turns":["what is asked first","what was the answer",...,"what is asked now"],"most":200}, up to 8 at a
// time are worked on together; {"cmd":"rest","times":x}: how long to pause after each step, for each second it took, below 0 until told
// otherwise; {"cmd":"forget"}: nobody needs the answers that are still missing; {"cmd":"quit"}, which is also what the end of the input means.
// Out come {"event":"ready"}, {"event":"failed","error":"..."}, {"id":1,"text":"..."} and {"id":1,"error":"..."}.
#include "../system.h"
#include <algorithm>
#include <ggml-backend.h>
#include <llama.h>
#include <unistd.h>

namespace lp {
namespace {

void say(const Json& j) { const std::string s = j.dump() + "\n"; fwrite(s.data(), 1, s.size(), stdout); fflush(stdout); }
/// Without a graphics chip the processor does it all, with each of its cores.
int hands() { return ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_GPU) || ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_IGPU) ? 4 : clampv((int)std::thread::hardware_concurrency() / 2, 4, 12); }

class Translator {
 public:
  bool open(const std::string& path, int together, std::string& err) {
    llama_backend_init(); auto m = llama_model_default_params(); m.n_gpu_layers = 99; model_ = llama_model_load_from_file(path.c_str(), m); if (!model_) { err = "The translation model can’t be loaded."; return false; } vocab_ = llama_model_get_vocab(model_);
    auto c = llama_context_default_params(); c.n_seq_max = (uint32_t)together; c.n_ctx = (uint32_t)(kRoom * together); c.n_batch = c.n_ubatch = 512; c.n_threads = c.n_threads_batch = hands(); c.no_perf = true; ctx_ = llama_init_from_model(model_, c); if (!ctx_) { err = "There is not enough memory to translate."; return false; }
    batch_ = llama_batch_ext_init(ctx_); lanes_.resize((size_t)together); auto s = llama_sampler_chain_default_params(); s.no_perf = true; pick_ = llama_sampler_chain_init(s); llama_sampler_chain_add(pick_, llama_sampler_init_greedy()); return true;
  }
  void tell(const Json& j) {
    const std::string c = j["cmd"].str(); { std::lock_guard<std::mutex> l(m_); if (c == "rest") rest_ = j["times"].num(); else if (c == "forget") { asked_.clear(); forget_ = true; } else if (j.has("turns")) asked_.push_back(j); } cv_.notify_all();
  }
  void run() { while (true) { const double t = now(); if (!step()) continue; std::unique_lock<std::mutex> l(m_); const double took = now() - t, until = now(); while (rest_ < 0 || now() - until < took * rest_) cv_.wait_for(l, std::chrono::milliseconds(rest_ < 0 ? 500 : 5)); } }

 private:
  static constexpr int kRoom = 1536; // tokens for each: what is asked and the answer
  struct Lane { int64_t id = -1; std::vector<llama_token> todo; /* not looked at yet */ int at = 0, most = 0, made = 0, row = -1; std::string text; llama_token last = LLAMA_TOKEN_NULL; };
  llama_model* model_ = nullptr; const llama_vocab* vocab_ = nullptr; llama_context* ctx_ = nullptr; llama_batch_ext* batch_ = nullptr; llama_sampler* pick_ = nullptr; std::vector<Lane> lanes_;
  std::mutex m_; std::condition_variable cv_; std::deque<Json> asked_; double rest_ = 0; bool forget_ = false;

  /// `ours`: codes such as <|im_start|> mean what they say. In what people wrote they are only text.
  void add(std::vector<llama_token>& to, const std::string& s, bool ours) const { const int n = -llama_tokenize(vocab_, s.data(), (int)s.size(), nullptr, 0, false, ours); if (n <= 0) return; const size_t at = to.size(); to.resize(at + (size_t)n); llama_tokenize(vocab_, s.data(), (int)s.size(), to.data() + at, n, false, ours); }
  bool begin(Lane& x, const Json& j) {
    x = Lane(); x.id = (int64_t)j["id"].num(); x.most = clampv(j["most"].integer(200), 1, kRoom / 2); const auto& turns = j["turns"].items(); const size_t n = turns.size();
    for (size_t i = 0; i < n; i++) { add(x.todo, i % 2 ? "<|im_start|>assistant\n" : "<|im_start|>user\n", true); add(x.todo, turns[i].str(), false); add(x.todo, "<|im_end|>\n", true); } add(x.todo, "<|im_start|>assistant\n<think>\n\n</think>\n\n", true);
    if (n % 2 && (int)x.todo.size() + x.most < kRoom) return true; say(Json::object({{"id", x.id}, {"error", "too long"}})); x.id = -1; return false;
  }
  void end(Lane& x, bool good) { if (good) { const char* w = " \n\t\r"; const size_t a = x.text.find_first_not_of(w), b = x.text.find_last_not_of(w); say(Json::object({{"id", x.id}, {"text", a == std::string::npos ? "" : x.text.substr(a, b - a + 1)}, {"cut", x.made >= x.most}})); } llama_memory_seq_rm(llama_get_memory(ctx_), (llama_seq_id)(&x - lanes_.data()), -1, -1); x.id = -1; }
  /// Moves all of them on by one token, or by what they are asked. False when there was nothing to do.
  bool step() {
    {
      std::unique_lock<std::mutex> l(m_); const bool idle = std::all_of(lanes_.begin(), lanes_.end(), [](const Lane& x) { return x.id < 0; }); if (idle) cv_.wait(l, [&] { return !asked_.empty(); }); const bool forget = std::exchange(forget_, false); l.unlock();
      if (forget) for (auto& x : lanes_) if (x.id >= 0) end(x, false);
    }
    for (auto& x : lanes_) while (x.id < 0) { Json j; { std::lock_guard<std::mutex> l(m_); if (asked_.empty()) break; j = std::move(asked_.front()); asked_.pop_front(); } begin(x, j); }
    llama_batch_ext_clear(batch_); int room = (int)llama_n_batch(ctx_);
    for (size_t i = 0; i < lanes_.size(); i++) if (Lane& x = lanes_[i]; x.id >= 0 && x.last != LLAMA_TOKEN_NULL) { const int k = llama_batch_ext_add_token(batch_, (llama_seq_id)i, x.last); llama_batch_ext_set_pos(batch_, k, &x.at); llama_batch_ext_set_output_logits(batch_, k, true); x.at++; x.row = k; room--; } else x.row = -1;
    for (size_t i = 0; i < lanes_.size(); i++) if (Lane& x = lanes_[i]; x.id >= 0 && !x.todo.empty() && room > 0) {
      const int n = std::min(room, (int)x.todo.size()); int k = -1; for (int a = 0; a < n; a++) { k = llama_batch_ext_add_token(batch_, (llama_seq_id)i, x.todo[(size_t)a]); llama_batch_ext_set_pos(batch_, k, &x.at); x.at++; } room -= n; x.todo.erase(x.todo.begin(), x.todo.begin() + n); if (x.todo.empty()) { llama_batch_ext_set_output_logits(batch_, k, true); x.row = k; }
    }
    if (room == (int)llama_n_batch(ctx_)) return false;
    if (llama_process(ctx_, LLAMA_PROCESS_TYPE_DECODE, batch_)) { for (auto& x : lanes_) if (x.id >= 0) { say(Json::object({{"id", x.id}, {"error", "the model stopped"}})); end(x, false); } return true; }
    for (auto& x : lanes_) if (x.id >= 0 && x.row >= 0) {
      const llama_token t = llama_sampler_sample(pick_, ctx_, x.row); if (llama_vocab_is_eog(vocab_, t)) { end(x, true); continue; } char b[256]; const int n = llama_token_to_piece(vocab_, t, b, sizeof b, 0, false); if (n > 0) x.text.append(b, (size_t)n); x.last = t; if (++x.made >= x.most) end(x, true);
    }
    return true;
  }
};

}  // namespace
}  // namespace lp

int main(int argc, char** argv) {
  using namespace lp; startProgram(true); std::map<std::string, std::string> opt; for (int i = 1; i + 1 < argc; i += 2) if (!strncmp(argv[i], "--", 2)) opt[argv[i] + 2] = argv[i + 1];
  if (!opt.count("model")) { fputs("beryl-translate --model FILE\n", stderr); return 2; } if (!getenv("LADA_VERBOSE")) llama_log_set([](ggml_log_level, const char*, void*) {}, nullptr);
#ifdef LADA_VULKAN
  ggml_backend_load_all_from_path(programFolder().c_str()); // as in listen.cpp
#endif
  static Translator t; std::string err; const double began = now(); std::thread([] { std::string s; int c; while ((c = getchar()) != EOF) { if (c != '\n') { s += (char)c; continue; } Json j; if (Json::parse(s, j)) { if (j["cmd"].str() == "quit") break; t.tell(j); } s.clear(); } fflush(stdout); _exit(0); }).detach();
  if (!t.open(opt["model"], opt.count("together") ? clampv(atoi(opt["together"].c_str()), 1, 8) : 4, err)) { say(Json::object({{"event", "failed"}, {"error", err}})); _exit(1); } say(Json::object({{"event", "ready"}, {"seconds", now() - began}})); t.run();
}
