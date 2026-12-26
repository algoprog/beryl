// SPDX-License-Identifier: AGPL-3.0
// The programs for the graphics chip: colour conversion and scaling, and what the networks need that ncnn does not have. They read
// and write plain memory, four numbers at a time, so they run on any chip. gpu.metal has the same for the Mac.
#pragma once

namespace lp {

/// A picture in memory (NV12 or P010, brightness and colour each from a buffer of its own) read like a texture: bilinear, its edge goes on.
/// `src`, `col` and `p` come from the program around it. p.how: 1 brightness has 16 bits, 2 colour has 16 bits, 4 BGR, 8 a strong reduction.
#define LP_COLOUR \
  "vec2 lp_c(ivec2 q) { q = clamp(q, ivec2(0), ivec2(p.cw, p.ch) - 1); int deep = (p.how >> 1) & 1, at = p.chroma + q.y * p.cstride + (q.x << (1 + deep)); uint u = col[at >> 2] >> ((at & 3) * 8); return deep == 0 ? vec2(u & 255u, (u >> 8) & 255u) / 255.f : vec2(u & 65535u, u >> 16) / 65535.f; }\n" \
  "vec2 lp_chroma(vec2 q) { q -= 0.5f; vec2 b = floor(q), t = q - b; ivec2 i = ivec2(b); return mix(mix(lp_c(i), lp_c(i + ivec2(1, 0)), t.x), mix(lp_c(i + ivec2(0, 1)), lp_c(i + 1), t.x), t.y); }\n"
#define LP_PICTURE LP_COLOUR \
  "float lp_y(ivec2 q) { q = clamp(q, ivec2(0), ivec2(p.lw, p.lh) - 1); int deep = p.how & 1, at = q.y * p.stride + (q.x << deep); uint u = src[at >> 2] >> ((at & 3) * 8); return deep == 0 ? float(u & 255u) / 255.f : float(u & 65535u) / 65535.f; }\n" \
  "float lp_luma(vec2 q) { q -= 0.5f; vec2 b = floor(q), t = q - b; ivec2 i = ivec2(b); return mix(mix(lp_y(i), lp_y(i + ivec2(1, 0)), t.x), mix(lp_y(i + ivec2(0, 1)), lp_y(i + 1), t.x), t.y); }\n" \
  "vec3 lp_rgb(vec2 q) {\n" \
  "  float y = lp_luma(q) * p.r0 + p.r1; vec2 c = lp_chroma(q * vec2(p.mx, p.my) + vec2(p.ax, p.ay)) * p.r2 + p.r3;\n" \
  "  return clamp(vec3(y + p.c0 * c.y, y - p.c1 * c.x - p.c2 * c.y, y + p.c3 * c.x), 0.f, 1.f);\n" \
  "}\n"

/// Any part of a picture -> RGB or BGR in [0,1], bilinear like the networks were trained with. Strong reductions average four places.
/// (Every program gets its settings as single numbers, because that is how ncnn counts them.)
inline const char* const kToPlanar = R"(#version 450
layout(binding = 0) readonly buffer A { uint src[]; };
layout(binding = 1) readonly buffer B { uint col[]; };
layout(binding = 2) writeonly buffer C { sfpvec4 dst[]; };
layout(push_constant) uniform parameter { float sx, sy, ox, oy, mx, my, ax, ay, c0, c1, c2, c3, r0, r1, r2, r3; int w, h, fromx, fromy, tox, toy; float pad; int how, stride, cstride, chroma, lw, lh, cw, ch; } p;
)" LP_PICTURE R"(
void main() {
  ivec2 g = ivec2(gl_GlobalInvocationID.xy); if (g.x >= p.w || g.y >= p.h) return; vec3 v = vec3(p.pad);
  if (g.x >= p.fromx && g.y >= p.fromy && g.x < p.tox && g.y < p.toy) {
    vec2 k = vec2(p.sx, p.sy), q = (vec2(g - ivec2(p.fromx, p.fromy)) + 0.5f) * k + vec2(p.ox, p.oy), d = k * 0.25f;
    v = (p.how & 8) == 0 ? lp_rgb(q) : 0.25f * (lp_rgb(q - d) + lp_rgb(q + vec2(d.x, -d.y)) + lp_rgb(q + vec2(-d.x, d.y)) + lp_rgb(q + d));
  }
  if ((p.how & 4) != 0) v = v.zyx; buffer_st4(dst, g.y * p.w + g.x, afpvec4(v, 0.f));
}
)";

