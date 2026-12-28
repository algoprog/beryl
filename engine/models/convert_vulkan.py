# SPDX-License-Identifier: AGPL-3.0
"""All networks -> the files the Vulkan backend (src/vulkan) runs with ncnn, on Windows and Linux.

They are cut like the Core ML ones (convert_restorer.py, convert_enhancer.py, convert_detector.py describe them) but where this
suits one graphics chip that does everything. Pictures have four channels, the last one empty, because ncnn works on four at a
time; so have flows: x and y, and two more. Operations ncnn does not have are in src/vulkan/kernels.h:

  Warp           moves features along a flow (0=1: along its third and fourth channel), nothing comes from outside
  DeformSample   what a deformable convolution reads: features h1 and h2, offsets and masks, both flows -> 1152 channels, which an
                 ordinary 1x1 convolution then weighs
  SpyIn          input of one level of the motion network -> what its convolutions see, and the motion known so far

  encode     x (BGR) -> feat, lowres (normalised as the motion network wants it)
  flow       a, b -> flow (a to b)
  step0..3   h1, h2, cur, o0.., fl -> out. Without a step before it, `p` is given as zeros instead of h1 and h2
  upsample   x, f0..f4 -> img

  up_small, up_medium    x (RGB) -> y: brightness of the four pixels each one becomes
  motion_head            x (RGB) -> y: four features
  motion_0 .. motion_4   x -> y. x is A and the moment, B and the blend so far, features of A, of B, eight features, motion (the first
                         look has only the first four). y, for each quarter of a cell: motion (4), features (8); then the blend of all
                         four quarters. The last look has no features
  finer                  x (RGB) -> y: the same picture, better (convert_finer.py)
  detector_fast, _accurate    x (BGR) -> for three sizes of cells box3..5 (64), class3..5 (2), mask3..5 (32), and proto (32)

  Attend         self-attention of the detector: 0 heads, 1 size of keys, 2 of values. Queries, keys and values of each head
                 come as channels of one picture -> what was found, and the values

    python convert_vulkan.py FOLDER-WITH-THE-SEVEN-FILES ../resources/models-vulkan [restorer enhancer finer detector]
"""
import os, sys
import numpy as np
from ncnn_writer import Net

FILES = dict(restorer="lada_mosaic_restoration_model_generic_v1.2.pth", small="quicksrnet_small_2x_checkpoint_float32.pth.tar", medium="quicksrnet_medium_2x_checkpoint_float32.pth.tar", rife="flownet_v4.25.lite.pkl", finer="realesr-general-x4v3.pth",
             fast="lada_mosaic_detection_model_v4_fast.pt", accurate="lada_mosaic_detection_model_v4_accurate.pt")

def wider(w, places, n):
    """the weights with their inputs at other places, of n; what comes in between is ignored"""
    r = np.zeros((w.shape[0], n, *w.shape[2:]), np.float32); r[:, places] = w; return r
def taller(w, b, n):
    """more outputs, which are zero"""
    return np.concatenate([w, np.zeros((n - len(w), *w.shape[1:]), np.float32)]), np.concatenate([b, np.zeros(n - len(b), np.float32)])

