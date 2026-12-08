"""Claude features. Called only when the user presses a button (DESIGN §6).

Prompt layout for caching: [system] + [materials + transcript (cache breakpoint)] + [task].
Every task for one session shares the same prefix, so the 2nd+ calls read it from cache.
"""
import base64
import datetime as dt
import logging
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

규칙:
- 설명, 요약, 정리는 모두 한국어로 씁니다. 영어 강의도 한국어로 정리합니다.
- 전공 용어는 처음 나올 때 `한국어(English)`로 쓰고, 이후에는 한국어로 씁니다. 한국어 번역어가 어색하면 영어 그대로 둡니다.
- 수식, 코드, 고유명사, 고유한 영어 약어는 원문을 유지합니다.
- 녹취록과 강의자료에 없는 내용을 지어내지 않습니다. 불확실한 부분은 그렇다고 표시합니다.
- 근거 위치는 `(슬라이드 7-12, 12:34)`처럼 슬라이드와 시각으로 표시합니다. 슬라이드가 없으면 시각만 씁니다.
- 결과는 Markdown 본문만 출력합니다. 앞뒤 인사말이나 설명은 쓰지 않습니다."""

TASKS = {
    "summary": """위 강의의 요약 노트를 한국어로 만드세요. 아래 세 제목을 그대로 쓰고, 다른 제목은 추가하지 않습니다.
## 오늘 수업한 내용
(수업 흐름을 순서대로 5~10개 항목으로. 항목마다 다룬 슬라이드 범위)
## 중요 키워드
(`**키워드**: 한 줄 설명 (슬라이드)` 형식으로 8~15개)
## 확실히 알아야 할 내용
(교수님이 강조한 부분, "중요하다", "시험에 나온다", "꼭 기억하라" 같은 발화, 중요 표시 시점 근처 내용을 우선.
번호 목록으로, 항목마다 왜 중요한지와 근거)""",
    "notes": """위 강의의 정리 노트를 한국어로 만드세요. 나중에 이 노트만 보고 공부할 수 있게 구체적으로 씁니다.
- 주제가 바뀔 때마다 `## 주제 이름 (슬라이드 7-3 ~ 7-8)` 제목을 붙입니다.
- 각 주제 아래에 개념 설명, 정의·공식·코드, 예시, 교수님이 덧붙인 설명(슬라이드에 없는 말)을 나눠 씁니다.
- 표, 목록, 굵은 글씨를 써서 보기 쉽게 정리합니다.
- 슬라이드만 있고 수업에서 다루지 않은 부분은 맨 끝 `## 수업에서 다루지 않은 슬라이드`에 페이지만 적습니다.""",
}
LABELS = {"summary": "요약 노트", "notes": "정리 노트"}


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
        raise AIError(f"Claude API 오류 ({e.status_code}): {e.message}")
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
    header = (f"<강의 정보>\n과목: {session['course_name']}\n날짜: {session['date']}\n"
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


def run_task(session_id: int, kind: str):
    s = storage.session_row(session_id)
    d = Path(s["dir"])
    model = settings_store.load()["models"][kind]
    transcript = storage.transcript_text(transcript_lines(session_id)) if not s["original_deleted"] else ""
    if not transcript.strip():
        raise AIError("받아쓴 내용이 없습니다.")
    # Same prefix (materials + transcript) for both tasks: the second call reads it from the prompt cache.
    text, msg = _call(model, _context(s, transcript, d) + [{"type": "text", "text": TASKS[kind]}])
    _save(session_id, d, kind, model, text, msg.usage.input_tokens, msg.usage.output_tokens, _cost(model, msg.usage))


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
        raise AIError(f"Claude API 오류 ({e.status_code}): {e.message}")
    text = _text_of(msg)
    db.execute("UPDATE segments SET text_ko=? WHERE id=?", (text, segment_id))
    return text
