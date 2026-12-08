"""Download benchmark lectures (audio + human subtitles), cut ~10-minute clips aligned to
subtitle cue boundaries, and write 16kHz mono WAV + reference text.

Also builds a synthetic code-switching clip (KO/EN chunks alternating) with known
language per chunk.

Output: C:/ClassRecordingData/bench/data/<name>.wav, <name>.ref.txt, <name>.cues.json
"""
import json
import re
import subprocess
from pathlib import Path

import imageio_ffmpeg
import yt_dlp

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
ROOT = Path("C:/ClassRecordingData/bench")
RAW = ROOT / "raw"
OUT = ROOT / "data"
RAW.mkdir(parents=True, exist_ok=True)
OUT.mkdir(parents=True, exist_ok=True)

SOURCES = [
    # name, video id, subtitle language key prefix, language, clip start (s), clip length (s)
    ("en_mit", "xAcTmDO6NTI", "en", "en", 120, 600),
    ("ko_coding", "yytWGELNeOI", "ko", "ko", 60, 600),
    ("ko_prof", "-PmZ2KcfGCI", "ko", "ko", 60, 600),
]


def download(vid: str, sublang: str) -> tuple[Path, Path]:
    audio = RAW / f"{vid}.m4a"
    opts = {
        "quiet": True,
        "no_warnings": True,
        "format": "bestaudio[ext=m4a]/bestaudio",
        "outtmpl": str(RAW / f"{vid}.%(ext)s"),
        "writesubtitles": True,
        "writeautomaticsub": False,
        "subtitleslangs": [f"{sublang}.*", sublang],
        "subtitlesformat": "vtt",
        "ffmpeg_location": FFMPEG,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        ydl.download([f"https://www.youtube.com/watch?v={vid}"])
    audio = next(p for p in RAW.glob(f"{vid}.*") if p.suffix not in (".vtt",))
    vtt = next(RAW.glob(f"{vid}.*.vtt"))
    return audio, vtt


TS = re.compile(r"(\d+):(\d{2}):(\d{2})\.(\d{3}) --> (\d+):(\d{2}):(\d{2})\.(\d{3})")


def parse_vtt(path: Path) -> list[dict]:
    cues, cur = [], None
    for line in path.read_text(encoding="utf-8").splitlines():
        m = TS.search(line)
        if m:
            g = list(map(int, m.groups()))
            cur = {"start": g[0] * 3600 + g[1] * 60 + g[2] + g[3] / 1000,
                   "end": g[4] * 3600 + g[5] * 60 + g[6] + g[7] / 1000, "text": ""}
            cues.append(cur)
        elif cur is not None and line.strip():
            text = re.sub(r"<[^>]+>", "", line).strip()
            cur["text"] = (cur["text"] + " " + text).strip()
        elif not line.strip():
            cur = None
    # drop exact duplicates (rolling captions)
    out = []
    for c in cues:
        if c["text"] and (not out or c["text"] != out[-1]["text"]):
            out.append(c)
    return out


def cut(audio: Path, start: float, end: float, dst: Path):
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-ss", f"{start:.3f}", "-to", f"{end:.3f}",
                    "-i", str(audio), "-ac", "1", "-ar", "16000", str(dst)], check=True)


def select_window(cues, start, length):
    sel = [c for c in cues if c["start"] >= start and c["end"] <= start + length]
    return sel[0]["start"], sel[-1]["end"], sel


def main():
    clips = {}
    for name, vid, sublang, lang, start, length in SOURCES:
        audio, vtt = download(vid, sublang)
        cues = parse_vtt(vtt)
        s, e, sel = select_window(cues, start, length)
        wav = OUT / f"{name}.wav"
        cut(audio, s, e, wav)
        rel = [{"start": c["start"] - s, "end": c["end"] - s, "text": c["text"], "lang": lang} for c in sel]
        (OUT / f"{name}.ref.txt").write_text("\n".join(c["text"] for c in rel), encoding="utf-8")
        (OUT / f"{name}.cues.json").write_text(json.dumps(rel, ensure_ascii=False, indent=1), encoding="utf-8")
        clips[name] = (audio, s, rel)
        print(f"{name}: {e - s:.0f}s, {len(sel)} cues")

    # Synthetic code-switching clip: alternate KO/EN chunks of varying length.
    plan = [("ko_coding", 0, 40), ("en_mit", 0, 25), ("ko_prof", 0, 60), ("en_mit", 60, 45),
            ("ko_coding", 120, 15), ("en_mit", 150, 60), ("ko_prof", 120, 30), ("en_mit", 240, 12),
            ("ko_coding", 240, 45), ("en_mit", 300, 30), ("ko_prof", 240, 20)]
    parts, cues_out, t = [], [], 0.0
    for i, (src, off, dur) in enumerate(plan):
        audio, s0, rel = clips[src]
        chunk = [c for c in rel if c["start"] >= off and c["end"] <= off + dur]
        if not chunk:
            continue
        cs, ce = chunk[0]["start"], chunk[-1]["end"]
        part = OUT / f"_mix_{i:02d}.wav"
        cut(audio, s0 + cs, s0 + ce, part)
        parts.append(part)
        for c in chunk:
            cues_out.append({"start": t + c["start"] - cs, "end": t + c["end"] - cs, "text": c["text"], "lang": c["lang"]})
        t += ce - cs
    lst = OUT / "_mix_list.txt"
    lst.write_text("\n".join(f"file '{p.as_posix()}'" for p in parts), encoding="utf-8")
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(lst),
                    "-c", "copy", str(OUT / "mix.wav")], check=True)
    for p in parts:
        p.unlink()
    lst.unlink()
    (OUT / "mix.ref.txt").write_text("\n".join(c["text"] for c in cues_out), encoding="utf-8")
    (OUT / "mix.cues.json").write_text(json.dumps(cues_out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"mix: {t:.0f}s, {len(cues_out)} cues")


if __name__ == "__main__":
    main()
