# SPDX-License-Identifier: AGPL-3.0
"""Lada's mosaic detector (YOLO11-seg) -> one Core ML program with a function per input shape, sharing the weights.

Functions are named s<width>x<height>. Input `image` is RGB in [0,1]; outputs p3, p4, p5 hold per cell 64 box logits,
2 class logits and 32 mask coefficients, `proto` the 32 mask prototypes. Decoding and non-maximum suppression happen in C++.

    python convert_detector.py lada_mosaic_detection_model_v4_fast.pt ../resources/models/detector_fast
"""
import os, shutil, sys, tempfile
import coremltools as ct, numpy as np, torch, torch.nn as nn
from ultralytics import YOLO

class Raw(nn.Module):
    """the network without its decoding step"""
    def __init__(s, y): super().__init__(); y.fuse(); s.head = y.model[-1]; s.layers = y.model[:-1]
    def forward(s, x):
        out = []
        for m in s.layers:
            if m.f != -1: x = out[m.f] if isinstance(m.f, int) else [x if j == -1 else out[j] for j in m.f]
            x = m(x); out.append(x)
        fs = [out[j] for j in s.head.f]
        return (*(torch.cat([s.head.cv2[i](f), s.head.cv3[i](f), s.head.cv4[i](f)], 1) for i, f in enumerate(fs)), s.head.proto(fs[0]))

if __name__ == "__main__":
    src, dst = sys.argv[1:3]; tmp = tempfile.mkdtemp(); d = ct.utils.MultiFunctionDescriptor(); os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
    for w, h in ((640, 384), (384, 640), (640, 640)):
        x = torch.zeros(1, 3, h, w); net = Raw(YOLO(src).model.eval().float()).eval()
        with torch.no_grad(): ep = torch.export.export(net, (x,)).run_decompositions({})
        m = ct.convert(ep, inputs=[ct.TensorType(name="image", shape=x.shape, dtype=np.float16)], outputs=[ct.TensorType(name=k, dtype=np.float16) for k in ("p3", "p4", "p5", "proto")], convert_to="mlprogram", compute_precision=ct.precision.FLOAT16, minimum_deployment_target=ct.target.macOS15, skip_model_load=True)
        m.author = "Ladaapp contributors (weights), converted for Beryl"; m.license = "AGPL-3.0"
        p = f"{tmp}/s{w}x{h}.mlpackage"; m.save(p); d.add_function(p, src_function_name="main", target_function_name=f"s{w}x{h}")
    d.default_function_name = "s640x384"; ct.utils.save_multifunction(d, f"{tmp}/all.mlpackage"); shutil.rmtree(dst + ".mlmodelc", ignore_errors=True)
    ct.models.utils.compile_model(f"{tmp}/all.mlpackage", dst + ".mlmodelc"); shutil.rmtree(tmp); print("wrote", dst + ".mlmodelc")
