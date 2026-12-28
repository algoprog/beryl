# SPDX-License-Identifier: AGPL-3.0
"""FlashVSR would draw something of its own in place of a pixelated area. Do the ones that Beryl leaves alone come out as they were (engine/src/stays.cpp)?

  python3 tests/stays.py ENGINE MODEL CLIPS OUT      takes two samples of CLIPS/main.mp4 (see clips.py), each about 20 seconds' work

ENGINE is the real one: the one for tests restores what the real one takes for faces, and most mosaics in the clip are of that kind.
A sample shows every picture twice, as it was above and drawn by FlashVSR below. So both have to be alike where the mosaics are, and only there.
"""
import json, os, subprocess, sys
import av, cv2, numpy as np

# Only a part with a mosaic in it, to have less to do. The first one is of the picture as it is after it was turned clockwise and then mirrored.
TURNED = {"turn": 90, "mirror": True, "seen": [290 / 1080, 280 / 1920, 384 / 1080, 512 / 1920]}; PART = {"seen": [540 / 1920, 300 / 1080, 640 / 1920, 384 / 1080]}


def places(clips, first, count):
    """Where the mosaics are in these pictures: main.mp4 is not like main_true.mp4 there."""
    def read(name):
        with av.open(os.path.join(clips, name)) as c:
            for i, f in enumerate(c.decode(video=0)):
                if i >= first + count: return
                if i >= first: yield f.to_ndarray(format="gray")
    for a, b in zip(read("main.mp4"), read("main_true.mp4")): yield cv2.erode((cv2.blur(cv2.absdiff(a, b), (61, 61)) > 3).astype(np.uint8), np.ones((61, 61), np.uint8))


def seen(img, look):
    img = np.rot90(img, -look.get("turn", 0) // 90); img = img[:, ::-1] if look.get("mirror") else img; h, w = img.shape[:2]; l, t, x, y = look["seen"]; return img[round(t * h):round((t + y) * h), round(l * w):round((l + x) * w)]


def sample(engine, model, clips, out, what, start, look, *more):
    path = os.path.join(out, "sample.mp4"); r = subprocess.run([engine, "convert", os.path.join(clips, "main.mp4"), path, "--redraw", model, "--pieces", os.path.join(out, "pieces"), "--compare", "1", "--start", str(start), "--look", json.dumps(look), *more], capture_output=True, text=True, timeout=150)
    if r.returncode: print("BAD ", what, (r.stdout + r.stderr).strip()[-300:]); return False
    with av.open(path) as c: frames = [f.to_ndarray(format="bgr24").astype(np.int16) for f in c.decode(video=0)]
    inside, outside, worst, n = [], [], (0, 0), 0
    for k, (f, m) in enumerate(zip(frames, places(clips, round(start * 30), len(frames)))):
        h = f.shape[0] // 2; m = seen(m, look)[:h, :f.shape[1]] > 0; wide = cv2.dilate(m.astype(np.uint8), np.ones((161, 161), np.uint8)) > 0; d = np.abs(f[:h] - f[h:]).mean(axis=2)
        if m.sum() > 200: n += 1; inside.append(float(d[m].mean())); worst = max(worst, (inside[-1], k))
        outside.append(float(d[~wide].mean()))
    a, b = np.mean(inside) if inside else 99, np.mean(outside); ok = n > len(frames) * 0.6 and worst[0] < 2.5 and b > 3 * a
    print("ok  " if ok else "BAD ", what.ljust(38), f"{len(frames)} pictures, {n} with a mosaic: {a:.1f} of 255 away from what it was (at most {worst[0]:.1f}, picture {worst[1]}), all else {b:.1f}"); return ok


if __name__ == "__main__":
    engine, model, clips, out = sys.argv[1:5]; os.makedirs(out, exist_ok=True); ok = True
    ok &= sample(engine, model, clips, out, "what is taken for a face, also turned", 14, TURNED)
    ok &= sample(engine, model, clips, out, "every one, when nothing is restored", 3.4, PART, "--restore", "0")
    sys.exit(not ok)
