// SPDX-License-Identifier: AGPL-3.0
#include "sound.h"
#include <numbers>

namespace lp {

constexpr double kMost = 0.97 /* of the loudest there is */, kAhead = 0.005, kBack = 0.12 /* seconds until it is as loud as before again */;

SoundLook SoundLook::of(const Json& j) {
  SoundLook l; l.gain = clampv(j["gain"].num(1), 0., 8.); l.voices = j["voices"].boolean(); l.track = j["track"].integer(-1); l.delay = clampv(j["delay"].num(0), -60., 60.);
  for (auto& b : j["bands"].items()) if (auto& n = b.items(); n.size() == 4 && l.bands.size() < 12) l.bands.push_back({(Kind)clampv(n[0].integer(), 0, 3), clampv(n[1].num(), 10., 20000.), clampv(n[2].num(), 0.1, 20.), clampv(n[3].num(), -24., 24.)}); return l;
}

void Biquad::set(const SoundLook::Band& b, double rate) {
  const double A = std::pow(10, b.db / 40), w = 2 * std::numbers::pi * std::min(b.hz, rate * 0.45) / rate, c = std::cos(w), s = std::sin(w), al = s / (2 * b.q), k = 2 * std::sqrt(A) * al; double a0 = 1;
  if (b.kind == SoundLook::Peak) { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; }
  else if (b.kind == SoundLook::HighPass) { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else { const double u = b.kind == SoundLook::LowShelf ? 1 : -1; b0 = A * ((A + 1) - u * (A - 1) * c + k); b1 = u * 2 * A * ((A - 1) - u * (A + 1) * c); b2 = A * ((A + 1) - u * (A - 1) * c - k); a0 = (A + 1) + u * (A - 1) * c + k; a1 = -u * 2 * ((A - 1) + u * (A + 1) * c); a2 = (A + 1) + u * (A - 1) * c - k; }
  b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
}

SoundShaper::SoundShaper(const SoundLook& l, int channels, int centre, double rate) : channels_(channels), centre_(centre), voices_(l.voices), gain_(l.gain), back_(1 - std::exp(-1 / (kBack * rate))) {
  bands_.resize((size_t)channels); for (auto& c : bands_) for (auto& b : l.bands) { Biquad q; q.set(b, rate); c.push_back(q); }
  for (const SoundLook::Band& b : {SoundLook::Band{SoundLook::HighPass, 90, 0.707, 0}, {SoundLook::LowShelf, 220, 0.707, -3}, {SoundLook::Peak, 2800, 0.7, 6}}) { Biquad q; q.set(b, rate); voice_.push_back(q); } // speech is understood by what is between 1000 and 5000 Hz
  ahead_ = std::max(1, (int)std::lround(kAhead * rate)); wait_.assign((size_t)channels, std::vector<float>((size_t)ahead_, 0.f)); ease_.assign((size_t)ahead_, 1.); sum_ = ahead_;
}

void SoundShaper::run(std::vector<std::vector<float>>& v, size_t from, size_t n) {
  double x[8]; const int ch = std::min(channels_, 8);
  for (size_t i = from; i < from + n; i++, n_++) {
    for (int c = 0; c < ch; c++) { x[c] = v[(size_t)c][i]; for (auto& b : bands_[(size_t)c]) x[c] = b.run(x[c]); }
    if (voices_) { // what is the same on both sides, or in the middle, is mostly speech
      double m = centre_ >= 0 ? x[centre_] : ch == 2 ? (x[0] + x[1]) / 2 : 0; const double s = ch == 2 ? (x[0] - x[1]) / 2 * 0.6 : 0; for (auto& b : voice_) m = b.run(m);
      if (centre_ >= 0) { for (int c = 0; c < ch; c++) if (c != centre_) x[c] *= 0.7; x[centre_] = ch > 1 ? m * 1.3 : m; } else if (ch == 2) { x[0] = m + s; x[1] = m - s; }
    }
    double peak = 0; for (int c = 0; c < ch; c++) { x[c] *= gain_; peak = std::max(peak, std::fabs(x[c])); }
    const double want = peak > kMost ? kMost / peak : 1; while (!low_.empty() && low_.back().second >= want) low_.pop_back(); low_.push_back({n_, want}); while (low_.front().first < n_ - ahead_) low_.pop_front();
    const double low = low_.front().second; now_ = low < now_ ? low : now_ + (low - now_) * back_; const size_t k = (size_t)(n_ % ahead_); sum_ += now_ - ease_[k]; ease_[k] = now_; const double g = sum_ / ahead_;
    for (int c = 0; c < ch; c++) { auto& w = wait_[(size_t)c][k]; v[(size_t)c][i] = (float)(w * g); w = (float)x[c]; }
  }
}

}  // namespace lp