/// Mean green of 16x16 blocks, from every other row and column: a tiny picture used to notice cuts.
inline const char* const kSignature = R"(#version 450
layout(binding = 0) readonly buffer A { sfpvec4 src[]; };
layout(binding = 1) writeonly buffer B { float dst[]; };
layout(push_constant) uniform parameter { int w, across, down; } p;
void main() {
  ivec2 g = ivec2(gl_GlobalInvocationID.xy); if (g.x >= p.across || g.y >= p.down) return; float a = 0.f; int at = g.y * 16 * p.w + g.x * 16;
  for (int y = 1; y < 16; y += 2) for (int x = 1; x < 16; x += 2) a += float(buffer_ld4(src, at + y * p.w + x).y); dst[g.y * p.across + g.x] = a / 64.f;
}
)";

/// A restored picture (BGR) -> bytes: brightness, then each colour difference at half the size, in the video's own numbers.
inline const char* const kToI420 = R"(#version 450
layout(binding = 0) readonly buffer A { sfpvec4 src[]; };
layout(binding = 1) writeonly buffer B { uint dst[]; };
layout(push_constant) uniform parameter { float kb, kg, kr, ys, yo, cbs, crs, co, top; int bits; } p; // kb, kg, kr: what the three colours count for
vec3 at(int x, int y) { return clamp(vec3(buffer_ld4(src, y * 256 + x).xyz), 0.f, 1.f); }
void main() {
  int n = int(gl_GlobalInvocationID.x), per = p.bits == 8 ? 4 : 2, wide = 65536 / per, small = 16384 / per; if (n >= wide + 2 * small) return; uint o = 0u;
  for (int j = 0; j < per; j++) {
    float v;
    if (n < wide) { int i = n * per + j; v = dot(at(i & 255, i >> 8), vec3(p.kb, p.kg, p.kr)) * p.ys + p.yo; }
    else {
      bool red = n >= wide + small; int i = (n - wide - (red ? small : 0)) * per + j, x = (i & 127) * 2, y = (i >> 7) * 2; vec3 s = at(x, y) + at(x + 1, y) + at(x, y + 1) + at(x + 1, y + 1);
      v = min(((red ? s.z : s.x) - dot(s, vec3(p.kb, p.kg, p.kr))) * 0.25f * (red ? p.crs : p.cbs) + p.co, p.top);
    }
    uint u = uint(v + 0.5f); o |= p.bits == 8 ? u << (8 * j) : u << (6 + 16 * j); // 10 bits sit at the top of 16
  }
  dst[n] = o;
}
)";

/// Both flows a step needs: the one to the picture before, and through it the one to the picture before that.
inline const char* const kCompose = R"(#version 450
layout(binding = 0) readonly buffer A { sfpvec4 f1[]; };
layout(binding = 1) readonly buffer B { sfpvec4 before[]; };
layout(binding = 2) writeonly buffer C { sfpvec4 dst[]; };
layout(push_constant) uniform parameter { int second; } p;
void main() {
  ivec2 g = ivec2(gl_GlobalInvocationID.xy); if (any(greaterThanEqual(g, ivec2(64)))) return; int i = g.y * 64 + g.x; vec2 f = vec2(buffer_ld4(f1, i).xy), s = vec2(0.f);
  if (p.second != 0) {
    vec2 q = vec2(g) + f, b = floor(q), t = q - b; ivec2 o = ivec2(b);
    for (int k = 0; k < 4; k++) { ivec2 n = o + ivec2(k & 1, k >> 1); if (all(greaterThanEqual(n, ivec2(0))) && all(lessThan(n, ivec2(64)))) s += ((k & 1) == 1 ? t.x : 1.f - t.x) * (k > 1 ? t.y : 1.f - t.y) * vec2(buffer_ld4(before, n.y * 64 + n.x).xy); }
    s += f;
  }
  buffer_st4(dst, i, afpvec4(f, s));
}
)";

