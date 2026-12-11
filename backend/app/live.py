"""Live recording over WebSocket (protocol: docs/API.md).

Audio is appended to audio.pcm the moment it arrives (crash-safe), then fed to the transcriber.
A LiveSession outlives individual WebSocket connections, so a refreshed tab or a dropped
connection resumes the same recording.
"""
import asyncio
import json
import logging
import queue
import re
import threading
import time
from pathlib import Path

import numpy as np

from fastapi import WebSocket, WebSocketDisconnect

from . import ai, config, db, jobs, settings_store, storage
from .config import SAMPLE_RATE
from .stt import Engine, LangTracker, LiveEvent, LiveTranscriber, is_hallucination

# Laptop load during a live lecture (settings "live_load"). Measured on a 4-minute Korean lecture:
# normal ~4.1 cores, balanced ~2.8, low ~2.0; the saved text is equally accurate in all three.
# "normal" keeps the env/config values; the others override grey-text interval and final beam.
LIVE_LOAD = {
    "normal": {},
    "balanced": {"partial_every": 4.0},
    "low": {"partial_every": 0.0, "final_beam": 1},
}

log = logging.getLogger("live")
_sessions: dict[int, "LiveSession"] = {}


class LiveSession:
    def __init__(self, session: dict, loop: asyncio.AbstractEventLoop):
        self.id = session["id"]
        self.dir = Path(session["dir"])
        self.loop = loop
        self.pcm_file = open(storage.pcm_path(self.dir), "ab")
        self.received_bytes = self.pcm_file.tell()
        self.ws: WebSocket | None = None
        self.live_translate = False
        self.closed = False
        self.marks = storage.slide_marks(self.id)
        self.reviewer = Reviewer(self, session["language"], session["glossary"]) if config.STT_LIVE_REVIEW else None

        def transcriber_done():  # every sentence is out: stop the reviewer, then let the final pass start
            if self.reviewer:
                self.reviewer.close()
            jobs.live_sessions.discard(self.id)

        # The load setting is about a laptop's fans; on a GPU the accurate config values always apply.
        load = {} if config.GPU else LIVE_LOAD.get(settings_store.load().get("live_load"), {})
        self.transcriber = LiveTranscriber(session["language"], self._on_event, prompt=session["glossary"],
                                           start_sample=self.received_bytes // 2, on_done=transcriber_done, **load)
        jobs.live_sessions.add(self.id)

    @property
    def received_ms(self) -> int:
        return self.received_bytes // 2 * 1000 // SAMPLE_RATE

    def write_audio(self, data: bytes):
        if self.closed:  # stopped while the socket was still sending
            return
        if len(data) % 2:
            data = data[:-1]
        self.pcm_file.write(data)
        self.pcm_file.flush()
        self.received_bytes += len(data)
        self.transcriber.feed(data)

    def set_slide(self, page: int, label: str):
        """The student turned to `page`. Recorded at the current audio position."""
        label = str(label)[:40]
        at = self.received_ms
        db.execute("INSERT INTO slide_marks(session_id, at_ms, page, label) VALUES(?,?,?,?)", (self.id, at, int(page), label))
        self.marks = self.marks + [{"at_ms": at, "page": int(page), "label": label}]

    # --- events from the transcriber thread
    def _on_event(self, ev: LiveEvent):
        if ev.kind == "partial":
            self._send({"type": "partial", "text": ev.text, "lang": ev.lang, "start_ms": ev.start_ms})
            return
        seg_id = db.execute("INSERT INTO segments(session_id,start_ms,end_ms,lang,text,source) VALUES(?,?,?,?,?,'live')",
                            (self.id, ev.start_ms, ev.end_ms, ev.lang, ev.text))
        seg = {"id": seg_id, "start_ms": ev.start_ms, "end_ms": ev.end_ms, "lang": ev.lang, "text": ev.text,
               "text_ko": None, "source": "live",
               "slide": storage.slide_at(self.marks, ev.start_ms, ev.end_ms)}
        storage.append_live_line(self.dir, seg)
        self._send({"type": "final", "segment": seg})
        if self.live_translate and ev.lang != "ko":
            threading.Thread(target=self._translate, args=(seg_id,), daemon=True).start()
        if self.reviewer:
            self.reviewer.add(seg)

    def _translate(self, seg_id: int):
        try:
            text = ai.translate_segment(seg_id)
            self._send({"type": "translation", "segment_id": seg_id, "text_ko": text})
        except ai.AIError as e:
            self._send({"type": "error", "code": "translate_unavailable", "message": str(e)})

    def _send(self, msg: dict):
        ws = self.ws
        if ws is None:
            return

        async def go():
            try:
                await ws.send_json(msg)
            except Exception:
                pass

        asyncio.run_coroutine_threadsafe(go(), self.loop)

    def close(self):
        # The transcriber keeps draining its queue (finals still go to the DB and live.txt);
        # it removes itself from jobs.live_sessions when done, which lets the refine job start.
        self.closed = True
        self.pcm_file.close()
        self.transcriber.close()


def _letters(t: str) -> str:
    return re.sub(r"[\s\W_]+", "", t)


class Reviewer:
    """Second look at the live captions, a little behind them.

    Finished sentences are collected into windows of up to STT_LIVE_REVIEW_WINDOW_MS (never across a
    slide turn); each window's audio is transcribed again the way the final transcript is (one longer
    chunk, beam 5, course glossary) and replaces those lines in the DB and on screen.
    Runs on its own thread and yields to the live captions when they fall behind.
    """

    def __init__(self, live: "LiveSession", primary: str, glossary: str):
        self.live = live
        self.glossary = glossary
        self.lang = LangTracker(primary)
        self.window = config.STT_LIVE_REVIEW_WINDOW_MS
        self.q: queue.Queue = queue.Queue()
        self.closed = False
        self.write_lock = threading.Lock()
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    def add(self, seg: dict):
        self.q.put(seg)

    def flush(self):
        self.q.put("flush")

    def close(self):
        """Recording over: pending lines are left to the final pass, which redoes everything."""
        with self.write_lock:
            self.closed = True
        self.q.put(None)

    def _run(self):
        pending: list[dict] = []
        while True:
            item = self.q.get()
            if item is None:
                return
            if item == "flush":
                self._review(pending, urgent=True)
                pending = []
                continue
            if pending and (item["end_ms"] - pending[0]["start_ms"] > self.window or item["slide"] != pending[0]["slide"]):
                self._review(pending)
                pending = []
            pending.append(item)

    def _review(self, group: list[dict], urgent: bool = False):
        if not group or self.closed:
            return
        try:
            if not urgent:  # let the live captions keep up first
                t = time.monotonic()
                while self.live.transcriber.lag_ms > 2000 and time.monotonic() - t < 30 and not self.closed:
                    time.sleep(0.3)
            s_ms, e_ms = group[0]["start_ms"], group[-1]["end_ms"]
            a = max(0, s_ms - 150) * SAMPLE_RATE // 1000
            b = (e_ms + 150) * SAMPLE_RATE // 1000
            with open(storage.pcm_path(self.live.dir), "rb") as f:
                f.seek(a * 2)
                pcm = f.read((b - a) * 2)
            audio = np.frombuffer(pcm[: len(pcm) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0
            dur = len(audio) / SAMPLE_RATE
            if dur < 0.5:
                return
            # Only the course glossary: carrying the previous text over spread its mistakes in the tests.
            prompt = self.glossary or None
            engine = Engine.get(config.STT_REFINE_MODEL)
            text, lang = engine.transcribe_detect(audio, lambda p: self.lang.decide(p, dur), beam_size=5, prompt=prompt)
            if not text or is_hallucination(text, dur):
                return
            before = " ".join(g["text"] for g in group)
            if text == before:
                return
            # Whisper sometimes skips part of a long noisy window: never trade lines for a shorter guess.
            if len(_letters(text)) < 0.7 * len(_letters(before)):
                log.info("review of %d-%d ms kept the live text (%d -> %d letters)", s_ms, e_ms,
                         len(_letters(before)), len(_letters(text)))
                return
            with self.write_lock:
                if self.closed:  # the final pass owns the segments now
                    return
                ids = [g["id"] for g in group]
                with db.tx() as c:
                    c.execute(f"DELETE FROM segments WHERE id IN ({','.join('?' * len(ids))}) AND source='live'", ids)
                    seg_id = c.execute("INSERT INTO segments(session_id,start_ms,end_ms,lang,text,source) VALUES(?,?,?,?,?,'live')",
                                       (self.live.id, s_ms, e_ms, lang, text)).lastrowid
            seg = {"id": seg_id, "start_ms": s_ms, "end_ms": e_ms, "lang": lang, "text": text, "text_ko": None,
                   "source": "live", "slide": group[0]["slide"], "reviewed": True}
            self.live._send({"type": "revise", "remove": ids, "segment": seg})
            if self.live.live_translate and lang != "ko":
                threading.Thread(target=self.live._translate, args=(seg_id,), daemon=True).start()
        except Exception:  # the live captions stay as they were
            log.exception("live review failed")


async def handle(ws: WebSocket, session_id: int):
    session = storage.session_row(session_id)
    if not session or session["status"] != "recording":
        await ws.close(code=4404, reason="not recording")
        return
    await ws.accept()
    live = _sessions.get(session_id)
    if live is None:
        live = await asyncio.to_thread(LiveSession, session, asyncio.get_running_loop())
        _sessions[session_id] = live
    live.ws = ws
    status_task = asyncio.create_task(_status_loop(ws, live))
    try:
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("bytes") is not None:
                live.write_audio(msg["bytes"])
            elif msg.get("text"):
                data = json.loads(msg["text"])
                if data.get("type") == "hello":
                    await ws.send_json({"type": "ready", "received_ms": live.received_ms})
                elif data.get("type") == "live_translate":
                    live.live_translate = bool(data.get("enabled"))
                elif data.get("type") == "slide":
                    live.set_slide(data.get("page", 0), data.get("label", ""))
                elif data.get("type") == "pause":
                    live.transcriber.flush(live.reviewer.flush if live.reviewer else None)
                elif data.get("type") == "finish":
                    # Stop pressed: transcribe the audio still queued, then tell the client the last
                    # sentence is out so it can end the session without losing it on screen.
                    live.transcriber.flush(lambda: live._send({"type": "finished"}))
    except WebSocketDisconnect:
        pass
    finally:
        status_task.cancel()
        if live.ws is ws:
            live.ws = None


async def _status_loop(ws: WebSocket, live: LiveSession):
    while True:
        await asyncio.sleep(2)
        try:
            await ws.send_json({"type": "status", "received_ms": live.received_ms, "stt_lag_ms": live.transcriber.lag_ms})
        except Exception:
            return


async def stop(session_id: int):
    live = _sessions.pop(session_id, None)
    if live:
        await asyncio.to_thread(live.close)
        duration = live.received_bytes / 2 / SAMPLE_RATE
    else:
        p = storage.pcm_path(Path(storage.session_row(session_id)["dir"]))
        duration = p.stat().st_size / 2 / SAMPLE_RATE if p.exists() else 0
    db.execute("UPDATE sessions SET status='recorded', ended_at=datetime('now','localtime'), duration_s=? WHERE id=?",
               (duration, session_id))
    jobs.queue_refine(session_id)
