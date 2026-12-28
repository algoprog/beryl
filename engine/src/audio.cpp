// SPDX-License-Identifier: AGPL-3.0
#include "exporter.h"
#include <algorithm>

namespace lp {

AudioTranscoder::~AudioTranscoder() { avcodec_free_context(&dec_); avcodec_free_context(&enc_); swr_free(&swr_); av_frame_free(&frm_); av_packet_free(&pkt_); }

bool AudioTranscoder::open(const AVStream* in, bool globalHeader, std::string& err, const SoundLook* look, int most) {
  const AVCodec* d = avcodec_find_decoder(in->codecpar->codec_id); if (!d) { err = "no decoder for this sound"; return false; }
  dec_ = avcodec_alloc_context3(d); avcodec_parameters_to_context(dec_, in->codecpar); dec_->pkt_timebase = in->time_base; tb_ = in->time_base;
  if (avcodec_open2(dec_, d, nullptr) < 0) { err = "can't decode this sound"; return false; }
  int rate = dec_->sample_rate; if (rate != 44100 && rate != 48000 && (most < 6 || (rate != 32000 && rate != 24000 && rate != 22050))) rate = 48000;
  const int have = std::min(most, std::max(1, dec_->ch_layout.nb_channels));
  for (int attempt = 0; attempt < 3 && !enc_; attempt++) { // the system's encoder first, then stereo, then FFmpeg's own
    const AVCodec* e = attempt < 2 ? avcodec_find_encoder_by_name("aac_at") : avcodec_find_encoder_by_name("aac"); if (!e) continue; const int ch = attempt ? std::min(2, have) : have;
    enc_ = avcodec_alloc_context3(e); av_channel_layout_default(&enc_->ch_layout, ch); enc_->sample_rate = rate; enc_->sample_fmt = attempt < 2 ? AV_SAMPLE_FMT_S16 : AV_SAMPLE_FMT_FLTP; enc_->bit_rate = ch * 96000; enc_->time_base = {1, rate};
    if (globalHeader) enc_->flags |= AV_CODEC_FLAG_GLOBAL_HEADER; if (avcodec_open2(enc_, e, nullptr) < 0) avcodec_free_context(&enc_);
  }
  if (!enc_) { err = "can't encode this sound"; return false; }
  frm_ = av_frame_alloc(); pkt_ = av_packet_alloc(); fifo_.resize((size_t)enc_->ch_layout.nb_channels);
  if (look && look->shapes()) { shaper_ = std::make_unique<SoundShaper>(*look, enc_->ch_layout.nb_channels, av_channel_layout_index_from_channel(&enc_->ch_layout, AV_CHAN_FRONT_CENTER), enc_->sample_rate); skip_ = (size_t)shaper_->held(); } return true;
}

/// `n` samples of every channel on their way to the encoder.
void AudioTranscoder::add(std::vector<std::vector<float>>& v, size_t n) { if (shaper_) shaper_->run(v, 0, n); const size_t s = std::min(skip_, n); skip_ -= s; for (size_t c = 0; c < fifo_.size(); c++) fifo_[c].insert(fifo_[c].end(), v[c].begin() + (long)s, v[c].begin() + (long)n); }

void AudioTranscoder::drain(bool flush, const std::function<void(AVPacket*)>& out) {
  const int n = enc_->frame_size > 0 ? enc_->frame_size : 1024, ch = enc_->ch_layout.nb_channels; size_t at = 0; const size_t all = fifo_[0].size();
  auto collect = [&] { while (avcodec_receive_packet(enc_, pkt_) >= 0) { out(pkt_); av_packet_unref(pkt_); } };
  while (all - at >= (size_t)n || (flush && all > at)) {
    const int k = (int)std::min<size_t>((size_t)n, all - at); AVFrame* f = av_frame_alloc(); f->nb_samples = k; f->format = enc_->sample_fmt; av_channel_layout_copy(&f->ch_layout, &enc_->ch_layout); f->sample_rate = enc_->sample_rate; av_frame_get_buffer(f, 0);
    if (enc_->sample_fmt == AV_SAMPLE_FMT_S16) { auto* d = (int16_t*)f->data[0]; for (int i = 0; i < k; i++) for (int c = 0; c < ch; c++) d[i * ch + c] = (int16_t)std::lround(clampv(fifo_[(size_t)c][at + (size_t)i], -1.f, 1.f) * 32767); }
    else for (int c = 0; c < ch; c++) memcpy(f->data[c], fifo_[(size_t)c].data() + at, (size_t)k * 4);
    at += (size_t)k; f->pts = next_; next_ += k; avcodec_send_frame(enc_, f); av_frame_free(&f); collect();
  }
  for (auto& v : fifo_) v.erase(v.begin(), v.begin() + (long)at);
  if (flush) { avcodec_send_frame(enc_, nullptr); collect(); }
}

/// Silence, a few seconds at a time, as it can be hours.
void AudioTranscoder::quiet(int64_t n, const std::function<void(AVPacket*)>& out) { while (n > 0) { const auto k = (size_t)std::min<int64_t>(n, 4 * enc_->sample_rate); std::vector<std::vector<float>> none(fifo_.size(), std::vector<float>(k, 0.f)); add(none, k); n -= (int64_t)k; drain(false, out); } }
void AudioTranscoder::upTo(double t, const std::function<void(AVPacket*)>& out) { const int64_t n = (int64_t)std::llround(t * enc_->sample_rate) - due(); if (n > 0) { fresh_ = true; quiet(n, out); } }

bool AudioTranscoder::feed(const AVPacket* p, const std::function<void(AVPacket*)>& out) {
  avcodec_send_packet(dec_, p); const int ch = enc_->ch_layout.nb_channels;
  while (avcodec_receive_frame(dec_, frm_) >= 0) {
    if (!swr_) { swr_alloc_set_opts2(&swr_, &enc_->ch_layout, AV_SAMPLE_FMT_FLTP, enc_->sample_rate, &frm_->ch_layout, (AVSampleFormat)frm_->format, frm_->sample_rate, 0, nullptr); if (!swr_ || swr_init(swr_) < 0) { swr_free(&swr_); av_frame_unref(frm_); return false; } }
    const int64_t t = frm_->best_effort_timestamp == AV_NOPTS_VALUE ? AV_NOPTS_VALUE : av_rescale_q(frm_->best_effort_timestamp, tb_, enc_->time_base);
    size_t cut = 0; // samples of these that are not wanted
    if (steady_) { if (t != AV_NOPTS_VALUE) { const int64_t gap = t + (int64_t)std::llround(late_ * enc_->sample_rate) - due(), few = fresh_ ? 0 : enc_->sample_rate / 10; if (gap > few) { quiet(gap, out); fresh_ = false; } else if (gap < -few) { cut = (size_t)-gap; fresh_ = true; } else fresh_ = false; } }
    else if (next_ == AV_NOPTS_VALUE) next_ = t == AV_NOPTS_VALUE ? 0 : t;
    else if (t != AV_NOPTS_VALUE) { const int64_t gap = t - due(); if (gap > enc_->sample_rate / 10 && gap < (int64_t)enc_->sample_rate * 60) { std::vector<std::vector<float>> none((size_t)ch, std::vector<float>((size_t)gap, 0.f)); add(none, (size_t)gap); } } // holes in the sound stay, as silence
    const int cap = swr_get_out_samples(swr_, frm_->nb_samples); std::vector<std::vector<float>> o((size_t)ch, std::vector<float>((size_t)std::max(1, cap))); uint8_t* ptr[8] = {}; for (int c = 0; c < ch; c++) ptr[c] = (uint8_t*)o[(size_t)c].data();
    const int got = swr_convert(swr_, ptr, cap, (const uint8_t**)frm_->extended_data, frm_->nb_samples); if (cut && got > (int)cut) { for (auto& v : o) v.erase(v.begin(), v.begin() + (long)cut); fresh_ = false; } int64_t n = std::max(0, got - (int)cut); if (until_ != INT64_MAX) n = clampv<int64_t>(until_ - due(), 0, n); if (n) add(o, (size_t)n); av_frame_unref(frm_);
  }
  if (!p && shaper_) { std::vector<std::vector<float>> none((size_t)ch, std::vector<float>((size_t)shaper_->held(), 0.f)); add(none, none[0].size()); }
  if (!fifo_[0].empty() || !p) drain(p == nullptr, out); return true;
}

}  // namespace lp