/// dst(x) = src(x + flow(x)), zero outside.
inline const char* const kWarp = R"(#version 450
layout(constant_id = 0) const int second = 0;
layout(binding = 0) readonly buffer A { sfpvec4 src[]; };
layout(binding = 1) readonly buffer B { sfpvec4 flow[]; };
layout(binding = 2) writeonly buffer C { sfpvec4 dst[]; };
layout(push_constant) uniform parameter { int w, h, c, from, to; } p;
void main() {
  ivec3 g = ivec3(gl_GlobalInvocationID); ivec2 size = ivec2(p.w, p.h); if (any(greaterThanEqual(g, ivec3(size, p.c)))) return; int i = g.y * p.w + g.x;
  vec4 f = vec4(buffer_ld4(flow, i)); vec2 q = vec2(g.xy) + (second == 1 ? f.zw : f.xy), b = floor(q), t = q - b; ivec2 o = ivec2(b); afpvec4 v = afpvec4(0.f);
  for (int k = 0; k < 4; k++) { ivec2 n = o + ivec2(k & 1, k >> 1); if (all(greaterThanEqual(n, ivec2(0))) && all(lessThan(n, size))) v += buffer_ld4(src, g.z * p.from + n.y * p.w + n.x) * afp(((k & 1) == 1 ? t.x : 1.f - t.x) * (k > 1 ? t.y : 1.f - t.y)); }
  buffer_st4(dst, g.z * p.to + i, v);
}
)";

/// What a deformable 3x3 convolution of 128 channels in 16 groups reads for each pixel, weighted by its mask: 9 places for each group.
inline const char* const kDeform = R"(#version 450
layout(binding = 0) readonly buffer A { sfpvec4 h1[]; };
layout(binding = 1) readonly buffer B { sfpvec4 h2[]; };
layout(binding = 2) readonly buffer C { sfpvec4 offs[]; };
layout(binding = 3) readonly buffer D { sfpvec4 flow[]; };
layout(binding = 4) writeonly buffer E { sfpvec4 dst[]; };
layout(push_constant) uniform parameter { int w, h, step1, step2, stepO, to; } p;
void main() {
  ivec3 g = ivec3(gl_GlobalInvocationID); ivec2 size = ivec2(p.w, p.h); if (any(greaterThanEqual(g, ivec3(size, 144)))) return; int i = g.y * p.w + g.x, group = g.z / 9, k = g.z % 9;
  int a = group * 18 + 2 * k, m = 288 + g.z; vec4 o = vec4(buffer_ld4(offs, (a >> 2) * p.stepO + i)); vec2 d = 10.f * tanh((a & 2) == 0 ? o.yx : o.wz); float mask = 1.f / (1.f + exp(-float(buffer_ld4(offs, (m >> 2) * p.stepO + i)[m & 3])));
  vec4 f = vec4(buffer_ld4(flow, i)); vec2 q = vec2(g.xy + ivec2(k % 3, k / 3) - 1) + d + (group < 8 ? f.xy : f.zw), b = floor(q), t = q - b; ivec2 s = ivec2(b); int z = (group & 7) * 2; afpvec4 u = afpvec4(0.f), v = afpvec4(0.f);
  for (int j = 0; j < 4; j++) {
    ivec2 n = s + ivec2(j & 1, j >> 1); if (any(lessThan(n, ivec2(0))) || any(greaterThanEqual(n, size))) continue; int e = n.y * p.w + n.x; afp w = afp(((j & 1) == 1 ? t.x : 1.f - t.x) * (j > 1 ? t.y : 1.f - t.y) * mask);
    if (group < 8) { u += buffer_ld4(h1, z * p.step1 + e) * w; v += buffer_ld4(h1, (z + 1) * p.step1 + e) * w; } else { u += buffer_ld4(h2, z * p.step2 + e) * w; v += buffer_ld4(h2, (z + 1) * p.step2 + e) * w; }
  }
  buffer_st4(dst, g.z * 2 * p.to + i, u); buffer_st4(dst, (g.z * 2 + 1) * p.to + i, v);
}
)";

