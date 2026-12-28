# SPDX-License-Identifier: AGPL-3.0
"""Reads the arrays of a PyTorch file without PyTorch, and without running any code from it."""
import collections, io, pickle, zipfile
import numpy as np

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
    d = Reader(io.BytesIO(z.read(root + "data.pkl"))).load(); d = next((d[k] for k in ("state_dict", "params_ema", "params") if k in d), d)
    return {k.replace("module.", ""): v.astype(np.float32) for k, v in d.items() if isinstance(v, np.ndarray)}
