"""FastAPI app: REST + WebSocket (docs/API.md) and the built frontend."""
import datetime as dt
import logging
import mimetypes
import re
import shutil
import subprocess
from pathlib import Path
from typing import Literal
from urllib.parse import quote

from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import ai, db, jobs, live, settings_store, storage
from .config import MATERIALS_DIR, STATIC_DIR

mimetypes.add_type("text/javascript", ".mjs")  # pdf.js worker must be served as JavaScript
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
app = FastAPI(title="ClassRecording")

Lang = Literal["ko", "en"]
MATERIAL_EXT = {".pdf", ".ppt", ".pptx", ".odp"}  # lecture decks that can be loaded


@app.on_event("startup")
def _startup():
    # Load the live STT model in the background now, not when the first recording starts:
    # model loading holds the GIL and would stall WebSocket keepalives mid-connection.
    import threading
    from . import stt
    from .config import STT_LIVE_MODEL
    threading.Thread(target=stt.Engine.get, args=(STT_LIVE_MODEL,), daemon=True).start()
    jobs.resume_pending()
    # sessions whose original was deleted before any notes were made hold nothing: drop them
    for r in db.query("SELECT id FROM sessions WHERE original_deleted=1 AND id NOT IN (SELECT session_id FROM ai_outputs)"):
        _drop_session(r["id"])


def _drop_session(sid: int):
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
                "s.duration_s, s.started_at, s.dir, s.deck, s.deck_prefix, s.original_deleted, "
                # what the session holds, for the session list
                "(SELECT COUNT(*) FROM segments g WHERE g.session_id=s.id) AS segment_count, "
                "EXISTS(SELECT 1 FROM ai_outputs o WHERE o.session_id=s.id AND o.kind='summary') AS has_summary, "
                "EXISTS(SELECT 1 FROM ai_outputs o WHERE o.session_id=s.id AND o.kind='notes') AS has_notes")


def _summary(sid: int) -> dict:
    return db.one(f"SELECT {SESSION_COLS} FROM sessions s JOIN courses c ON c.id=s.course_id WHERE s.id=?", (sid,))


class SessionIn(BaseModel):
    course_id: int
    date: str
    language: Lang
    source: Literal["mic", "tab", "system"]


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
    return _create_session(body.course_id, body.date, body.language, body.source, "recording")


@app.get("/api/sessions/{sid}")
def session_detail(sid: int):
    s = _summary(sid)
    if not s:
        raise HTTPException(404, "수업이 없습니다")
    d = Path(s["dir"])
    s["segments"] = ai.transcript_lines(sid)
    s["slide_marks"] = storage.slide_marks(sid)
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
    s["elaborated"] = "summary" in outputs and "notes" in outputs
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


# --------------------------------------------------------------------------- lecture deck (PDF / PPT)

DECK_EXT = {".pdf", ".ppt", ".pptx", ".odp"}


def _deck_prefix(filename: str) -> str:
    """'Chapter 7 - Trees.pdf' -> '7'; used for slide labels like 7-12."""
    m = re.search(r"(\d+)", Path(filename).stem)
    return m.group(1) if m else ""


def _install_deck(sid: int, src: Path, prefix: str | None) -> dict:
    """src is already inside the session's materials/ folder. Converts PPT to PDF and records it."""
    if src.suffix.lower() != ".pdf":
        soffice = shutil.which("soffice") or shutil.which("libreoffice")
        if not soffice:
            raise HTTPException(400, "PPT 변환 도구가 없습니다. PDF로 저장해서 불러오세요.")
        try:
            subprocess.run([soffice, "--headless", "--convert-to", "pdf", "--outdir", str(src.parent), str(src)],
                           check=True, timeout=300, capture_output=True)
        except (subprocess.SubprocessError, OSError):
            raise HTTPException(400, "PPT를 PDF로 바꾸지 못했습니다. PDF로 저장해서 불러오세요.")
        pdf = src.with_suffix(".pdf")
        if not pdf.exists():
            raise HTTPException(400, "PPT를 PDF로 바꾸지 못했습니다. PDF로 저장해서 불러오세요.")
        src.unlink(missing_ok=True)  # keep only the PDF (the copy Claude and the viewer use)
        src = pdf
    prefix = _deck_prefix(src.name) if prefix is None else prefix.strip()[:10]
    db.execute("UPDATE sessions SET deck=?, deck_prefix=? WHERE id=?", (src.name, prefix, sid))
    return _summary(sid)


