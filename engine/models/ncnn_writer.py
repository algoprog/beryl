# SPDX-License-Identifier: AGPL-3.0
"""Writes networks in the two files ncnn reads: NAME.param (the operations, as text) and NAME.bin (the weights, half precision).
https://github.com/Tencent/ncnn/wiki/param-and-model-file-structure"""
import struct
import numpy as np

ACT = {None: (0, ()), "relu": (1, ()), "leaky": (2, None), "clip": (3, None)}

class Net:
    """Operations in the order they run. A value is the name of what an operation gives."""
    def __init__(s): s.ops = []; s.n = 0; s.count = {}
    def name(s, kind): s.count[kind] = s.count.get(kind, 0) + 1; return f"{kind.lower()}{s.count[kind]}"
    def op(s, kind, ins, outs=1, params=None, weights=(), name=None):
        name = name or s.name(kind); outs = [name] if outs == 1 else [f"{name}_{i}" for i in range(outs)] if isinstance(outs, int) else outs
        s.ops.append([kind, name, list(ins), outs, params or {}, list(weights)]); return outs[0] if len(outs) == 1 else list(outs)
    def input(s, name): return s.op("Input", [], name=name)

    def conv(s, x, w, b, stride=1, act=None, slope=None, name=None, groups=1):
        """w: out, in, height, width. `act` is done in the same step: relu, leaky (slope) or clip (from, to)."""
        o, _, kh, kw = w.shape; kind, args = ACT[act]; args = args if args is not None else [float(slope)] if act == "leaky" else [float(v) for v in slope]
        p = {0: o, 1: kw, 11: kh, 3: stride, 4: kw // 2 if stride < kw else 0, 5: 1, 6: w.size, 9: kind}
        if groups > 1: p[7] = groups
        if args: p[-23310] = args
        return s.op("ConvolutionDepthWise" if groups > 1 else "Convolution", [x], 1, p, [("half", w), ("raw", b)], name)
    def deconv(s, x, w, b, name=None):
        """twice the size, 4x4 or 2x2 kernel. w: in, out, height, width, as PyTorch has it"""
        w = w.transpose(1, 0, 2, 3); k = w.shape[-1]; return s.op("Deconvolution", [x], 1, {0: w.shape[0], 1: k, 3: 2, 4: k // 2 - 1, 5: 1, 6: w.size}, [("half", w), ("raw", b)], name)
    def slice(s, x, sizes): return s.op("Slice", [x], len(sizes), {-23300: list(sizes), 1: 0})
    def silu(s, x, name=None): return s.op("Swish", [x], name=name)
    def add(s, a, b, name=None): return s.op("BinaryOp", [a, b], 1, {0: 0}, name=name)
    def concat(s, xs, name=None): return xs[0] if len(xs) == 1 else s.op("Concat", xs, 1, {0: 0}, name=name)
    def shuffle(s, x, name=None): return s.op("PixelShuffle", [x], 1, {0: 2}, name=name)
    def half(s, x): return s.op("Pooling", [x], 1, {0: 1, 1: 2, 2: 2, 5: 1}) # mean of 2x2
    def largest(s, x, k): return s.op("Pooling", [x], 1, {0: 0, 1: k, 2: 1, 3: k // 2, 5: 1})
    def double(s, x): return s.op("Interp", [x], 1, {0: 1, 1: 2.0, 2: 2.0}) # every pixel four times

    def save(s, path):
        # what several operations use has to be split into as many
        uses = {}
        for op in s.ops:
            for i in op[2]: uses[i] = uses.get(i, 0) + 1
        ops, given = [], {}
        for kind, name, ins, outs, params, weights in s.ops:
            ins = [f"{i}_split{given.__setitem__(i, given.get(i, -1) + 1) or given[i]}" if uses[i] > 1 else i for i in ins]; ops.append((kind, name, ins, outs, params, weights))
            for o in outs:
                if uses.get(o, 0) > 1: ops.append(("Split", f"split_{o}", [o], [f"{o}_split{k}" for k in range(uses[o])], {}, []))
        blobs = {b for op in ops for b in op[2] + op[3]}
        def value(v): return repr(float(np.float32(v))) if isinstance(v, float) else str(v)
        with open(path + ".param", "w") as f:
            f.write(f"7767517\n{len(ops)} {len(blobs)}\n")
            for kind, name, ins, outs, params, _ in ops:
                f.write(" ".join([f"{kind:<16}", f"{name:<16}", str(len(ins)), str(len(outs)), *ins, *outs, *(f"{k}={len(v)},{','.join(value(x) for x in v)}" if isinstance(v, (list, tuple)) else f"{k}={value(v)}" for k, v in params.items())]) + "\n")
        with open(path + ".bin", "wb") as f:
            for *_, weights in ops:
                for how, w in weights:
                    if how == "half": d = np.asarray(w, np.float32).astype(np.float16).tobytes(); f.write(struct.pack("<I", 0x01306B47) + d + b"\0" * (-len(d) % 4))
                    else: f.write(np.asarray(w, np.float32).tobytes())
        print(f"wrote {path}.param, .bin ({len(ops)} operations)", flush=True)