/// One level of the motion network: picture a, and b moved by twice the flow of the coarser level (bilinear with aligned corners).
inline const char* const kSpyIn = R"(#version 450
layout(constant_id = 0) const int coarser = 0;
layout(binding = 0) readonly buffer A { sfpvec4 a[]; };
layout(binding = 1) readonly buffer B { sfpvec4 b[]; };
layout(binding = 2) readonly buffer C { sfpvec4 flow[]; };
layout(binding = 3) writeonly buffer D { sfpvec4 seen[]; };
layout(binding = 4) writeonly buffer E { sfpvec4 up[]; };
layout(push_constant) uniform parameter { int n, step; } p;
void main() {
  ivec2 g = ivec2(gl_GlobalInvocationID.xy); int n = p.n, c = n / 2, i = g.y * n + g.x; if (any(greaterThanEqual(g, ivec2(n)))) return; vec2 f = vec2(0.f);
  if (coarser == 1) {
    vec2 q = vec2(g) * (float(c - 1) / float(n - 1)); ivec2 o = min(ivec2(q), ivec2(c - 2)); vec2 t = q - vec2(o); int e = o.y * c + o.x;
    f = 2.f * mix(mix(vec2(buffer_ld4(flow, e).xy), vec2(buffer_ld4(flow, e + 1).xy), t.x), mix(vec2(buffer_ld4(flow, e + c).xy), vec2(buffer_ld4(flow, e + c + 1).xy), t.x), t.y);
  }
  vec2 q = clamp(vec2(g) + f, 0.f, float(n - 1)); ivec2 o = min(ivec2(q), ivec2(n - 2)); vec2 t = q - vec2(o); int e = o.y * n + o.x;
  vec3 v = mix(mix(vec3(buffer_ld4(b, e).xyz), vec3(buffer_ld4(b, e + 1).xyz), t.x), mix(vec3(buffer_ld4(b, e + n).xyz), vec3(buffer_ld4(b, e + n + 1).xyz), t.x), t.y);
  buffer_st4(seen, i, afpvec4(vec3(buffer_ld4(a, i).xyz), f.x)); buffer_st4(seen, p.step + i, afpvec4(v, f.y)); buffer_st4(up, i, afpvec4(f, 0.f, 0.f));
}
)";

/// Self-attention of the detector: for every cell, the values of all cells, weighted by how well their keys fit its query.
inline const char* const kAttend = R"(#version 450
layout(binding = 0) readonly buffer A { sfpvec4 src[]; };
layout(binding = 1) writeonly buffer B { sfpvec4 dst[]; };
layout(binding = 2) writeonly buffer C { sfpvec4 values[]; };
layout(push_constant) uniform parameter { int n, heads, from, to; float scale; } p;
void main() {
  int i = int(gl_GlobalInvocationID.x), head = int(gl_GlobalInvocationID.y); if (i >= p.n || head >= p.heads) return; int at = head * 32 * p.from; // of a head: queries (8 slices), keys (8), values (16)
  vec4 q[8], o[16]; for (int a = 0; a < 8; a++) q[a] = vec4(buffer_ld4(src, at + a * p.from + i)) * p.scale; for (int a = 0; a < 16; a++) o[a] = vec4(0.f); float top = -1e30f, sum = 0.f;
  for (int j = 0; j < p.n; j++) { // the exponents count from the largest seen so far, so that they stay small numbers
    float e = 0.f; for (int a = 0; a < 8; a++) e += dot(q[a], vec4(buffer_ld4(src, at + (8 + a) * p.from + j)));
    float m = max(top, e), k = exp(top - m), w = exp(e - m); top = m; sum = sum * k + w; for (int a = 0; a < 16; a++) o[a] = o[a] * k + vec4(buffer_ld4(src, at + (16 + a) * p.from + j)) * w;
  }
  for (int a = 0; a < 16; a++) { int t = (head * 16 + a) * p.to + i; buffer_st4(dst, t, afpvec4(o[a] / sum)); buffer_cp4(values, t, src, at + (16 + a) * p.from + i); }
}
)";

// ---- super-resolution and pictures in between --------------------------------------------------------------------------

