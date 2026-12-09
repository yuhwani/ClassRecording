"""Claude features. Called only when the user presses a button (DESIGN §6).

Prompt layout for caching: [system] + [materials + transcript (cache breakpoint)] + [task].
Every task for one session shares the same prefix, so the 2nd+ calls read it from cache.
"""
import base64
import datetime as dt
import logging
import re
from pathlib import Path

import anthropic

from . import db, settings_store, storage

log = logging.getLogger("ai")

# $ per 1M tokens: input, output, cache write (5m), cache read
PRICES = {
    "claude-opus-5-5": (4.0, 20.0, 5.0, 0.20),
    "claude-sonnet-5-5": (2.0, 10.0, 2.5, 0.10),
    "claude-haiku-5-5": (0.10, 0.50, 0.125, 0.01),
}
FALLBACK_MODELS = {"claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2"}

SYSTEM = """당신은 대학 강의 녹취록을 정리하는 조교입니다.
녹취록은 음성 인식 결과라서 잘못 들은 단어, 띄어쓰기 오류, 문장부호 누락이 있을 수 있습니다.
각 줄은 `[시작 시각] [언어] 내용` 형식이고, 언어는 KO(한국어) 또는 EN(영어)입니다. 수업 중 언어가 바뀔 수 있습니다.

슬라이드 표시:
- `[ 7-12 ]` 같은 줄은 학생이 그 시점부터 강의자료의 해당 페이지를 보고 있었다는 뜻입니다.
  `7-12`의 뒷 숫자가 첨부된 PDF의 페이지 번호이고, 앞 숫자는 챕터 표시입니다.
- 학생이 페이지를 늦게 넘기거나 깜빡할 수 있습니다. 녹취 내용이 표시된 슬라이드와 맞지 않으면
  강의자료에서 실제로 설명 중인 슬라이드를 찾아 그 슬라이드를 근거로 씁니다. 맞는 슬라이드가 없으면 슬라이드 없이 씁니다.
- 슬라이드에 적힌 내용과 녹취록의 설명을 함께 써서, 음성 인식이 틀린 용어는 슬라이드 기준으로 바로잡습니다.

녹취록에 대해:
- 교수님이 아닌 목소리(학생끼리 하는 말)와 수업과 무관한 잡담은 이미 빠져 있습니다.
- `[다른 사람]`이 붙은 줄은 교수님이 아닌 사람의 말 중 수업과 관련 있어서 남긴 것입니다 (예: 학생 질문). 질문과 교수님 답변으로 활용합니다.
- 그래도 수업 내용, 시험, 과제와 상관없는 말이 남아 있으면 노트에 넣지 않습니다.

규칙:
- 설명, 요약, 정리는 모두 한국어로 씁니다. 영어 강의도 한국어로 정리합니다.
- 전공 용어는 처음 나올 때 `한국어(English)`로 쓰고, 이후에는 한국어로 씁니다. 한국어 번역어가 어색하면 영어 그대로 둡니다.
- 수식, 코드, 고유명사, 고유한 영어 약어는 원문을 유지합니다.
- 녹취록과 강의자료에 없는 내용을 지어내지 않습니다. 불확실한 부분은 그렇다고 표시합니다.
- 근거 위치는 `(슬라이드 7-12, 12:34)`처럼 슬라이드와 시각으로 표시합니다. 슬라이드가 없으면 시각만 씁니다.
- 결과는 Markdown 본문만 출력합니다. 앞뒤 인사말이나 설명은 쓰지 않습니다."""

LABELS = {"summary": "요약 노트", "notes": "정리 노트"}
_TEMPLATE_DIR = Path(__file__).parent / "templates"


def template(kind: str) -> str:
    """Note template. A copy in DATA_DIR/templates/<kind>.md overrides the built-in one."""
    from .config import DATA_DIR

    custom = DATA_DIR / "templates" / f"{kind}.md"
    return (custom if custom.exists() else _TEMPLATE_DIR / f"{kind}.md").read_text(encoding="utf-8")


_PURPOSE = {
    "summary": ("요약 노트는 '오늘 전체적으로 어떤 내용과 개념을 공부했고, 그중 교수님이 무엇을 강조하셨는지'를 "
                "한눈에 보는 노트입니다. 짧고 굵게 씁니다. 자세한 설명은 정리 노트의 몫입니다."),
    "notes": ("정리 노트는 '교수님의 수업 설명을 바탕으로 자세하게 정리한' 노트입니다. "
              "나중에 이 노트만 읽어도 수업을 다시 들은 것처럼 공부할 수 있게, 설명의 흐름과 이유까지 씁니다."),
}


