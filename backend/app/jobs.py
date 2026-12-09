"""Background job queue (one worker thread). Heavy work waits while a live recording is running,
so a recording never competes with a refine pass for the CPU."""
import logging
import re
import queue
import threading
import time
import uuid
from pathlib import Path
from typing import Callable

from . import db, settings_store, storage, stt

log = logging.getLogger("jobs")

_jobs: dict[str, dict] = {}
_session_job: dict[int, str] = {}
_q: queue.Queue[tuple[str, Callable]] = queue.Queue()
live_sessions: set[int] = set()   # maintained by live.py


def _new(kind: str, session_id: int) -> dict:
    job = {"id": uuid.uuid4().hex[:12], "kind": kind, "status": "queued", "progress": 0.0, "message": "대기 중"}
    _jobs[job["id"]] = job
    _session_job[session_id] = job["id"]
    return job


def get(job_id: str) -> dict | None:
    return _jobs.get(job_id)


def for_course(course_id: int) -> list[dict]:
    """Jobs of the course's sessions (any state)."""
    ids = {r["id"] for r in db.query("SELECT id FROM sessions WHERE course_id=?", (course_id,))}
    return [_jobs[jid] for sid, jid in _session_job.items() if sid in ids and jid in _jobs]


def for_session(session_id: int) -> dict | None:
    jid = _session_job.get(session_id)
    return _jobs.get(jid) if jid else None


def submit(kind: str, session_id: int, fn: Callable[[dict], None], heavy: bool = True) -> dict:
    job = _new(kind, session_id)

    def run():
        if heavy:
            while live_sessions:
                job["message"] = "녹음 중이라 대기 중"
                time.sleep(2)
        job["status"], job["message"] = "running", "처리 중"
        try:
            fn(job)
            job["status"], job["progress"], job["message"] = "done", 1.0, "완료"
        except Exception as e:  # surfaced to the UI
            log.exception("job %s failed", job["id"])
            job["status"], job["message"] = "error", str(e)
            if kind == "transcribe":
                db.execute("UPDATE sessions SET status='error' WHERE id=?", (session_id,))

    _q.put((job["id"], run))
    return job


def _worker():
    while True:
        _, run = _q.get()
        run()


threading.Thread(target=_worker, daemon=True).start()


# --------------------------------------------------------------------------- transcribe (refine)


def queue_refine(session_id: int) -> dict:
    def work(job):
        s = storage.session_row(session_id)
        d = Path(s["dir"])
        db.execute("UPDATE sessions SET status='transcribing' WHERE id=?", (session_id,))
        wav = d / "audio.wav"
        if not wav.exists():
            if storage.pcm_path(d).exists():
                storage.pcm_to_wav(d)
            else:
                raise RuntimeError("오디오 파일이 없습니다")
        audio = storage.load_wav(wav)
        duration = len(audio) / storage.SAMPLE_RATE
        job["message"] = "정밀 받아쓰기 중"

        def progress(p):
            job["progress"] = round(p * 0.95, 3)
            job["message"] = f"정밀 받아쓰기 중 {int(p * 100)}%"

        cuts = [m["at_ms"] for m in storage.slide_marks(session_id)]
        live = db.query("SELECT start_ms, end_ms, text FROM segments WHERE session_id=? AND source='live'", (session_id,))
        segs = stt.refine(audio, s["language"], prompt=s["glossary"], progress=progress, cut_ms=cuts,
                          expected=expected_letters(live) if live else None)
        with db.tx() as c:
            c.execute("DELETE FROM segments WHERE session_id=? AND source='refined'", (session_id,))
            for g in segs:
                c.execute("INSERT INTO segments(session_id,start_ms,end_ms,lang,text,source,speaker,excluded) "
                          "VALUES(?,?,?,?,?,'refined',?,?)",
                          (session_id, g["start_ms"], g["end_ms"], g["lang"], g["text"], g["speaker"],
                           "other_speaker" if g["speaker"] == "other" else None))
        (d / "transcript_raw.txt").write_text(storage.transcript_text(storage.with_slides(session_id, segs), True),
                                             encoding="utf-8")

        job["message"] = "오디오 정리 중"
        retention = settings_store.load()["audio_retention"]
        if retention != "none":
            storage.wav_to_opus(wav, d / "audio.opus")
        if retention == "delete_after_refine":
            (d / "audio.opus").unlink(missing_ok=True)
        wav.unlink(missing_ok=True)
        storage.pcm_path(d).unlink(missing_ok=True)
        db.execute("UPDATE sessions SET status='done', duration_s=? WHERE id=?", (duration, session_id))
        if not segs and not db.one("SELECT 1 FROM segments WHERE session_id=?", (session_id,)):
            storage.drop_session(session_id)  # nothing was said: keep no empty record

    return submit("transcribe", session_id, work)


def _letters(t: str) -> int:
    return len(re.sub(r"[\s\W_]+", "", t))


def expected_letters(live: list[dict]):
    """How many letters the live captions heard between two times (each line counted pro rata)."""
    def f(s_ms: int, e_ms: int) -> float:
        n = 0.0
        for l in live:
            ov = min(e_ms, l["end_ms"]) - max(s_ms, l["start_ms"])
            if ov > 0:
                n += _letters(l["text"]) * ov / max(1, l["end_ms"] - l["start_ms"])
        return n
    return f


def resume_pending():
    """Re-queue refine passes interrupted by a restart. Sessions still 'recording' are left alone:
    the browser reconnects and resumes them (or the user stops them from the UI)."""
    for s in db.query("SELECT id FROM sessions WHERE status IN ('recorded','transcribing')"):
        queue_refine(s["id"])
