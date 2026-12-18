"""Get a video ready to show in the person's TikTok editor.

python prepare_review.py RAW EDIT.json OVERLAY_DIR VIDEO_NAME BUNDLE_DIR [--drop id1,id2]
Writes into BUNDLE_DIR (a copy of the editor files):
  v/<id>/video.mp4   small 720p preview of the uncut clip (the editor skips cuts live)
  v/<id>/edit.json   the edit file
  v/<id>/thumb.jpg, v/<id>/ov-N.jpg (or .mp4)
and adds/updates the video in BUNDLE_DIR/manifest.json (newest first, last 6 kept).
--drop: ids of videos the person deleted in their editor (db docs edits/<id> with `removed`);
they leave manifest.json and their v/<id>/ folders are listed in remove_old.
Prints the files to publish.
"""
import json, os, re, subprocess, sys, time
from PIL import Image, ImageOps

HERE = os.path.dirname(os.path.abspath(__file__))
VID = (".mov", ".mp4", ".m4v", ".webm")


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:60] or "video"


def main():
    args = sys.argv[1:]
    drop = set()
    if "--drop" in args:
        i = args.index("--drop")
        drop = {x for x in args[i + 1].split(",") if x}
        del args[i:i + 2]
    raw, ej, odir, name, bundle = args[:5]
    vid_id = slug(name)
    rel = f"v/{vid_id}"
    d = os.path.join(bundle, rel)
    os.makedirs(d, exist_ok=True)
    E = json.load(open(ej))
    subprocess.run([sys.executable, os.path.join(HERE, "render.py"), raw, ej, odir, os.path.join(d, "video.mp4"),
                    "--proxy"], check=True)
    if os.path.getsize(os.path.join(d, "video.mp4")) > 30e6:   # artifact files must stay under 32 MB
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", os.path.join(d, "video.mp4"), "-vf", "scale=540:-2",
                        "-c:v", "libx264", "-crf", "30", "-preset", "veryfast", "-g", "8", "-bf", "0", "-c:a", "aac", "-b:a", "64k",
                        "-movflags", "+faststart", os.path.join(d, "v2.mp4")], check=True)
        os.replace(os.path.join(d, "v2.mp4"), os.path.join(d, "video.mp4"))
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "1", "-i", os.path.join(d, "video.mp4"), "-frames:v", "1",
                    "-vf", "scale=360:-2", "-q:v", "4", os.path.join(d, "thumb.jpg")], check=True)
    ovs = []
    files = sorted(os.listdir(odir)) if os.path.isdir(odir) else []
    n = 0
    for f in files:
        ext = os.path.splitext(f)[1].lower()
        src = os.path.join(odir, f)
        if ext in (".png", ".jpg", ".jpeg", ".webp", ".heic", ".gif"):
            n += 1
            try:
                im = ImageOps.exif_transpose(Image.open(src)).convert("RGB")
            except Exception:
                continue  # e.g. HEIC without a decoder
            im.thumbnail((720, 1560))
            im.save(os.path.join(d, f"ov-{n}.jpg"), quality=85)
            ovs.append({"file": "overlays/" + f, "name": f, "kind": "image", "url": f"{rel}/ov-{n}.jpg"})
        elif ext in VID:
            n += 1
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-t", "20", "-an", "-vf", "scale=360:-2",
                            "-c:v", "libx264", "-crf", "30", "-preset", "veryfast", "-movflags", "+faststart",
                            os.path.join(d, f"ov-{n}.mp4")], check=True)
            ovs.append({"file": "overlays/" + f, "name": f, "kind": "video", "url": f"{rel}/ov-{n}.mp4"})
    json.dump(E, open(os.path.join(d, "edit.json"), "w"))
    # the cut version too, so the editor plays exactly what the final video will be
    r = subprocess.run([sys.executable, os.path.join(HERE, "render.py"), raw, ej, odir, os.path.join(d, "cut.mp4"),
                        "--preview"], check=True, capture_output=True, text=True)
    cutmap = json.loads(r.stdout.strip().splitlines()[-1])["cuts"]
    mp = os.path.join(bundle, "manifest.json")
    man = json.load(open(mp)) if os.path.exists(mp) else {"videos": []}
    dropped = [v for v in man["videos"] if v["id"] in drop and v["id"] != vid_id]
    man["videos"] = [v for v in man["videos"] if v["id"] != vid_id and v["id"] not in drop]
    man["videos"].insert(0, {"id": vid_id, "name": name, "rev": str(int(time.time())), "video": f"{rel}/video.mp4",
                             "edit": f"{rel}/edit.json", "thumb": f"{rel}/thumb.jpg", "overlays": ovs,
                             "cut": f"{rel}/cut.mp4", "cutmap": cutmap})
    removed = dropped + man["videos"][6:]
    man["videos"] = man["videos"][:6]
    json.dump(man, open(mp, "w"))
    out = ["manifest.json"] + [f"{rel}/{x}" for x in sorted(os.listdir(d))]
    print(json.dumps({"video_id": vid_id, "publish": out,
                      "remove_old": [f"v/{v['id']}/" for v in removed]}))


if __name__ == "__main__":
    main()
