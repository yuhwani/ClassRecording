"""End-to-end check of the live pipeline against a running backend.

Creates a course + session, streams a WAV over the WebSocket like the browser does
(PCM16 16 kHz, 100 ms frames, at `speed` x real time), prints partial/final events,
stops the session and waits for the refine job.

Usage: python e2e_live.py <wav> [primary ko|en] [speed] [base_url]
"""
import asyncio
import json
import sys
import time
import urllib.request

import numpy as np
import soundfile as sf
import websockets

WAV = sys.argv[1]
PRIMARY = sys.argv[2] if len(sys.argv) > 2 else "ko"
SPEED = float(sys.argv[3]) if len(sys.argv) > 3 else 4.0
BASE = sys.argv[4] if len(sys.argv) > 4 else "http://localhost:8282"


def api(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={"content-type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())


async def main():
    courses = {c["name"]: c for c in api("GET", "/api/courses")}
    course = courses.get("E2E 테스트") or api("POST", "/api/courses", {"name": "E2E 테스트", "language": PRIMARY})
    sess = api("POST", "/api/sessions", {"course_id": course["id"], "date": time.strftime("%Y-%m-%d"),
                                         "language": PRIMARY, "source": "mic"})
    print("session", sess["id"], sess["dir"])
    audio, sr = sf.read(WAV, dtype="int16")
    assert sr == 16000
    finals = []
    t_start = 0.0
    async with websockets.connect(BASE.replace("http", "ws") + f"/ws/sessions/{sess['id']}", max_size=None, ping_timeout=None) as ws:
        await ws.send(json.dumps({"type": "hello", "sample_rate": 16000, "resume_from_ms": 0}))
        print(json.loads(await ws.recv()))
        t_start = time.monotonic()  # measure latency from when streaming starts (after model load)

        async def reader():
            async for m in ws:
                ev = json.loads(m)
                el = time.monotonic() - t_start
                if ev["type"] == "final":
                    s = ev["segment"]
                    audio_t = s["end_ms"] / 1000 / SPEED  # when that audio was sent
                    finals.append(s)
                    print(f"  FINAL [{s['lang']}] {s['start_ms'] / 1000:6.1f}s (지연 {el - audio_t:4.1f}s) {s['text'][:70]}")
                elif ev["type"] == "partial":
                    print(f"  partial [{ev['lang']}] {ev['text'][:60]}")

        rt = asyncio.create_task(reader())
        frame = 1600
        for i in range(0, len(audio), frame):
            await ws.send(audio[i:i + frame].astype("<i2").tobytes())
            await asyncio.sleep(0.1 / SPEED)
        await asyncio.sleep(5)
        rt.cancel()
    print("stop ->", api("POST", f"/api/sessions/{sess['id']}/stop")["status"])
    while True:
        d = api("GET", f"/api/sessions/{sess['id']}")
        job = d["job"] or {}
        print(f"  job {job.get('status')} {job.get('message')}")
        if job.get("status") in ("done", "error"):
            break
        await asyncio.sleep(10)
    print(f"live finals: {len(finals)}, refined segments: {len(d['segments'])}, status: {d['status']}")


asyncio.run(main())
