"""Session folders, transcript files and audio conversion (ffmpeg)."""
import re
import shutil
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


def slide_marks(session_id: int) -> list[dict]:
    return db.query("SELECT at_ms, page, label FROM slide_marks WHERE session_id=? ORDER BY at_ms, id", (session_id,))


def slide_at(marks: list[dict], start_ms: int, end_ms: int) -> str | None:
    """Slide a segment belongs to: the last page turn at or shortly after its start
    (a turn in the first 1.5 s of a sentence usually means the student turned as it began)."""
    t = start_ms + min(1500, (end_ms - start_ms) // 2)
    label = None
    for m in marks:
        if m["at_ms"] > t:
            break
        label = m["label"]
    return label


def with_slides(session_id: int, segs: list[dict]) -> list[dict]:
    marks = slide_marks(session_id)
    for x in segs:
        x["slide"] = slide_at(marks, x["start_ms"], x["end_ms"]) if marks else None
    return segs


def transcript_text(segs: list[dict], include_hidden: bool = False) -> str:
    """Plain-text transcript, with a `[ 7-12 ]` line whenever the slide changes.
    Hidden lines (other voices, off-topic) are left out unless include_hidden; lines by another
    voice that were kept are marked `[다른 사람]`."""
    out, cur = [], object()
    for x in segs:
        hidden = x.get("excluded")
        if hidden and not include_hidden:
            continue
        if x.get("slide") != cur:
            cur = x.get("slide")
            if cur:
                out.append(f"\n[ {cur} ]")
        who = "[다른 사람] " if x.get("speaker") == "other" else ""
        mark = f"(숨김: {HIDDEN_LABELS.get(hidden, hidden)}) " if hidden else ""
        out.append(f"[{fmt_ts(x['start_ms'])}] [{x['lang'].upper()}] {mark}{who}{x['text']}")
    return "\n".join(out).strip() + "\n"


HIDDEN_LABELS = {"other_speaker": "다른 목소리", "off_topic": "수업과 무관", "manual": "직접 숨김"}


def append_live_line(d: Path, seg: dict):
    slide = f"[{seg['slide']}] " if seg.get("slide") else ""
    with open(d / "live.txt", "a", encoding="utf-8") as f:
        f.write(f"[{fmt_ts(seg['start_ms'])}] {slide}[{seg['lang'].upper()}] {seg['text']}\n")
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


# Sessions with nothing in them: the original was deleted before any notes were made, or the
# recording ended without a single transcribed line. They are removed rather than listed.
EMPTY_SESSIONS_SQL = (
    "SELECT id FROM sessions s WHERE NOT EXISTS (SELECT 1 FROM ai_outputs o WHERE o.session_id=s.id) AND ("
    "s.original_deleted=1 OR (s.status='done' AND NOT EXISTS (SELECT 1 FROM segments g WHERE g.session_id=s.id)))")


def drop_session(sid: int):
    """Remove a session completely: its rows and its folder (and the course folder if that is now empty)."""
    s = db.one("SELECT dir FROM sessions WHERE id=?", (sid,))
    if not s:
        return
    with db.tx() as c:
        for t in ("segments", "slide_marks", "bookmarks", "ai_outputs"):
            c.execute(f"DELETE FROM {t} WHERE session_id=?", (sid,))
        c.execute("DELETE FROM sessions WHERE id=?", (sid,))
    d = Path(s["dir"])
    shutil.rmtree(d, ignore_errors=True)
    try:
        d.parent.rmdir()  # only succeeds when no other session of the course is left in it
    except OSError:
        pass
