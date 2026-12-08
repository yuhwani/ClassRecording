"""FastAPI app: REST + WebSocket (docs/API.md) and the built frontend."""
import datetime as dt
import logging
import shutil
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import ai, db, jobs, live, settings_store, storage
from .config import MATERIALS_DIR, STATIC_DIR

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
app = FastAPI(title="ClassRecording")

Lang = Literal["ko", "en"]
AiKind = Literal["correction", "translation", "summary", "key_points", "exam_prep"]
MATERIAL_EXT = {".pdf", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".txt", ".md", ".pptx", ".docx"}


@app.on_event("startup")
def _startup():
    # Load the live STT model in the background now, not when the first recording starts:
    # model loading holds the GIL and would stall WebSocket keepalives mid-connection.
    import threading
    from . import stt
    from .config import STT_LIVE_MODEL
    threading.Thread(target=stt.Engine.get, args=(STT_LIVE_MODEL,), daemon=True).start()
    jobs.resume_pending()


# --------------------------------------------------------------------------- courses


class CourseIn(BaseModel):
    name: str
    language: Lang = "ko"


class CoursePatch(BaseModel):
    name: str | None = None
    language: Lang | None = None
    glossary: str | None = None
    materials_subdir: str | None = None


@app.get("/api/courses")
def list_courses():
    return db.query("SELECT * FROM courses ORDER BY name")


@app.post("/api/courses")
def create_course(body: CourseIn):
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "과목 이름을 입력하세요")
    if db.one("SELECT id FROM courses WHERE name=?", (name,)):
        raise HTTPException(409, "같은 이름의 과목이 있습니다")
    cid = db.execute("INSERT INTO courses(name, language) VALUES(?,?)", (name, body.language))
    return db.one("SELECT * FROM courses WHERE id=?", (cid,))


@app.patch("/api/courses/{cid}")
def patch_course(cid: int, body: CoursePatch):
    fields = body.model_dump(exclude_unset=True)
    if "materials_subdir" in fields and fields["materials_subdir"]:
        _materials_folder(fields["materials_subdir"])  # validates
    for k, v in fields.items():
        db.execute(f"UPDATE courses SET {k}=? WHERE id=?", (v, cid))
    return db.one("SELECT * FROM courses WHERE id=?", (cid,))


def _materials_folder(subdir: str) -> Path:
    if not MATERIALS_DIR:
        raise HTTPException(400, "자료 폴더(MATERIALS_DIR)가 설정되지 않았습니다")
    p = (MATERIALS_DIR / subdir).resolve()
    if MATERIALS_DIR not in p.parents and p != MATERIALS_DIR:
        raise HTTPException(400, "자료 폴더 밖의 경로입니다")
    if not p.is_dir():
        raise HTTPException(404, "폴더가 없습니다")
    return p


@app.get("/api/materials-folders")
def materials_folders():
    if not MATERIALS_DIR or not MATERIALS_DIR.exists():
        return []
    return sorted(str(p.relative_to(MATERIALS_DIR)).replace("\\", "/")
                  for p in MATERIALS_DIR.rglob("*") if p.is_dir())


@app.get("/api/courses/{cid}/folder-materials")
def folder_materials(cid: int):
    c = db.one("SELECT * FROM courses WHERE id=?", (cid,))
    if not c or not c["materials_subdir"]:
        return []
    folder = _materials_folder(c["materials_subdir"])
    files = [f for f in folder.iterdir() if f.is_file() and f.suffix.lower() in MATERIAL_EXT]
    files.sort(key=lambda f: f.stat().st_mtime, reverse=True)
    return [{"name": f.name, "size": f.stat().st_size, "origin": "folder"} for f in files]


# --------------------------------------------------------------------------- sessions

SESSION_COLS = ("s.id, s.course_id, c.name AS course_name, s.date, s.seq, s.language, s.source, s.status, "
                "s.duration_s, s.started_at, s.dir")


def _summary(sid: int) -> dict:
    return db.one(f"SELECT {SESSION_COLS} FROM sessions s JOIN courses c ON c.id=s.course_id WHERE s.id=?", (sid,))


class SessionIn(BaseModel):
    course_id: int
    date: str
    language: Lang
    source: Literal["mic", "tab", "system", "upload"]


