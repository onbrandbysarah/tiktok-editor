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
    pauses, dur = autocut.cuts(raw, air=0.08, mingap=0.28)   # keep a short natural beat, like TikTok
    pauses = [c for c in autocut.protect(pauses, words) if c["e"] - c["s"] >= 0.1]
    for c in pauses:
        c.pop("tail", None)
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
