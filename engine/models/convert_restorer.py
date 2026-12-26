# SPDX-License-Identifier: AGPL-3.0
"""Lada's restoration network (BasicVSR++) -> the pieces the Apple backend runs.

The network is split where the hardware changes: convolutions run on the Neural Engine as Core ML programs, the
deformable sampling between two of them runs in a Metal kernel (src/apple/gpu.metal), which only needs its weights.

  encode     x -> feat, lowres                      once per frame
  flow       a, b -> fb (a to b), ff (b to a)       once per neighbouring pair
  step0..3   one recurrent step of backward_1, forward_1, backward_2, forward_2; also predicts the raw offsets and masks
             (`offs`) of the *next* step, so each step is a single Neural Engine call
  upsample   x, f0..f4 -> img                       once per frame
  dcn.bin    weights of the four deformable convolutions, per pass: half[16 groups][9 kernel positions][8 in][64 out], half[64] bias

    python convert_restorer.py lada_mosaic_restoration_model_generic_v1.2.pth ../resources/models
"""
import os, shutil, sys
import coremltools as ct, numpy as np
from coremltools.converters.mil import Builder as mb
from coremltools.converters.mil.mil import types
import refnet

TARGET = ct.target.macOS15; f16 = np.float16; SD = {}

def conv(x, name, stride=1, pad=1):
    return mb.conv(x=x, weight=SD[name + ".weight"].astype(f16), bias=SD[name + ".bias"].astype(f16), strides=[stride, stride], pad_type="custom", pad=[pad] * 4)
def lrelu(x): return mb.leaky_relu(x=x, alpha=f16(0.1))
def residual_blocks(x, name, n):
    x = lrelu(conv(x, name + ".main.0"))
    for i in range(n): x = mb.add(x=x, y=conv(mb.relu(x=conv(x, f"{name}.main.2.{i}.conv1")), f"{name}.main.2.{i}.conv2"))
    return x
def grid(h, w):
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32); return np.stack([xs, ys])[None].astype(f16)
def sample(x, pos, border=False):
    return mb.resample(x=x, coordinates=mb.transpose(x=pos, perm=[0, 2, 3, 1]), sampling_mode="bilinear", padding_mode="border" if border else "constant", padding_value=f16(0), coordinates_mode="unnormalized", align_corners=True)

def encode(x):
    k = np.array([-0.09375, 0.59375, 0.59375, -0.09375], np.float32) # bicubic at exactly 1/4 size
    lr = mb.conv(x=x, weight=np.tile(np.outer(k, k)[None, None], (3, 1, 1, 1)).astype(f16), strides=[4, 4], pad_type="valid", groups=3, name="lowres")
    y = lrelu(conv(lrelu(conv(x, "feat_extract.0", stride=2)), "feat_extract.2", stride=2))
    return mb.identity(x=residual_blocks(y, "feat_extract.4", 5), name="feat"), lr

def upsample2(x, n): # bilinear x2 with aligned corners, as two constant matrix products
    m = np.zeros((2 * n, n), np.float32)
    for i in range(2 * n):
        s = i * (n - 1) / (2 * n - 1); j = min(int(np.floor(s)), n - 2); m[i, j] += 1 - (s - j); m[i, j + 1] += s - j
    m = m.astype(f16); return mb.matmul(x=m, y=mb.matmul(x=x, y=m.T.copy()))
