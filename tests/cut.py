# SPDX-License-Identifier: AGPL-3.0
"""Parts of a video as files of their own (engine/src/cut.cpp) and as moving pictures (gif.cpp): do they begin and end where they should,
with every picture at its time and the sound that belongs to it? And when several parts become one video, as they are or converted?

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
    want = [n for n in a["numbers"] if when[n] < (end or 1e9) - 1e-6]; seen = [n for n in want if when[n] <= start + 1e-4]; first = seen[-1] if seen else want[0]; want = want[want.index(first):]; got = b["numbers"]; lead = got.index(first) if first in got else 0; more = got[lead + len(want):]; got = got[:lead + len(want)]
    if got[lead:] != want: bad.append(f"pictures {got[lead:][:3]} to {got[-3:]} instead of {want[:3]} to {want[-3:]}")
    if ext in ("mp4", "mov") and lead: bad.append(f"begins {lead} pictures too soon")
    if lead and abs(when[first] - when[got[0]] - early) > 0.002: bad.append(f"says that it begins {early:.3f} s sooner")
    shift = [t - when[n] for n, t in zip(got, b["times"]) if n in when]; by = sum(shift) / len(shift)
    if max(shift) - min(shift) > 0.0035: bad.append(f"times differ by {(max(shift) - min(shift)) * 1000:.1f} ms")
    if abs(b["times"][0]) > 0.06: bad.append(f"the first picture comes after {b['times'][0]:.3f} s")
    if more: bad += unseen(more, b["times"][len(got):], a["numbers"][a["numbers"].index(want[-1]) + 1:], min(t for n, t in when.items() if n > want[-1]) + by)
    sound = [(q - by - p + a["zero"]) * 1000 for q in b["clicks"] if q > 0.06 for p in a["clicks"] if abs(q - by - p + a["zero"]) < 0.3]  # one that is under way when it begins says nothing
    if a["clicks"] and end - start != 0 and any(abs(s) > 12 for s in sound): bad.append(f"sound off by {max(sound, key=abs):+.1f} ms")
    if b["kinds"][0] != a["kinds"][0] or b["about"] != a["about"]: bad.append(f"{a['kinds']} {a['about']} became {b['kinds']} {b['about']}")
    print("BAD " if bad else "ok  ", name.ljust(22), f"{len(got)} pictures, begins {early:.2f} s sooner, {len(more)} more at the end, sound {f'{max(sound, key=abs):+.1f} ms' if sound else 'none'}, {' '.join(b['kinds'])}", "; ".join(bad)); return not bad


def unseen(more, times, after, at):
    """One before the end may need some of the pictures `after` it: they come along, in their order, each for a thousandth of a second, from `at` on."""
    bad = [f"pictures {more} after the end"] if more != sorted(set(more)) or not set(more) <= set(after[:9]) or len(more) > 5 else []; off = [t - at - 0.001 * n for n, t in enumerate(times)]
    return bad + ([f"what comes after the end is seen, or comes {max(off, key=abs) * 1000:+.1f} ms off"] if max(map(abs, off)) > 0.0025 else [])


def joined(engine, source, out, ext, a, parts, *how):
    """Several parts that become one video, as they are or, with `how` ("--restore", 0 and more), converted, which goes exactly by the marks."""
    name = f"{os.path.basename(source)}.{'joined' if not how else 'smooth' if '--smooth' in how else 'new'}.{ext}"; path = os.path.join(out, name); bad = []
    code, said = run(engine, "convert" if how else "cut", source, path, "--parts", ",".join(f"{x}-{y}" for x, y in parts), *how)
    if code: print("BAD ", name, said); return False
    early = [0.0] * len(parts) if how else [float(x) for x in re.search(r"begins ([\d., ]+) s", said)[1].split(",")]; b = read(path); numbers, times = a["numbers"], [t - a["zero"] for t in a["times"]]; usual = times[1] - times[0]; smooth = "--smooth" in how
    i, at, spans, off = 0, 0.0, [], []  # `spans`: from where to where in the video, and where that is in the new one
    for k, (start, end) in enumerate(parts):
        first = max((j for j, t in enumerate(times) if t <= start + 1e-4), default=0); last = min((j for j, t in enumerate(times) if t >= end - 1e-4), default=len(times)); lead = min(range(first + 1), key=lambda j: abs(times[first] - times[j] - early[k]))
        if abs(times[first] - times[lead] - early[k]) > 0.002: bad.append(f"says that part {k + 1} begins {early[k]:.3f} s sooner")
        upto = times[last] if last < len(times) else times[-1] + usual; more = []
        if not smooth:
            want = numbers[lead:last]; got = b["numbers"][i:i + len(want)]
            if got != want: bad.append(f"part {k + 1}: pictures {got[:3]} to {got[-3:]} instead of {want[:3]} to {want[-3:]}"); break
            off += [b["times"][i + j - lead] - at - times[j] + times[lead] for j in range(lead, last)]; i += len(want)
            while not how and i < len(b["numbers"]) and b["numbers"][i] in numbers[last:last + 9] and (b["times"][i + 1:] or [0])[0] - b["times"][i] < 0.0025: more.append(b["numbers"][i]); i += 1
            if more: bad += [f"part {k + 1}: {x}" for x in unseen(more, b["times"][i - len(more):i], numbers[last:], at + upto - times[lead])]
        spans.append((times[lead], upto, at)); at += upto - times[lead] + 0.001 * len(more)
    if smooth:
        far = [q - p for p, q in zip(b["times"], b["times"][1:])]; off = [b["times"][0]]
        if max(far) - min(far) > 0.0015: bad.append(f"a new picture after {min(far) * 1000:.1f} to {max(far) * 1000:.1f} ms")
        if abs(b["times"][-1] + far[0] - at) > 0.02: bad.append(f"{b['times'][-1] + far[0]:.3f} s long instead of {at:.3f}")
        for (_, y, _), (x, _, z) in zip(spans, spans[1:]):  # no picture is made up between two parts
            j = min(range(len(b["times"])), key=lambda j: abs(b["times"][j] - z)); have = b["numbers"][j - 1:j + 1]; want = [max(n for n, t in zip(numbers, times) if t < y - 1e-4), min(n for n, t in zip(numbers, times) if t > x - 1e-4)]
            if have != want: bad.append(f"at {z:.2f} s picture {want[0]} is followed by {want[1]}, but here {have}")
    elif i != len(b["numbers"]): bad.append(f"{len(b['numbers']) - i} pictures too many")
    if off and max(map(abs, off)) > 0.0035: bad.append(f"pictures up to {max(map(abs, off)) * 1000:.1f} ms off")
    clicks = [t - a["zero"] for t in a["clicks"]]; due = [(z + c - x, min(c - x, y - c)) for x, y, z in spans for c in clicks if x - 0.03 <= c <= y + 0.03]; exact = how and a["kinds"][1:2] != b["kinds"][1:2]
    sound = [min((c - d for d, _ in due), key=abs, default=9) * 1000 for c in b["clicks"] if not any(z - 0.03 < c < z + 0.06 for _, _, z in spans)]; missing = [d for d, inside in due if inside > 0.06 and not any(abs(c - d) < 0.05 for c in b["clicks"]) and not any(0 < d - e < 0.3 for e, _ in due)]
    if any(abs(x) > (4 if exact else 24) for x in sound): bad.append(f"sound off by {max(sound, key=abs):+.1f} ms")
    if missing: bad.append(f"no sound at {missing}")
    if a["chapters"]:
        want = []; starts = [t for _, t in a["chapters"]] + [1e9]
        for x, y, z in spans:
            for j, (title, t) in enumerate(a["chapters"]):
                if min(y, starts[j + 1]) - max(x, t) > 0.05 and not (want and want[-1][0] == title): want.append((title, round(z + max(x, t) - x, 2)))
        if len(b["chapters"]) != len(want) or any(p[0] != q[0] or abs(p[1] - q[1]) > 0.02 for p, q in zip(b["chapters"], want)): bad.append(f"chapters {b['chapters']} instead of {want}")
    if a["lines"]:
        want = [(z + max(p, x) - x, z + min(q, y) - x, t, p >= x) for x, y, z in spans for p, q, t in lines(source) if q > x and p < y]; got = lines(path)
        same = lambda g, w: g[2] == w[2] and abs(g[0] - w[0]) < 0.02 and abs(g[1] - w[1]) < 0.02
        if any(not any(same(g, w) for w in want) for g in got) or any(w[3] and not any(same(g, w) for g in got) for w in want): bad.append(f"subtitles {got} instead of {want}")
    if not how and (b["kinds"][0] != a["kinds"][0] or b["about"] != a["about"]): bad.append(f"{a['kinds']} {a['about']} became {b['kinds']} {b['about']}")
    print("BAD " if bad else "ok  ", name.ljust(22), f"{len(b['numbers'])} pictures, parts begin {', '.join(f'{x:.2f}' for x in early)} s sooner, sound {f'{max(sound, key=abs):+.1f} ms' if sound else 'none'}, {' '.join(b['kinds'])}", "; ".join(bad)); return not bad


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
        good = [cut(engine, source, out, e, a, *p) for e in dict.fromkeys((own, "mkv")) for p in parts]; several = [(round(x * length, 3), round(y * length, 3)) for x, y in ((0.55, 0.8), (0.1, 0.35), (0.7, 0.95))]
        good += [joined(engine, source, out, e, a, several) for e in dict.fromkeys((own, "mkv"))] + [joined(engine, source, out, "mkv" if own == "mkv" else "mp4", a, several, "--restore", 0)] + ([joined(engine, source, out, "mp4", a, several, "--restore", 0, "--smooth", 1)] if name in ("h264.ts", "hi10.mkv", "vfr.mp4") else []); return good + ([gif(engine, source, out, a, 0.2 * length, 0.7 * length, 480)] if name in ("f5994.mp4", "h264.ts", "hi10.mkv", "vfr.mp4") else [])
    with ThreadPoolExecutor(4) as pool: good = [g for l in pool.map(one, sorted(n for n in os.listdir(folder) if not n.endswith((".json", ".yuv")))) for g in l] + [texts(engine, os.path.join(folder, "rich.mkv"), out)]
    print(f"{sum(good)} of {len(good)} parts are right"); sys.exit(0 if all(good) else 1)


if __name__ == "__main__": main()
