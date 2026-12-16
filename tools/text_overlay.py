"""Draw TikTok-style text on screen as a transparent 1080x1920 PNG.

Used by render.py. The editor page (editor/index.html, drawText) uses the exact same
layout maths, so what Sarah sees in her editor is what ends up in the final video.

A text item in the edit file:
  {"text": "Line one\\nline two", "s": 1.0, "e": 4.0,      # seconds in the raw clip
   "style": "white" | "black" | "outline",               # white box, black box, white text with black outline
   "size": "s" | "m" | "l", "y": 0.2}                     # y = middle of the text, 0 top .. 1 bottom
"""
import os
from PIL import Image, ImageDraw, ImageFont

W, H = 1080, 1920
HERE = os.path.dirname(os.path.abspath(__file__))
FONT = os.path.join(HERE, "fonts", "TikTokSans-SemiBold.ttf")   # TikTok Sans (SIL Open Font License)
SIZES = {"s": 41, "m": 48, "l": 55}
MAXW = 0.84 * W          # longest a line can be before it wraps
LH, CAP = 1.18, 0.71     # line height and cap height, in font sizes
PADX, PADY, RAD, STROKE = 0.32, 0.13, 0.2, 0.1
SAFE_TOP, SAFE_BOTTOM = 0.12, 0.74   # TikTok's search bar sits above, caption and buttons below
STYLES = {  # text colour, box colour (None = no box, outline instead)
    "white": ((0, 0, 0, 255), (255, 255, 255, 255)),
    "black": ((255, 255, 255, 255), (0, 0, 0, 255)),
    "outline": ((255, 255, 255, 255), None),
}


def wrap(text, font):
    lines = []
    for para in str(text).replace("\r", "").split("\n"):
        words, cur = para.split(" "), ""
        for w in words:
            t = (cur + " " + w) if cur else w
            if cur and font.getlength(t) > MAXW:
                lines.append(cur)
                cur = w
            else:
                cur = t
        lines.append(cur)
    while lines and not lines[-1].strip():
        lines.pop()
    return lines


def layout(item):
    F = SIZES.get(item.get("size", "m"), SIZES["m"])
    font = ImageFont.truetype(FONT, F)
    lines = wrap(item.get("text", ""), font)
    lh = LH * F
    total = len(lines) * lh
    cy = float(item.get("y", 0.2)) * H
    half = total / 2 + PADY * F   # keep the whole box inside the safe zone
    cy = min(max(cy, SAFE_TOP * H + half), SAFE_BOTTOM * H - half)
    top = cy - total / 2
    out = []
    for i, ln in enumerate(lines):
        y0 = top + i * lh
        out.append({"text": ln, "w": font.getlength(ln.strip()), "y0": y0, "y1": y0 + lh,
                    "base": y0 + lh / 2 + CAP * F / 2})
    return F, font, out


def make_png(item, path):
    F, font, lines = layout(item)
    fg, box = STYLES.get(item.get("style", "white"), STYLES["white"])
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    cx = W / 2
    if box and lines:
        # one rounded box around all the lines, as wide as the longest line (like TikTok)
        px, py = PADX * F, PADY * F
        bw = max(ln["w"] for ln in lines)
        d.rounded_rectangle((cx - bw / 2 - px, lines[0]["y0"] - py, cx + bw / 2 + px, lines[-1]["y1"] + py),
                            RAD * F, fill=box)
    for ln in lines:
        if not ln["text"].strip():
            continue
        kw = {}
        if not box:
            kw = {"stroke_width": max(2, round(STROKE * F)), "stroke_fill": (0, 0, 0, 255)}
        d.text((cx, ln["base"]), ln["text"].strip(), font=font, fill=fg, anchor="ms", **kw)
    im.save(path)


if __name__ == "__main__":
    import json, sys
    make_png(json.loads(sys.argv[1]), sys.argv[2])