/// Puts one enlarged tile where it belongs in the brightness of the picture at twice the size, which has rows of 16-bit numbers.
/// c0, c1: scale and offset of the file's own numbers. c2, c3: what blue and red difference add where its matrix is not BT.709.
inline const char* const kPlaceTile = R"(#version 450
layout(binding = 0) readonly buffer A { sfpvec4 src[]; };
layout(binding = 1) readonly buffer B { uint col[]; };
layout(binding = 2) writeonly buffer C { uint dst[]; };
layout(push_constant) uniform parameter { float c0, c1, c2, c3, mx, my, ax, ay, r2, r3; int across, fromx, fromy, tox, toy, w, h, how, cstride, chroma, cw, ch, row; } p;
)" LP_COLOUR R"(
void main() {
  ivec2 g = ivec2(gl_GlobalInvocationID.xy); if (g.x >= p.w || g.y >= p.h) return; vec4 v = clamp(vec4(buffer_ld4(src, (g.y + p.fromy) * p.across + g.x + p.fromx)), 0.f, 1.f); ivec2 o = (ivec2(p.tox, p.toy) + g) * 2; // the four pixels this one becomes
  if (p.c2 != 0.f || p.c3 != 0.f) for (int k = 0; k < 4; k++) v[k] += dot(lp_chroma((vec2(o + ivec2(k & 1, k >> 1)) + 0.5f) * 0.5f * vec2(p.mx, p.my) + vec2(p.ax, p.ay)) * p.r2 + p.r3, vec2(p.c2, p.c3));
  uvec4 u = uvec4(clamp(v * p.c0 + p.c1, 0.f, 1.f) * 65535.f + 0.5f); int at = o.y * p.row + p.tox + g.x; dst[at] = u.x | (u.y << 16); dst[at + p.row] = u.z | (u.w << 16);
}
)";

/// Reading the working pictures (p.W by p.H) between their pixels.
#define LP_WORKING \
  "ivec4 lp_near(vec2 q, out vec2 t) { q -= 0.5f; vec2 b = floor(q); t = q - b; ivec2 s = ivec2(p.W, p.H) - 1, i = ivec2(b), lo = clamp(i, ivec2(0), s), hi = clamp(i + 1, ivec2(0), s); return ivec4(lo.y * p.W + lo.x, lo.y * p.W + hi.x, hi.y * p.W + lo.x, hi.y * p.W + hi.x); }\n" \
  "#define LP_MIX(buf, n, t) mix(mix(vec4(buffer_ld4(buf, n.x)), vec4(buffer_ld4(buf, n.y)), t.x), mix(vec4(buffer_ld4(buf, n.z)), vec4(buffer_ld4(buf, n.w)), t.x), t.y)\n"
/// The result of a look, `seen`: for each quarter of its cells the motion and eight features, then the blend of all four quarters.
#define LP_SEEN \
  "int lp_cell(ivec2 q, out int quarter) { q = clamp(q, ivec2(0), ivec2(p.cw, p.ch) - 1); quarter = (q.y & 1) * 2 + (q.x & 1); return (q.y >> 1) * p.pw + (q.x >> 1); }\n" \
  "float lp_share(int j, vec2 t) { return ((j & 1) == 1 ? t.x : 1.f - t.x) * (j > 1 ? t.y : 1.f - t.y); }\n"

/// What the first look sees: both pictures and their features, one cell for every 32x32 pixels, and the moment asked for.
inline const char* const kMotionFirst = R"(#version 450
layout(binding = 0) readonly buffer B0 { sfpvec4 A[]; };
layout(binding = 1) readonly buffer B1 { sfpvec4 B[]; };
layout(binding = 2) readonly buffer B2 { sfpvec4 fA[]; };
layout(binding = 3) readonly buffer B3 { sfpvec4 fB[]; };
layout(binding = 4) writeonly buffer B4 { sfpvec4 dst[]; };
layout(push_constant) uniform parameter { int W, H, w, h, step; float k, t; } p;
)" LP_WORKING R"(
void main() {
  ivec2 g = ivec2(gl_GlobalInvocationID.xy); if (g.x >= p.w || g.y >= p.h) return; vec2 t; ivec4 n = lp_near((vec2(g) + 0.5f) * p.k, t); int i = g.y * p.w + g.x;
  buffer_st4(dst, i, afpvec4(LP_MIX(A, n, t).xyz, p.t)); buffer_st4(dst, p.step + i, afpvec4(LP_MIX(B, n, t).xyz, 0.f)); buffer_st4(dst, 2 * p.step + i, afpvec4(LP_MIX(fA, n, t))); buffer_st4(dst, 3 * p.step + i, afpvec4(LP_MIX(fB, n, t)));
}
)";

