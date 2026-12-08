"""Session folders, transcript files and audio conversion (ffmpeg)."""
import re
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf

from . import db
from .config import DATA_DIR, FFMPEG, SAMPLE_RATE

_BAD = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


def safe_name(name: str) -> str:
    cleaned = _BAD.sub("_", name).strip().rstrip(".")
    return cleaned or "untitled"


def session_dir(course_name: str, date: str, seq: int) -> Path:
    folder = date if seq == 1 else f"{date}_{seq}"
    return DATA_DIR / safe_name(course_name) / folder


def fmt_ts(ms: int) -> str:
    s = ms // 1000
    return f"{s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60:02d}:{s % 60:02d}"


def append_live_line(d: Path, seg: dict):
    with open(d / "live.txt", "a", encoding="utf-8") as f:
        f.write(f"[{fmt_ts(seg['start_ms'])}] [{seg['lang'].upper()}] {seg['text']}\n")
        f.flush()


def write_transcript(d: Path, segs: list[dict], name: str):
    lines = [f"[{fmt_ts(s['start_ms'])}] [{s['lang'].upper()}] {s['text']}" for s in segs]
    (d / name).write_text("\n".join(lines) + "\n", encoding="utf-8")


def pcm_path(d: Path) -> Path:
    return d / "audio.pcm"


def pcm_to_wav(d: Path) -> Path:
    """Raw PCM16 (crash-safe recording format) -> WAV for processing."""
    raw = np.fromfile(pcm_path(d), dtype="<i2")
    wav = d / "audio.wav"
    sf.write(wav, raw, SAMPLE_RATE, subtype="PCM_16")
    return wav


def extract_audio(src: Path, dst_wav: Path):
    """Any audio/video file -> 16 kHz mono WAV."""
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", str(src), "-vn", "-ac", "1",
                    "-ar", str(SAMPLE_RATE), str(dst_wav)], check=True)


def wav_to_opus(wav: Path, dst: Path):
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", str(wav), "-c:a", "libopus", "-b:a", "32k",
                    str(dst)], check=True)


def load_wav(wav: Path) -> np.ndarray:
    audio, sr = sf.read(wav, dtype="float32")
    if audio.ndim > 1:
        audio = audio.mean(axis=1)
    assert sr == SAMPLE_RATE, sr
    return audio


def session_row(session_id: int) -> dict | None:
    return db.one("""SELECT s.*, c.name AS course_name, c.glossary AS glossary
                     FROM sessions s JOIN courses c ON c.id = s.course_id WHERE s.id = ?""", (session_id,))
