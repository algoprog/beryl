# SPDX-License-Identifier: AGPL-3.0
"""Old videos (engine/src/clean.cpp, tape.cpp, finer.cpp): damages a video as dark rooms, small files and tapes do, and has the engine clean it. Do its
pictures come nearer to what they were, each at its time? And does what is pixelated stay pixelated?

  python3 tests/clean.py ENGINE VIDEO OUT      VIDEO is any ordinary one of 3 s or more (see clips.py), OUT a folder for what is made
"""
import json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
import av, cv2, numpy as np
from clips import oval, pictures, pixelate

W, H, N, FPS = 640, 360, 48, 25; SQUARE = 12


def planes(img, to="yuv420p"):  # brightness and colours, as they are in a file
    a = av.VideoFrame.from_ndarray(img, format="bgr24").reformat(format=to, dst_colorspace="ITU601").to_ndarray().astype(np.float32); return a[:H], a[H:].reshape(2, H // 2, W // 2)


def store(path, codec, all, q=0, **options):
    with av.open(path, "w") as o:
        s = o.add_stream(codec, rate=FPS, options=options); x = s.codec_context; x.width, x.height, x.pix_fmt, x.gop_size = W, H, "yuv420p", 12
        if q: x.qmin = x.qmax = q
        for i, (y, c) in enumerate(all): f = av.VideoFrame.from_ndarray(np.clip(np.rint(np.concatenate([y, c.reshape(H // 2, W)])), 0, 255).astype(np.uint8), format="yuv420p"); f.pts, f.time_base = i, Fraction(1, FPS); o.mux(s.encode(f))
        o.mux(s.encode(None))


def read(path):
    with av.open(path) as f: all = [(x.time, x.reformat(format="yuv420p10le").to_ndarray().astype(np.float32) / 4) for x in f.decode(video=0)]
    return [t - all[0][0] for t, _ in all], [(a[:H], a[H:].reshape(2, H // 2, W // 2)) for _, a in all]


def near(a, b, k): return float(np.mean([10 * np.log10(255 ** 2 / max(1e-6, float(np.mean((x[k] - y[k]) ** 2)))) for x, y in zip(a, b)]))  # 0: brightness, 1: colours
def flicker(a, b): d = np.array([x[0].mean() - y[0].mean() for x, y in zip(a, b)]); return float(np.abs(np.diff(d)).mean())
def seams(a): d = np.mean([np.abs(np.diff(x[0], axis=1)).mean(0) for x in a], 0); at = np.arange(1, W) % 8 == 0; return float(d[at].mean() / d[~at].mean())  # how much more changes where blocks of 8 meet


def main(engine, video, out):
    os.makedirs(out, exist_ok=True); rng = np.random.default_rng(3); true = [planes(p) for _, p in zip(range(N), pictures(video, N, (W, H)))]; noise = lambda s, *size: cv2.GaussianBlur(rng.normal(0, 1, size).astype(np.float32), (0, 0), 0.6) * s / 0.47
    dark = [(16 + (y - 16) * 0.35, 128 + (c - 128) * 0.5) for y, c in true]; noisy = lambda all, s: [(y + noise(s, H, W), c + np.stack([noise(0.6 * s, H // 2, W // 2) for _ in range(2)])) for y, c in all]
    run = lambda c: np.stack([cv2.blur(q, (9, 1), anchor=(8, 0), borderType=cv2.BORDER_REPLICATE) for q in c]); tape = [((y - 16) * (1 + 0.06 * np.sin(1.7 * i)) + 16 + noise(4, H, W), run(c) + np.stack([cv2.GaussianBlur(noise(1, H // 2, W // 2), (0, 0), sigmaX=4, sigmaY=0.4) * 14 for _ in range(2)])) for i, (y, c) in enumerate(true)]
    masks = [oval((W, H), W * 0.35 + 3 * i, H * 0.5, 90, 70) for i in range(N)]; bgr = [av.VideoFrame.from_ndarray(np.concatenate([y, c.reshape(H // 2, W)]).astype(np.uint8), format="yuv420p").reformat(format="bgr24", src_colorspace="ITU601").to_ndarray() for y, c in true]; hidden = [planes(pixelate(p, m, SQUARE)) for p, m in zip(bgr, masks)]
    store(f"{out}/dark.mp4", "libx264", noisy(dark, 7), crf="18"); store(f"{out}/small.avi", "mpeg4", true, q=14); store(f"{out}/tape.mpg", "mpeg2video", tape, q=4); store(f"{out}/hidden.mp4", "libx264", noisy(hidden, 5), crf="20"); jobs = {}
    store(f"{out}/true.mp4", "libx264", [((y - y0) * (219 / max(1, y1 - y0)) + 16, c) for y0, y1 in [np.percentile(np.stack([y for y, _ in true]), (0.05, 99.95))] for y, c in true], crf="12"); store(f"{out}/faded.mp4", "libx264", [(48 + (y - y0) * (136 / max(1, y1 - y0)), 0.45 * (c - 128) + np.array([122, 136], np.float32)[:, None, None]) for y0, y1 in [np.percentile(np.stack([y for y, _ in true]), (0.05, 99.95))] for y, c in true], crf="12")  # for clean.mjs

    def clean(name, how):
        to = f"{out}/{os.path.splitext(name)[0]}-clean.mp4"; r = subprocess.run([engine, "convert", f"{out}/{name}", to, "--restore", "0", "--quality", "0.9", "--clean", json.dumps(how)], capture_output=True, text=True)
        if r.returncode: raise RuntimeError(r.stderr[-300:])
        return read(f"{out}/{name}"), read(to)

    with ThreadPoolExecutor(2) as p:
        for name, how in (("dark.mp4", {"noise": 1}), ("small.avi", {"blocks": 1, "fine": True}), ("tape.mpg", {"noise": 1, "tape": True}), ("hidden.mp4", {"noise": 1.5, "blocks": 1, "fine": True})): jobs[name] = p.submit(clean, name, how)
    bad = 0
    def say(name, ok, text): nonlocal bad; bad += not ok; print("ok  " if ok else "BAD ", name.ljust(10), text)
    for name, job in jobs.items():
        try: (t0, was), (t1, now) = job.result()
        except RuntimeError as e: say(name, False, str(e)); continue
        off = max((abs(a - b) for a, b in zip(t0, t1)), default=1)
        if len(t0) != len(t1) or off > 0.002: say(name, False, f"{len(t1)} pictures instead of {len(t0)}, up to {off * 1000:.1f} ms off"); continue
        want = dark if name[0] == "d" else true; y, c = near(now, want, 0) - near(was, want, 0), near(now, want, 1) - near(was, want, 1); text = f"brightness {y:+.1f} dB, colours {c:+.1f} dB"
        if name == "dark.mp4": say(name, y > 3 and c > 2, f"noise: {text}")
        if name == "small.avi": a, b, z = seams(was), seams(now), seams(true); say(name, y > -0.6 and c > -0.2 and b - z < 0.6 * (a - z), f"blocks: seams {a:.2f} to {b:.2f}, without any {z:.2f}; {text}")
        if name == "tape.mpg": a, b = flicker(was, true), flicker(now, true); say(name, b < 0.35 * a and y > 1 and c > 2, f"tape: flicker {a:.2f} to {b:.2f}; {text}")
        if name == "hidden.mp4":  # inside, away from the edge: as far from what is behind the squares as they are, and still these squares
            inside = [cv2.erode(m, np.ones((25, 25), np.uint8)) > 0 for m in masks]; far = lambda a, b: float(np.sqrt(np.mean(np.concatenate([((x[0] - y[0])[m]) ** 2 for x, y, m in zip(a, b, inside)])))); all, left, moved = far(hidden, true), far(now, true), far(now, hidden)
            say(name, left > 0.93 * all and moved < 0.45 * all, f"what is pixelated stays so: {left / all:.0%} of what it hides is still hidden, and it differs from the squares by {moved / all:.0%} of that")
    return bad


if __name__ == "__main__": sys.exit(main(*sys.argv[1:4]) > 0)