/// Adds what a look found to the motion so far, for every working pixel; the last one also gives the blend of the two pictures.
inline const char* const kMotionAdd = R"(#version 450
layout(binding = 0) readonly buffer B0 { sfpvec4 seen[]; };
layout(binding = 1) readonly buffer B1 { sfpvec4 old[]; };
layout(binding = 2) writeonly buffer B2 { sfpvec4 flow[]; };
layout(binding = 3) writeonly buffer B3 { float blend[]; };
layout(push_constant) uniform parameter { int W, H, cw, ch, pw, step, last; float k; } p;
)" LP_SEEN R"(
void main() {
  ivec2 g = ivec2(gl_GlobalInvocationID.xy); if (g.x >= p.W || g.y >= p.H) return; vec2 q = (vec2(g) + 0.5f) / p.k - 0.5f, b = floor(q), t = q - b; vec4 f = vec4(0.f); float m = 0.f; int i = g.y * p.W + g.x;
  for (int j = 0; j < 4; j++) { int s; int at = lp_cell(ivec2(b) + ivec2(j & 1, j >> 1), s); float w = lp_share(j, t); f += w * vec4(buffer_ld4(seen, (p.last == 1 ? s : s * 3) * p.step + at)); if (p.last == 1) m += w * float(buffer_ld4(seen, 4 * p.step + at)[s]); }
  f *= p.k; if (p.k < 32.f) f += vec4(buffer_ld4(old, i)); buffer_st4(flow, i, afpvec4(f)); if (p.last == 1) blend[i] = m;
}
)";

/// What the later looks see: the pictures and features shifted by the motion so far, and what the look before made of them.
inline const char* const kMotionNext = R"(#version 450
layout(binding = 0) readonly buffer B0 { sfpvec4 A[]; };
layout(binding = 1) readonly buffer B1 { sfpvec4 B[]; };
layout(binding = 2) readonly buffer B2 { sfpvec4 fA[]; };
layout(binding = 3) readonly buffer B3 { sfpvec4 fB[]; };
layout(binding = 4) readonly buffer B4 { sfpvec4 flow[]; };
layout(binding = 5) readonly buffer B5 { sfpvec4 seen[]; };
layout(binding = 6) writeonly buffer B6 { sfpvec4 dst[]; };
layout(push_constant) uniform parameter { int W, H, w, h, to, cw, ch, pw, step; float k, before, t; } p;
)" LP_WORKING LP_SEEN R"(
void main() {
  ivec2 g = ivec2(gl_GlobalInvocationID.xy); if (g.x >= p.w || g.y >= p.h) return; vec2 mid = (vec2(g) + 0.5f) * p.k, t; vec4 a = vec4(0.f), b = a, c = a, d = a, f = a, f0 = a, f1 = a; int n = p.k > 1.f ? 4 : 1, i = g.y * p.w + g.x;
  for (int j = 0; j < n; j++) { // the four working pixels in the middle of the cell
    vec2 q = n > 1 ? mid + vec2(j & 1, j >> 1) - 0.5f : mid; ivec2 r = ivec2(q); vec4 v = vec4(buffer_ld4(flow, r.y * p.W + r.x)); f += v; ivec4 e = lp_near(q + v.xy, t); a += LP_MIX(A, e, t); c += LP_MIX(fA, e, t); e = lp_near(q + v.zw, t); b += LP_MIX(B, e, t); d += LP_MIX(fB, e, t);
  }
  float w = 1.f / float(n), m = 0.f; vec2 q = mid / p.before - 0.5f, o = floor(q); t = q - o;
  for (int j = 0; j < 4; j++) { int s; int at = lp_cell(ivec2(o) + ivec2(j & 1, j >> 1), s); float u = lp_share(j, t); f0 += u * vec4(buffer_ld4(seen, (s * 3 + 1) * p.step + at)); f1 += u * vec4(buffer_ld4(seen, (s * 3 + 2) * p.step + at)); m += u * float(buffer_ld4(seen, 12 * p.step + at)[s]); }
  buffer_st4(dst, i, afpvec4(a.xyz * w, p.t)); buffer_st4(dst, p.to + i, afpvec4(b.xyz * w, m)); buffer_st4(dst, 2 * p.to + i, afpvec4(c * w)); buffer_st4(dst, 3 * p.to + i, afpvec4(d * w)); buffer_st4(dst, 4 * p.to + i, afpvec4(f0)); buffer_st4(dst, 5 * p.to + i, afpvec4(f1)); buffer_st4(dst, 6 * p.to + i, afpvec4(f * w / p.k));
}
)";