def task_prompt(kind: str) -> str:
    return (f"위 강의로 {LABELS[kind]}를 한국어로 만드세요.\n{_PURPOSE[kind]}\n\n"
            "아래 템플릿의 제목과 구성을 그대로 따릅니다. `{…}` 안의 안내문은 실제 내용으로 바꾸고, 안내문 자체는 남기지 않습니다. "
            "표의 행, 번호 목록, 주제 절은 내용만큼 늘립니다. 해당 내용이 없는 절은 '없음'이라고 씁니다.\n\n"
            f"<템플릿>\n{template(kind)}</템플릿>")


class AIError(RuntimeError):
    pass


def _client() -> anthropic.Anthropic:
    key = settings_store.get_api_key()
    if not key:
        raise AIError("Claude API 키가 등록되지 않았습니다. 설정에서 등록하세요.")
    return anthropic.Anthropic(api_key=key)


def _cost(model: str, usage) -> float:
    pin, pout, pcw, pcr = PRICES.get(model, PRICES["claude-opus-5-5"])
    cw = getattr(usage, "cache_creation_input_tokens", 0) or 0
    cr = getattr(usage, "cache_read_input_tokens", 0) or 0
    return (usage.input_tokens * pin + usage.output_tokens * pout + cw * pcw + cr * pcr) / 1e6


def _extra(model: str) -> dict:
    if model in FALLBACK_MODELS:
        return {"betas": ["server-side-fallback-2026-07-01"], "fallbacks": "default"}
    return {"betas": []}


def _status_message(e: "anthropic.APIStatusError") -> str:
    """User-facing Korean message for an API error."""
    text = str(e.message)
    if "credit balance" in text:
        return "Claude API 크레딧이 부족합니다. Claude Console의 Billing에서 충전한 뒤 다시 누르세요."
    if e.status_code in (500, 529) or "overloaded" in text:
        return "Claude 서버가 혼잡합니다. 잠시 후 다시 누르세요."
    return f"Claude API 오류 ({e.status_code}): {text}"


def _text_of(msg) -> str:
    if msg.stop_reason == "refusal":
        raise AIError("Claude가 이 요청을 처리하지 않았습니다 (refusal).")
    if msg.stop_reason == "max_tokens":
        log.warning("output hit max_tokens")
    return "".join(b.text for b in msg.content if b.type == "text").strip()


def _call(model: str, content: list, max_tokens: int = 64000, effort: str = "medium"):
    try:
        with _client().beta.messages.stream(
            model=model, max_tokens=max_tokens, system=SYSTEM,
            output_config={"effort": effort},
            messages=[{"role": "user", "content": content}], **_extra(model),
        ) as stream:
            msg = stream.get_final_message()
    except anthropic.AuthenticationError:
        raise AIError("Claude API 키가 올바르지 않습니다.")
    except anthropic.RateLimitError:
        raise AIError("Claude API 사용 한도에 걸렸습니다. 잠시 후 다시 시도하세요.")
    except anthropic.APIConnectionError:
        raise AIError("인터넷 연결을 확인하세요.")
    except anthropic.APIStatusError as e:
        raise AIError(_status_message(e))
    return _text_of(msg), msg


# --------------------------------------------------------------------------- inputs


def transcript_lines(session_id: int) -> list[dict]:
    segs = db.query("SELECT * FROM segments WHERE session_id=? AND source='refined' ORDER BY start_ms", (session_id,))
    segs = segs or db.query("SELECT * FROM segments WHERE session_id=? AND source='live' ORDER BY start_ms",
                            (session_id,))
    return storage.with_slides(session_id, segs)


