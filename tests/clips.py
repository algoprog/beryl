# SPDX-License-Identifier: AGPL-3.0
"""Makes the test clips: neutral footage with synthetic pixelation that moves, a number painted into every picture of the
format clips, and a click every whole second.

  python3 tests/clips.py OUT SOURCE [SOURCE2 SOURCE3] [--only NAME,NAME]      (pip install av opencv-python-headless numpy)

SOURCE is any ordinary video of 10 s or more; the tests were made with the open films Big Buck Bunny, Jellyfish and Sintel.
  OUT/formats/*                      5 s each, in the formats and frame rates people have; NAME.json: when each picture is shown;
                                     NAME.yuv: the true numbers of an area of picture 36
  OUT/main.mp4                       three shots, with one, no and two mosaics; main_true.mp4 is the same without pixelation
  OUT/long.mp4 fast60.mp4 many.mp4   a mosaic all the time: 40 s, 60 pictures a second, three mosaics at once
  OUT/stream                         long.mp4 as a list of small files, as many websites have it (only when asked for with --only)
  OUT/own                            a bar that moves, recorded in halves; two sound tracks with different tones (only when asked for with --only)
  OUT/talk.mkv                       somebody speaks Spanish (only when asked for with --only, from long.mp4); .json: what and when
  OUT/small.mp4                      6 s of 256 x 144, little to do for FlashVSR (only when asked for with --only, from main_true.mp4)
"""
import argparse, json, math, os, re, struct, subprocess, tempfile
from fractions import Fraction
import av, cv2, numpy as np


def pixelate(img, mask, size):
    h, w = img.shape[:2]; small = (math.ceil(w / size), math.ceil(h / size)); big = lambda a: np.repeat(np.repeat(a, size, 0), size, 1)[:h, :w]
    return np.where((big(cv2.resize(mask, small, interpolation=cv2.INTER_AREA)) > 127)[..., None], big(cv2.resize(img, small, interpolation=cv2.INTER_AREA)), img)


def oval(size, cx, cy, rx, ry, angle=0):
    m = np.zeros(size[::-1], np.uint8); cv2.ellipse(m, (int(cx), int(cy)), (int(rx), int(ry)), angle, 0, 360, 255, -1); return m


def numbered(img, n):  # 12 squares near the top left corner: the bits of n
    img = img.copy(); c = lambda v: round(v * img.shape[1] / 1280); img[c(34):c(66), c(34):c(286)] = 128
    for b in range(12): img[c(40):c(60), c(40 + 20 * b):c(60 + 20 * b)] = 235 if n >> b & 1 else 16
    return img


def pictures(path, count, size):
    with av.open(path) as c:
        for i, f in enumerate(c.decode(video=0)):
            if i >= count: return
            a = f.to_ndarray(format="bgr24"); yield a if a.shape[1::-1] == size else cv2.resize(a, size, interpolation=cv2.INTER_AREA)


class Out:
    """One file. `at(i)` is when picture i is shown, in seconds."""
    def __init__(self, path, codec="libx264", options=None, sound="aac", rate=48000, fps=30, at=None, pix="yuv420p", size=(1280, 720), start=0, matrix=1, transfer=None, full=False, sar=None, tag=None, gop=60):
        self.fps = Fraction(fps).limit_denominator(1001); self.at = at or (lambda i: i / self.fps); self.start = Fraction(start).limit_denominator(1000); self.pix, self.size, self.matrix, self.full, self.rate, self.fed = pix, size, "ITU601" if matrix == 6 else "ITU709", full, rate, 0
        self.c = av.open(path, "w"); self.v = self.c.add_stream(codec, rate=self.fps); x = self.v.codec_context; x.width, x.height = size; x.pix_fmt = pix; x.options = options or {"crf": "16", "preset": "veryfast"}; x.gop_size = gop; x.colorspace = x.color_primaries = x.color_trc = matrix; x.color_trc = transfer or matrix; x.color_range = 2 if full else 1
        if sar: x.sample_aspect_ratio = sar
        if tag: x.codec_tag = tag
        self.tick = Fraction(1, 180000) if at else 1 / self.fps if self.start.denominator == 1 and self.start == 0 else Fraction(1, 90000); self.a = self.c.add_stream(sound, rate=rate, layout="stereo") if sound else None
        if sound == "wmav2": self.a.codec_context.bit_rate = 128000
    def add(self, img, i):
        if img.shape[1::-1] != self.size: img = cv2.resize(img, self.size, interpolation=cv2.INTER_AREA)
        f = av.VideoFrame.from_ndarray(img, format="bgr24").reformat(format=self.pix, src_colorspace=self.matrix, dst_colorspace=self.matrix, dst_color_range=2 if self.full else 1); f.color_range = 2 if self.full else 1; f.time_base = self.v.codec_context.time_base = self.tick; f.pts = round((self.at(i) + self.start) / self.tick)
        for p in self.v.encode(f): self.c.mux(p)
        n = (self.a.codec_context.frame_size or 1024) if self.a else 0
        while self.a and Fraction(self.fed, self.rate) < self.at(i + 1):
            t = (self.fed + np.arange(n)) / self.rate; x = (0.4 * np.sin(2 * np.pi * 1000 * t) * ((t % 1) < 0.05)).astype(np.float32); f = av.AudioFrame.from_ndarray(np.stack([x, x]), format="fltp", layout="stereo"); f.sample_rate = self.rate; f.time_base = Fraction(1, self.rate); f.pts = self.fed + int(self.start * self.rate); self.fed += n
            for p in self.a.encode(f): self.c.mux(p)
    def close(self):
        for s in filter(None, (self.a, self.v)):
            for p in s.encode(None): self.c.mux(p)
        self.c.close()


