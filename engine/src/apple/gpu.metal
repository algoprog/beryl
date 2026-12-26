// SPDX-License-Identifier: AGPL-3.0
// GPU half of the Apple backend: colour conversion and scaling, the deformable convolutions of the restorer, compositing.
#include <metal_stdlib>
#include <metal_simdgroup_matrix>
using namespace metal;

// ---- video <-> network ----------------------------------------------------------------------------------------------

struct ToPlanar {
  float2 scale, offset;             // luma position = (cell - lo + 0.5) * scale + offset
  float2 lumaInv;                   // 1 / luma texture size
  float2 chromaMul, chromaAdd;      // normalised chroma position = luma position * mul + add
  float4 coef;                      // R from Cr, G from Cb, G from Cr, B from Cb
  float4 range;                     // Y scale, Y offset, C scale, C offset
  uint2 size, lo, hi;               // destination, and the part of it the picture covers
  float pad; uint bgr;
};
/// Any crop of a YCbCr picture -> planar half RGB or BGR in [0,1], bilinear like the networks were trained with.
kernel void to_planar(texture2d<float> Y [[texture(0)]], texture2d<float> C [[texture(1)]], constant ToPlanar& p [[buffer(0)]], device half* dst [[buffer(1)]], uint2 g [[thread_position_in_grid]]) {
  constexpr sampler s(coord::normalized, address::clamp_to_edge, filter::linear);
  const uint n = p.size.x * p.size.y, i = g.y * p.size.x + g.x; float3 v = p.pad;
  if (all(g >= p.lo) && all(g < p.hi)) {
    const float2 q = (float2(g - p.lo) + 0.5f) * p.scale + p.offset;
    const float y = Y.sample(s, q * p.lumaInv).x * p.range.x + p.range.y; const float2 c = C.sample(s, q * p.chromaMul + p.chromaAdd).xy * p.range.z + p.range.w;
    v = saturate(float3(y + p.coef.x * c.y, y - p.coef.y * c.x - p.coef.z * c.y, y + p.coef.w * c.x));
  }
  if (p.bgr) v = v.zyx;
  dst[i] = half(v.x); dst[n + i] = half(v.y); dst[2 * n + i] = half(v.z);
}
/// Mean green of every 16x16 block of the detector's input: a tiny picture used to notice cuts.
kernel void signature(device const half* src [[buffer(0)]], device float* dst [[buffer(1)]], constant uint2& size [[buffer(2)]], uint2 g [[thread_position_in_grid]]) {
  float a = 0; device const half* p = src + size.x * size.y + (g.y * 16) * size.x + g.x * 16;
  for (uint y = 1; y < 16; y += 2) for (uint x = 1; x < 16; x += 2) a += p[y * size.x + x];
  dst[g.y * (size.x / 16) + g.x] = a / 64;
}

