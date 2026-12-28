// SPDX-License-Identifier: AGPL-3.0
#include "redrawer.h"
#if defined(__APPLE__) && !defined(LADA_VULKAN)
#include "system.h"
#include <csignal>
#include <fcntl.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>
extern char** environ;

namespace lp {

static std::string programFile() { return programFolder() + "/redraw/beryl-redraw"; }
std::string Redrawer::without() { static const bool there = access(programFile().c_str(), X_OK) == 0; return there ? "" : "FlashVSR is not in this version."; }

static size_t bytesOf(int w, int h, int bits) { return ((size_t)w * (size_t)h + 2 * (size_t)((w + 1) / 2) * (size_t)((h + 1) / 2)) * (bits > 8 ? 2 : 1); }
/// Both planes of a picture from normal memory into one piece, or back.
static void copy(const Pixels& p, uint8_t* b, bool back) { const size_t by = p.bits > 8 ? 2 : 1; for (int i : {0, 1}) { const size_t row = (i ? (size_t)((p.width + 1) / 2) * 2 : (size_t)p.width) * by; for (int y = 0; y < (i ? (p.height + 1) / 2 : p.height); y++, b += row) { uint8_t* q = p.data[i] + y * p.stride[i]; if (back) memcpy(q, b, row); else memcpy(b, q, row); } } }

bool Redrawer::start(const FramePtr& like) {
  int in[2], out[2], err[2]; if (pipe(in)) return false; if (pipe(out)) { close(in[0]); close(in[1]); return false; } if (pipe(err)) { for (int f : {in[0], in[1], out[0], out[1]}) close(f); return false; } for (int f : {in[1], out[0], err[0]}) fcntl(f, F_SETFD, FD_CLOEXEC);
  const Pixels p = be_.pixels(*like, false); const ColorInfo& c = like->color; char size[4][64]; snprintf(size[0], 64, "%dx%d", like->width, like->height); snprintf(size[1], 64, "%dx%d", o_.width, o_.height); snprintf(size[2], 64, "%.3f,%.3f", p.shift[0], p.shift[1]); snprintf(size[3], 64, "%lld", (long long)o_.first);
  const std::string file = programFile(), bits = c.bits > 8 ? "10" : "8", matrix = std::to_string(c.matrix), warm = std::to_string(o_.warm); const char* args[] = {file.c_str(), "--model", o_.model.c_str(), "--from", size[0], "--to", size[1], "--shift", size[2], "--first", size[3], "--warm", warm.c_str(), "--bits", bits.c_str(), "--out", bits.c_str(), "--matrix", matrix.c_str(), "--full", c.full ? "1" : "0", "--say", getenv("LADA_VERBOSE") ? "1" : "0", nullptr};
  posix_spawn_file_actions_t f; posix_spawn_file_actions_init(&f); posix_spawn_file_actions_adddup2(&f, in[0], 0); posix_spawn_file_actions_adddup2(&f, out[1], 1); posix_spawn_file_actions_adddup2(&f, err[1], 2); posix_spawnattr_t a; posix_spawnattr_init(&a); sigset_t held; sigemptyset(&held); sigaddset(&held, SIGUSR1); sigaddset(&held, SIGUSR2); posix_spawnattr_setsigmask(&a, &held); // rest() can come before it listens
  posix_spawnattr_setflags(&a, POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGMASK); pid_t pid = 0; const int r = posix_spawn(&pid, file.c_str(), &f, &a, (char* const*)args, environ); posix_spawn_file_actions_destroy(&f); posix_spawnattr_destroy(&a); for (int k : {in[0], out[1], err[1]}) close(k);
  std::lock_guard<std::mutex> l(m_); like_ = like; if (r) { said_ = std::string("FlashVSR does not start: ") + strerror(r); for (int k : {in[1], out[0], err[0]}) close(k); return false; }
  pid_ = pid; in_ = in[1]; back_ = out[0]; told_ = err[0]; if (unwanted_) kill(pid, SIGKILL); else if (resting_) kill(pid, SIGUSR1); reader_ = std::thread([this] { read(); });
  listener_ = std::thread([this] { FILE* s = fdopen(told_, "r"); char b[2048]; while (s && fgets(b, sizeof b, s)) { std::string t(b); while (!t.empty() && (t.back() == '\n' || t.back() == '\r')) t.pop_back(); if (t.empty()) continue; fprintf(stderr, "%s\n", t.c_str()); if (t.rfind("[engine]", 0)) { std::lock_guard<std::mutex> k(m_); said_ = t; } } if (s) fclose(s); else close(told_); }); return true;
}

bool Redrawer::push(const FramePtr& f) {
  if (in_ < 0 && !start(f)) return false; const Pixels p = be_.pixels(*f, false); if (!p.data[0] || f->width != like_->width || f->height != like_->height) return false; std::vector<uint8_t> b(1 + bytesOf(f->width, f->height, p.bits)); b[0] = 'P'; copy(p, b.data() + 1, false);
  { std::lock_guard<std::mutex> l(m_); if (unwanted_) return false; line_.push_back({f->index, f->pts, f->lasts, f->time}); given_++; } return writeAll(in_, b.data(), b.size());
}

void Redrawer::read() {
  const int W = o_.width, H = o_.height; std::vector<uint8_t> b(bytesOf(W, H, like_->color.bits)); int64_t before = o_.warm ? 16 * o_.warm - 3 : 0;
  while (true) {
    size_t n = 0; while (n < b.size()) { const ssize_t k = ::read(back_, b.data() + n, b.size() - n); if (k > 0) n += (size_t)k; else if (k == 0 || errno != EINTR) break; } if (n < b.size()) break;
    Shown s; { std::lock_guard<std::mutex> l(m_); if ((int64_t)line_.size() <= before) break; line_.erase(line_.begin(), line_.begin() + (long)before); before = 0; s = line_.front(); line_.pop_front(); got_++; }
    FramePtr f = be_.blank(*like_, W, H); if (f) { const Pixels p = be_.pixels(*f, true); if (p.data[0]) copy(p, b.data(), true); else f.reset(); } if (f) { f->index = s.index; f->pts = s.pts; f->lasts = s.lasts; f->time = s.time; } if (!f || !out_(f)) { end(); break; }
  }
}

void Redrawer::reap() {
  if (reader_.joinable()) reader_.join(); if (listener_.joinable()) listener_.join(); int pid; { std::lock_guard<std::mutex> l(m_); pid = pid_; } if (pid) { int s = 0; pid_t r; siginfo_t i; while (waitid(P_PID, (id_t)pid, &i, WEXITED | WNOWAIT) < 0 && errno == EINTR) {} std::lock_guard<std::mutex> l(m_); while ((r = waitpid(pid, &s, 0)) < 0 && errno == EINTR) {} status_ = s; pid_ = 0; } // (its number is free only after that)
  if (in_ >= 0) { close(in_); close(back_); in_ = back_ = -1; }
}

bool Redrawer::finish(std::string& err) {
  if (in_ < 0) { err = why(); return false; } const char e = 'E'; const bool sent = writeAll(in_, &e, 1); reap(); std::lock_guard<std::mutex> l(m_); const int64_t due = given_ - (o_.warm ? 16 * o_.warm - 3 : 0); if (sent && !unwanted_ && WIFEXITED(status_) && !WEXITSTATUS(status_) && got_ == due) return true;
  if (!unwanted_) err = !said_.empty() ? said_ : "FlashVSR has stopped. There may not have been enough memory: a smaller size needs less, and so does closing other programs."; return false;
}

void Redrawer::end() { std::lock_guard<std::mutex> l(m_); unwanted_ = true; if (pid_) kill(pid_, SIGKILL); }
void Redrawer::rest(bool on) { std::lock_guard<std::mutex> l(m_); if (resting_ != on && pid_) kill(pid_, on ? SIGUSR1 : SIGUSR2); resting_ = on; }
void Redrawer::stop() { end(); reap(); }
std::string Redrawer::why() { end(); reap(); std::lock_guard<std::mutex> l(m_); return !said_.empty() ? said_ : "FlashVSR has stopped. There may not have been enough memory: a smaller size needs less, and so does closing other programs."; }

}  // namespace lp

#else

namespace lp {
std::string Redrawer::without() { return "FlashVSR needs a Mac with one of Apple’s own chips."; }
bool Redrawer::start(const FramePtr&) { return false; }
bool Redrawer::push(const FramePtr&) { return false; }
bool Redrawer::finish(std::string& err) { err = without(); return false; }
void Redrawer::end() {} void Redrawer::rest(bool) {} void Redrawer::stop() {} void Redrawer::read() {} void Redrawer::reap() {}
std::string Redrawer::why() { return without(); }
}  // namespace lp

#endif
