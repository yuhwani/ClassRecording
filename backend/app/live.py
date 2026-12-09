"""Live recording over WebSocket (protocol: docs/API.md).

Audio is appended to audio.pcm the moment it arrives (crash-safe), then fed to the transcriber.
A LiveSession outlives individual WebSocket connections, so a refreshed tab or a dropped
connection resumes the same recording.
"""
import asyncio
import json
import logging
import threading
from pathlib import Path

from fastapi import WebSocket, WebSocketDisconnect

from . import ai, db, jobs, storage
from .config import SAMPLE_RATE
from .stt import LiveEvent, LiveTranscriber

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
        self.transcriber = LiveTranscriber(session["language"], self._on_event, prompt=session["glossary"],
                                           start_sample=self.received_bytes // 2,
                                           on_done=lambda: jobs.live_sessions.discard(self.id))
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
                    live.transcriber.flush()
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
