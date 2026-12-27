# SPDX-License-Identifier: AGPL-3.0
"""Parts of a video as files of their own (engine/src/cut.cpp) and as moving pictures (gif.cpp): do they begin and end where they should,
with every picture at its time and the sound that belongs to it?

  python3 tests/cut.py ENGINE CLIPS OUT        cuts parts out of CLIPS/formats/* (see clips.py) and makes GIFs of some of them
"""
import os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
import av
from check import read
from clips import number

SAME = ("mp4", "mov", "mkv", "webm"); OWN = {"wmv.wmv": "mkv", "mpeg4.avi": "mkv"}  # what the app takes; everything else becomes an MP4


def run(*args):
    r = subprocess.run([str(a) for a in args], capture_output=True, text=True); return r.returncode, (r.stdout + r.stderr).strip()


def cut(engine, source, out, ext, a, start, end):
    """`a`: the whole video as check.py reads it, `start` and `end` in seconds from its beginning."""
    name = f"{os.path.basename(source)}.{start:.2f}.{ext}"; path = os.path.join(out, name); code, said = run(engine, "cut", source, path, "--start", start, "--end", end); bad = []
    if code: print("BAD ", name, said); return False
    early = float(re.search(r"begins ([\d.]+)", said)[1]); b = read(path); when = {n: t - a["zero"] for n, t in zip(a["numbers"], a["times"])}
    want = [n for n in a["numbers"] if when[n] < (end or 1e9) - 1e-6]; seen = [n for n in want if when[n] <= start + 1e-4]; first = seen[-1] if seen else want[0]; want = want[want.index(first):]; got = b["numbers"]; lead = got.index(first) if first in got else 0; more = len(got) - lead - len(want)
    if got[lead:lead + len(want)] != want: bad.append(f"pictures {got[lead:][:3]} to {got[-3:]} instead of {want[:3]} to {want[-3:]}")
    if more > 5: bad.append(f"{more} pictures too many at the end")  # one before the end may need some that come after it
    if ext in ("mp4", "mov") and lead: bad.append(f"begins {lead} pictures too soon")
    if lead and abs(when[first] - when[got[0]] - early) > 0.002: bad.append(f"says that it begins {early:.3f} s sooner")
    shift = [t - when[n] for n, t in zip(got, b["times"]) if n in when]; by = sum(shift) / len(shift)
    if max(shift) - min(shift) > 0.0035: bad.append(f"times differ by {(max(shift) - min(shift)) * 1000:.1f} ms")
    if abs(b["times"][0]) > 0.06: bad.append(f"the first picture comes after {b['times'][0]:.3f} s")
    sound = [(q - by - p + a["zero"]) * 1000 for q in b["clicks"] if q > 0.06 for p in a["clicks"] if abs(q - by - p + a["zero"]) < 0.3]  # one that is under way when it begins says nothing
    if a["clicks"] and end - start != 0 and any(abs(s) > 12 for s in sound): bad.append(f"sound off by {max(sound, key=abs):+.1f} ms")
    if b["kinds"][0] != a["kinds"][0] or b["about"] != a["about"]: bad.append(f"{a['kinds']} {a['about']} became {b['kinds']} {b['about']}")
    print("BAD " if bad else "ok  ", name.ljust(22), f"{len(got)} pictures, begins {early:.2f} s sooner, {more} more at the end, sound {f'{max(sound, key=abs):+.1f} ms' if sound else 'none'}, {' '.join(b['kinds'])}", "; ".join(bad)); return not bad


