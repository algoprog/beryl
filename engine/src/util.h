// SPDX-License-Identifier: AGPL-3.0
// Small shared helpers: timing, logging, a bounded blocking queue and a minimal JSON value.
#pragma once
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cctype>
#include <condition_variable>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace lp {

inline double now() { return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count(); }

/// Test builds only: LADA_TRACE=1 prints when things happen, in milliseconds since the last `traceZero = now()`.
#ifdef LADA_TEST
inline double traceZero = now();
inline void trace(const char* f, ...) { static const bool on = getenv("LADA_TRACE"); if (!on) return; char b[256]; va_list a; va_start(a, f); vsnprintf(b, sizeof b, f, a); va_end(a); fprintf(stderr, "%7.1f ms  %s\n", (now() - traceZero) * 1000, b); }
#else
#define trace(...) ((void)0)
#endif

inline void logf(const char* fmt, ...) {
  char b[2048]; va_list ap; va_start(ap, fmt); vsnprintf(b, sizeof b, fmt, ap); va_end(ap);
  fprintf(stderr, "[engine] %s\n", b); fflush(stderr);
}

template <class T> inline T clampv(T v, T lo, T hi) { return v < lo ? lo : v > hi ? hi : v; }

/// What a file's name ends with, in small letters: "mp4".
inline std::string extension(const std::string& path) {
  const size_t d = path.find_last_of('.'), s = path.find_last_of("/\\"); if (d == std::string::npos || (s != std::string::npos && d < s)) return ""; std::string e = path.substr(d + 1); for (char& c : e) c = (char)tolower((unsigned char)c); return e;
}

/// Bounded blocking queue. close(): producers stop, consumers drain. abort(): everyone stops, contents dropped.
template <class T> class Queue {
 public:
  explicit Queue(size_t cap = SIZE_MAX) : cap_(cap) {}
  bool push(T v) {
    std::unique_lock<std::mutex> l(m_);
    notFull_.wait(l, [&] { return q_.size() < cap_ || closed_ || aborted_; });
    if (closed_ || aborted_) return false;
    q_.push_back(std::move(v)); l.unlock(); notEmpty_.notify_one(); return true;
  }
  bool pop(T& v) {
    std::unique_lock<std::mutex> l(m_);
    notEmpty_.wait(l, [&] { return !q_.empty() || closed_ || aborted_; });
    if (aborted_ || q_.empty()) return false;
    v = std::move(q_.front()); q_.pop_front(); l.unlock(); notFull_.notify_one(); return true;
  }
  void close() { { std::lock_guard<std::mutex> l(m_); closed_ = true; } notEmpty_.notify_all(); notFull_.notify_all(); }
  void abort() { { std::lock_guard<std::mutex> l(m_); aborted_ = true; q_.clear(); } notEmpty_.notify_all(); notFull_.notify_all(); }
  size_t size() { std::lock_guard<std::mutex> l(m_); return q_.size(); }
 private:
  size_t cap_; std::deque<T> q_; std::mutex m_; std::condition_variable notEmpty_, notFull_; bool closed_ = false, aborted_ = false;
};

/// A few threads that share out work for whole pictures: run(n, f) calls f(0) to f(n - 1), and comes back when all of them are done.
class Hands {
 public:
  explicit Hands(int n) { for (int i = 0; i < n; i++) threads_.emplace_back([this] { work(); }); }
  ~Hands() { { std::lock_guard<std::mutex> l(m_); stop_ = true; } cv_.notify_all(); for (auto& t : threads_) t.join(); }
  int size() const { return (int)threads_.size(); }
  void run(int n, const std::function<void(int)>& f) {
    std::unique_lock<std::mutex> turn(turn_, std::try_to_lock); if (!turn || n < 2) { for (int i = 0; i < n; i++) f(i); return; } // they are busy with somebody else's
    { std::lock_guard<std::mutex> l(m_); f_ = &f; n_ = n; next_ = 0; busy_ = threads_.size(); round_++; } cv_.notify_all(); for (int i; (i = next_++) < n;) f(i);
    std::unique_lock<std::mutex> l(m_); done_.wait(l, [&] { return !busy_; });
  }
 private:
  std::mutex turn_, m_; std::condition_variable cv_, done_; const std::function<void(int)>* f_ = nullptr; std::atomic<int> next_{0}; int n_ = 0; size_t busy_ = 0; uint64_t round_ = 0; bool stop_ = false; std::vector<std::thread> threads_;
  void work() {
    for (uint64_t seen = 0;;) { const std::function<void(int)>* f; int n; { std::unique_lock<std::mutex> l(m_); cv_.wait(l, [&] { return stop_ || round_ != seen; }); if (stop_) return; seen = round_; f = f_; n = n_; } for (int i; (i = next_++) < n;) (*f)(i); std::lock_guard<std::mutex> l(m_); if (!--busy_) done_.notify_one(); }
  }
};
inline Hands& hands() { static Hands h(std::min(3, std::max(1, (int)std::thread::hardware_concurrency() - 1))); return h; }

