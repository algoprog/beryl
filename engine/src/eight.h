// SPDX-License-Identifier: AGPL-3.0
// Eight numbers at once. The compilers make of it whatever the processor has for that; left to themselves they do one after the other in many loops.
#pragma once
#include <cstdint>
#include <cstring>

namespace lp {

#if defined(__ARM_FEATURE_FP16_VECTOR_ARITHMETIC)
using Num = _Float16; using Yes = int16_t; // enough bits for what is taken out of a picture, and twice as quick
#else
using Num = float; using Yes = int32_t;
#endif
typedef uint8_t B8 __attribute__((vector_size(8))); typedef int16_t S8 __attribute__((vector_size(16))); typedef uint16_t W8 __attribute__((vector_size(16))); typedef int32_t I8 __attribute__((vector_size(32))); typedef float F4 __attribute__((vector_size(16))); typedef int32_t I4 __attribute__((vector_size(16))); typedef Num N8 __attribute__((vector_size(8 * sizeof(Num)))); typedef Yes Y8 __attribute__((vector_size(8 * sizeof(Yes))));
#define EIGHT static inline __attribute__((always_inline))
// Some numbers of `a` and `b`, by their places in both. `M`: whole numbers of the same size.
#if defined(__clang__)
#define PICK(M, a, b, ...) __builtin_shufflevector(a, b, __VA_ARGS__)
#else
#define PICK(M, a, b, ...) __builtin_shuffle(a, b, M{__VA_ARGS__})
#endif
template <class V> EIGHT V load(const void* p) { V v; memcpy(&v, p, sizeof v); return v; }
template <class V> EIGHT void store(void* p, const V& v) { memcpy(p, &v, sizeof v); }

}  // namespace lp