def _session_or_404(sid: int) -> dict:
    s = _summary(sid)
    if not s:
        raise HTTPException(404, "수업이 없습니다")
    return s


@app.post("/api/sessions/{sid}/deck")
def upload_deck(sid: int, file: UploadFile = File(...), prefix: str | None = Form(None)):
    s = _session_or_404(sid)
    name = storage.safe_name(Path(file.filename or "deck.pdf").name)
    if Path(name).suffix.lower() not in DECK_EXT:
        raise HTTPException(400, "PDF 또는 PPT 파일만 불러올 수 있습니다")
    mdir = Path(s["dir"]) / "materials"
    mdir.mkdir(exist_ok=True)
    with open(mdir / name, "wb") as dst:
        shutil.copyfileobj(file.file, dst)
    return _install_deck(sid, mdir / name, prefix)


class DeckLinkIn(BaseModel):
    name: str
    prefix: str | None = None


@app.post("/api/sessions/{sid}/deck/link")
def link_deck(sid: int, body: DeckLinkIn):
    """Use a file from the course's materials folder (copied; the original is never modified)."""
    s = storage.session_row(sid)
    c = db.one("SELECT * FROM courses WHERE id=?", (s["course_id"],))
    if not c["materials_subdir"]:
        raise HTTPException(400, "과목에 자료 폴더가 연결되지 않았습니다")
    folder = _materials_folder(c["materials_subdir"])
    src = (folder / body.name).resolve()
    if src.parent != folder or not src.is_file() or src.suffix.lower() not in DECK_EXT:
        raise HTTPException(400, f"잘못된 파일: {body.name}")
    mdir = Path(s["dir"]) / "materials"
    mdir.mkdir(exist_ok=True)
    shutil.copy2(src, mdir / src.name)
    return _install_deck(sid, mdir / src.name, body.prefix)


class DeckPrefixIn(BaseModel):
    prefix: str


@app.patch("/api/sessions/{sid}/deck")
def set_deck_prefix(sid: int, body: DeckPrefixIn):
    _session_or_404(sid)
    db.execute("UPDATE sessions SET deck_prefix=? WHERE id=?", (body.prefix.strip()[:10], sid))
    return _summary(sid)


@app.get("/api/sessions/{sid}/deck")
def get_deck(sid: int):
    s = _session_or_404(sid)
    if not s["deck"]:
        raise HTTPException(404, "불러온 강의자료가 없습니다")
    return FileResponse(Path(s["dir"]) / "materials" / s["deck"], media_type="application/pdf")


@app.get("/api/sessions/{sid}/audio")
def session_audio(sid: int):
    s = _summary(sid)
    p = Path(s["dir"]) / "audio.opus"
    if not p.exists():
        raise HTTPException(404, "오디오가 보관되어 있지 않습니다")
    return FileResponse(p, media_type="audio/ogg")


# --------------------------------------------------------------------------- 구체화, original, download


@app.post("/api/sessions/{sid}/elaborate")
def elaborate(sid: int):
    """Make the summary note and the detailed note with Claude (one click, once per session)."""
    s = _session_or_404(sid)
    if s["original_deleted"]:
        raise HTTPException(409, "원본이 삭제되어 구체화할 수 없습니다")
    if s["status"] in ("recording", "recorded", "transcribing"):
        raise HTTPException(409, "녹음과 받아쓰기가 끝난 뒤에 구체화할 수 있습니다")
    done = {o["kind"] for o in db.query("SELECT kind FROM ai_outputs WHERE session_id=?", (sid,))}
    if {"summary", "notes"} <= done:
        raise HTTPException(409, "이미 구체화했습니다")
    j = jobs.for_session(sid)
    if j and j["status"] in ("queued", "running"):
        raise HTTPException(409, "진행 중인 작업이 있습니다")
    if not settings_store.get_api_key():
        raise HTTPException(400, "Claude API 키가 등록되지 않았습니다. 설정에서 등록하세요.")
    kinds = [k for k in ("summary", "notes") if k not in done]

    def work(job):
        steps = len(kinds) + (1 if not done else 0)
        if not done:  # first run: hide off-topic lines before writing the notes
            job["message"] = f"수업과 무관한 내용 고르는 중 (1/{steps})"
            ai.classify_lines(sid)
        for i, k in enumerate(kinds):
            n = steps - len(kinds) + i + 1
            msg = f"{ai.LABELS[k]} 만드는 중 ({n}/{steps})"
            job["message"] = msg
            job["progress"] = (n - 1) / steps
            ai.run_task(sid, k, progress=lambda part, msg=msg: job.update(message=f"{msg} · {part}"))

    return jobs.submit("elaborate", sid, work, heavy=False)