def _material_blocks(d: Path) -> list[dict]:
    blocks, total = [], 0
    mdir = d / "materials"
    if not mdir.exists():
        return blocks
    for f in sorted(mdir.iterdir()):
        data = f.read_bytes()
        total += len(data)
        if total > 25 * 1024 * 1024:
            log.warning("materials over 25MB, skipping %s", f.name)
            continue
        ext = f.suffix.lower()
        if ext == ".pdf":
            blocks.append({"type": "document", "title": f.name, "source": {
                "type": "base64", "media_type": "application/pdf", "data": base64.standard_b64encode(data).decode()}})
        elif ext in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
            mt = "image/jpeg" if ext in (".jpg", ".jpeg") else f"image/{ext[1:]}"
            blocks.append({"type": "image", "source": {
                "type": "base64", "media_type": mt, "data": base64.standard_b64encode(data).decode()}})
        elif ext in (".txt", ".md"):
            blocks.append({"type": "text", "text": f"<강의자료 파일=\"{f.name}\">\n{data.decode('utf-8', 'ignore')}\n</강의자료>"})
    return blocks


def _context(session: dict, transcript: str, d: Path) -> list[dict]:
    bms = db.query("SELECT at_ms, note FROM bookmarks WHERE session_id=? ORDER BY at_ms", (session["id"],))
    bm_text = ", ".join(f"[{storage.fmt_ts(b['at_ms'])}]{' ' + b['note'] if b['note'] else ''}" for b in bms) or "없음"
    # A lecture can switch decks (e.g. chapter 7 then 8): name every PDF it used with its slide prefix.
    mdir = d / "materials"
    pdfs = sorted((f for f in mdir.glob("*.pdf")), key=lambda f: f.stat().st_mtime) if mdir.exists() else []
    def prefix_of(name: str) -> str:
        if name == session.get("deck"):
            return session["deck_prefix"] or "없음"
        m = re.search(r"(\d+)", Path(name).stem)
        return m.group(1) if m else "없음"
    deck = ", ".join(f"{f.name} (슬라이드 표시 앞 번호: {prefix_of(f.name)})" for f in pdfs) or "없음"
    header = (f"<강의 정보>\n과목: {session['course_name']}\n날짜: {session['date']}\n강의자료: {deck}\n"
              f"주 언어: {'한국어' if session['language'] == 'ko' else '영어'}\n용어집: {session['glossary'] or '없음'}\n"
              f"중요 표시 시점: {bm_text}\n</강의 정보>\n\n<녹취록>\n{transcript}\n</녹취록>")
    blocks = _material_blocks(d)
    blocks.append({"type": "text", "text": header, "cache_control": {"type": "ephemeral"}})
    return blocks


# --------------------------------------------------------------------------- tasks


def _save(session_id: int, d: Path, kind: str, model: str, text: str, inp: int, out: int, cost: float):
    (d / "notes").mkdir(exist_ok=True)
    path = d / "notes" / f"{kind}.md"
    path.write_text(text + "\n", encoding="utf-8")
    db.execute("DELETE FROM ai_outputs WHERE session_id=? AND kind=?", (session_id, kind))
    db.execute("INSERT INTO ai_outputs(session_id,kind,model,input_tokens,output_tokens,cost_usd,path,created_at) "
               "VALUES(?,?,?,?,?,?,?,?)", (session_id, kind, model, inp, out, cost, str(path),
                                         dt.datetime.now().isoformat(timespec="seconds")))


def run_task(session_id: int, kind: str, progress=None):
    s = storage.session_row(session_id)
    d = Path(s["dir"])
    model = settings_store.load()["models"][kind]
    lines = transcript_lines(session_id) if not s["original_deleted"] else []
    transcript = storage.transcript_text(lines)
    if not transcript.strip():
        if lines:
            raise AIError(f"남은 문장이 없습니다: {len(lines)}문장이 모두 숨김 처리되었습니다 (다른 목소리·수업과 무관). "
                          "원본 탭의 '숨긴 문장 보기'에서 필요한 문장을 되살린 뒤 다시 누르세요.")
        raise AIError("받아쓴 내용이 없습니다.")
    # Same prefix (materials + transcript) for every call: later calls read it from the prompt cache.
    ctx = _context(s, transcript, d)
    parts = _note_parts(lines) if kind == "notes" else [(0, None)]
    texts, inp, out, cost = [], 0, 0, 0.0
    for i, (a, b) in enumerate(parts):
        if progress and len(parts) > 1:
            progress(f"구간 {i + 1}/{len(parts)}")
        prompt = task_prompt(kind)
        if len(parts) > 1:
            prompt += "\n\n" + _part_prompt(i, len(parts), a, b, "\n\n".join(texts))
        text, msg = _call(model, ctx + [{"type": "text", "text": prompt}])
        texts.append(text)
        inp, out, cost = inp + msg.usage.input_tokens, out + msg.usage.output_tokens, cost + _cost(model, msg.usage)
    _save(session_id, d, kind, model, "\n\n".join(texts), inp, out, cost)