def turned(path):  # writes "turn me clockwise when shown" into the file, as phones do
    b = bytearray(open(path, "rb").read()); at = b.index(b"tkhd") + 4; one = 1 << 16
    while not struct.unpack(">I", b[at + 76:at + 80])[0]: at = b.index(b"tkhd", at) + 4  # a sound track has no width
    b[at + 40:at + 76] = struct.pack(">9i", 0, one, 0, -one, 0, 0, struct.unpack(">I", b[at + 80:at + 84])[0], 0, 1 << 30); open(path, "wb").write(b)


def rich(silent, path):  # everything around the picture: two sound tracks, subtitles, chapters, titles
    with av.open(silent) as src, av.open(path, "w") as o, tempfile.TemporaryDirectory() as tmp:
        v = o.add_stream_from_template(src.streams.video[0]); tracks = [(o.add_stream("aac", rate=48000, layout="stereo"), 2, "stereo", "eng", "Stereo"), (o.add_stream("ac3", rate=48000, layout="5.1"), 6, "5.1", "jpn", "Surround")]
        with open(tmp + "/s.srt", "w") as f: f.write("1\n00:00:00,500 --> 00:00:01,500\nFirst line\n\n2\n00:00:02,000 --> 00:00:03,200\nSecond line, with <i>style</i>\n")
        sub = av.open(tmp + "/s.srt"); text = o.add_stream_from_template(sub.streams[0]); text.metadata["language"] = "eng"; v.metadata["title"] = "Main picture"; o.metadata["title"] = "Test of everything"
        for s, _, _, language, title in tracks: s.metadata.update(language=language, title=title)
        o.set_chapters([{"id": k + 1, "start": 2500 * k, "end": 2500 * (k + 1), "time_base": Fraction(1, 1000), "metadata": {"title": t}} for k, t in enumerate(("First half", "Second half"))])
        for p in src.demux(video=0):
            if p.dts is not None: p.stream = v; o.mux(p)
        for s, channels, layout, _, _ in tracks:
            n = s.codec_context.frame_size or 1536
            for k in range(5 * 48000 // n):
                t = (k * n + np.arange(n)) / 48000; x = (0.4 * np.sin(2 * np.pi * 1000 * t) * ((t % 1) < 0.05)).astype(np.float32); f = av.AudioFrame.from_ndarray(np.stack([x] * channels), format="fltp", layout=layout); f.sample_rate = 48000; f.pts = k * n; f.time_base = Fraction(1, 48000)
                for p in s.encode(f): o.mux(p)
            for p in s.encode(None): o.mux(p)
        for p in sub.demux():
            if p.dts is not None: p.stream = text; o.mux(p)
        sub.close()


def copied(whole, path, **how):
    with av.open(whole) as i, av.open(path, "w", **how) as o:
        to = {s.index: o.add_stream_from_template(s) for s in (i.streams.video[0], i.streams.audio[0])}
        for p in i.demux(*(i.streams[k] for k in to)):
            if p.dts is not None: p.stream = to[p.stream.index]; o.mux(p)


def pieces(whole, path):  # the way players on websites get their video: a header, then fragments
    copied(whole, path, options={"movflags": "frag_keyframe+empty_moov+default_base_moof"})


def stream(whole, folder):  # the other way: a list of small files
    os.makedirs(folder, exist_ok=True); copied(whole, os.path.join(folder, "list.m3u8"), format="hls", options={"hls_time": "4", "hls_list_size": "0", "hls_segment_filename": os.path.join(folder, "%d.ts")})


TALK = [(2, "El tren a la montaña sale a las nueve de la mañana."), (7, "¿Has traído los billetes y el agua?"), (12, "Mi hermana tiene un perro pequeño que se llama Luna."), (22, "Mañana vamos a visitar el museo con nuestros amigos."), (27, "Hace mucho frío, así que lleva un abrigo.")]


def talk(whole, path):  # somebody speaks Spanish: one of the Mac's own voices, with nothing but a little noise in between
    voices = [l for l in subprocess.run(["say", "-v", "?"], capture_output=True, text=True).stdout.splitlines() if re.search(r"\bes_(ES|MX)\b", l)]; name = re.split(r"\s+es_", next((l for l in voices if "(" not in l), voices[0]))[0].strip()
    with av.open(whole) as i, av.open(path, "w") as o, tempfile.TemporaryDirectory() as d:
        v = o.add_stream_from_template(i.streams.video[0]); a = o.add_stream("aac", rate=48000); a.codec_context.layout = "mono"; end = min(34, float(i.duration / av.time_base)); pcm = np.random.default_rng(1).normal(0, 0.001, int(end * 48000)).astype("f4")
        for k, (at, text) in enumerate(TALK):
            f = os.path.join(d, f"{k}.aiff"); subprocess.run(["say", "-v", name, "-o", f, text], check=True); r = av.AudioResampler("fltp", "mono", 48000)
            with av.open(f) as s: said = np.concatenate([x.to_ndarray()[0] for p in s.decode(audio=0) for x in r.resample(p)])
            said = said[: max(0, len(pcm) - at * 48000)]; pcm[at * 48000 : at * 48000 + len(said)] += 0.6 * said
        for p in i.demux(i.streams.video[0]):
            if p.dts is not None and p.pts * p.time_base < end: p.stream = v; o.mux(p)
        for k in range(0, len(pcm) - 1023, 1024):
            f = av.AudioFrame.from_ndarray(pcm[None, k : k + 1024], "fltp", "mono"); f.sample_rate = 48000; f.pts = k; [o.mux(p) for p in a.encode(f)]
        [o.mux(p) for p in a.encode(None)]
    with open(path + ".json", "w") as f: json.dump(TALK, f)


FORMATS = {
    "start.mp4": dict(start=1.5), "rot90.mp4": {}, "silent.mp4": dict(sound=None), "ac3.mkv": dict(sound="ac3"), "h264.ts": {}, "late.ts": dict(start=3600), "f5994.mp4": dict(fps=Fraction(60000, 1001)),
    "vfr.mp4": dict(at=lambda i: (i + (i % 5) * Fraction(1, 6)) / 30), "phone.mp4": dict(at=lambda i: Fraction(i, 60) if i < 60 else 1 + Fraction(i - 60, 10) if i < 80 else 3 + Fraction(i - 80, 30)),
    "sd601.mp4": dict(size=(720, 480), matrix=6, sar=Fraction(32, 27)), "hevc10.mp4": dict(codec="libx265", options={"crf": "16", "preset": "ultrafast", "x265-params": "log-level=error"}, pix="yuv420p10le", tag="hvc1"),
    **{f"{n}.mp4": dict(codec="libx265", options={"crf": "16", "preset": "ultrafast", "x265-params": f"log-level=error:colorprim=bt2020:colormatrix=bt2020nc:transfer={t}"}, pix="yuv420p10le", tag="hvc1", matrix=9, transfer=k) for n, t, k in (("hdr10", "smpte2084", 16), ("hlg", "arib-std-b67", 18))},  # phones record HLG
    "hevc422.mp4": dict(codec="libx265", options={"crf": "16", "preset": "ultrafast", "x265-params": "log-level=error"}, pix="yuv422p10le", tag="hvc1"), "hi10.mkv": dict(pix="yuv420p10le"), "h444.mp4": dict(pix="yuv444p"), "full.mp4": dict(full=True), "mjpeg.mov": dict(codec="mjpeg", options={"b": "60000000"}, sound="pcm_s16le", pix="yuvj422p", full=True),  # cameras, older anime, screen recordings, phones, older cameras
    "vp9.webm": dict(codec="libvpx-vp9", options={"crf": "20", "b": "0", "deadline": "realtime", "cpu-used": "8", "row-mt": "1"}, sound="libopus"), "av1.mp4": dict(codec="libsvtav1", options={"crf": "22", "preset": "10"}), "prores.mov": dict(codec="prores_ks", options={"profile": "2"}, sound="pcm_s16le", pix="yuv422p10le"),
    "mpeg4.avi": dict(codec="mpeg4", options={"b": "8000000"}, sound="libmp3lame"), "wmv.wmv": dict(codec="wmv2", options={"b": "9000000"}, sound="wmav2", rate=44100),
}


def own(folder):
    os.makedirs(folder, exist_ok=True); W, H = 640, 480

    def bar(x):  # a light bar on grey: brightness, then two small planes without colour
        y = np.full((H, W), 90, np.uint8); y[:, int(x):int(x) + 80] = 200; return y
    with av.open(folder + "/halves.mp4", "w") as o:  # 25 pictures a second, each of two moments: the upper lines first
        s = o.add_stream("libx264", rate=25, options={"crf": "12", "preset": "veryfast", "x264-params": "tff=1"}); s.width, s.height, s.pix_fmt = W, H, "yuv420p"; g = av.filter.Graph(); a, m, z = g.add("buffer", f"video_size={W}x{H}:pix_fmt=yuv420p:time_base=1/25"), g.add("setfield", "tff"), g.add("buffersink"); a.link_to(m); m.link_to(z); g.configure()
        for k in range(125):
            y = bar(20 + 2 * (2 * k + 1)); y[0::2] = bar(20 + 2 * 2 * k)[0::2]; f = av.VideoFrame.from_ndarray(np.vstack([y, np.full((H // 2, W), 128, np.uint8)]), format="yuv420p"); f.pts = k; f.time_base = Fraction(1, 25); g.push(f); f = g.pull(); f.pts = k; f.time_base = Fraction(1, 25)
            for p in s.encode(f): o.mux(p)
        for p in s.encode(None): o.mux(p)
    with av.open(folder + "/tracks.mp4", "w") as o:  # silence for two seconds, then 500 Hz in the first track and 2000 Hz in the second
        s = o.add_stream("libx264", rate=25, options={"crf": "16", "preset": "veryfast"}); s.width, s.height, s.pix_fmt = W, H, "yuv420p"; sounds = [(o.add_stream("aac", rate=48000, layout="stereo"), hz) for hz in (500, 2000)]
        for (t, _), l in zip(sounds, ("eng", "ell")): t.metadata["language"] = l
        for k in range(200):
            f = av.VideoFrame.from_ndarray(np.vstack([bar(20 + 2 * k), np.full((H // 2, W), 128, np.uint8)]), format="yuv420p"); f.pts = k; f.time_base = Fraction(1, 25)
            for p in s.encode(f): o.mux(p)
        for p in s.encode(None): o.mux(p)
        for t, hz in sounds:
            for k in range(8 * 48000 // 1024):
                n = (k * 1024 + np.arange(1024)) / 48000; x = (0.1 * np.sin(2 * np.pi * hz * n) * (n >= 2)).astype(np.float32); f = av.AudioFrame.from_ndarray(np.stack([x, x]), format="fltp", layout="stereo"); f.sample_rate = 48000; f.pts = k * 1024; f.time_base = Fraction(1, 48000)
                for p in t.encode(f): o.mux(p)
            for p in t.encode(None): o.mux(p)


def number(frame):
    a = frame.to_ndarray(format="gray") if frame.format.name.startswith("yuv") else frame.reformat(format="gray").to_ndarray(); s = a.shape[1] / 1280
    return sum(1 << b for b in range(12) if a[round(50 * s), round((50 + 20 * b) * s)] > 128)


def area(f, side=256, y=120):  # as 8-bit 4:2:0, the way the engine hands a restored area to the player
    x, bits, parts = min(400, f.width - side) & ~1, f.format.components[0].bits, []
    for k, p in enumerate(f.planes):
        sx, sy = f.width // p.width, f.height // p.height; a = np.frombuffer(p, np.uint16 if bits > 8 else np.uint8).reshape(p.height, -1)[y // sy:(y + side) // sy, x // sx:(x + side) // sx].astype(np.float32)
        parts.append(np.clip(cv2.resize(a, (side // 2 if k else side,) * 2, interpolation=cv2.INTER_AREA) / (1 << bits - 8) + 0.5, 0, 255).astype(np.uint8).tobytes())
    return b"".join(parts)


def small(whole, path):
    o = Out(path, size=(256, 144), fps=24, gop=48)
    for i, img in enumerate(pictures(whole, 144, (1280, 720))): o.add(img, i)
    o.close()


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter); p.add_argument("out"); p.add_argument("sources", nargs="+"); p.add_argument("--only", type=lambda v: v.split(",")); a = p.parse_args()
    out, sources, only = a.out, a.sources, a.only; source = lambda k: sources[k % len(sources)]; want = lambda n: not only or n in only; formats = os.path.join(out, "formats"); os.makedirs(formats, exist_ok=True); full = (1920, 1080); sin, cos = math.sin, math.cos

    files = {n: Out(os.path.join(formats, n), **o) for n, o in FORMATS.items() if want(n) or (n == "silent.mp4" and want("rich.mkv"))}; size = (1280, 720)
    for i, img in enumerate(pictures(source(0), 150, size) if files else []):
        img = numbered(pixelate(img, oval(size, 660 + 170 * sin(i / 24), 380 + 70 * cos(i / 19), 140, 110, i / 3), 16), i)
        for f in files.values(): f.add(img, i)
    for f in files.values(): f.close()
    if "rot90.mp4" in files: turned(os.path.join(formats, "rot90.mp4"))
    if only and "stream" in only: stream(os.path.join(out, "long.mp4"), os.path.join(out, "stream")); print("stream")
    if only and "own" in only: own(os.path.join(out, "own")); print("own")
    if only and "talk.mkv" in only: talk(os.path.join(out, "long.mp4"), os.path.join(out, "talk.mkv")); print("talk.mkv")
    if only and "small.mp4" in only: small(os.path.join(out, "main_true.mp4"), os.path.join(out, "small.mp4")); print("small.mp4")
    if want("rich.mkv"): rich(os.path.join(formats, "silent.mp4"), os.path.join(formats, "rich.mkv"))
    for n in sorted(os.listdir(formats)):  # read back with FFmpeg's own decoders, so the tests do not depend on the engine's
        if n.endswith((".json", ".yuv")) or not want(n): continue
        with av.open(os.path.join(formats, n)) as c:
            v = c.streams.video[0]; times = {}
            for f in c.decode(v):
                k = number(f); times.setdefault(k, round(float(f.pts * v.time_base), 6))
                if k == 36: open(os.path.join(formats, n + ".yuv"), "wb").write(area(f))
        assert sorted(times) == list(range(150)), n; json.dump([times[i] for i in range(150)], open(os.path.join(formats, n + ".json"), "w")); print("formats/" + n)

    big = dict(size=full, options={"crf": "22", "preset": "veryfast"}, gop=120)
    if want("main.mp4"):
        o, true, i = Out(os.path.join(out, "main.mp4"), **{**big, "options": {"crf": "16", "preset": "veryfast"}}), Out(os.path.join(out, "main_true.mp4"), sound=None, **{**big, "options": {"crf": "18", "preset": "veryfast"}}), 0
        for shot, count in enumerate((210, 150, 210)):
            for k, img in enumerate(pictures(source(shot), count, full)):
                m = oval(full, 960 + 260 * sin(k / 30), 560 + 120 * cos(k / 24), 190 + 30 * sin(k / 40), 150, k / 3) if shot == 0 and k >= 20 else oval(full, 520 + 60 * sin(k / 20), 500, 150, 180) | (oval(full, 1400 - k, 620 + 40 * sin(k / 15), 130, 120) if k > 60 else 0) if shot == 2 else None
                o.add(img if m is None else pixelate(img, m, 18 if shot else 20), i); true.add(img, i); i += 1
        o.close(); true.close(); print("main.mp4")
    if want("web.mp4"): pieces(os.path.join(out, "main.mp4"), os.path.join(out, "web.mp4")); print("web.mp4")
    for name, repeat, slow, options in (("long.mp4", 4, 1, {}), ("fast60.mp4", 3, 2, {"fps": 60}), ("many.mp4", 2, 1, {})):
        if not want(name): continue
        o, i = Out(os.path.join(out, name), **big, **options), 0
        for _ in range(repeat):
            for img in pictures(source(0), 300, full):
                k = i / slow; m = oval(full, 960 + 300 * sin(k / 37), 540 + 120 * cos(k / 29), 200, 170) if name != "many.mp4" else oval(full, 400 + 90 * sin(k / 37), 400 + 60 * cos(k / 29), 150, 130) | oval(full, 1000 + 80 * sin(k / 31), 700 + 60 * cos(k / 23), 160, 120) | oval(full, 1550 + 70 * cos(k / 35), 380 + 60 * sin(k / 27), 140, 150)
                o.add(pixelate(img, m, 20), i); i += 1
        o.close(); print(name)


if __name__ == "__main__": main()