def flow(a, b):
    """SPyNet, both directions in one batch"""
    norm = lambda v: mb.mul(x=mb.sub(x=v, y=SD["spynet.mean"].astype(f16)), y=(1 / SD["spynet.std"]).astype(f16))
    R, S = [norm(mb.concat(values=[a, b], axis=0))], [norm(mb.concat(values=[b, a], axis=0))]
    for _ in range(5):
        for v in (R, S): v.append(mb.avg_pool(x=v[-1], kernel_sizes=[2, 2], strides=[2, 2], pad_type="valid"))
    R, S, fl = R[::-1], S[::-1], None
    for l in range(6):
        h = 2 << l
        if l == 0: up = None; y = mb.concat(values=[R[0], S[0], np.zeros((2, 2, 2, 2), f16)], axis=1)
        else:
            up = mb.mul(x=upsample2(fl, h // 2), y=f16(2)); pos = mb.clip(x=mb.add(x=up, y=grid(h, h)), alpha=f16(0), beta=f16(h - 1))
            y = mb.concat(values=[R[l], sample(S[l], pos, border=True), up], axis=1)
        for j in range(5):
            y = conv(y, f"spynet.basic_module.{l}.basic_module.{j}.conv", pad=3); y = mb.relu(x=y) if j < 4 else y
        fl = y if up is None else mb.add(x=up, y=y)
    p, q = mb.split(x=fl, num_splits=2, axis=0); return mb.identity(x=p, name="fb"), mb.identity(x=q, name="ff")

def step(name, p, feats, c2, ncur, fl1, fl2):
    out = mb.add(x=p, y=residual_blocks(mb.concat(values=feats + [p], axis=1), f"backbone.{name}", 15), name="out")
    y = mb.concat(values=[sample(out, mb.add(x=fl1, y=grid(64, 64))), ncur, c2, fl1, fl2], axis=1)
    for i in (0, 2, 4): y = lrelu(conv(y, f"deform_align.{name}.conv_offset.{i}"))
    return out, mb.identity(x=conv(y, f"deform_align.{name}.conv_offset.6"), name="offs")

def upsample(x, *f):
    y = residual_blocks(mb.concat(values=list(f), axis=1), "reconstruction", 5)
    for n in ("upsample1", "upsample2"): y = lrelu(mb.pixel_shuffle(x=conv(y, n + ".upsample_conv"), upscale_factor=2))
    return mb.add(x=conv(lrelu(conv(y, "conv_hr")), "conv_last"), y=x, name="img")

def build(fn, names, shapes, path):
    ns = {"fn": fn}; exec(f"def prog({','.join(names)}): return fn({','.join(names)})", ns) # MIL reads input names from the signature
    prog = mb.program(input_specs=[mb.TensorSpec(shape=s, dtype=types.fp16) for s in shapes], opset_version=TARGET)(ns["prog"])
    m = ct.convert(prog, convert_to="mlprogram", compute_precision=ct.precision.FLOAT16, minimum_deployment_target=TARGET, skip_model_load=True)
    m.author = "Ladaapp contributors (weights), converted for Beryl"; m.license = "AGPL-3.0"
    m.save(path + ".mlpackage"); shutil.rmtree(path + ".mlmodelc", ignore_errors=True)
    ct.models.utils.compile_model(path + ".mlpackage", path + ".mlmodelc"); shutil.rmtree(path + ".mlpackage"); print("wrote", path + ".mlmodelc", flush=True)

if __name__ == "__main__":
    net, missing, _ = refnet.load(sys.argv[1]); assert not missing.unexpected_keys or True
    SD.update({k: v.detach().numpy().astype(np.float32) for k, v in net.state_dict().items()}); out = sys.argv[2]; os.makedirs(out, exist_ok=True)
    F, FL, LR, X = (1, 64, 64, 64), (1, 2, 64, 64), (1, 3, 64, 64), (1, 3, 256, 256)
    build(encode, ["x"], [X], f"{out}/encode"); build(flow, ["a", "b"], [LR, LR], f"{out}/flow")
    for i, n in enumerate(refnet.ORDER):
        build(lambda *a, n=n, i=i: step(n, a[0], list(a[1:2 + i]), *a[2 + i:]), ["p", "cur"] + [f"o{k}" for k in range(i)] + ["c2", "ncur", "fl1", "fl2"], [F] * (4 + i) + [FL] * 2, f"{out}/step{i}")
    build(upsample, ["x", "f0", "f1", "f2", "f3", "f4"], [X] + [F] * 5, f"{out}/upsample")
    with open(f"{out}/dcn.bin", "wb") as f:
        for n in refnet.ORDER:
            f.write(SD[f"deform_align.{n}.weight"].reshape(64, 16, 8, 9).transpose(1, 3, 2, 0).astype(f16).tobytes()); f.write(SD[f"deform_align.{n}.bias"].astype(f16).tobytes())