# A long lecture's 정리 노트 would not fit in one response (10 min of lecture ≈ 7-12k output tokens),
# so lectures longer than SPLIT_OVER_MS are written in parts of about PART_MS, cut where the slide changes.
PART_MS = 30 * 60_000
SPLIT_OVER_MS = 40 * 60_000


def _note_parts(lines: list[dict]) -> list[tuple[int, int | None]]:
    """[(start_ms, end_ms or None)] of the transcript parts to write separately."""
    vis = [x for x in lines if not x.get("excluded")]
    if not vis or vis[-1]["end_ms"] < SPLIT_OVER_MS:
        return [(0, None)]
    total = vis[-1]["end_ms"]
    n = max(2, round(total / PART_MS))
    slide_starts = [x["start_ms"] for i, x in enumerate(vis) if i and x.get("slide") != vis[i - 1].get("slide")]
    cuts: list[int] = []
    for k in range(1, n):
        t = total * k / n
        near = [ms for ms in slide_starts if abs(ms - t) <= 5 * 60_000]
        c = min(near or [x["start_ms"] for x in vis], key=lambda ms: abs(ms - t))
        if (not cuts or c > cuts[-1]) and c > 0:
            cuts.append(c)
    bounds: list = [0, *cuts, None]
    return list(zip(bounds[:-1], bounds[1:]))


def _part_prompt(i: int, n: int, a: int, b: int | None, written: str) -> str:
    rng = f"[{storage.fmt_ts(a)}]부터 " + (f"[{storage.fmt_ts(b)}] 전까지" if b is not None else "끝까지")
    done = re.findall(r"^## (\d+)\. (.+)$", written, flags=re.M)
    lines = [f"녹취록이 길어서 정리 노트를 {n}번에 나눠 씁니다. 이번은 {i + 1}/{n}번째로, 녹취록의 {rng}만 정리합니다.",
             "이 구간에서 다룬 주제는 처음부터 끝까지 빠짐없이 씁니다. 언어가 바뀐 부분(영어 설명 등)도 수업 내용이면 포함합니다.",
             "다른 구간은 흐름을 이해하는 데만 참고하고, 그 내용은 쓰지 않습니다.",
             "여기서 쓴 결과는 다른 구간의 결과와 이어 붙여 하나의 노트가 됩니다."]
    if i == 0:
        lines.append("템플릿 맨 위의 제목 줄(`# 정리 노트 · …`)부터 씁니다.")
    else:
        lines.append(f"제목 줄 없이 `## {len(done) + 1}. …` 주제부터 시작합니다.")
        lines.append("앞 구간에서 이미 쓴 주제입니다. 같은 설명을 반복하지 말고, 이어지는 설명이면 이어서 씁니다:\n"
                     + "\n".join(f"- {num}. {title}" for num, title in done))
    if i == n - 1:
        lines.append("마지막 구간이므로 맨 끝에 `## 수업에서 다루지 않은 슬라이드` 절을 녹취록 전체를 기준으로 씁니다.")
    else:
        lines.append("`## 수업에서 다루지 않은 슬라이드` 절은 쓰지 않습니다 (마지막 구간에서 씁니다).")
    return "<이번 구간>\n" + "\n".join(lines) + "\n</이번 구간>"


CLASSIFY_PROMPT = """아래는 강의 녹취록입니다. 각 줄은 `#번호 [시각] (화자) 내용`입니다.
화자는 목소리로 자동 구분한 것입니다: (교수) = 강의하는 사람, (다른 사람) = 마이크 근처의 학생 등.

두 가지를 골라 주세요.
1. off_topic: (교수) 줄 중에서 수업 내용·시험·과제와 상관없는 줄.
   예: 개인적인 잡담, 수업과 무관한 농담이나 신변 이야기, 마이크·장비 점검, 출석 부르기, 쉬는 시간 안내.
   남길 것: 개념을 설명하려고 드는 예시나 비유, 시험·과제·성적·다음 수업 공지, 학생 질문에 대한 답변.
   애매하면 고르지 않습니다 (남깁니다).
2. relevant_other: (다른 사람) 줄 중에서 수업과 관련 있는 줄. 예: 교수님께 하는 질문, 수업 내용에 대한 대답.
   학생끼리 하는 잡담은 고르지 않습니다.

reason은 한국어로 짧게 씁니다 (예: "개인적인 잡담", "출석 확인")."""