@app.post("/api/sessions/{sid}/delete-original")
def delete_original(sid: int):
    """Delete the transcript and audio of a session. Notes made by 구체화 are kept; when there are
    none, nothing would be left, so the whole session is removed and {"removed": true} is returned."""
    s = _session_or_404(sid)
    if s["original_deleted"]:
        raise HTTPException(409, "이미 원본을 삭제했습니다")
    if s["status"] in ("recording", "recorded", "transcribing"):
        raise HTTPException(409, "녹음과 받아쓰기가 끝난 뒤에 삭제할 수 있습니다")
    j = jobs.for_session(sid)
    if j and j["status"] in ("queued", "running"):
        raise HTTPException(409, "진행 중인 작업이 끝난 뒤에 삭제하세요")
    if not db.one("SELECT 1 FROM ai_outputs WHERE session_id=?", (sid,)):
        _drop_session(sid)
        return {"removed": True}
    d = Path(s["dir"])
    with db.tx() as c:
        c.execute("DELETE FROM segments WHERE session_id=?", (sid,))
        c.execute("DELETE FROM slide_marks WHERE session_id=?", (sid,))
        c.execute("DELETE FROM bookmarks WHERE session_id=?", (sid,))
        c.execute("UPDATE sessions SET original_deleted=1 WHERE id=?", (sid,))
    for name in ("live.txt", "transcript_raw.txt", "audio.pcm", "audio.wav", "audio.opus"):
        (d / name).unlink(missing_ok=True)
    return _summary(sid)


@app.get("/api/sessions/{sid}/download/{kind}")
def download(sid: int, kind: Literal["original", "summary", "notes"]):
    s = _session_or_404(sid)
    title = f"{s['course_name']} {s['date']}" + (f" ({s['seq']})" if s["seq"] > 1 else "")
    if kind == "original":
        segs = ai.transcript_lines(sid)
        if not segs:
            raise HTTPException(404, "원본이 없습니다")
        hidden = sum(1 for x in segs if x.get("excluded"))
        note = f"(숨긴 문장 {hidden}개 제외: 다른 목소리, 수업과 무관한 내용)\n" if hidden else ""
        body = f"{title} 원본\n{note}\n" + storage.transcript_text(segs)
        label = "원본"
    else:
        o = db.one("SELECT path FROM ai_outputs WHERE session_id=? AND kind=?", (sid, kind))
        if not o or not Path(o["path"]).exists():
            raise HTTPException(404, "아직 만들어지지 않았습니다")
        body = Path(o["path"]).read_text(encoding="utf-8")
        label = ai.LABELS[kind]
    fname = storage.safe_name(f"{title} {label}.txt")
    return Response(body.encode("utf-8"), media_type="text/plain; charset=utf-8",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(fname)}"})


class SegmentPatch(BaseModel):
    hidden: bool


@app.patch("/api/segments/{seg_id}")
def patch_segment(seg_id: int, body: SegmentPatch):
    """Hide a line from the transcript and notes, or bring a hidden one back."""
    seg = db.one("SELECT * FROM segments WHERE id=?", (seg_id,))
    if not seg:
        raise HTTPException(404, "문장을 찾을 수 없습니다")
    if body.hidden:
        db.execute("UPDATE segments SET excluded='manual', excluded_note=NULL WHERE id=?", (seg_id,))
    else:
        db.execute("UPDATE segments SET excluded=NULL, excluded_note='직접 되살림' WHERE id=?", (seg_id,))
    return db.one("SELECT * FROM segments WHERE id=?", (seg_id,))


@app.get("/api/templates")
def templates():
    return {k: ai.template(k) for k in ("summary", "notes")}


@app.post("/api/segments/{seg_id}/translate")
def translate_segment(seg_id: int):
    try:
        ai.translate_segment(seg_id)
    except ai.AIError as e:
        raise HTTPException(400, str(e))
    return db.one("SELECT * FROM segments WHERE id=?", (seg_id,))


# --------------------------------------------------------------------------- jobs, settings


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
