# SPDX-License-Identifier: AGPL-3.0
# Draws tests/sample.mp4, a small film for tests/packed.mjs: a balloon over hills, with a tune.   python3 tests/sample.py [FILE]
# Needs: pip install av opencv-python-headless numpy. The film is in the source already; this is how it was made.
import sys
import av
import cv2
import numpy as np

W, H, FPS, SECS, RATE = 640, 360, 30, 8, 48000
x, y = np.meshgrid(np.arange(W, dtype=np.float32), np.arange(H, dtype=np.float32))


def picture(t):
    sky = np.stack([150 + 0.22 * y, 120 + 0.32 * y, 70 + 0.42 * y], 2); f = np.clip(sky, 0, 255).astype(np.uint8).copy()  # blue, green, red
    cv2.circle(f, (520, int(90 + 6 * t)), 34, (150, 225, 255), -1, cv2.LINE_AA)
    for n, (height, wide, speed, colour) in enumerate([(230, 0.011, 6, (120, 130, 90)), (262, 0.017, 14, (90, 120, 60)), (300, 0.024, 30, (60, 95, 40))]):
        ridge = height + 16 * np.sin(wide * (x[0] + speed * t) + n) + 7 * np.sin(2.7 * wide * (x[0] + speed * t)); f[y > ridge[None, :]] = colour
    cx, cy = int(130 + 42 * t), int(150 + 14 * np.sin(1.3 * t))
    for k, colour in enumerate([(60, 70, 215), (235, 240, 245), (60, 70, 215), (235, 240, 245), (60, 70, 215)]): cv2.ellipse(f, (cx, cy), (46 - 10 * k, 56), 0, 0, 360, colour, -1, cv2.LINE_AA)
    for side in (-1, 1): cv2.line(f, (cx + side * 26, cy + 46), (cx + side * 8, cy + 84), (60, 60, 60), 1, cv2.LINE_AA)
    cv2.rectangle(f, (cx - 9, cy + 84), (cx + 9, cy + 98), (50, 90, 140), -1)
    return f


def tune(t):
    notes = [261.6, 329.6, 392.0, 523.3, 392.0, 329.6, 293.7, 349.2, 440.0, 587.3, 440.0, 349.2, 246.9, 293.7, 392.0, 523.3]; k = np.minimum((t * 2).astype(int), len(notes) - 1); since = t - k / 2
    return 0.22 * np.sin(2 * np.pi * np.array(notes)[k] * t) * np.minimum(1, since * 60) * np.exp(-4 * since)


out = av.open(sys.argv[1] if len(sys.argv) > 1 else __file__.replace('sample.py', 'sample.mp4'), 'w', options={'movflags': 'faststart'})
video = out.add_stream('libx264', rate=FPS, options={'crf': '23', 'preset': 'veryslow'}); video.width, video.height, video.pix_fmt = W, H, 'yuv420p'; video.codec_context.gop_size = 60
sound = out.add_stream('aac', rate=RATE, layout='mono'); sound.bit_rate = 64000
for n in range(FPS * SECS): out.mux(video.encode(av.VideoFrame.from_ndarray(picture(n / FPS), format='bgr24')))
out.mux(video.encode(None)); wave = tune(np.arange(RATE * SECS) / RATE).astype(np.float32)
for n in range(0, len(wave), 1024): a = av.AudioFrame.from_ndarray(wave[None, n:n + 1024], format='fltp', layout='mono'); a.sample_rate = RATE; a.pts = n; out.mux(sound.encode(a))
out.mux(sound.encode(None)); out.close()
