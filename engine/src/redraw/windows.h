// SPDX-License-Identifier: AGPL-3.0
// Attention between windows of 128 words, for Apple's graphics chips. Every window of questions looks only at those windows of keys that a mask
// names: up to five slots of them, each with the same number of windows, the three earliest from before. Questions, keys and values lie as they come
// out of the network: words x heads x 128. The 8 x 8 matrices of the chip are spread over the 32 threads of a group, two numbers of a row each, as
// in MLX's own kernels.
#pragma once

namespace lp {

inline const char* const kWindowsHead = R"metal(
#include <metal_simdgroup>
#include <metal_simdgroup_matrix>
using namespace metal;
#define ALL _Pragma("clang loop unroll(full)")
template <typename D, typename A, typename B> static inline void mma(thread vec<D, 2>& d, thread vec<A, 2>& a, thread vec<B, 2>& b) {
  simdgroup_matrix<D, 8, 8> dm, cm; simdgroup_matrix<A, 8, 8> am; simdgroup_matrix<B, 8, 8> bm;
  reinterpret_cast<thread vec<A, 2>&>(am.thread_elements()) = a;
  reinterpret_cast<thread vec<B, 2>&>(bm.thread_elements()) = b;
  reinterpret_cast<thread vec<D, 2>&>(cm.thread_elements()) = d;
  simdgroup_multiply_accumulate(dm, am, bm, cm);
  d = reinterpret_cast<thread vec<D, 2>&>(dm.thread_elements());
}
static inline float rowmax(float2 v) { float t = max(v.x, v.y); t = max(t, simd_shuffle_xor(t, ushort(1))); return max(t, simd_shuffle_xor(t, ushort(8))); }
static inline float rowsum(float2 v) { float t = v.x + v.y; t += simd_shuffle_xor(t, ushort(1)); return t + simd_shuffle_xor(t, ushort(8)); }
)metal";

// Eight groups of threads do 64 of a window's words together, for one head; they take in 16 keys at a time.
inline const char* const kWindows = R"metal(
  constexpr int SGS = 8, BK = 16, TK = BK / 8, D = 128, TD = D / 8, HD = HEADS * D, PART = 16 / SGS;
  const uint lane = thread_index_in_simdgroup, sg = simdgroup_index_in_threadgroup, lid = sg * 32 + lane;
  const int part = threadgroup_position_in_grid.x, head = threadgroup_position_in_grid.y;
  const device uchar* sees = mask + (mask_shape[0] > 1 ? head * mask_shape[1] * mask_shape[2] : 0) + (first + part / PART) * mask_shape[2];
  const device half* const ks[5] = {k0, k1, k2, k3, k4}; const device half* const vs[5] = {v0, v1, v2, v3, v4};
  threadgroup uint4 kmem[BK * TD], vmem[BK * TD];
  threadgroup half* Ks = reinterpret_cast<threadgroup half*>(kmem); threadgroup half* Vs = reinterpret_cast<threadgroup half*>(vmem);
  const short row = (lane / 4 & 4) + (lane / 2 % 4), col = (lane / 4 & 2) * 2 + (lane % 2) * 2;
  const int mine = part * SGS * 8 + sg * 8 + row;
  vec<half, 2> Q[TD]; float2 O[TD];
  { const device half* q0 = q + size_t(mine) * HD + head * D + col; ALL for (short d = 0; d < TD; d++) { Q[d] = vec<half, 2>(q0[d * 8], q0[d * 8 + 1]); O[d] = 0; } }
  float top = -FLT_MAX, sum = 0;
  for (int slot = 0; slot < 5; slot++) for (int b = 0; b < WINDOWS; b++) {
    if (!sees[slot * WINDOWS + b]) continue;
    const device half* Kb = ks[slot] + size_t(b) * 128 * HD + head * D; const device half* Vb = vs[slot] + size_t(b) * 128 * HD + head * D;
    for (int s = 0; s < 128; s += BK) {
      threadgroup_barrier(mem_flags::mem_threadgroup);
      for (short i = lid; i < BK * TD; i += SGS * 32) {
        const short r = i / TD, c = i % TD;
        const uint4 k = *reinterpret_cast<const device uint4*>(Kb + size_t(s + r) * HD + c * 8); const thread half* kh = reinterpret_cast<const thread half*>(&k);
        ALL for (short j = 0; j < 8; j++) Ks[(c * 8 + j) * BK + r] = kh[j];
        vmem[r * TD + c] = *reinterpret_cast<const device uint4*>(Vb + size_t(s + r) * HD + c * 8);
      }
      threadgroup_barrier(mem_flags::mem_threadgroup);
      float2 S[TK]; ALL for (short i = 0; i < TK; i++) S[i] = 0;
      ALL for (short d = 0; d < TD; d++) {
        simdgroup_barrier(mem_flags::mem_none);
        ALL for (short i = 0; i < TK; i++) { const threadgroup half* p = Ks + (d * 8 + row) * BK + i * 8 + col; vec<half, 2> kt(p[0], p[1]); mma(S[i], Q[d], kt); }
      }
      float up = top;
      ALL for (short i = 0; i < TK; i++) { S[i] *= 0.08838834764831845f; up = max(up, rowmax(S[i])); }
      const float less = fast::exp(top - up); top = up; // what there is so far, seen from the highest score yet
      float2 all = 0;
      ALL for (short i = 0; i < TK; i++) { S[i] = fast::exp(S[i] - up); all += S[i]; }
      sum = sum * less + rowsum(all);
      ALL for (short d = 0; d < TD; d++) O[d] *= less;
      ALL for (short i = 0; i < TK; i++) {
        simdgroup_barrier(mem_flags::mem_none);
        ALL for (short d = 0; d < TD; d++) { const threadgroup half* p = Vs + (i * 8 + row) * D + d * 8 + col; vec<half, 2> vt(p[0], p[1]); mma(O[d], S[i], vt); }
      }
    }
  }
  const float one = 1 / sum;
  device half* o0 = out + size_t(mine) * HD + head * D + col;
  ALL for (short d = 0; d < TD; d++) { o0[d * 8] = half(O[d].x * one); o0[d * 8 + 1] = half(O[d].y * one); }
)metal";

}  // namespace lp
