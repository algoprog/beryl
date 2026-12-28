// SPDX-License-Identifier: AGPL-3.0
#include "pieces.h"
#include "system.h"
#ifdef _WIN32
#include <io.h>
#else
#include <unistd.h>
#endif

namespace lp {

/// Sees to it that a file really is on the disk.
static bool settle(FILE* f) {
#ifdef _WIN32
  return !_commit(_fileno(f));
#else
  return !fsync(fileno(f));
#endif
}

Pieces::Pieces(std::string folder, std::string key) : folder_(std::move(folder)), key_(std::move(key)) {
  Piece p; while (get(count_, p, false)) { tail_ = p; count_++; if (p.last) break; } int64_t size, time; for (int i = count_; fileStamp(file(i), size, time); i++) removeFile(file(i));
}

void Pieces::clear() { for (int i = 0; i < count_; i++) removeFile(file(i)); count_ = 0; tail_ = Piece(); }

/// A line of JSON, then the bytes that it counts.
bool Pieces::add(const Piece& p, std::string& err) {
  Json list = Json::array(); for (auto& k : p.packets) { Json x = Json::array(); x.push(k.pts); x.push(k.dts); x.push(k.lasts); x.push((int)k.key); x.push((int64_t)k.data.size()); list.push(std::move(x)); }
  const std::string head = Json::object({{"key", key_}, {"time", p.time}, {"pts", p.pts}, {"next", p.next}, {"until", p.until}, {"last", p.last}, {"extra", (int64_t)p.extra.size()}, {"packets", list}}).dump() + "\n", to = file(count_), part = to + ".part"; FILE* f = fopen(part.c_str(), "wb"); bool ok = f && fwrite(head.data(), 1, head.size(), f) == head.size() && fwrite(p.extra.data(), 1, p.extra.size(), f) == p.extra.size();
  for (auto& k : p.packets) ok = ok && fwrite(k.data.data(), 1, k.data.size(), f) == k.data.size(); ok = ok && !fflush(f) && settle(f); if (f && fclose(f)) ok = false; ok = ok && replaceFile(part, to); if (!ok) { removeFile(part); err = "What is finished can’t be kept. Is the disk full?"; return false; }
  tail_ = p; tail_.packets.clear(); count_++; return true;
}

bool Pieces::get(int i, Piece& p, bool all) const {
  FILE* f = fopen(file(i).c_str(), "rb"); if (!f) return false; std::string head; for (int c; (c = getc(f)) != EOF && c != '\n' && head.size() < 1 << 24;) head += (char)c; Json j; bool ok = Json::parse(head, j) && j["key"].str() == key_; p = Piece(); size_t bytes = head.size() + 1;
  if (ok) { p.time = j["time"].num(); p.pts = (int64_t)j["pts"].num(); p.next = (int64_t)j["next"].num(); p.until = j["until"].num(); p.last = j["last"].boolean(); const size_t n = (size_t)clampv(j["extra"].num(), 0., 1e6); p.extra.resize(n); ok = fread(p.extra.data(), 1, n, f) == n; bytes += n; }
  for (auto& x : j["packets"].items()) { auto& v = x.items(); if (v.size() != 5 || v[4].num() < 0 || v[4].num() > 1e9) { ok = false; break; } const size_t n = (size_t)v[4].num(); bytes += n; if (!all || !ok) continue; Piece::Packet k; k.pts = (int64_t)v[0].num(); k.dts = (int64_t)v[1].num(); k.lasts = (int64_t)v[2].num(); k.key = v[3].boolean(); k.data.resize(n); ok = fread(k.data.data(), 1, n, f) == n; p.packets.push_back(std::move(k)); }
  fclose(f); int64_t size = 0, time; return ok && fileStamp(file(i), size, time) && (size_t)size == bytes; // (a disk that was full, or a computer that went off)
}

}  // namespace lp