def _create_session(course_id: int, date: str, language: str, source: str, status: str) -> dict:
    c = db.one("SELECT * FROM courses WHERE id=?", (course_id,))
    if not c:
        raise HTTPException(404, "과목이 없습니다")
    try:
        dt.date.fromisoformat(date)
    except ValueError:
        raise HTTPException(400, "날짜 형식은 YYYY-MM-DD 입니다")
    seq = (db.one("SELECT MAX(seq) AS m FROM sessions WHERE course_id=? AND date=?", (course_id, date))["m"] or 0) + 1
    d = storage.session_dir(c["name"], date, seq)
    d.mkdir(parents=True, exist_ok=True)
    sid = db.execute("INSERT INTO sessions(course_id,date,seq,language,source,dir,status,started_at) "
                     "VALUES(?,?,?,?,?,?,?,datetime('now','localtime'))",
                     (course_id, date, seq, language, source, str(d), status))
    return _summary(sid)


@app.get("/api/sessions")
def list_sessions(course_id: int | None = None):
    where, args = ("WHERE s.course_id=?", (course_id,)) if course_id else ("", ())
    return db.query(f"SELECT {SESSION_COLS} FROM sessions s JOIN courses c ON c.id=s.course_id {where} "
                    "ORDER BY s.date DESC, s.seq DESC", args)


@app.post("/api/sessions")
def create_session(body: SessionIn):
    if body.source == "upload":
        raise HTTPException(400, "업로드는 /api/uploads를 사용하세요")
    return _create_session(body.course_id, body.date, body.language, body.source, "recording")


@app.get("/api/sessions/{sid}")
def session_detail(sid: int):
    s = _summary(sid)
    if not s:
        raise HTTPException(404, "수업이 없습니다")
    d = Path(s["dir"])
    s["segments"] = ai.transcript_lines(sid)
    s["bookmarks"] = db.query("SELECT id, at_ms, note FROM bookmarks WHERE session_id=? ORDER BY at_ms", (sid,))
    mdir = d / "materials"
    s["materials"] = ([{"name": f.name, "size": f.stat().st_size, "origin": "upload"} for f in sorted(mdir.iterdir())]
                      if mdir.exists() else [])
    outputs = {}
    for o in db.query("SELECT * FROM ai_outputs WHERE session_id=?", (sid,)):
        p = Path(o["path"])
        if p.exists():
            outputs[o["kind"]] = {"kind": o["kind"], "markdown": p.read_text(encoding="utf-8"), "model": o["model"],
                                  "created_at": o["created_at"], "cost_usd": o["cost_usd"]}
    s["outputs"] = outputs
    s["audio_available"] = (d / "audio.opus").exists()
    s["job"] = jobs.for_session(sid)
    return s


@app.post("/api/sessions/{sid}/stop")
async def stop_session(sid: int):
    s = _summary(sid)
    if not s:
        raise HTTPException(404, "수업이 없습니다")
    if s["status"] != "recording":
        raise HTTPException(409, "녹음 중인 수업이 아닙니다")
    await live.stop(sid)
    return _summary(sid)


class BookmarkIn(BaseModel):
    at_ms: int
    note: str = ""


@app.post("/api/sessions/{sid}/bookmarks")
def add_bookmark(sid: int, body: BookmarkIn):
    bid = db.execute("INSERT INTO bookmarks(session_id, at_ms, note) VALUES(?,?,?)", (sid, body.at_ms, body.note))
    return {"id": bid, "at_ms": body.at_ms, "note": body.note}


@app.post("/api/sessions/{sid}/materials")
def upload_materials(sid: int, files: list[UploadFile] = File(...)):
    s = _summary(sid)
    mdir = Path(s["dir"]) / "materials"
    mdir.mkdir(exist_ok=True)
    out = []
    for f in files:
        name = storage.safe_name(Path(f.filename or "file").name)
        if Path(name).suffix.lower() not in MATERIAL_EXT:
            raise HTTPException(400, f"지원하지 않는 형식입니다: {name}")
        with open(mdir / name, "wb") as dst:
            shutil.copyfileobj(f.file, dst)
        out.append({"name": name, "size": (mdir / name).stat().st_size, "origin": "upload"})
    return out


class LinkIn(BaseModel):
    names: list[str]


@app.post("/api/sessions/{sid}/materials/link")
def link_materials(sid: int, body: LinkIn):
    s = storage.session_row(sid)
    c = db.one("SELECT * FROM courses WHERE id=?", (s["course_id"],))
    if not c["materials_subdir"]:
        raise HTTPException(400, "과목에 자료 폴더가 연결되지 않았습니다")
    folder = _materials_folder(c["materials_subdir"])
    mdir = Path(s["dir"]) / "materials"
    mdir.mkdir(exist_ok=True)
    out = []
    for n in body.names:
        src = (folder / n).resolve()
        if src.parent != folder or not src.is_file():
            raise HTTPException(400, f"잘못된 파일: {n}")
        shutil.copy2(src, mdir / src.name)   # snapshot; the original folder is never modified
        out.append({"name": src.name, "size": src.stat().st_size, "origin": "folder"})
    return out