def restorer(path, out):
    import refnet
    net, _, _ = refnet.load(path); SD = {k: v.detach().numpy().astype(np.float32) for k, v in net.state_dict().items()}; W = lambda n: (SD[n + ".weight"], SD[n + ".bias"])
    def residual(g, x, name, n):
        x = g.conv(x, *W(name + ".main.0"), act="leaky", slope=0.1)
        for i in range(n): x = g.add(x, g.conv(g.conv(x, *W(f"{name}.main.2.{i}.conv1"), act="relu"), *W(f"{name}.main.2.{i}.conv2")))
        return x
    # encode
    g = Net(); x = g.input("x"); k = np.array([-0.09375, 0.59375, 0.59375, -0.09375], np.float32); mean, std = SD["spynet.mean"].reshape(3), SD["spynet.std"].reshape(3)
    w = np.zeros((4, 1, 4, 4), np.float32); b = np.zeros(4, np.float32); w[:3, 0] = np.outer(k, k) / std[:, None, None]; b[:3] = -mean / std # bicubic at exactly 1/4 size
    g.conv(x, w, b, stride=4, groups=4, name="lowres"); w, b = W("feat_extract.0"); y = g.conv(x, wider(w, [0, 1, 2], 4), b, stride=2, act="leaky", slope=0.1); y = g.conv(y, *W("feat_extract.2"), stride=2, act="leaky", slope=0.1)
    w, b = W("feat_extract.4.main.0"); y = g.conv(y, w, b, act="leaky", slope=0.1)
    for i in range(5): y = g.add(y, g.conv(g.conv(y, *W(f"feat_extract.4.main.2.{i}.conv1"), act="relu"), *W(f"feat_extract.4.main.2.{i}.conv2")), name="feat" if i == 4 else None)
    g.save(f"{out}/encode")
    # flow: the six levels of SPyNet. Order of the eight inputs: picture a (3), motion x, picture b moved (3), motion y
    g = Net(); A, B = [g.input("a")], [g.input("b")]
    for _ in range(5): A.append(g.half(A[-1])); B.append(g.half(B[-1]))
    fl = None
    for l in range(6):
        seen, up = g.op("SpyIn", [A[5 - l], B[5 - l]] + ([fl] if fl else []), 2)
        for j in range(5):
            w, b = W(f"spynet.basic_module.{l}.basic_module.{j}.conv"); y = seen if j == 0 else y
            if j == 0: w = wider(w, [0, 1, 2, 4, 5, 6, 3, 7], 8)
            if j == 4: w, b = taller(w, b, 4)
            y = g.conv(y, w, b, act="relu" if j < 4 else None)
        fl = g.add(up, y, name="flow" if l == 5 else None)
    g.save(f"{out}/flow")
    # steps
    for i, n in enumerate(refnet.ORDER):
        g = Net(); h1, h2, cur = g.input("h1"), g.input("h2"), g.input("cur"); o = [g.input(f"o{k}") for k in range(i)]; fl = g.input("fl")
        y = g.concat([g.op("Warp", [h1, fl], 1, {0: 0}), cur, g.op("Warp", [h2, fl], 1, {0: 1}), fl])
        for j in (0, 2, 4): y = g.conv(y, *W(f"deform_align.{n}.conv_offset.{j}"), act="leaky", slope=0.1)
        offs = g.conv(y, *W(f"deform_align.{n}.conv_offset.6")); s = g.op("DeformSample", [h1, h2, offs, fl])
        w = SD[f"deform_align.{n}.weight"].reshape(64, 16, 8, 9).transpose(0, 1, 3, 2).reshape(64, 1152, 1, 1) # by group, place in the kernel, channel
        p = g.conv(s, w, SD[f"deform_align.{n}.bias"], name="p"); g.add(p, residual(g, g.concat([cur] + o + [p]), f"backbone.{n}", 15), name="out"); g.save(f"{out}/step{i}")
    # upsample
    g = Net(); x = g.input("x"); f = [g.input(f"f{k}") for k in range(5)]; y = residual(g, g.concat(f), "reconstruction", 5)
    for n in ("upsample1", "upsample2"): y = g.shuffle(g.conv(y, *W(n + ".upsample_conv"), act="leaky", slope=0.1))
    y = g.conv(y, *W("conv_hr"), act="leaky", slope=0.1); g.add(g.conv(y, *taller(*W("conv_last"), 4)), x, name="img"); g.save(f"{out}/upsample")

def enhancer(small, medium, rife, out):
    from weights import tensors
    for name, path in (("up_small", small), ("up_medium", medium)):
        sd = tensors(path); g = Net(); x = g.input("x"); names = [f"cnn.{i}" for i in range(0, 99, 2) if f"cnn.{i}.weight" in sd]; k = np.array([.2126, .7152, .0722], np.float32)
        for i, n in enumerate(names): w = sd[n + ".weight"]; x = g.conv(x, w if i else wider(w, [0, 1, 2], 4), sd[n + ".bias"], act="clip", slope=(0, 1))
        w, b = sd["conv_last.weight"], sd["conv_last.bias"]; g.conv(x, np.einsum("c,cq...->q...", k, w.reshape(3, 4, *w.shape[1:])), k @ b.reshape(3, 4), name="y"); g.save(f"{out}/{name}") # only the brightness of what it makes
    sd = tensors(rife); g = Net(); x = g.input("x")
    for i in range(3): w = sd[f"encode.cnn{i}.weight"]; x = g.conv(x, w if i else wider(w, [0, 1, 2], 4), sd[f"encode.cnn{i}.bias"], 2 if i == 0 else 1, "leaky", 0.2)
    g.deconv(x, sd["encode.cnn3.weight"], sd["encode.cnn3.bias"], name="y"); g.save(f"{out}/motion_head")
    seen = [0, 1, 2, 4, 5, 6, *range(8, 16), 3, 7, *range(16, 28)] # where its inputs are now: A, B, features of A, of B, moment; blend, features, motion
    quarters = [k * 4 + q for q in range(4) for k in (0, 1, 2, 3, *range(5, 13))] + [16, 17, 18, 19]; last = [k * 4 + q for q in range(4) for k in range(4)] + [16, 17, 18, 19]
    for n in range(5):
        p = f"block{n}."; g = Net(); x = g.input("x")
        for i in range(2): w = sd[p + f"conv0.{i}.0.weight"]; x = g.conv(x, w if i else wider(w, seen[:w.shape[1]], 28 if n else 16), sd[p + f"conv0.{i}.0.bias"], 2, "leaky", 0.2)
        for i in range(8): # x + beta * conv(x) as one convolution
            q = p + f"convblock.{i}."; k = sd[q + "beta"].reshape(-1); w = sd[q + "conv.weight"] * k[:, None, None, None]; w[np.arange(len(k)), np.arange(len(k)), 1, 1] += 1; x = g.conv(x, w, sd[q + "conv.bias"] * k, act="leaky", slope=0.2)
        order = quarters if n < 4 else last; g.deconv(x, sd[p + "lastconv.0.weight"][:, order], sd[p + "lastconv.0.bias"][order], name="y"); g.save(f"{out}/motion_{n}")

