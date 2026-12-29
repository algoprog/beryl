# SPDX-License-Identifier: AGPL-3.0
"""Pictures (engine/src/photo.cpp): is each kind read and written as it is, upright and with what belongs to it? Do they come nearer to the truth where they
are restored, enlarged and cleaned, and stay as they are everywhere else? And does one that can't be read leave nothing behind?

  python3 tests/photos.py ENGINE VIDEO OUT      ENGINE is that of engine/dist-test, VIDEO any ordinary video (see clips.py), OUT a folder for what is made
"""
import json, os, struct, subprocess, sys, zlib
from concurrent.futures import ThreadPoolExecutor
import cv2, numpy as np
from clips import oval, pictures, pixelate

BLUE, GREEN, RED = 0.0722, 0.7152, 0.2126


def near(a, b): return 99.0 if a.shape == b.shape and (a == b).all() else float(10 * np.log10(255 ** 2 / np.mean((a.astype(np.float64) - b) ** 2)))
def light(a): return a.astype(np.float64) @ np.array([BLUE, GREEN, RED])


def noted(jpeg, turn, profile):  # with the notes and the colours of a camera
    maker = b"Somebody\0"; ifd = struct.pack("<H", 2) + struct.pack("<HHII", 0x10F, 2, len(maker), 38) + struct.pack("<HHIHH", 0x112, 3, 1, turn, 0) + bytes(4); tiff = b"II*\0" + struct.pack("<I", 8) + ifd + maker; exif = b"Exif\0\0" + tiff; icc = b"ICC_PROFILE\0\1\1" + profile
    return jpeg[:2] + b"\xff\xe1" + struct.pack(">H", len(exif) + 2) + exif + b"\xff\xe2" + struct.pack(">H", len(icc) + 2) + icc + jpeg[2:]


def belongs(path):  # what a finished picture says of its colours, and its notes: { tag: value }
    b = open(path, "rb").read(); parts = []; at = 8 if b[1:4] == b"PNG" else 2
    while at + 8 <= len(b):
        if b[1:4] == b"PNG": n, name = struct.unpack(">I4s", b[at:at + 8]); parts.append((name, b[at + 8:at + 8 + n])); at += n + 12
        elif b[at + 1] == 0xDA: break
        else: n = struct.unpack(">H", b[at + 2:at + 4])[0]; name, _, rest = b[at + 4:at + 2 + n].partition(b"\0"); parts.append((name, rest)); at += n + 2
    icc = next((d for n, d in parts if n == b"ICC_PROFILE"), b"")[2:] or next((zlib.decompress(d.split(b"\0", 1)[1][1:]) for n, d in parts if n == b"iCCP"), b""); t = next((d for n, d in parts if n == b"eXIf"), b"") or next((d[1:] for n, d in parts if n == b"Exif"), b""); tags = {}
    if t: o = "<" if t[:2] == b"II" else ">"; first = struct.unpack(o + "I", t[4:8])[0]; tags = {k: t[v:v + n] if kind == 2 and n > 4 else struct.unpack(o + "H", t[i + 8:i + 10])[0] for i in range(first + 2, first + 2 + 12 * struct.unpack(o + "H", t[first:first + 2])[0], 12) for k, kind, n, v in [struct.unpack(o + "HHII", t[i:i + 12])]}
    return icc, tags