struct Quad { float4 rect, uv; };
struct QuadOut { float4 pos [[position]]; float2 uv; };
vertex QuadOut quad_v(uint v [[vertex_id]], constant Quad& q [[buffer(0)]]) {
  const float2 t = float2(v & 1, v >> 1); return {float4(mix(q.rect.xy, q.rect.zw, t), 0, 1), mix(q.uv.xy, q.uv.zw, t)};
}
/// Source samples for each one written (2 where 4:2:2 or 4:4:4 colour becomes 4:2:0), where they sit, and the factor between 8- and 10-bit numbers.
struct Copy { float2 step, shift; float gain; };
fragment float4 copy_f(QuadOut i [[stage_in]], texture2d<float> src [[texture(0)]], constant Copy& q [[buffer(0)]]) {
  if (all(q.step == 1)) return src.read(uint2(i.pos.xy)) * q.gain;
  constexpr sampler s(coord::pixel, address::clamp_to_edge, filter::linear); const float2 p = i.pos.xy * q.step - q.shift, d = {q.step.x > 1 ? 0.5f : 0, 0};
  return 0.5f * q.gain * (src.sample(s, p - d) + src.sample(s, p + d));
}
/// Restored patch, enlarged with a Catmull-Rom filter (nine bilinear fetches), weighted by its blend mask.
fragment float4 patch_f(QuadOut in [[stage_in]], texture2d<float> tex [[texture(0)]], texture2d<float> mask [[texture(1)]], constant float& gain [[buffer(0)]]) {
  constexpr sampler s(coord::normalized, address::clamp_to_edge, filter::linear);
  const float2 size = float2(tex.get_width(), tex.get_height()), p = in.uv * size, c = floor(p - 0.5f) + 0.5f, f = p - c;
  const float2 w0 = f * (-0.5f + f * (1.0f - 0.5f * f)), w1 = 1.0f + f * f * (-2.5f + 1.5f * f), w2 = f * (0.5f + f * (2.0f - 1.5f * f)), w3 = f * f * (-0.5f + 0.5f * f);
  const float2 w12 = w1 + w2, t0 = (c - 1) / size, t3 = (c + 2) / size, t12 = (c + w2 / w12) / size;
  float4 o = (tex.sample(s, float2(t0.x, t0.y)) * w0.x + tex.sample(s, float2(t12.x, t0.y)) * w12.x + tex.sample(s, float2(t3.x, t0.y)) * w3.x) * w0.y
           + (tex.sample(s, float2(t0.x, t12.y)) * w0.x + tex.sample(s, float2(t12.x, t12.y)) * w12.x + tex.sample(s, float2(t3.x, t12.y)) * w3.x) * w12.y
           + (tex.sample(s, float2(t0.x, t3.y)) * w0.x + tex.sample(s, float2(t12.x, t3.y)) * w12.x + tex.sample(s, float2(t3.x, t3.y)) * w3.x) * w3.y;
  return float4(saturate(o.xy * gain), 0, mask.sample(s, in.uv).x);
}

// ---- restorer: everything between two Neural Engine calls -------------------------------------------------------------

constant int N = 64;                // feature maps are 64x64
constant int NN = 64 * 64;
constexpr sampler zeros(coord::pixel, address::clamp_to_zero, filter::linear);

