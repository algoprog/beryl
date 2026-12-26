# SPDX-License-Identifier: AGPL-3.0
# Draws the film of the tour, app/assets/tour/A balloon.mp4: a balloon over hills at dawn, a part of it pixelated.   python3 tests/tour.py [OUT]
# Needs: pip install av opencv-python-headless numpy. The film is in the source already; this is how it was made.
import math
import sys
import cv2
import numpy as np

W, H, FPS, SECS, K = 640, 360, 24, 18, 3  # drawn K times as large, then made smaller: that gives clean edges
w, h = W * K, H * K; rng = np.random.default_rng(7); y, x = np.mgrid[0:h, 0:w].astype(np.float32); y /= h; x /= w
mix = lambda a, b, k: a + (b - a) * k
col = lambda c: np.array([int(c[i:i + 2], 16) for i in (5, 3, 1)], np.float32)  # "#rrggbb" -> blue, green, red
def shades(t, stops):
    p, c = [s[0] for s in stops], np.array([col(s[1]) for s in stops]); return np.stack([np.interp(t, p, c[:, i]) for i in range(3)], -1).astype(np.float32)
def noise(width, height, cells, seed):  # soft, the same at both ends
    r = np.random.default_rng(seed); out = np.zeros((height, width), np.float32); k, a = cells, 1.0
    for _ in range(5): g = r.random((max(2, k * height // width + 2), k), np.float32); g = np.hstack([g, g[:, :1]]); big = cv2.resize(g, (width + width // k, height), interpolation=cv2.INTER_CUBIC)[:, :width]; out += a * big; a *= 0.55; k *= 2
    return (out - out.min()) / (out.max() - out.min())

sun = (0.84, 0.49); sky = shades(y, [(0, '#33568f'), (0.28, '#6f95c4'), (0.5, '#f3c9a0'), (0.62, '#ffe3b8'), (1, '#ffe3b8')]); d = np.hypot((x - sun[0]) * w / h, y - sun[1]); sky += np.exp(-d * 9)[..., None] * col('#ffcf80') * 0.42; sky = np.clip(sky, 0, 255); cv2.circle(sky, (int(sun[0] * w), int(sun[1] * h)), int(0.05 * h), (226, 250, 255), -1, cv2.LINE_AA)
clouds = np.clip((noise(2 * w, h // 2, 6, 3) - 0.52) * 3.2, 0, 1) * np.linspace(0.25, 1, h // 2)[:, None] ** 0.5 * np.clip(np.linspace(5, 0, h // 2), 0, 1)[:, None]

def layer(seed, base, rough, colour, light, length=3):  # a chain of hills, `length` pictures wide, as colour and coverage
    L = length * w; t = np.arange(L) / L * 2 * np.pi; r = np.random.default_rng(seed); ridge = sum(r.uniform(0.4, 1) / (n ** 1.15) * np.sin(n * length * t + r.uniform(0, 6.28)) for n in range(1, 9)); ridge = (base + rough * ridge / 2.2) * h; yy = np.arange(h)[:, None]
    a = (yy >= ridge[None]).astype(np.float32); depth = np.clip((yy - ridge[None]) / (0.35 * h), 0, 1); c = mix(col(light), col(colour), depth[..., None] ** 0.6).astype(np.float32); tex = noise(L, h, 90, seed + 50); c *= (0.86 + 0.28 * tex)[..., None]; return c, a, ridge
def trees(c, a, ridge, n, size, colour, light, seed):
    r = np.random.default_rng(seed)
    for px in np.sort(r.integers(0, c.shape[1], n)):
        s = size * h * r.uniform(0.6, 1.25); foot = ridge[px] + r.uniform(0.0, 0.10) * h * size * 14; k = r.uniform(0.75, 1.2)
        for part in range(3):
            top, wide = foot - s * (1 - 0.24 * part), s * (0.17 + 0.09 * part); low = top + s * 0.52; tri = np.array([[px, top], [px - wide, low], [px + wide, low]]); 
            cv2.fillPoly(c, [np.round(tri * 16).astype(np.int32)], (col(colour) * k).tolist(), cv2.LINE_AA, 4); cv2.fillPoly(c, [np.round(np.array([[px, top], [px + wide * 0.25, low], [px + wide, low]]) * 16).astype(np.int32)], (col(light) * k).tolist(), cv2.LINE_AA, 4); cv2.fillPoly(a, [np.round(tri * 16).astype(np.int32)], 1.0, cv2.LINE_AA, 4)
def house(c, a, px, foot, s, wall, roof):
    q = lambda pts: [np.round(np.array(pts, float) * 16).astype(np.int32)]; hh, ww = 0.62 * s, s
    for img, f in ((c, None), (a, 1.0)):
        cv2.fillPoly(img, q([[px, foot], [px, foot - hh], [px + ww, foot - hh], [px + ww, foot]]), f or col(wall).tolist(), cv2.LINE_AA, 4); cv2.fillPoly(img, q([[px - 0.08 * s, foot - hh], [px + 0.22 * s, foot - 1.12 * s], [px + 0.86 * s, foot - 1.12 * s], [px + 1.08 * s, foot - hh]]), f or col(roof).tolist(), cv2.LINE_AA, 4)
    for n in range(3): cv2.fillPoly(c, q([[px + (0.14 + 0.28 * n) * s, foot - 0.2 * s], [px + (0.14 + 0.28 * n) * s, foot - 0.44 * s], [px + (0.29 + 0.28 * n) * s, foot - 0.44 * s], [px + (0.29 + 0.28 * n) * s, foot - 0.2 * s]]), (120, 214, 255), cv2.LINE_AA, 4)

far, mid, near = layer(1, 0.60, 0.05, '#7f93b3', '#b9b4c0'), layer(2, 0.71, 0.045, '#4f7a68', '#a8b98c'), layer(4, 0.86, 0.05, '#23503f', '#6f9a58')
trees(*mid, 420, 0.030, '#3c6655', '#6b8f66', 11); trees(*near, 260, 0.085, '#173a30', '#3f7048', 12)
for k, px in enumerate([0.55, 0.66, 0.74, 1.5, 1.62, 2.3, 2.42]): i = int(px * w); house(mid[0], mid[1], i, mid[2][i] + 0.045 * h + (k % 3) * 0.012 * h, 0.055 * h, ['#f6ead6', '#efe0c8', '#fff4e2'][k % 3], ['#b9533c', '#9c4a3a', '#c4684a'][k % 3])
def put(img, part, at, over=1.0):
    c, a, _ = part; at = int(at) % c.shape[1]; idx = (np.arange(w) + at) % c.shape[1]; a = a[:, idx, None]; img *= 1 - a; img += c[:, idx] * a

# ---- the balloon: a body that turns, with its pattern on it ----
R = 0.225  # half its width, in picture heights
def balloon(img, cx, cy, turn):
    r = int(R * h); top, low = cy - 1.08 * r, cy + 1.42 * r; x0, x1, y0, y1 = [int(v) for v in (cx - r - 3, cx + r + 4, top - 2, low + 2)]; X0, Y0, X1, Y1 = max(0, x0), max(0, y0), min(w, x1), min(h, y1); yy, xx = np.mgrid[Y0:Y1, X0:X1].astype(np.float32); u = (xx - cx) / r; v = (yy - cy) / r
    prof = np.where(v < 0, np.sqrt(np.clip(1 - (v / 1.08) ** 2, 0, 1)), np.clip(np.cos(np.clip(v / 1.42, 0, 1) * 1.32) ** 0.92, 0, 1)); prof = np.maximum(prof, 1e-3); inside = np.clip((prof - np.abs(u)) * r / 1.2 + 0.5, 0, 1) * ((v > -1.08) & (v < 1.40)); s = np.clip(u / prof, -1, 1); lon = np.arcsin(s) + turn
    lat = (v + 1.08) / 2.5; g = lon / (2 * np.pi) * 16; stripe = np.floor(g) % 2; edge = np.abs(g - np.round(g)); red, cream, teal, gold, deep = (col(c) for c in ('#d8452f', '#fff0d6', '#1f8a8c', '#f6b23c', '#7f2438'))
    c = np.where(stripe[..., None] > 0, red, cream)
    zig = np.abs((g * 1.0) % 2 - 1); band = lat - 0.42 + 0.075 * (zig - 0.5)
    for lo, hi, colour in ((-0.150, 0.150, gold), (-0.105, 0.105, teal), (-0.040, 0.040, cream)): c = np.where(((band > lo) & (band < hi))[..., None], colour, c)
    star = np.sqrt(np.abs(g % 1 - 0.5) * 1.5) + np.sqrt(np.abs(lat - 0.165) * 10); c = np.where((star < 0.74)[..., None], np.where(stripe[..., None] > 0, gold, teal), c); c = np.where((lat < 0.055)[..., None], teal, c); c = np.where((lat > 0.80)[..., None], deep, c)
    c = c * (1 - 0.16 * np.exp(-(edge * 16) ** 2))[..., None]; nx, ny = s * np.sqrt(np.clip(1 - np.clip(v, -1, 1) ** 2 * 0.5, 0, 1)), np.clip(v / 1.3, -1, 1); nz = np.sqrt(np.clip(1 - nx ** 2 - ny ** 2 * 0.6, 0, 1)); light = np.clip(0.55 * nx - 0.28 * ny + 0.62 * nz, 0, 1); c = c * (0.42 + 0.72 * light)[..., None] + np.clip(light - 0.86, 0, 1)[..., None] * 330
    part = img[Y0:Y1, X0:X1]; part *= 1 - inside[..., None]; part += np.clip(c, 0, 255) * inside[..., None]
    # what hangs below it
    by, bw, bh = cy + 1.86 * r, 0.20 * r, 0.24 * r; line = lambda a, b, t: cv2.line(img, tuple(int(q * 16) for q in a), tuple(int(q * 16) for q in b), (52, 44, 40), t, cv2.LINE_AA, 4)
    for k in (-1, -0.35, 0.35, 1): line((cx + 0.25 * r * k, cy + 1.36 * r), (cx + bw * k * 0.94, by), 2)
    q = np.array([[cx - bw, by], [cx + bw, by], [cx + 0.82 * bw, by + bh], [cx - 0.82 * bw, by + bh]]); cv2.fillPoly(img, [np.round(q * 16).astype(np.int32)], (58, 98, 150), cv2.LINE_AA, 4); cv2.fillPoly(img, [np.round(np.array([[cx - 1.08 * bw, by], [cx + 1.08 * bw, by], [cx + 1.05 * bw, by + 0.24 * bh], [cx - 1.05 * bw, by + 0.24 * bh]]) * 16).astype(np.int32)], (40, 66, 104), cv2.LINE_AA, 4)
    for k in range(1, 4): line((cx - 0.94 * bw, by + (0.24 + 0.19 * k) * bh), (cx + 0.94 * bw, by + (0.24 + 0.19 * k) * bh), 2)

def birds(img, t):
    for k in range(5):
        px, py = (0.05 + 0.085 * t - 0.035 * abs(k - 2)) * w, (0.17 + 0.02 * (k - 2) + 0.012 * math.sin(1.1 * t + k)) * h; s = 0.018 * h; f = math.sin(9 * t + 0.8 * k)
        if -0.05 * w < px < 1.05 * w: cv2.polylines(img, [np.round(np.array([[px - s, py - s * f * 0.8], [px - 0.4 * s, py - 0.25 * s * abs(f)], [px, py], [px + 0.4 * s, py - 0.25 * s * abs(f)], [px + s, py - s * f * 0.8]]) * 16).astype(np.int32)], False, (60, 48, 44), 4, cv2.LINE_AA, 4)

def where(t):  # the balloon's place and turn
    p = 2 * math.pi * t / 20; return (0.5 + 0.035 * math.sin(p)) * w, (0.37 + 0.03 * math.sin(2 * p + 0.6)) * h, 0.45 * t
def whole(t):
    img = sky.copy(); idx = (np.arange(w) + int(t / 20 * w * 0.5)) % clouds.shape[1]; a = clouds[:, idx, None] * 0.72; img[:h // 2] = mix(img[:h // 2], col('#fff1e0'), a); put(img, far, 0.030 * w * t); put(img, mid, 0.070 * w * t); birds(img, t); cx, cy, turn = where(t); balloon(img, cx, cy, turn); put(img, near, 0.170 * w * t); return cv2.resize(np.clip(img, 0, 255), (W, H), interpolation=cv2.INTER_AREA)
def pixelate(img, mask, size):  # as it is usually done: every square has the mean colour of what was there
    small = (math.ceil(W / size), math.ceil(H / size)); big = lambda a: np.repeat(np.repeat(a, size, 0), size, 1)[:H, :W]; m = big(cv2.resize(mask, small, interpolation=cv2.INTER_AREA)) > 0.5; return np.where(m[..., None], big(cv2.resize(img, small, interpolation=cv2.INTER_AREA)), img), m
def area(t, kind='oval', sx=0.86, sy=1.02, dy=0.08):
    cx, cy, _ = where(t); r = R * H; cx, cy = cx / K, cy / K + dy * r; m = np.zeros((H, W), np.float32)
    if kind == 'oval': cv2.ellipse(m, (int(cx), int(cy)), (int(sx * r), int(sy * r)), 0, 0, 360, 1.0, -1)
    else: cv2.rectangle(m, (int(cx - sx * r), int(cy - sy * r)), (int(cx + sx * r), int(cy + sy * r)), 1.0, -1)
    return m

if __name__ == '__main__':
    import os
    from concurrent.futures import ProcessPoolExecutor
    import av
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'app', 'assets', 'tour', 'A balloon.mp4')
    with ProcessPoolExecutor(4) as pool: clean = list(pool.map(whole, [n / FPS for n in range(FPS * SECS)], chunksize=12))
    for file, change in ((out, lambda a, t: pixelate(a, area(t, 'rect', 0.5, 0.9, 0.1), 8)[0]), *([(sys.argv[2], lambda a, t: a)] if len(sys.argv) > 2 else [])):  # and without squares, to compare with
        with av.open(file, 'w', options={'movflags': 'faststart'}) as c:
            v = c.add_stream('libx264', rate=FPS, options={'crf': '19', 'preset': 'veryslow', 'tune': 'animation'}); x = v.codec_context; x.width, x.height, x.pix_fmt, x.gop_size = W, H, 'yuv420p', FPS * 2; x.color_range = 1; x.colorspace = x.color_primaries = x.color_trc = 1
            for n, a in enumerate(clean): f = av.VideoFrame.from_ndarray(np.clip(change(a, n / FPS), 0, 255).astype(np.uint8), format='bgr24').reformat(format='yuv420p', dst_colorspace=1); c.mux(v.encode(f))
            c.mux(v.encode(None))
