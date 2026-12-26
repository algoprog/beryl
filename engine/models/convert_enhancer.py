# SPDX-License-Identifier: AGPL-3.0
"""The networks behind super-resolution and 60 fps -> Core ML programs for the Neural Engine.

  up_small, up_medium   QuickSRNet x2 (Qualcomm AIMET model zoo, BSD-3-Clause), trained on photographs.
                        x: RGB in [0,1], one tile of 640x360 with 8 more pixels on every side; y: the brightness (BT.709) of the
                        picture at twice the size, as 4 planes (top left, top right, bottom left, bottom right of each pixel).
  motion_head           RIFE 4.25 lite (Practical-RIFE, MIT). x: RGB of a working picture; y: 4 planes of features. Once per picture.
  motion_0 .. motion_4  its five looks at the motion between two pictures, from coarse (1/32) to fine (1/1). What they are fed
                        (both pictures shifted by the motion known so far, brought to their size) and the adding up is done in
                        src/apple/gpu.metal. y: planes of a pixel shuffle by 2: 4 motion, 1 blend, 8 features (the last: 4 and 1).
                        One function per shape of the working picture: s960x544 and s544x960.

    python convert_enhancer.py quicksrnet_small_2x_checkpoint_float32.pth.tar quicksrnet_medium_2x_checkpoint_float32.pth.tar flownet_v4.25.lite.pkl ../resources/models

  https://github.com/quic/aimet-model-zoo/releases/download/phase_2_january_artifacts/quicksrnet_small_2x_checkpoint_float32.pth.tar
  https://github.com/quic/aimet-model-zoo/releases/download/phase_2_january_artifacts/quicksrnet_medium_2x_checkpoint_float32.pth.tar
  https://github.com/HolyWu/vs-rife/releases/download/model/flownet_v4.25.lite.pkl
"""
import collections, hashlib, io, os, pickle, shutil, sys, tempfile, zipfile
import coremltools as ct, numpy as np
from coremltools.converters.mil import Builder as mb
from coremltools.converters.mil.mil import types

TARGET = ct.target.macOS15; f16 = np.float16
SHA = ("d95d70f1d2366cb9c28d99f8c7aa5bb07e1ffeaf5d7e30d9c66ab0fa28c6d0f8", "a0d176b40a649e45a176c3b53f45e0237015f4f2c17b157ef5c81e38c4442a0d", "81cdba223fe72a120130cc8552e5d2ecac824259d406f0c15323b3decf96b8b1") # of the three files below

class Inert:
    """stands in for every object of a file that is not a plain array, so that no code from the file runs"""
    def __init__(s, *a, **k): pass
    def __setstate__(s, x): pass
    def __setitem__(s, k, v): pass
    def append(s, x): pass
    def extend(s, x): pass
KINDS = {"FloatStorage": np.float32, "HalfStorage": np.float16, "DoubleStorage": np.float64, "LongStorage": np.int64, "IntStorage": np.int32, "BoolStorage": np.bool_}
def tensors(path):
    """the arrays of a PyTorch file"""
    z = zipfile.ZipFile(path); root = next(n for n in z.namelist() if n.endswith("data.pkl"))[:-8]
    def rebuild(st, off, size, stride, *a): return None if st is None else np.lib.stride_tricks.as_strided(st[off:], size, [k * st.itemsize for k in stride]).copy()
    class Reader(pickle.Unpickler):
        def find_class(s, m, n): return collections.OrderedDict if (m, n) == ("collections", "OrderedDict") else rebuild if (m, n) == ("torch._utils", "_rebuild_tensor_v2") else KINDS[n] if m == "torch" and n in KINDS else Inert
        def persistent_load(s, i): return np.frombuffer(z.read(root + "data/" + i[2]), i[1]) if isinstance(i[1], type) and issubclass(i[1], np.generic) else None
    d = Reader(io.BytesIO(z.read(root + "data.pkl"))).load(); d = d.get("state_dict", d)
    return {k.replace("module.", ""): v.astype(np.float32) for k, v in d.items() if isinstance(v, np.ndarray)}

