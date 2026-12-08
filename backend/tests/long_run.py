"""Long-lecture soak test: stream a long WAV at real time like the browser, turn a slide every
SLIDE_EVERY seconds, and report final-caption latency and server lag per 10-minute block.

Usage: python long_run.py <16 kHz mono wav> [primary ko|en] [base_url]
Prints one line per block; leaves the session stopped (the refine job then runs on the server).
"""
import asyncio
import json
import statistics
import sys
import time
import urllib.request

import soundfile as sf
import websockets

WAV = sys.argv[1]
PRIMARY = sys.argv[2] if len(sys.argv) > 2 else "ko"
BASE = sys.argv[3] if len(sys.argv) > 3 else "http://localhost:8282"
SLIDE_EVERY = 120
BLOCK = 600


def api(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={"content-type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())


async def main():
    courses = {c["name"]: c for c in api("GET", "/api/courses")}
    course = courses.get("E2E 테스트") or api("POST", "/api/courses", {"name": "E2E 테스트", "language": PRIMARY})
    sess = api("POST", "/api/sessions", {"course_id": course["id"], "date": time.strftime("%Y-%m-%d"),
                                         "language": PRIMARY, "source": "tab"})
    print("session", sess["id"], flush=True)
    audio, sr = sf.read(WAV, dtype="int16")
    assert sr == 16000
    lat: dict[int, list[float]] = {}
    lag: dict[int, list[int]] = {}
    slides = set()
    async with websockets.connect(BASE.replace("http", "ws") + f"/ws/sessions/{sess['id']}", max_size=None,
                                  ping_timeout=None) as ws:
        await ws.send(json.dumps({"type": "hello", "sample_rate": 16000, "resume_from_ms": 0}))
        print(json.loads(await ws.recv()), flush=True)
        t0 = time.monotonic()

        async def reader():
            async for m in ws:
                ev = json.loads(m)
                now = time.monotonic() - t0
                if ev["type"] == "final":
                    s = ev["segment"]
                    lat.setdefault(int(s["end_ms"] / 1000 // BLOCK), []).append(now - s["end_ms"] / 1000)
                    if s.get("slide"):
                        slides.add(s["slide"])
                elif ev["type"] == "status":
                    lag.setdefault(int(now // BLOCK), []).append(ev["stt_lag_ms"])

        rt = asyncio.create_task(reader())
        frame, page, next_report = 1600, 0, BLOCK
        for i in range(0, len(audio), frame):
            pos = i / 16000
            if pos >= page * SLIDE_EVERY:
                page += 1
                await ws.send(json.dumps({"type": "slide", "page": page, "label": f"7-{page}"}))
            await ws.send(audio[i:i + frame].astype("<i2").tobytes())
            # pace against the wall clock (sleep drift would otherwise add up over an hour)
            ahead = (i + frame) / 16000 - (time.monotonic() - t0)
            if ahead > 0:
                await asyncio.sleep(ahead)
            if pos >= next_report:
                b = int(pos // BLOCK) - 1
                xs, ls = lat.get(b, []), lag.get(b, [])
                if xs:
                    print(f"{(b + 1) * 10:3d}분: 확정 자막 {len(xs)}개, 지연 평균 {statistics.mean(xs):.1f}s / "
                          f"최대 {max(xs):.1f}s, 서버 밀림 최대 {max(ls, default=0) / 1000:.1f}s", flush=True)
                next_report += BLOCK
        await asyncio.sleep(15)
        rt.cancel()
    all_lat = [x for v in lat.values() for x in v]
    print(f"전체: 확정 자막 {len(all_lat)}개, 지연 평균 {statistics.mean(all_lat):.1f}s, "
          f"95% {sorted(all_lat)[int(len(all_lat) * 0.95)]:.1f}s, 최대 {max(all_lat):.1f}s, 슬라이드 {len(slides)}개 기록", flush=True)
    print("stop ->", api("POST", f"/api/sessions/{sess['id']}/stop")["status"], flush=True)


asyncio.run(main())