/// Planar features -> texture array (16 slices of 4 channels), so the texture unit does the bilinear sampling.
kernel void interleave(device const half* src [[buffer(0)]], texture2d_array<half, access::write> dst [[texture(0)]], uint3 g [[thread_position_in_grid]]) {
  const uint p = g.y * N + g.x, c = g.z * 4;
  dst.write(half4(src[c * NN + p], src[(c + 1) * NN + p], src[(c + 2) * NN + p], src[(c + 3) * NN + p]), g.xy, g.z);
}
/// dst(x) = src(x + flow(x)), zero outside.
kernel void warp_feat(texture2d_array<half> src [[texture(0)]], device const half* flow [[buffer(0)]], device half* dst [[buffer(1)]], uint3 g [[thread_position_in_grid]]) {
  const uint p = g.y * N + g.x, c = g.z * 4; const half4 v = src.sample(zeros, float2(g.xy) + 0.5f + float2(flow[p], flow[NN + p]), g.z);
  dst[c * NN + p] = v.x; dst[(c + 1) * NN + p] = v.y; dst[(c + 2) * NN + p] = v.z; dst[(c + 3) * NN + p] = v.w;
}
/// Second-order flow: f1 + warp(previous flow, f1).
kernel void compose_flow(device const half* f1 [[buffer(0)]], device const half* fp [[buffer(1)]], device half* dst [[buffer(2)]], uint2 g [[thread_position_in_grid]]) {
  const int p = g.y * N + g.x; const float2 f = float2(f1[p], f1[NN + p]), q = float2(g) + f, b = floor(q), w = q - b; const int2 i = int2(b); float2 a = 0;
  for (int dy = 0; dy < 2; dy++) for (int dx = 0; dx < 2; dx++) {
    const int2 s = i + int2(dx, dy); if (any(s < 0) || any(s >= N)) continue;
    a += (dx ? w.x : 1 - w.x) * (dy ? w.y : 1 - w.y) * float2(fp[s.y * N + s.x], fp[NN + s.y * N + s.x]);
  }
  dst[p] = half(f.x + a.x); dst[NN + p] = half(f.y + a.y);
}
/// Modulated deformable 3x3 convolution, 128 -> 64 channels, 16 offset groups of 8 channels.
/// One SIMD-group handles 8 pixels; every lane owns one pixel row and two channel columns of an 8x8 fragment, so texture
/// fetches fill the sample matrix directly and the 1152 -> 64 product runs as 8x8 matrix multiplies.
kernel void dcn(texture2d_array<half> t1 [[texture(0)]], texture2d_array<half> t2 [[texture(1)]],
                device const half* offs [[buffer(0)]], device const half* fl1 [[buffer(1)]], device const half* fl2 [[buffer(2)]],
                device const half* W [[buffer(3)]], device const half* bias [[buffer(4)]], device half* out [[buffer(5)]],
                uint tg [[threadgroup_position_in_grid]], ushort lane [[thread_index_in_simdgroup]], ushort sgi [[simdgroup_index_in_threadgroup]]) {
  const ushort q = lane / 4, row = (q & 4) + ((lane / 2) % 4), col = (q & 2) * 2 + (lane % 2) * 2, hi = col >= 4; const bool ba = (col & 2) != 0;
  simdgroup_matrix<float, 8, 8> O[8]; for (int j = 0; j < 8; j++) O[j] = simdgroup_matrix<float, 8, 8>(0);
  const uint p = (tg * 8 + sgi) * 8 + row; const float2 xy = float2(p & 63, p >> 6) + 0.5f, a = xy + float2(fl1[p], fl1[NN + p]), b = xy + float2(fl2[p], fl2[NN + p]);
  for (ushort g = 0; g < 16; g++) {
    const ushort slice = (g & 7) * 2 + hi;
    for (ushort k = 0; k < 9; k++) {
      device const half* o = offs + (g * 18 + 2 * k) * NN + p; device const half* m = offs + (288 + g * 9 + k) * NN + p;
      const half2 d = 10.0h * tanh(half2(o[NN], o[0])); const half mk = 1.0h / (1.0h + exp(-m[0]));
      const float2 pos = (g < 8 ? a : b) + float2(k % 3, k / 3) - 1.0f + float2(d);
      const half4 v = g < 8 ? t1.sample(zeros, pos, slice) : t2.sample(zeros, pos, slice);
      simdgroup_matrix<float, 8, 8> S; reinterpret_cast<thread float2&>(S.thread_elements()) = float2((ba ? v.zw : v.xy) * mk);
      device const half* w = W + (g * 9 + k) * 512 + row * 64 + col;
      for (int j = 0; j < 8; j++) {
        simdgroup_matrix<float, 8, 8> B; reinterpret_cast<thread float2&>(B.thread_elements()) = float2(w[j * 8], w[j * 8 + 1]);
        simdgroup_multiply_accumulate(O[j], S, B, O[j]);
      }
    }
  }
  for (int j = 0; j < 8; j++) {
    const half2 v = half2(reinterpret_cast<thread float2&>(O[j].thread_elements())); const uint c = j * 8 + col;
    out[c * NN + p] = v.x + bias[c]; out[(c + 1) * NN + p] = v.y + bias[c + 1];
  }
}

// ---- captures ---------------------------------------------------------------------------------------------------------

/// Box-filtered copy at half or quarter size, for mosaics far larger than the network's input.
kernel void shrink(texture2d<float> src [[texture(0)]], texture2d<float, access::write> dst [[texture(1)]], constant float4& p [[buffer(0)]] /* origin, factor */, uint2 g [[thread_position_in_grid]]) {
  constexpr sampler s(coord::pixel, address::clamp_to_edge, filter::linear);
  const float2 c = p.xy + (float2(g) + 0.5f) * p.z; const float d = p.z * 0.25f; float4 v = 0;
  if (p.z <= 2) v = src.sample(s, c); else v = 0.25f * (src.sample(s, c + float2(-d, -d)) + src.sample(s, c + float2(d, -d)) + src.sample(s, c + float2(-d, d)) + src.sample(s, c + float2(d, d)));
  dst.write(v, g);
}