def conv(x, w, b, stride=1): return mb.conv(x=x, weight=w.astype(f16), bias=b.astype(f16), strides=[stride] * 2, pad_type="custom", pad=[w.shape[-1] // 2] * 4)
def lrelu(x): return mb.leaky_relu(x=x, alpha=f16(0.2))
def deconv(x, w, b): return mb.conv_transpose(x=x, weight=w.astype(f16), bias=b.astype(f16), strides=[2, 2], pad_type="custom", pad=[1] * 4)

def up(sd):
    names = [f"cnn.{i}" for i in range(0, 99, 2) if f"cnn.{i}.weight" in sd]; k = np.array([.2126, .7152, .0722], np.float32)
    w, b = sd["conv_last.weight"], sd["conv_last.bias"]; w = np.einsum("c,cq...->q...", k, w.reshape(3, 4, *w.shape[1:])); b = k @ b.reshape(3, 4) # only the brightness of what it makes
    def net(x):
        for n in names: x = mb.clip(x=conv(x, sd[n + ".weight"], sd[n + ".bias"]), alpha=f16(0), beta=f16(1))
        return mb.identity(x=conv(x, w, b), name="y")
    return net

def head(sd):
    def net(x):
        for i in range(3): x = lrelu(conv(x, sd[f"encode.cnn{i}.weight"], sd[f"encode.cnn{i}.bias"], 2 if i == 0 else 1))
        return mb.identity(x=deconv(x, sd["encode.cnn3.weight"], sd["encode.cnn3.bias"]), name="y")
    return net
def look(sd, n):
    p = f"block{n}."
    def net(x):
        for i in range(2): x = lrelu(conv(x, sd[p + f"conv0.{i}.0.weight"], sd[p + f"conv0.{i}.0.bias"], 2))
        for i in range(8): # x + beta * conv(x) as one convolution. Not only faster: with the addition, the Neural Engine of the M2 Pro (macOS 15.7) gets look 4 wrong
            q = p + f"convblock.{i}."; k = sd[q + "beta"].reshape(-1); w = sd[q + "conv.weight"] * k[:, None, None, None]; w[np.arange(len(k)), np.arange(len(k)), 1, 1] += 1; x = lrelu(conv(x, w, sd[q + "conv.bias"] * k))
        w, b = sd[p + "lastconv.0.weight"], sd[p + "lastconv.0.bias"]
        if n == 4: w, b = w[:, :20], b[:20] # nothing comes after it that could use its features
        return mb.identity(x=deconv(x, w, b), name="y")
    return net

def build(net, path, shapes, author, licence):
    tmp = tempfile.mkdtemp(); d = ct.utils.MultiFunctionDescriptor()
    for fn, s in shapes.items():
        prog = mb.program(input_specs=[mb.TensorSpec(shape=s, dtype=types.fp16)], opset_version=TARGET)(lambda x: net(x))
        m = ct.convert(prog, convert_to="mlprogram", compute_precision=ct.precision.FLOAT16, minimum_deployment_target=TARGET, skip_model_load=True); m.author = author; m.license = licence; p = f"{tmp}/{fn}.mlpackage"; m.save(p); d.add_function(p, src_function_name="main", target_function_name=fn)
    last = f"{tmp}/{list(shapes)[0]}.mlpackage"
    if len(shapes) > 1: d.default_function_name = list(shapes)[0]; last = f"{tmp}/all.mlpackage"; ct.utils.save_multifunction(d, last)
    shutil.rmtree(path + ".mlmodelc", ignore_errors=True); ct.models.utils.compile_model(last, path + ".mlmodelc"); shutil.rmtree(tmp); print("wrote", path + ".mlmodelc", flush=True)

if __name__ == "__main__":
    small, medium, rife, out = sys.argv[1:5]; os.makedirs(out, exist_ok=True); which = sys.argv[5:]
    for f, h in zip((small, medium, rife), SHA):
        if hashlib.sha256(open(f, "rb").read()).hexdigest() != h: sys.exit(f"{f} is not the file this was made for")
    Q = ("Qualcomm Innovation Center (weights), converted for Beryl", "BSD-3-Clause"); R = ("hzwer (weights), converted for Beryl", "MIT"); sd = tensors(rife); shape = lambda c, k: {f"s{w}x{h}": (1, c, h // k, w // k) for w, h in ((960, 544), (544, 960))}
    jobs = {"up_small": lambda p: build(up(tensors(small)), p, {"main": (1, 3, 376, 656)}, *Q), "up_medium": lambda p: build(up(tensors(medium)), p, {"main": (1, 3, 376, 656)}, *Q), "motion_head": lambda p: build(head(sd), p, shape(3, 1), *R)}
    for i, k in enumerate((32, 16, 8, 4, 1)): jobs[f"motion_{i}"] = lambda p, i=i, k=k: build(look(sd, i), p, shape(28 if i else 15, k), *R)
    for n, f in jobs.items():
        if not which or n in which: f(f"{out}/{n}")
