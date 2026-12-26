# SPDX-License-Identifier: AGPL-3.0
"""Are converted files still the same video: every picture, in order, at its time, with its sound, subtitles, chapters and colours?

  python3 tests/check.py ENGINE CLIPS OUT                converts CLIPS/formats/* (see clips.py) into OUT and checks the results
  python3 tests/check.py SOURCE RESULT [FROM]            checks one file, converted from FROM seconds on
  python3 tests/check.py --quality SOURCE RESULT TRUE    how close the restored area is to the true picture
"""
import os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
import av, cv2, numpy as np
from clips import number

FORMATS = [("ac3.mkv", "ac3.mp4"), ("av1.mp4", "av1.mp4"), ("full.mp4", "full.mp4"), ("h444.mp4", "h444.mp4"), ("hevc422.mp4", "hevc422.mp4"), ("hevc422.mp4", "h264422.mp4", "--codec", "h264"), ("hi10.mkv", "hi10.mkv"), ("f5994.mp4", "f5994.mp4"), ("f5994.mp4", "h264.mp4", "--codec", "h264"), ("f5994.mp4", "part.mp4", "--start", "1.5", "--end", "2.3"), ("h264.ts", "ts.mp4"), ("hevc10.mp4", "hevc10.mp4"), ("hdr10.mp4", "hdr10.mp4"), ("hlg.mp4", "hlg.mov"), ("late.ts", "late.mkv"), ("mjpeg.mov", "mjpeg.mp4"), ("mpeg4.avi", "avi.mp4"),
           ("phone.mp4", "phone.mp4"), ("phone.mp4", "phonepart.mkv", "--start", "0.5"), ("prores.mov", "prores.mp4"), ("prores.mov", "prores.mov", "--codec", "prores"), ("rich.mkv", "rich.mkv"), ("rich.mkv", "rich.mp4"), ("rich.mkv", "rich.mov"), ("rot90.mp4", "rot90.mp4"),
           ("sd601.mp4", "sd601.mp4"), ("silent.mp4", "silent.mp4"), ("start.mp4", "start.mp4"), ("vfr.mp4", "vfr.mp4"), ("vp9.webm", "vp9.mp4"), ("vp9.webm", "vp9.mov"), ("wmv.wmv", "wmv.mp4")]


def small(f):  # the average colours of 40 x 20 parts of a picture, whatever its format, as 8-bit numbers
    bits = f.format.components[0].bits; return np.stack([cv2.resize(np.frombuffer(p, np.uint16 if bits > 8 else np.uint8).reshape(p.height, -1)[:, :p.width].astype(np.float32), (40, 20), interpolation=cv2.INTER_AREA) for p in f.planes]) / (1 << bits - 8)


def read(path):
    with av.open(path) as c:
        v = c.streams.video[0]; frames, looks = [], {}
        for f in c.decode(v):
            n = number(f); frames.append((n, float(f.pts * v.time_base), f.rotation))
            if n % 50 == 48: looks[n] = small(f)
        x = v.codec_context; clicks, lines = [], []
        about = dict(size=(x.width, x.height), turned=frames[0][2] % 360, matrix={5: 6}.get(int(x.colorspace), int(x.colorspace)), primaries=int(x.color_primaries), transfer={1: 6}.get(int(x.color_trc), int(x.color_trc)), full=int(x.color_range) == 2, shape=str(v.sample_aspect_ratio or 1).replace("0", "1"))
        kinds = [s.codec_context.name if s.codec_context else s.type for s in c.streams]; chapters = [(k["metadata"].get("title"), round(float(k["start"] * k["time_base"]), 2)) for k in c.chapters()]
    with av.open(path) as c:
        if c.streams.audio:
            s = c.streams.audio[0]; first, parts, have = None, [], 0
            for f in c.decode(s):
                a = f.to_ndarray(); a = a.astype(np.float32) / (np.iinfo(a.dtype).max if a.dtype.kind == "i" else 1); a = a[0] if f.format.is_planar else a.reshape(-1, f.layout.nb_channels)[:, 0]
                at = float(f.pts * f.time_base) if f.pts is not None else first + have / f.sample_rate; first = at if first is None else first; gap = round((at - first) * f.sample_rate) - have
                if gap > 2: parts.append(np.zeros(gap, np.float32)); have += gap
                parts.append(a); have += len(a); rate = f.sample_rate
            loud = np.flatnonzero(np.abs(np.concatenate(parts)) > 0.12); clicks = [first + k / rate for i, k in enumerate(loud) if not i or k - loud[i - 1] > rate / 4]
    with av.open(path) as c:
        if c.streams.subtitles: lines = [round(float(p.pts * p.time_base), 2) for p in c.demux(c.streams.subtitles[0]) if p.size > 2]
    return dict(numbers=[f[0] for f in frames], times=[f[1] for f in frames], looks=looks, about=about, clicks=clicks, lines=lines, chapters=chapters, kinds=kinds)


