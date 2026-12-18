"""Make a first-draft edit file: tight pause cuts + filler cuts + transcript.

python make_edit.py RAW WORDS.json OUT.edit.json
Claude then reads the transcript and adds repeat/restart cuts and overlays
(see INSTRUCTIONS.md), then renders.
"""
import json, os, re, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import autocut  # noqa: E402

FILLER = re.compile(r"^(u+m+|u+h+m*|e+r+m+|a+h+|h+m+|m+h*m+)[,.!?]*$", re.I)


def main():
    raw, wj, out = sys.argv[1:4]
    W = json.load(open(wj))
    words = W["words"]
    pauses, dur = autocut.cuts(raw, air=0.03, mingap=0.12)   # really tight: next sentence starts right away
    pauses = [c for c in autocut.protect(pauses, words) if c["e"] - c["s"] >= 0.1]
    for c in pauses:
        c.pop("tail", None)
    # really tight joins: also cut breaths and air between words that the quiet-finder keeps
    # (end of one word -> start of the next, keeping a hair so word endings aren't clipped)
    # Whisper's word edges can be a little off, so both ends are pulled back out of any sound
    # louder than a breath (the voice itself) and keep 0.03s of room.
    db, hop, _ = autocut.envelope(raw)
    import numpy as np
    voice = np.percentile(db, 90) - 15
    def loud(t):
        i = int(t / hop)
        return 0 <= i < len(db) and db[i] > voice
    for a, b in zip(words, words[1:]):
        if b["s"] - a["e"] >= 1.2 or a["e"] - a["s"] >= 1.2 or b["e"] - b["s"] >= 1.2:
            continue
        s, e = a["e"] + 0.03, b["s"] - 0.03
        while s < e and (loud(s) or loud(s - 0.01)):
            s += 0.01
        s += 0.03
        while e > s and (loud(e) or loud(e + 0.01)):
            e -= 0.01
        e -= 0.03
        if e - s >= 0.1:
            pauses.append({"s": round(s, 3), "e": round(e, 3), "why": "pause", "on": True})
    fill = []
    for i, w in enumerate(words):
        if FILLER.match(w["w"]):
            s = max(words[i - 1]["e"] + 0.02 if i else 0, w["s"] - 0.04)
            e = min(words[i + 1]["s"] - 0.02 if i + 1 < len(words) else dur, w["e"] + 0.04)
            if e > s:
                fill.append({"s": round(s, 3), "e": round(e, 3), "why": "filler", "on": True})
    E = {"format": "tiktok-edit", "version": 1, "source": os.path.basename(raw), "duration": dur,
         "words": words, "cuts": sorted(pauses + fill, key=lambda c: c["s"]), "overlays": []}
    json.dump(E, open(out, "w"), indent=1)
    print(json.dumps({"saved": out, "pause_cuts": len(pauses), "filler_cuts": len(fill),
                      "removed_seconds": round(sum(c["e"] - c["s"] for c in pauses + fill), 1)}))


if __name__ == "__main__":
    main()