def gif(engine, source, out, a, start, end, size):
    name = os.path.basename(source) + ".gif"; path = os.path.join(out, name); code, said = run(engine, "convert", source, path, "--start", start, "--end", end, "--size", size, "--restore", 0); bad = []
    if code: print("BAD ", name, said); return False
    with av.open(path) as c: frames = [(number(f), float(f.pts * f.time_base)) for f in c.decode(video=0)]; v = c.streams.video[0]; wide, high = v.codec_context.width, v.codec_context.height
    when = {n: t - a["zero"] for n, t in zip(a["numbers"], a["times"])}; shift = [when[n] - t if n in when else 99 for n, t in frames]; far = [q - p for (_, p), (_, q) in zip(frames, frames[1:])]
    if max(shift) - min(shift) > 0.02: bad.append(f"other pictures, or at other times: {frames[:4]}")
    if not 0.055 < min(far) <= max(far) < 0.145:  # its clock counts hundredths of a second
        bad.append(f"a new picture after {min(far):.2f} to {max(far):.2f} s")
    if max(wide, high) != size: bad.append(f"{wide} x {high}")
    print("BAD " if bad else "ok  ", name.ljust(22), f"{len(frames)} pictures of {wide} x {high}, {os.path.getsize(path) / 1e6:.1f} MB", "; ".join(bad)); return not bad


def lines(path):
    """The subtitles in a file that are text: from when to when, and what they say."""
    found = []
    with av.open(path) as c:
        for p in c.demux(next(s for s in c.streams if s.type == "subtitle")):
            data = bytes(p) if p.size else b""; text = data[2:2 + int.from_bytes(data[:2], "big")] if p.stream.codec_context.name == "mov_text" else data; unit = float(p.time_base or 0)
            if text: found.append((p.pts * unit, (p.pts + (p.duration or 0)) * unit, re.sub("<.*?>", "", text.decode())))
    return found


def texts(engine, source, out):
    """Subtitles come along into both kinds of files, from both, in parts and in copies."""
    good, films = True, {"mkv": source}; code, said = run(engine, "convert", source, os.path.join(out, "texts.mp4"), "--restore", 0); films["mp4"] = os.path.join(out, "texts.mp4"); was = lines(source)
    for old, new, how in [("mkv", "mp4", "convert"), ("mp4", "mkv", "convert"), ("mkv", "mp4", "cut"), ("mp4", "mkv", "cut"), ("mp4", "mp4", "cut"), ("mkv", "mkv", "cut")]:
        path = os.path.join(out, f"texts {old} {how}.{new}"); start, end = (1.2, 4) if how == "cut" else (0, 1e9); code, said = run(engine, how, films[old], path, *(("--start", start, "--end", end) if how == "cut" else ("--restore", 0)))
        if code: print("BAD ", f"subtitles, {old} to {new}, {how}:", said.splitlines()[-1]); good = False; continue
        zero = start - (float(re.search(r"begins ([\d.]+)", said)[1]) if how == "cut" else 0); want = [(max(0, a - zero), min(b, end) - zero, t) for a, b, t in was if b > zero and a < end]; got = lines(path)
        fine = len(got) == len(want) and all(t == u and abs(a - c) < 0.02 and abs(b - d) < 0.02 for (a, b, t), (c, d, u) in zip(want, got)); good &= fine; print("ok  " if fine else "BAD ", f"subtitles, {old} to {new}, {how}", "" if fine else f"{got} instead of {want}")
    return good


def main():
    if len(sys.argv) != 4: sys.exit(__doc__)
    engine, clips, out = sys.argv[1:]; folder = os.path.join(clips, "formats"); os.makedirs(out, exist_ok=True)
    def one(name):
        source = os.path.join(folder, name); a = read(source)
        with av.open(source) as c: a["zero"] = (c.start_time or 0) / 1e6; length = c.duration / 1e6
        ext = name.rsplit(".", 1)[1]; own = ext if ext in SAME else OWN.get(name, "mp4"); parts = [(0.4 * length, 0.75 * length), (0, 0.3 * length), (0.62 * length, 0)]
        good = [cut(engine, source, out, e, a, *p) for e in dict.fromkeys((own, "mkv")) for p in parts]; return good + ([gif(engine, source, out, a, 0.2 * length, 0.7 * length, 480)] if name in ("f5994.mp4", "h264.ts", "hi10.mkv", "vfr.mp4") else [])
    with ThreadPoolExecutor(4) as pool: good = [g for l in pool.map(one, sorted(n for n in os.listdir(folder) if not n.endswith((".json", ".yuv")))) for g in l] + [texts(engine, os.path.join(folder, "rich.mkv"), out)]
    print(f"{sum(good)} of {len(good)} parts are right"); sys.exit(0 if all(good) else 1)


if __name__ == "__main__": main()
