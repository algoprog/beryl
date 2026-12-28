# SPDX-License-Identifier: AGPL-3.0
"""The network that draws fine lines again which coarse storing has wiped out -> a Core ML program for the Neural Engine.

  finer    realesr-general-x4v3 (Real-ESRGAN, BSD-3-Clause), made for photographs that were compressed, blurred and noisy. x: RGB in [0,1];
           y: the same picture, better, in the same size. The network itself makes it four times as large; here its last step already takes
           the middle of the 16 pixels that each one becomes.
           One function per size of a square of pixels: s336x256, s368x304, s496x376, s656x376, s736x592 and s864x496.

    python convert_finer.py realesr-general-x4v3.pth ../resources/models

  https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth
"""
import hashlib, sys
import numpy as np
from weights import tensors

SHA = "8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292"
SIZES = ((336, 256), (368, 304), (496, 376), (656, 376), (736, 592), (864, 496))

def layers(path):
    """its convolutions in their order: weights, bias, and what the values below zero are multiplied by (none after the last one)"""
    if hashlib.sha256(open(path, "rb").read()).hexdigest() != SHA: sys.exit(f"{path} is not the file this was made for")
    sd = tensors(path); at = [i for i in range(999) if f"body.{i}.bias" in sd]; l = [(sd[f"body.{i}.weight"], sd[f"body.{i}.bias"], sd.get(f"body.{i + 1}.weight")) for i in at]
    w, b, _ = l[-1]; l[-1] = (w.reshape(3, 16, *w.shape[1:]).mean(1), b.reshape(3, 16).mean(1), None); return l

if __name__ == "__main__":
    from convert_enhancer import build, conv, f16, mb
    path, out = sys.argv[1:3]; l = layers(path)
    def net(x):
        y = x
        for w, b, slope in l: y = conv(y, w, b); y = y if slope is None else mb.prelu(x=y, alpha=slope.reshape(-1).astype(f16))
        return mb.add(x=y, y=x, name="y")
    build(net, f"{out}/finer", {f"s{w}x{h}": (1, 3, h, w) for w, h in SIZES}, "Xintao Wang and others (weights), converted for Beryl", "BSD-3-Clause")