def finer(path, out):
    from convert_finer import layers
    g = Net(); x = y = g.input("x")
    for i, (w, b, slope) in enumerate(layers(path)):
        if not i: w = wider(w, [0, 1, 2], 4)
        if slope is None: w, b = taller(w, b, 4)
        y = g.conv(y, w, b); y = y if slope is None else g.op("PReLU", [y], 1, {0: slope.size}, [("raw", slope)])
    g.add(y, x, name="y"); g.save(f"{out}/finer")

def detector(path, out):
    import torch.nn as nn
    from ultralytics import YOLO
    m = YOLO(path).model.eval().float().fuse(verbose=False); g = Net(); A = lambda t: t.detach().numpy().astype(np.float32)
    def conv(m, x, name=None):
        k = getattr(m, "conv", m); silu = isinstance(getattr(m, "act", None), nn.SiLU); w, b = A(k.weight), A(k.bias); w = wider(w, [0, 1, 2], 4) if w.shape[1] == 3 else w; w, b = taller(w, b, 4) if len(w) == 2 else (w, b)
        y = g.conv(x, w, b, k.stride[0], groups=k.groups, name=None if silu else name); return g.silu(y, name) if silu else y
    def run(m, x, name=None):
        t = type(m).__name__
        if t in ("Conv", "DWConv", "Conv2d"): return conv(m, x, name)
        if t == "Sequential":
            for i, k in enumerate(m): x = run(k, x, name if i == len(m) - 1 else None)
            return x
        if t == "Bottleneck": y = run(m.cv2, run(m.cv1, x)); return g.add(x, y) if m.add else y
        if t == "C3k2":
            y = g.slice(run(m.cv1, x), [m.c, m.c])
            for k in m.m: y.append(run(k, y[-1]))
            return run(m.cv2, g.concat(y))
        if t == "C3k": return run(m.cv3, g.concat([run(m.m, run(m.cv1, x)), run(m.cv2, x)]))
        if t == "SPPF":
            y = [run(m.cv1, x)]
            for _ in range(getattr(m, "n", 3)): y.append(g.largest(y[-1], m.m.kernel_size))
            y = run(m.cv2, g.concat(y)); return g.add(x, y) if getattr(m, "add", False) else y
        if t == "C2PSA": a, b = g.slice(run(m.cv1, x), [m.c, m.c]); return run(m.cv2, g.concat([a, run(m.m, b)]))
        if t == "PSABlock": x = g.add(x, run(m.attn, x)); return g.add(x, run(m.ffn, x))
        if t == "Attention": o, v = g.op("Attend", [run(m.qkv, x)], 2, {0: m.num_heads, 1: m.key_dim, 2: m.head_dim}); return run(m.proj, g.add(o, run(m.pe, v)))
        if t == "Upsample": return g.double(x)
        if t == "Concat": return g.concat(x)
        sys.exit(f"The detector has a part this does not know: {t}")
    x = g.input("x"); made = []; *layers, head = m.model
    for m in layers: x = run(m, x if m.f == -1 else [x if j == -1 else made[j] for j in m.f]); made.append(x)
    for i, j in enumerate(head.f):
        for part, name in ((head.cv2, "box"), (head.cv3, "class"), (head.cv4, "mask")): run(part[i], made[j], f"{name}{i + 3}")
    p = head.proto; x = run(p.cv1, made[head.f[0]]); x = g.deconv(x, A(p.upsample.weight), A(p.upsample.bias)); run(p.cv3, run(p.cv2, x), "proto"); g.save(out)

if __name__ == "__main__":
    src, out = sys.argv[1:3]; which = sys.argv[3:] or ["restorer", "enhancer", "finer", "detector"]; os.makedirs(out, exist_ok=True); at = lambda k: os.path.join(src, FILES[k])
    if "restorer" in which: restorer(at("restorer"), out)
    if "enhancer" in which: enhancer(at("small"), at("medium"), at("rife"), out)
    if "finer" in which: finer(at("finer"), out)
    if "detector" in which: detector(at("fast"), f"{out}/detector_fast"); detector(at("accurate"), f"{out}/detector_accurate")
