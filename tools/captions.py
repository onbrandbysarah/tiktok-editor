"""Word-by-word captions (TikTok look) from the transcript Claude already has.

Used by render.py. The editor page (editor/index.html, capChunks) uses the exact same
rules, so the captions in the editor are the captions in the final video.

In the edit file:
  "captions": {"on": true, "fixes": {"12": "TikTok", "13": ""}}
  fixes: word number in "words" -> new spelling ("" hides that word). The person fixes
  words in the editor's Captions tab; Claude can add fixes too.
Captions are OFF unless "on" is true (each person turns them on in the editor's
Captions tab, or asks Claude). Cut words never show.
"""
import re

Y, SIZE, STYLE = 0.66, "l", "outline"   # lower middle, above TikTok's caption and buttons
MAXW, MAXC, GAP, HOLD = 4, 26, 0.5, 0.6  # words per caption, letters per caption, pause that starts a new one, seconds kept up after the last word


def merged(cuts):
    c = sorted([(x["s"], x["e"]) for x in cuts if x.get("on", True) and x["e"] > x["s"]])
    m = []
    for s, e in c:
        if m and s <= m[-1][1]:
            m[-1][1] = max(m[-1][1], e)
        else:
            m.append([s, e])
    return m


def out_t(t, m):
    r = t
    for s, e in m:
        if t <= s:
            break
        r -= min(t, e) - s
    return r


def chunks(E):
    """[{text, s, e}] with s/e in seconds of the FINISHED video."""
    C = E.get("captions") or {}
    if C.get("on") is not True:
        return []
    W, fx, m = E.get("words") or [], C.get("fixes") or {}, merged(E.get("cuts", []))
    groups, cur = [], None
    for i, w in enumerate(W):
        mid = (w["s"] + w["e"]) / 2
        if any(s <= mid < e for s, e in m) or not str(w["w"]).strip():
            continue
        o = str(w["w"]).strip()
        if cur:
            prev = W[cur[-1]]
            ln = len(" ".join(str(W[j]["w"]).strip() for j in cur)) + 1 + len(o)
            if (len(cur) >= MAXW or ln > MAXC or re.search(r"[.?!]$", str(prev["w"]).strip())
                    or out_t(w["s"], m) - out_t(prev["e"], m) > GAP):
                groups.append(cur)
                cur = None
        cur = cur or []
        cur.append(i)
    if cur:
        groups.append(cur)
    res = []
    for k, g in enumerate(groups):
        s = out_t(W[g[0]]["s"], m)
        e = out_t(W[g[-1]]["e"], m) + HOLD
        if k + 1 < len(groups):
            e = min(e, out_t(W[groups[k + 1][0]]["s"], m))
        text = " ".join(t for t in (str(fx[str(j)]).strip() if str(j) in fx else str(W[j]["w"]).strip() for j in g) if t)
        text = re.sub(r"[.,;:]+$", "", text)
        if text and e - s > 0.05:
            res.append({"text": text, "s": round(s, 3), "e": round(e, 3), "words": g})
    return res
