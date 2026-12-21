"""Render a TikTok edit: cut, add overlays, export full quality.

python render.py RAW EDIT_JSON OVERLAY_DIR OUT.mp4 [--proxy]
EDIT_JSON: {"duration", "cuts":[{s,e,on}], "overlays":[{file,s,e,style:full|pip,corner:tl|tr|bl|br,x,y}],
            "texts":[{text,s,e,style:white|black|outline,size:s|m|l,y}], "words":[...],
            "captions":{on,fixes}}   (texts: see text_overlay.py, captions: see captions.py)
Overlay times are in source (raw clip) seconds. x,y (optional, pip only) put the middle of the
box at that fraction of the screen width/height (dragged in the editor) and win over corner.
--proxy makes a small uncut 720p preview for the editor instead.
"""
import json, os, subprocess, sys, tempfile
from PIL import Image, ImageDraw, ImageFilter, ImageOps
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import text_overlay  # noqa: E402
import captions  # noqa: E402

W, H = 1080, 1920
PIP_W = 432            # 40% of width
PIP_MAXH = 1056        # 55% of height
SIDE, TOP, BOTTOM = 54, 115, 154   # 5% / 6% / 8%
BORDER, RADIUS, PAD = 0, 0, 0   # plain picture like TikTok's own overlay tool
SHADOW = False


def pip_xy(o, c, h):
    """Top-left of a small box: dragged spot (x,y = its middle, 0-1) if set, else its corner."""
    x, y = o.get("x"), o.get("y")
    if isinstance(x, (int, float)) and isinstance(y, (int, float)):
        return (min(max(round(x * W - PIP_W / 2), 0), W - PIP_W),
                min(max(round(y * H - h / 2), 0), H - h))
    return (SIDE if c[1] == "l" else W - SIDE - PIP_W), (TOP if c[0] == "t" else H - BOTTOM - h)
FADE = 0  # 0 = pictures just appear and disappear


# Smooth cuts (like TikTok's own editor): no blink-and-you-miss-it cuts, no tiny leftover
# slivers between two cuts, and the sound is cross-faded at every join so it never clicks or dips.
MIN_CUT = 0.12    # a cut shorter than this only makes the picture jump: skip it
MIN_KEEP = 0.30   # a kept piece shorter than this flashes by: cut it together with its neighbours
XF = 0.02         # seconds of sound cross-fade at each join (just enough to stop clicks)


def merged(cuts, dur=None, words=()):
    c = sorted([(x["s"], x["e"]) for x in cuts if x.get("on", True) and x["e"] > x["s"]])
    m = []
    for s, e in c:
        if m and s <= m[-1][1]:
            m[-1][1] = max(m[-1][1], e)
        else:
            m.append([s, e])
    edge = lambda s, e: s <= 0.001 or (dur is not None and e >= dur - 0.001)
    m = [x for x in m if x[1] - x[0] >= MIN_CUT or edge(*x)]
    out = []
    for s, e in m:
        # merge only when the sliver between two cuts holds no spoken word
        if out and s - out[-1][1] < MIN_KEEP and not any(out[-1][1] < (w["s"] + w["e"]) / 2 < s for w in words):
            out[-1][1] = e
        else:
            out.append([s, e])
    return out


def out_t(t, m):
    r = t
    for s, e in m:
        if t <= s:
            break
        r -= min(t, e) - s
    return r


def pip_png(src, path):
    im = ImageOps.exif_transpose(Image.open(src)).convert("RGB")
    h = min(round(PIP_W * im.height / im.width), PIP_MAXH)
    iw, ih = PIP_W - 2 * BORDER, h - 2 * BORDER
    s = max(iw / im.width, ih / im.height)
    im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
    l, t = (im.width - iw) // 2, (im.height - ih) // 2
    im = im.crop((l, t, l + iw, t + ih))
    can = Image.new("RGBA", (PIP_W + 2 * PAD, h + 2 * PAD), (0, 0, 0, 0))
    if SHADOW:
      sh = Image.new("L", can.size, 0)
      ImageDraw.Draw(sh).rounded_rectangle((PAD, PAD + 14, PAD + PIP_W, PAD + h + 14), RADIUS, fill=110)
      can.paste(Image.new("RGBA", can.size, (0, 0, 0, 255)), (0, 0), sh.filter(ImageFilter.GaussianBlur(18)))
    card = Image.new("RGBA", (PIP_W, h), (0, 0, 0, 0))
    ImageDraw.Draw(card).rounded_rectangle((0, 0, PIP_W - 1, h - 1), RADIUS, fill=(255, 255, 255, 255)) if BORDER else None
    m = Image.new("L", (iw, ih), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, iw - 1, ih - 1), max(0, RADIUS - BORDER), fill=255)
    card.paste(im, (BORDER, BORDER), m)
    can.alpha_composite(card, (PAD, PAD))
    can.save(path)
    return h


