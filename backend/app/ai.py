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
CHUNK_CHARS = 40000

SYSTEM = """당신은 대학 강의 녹취록을 정리하는 조교입니다.
녹취록은 음성 인식 결과라서 잘못 들은 단어, 띄어쓰기 오류, 문장부호 누락이 있을 수 있습니다.
각 줄은 `[시작 시각] [언어] 내용` 형식이고, 언어는 KO(한국어) 또는 EN(영어)입니다. 수업 중 언어가 바뀔 수 있습니다.

규칙:
- 설명, 요약, 정리는 모두 한국어로 씁니다.
- 전공 용어는 처음 나올 때 `한국어(English)`로 쓰고, 이후에는 한국어로 씁니다. 한국어 번역어가 어색하면 영어 그대로 둡니다.
- 수식, 코드, 고유명사, 고유한 영어 약어는 원문을 유지합니다.
- 녹취록과 강의자료에 없는 내용을 지어내지 않습니다. 불확실한 부분은 그렇다고 표시합니다.
- 근거가 되는 위치를 `[mm:ss]` 타임스탬프로 표시합니다.
- 결과는 Markdown 본문만 출력합니다. 앞뒤 인사말이나 설명은 쓰지 않습니다."""

TASKS = {
    "correction": """위 녹취록을 교정하세요.
- 문맥과 강의자료를 근거로 잘못 인식된 단어를 바로잡습니다.
- 의미 단위로 문단을 나누고, 각 문단 앞에 그 문단이 시작하는 타임스탬프를 `**[mm:ss]**`로 붙입니다.
- **원래 언어를 유지합니다. 번역하지 않습니다.** 영어로 말한 부분은 영어로 둡니다.
- 내용을 추가하거나 요약하지 않습니다. "어", "음" 같은 군더더기와 반복만 정리합니다.""",
    "translation": """위 녹취록에서 한국어가 아닌 부분을 한국어로 번역해 대조본을 만드세요.
- 문단 단위로 `**[mm:ss]**` 다음 줄에 원문을 `> ` 인용으로, 그 아래에 한국어 번역을 씁니다.
- 원래 한국어인 부분은 번역하지 않고 그대로 씁니다.
- 강의의 말투를 살린 자연스러운 한국어로 번역합니다.""",
    "summary": """위 강의를 한국어로 요약하세요. 형식:
## 한 줄 요약
## 강의 흐름
(주제가 바뀌는 지점마다 `### 소제목 [mm:ss]`과 3~6개의 요점)
## 핵심 키워드
(용어: 한 줄 설명)""",
    "key_points": """위 강의에서 중요한 부분을 추출해 한국어로 정리하세요. 형식:
## 핵심 개념
(개념마다 정의, 왜 중요한지, 출처 [mm:ss])
## 정의·공식·코드
## 교수님이 강조한 부분
(아래 '중요 표시 시점' 근처의 내용, 그리고 "중요하다", "시험에 나온다", "꼭 기억하라" 같은 발화를 찾아 인용과 함께 정리)
## 헷갈리기 쉬운 점""",
    "exam_prep": """위 강의로 시험 대비 자료를 한국어로 만드세요. 형식:
## 예상 문제
### 객관식 (5문항, 보기 4개)
### 단답형 (5문항)
### 서술형 (3문항)
## 정답과 해설
(문항마다 정답, 해설, 근거 [mm:ss])
- 교수님이 강조한 부분과 중요 표시 시점을 우선 출제합니다.
- 영어로 진행된 부분에서 낸 문제에는 원문 용어를 함께 씁니다.""",
}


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
    return segs or db.query("SELECT * FROM segments WHERE session_id=? AND source='live' ORDER BY start_ms",
                            (session_id,))


def _transcript_text(session_id: int, d: Path, prefer_corrected: bool) -> str:
    corrected = d / "transcript.md"
    if prefer_corrected and corrected.exists():
        return corrected.read_text(encoding="utf-8")
    return "\n".join(f"[{storage.fmt_ts(s['start_ms'])}] [{s['lang'].upper()}] {s['text']}"
                     for s in transcript_lines(session_id))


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


