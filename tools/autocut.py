"""Find every silent gap in a clip and return tight pause cuts.

python autocut.py RAW [--air 0.06] [--min 0.18]
Prints JSON list of {s,e,why:"pause",on:true}. Leaves AIR seconds of room
at each side of a gap, cuts all of the lead-in before the first word and
the tail after the last one (keeping AIR).
"""
import json, subprocess, sys
import numpy as np

def envelope(raw, sr=16000, hop=0.01):
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", raw, "-map", "0:a:0", "-ac", "1", "-ar", str(sr),
                          "-f", "f32le", "-"], capture_output=True, check=True).stdout
    a = np.frombuffer(pcm, np.float32)
    n = int(sr * hop)
    fr = a[: len(a) // n * n].reshape(-1, n)
    db = 20 * np.log10(np.sqrt((fr ** 2).mean(1)) + 1e-9)
    return db, hop, len(a) / sr

def cuts(raw, air=0.06, mingap=0.18):
    db, hop, dur = envelope(raw)
    speech = np.percentile(db, 90)
    floor = np.percentile(db, 10)
    thr = max(floor + 8, speech - 16)          # quiet = clearly below the voice (catches breaths and room tone)
    loud = db > thr
    # fill tiny dips inside words (< 80 ms)
    k = int(0.08 / hop)
    idx = np.where(loud)[0]
    if not len(idx):
        return [], dur
    for a, b in zip(idx[:-1], idx[1:]):
        if 1 < b - a <= k:
            loud[a:b] = True
    # (after filling dips) drop lone clicks/bumps shorter than 70 ms
    m = int(0.07 / hop); i = 0
    while i < len(loud):
        if loud[i]:
            j = i
            while j < len(loud) and loud[j]:
                j += 1
            if j - i < m:
                loud[i:j] = False
            i = j
        else:
            i += 1
    out, i, N = [], 0, len(loud)
    while i < N:
        if loud[i]:
            i += 1; continue
        j = i
        while j < N and not loud[j]:
            j += 1
        s, e = i * hop, j * hop
        lead, tail = i == 0, j >= N
        s2 = 0.0 if lead else s + air
        e2 = dur if tail else e - (0.03 if lead else air)
        if e2 - s2 >= (0.05 if (lead or tail) else mingap - 2 * air):
            out.append({"s": round(s2, 3), "e": round(min(e2, dur), 3), "why": "pause", "on": True, **({"tail": True} if tail else {})})
        i = j
    return out, dur

def protect(cuts, words, pad=0.05):
    """Drop pause cuts that would land inside a spoken word (Whisper timings)."""
    keep = []
    for c in cuts:
        if c["s"] <= 0.001 or c.get("tail"):
            keep.append(c); continue
        mid = (c["s"] + c["e"]) / 2
        # (a "word" over 1.2 s long is a Whisper timing glitch stretched over a silence: don't trust it)
        if any(w["s"] + pad < mid < w["e"] - pad and w["e"] - w["s"] < 1.2 for w in words):
            continue
        keep.append(c)
    return keep

if __name__ == "__main__":
    args = sys.argv[1:]
    air = float(args[args.index("--air") + 1]) if "--air" in args else 0.08
    mn = float(args[args.index("--min") + 1]) if "--min" in args else 0.28
    c, d = cuts(args[0], air, mn)
    if "--words" in args:
        c = protect(c, json.load(open(args[args.index("--words") + 1])))
    print(json.dumps({"duration": round(d, 3), "cuts": c}))
