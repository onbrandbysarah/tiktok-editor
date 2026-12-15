"""Transcribe a clip with word timings (free, runs in Claude's workspace).

python transcribe.py RAW OUT_WORDS.json
Downloads the free Whisper small.en model from huggingface.co the first time
(about 500 MB). Word start/end times are tightened to where the voice really
starts and stops, so cuts never clip a word.
"""
import json, os, subprocess, sys, time, urllib.request
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import autocut  # noqa: E402

MODEL_DIR = os.path.expanduser("~/.cache/tte-whisper-small.en")
FILES = ["config.json", "tokenizer.json", "vocabulary.txt", "model.bin"]
BASE = "https://huggingface.co/Systran/faster-whisper-small.en/resolve/main/"


def get_model():
    os.makedirs(MODEL_DIR, exist_ok=True)
    for f in FILES:
        p = os.path.join(MODEL_DIR, f)
        if os.path.exists(p) and os.path.getsize(p) > 0:
            continue
        for attempt in range(4):
            try:
                urllib.request.urlretrieve(BASE + f, p + ".part")
                os.replace(p + ".part", p)
                break
            except Exception as e:
                if attempt == 3:
                    sys.exit(f"MODEL_DOWNLOAD_BLOCKED: {e}. The person must allow huggingface.co and *.hf.co "
                             f"in Claude Settings > Capabilities (allowed domains).")
                time.sleep(20)
    return MODEL_DIR


def main():
    raw, out = sys.argv[1], sys.argv[2]
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", "--break-system-packages", "faster-whisper"],
                       check=True)
        from faster_whisper import WhisperModel
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", raw, "-map", "0:a:0", "-ac", "1", "-ar", "16000",
                          "-f", "f32le", "-"], capture_output=True, check=True).stdout
    audio = np.frombuffer(pcm, np.float32)
    m = WhisperModel(get_model(), device="cpu", compute_type="int8")
    segs, info = m.transcribe(audio, word_timestamps=True, language="en", condition_on_previous_text=False,
                              initial_prompt="Um, uh, so, like, okay. TikTok.")
    words = [{"w": w.word.strip(), "s": round(w.start, 3), "e": round(w.end, 3)}
             for s in segs for w in (s.words or []) if w.word.strip()]
    # tighten word edges to the real voice
    db, hop, dur = autocut.envelope(raw)
    thr = max(np.percentile(db, 10) + 8, np.percentile(db, 90) - 16)
    q = lambda t: db[min(len(db) - 1, max(0, int(t / hop)))] <= thr
    for w in words:
        while w["e"] - w["s"] > 0.12 and q(w["s"]):
            w["s"] = round(w["s"] + hop, 3)
        while w["e"] - w["s"] > 0.12 and q(w["e"] - hop):
            w["e"] = round(w["e"] - hop, 3)
    json.dump({"duration": round(dur, 3), "words": words}, open(out, "w"), indent=1)
    print(" ".join(f'{w["w"]}[{w["s"]}-{w["e"]}]' for w in words))


if __name__ == "__main__":
    main()