/// One plane of a finished picture as bytes: enlarged from A (Catmull-Rom), or put together from A and B, both shifted to the moment in between.
inline const char* const kFinish = R"(#version 450
layout(binding = 0) readonly buffer B0 { uint a[]; };
layout(binding = 1) readonly buffer B1 { uint b[]; };
layout(binding = 2) readonly buffer B2 { sfpvec4 flow[]; };
layout(binding = 3) readonly buffer B3 { float blend[]; };
layout(binding = 4) writeonly buffer B4 { uint dst[]; };
layout(push_constant) uniform parameter { float stepx, stepy, firstx, firsty, shiftx, shifty, coverx, covery; int W, H, between, plane, iw, ih, deep, istride, iat, ow, oh, odeep, ostride, oat; } p;
)" LP_WORKING R"(
vec2 lp_in(bool second, ivec2 q) { q = clamp(q, ivec2(0), ivec2(p.iw, p.ih) - 1); int at = p.iat + q.y * p.istride + (q.x << (p.plane + p.deep)); uint u = (second ? b[at >> 2] : a[at >> 2]) >> ((at & 3) * 8); return p.deep == 0 ? vec2(u & 255u, (u >> 8) & 255u) / 255.f : vec2(u & 65535u, u >> 16) / 65535.f; }
vec4 lp_weights(float f) { return vec4(f * (-0.5f + f * (1.f - 0.5f * f)), 1.f + f * f * (-2.5f + 1.5f * f), f * (0.5f + f * (2.f - 1.5f * f)), f * f * (-0.5f + 0.5f * f)); }
vec2 lp_sharp(bool second, vec2 u) {
  vec2 q = u * vec2(p.iw, p.ih) - 0.5f, c = floor(q), v = vec2(0.f); ivec2 o = ivec2(c) - 1; vec4 x = lp_weights(q.x - c.x), y = lp_weights(q.y - c.y);
  for (int j = 0; j < 4; j++) v += y[j] * (x.x * lp_in(second, o + ivec2(0, j)) + x.y * lp_in(second, o + ivec2(1, j)) + x.z * lp_in(second, o + ivec2(2, j)) + x.w * lp_in(second, o + ivec2(3, j))); return v;
}
void main() {
  ivec2 g = ivec2(gl_GlobalInvocationID.xy); int per = 4 >> (p.plane + p.odeep), size = 8 << p.odeep; if (g.x * per >= p.ow || g.y >= p.oh) return; uint o = 0u; vec2 shift = vec2(p.shiftx, p.shifty), cover = vec2(p.coverx, p.covery);
  for (int j = 0; j < per; j++) {
    vec2 u = (vec2(g.x * per + j, g.y) + vec2(p.firstx, p.firsty)) * vec2(p.stepx, p.stepy), v;
    if (p.between == 0) v = lp_sharp(false, u + shift);
    else {
      vec2 t; ivec4 n = lp_near(u * cover, t); vec4 f = LP_MIX(flow, n, t) / cover.xyxy; float m = 1.f / (1.f + exp(-mix(mix(blend[n.x], blend[n.y], t.x), mix(blend[n.z], blend[n.w], t.x), t.y)));
      v = mix(lp_sharp(true, clamp(u + f.zw, 0.f, 1.f) + shift), lp_sharp(false, clamp(u + f.xy, 0.f, 1.f) + shift), m);
    }
    v = clamp(v, 0.f, 1.f); uvec2 k = p.odeep == 0 ? uvec2(v * 255.f + 0.5f) : uvec2(min(v * (65535.f / 64.f) + 0.5f, 1023.f)) << 6; o |= p.plane == 0 ? k.x << (size * j) : (k.x | (k.y << size)) << (2 * size * j);
  }
  dst[(p.oat + g.y * p.ostride) / 4 + g.x] = o;
}
)";

}  // namespace lp