CLASSIFY_SCHEMA = {
    "type": "object",
    "properties": {
        "off_topic": {"type": "array", "items": {
            "type": "object",
            "properties": {"id": {"type": "integer"}, "reason": {"type": "string"}},
            "required": ["id", "reason"], "additionalProperties": False}},
        "relevant_other": {"type": "array", "items": {"type": "integer"}},
    },
    "required": ["off_topic", "relevant_other"],
    "additionalProperties": False,
}


def classify_lines(session_id: int) -> dict:
    """First step of 구체화: hide lecturer lines unrelated to the class, keep other voices that matter
    (e.g. a student's question). Only touches lines not hidden by hand. Returns counts."""
    s = storage.session_row(session_id)
    segs = [x for x in transcript_lines(session_id) if x["source"] == "refined" and x["excluded"] != "manual"]
    if not segs:
        return {"off_topic": 0, "relevant_other": 0}
    model = settings_store.load()["models"]["summary"]
    lines = "\n".join(f"#{x['id']} [{storage.fmt_ts(x['start_ms'])}] ({'다른 사람' if x['speaker'] == 'other' else '교수'}) "
                      f"{x['text']}" for x in segs)
    content = [{"type": "text", "text": f"<과목>{s['course_name']}</과목>\n<녹취록>\n{lines}\n</녹취록>"},
               {"type": "text", "text": CLASSIFY_PROMPT}]
    try:
        with _client().beta.messages.stream(
            model=model, max_tokens=16000,
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": CLASSIFY_SCHEMA}},
            messages=[{"role": "user", "content": content}], **_extra(model),
        ) as stream:
            msg = stream.get_final_message()
    except anthropic.AuthenticationError:
        raise AIError("Claude API 키가 올바르지 않습니다.")
    except anthropic.APIConnectionError:
        raise AIError("인터넷 연결을 확인하세요.")
    except anthropic.APIStatusError as e:
        raise AIError(_status_message(e))
    import json

    result = json.loads(_text_of(msg))
    ids = {x["id"]: x for x in segs}
    off = [(o["id"], o["reason"][:60]) for o in result["off_topic"]
           if o["id"] in ids and ids[o["id"]]["speaker"] == "lecturer"]
    keep = [i for i in result["relevant_other"] if i in ids and ids[i]["speaker"] == "other"]
    with db.tx() as c:
        for i, reason in off:
            c.execute("UPDATE segments SET excluded='off_topic', excluded_note=? WHERE id=?", (reason, i))
        for i in keep:
            c.execute("UPDATE segments SET excluded=NULL, excluded_note='수업 관련 질문·대답이라 남김' WHERE id=?", (i,))
    log.info("classify session %s: off_topic %d, kept other %d, cost $%.4f", session_id, len(off), len(keep),
             _cost(model, msg.usage))
    return {"off_topic": len(off), "relevant_other": len(keep)}


def translate_segment(segment_id: int) -> str:
    seg = db.one("SELECT * FROM segments WHERE id=?", (segment_id,))
    if not seg:
        raise AIError("문장을 찾을 수 없습니다.")
    prev = db.query("SELECT text FROM segments WHERE session_id=? AND source=? AND start_ms<? ORDER BY start_ms DESC LIMIT 2",
                    (seg["session_id"], seg["source"], seg["start_ms"]))
    context = "\n".join(p["text"] for p in reversed(prev))
    model = settings_store.load()["models"]["live_translate"]
    prompt = (f"강의 중 나온 문장을 자연스러운 한국어로 번역하세요. 번역문만 출력합니다.\n"
              f"<앞 문맥>\n{context}\n</앞 문맥>\n<번역할 문장>\n{seg['text']}\n</번역할 문장>")
    try:
        msg = _client().beta.messages.create(model=model, max_tokens=2000, output_config={"effort": "low"},
                                             messages=[{"role": "user", "content": prompt}], **_extra(model))
    except anthropic.APIConnectionError:
        raise AIError("인터넷 연결을 확인하세요.")
    except anthropic.APIStatusError as e:
        raise AIError(_status_message(e))
    text = _text_of(msg)
    db.execute("UPDATE segments SET text_ko=? WHERE id=?", (text, segment_id))
    return text