def main(engine, video, out):
    os.makedirs(out, exist_ok=True); rng = np.random.default_rng(4); true = next(iter(pictures(video, 1, (1280, 720)))); h, w = true.shape[:2]; bad = 0; at = lambda name: f"{out}/{name}"
    def say(ok, *text): nonlocal bad; bad += not ok; print("ok  " if ok else "BAD ", *text)

    def make(name, to, *how):  # returns the picture, or why there is none
        p = at(to); os.path.exists(p) and os.remove(p); r = subprocess.run([engine, "convert", at(name), p, *map(str, how)], capture_output=True, text=True)
        return cv2.imread(p, cv2.IMREAD_UNCHANGED | cv2.IMREAD_IGNORE_ORIENTATION) if r.returncode == 0 and os.path.exists(p) else (r.stderr.strip().split("\n") or [""])[-1]

    def all(jobs):
        with ThreadPoolExecutor(3) as p: return list(p.map(lambda j: make(*j), jobs))

    # as they are
    small = cv2.resize(true, (333, 187), interpolation=cv2.INTER_AREA); clear = np.dstack([small, np.linspace(0, 255, 333).astype(np.uint8)[None].repeat(187, 0)]); deep = small.astype(np.uint16) * 257 + rng.integers(-128, 128, small.shape).astype(np.uint16) * (small > 0) * (small < 255); grey = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    kinds = [("colour.png", small), ("clear.png", clear), ("deep.png", deep), ("grey.png", grey), ("a.bmp", small), ("a.tiff", small), ("deep.tiff", deep), ("a.webp", small)]
    for name, a in kinds: cv2.imwrite(at(name), a, [cv2.IMWRITE_WEBP_QUALITY, 101] if name.endswith("webp") else [])
    for (name, a), got in zip(kinds, all([(n, f"same {n}.png", "--restore", 0) for n, _ in kinds])):
        a = np.dstack([a] * 3) if a.ndim == 2 else a; say(not isinstance(got, str) and got.shape == a.shape and got.dtype == a.dtype and (got == a).all(), name.ljust(11), "is read and written as it is" if not isinstance(got, str) else got)
    # upright, and with what belongs to it
    profile = bytearray(600); profile[0:4] = struct.pack(">I", 600); profile[8:40] = b"\2\0\0\0mntrRGB XYZ " + bytes(16); profile[36:40] = b"acsp"; profile[68:80] = struct.pack(">3I", 0xF6D6, 0x10000, 0xD32D); profile[132:] = rng.integers(0, 256, 468, np.uint8).tobytes(); profile = bytes(profile); right, wrong = [], []
    for turn, back in ((1, lambda a: a), (3, lambda a: a[::-1, ::-1]), (6, lambda a: np.rot90(a, 1)), (7, lambda a: np.rot90(a, 1)[:, ::-1])): open(at(f"turn {turn}.jpg"), "wb").write(noted(cv2.imencode(".jpg", np.ascontiguousarray(back(small)), [cv2.IMWRITE_JPEG_QUALITY, 97, cv2.IMWRITE_JPEG_SAMPLING_FACTOR, 0x111111])[1].tobytes(), turn, profile))
    turns = (1, 3, 6, 7)
    for (t, to), got in zip([(t, to) for t in turns for to in ("jpg", "png")], all([(f"turn {t}.jpg", f"upright {t}.{to}", "--restore", 0) for t in turns for to in ("jpg", "png")])):
        if isinstance(got, str) or got.shape != small.shape: wrong.append(f"{t} to {to}: {got if isinstance(got, str) else got.shape}"); continue
        icc, notes = belongs(at(f"upright {t}.{to}")); ok = near(got, small) > 36 and icc == profile and notes.get(0x10F) == b"Somebody\0" and notes.get(0x112, 1) == 1; (right if ok else wrong).append(f"{t} to {to}" + ("" if ok else f": {near(got, small):.1f} dB, colours {icc == profile}, notes {notes}"))
    say(not wrong, "photos of a camera are upright, with their colours and notes:", "; ".join(wrong or right))
    # restored, also at the edges of one with an odd size
    odd = cv2.resize(true, (1111, 625), interpolation=cv2.INTER_AREA); places = [("middle", true, (w * 0.5, h * 0.55, 130, 95), 12), ("small squares", true, (w * 0.4, h * 0.5, 110, 80), 8), ("large squares", true, (w * 0.55, h * 0.5, 150, 110), 18), ("edge", odd, (1050, 560, 130, 110), 12)]; hidden = []
    for name, a, (x, y, rx, ry), s in places: m = oval(a.shape[1::-1], x, y, rx, ry); b = pixelate(a, m, s); cv2.imwrite(at(f"hidden {name}.png"), b); hidden.append((name, a, b, m > 0, s))
    gains = []
    for (name, a, b, m, s), got in zip(hidden, all([(f"hidden {n}.png", f"restored {n}.png") for n, *_ in hidden])):
        if isinstance(got, str) or got.shape != a.shape: say(False, name, got); continue
        away = cv2.dilate(m.astype(np.uint8), np.ones((8 * s + 1, 8 * s + 1), np.uint8)) == 0; was, now = near(b[m], a[m]), near(got[m], a[m]); gains.append(now - was); say(now > was - 1 and (got[away] == b[away]).all(), f"restored, {name}: {was:.1f} to {now:.1f} dB, elsewhere", "nothing has changed" if (got[away] == b[away]).all() else f"{int((got[away] != b[away]).any(1).sum())} pixels have changed")
    say(len(gains) == len(hidden) and np.mean(gains) > 0.4, f"which is nearer to the truth: by {np.mean(gains or [0]):.1f} dB")
    # larger: nearer to the truth than what any program does
    for k in (2, 4): cv2.imwrite(at(f"small {k}.png"), cv2.resize(true, (w // k, h // k), interpolation=cv2.INTER_AREA))
    for k, got in zip((2, 4), all([(f"small {k}.png", f"large {k}.png", "--restore", 0, "--upscale", 1, "--times", k) for k in (2, 4)])):
        if isinstance(got, str) or got.shape != true.shape: say(False, f"{k} times", got if isinstance(got, str) else got.shape); continue
        plain = near(light(cv2.resize(cv2.imread(at(f"small {k}.png")), (w, h), interpolation=cv2.INTER_CUBIC)), light(true)); now = near(light(got), light(true)); say(now > plain, f"{k} times as large: {now:.2f} dB, and {plain:.2f} dB without a network")
    # cleaner
    noisy = np.clip(np.rint(true + rng.normal(0, 10, true.shape)), 0, 255).astype(np.uint8); cv2.imwrite(at("noisy.png"), noisy); cv2.imwrite(at("blocks.jpg"), true, [cv2.IMWRITE_JPEG_QUALITY, 15]); cases = [("noisy.png", {"noise": 1}, 3), ("blocks.jpg", {"blocks": 1}, 0.2), ("noisy.png", {"noise": 1.5, "blocks": 1, "fine": True}, 2)]
    for (name, how, least), got in zip(cases, all([(n, f"clean {i}.png", "--restore", 0, "--clean", json.dumps(c)) for i, (n, c, _) in enumerate(cases)])):
        if isinstance(got, str): say(False, name, got); continue
        was, now = near(cv2.imread(at(name)), true), near(got, true); say(now > was + least, f"cleaned, {name} with {json.dumps(how)}: {was:.1f} to {now:.1f} dB")
    # sizes that are no sizes
    odds = [(1, 1), (7, 5), (900, 3), (3, 900)]; [cv2.imwrite(at(f"{x} by {y}.png"), cv2.resize(true, (x, y), interpolation=cv2.INTER_AREA)) for x, y in odds]; got = all([(f"{x} by {y}.png", f"four {x} by {y}.png", "--upscale", 1, "--times", 4) for x, y in odds]); say(all_right := [not isinstance(g, str) and g.shape[:2] == (4 * y, 4 * x) for g, (x, y) in zip(got, odds)] == [True] * len(odds), "tiny and narrow ones" + ("" if all_right else f": {[g if isinstance(g, str) else g.shape for g in got]}"))
    # what can't be read
    whole = open(at("colour.png"), "rb").read(); damaged = {"empty.png": b"", "text.jpg": b"this is no picture, whatever its name says", "half.png": whole[:60], "zeros.png": whole[:2000] + bytes(len(whole) - 2000)}; [open(at(n), "wb").write(b) for n, b in damaged.items()]; got = all([(n, f"from {n}.png") for n in damaged]); left = [f for f in os.listdir(out) if f.startswith("from ") or ".part" in f]; say([isinstance(g, str) and len(g) > 10 for g in got[:3]] == [True] * 3 and not [f for f in left if "zeros" not in f], "what can’t be read leaves nothing:", got[0], left)
    return bad


if __name__ == "__main__": sys.exit(main(*sys.argv[1:4]) > 0)