// ---- super-resolution and pictures in between --------------------------------------------------------------------------

/// Any picture -> RGB at the working size of the motion networks, as planes for the Neural Engine and as a texture to be shifted.
/// Strong reductions average four fetches; beyond the picture its edge goes on.
kernel void work_picture(texture2d<float> Y [[texture(0)]], texture2d<float> C [[texture(1)]], texture2d<half, access::write> tex [[texture(2)]], constant ToPlanar& p [[buffer(0)]], device half* dst [[buffer(1)]], uint2 g [[thread_position_in_grid]]) {
  constexpr sampler s(coord::normalized, address::clamp_to_edge, filter::linear);
  const uint n = p.size.x * p.size.y, i = g.y * p.size.x + g.x; float2 at[4]; const bool strong = p.scale.x > 2.1f; const float2 q = (float2(g) + 0.5f) * p.scale + p.offset, d = p.scale * 0.25f; float3 v = 0;
  at[0] = strong ? q - d : q; at[1] = q + float2(d.x, -d.y); at[2] = q + float2(-d.x, d.y); at[3] = q + d; const int k = strong ? 4 : 1;
  for (int j = 0; j < k; j++) {
    const float y = Y.sample(s, at[j] * p.lumaInv).x * p.range.x + p.range.y; const float2 c = C.sample(s, at[j] * p.chromaMul + p.chromaAdd).xy * p.range.z + p.range.w;
    v += saturate(float3(y + p.coef.x * c.y, y - p.coef.y * c.x - p.coef.z * c.y, y + p.coef.w * c.x));
  }
  const half3 o = half3(v / k); dst[i] = o.x; dst[n + i] = o.y; dst[2 * n + i] = o.z; tex.write(half4(o, 1), g);
}
/// Four planes -> one texture.
kernel void planes4(device const half* src [[buffer(0)]], constant uint2& size [[buffer(1)]] /* row length, rows */, texture2d<half, access::write> dst [[texture(0)]], uint2 g [[thread_position_in_grid]]) {
  const uint n = size.x * size.y, i = g.y * size.x + g.x; dst.write(half4(src[i], src[n + i], src[2 * n + i], src[3 * n + i]), g);
}
/// Puts one enlarged tile where it belongs in the brightness of the picture at twice the size.
struct Tile { uint2 size /* row length and rows of its planes */, from /* first of its pixels to use */, to /* where that goes, in pixels before enlarging */, count; float4 colour /* scale, offset, and what blue and red difference add where the file's own matrix is not BT.709 */; float2 chromaMul, chromaAdd; float2 chroma /* scale, offset */; };
kernel void place_tile(device const half* src [[buffer(0)]], constant Tile& t [[buffer(1)]], texture2d<float> C [[texture(0)]], texture2d<float, access::write> dst [[texture(1)]], uint2 g [[thread_position_in_grid]]) {
  constexpr sampler s(coord::normalized, address::clamp_to_edge, filter::linear);
  const uint2 q = g / 2 + t.from, o = t.to * 2 + g; const uint c = (g.y & 1) * 2 + (g.x & 1); float y = saturate(float(src[(c * t.size.y + q.y) * t.size.x + q.x]));
  if (t.colour.z != 0) { const float2 d = C.sample(s, (float2(o) + 0.5f) * 0.5f * t.chromaMul + t.chromaAdd).xy * t.chroma.x + t.chroma.y; y += dot(d, t.colour.zw); }
  dst.write(y * t.colour.x + t.colour.y, o);
}