def _context(session: dict, transcript: str, d: Path, with_materials: bool = True) -> list[dict]:
    bms = db.query("SELECT at_ms, note FROM bookmarks WHERE session_id=? ORDER BY at_ms", (session["id"],))
    bm_text = ", ".join(f"[{storage.fmt_ts(b['at_ms'])}]{' ' + b['note'] if b['note'] else ''}" for b in bms) or "없음"
    header = (f"<강의 정보>\n과목: {session['course_name']}\n날짜: {session['date']}\n"
              f"주 언어: {'한국어' if session['language'] == 'ko' else '영어'}\n용어집: {session['glossary'] or '없음'}\n"
              f"중요 표시 시점: {bm_text}\n</강의 정보>\n\n<녹취록>\n{transcript}\n</녹취록>")
    blocks = _material_blocks(d) if with_materials else []
    blocks.append({"type": "text", "text": header, "cache_control": {"type": "ephemeral"}})
    return blocks


# --------------------------------------------------------------------------- tasks


def _save(session_id: int, d: Path, kind: str, model: str, text: str, inp: int, out: int, cost: float):
    if kind == "correction":
        path = d / "transcript.md"
    elif kind == "translation":
        path = d / "transcript_ko.md"
    else:
        (d / "notes").mkdir(exist_ok=True)
        path = d / "notes" / f"{kind}.md"
    path.write_text(text + "\n", encoding="utf-8")
    db.execute("DELETE FROM ai_outputs WHERE session_id=? AND kind=?", (session_id, kind))
    db.execute("INSERT INTO ai_outputs(session_id,kind,model,input_tokens,output_tokens,cost_usd,path,created_at) "
               "VALUES(?,?,?,?,?,?,?,?)", (session_id, kind, model, inp, out, cost, str(path),
                                         dt.datetime.now().isoformat(timespec="seconds")))


def _chunks(text: str) -> list[str]:
    if len(text) <= CHUNK_CHARS:
        return [text]
    out, cur = [], []
    size = 0
    for line in text.splitlines(keepends=True):
        if size + len(line) > CHUNK_CHARS and cur:
            out.append("".join(cur))
            cur, size = [], 0
        cur.append(line)
        size += len(line)
    if cur:
        out.append("".join(cur))
    return out


def run_task(session_id: int, kind: str):
    s = storage.session_row(session_id)
    d = Path(s["dir"])
    model = settings_store.load()["models"][kind]
    prefer_corrected = kind != "correction"
    transcript = _transcript_text(session_id, d, prefer_corrected)
    if not transcript.strip():
        raise AIError("받아쓴 내용이 없습니다.")

    if kind in ("correction", "translation"):
        # Long outputs: process in chunks (each chunk sees the materials but only its part of the transcript).
        parts, inp, out, cost = [], 0, 0, 0.0
        for chunk in _chunks(transcript):
            text, msg = _call(model, _context(s, chunk, d) + [{"type": "text", "text": TASKS[kind]}])
            parts.append(text)
            inp += msg.usage.input_tokens
            out += msg.usage.output_tokens
            cost += _cost(model, msg.usage)
        _save(session_id, d, kind, model, "\n\n".join(parts), inp, out, cost)
    else:
        text, msg = _call(model, _context(s, transcript, d) + [{"type": "text", "text": TASKS[kind]}])
        _save(session_id, d, kind, model, text, msg.usage.input_tokens, msg.usage.output_tokens, _cost(model, msg.usage))


def estimate(session_id: int, kinds: list[str]) -> dict:
    """Rough cost: counted input tokens + heuristic output tokens; later tasks read the cached prefix."""
    s = storage.session_row(session_id)
    d = Path(s["dir"])
    models = settings_store.load()["models"]
    transcript = _transcript_text(session_id, d, prefer_corrected=False)
    client = _client()
    usd, tin, tout = 0.0, 0, 0
    lines = transcript_lines(session_id)
    non_ko = sum(len(x["text"]) for x in lines if x["lang"] != "ko") / max(1, sum(len(x["text"]) for x in lines))
    for i, kind in enumerate(kinds):
        model = models[kind]
        count = client.messages.count_tokens(model=model, system=SYSTEM, messages=[
            {"role": "user", "content": _context(s, transcript, d) + [{"type": "text", "text": TASKS[kind]}]}]).input_tokens
        out = {"correction": int(count * 0.9), "translation": int(count * non_ko * 1.4) + 500,
               "summary": 3000, "key_points": 4000, "exam_prep": 6000}[kind]
        pin, pout, pcw, pcr = PRICES.get(model, PRICES["claude-opus-5-5"])
        cached = i > 0 and kind not in ("correction", "translation")
        usd += (count * (pcr if cached else pcw) + out * pout) / 1e6
        tin += count
        tout += out
    return {"usd": round(usd, 4), "input_tokens": tin, "output_tokens": tout}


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