def check(source, result, start=0.0):
    a, b, bad = read(source), read(result), []; times = dict(zip(a["numbers"], a["times"]))
    want = [n for n, t in zip(a["numbers"], a["times"]) if not start or t >= start - 1e-6]; want = want[:len(b["numbers"])] if start else want
    if b["numbers"] != want: bad.append(f"{len(b['numbers'])} pictures of {len(want)}, or in another order")
    shift = [t - times.get(n, 0) for n, t in zip(b["numbers"], b["times"])]
    if max(shift) - min(shift) > 0.0021: bad.append(f"times differ by {(max(shift) - min(shift)) * 1000:.1f} ms")
    sound = [q - p - shift[0] for p in a["clicks"] for q in b["clicks"] if abs(q - p - shift[0]) < 0.3]; late = float(np.median(sound)) * 1000 if sound else None
    if a["clicks"] and (late is None or abs(late) > 12): bad.append(f"sound off by {late} ms")
    if a["about"] != b["about"]: bad.append(", ".join(f"{k}: {v} -> {b['about'][k]}" for k, v in a["about"].items() if v != b["about"][k]))
    off = [np.abs(b["looks"][n] - a["looks"][n]) for n in b["looks"]]; mean, most = max(float(o.mean((1, 2)).max()) for o in off), max(float(o.max()) for o in off)
    if mean > 1 or most > 16: bad.append("other colours")  # the restored part is what differs most
    if not start and (len(a["lines"]) != len(b["lines"]) or any(abs(p - q) > 0.05 for p, q in zip(a["lines"], b["lines"]))): bad.append(f"subtitles {a['lines']} -> {b['lines']}")
    if not start and a["chapters"] != b["chapters"]: bad.append(f"chapters {a['chapters']} -> {b['chapters']}")
    print("BAD " if bad else "ok  ", os.path.basename(result).ljust(16), f"{len(b['numbers'])} pictures, sound {'none' if late is None else f'{late:+.1f} ms'}, colours off by {mean:.2f}, at most {most:.1f}, {' '.join(b['kinds'])}", "; ".join(bad)); return not bad


def quality(source, result, true):
    pictures = lambda p: (f.to_ndarray(format="bgr24") for f in av.open(p).decode(video=0)); error = lambda a, b, k: ((a.astype(np.float32) - b) ** 2)[k].mean() / 65025; psnr = lambda e: -10 * np.log10(max(float(np.mean(e)), 1e-12)); before, after, far, untouched = [], [], [], []
    for i, (s, r, t) in enumerate(zip(pictures(source), pictures(result), pictures(true))):
        m = cv2.morphologyEx(cv2.morphologyEx((np.abs(s.astype(int) - t).max(2) > 24).astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3))), cv2.MORPH_CLOSE, np.ones((41, 41))); far.append(error(r, s, cv2.dilate(m, np.ones((161, 161))) == 0))
        if m.sum() > 4000: before.append(error(s, t, m > 0)); after.append(error(r, t, m > 0)); after[-1] > 0.92 * before[-1] and untouched.append(i)
    print(f"pixelated area against the true picture: {psnr(before):.2f} dB, restored {psnr(after):.2f} dB; everywhere else against the source: {psnr(far):.2f} dB; pictures that look untouched: {untouched or 'none'}")


def main():
    args = sys.argv[1:]
    if len(args) == 4 and args[0] == "--quality": return quality(*args[1:])
    if len(args) == 3 and os.path.isdir(args[1]):
        engine, clips, out = args; os.makedirs(out, exist_ok=True); jobs = []
        for source, result, *options in FORMATS:
            r = subprocess.run([engine, "convert", os.path.join(clips, "formats", source), os.path.join(out, result), *options], capture_output=True, text=True); start = float(options[1]) if options[:1] == ["--start"] else 0.0
            if r.returncode: print("BAD ", result, r.stderr.strip().splitlines()[-1]); jobs.append(None)
            else: jobs.append((os.path.join(clips, "formats", source), os.path.join(out, result), start))
        with ThreadPoolExecutor(6) as pool: good = list(pool.map(lambda j: bool(j) and check(*j), jobs))
        print(f"{sum(good)} of {len(good)} are right"); sys.exit(0 if all(good) else 1)
    if len(args) not in (2, 3): sys.exit(__doc__)
    sys.exit(0 if check(args[0], args[1], float(args[2]) if len(args) > 2 else 0.0) else 1)


if __name__ == "__main__": main()