/// Minimal JSON value, enough for the line protocol with the app.
class Json {
 public:
  enum Type { Null, Bool, Num, Str, Arr, Obj };
  Json() = default;
  Json(bool v) : t_(Bool), n_(v) {}
  Json(int v) : t_(Num), n_(v) {}
  Json(int64_t v) : t_(Num), n_((double)v) {}
  Json(double v) : t_(Num), n_(v) {}
  Json(const char* v) : t_(Str), s_(v) {}
  Json(std::string v) : t_(Str), s_(std::move(v)) {}
  static Json array() { Json j; j.t_ = Arr; return j; }
  static Json object() { Json j; j.t_ = Obj; return j; }
  static Json object(std::initializer_list<std::pair<const char*, Json>> kv) { Json j = object(); for (auto& p : kv) j.set(p.first, p.second); return j; }
  Json& set(const std::string& k, Json v) { t_ = Obj; for (auto& p : o_) if (p.first == k) { p.second = std::move(v); return *this; } o_.emplace_back(k, std::move(v)); return *this; }
  Json& push(Json v) { t_ = Arr; a_.push_back(std::move(v)); return *this; }
  Type type() const { return t_; }
  bool has(const char* k) const { for (auto& p : o_) if (p.first == k) return true; return false; }
  const Json& operator[](const char* k) const { static const Json none; for (auto& p : o_) if (p.first == k) return p.second; return none; }
  const std::vector<Json>& items() const { return a_; }
  const std::vector<std::pair<std::string, Json>>& fields() const { return o_; }
  double num(double d = 0) const { return t_ == Num || t_ == Bool ? n_ : d; }
  int integer(int d = 0) const { return t_ == Num || t_ == Bool ? (int)n_ : d; }
  bool boolean(bool d = false) const { return t_ == Bool || t_ == Num ? n_ != 0 : d; }
  std::string str(const std::string& d = "") const { return t_ == Str ? s_ : d; }
  std::string dump() const { std::string o; write(o); return o; }
  static bool parse(const std::string& s, Json& out) { const char *p = s.data(), *e = p + s.size(); return value(p, e, out, 0) && (ws(p, e), p == e); }
 private:
  Type t_ = Null; double n_ = 0; std::string s_; std::vector<Json> a_; std::vector<std::pair<std::string, Json>> o_;
  static void quote(std::string& o, const std::string& s) {
    o += '"';
    for (unsigned char c : s) {
      if (c == '"' || c == '\\') { o += '\\'; o += (char)c; }
      else if (c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", c); o += b; }
      else o += (char)c;
    }
    o += '"';
  }
  void write(std::string& o) const {
    switch (t_) {
      case Null: o += "null"; break;
      case Bool: o += n_ != 0 ? "true" : "false"; break;
      case Num: { if (!std::isfinite(n_)) { o += "null"; break; } char b[40]; if (n_ == std::floor(n_) && std::fabs(n_) < 1e15) snprintf(b, sizeof b, "%lld", (long long)n_); else snprintf(b, sizeof b, "%.9g", n_); o += b; break; }
      case Str: quote(o, s_); break;
      case Arr: o += '['; for (size_t i = 0; i < a_.size(); i++) { if (i) o += ','; a_[i].write(o); } o += ']'; break;
      case Obj: o += '{'; for (size_t i = 0; i < o_.size(); i++) { if (i) o += ','; quote(o, o_[i].first); o += ':'; o_[i].second.write(o); } o += '}'; break;
    }
  }
  static void ws(const char*& p, const char* e) { while (p < e && (*p == ' ' || *p == '\n' || *p == '\t' || *p == '\r')) p++; }
  static void utf8(std::string& o, uint32_t c) {
    if (c < 0x80) o += (char)c; else if (c < 0x800) { o += (char)(0xC0 | c >> 6); o += (char)(0x80 | (c & 63)); }
    else if (c < 0x10000) { o += (char)(0xE0 | c >> 12); o += (char)(0x80 | ((c >> 6) & 63)); o += (char)(0x80 | (c & 63)); }
    else { o += (char)(0xF0 | c >> 18); o += (char)(0x80 | ((c >> 12) & 63)); o += (char)(0x80 | ((c >> 6) & 63)); o += (char)(0x80 | (c & 63)); }
  }
  static bool hex4(const char*& p, const char* e, uint32_t& v) { if (e - p < 4) return false; v = 0; for (int i = 0; i < 4; i++) { char c = *p++; v = v * 16 + (c >= '0' && c <= '9' ? c - '0' : (c | 32) >= 'a' && (c | 32) <= 'f' ? (c | 32) - 'a' + 10 : 0); } return true; }
  static bool string(const char*& p, const char* e, std::string& s) {
    if (p >= e || *p != '"') return false; p++;
    while (p < e && *p != '"') {
      if (*p != '\\') { s += *p++; continue; }
      if (++p >= e) return false;
      char c = *p++;
      switch (c) {
        case 'n': s += '\n'; break; case 't': s += '\t'; break; case 'r': s += '\r'; break; case 'b': s += '\b'; break; case 'f': s += '\f'; break;
        case 'u': { uint32_t u; if (!hex4(p, e, u)) return false; if (u >= 0xD800 && u < 0xDC00 && e - p >= 6 && p[0] == '\\' && p[1] == 'u') { p += 2; uint32_t lo; if (!hex4(p, e, lo)) return false; u = 0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00); } utf8(s, u); break; }
        default: s += c;
      }
    }
    if (p >= e) return false; p++; return true;
  }
  static bool value(const char*& p, const char* e, Json& out, int depth) {
    ws(p, e); if (p >= e || depth > 32) return false;
    if (*p == '"') { out.t_ = Str; return string(p, e, out.s_); }
    if (*p == '{') {
      out = object(); p++; ws(p, e); if (p < e && *p == '}') { p++; return true; }
      while (true) { std::string k; ws(p, e); if (!string(p, e, k)) return false; ws(p, e); if (p >= e || *p++ != ':') return false; Json v; if (!value(p, e, v, depth + 1)) return false; out.o_.emplace_back(std::move(k), std::move(v)); ws(p, e); if (p >= e) return false; if (*p == ',') { p++; continue; } if (*p == '}') { p++; return true; } return false; }
    }
    if (*p == '[') {
      out = array(); p++; ws(p, e); if (p < e && *p == ']') { p++; return true; }
      while (true) { Json v; if (!value(p, e, v, depth + 1)) return false; out.a_.push_back(std::move(v)); ws(p, e); if (p >= e) return false; if (*p == ',') { p++; continue; } if (*p == ']') { p++; return true; } return false; }
    }
    auto lit = [&](const char* w) { size_t n = strlen(w); if ((size_t)(e - p) >= n && !memcmp(p, w, n)) { p += n; return true; } return false; };
    if (lit("true")) { out = Json(true); return true; } if (lit("false")) { out = Json(false); return true; } if (lit("null")) { out = Json(); return true; }
    std::string n; while (p < e && (isdigit((unsigned char)*p) || strchr("+-.eE", *p))) n += *p++;
    if (n.empty()) return false; out = Json(strtod(n.c_str(), nullptr)); return true;
  }
};

}  // namespace lp