struct Motion { uint2 size /* row length and rows of the planes written */, prev /* the same of the planes read */, cells /* of the coarser look that were read */; float k /* working pixels per cell */, kPrev, t; uint last; };
/// What the first look sees: both pictures and their features, one cell for every 32x32 pixels, and the moment asked for.
kernel void motion_first(texture2d<half> A [[texture(0)]], texture2d<half> B [[texture(1)]], texture2d<half> fA [[texture(2)]], texture2d<half> fB [[texture(3)]], constant Motion& m [[buffer(0)]], device half* dst [[buffer(1)]], uint2 g [[thread_position_in_grid]]) {
  constexpr sampler s(coord::pixel, address::clamp_to_edge, filter::linear); const float2 q = (float2(g) + 0.5f) * m.k; const uint n = m.size.x * m.size.y, i = g.y * m.size.x + g.x;
  const half4 a = A.sample(s, q), b = B.sample(s, q), c = fA.sample(s, q), d = fB.sample(s, q);
  for (uint j = 0; j < 3; j++) { dst[j * n + i] = a[j]; dst[(3 + j) * n + i] = b[j]; } for (uint j = 0; j < 4; j++) { dst[(6 + j) * n + i] = c[j]; dst[(10 + j) * n + i] = d[j]; } dst[14 * n + i] = half(m.t);
}
/// Plane `c` of a look's result at one of its cells (its planes come before a pixel shuffle by 2).
static inline float cell(device const half* src, constant Motion& m, uint c, int2 p) { p = clamp(p, 0, int2(m.cells) - 1); return src[((c * 4 + (p.y & 1) * 2 + (p.x & 1)) * m.prev.y + (p.y >> 1)) * m.prev.x + (p.x >> 1)]; }
struct Between { int2 p; float2 w; };
static inline Between cells(float2 working, float k) { const float2 q = working / k - 0.5f, b = floor(q); return {int2(b), q - b}; }
static inline float blend4(device const half* src, constant Motion& m, uint c, Between b) { return mix(mix(cell(src, m, c, b.p), cell(src, m, c, b.p + int2(1, 0)), b.w.x), mix(cell(src, m, c, b.p + int2(0, 1)), cell(src, m, c, b.p + 1), b.w.x), b.w.y); }
/// Adds what a look found to the motion so far, for every working pixel; the last one also gives the blend of the two pictures.
kernel void motion_add(device const half* src [[buffer(0)]], constant Motion& m [[buffer(1)]], texture2d<half> old [[texture(0)]], texture2d<half, access::write> flow [[texture(1)]], texture2d<half, access::write> mask [[texture(2)]], uint2 g [[thread_position_in_grid]]) {
  const Between b = cells(float2(g) + 0.5f, m.kPrev); float4 f; for (uint j = 0; j < 4; j++) f[j] = blend4(src, m, j, b) * m.kPrev; if (m.kPrev < 32) f += float4(old.read(g)); flow.write(half4(f), g);
  if (m.last) mask.write(half4(blend4(src, m, 4, b)), g);
}
/// What the later looks see: the pictures and features shifted by the motion so far, and what the look before made of them.
kernel void motion_next(texture2d<half> A [[texture(0)]], texture2d<half> B [[texture(1)]], texture2d<half> fA [[texture(2)]], texture2d<half> fB [[texture(3)]], texture2d<half> flow [[texture(4)]], device const half* src [[buffer(0)]], constant Motion& m [[buffer(1)]], device half* dst [[buffer(2)]], uint2 g [[thread_position_in_grid]]) {
  constexpr sampler s(coord::pixel, address::clamp_to_edge, filter::linear); const uint n = m.size.x * m.size.y, i = g.y * m.size.x + g.x; const float2 mid = (float2(g) + 0.5f) * m.k; const int k = m.k > 1 ? 4 : 1; half4 a = 0, b = 0, c = 0, d = 0; float4 f = 0;
  for (int j = 0; j < k; j++) { // the four working pixels in the middle of the cell
    const float2 q = k > 1 ? mid + float2(j & 1, j >> 1) - 0.5f : mid; const float4 v = float4(flow.read(uint2(q))); f += v; a += A.sample(s, q + v.xy); b += B.sample(s, q + v.zw); c += fA.sample(s, q + v.xy); d += fB.sample(s, q + v.zw);
  }
  const half w = 1.0h / k; for (uint j = 0; j < 3; j++) { dst[j * n + i] = a[j] * w; dst[(3 + j) * n + i] = b[j] * w; } for (uint j = 0; j < 4; j++) { dst[(6 + j) * n + i] = c[j] * w; dst[(10 + j) * n + i] = d[j] * w; dst[(24 + j) * n + i] = half(f[j] / (k * m.k)); }
  dst[14 * n + i] = half(m.t); const Between e = cells(mid, m.kPrev); for (uint j = 0; j < 9; j++) dst[(15 + j) * n + i] = half(blend4(src, m, 4 + j, e));
}