def full_png(src, path):
    im = ImageOps.exif_transpose(Image.open(src)).convert("RGB")
    ImageOps.fit(im, (W, H), Image.LANCZOS).save(path)


def probe(raw):
    j = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                   "stream=r_frame_rate,color_transfer,width,height", "-of", "json", raw],
                                  capture_output=True, text=True).stdout)["streams"][0]
    return j.get("r_frame_rate", "30/1"), j.get("color_transfer", ""), j.get("width"), j.get("height")


def main():
    raw, ej, odir, out = sys.argv[1:5]
    fps, trc, vw, vh = probe(raw)
    hdr = trc in ("arib-std-b67", "smpte2084")
    # iPhone HDR clips get converted to normal (SDR) colors so they don't look washed out on TikTok
    pre = ("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,"
           "zscale=t=bt709:m=bt709:r=tv,format=yuv420p," if hdr else "")
    # always output 1080x1920 vertical
    fit = f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},setsar=1,"
    E = json.load(open(ej))
    if "--proxy" in sys.argv:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", raw, "-map", "0:v:0", "-map", "0:a:0", "-vf", pre + "scale=720:-2",
                        "-r", "30", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26",
                        "-g", "8", "-bf", "0",   # keyframe every ~0.25s so the editor jumps over cuts without stalling "-pix_fmt", "yuv420p",
                        "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", out], check=True)
        return
    preview = "--preview" in sys.argv   # cut-only small video for the editor (it draws pictures/text itself)
    if preview:
        E = {**E, "overlays": [], "texts": [], "captions": {"on": False}}
        fit = "scale=720:-2,setsar=1,"
    dur = float(E["duration"])
    m = merged(E.get("cuts", []), dur, E.get("words") or [])
    E["cuts"] = [{"s": s, "e": e, "on": True} for s, e in m]   # captions use the same smoothed cuts
    keep, t = [], 0.0
    for s, e in m:
        if s > t:
            keep.append((t, s))
        t = e
    if t < dur:
        keep.append((t, dur))
    final = sum(e - s for s, e in keep)
    tmp = tempfile.mkdtemp()
    f, inputs = [], ["-i", raw]
    # video: keep frames outside the cuts (light on memory, frame accurate)
    drop = "+".join(f"between(t,{s:.3f},{e:.3f})" for s, e in m) or "0"
    f.append(f"[0:v:0]select='not({drop})',setpts=N/({fps})/TB,{pre}{fit}format=yuv420p[b0]")
    # audio: each kept piece borrows XF/2 of sound on each side, then neighbours cross-fade
    # over XF, so the joins are smooth and the length still matches the picture exactly
    n, h = len(keep), XF / 2
    for i, (s, e) in enumerate(keep):
        s2 = s - h if i > 0 else s
        e2 = e + h if i < n - 1 else e
        f.append(f"[0:a:0]atrim=start={max(0, s2):.4f}:end={min(dur, e2):.4f},asetpts=PTS-STARTPTS[a{i}]")
    prev = "a0"
    for i in range(1, n):
        f.append(f"[{prev}][a{i}]acrossfade=d={XF}:c1=qsin:c2=qsin[x{i}]")
        prev = f"x{i}"
    f.append(f"[{prev}]anull[a]")
    last = "b0"
    for k, o in enumerate(E.get("overlays", [])):
        src = os.path.join(odir, os.path.basename(o["file"]))
        a, b = out_t(o["s"], m), out_t(o["e"], m)
        if b - a < 0.2:
            continue
        isvid = os.path.splitext(src)[1].lower() in (".mov", ".mp4", ".m4v", ".webm")
        c = o.get("corner", "tr")
        full = o.get("style", "pip") == "full"
        if isvid:
            # B-roll clip: plays muted from its start while it's on screen
            if full:
                sc = f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}"; x = y = 0
            else:
                sc = f"scale={PIP_W}:-2,crop={PIP_W}:'min(ih,{PIP_MAXH})'"
                ph = int(probe(src)[3] or 1920) * PIP_W // int(probe(src)[2] or 1080)
                ph = min(ph, PIP_MAXH)
                x, y = pip_xy(o, c, ph)
            inputs += ["-i", src]
            idx = sum(1 for z in inputs if z == "-i") - 1
            f.append(f"[{idx}:v]{sc},fps={fps},format=rgba,setpts=PTS-STARTPTS+{a:.3f}/TB[o{k}]")
        else:
            png = os.path.join(tmp, f"o{k}.png")
            if full:
                full_png(src, png); x, y = 0, 0
            else:
                h = pip_png(src, png)
                x, y = pip_xy(o, c, h)
                x, y = x - PAD, y - PAD
            inputs += ["-loop", "1", "-framerate", fps, "-t", f"{final + 0.5:.3f}", "-i", png]
            idx = sum(1 for z in inputs if z == "-i") - 1
            fade = (f",fade=t=in:st={a:.3f}:d={FADE}:alpha=1,fade=t=out:st={max(a, b - FADE):.3f}:d={FADE}:alpha=1"
                    if FADE else "")
            f.append(f"[{idx}:v]format=rgba{fade}[o{k}]")
        f.append(f"[{last}][o{k}]overlay=x={x}:y={y}:enable='between(t,{a:.3f},{b:.3f})':eof_action=pass:format=auto[b{k + 1}]")
        last = f"b{k + 1}"
    # text on screen goes on top of everything else
    for k, tx in enumerate(E.get("texts", [])):
        a, b = out_t(tx["s"], m), out_t(tx["e"], m)
        if b - a < 0.2 or not str(tx.get("text", "")).strip():
            continue
        png = os.path.join(tmp, f"t{k}.png")
        text_overlay.make_png(tx, png)
        inputs += ["-loop", "1", "-framerate", fps, "-t", f"{final + 0.5:.3f}", "-i", png]
        idx = sum(1 for z in inputs if z == "-i") - 1
        f.append(f"[{idx}:v]format=rgba[t{k}]")
        f.append(f"[{last}][t{k}]overlay=x=0:y=0:enable='between(t,{a:.3f},{b:.3f})':eof_action=pass:format=auto[x{k}]")
        last = f"x{k}"
    # word-by-word captions: one picture per caption, played as one image sequence on top
    caps = captions.chunks(E)
    if caps:
        blank = os.path.join(tmp, "blank.png")
        Image.new("RGBA", (W, H), (0, 0, 0, 0)).save(blank)
        lines, t = ["ffconcat version 1.0"], 0.0
        for k, c in enumerate(caps):
            if c["s"] - t > 0.001:
                lines += [f"file '{blank}'", f"duration {c['s'] - t:.3f}"]
            png = os.path.join(tmp, f"c{k}.png")
            text_overlay.make_png({"text": c["text"], "style": captions.STYLE, "size": captions.SIZE, "y": captions.Y}, png)
            lines += [f"file '{png}'", f"duration {c['e'] - c['s']:.3f}"]
            t = c["e"]
        lines += [f"file '{blank}'", f"duration {max(0.1, final - t + 0.5):.3f}", f"file '{blank}'"]
        cl = os.path.join(tmp, "caps.txt")
        open(cl, "w").write("\n".join(lines) + "\n")
        inputs += ["-f", "concat", "-safe", "0", "-i", cl]
        idx = sum(1 for z in inputs if z == "-i") - 1
        f.append(f"[{idx}:v]fps={fps},format=rgba[cap]")
        f.append(f"[{last}][cap]overlay=x=0:y=0:eof_action=pass:format=auto[cc]")
        last = "cc"
    if last != "b0":
        f[-1] = f[-1].rsplit("[", 1)[0] + "[v]"
    if last == "b0":
        f[0] = f[0].replace("[b0]", "[v]")
    fs = os.path.join(tmp, "f.txt")
    open(fs, "w").write(";\n".join(f))
    if not preview:
      subprocess.run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex_script", fs, "-map", "[v]", "-map", "[a]",
                    "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-profile:v", "high", "-pix_fmt", "yuv420p",
                    "-r", fps, "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
                    "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-movflags", "+faststart", "-t", f"{final:.3f}", out],
                   check=True)
    if preview:
        cmd = ["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex_script", fs, "-map", "[v]", "-map", "[a]",
               "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-g", "8", "-bf", "0", "-pix_fmt", "yuv420p",
               "-r", "30", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "-t", f"{final:.3f}", out]
        subprocess.run(cmd, check=True)
        print(json.dumps({"out": out, "cuts": [[round(a, 3), round(b, 3)] for a, b in m]}))
        return
    print(json.dumps({"out": out, "final_seconds": round(final, 2), "cuts": len(m), "overlays": len(E.get("overlays", [])),
                      "texts": len(E.get("texts", [])), "captions": len(caps)}))


if __name__ == "__main__":
    main()