@app.get("/api/sessions/{sid}/audio")
def session_audio(sid: int):
    s = _summary(sid)
    p = Path(s["dir"]) / "audio.opus"
    if not p.exists():
        raise HTTPException(404, "오디오가 보관되어 있지 않습니다")
    return FileResponse(p, media_type="audio/ogg")


# --------------------------------------------------------------------------- AI (button-triggered only)


class KindsIn(BaseModel):
    kinds: list[AiKind]


ORDER = ["correction", "translation", "summary", "key_points", "exam_prep"]


@app.post("/api/sessions/{sid}/ai/estimate")
def ai_estimate(sid: int, body: KindsIn):
    try:
        return ai.estimate(sid, sorted(set(body.kinds), key=ORDER.index))
    except ai.AIError as e:
        raise HTTPException(400, str(e))


@app.post("/api/sessions/{sid}/ai")
def ai_run(sid: int, body: KindsIn):
    if not settings_store.get_api_key():
        raise HTTPException(400, "Claude API 키가 등록되지 않았습니다. 설정에서 등록하세요.")
    kinds = sorted(set(body.kinds), key=ORDER.index)
    labels = {"correction": "교정", "translation": "번역", "summary": "요약", "key_points": "핵심 정리", "exam_prep": "시험 대비"}

    def work(job):
        for i, k in enumerate(kinds):
            job["message"] = f"{labels[k]} 중 ({i + 1}/{len(kinds)})"
            job["progress"] = i / len(kinds)
            ai.run_task(sid, k)

    return jobs.submit(kinds[0] if len(kinds) == 1 else "all", sid, work, heavy=False)


@app.post("/api/segments/{seg_id}/translate")
def translate_segment(seg_id: int):
    try:
        ai.translate_segment(seg_id)
    except ai.AIError as e:
        raise HTTPException(400, str(e))
    return db.one("SELECT * FROM segments WHERE id=?", (seg_id,))


# --------------------------------------------------------------------------- uploads, jobs, settings

UPLOAD_EXT = {".mp4", ".mkv", ".webm", ".mov", ".avi", ".mp3", ".m4a", ".wav", ".ogg", ".flac", ".aac"}


@app.post("/api/uploads")
def upload(file: UploadFile = File(...), course_id: int = Form(...), date: str = Form(...), language: Lang = Form(...)):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in UPLOAD_EXT:
        raise HTTPException(400, f"지원하지 않는 형식입니다 ({ext or '확장자 없음'})")
    s = _create_session(course_id, date, language, "upload", "transcribing")
    d = Path(s["dir"])
    src = d / f"source{ext}"
    with open(src, "wb") as dst:
        shutil.copyfileobj(file.file, dst)

    try:
        storage.extract_audio(src, d / "audio.wav")
    except Exception:
        db.execute("UPDATE sessions SET status='error' WHERE id=?", (s["id"],))
        raise HTTPException(400, "오디오를 추출할 수 없는 파일입니다")
    jobs.queue_refine(s["id"])
    return _summary(s["id"])


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    j = jobs.get(job_id)
    if not j:
        raise HTTPException(404, "작업이 없습니다")
    return j


class SettingsIn(BaseModel):
    models: dict[str, str] | None = None
    audio_retention: Literal["delete_after_refine", "keep", "none"] | None = None
    anthropic_key: str | None = None


@app.get("/api/settings")
def get_settings():
    return settings_store.public()


@app.put("/api/settings")
def put_settings(body: SettingsIn):
    if body.anthropic_key:
        settings_store.set_api_key(body.anthropic_key)
    settings_store.save(body.model_dump(exclude_unset=True, exclude={"anthropic_key"}))
    return settings_store.public()


# --------------------------------------------------------------------------- websocket + static


@app.websocket("/ws/sessions/{sid}")
async def ws_session(ws: WebSocket, sid: int):
    await live.handle(ws, sid)


if STATIC_DIR.exists():
    app.mount("/assets", StaticFiles(directory=STATIC_DIR / "assets"), name="assets")

    @app.get("/{path:path}")
    def spa(path: str):
        f = STATIC_DIR / path
        if path and f.is_file() and STATIC_DIR in f.resolve().parents:
            return FileResponse(f)
        return FileResponse(STATIC_DIR / "index.html")