/// Catmull-Rom in nine bilinear fetches.
static inline float2 sharp(texture2d<float> tex, float2 uv) {
  constexpr sampler s(coord::normalized, address::clamp_to_edge, filter::linear); const float2 size = float2(tex.get_width(), tex.get_height()), p = uv * size, c = floor(p - 0.5f) + 0.5f, f = p - c;
  const float2 w0 = f * (-0.5f + f * (1.0f - 0.5f * f)), w1 = 1.0f + f * f * (-2.5f + 1.5f * f), w2 = f * (0.5f + f * (2.0f - 1.5f * f)), w3 = f * f * (-0.5f + 0.5f * f), w12 = w1 + w2, t0 = (c - 1) / size, t3 = (c + 2) / size, t12 = (c + w2 / w12) / size;
  return (tex.sample(s, float2(t0.x, t0.y)).xy * w0.x + tex.sample(s, float2(t12.x, t0.y)).xy * w12.x + tex.sample(s, float2(t3.x, t0.y)).xy * w3.x) * w0.y
       + (tex.sample(s, float2(t0.x, t12.y)).xy * w0.x + tex.sample(s, float2(t12.x, t12.y)).xy * w12.x + tex.sample(s, float2(t3.x, t12.y)).xy * w3.x) * w12.y
       + (tex.sample(s, float2(t0.x, t3.y)).xy * w0.x + tex.sample(s, float2(t12.x, t3.y)).xy * w12.x + tex.sample(s, float2(t3.x, t3.y)).xy * w3.x) * w3.y;
}
/// One plane of a finished picture: enlarged from A, or put together from A and B, both shifted to the moment in between.
struct Finish { float2 step, first /* place in the picture (0..1) of a pixel = (g + first) * step */, shift /* added to that for the plane's own texture */, covers /* the picture's size in the working picture */, work /* 1 / working size */; float levels /* 0: 8 bits, else steps of 10-bit numbers */; uint between; };
kernel void finish_plane(texture2d<float> A [[texture(0)]], texture2d<float> B [[texture(1)]], texture2d<float> flow [[texture(2)]], texture2d<float> mask [[texture(3)]], texture2d<float, access::write> dst [[texture(4)]], constant Finish& p [[buffer(0)]], uint2 g [[thread_position_in_grid]]) {
  constexpr sampler s(coord::normalized, address::clamp_to_edge, filter::linear); const float2 u = (float2(g) + p.first) * p.step; float2 v;
  if (!p.between) v = sharp(A, u + p.shift);
  else {
    const float2 w = u * p.covers * p.work; const float4 f = flow.sample(s, w) / p.covers.xyxy; const float m = 1 / (1 + exp(-mask.sample(s, w).x));
    v = mix(sharp(B, clamp(u + f.zw, 0.0f, 1.0f) + p.shift), sharp(A, clamp(u + f.xy, 0.0f, 1.0f) + p.shift), m);
  }
  v = saturate(v); if (p.levels > 0) v = round(v * p.levels) / p.levels; dst.write(float4(v, 0, 1), g);
}
