"""Speech-to-text: engine wrapper, language switching, live streaming transcriber, offline refine.

Language rule (DESIGN §2): each speech segment gets its own language, biased toward the session's
primary language. We switch away from the current language only when the other language's
probability exceeds SWITCH_THRESHOLD (STICKY_THRESHOLD once we're already away from the primary).
Segments shorter than MIN_LID_SECONDS keep the current language.
"""
import logging
import re
import queue
import threading
import time
from dataclasses import dataclass
from typing import Callable

import numpy as np
from faster_whisper import WhisperModel
from faster_whisper.audio import pad_or_trim
from faster_whisper.vad import VadOptions, get_speech_timestamps

from . import config

log = logging.getLogger("stt")
SR = config.SAMPLE_RATE

SWITCH_THRESHOLD = 0.8
STICKY_THRESHOLD = 0.6
MIN_LID_SECONDS = 1.0
SHORT_LID_SECONDS = 3.0
SHORT_SWITCH_THRESHOLD = 0.95


# Subtitle credits and broadcast tags Whisper learned from video subtitles. Nobody says these in a
# lecture, so a piece containing one is dropped whatever its length.
CREDITS_RE = re.compile(r"자막\s*(제공|by|:)|subtitles?\s+by|(MBC|KBS|SBS|YTN)\s*뉴스|구독과?\s*좋아요|"
                        r"시청\s*해\s*주셔서|amara\.org", re.IGNORECASE)


def _join(segs) -> str:
    """Join decoded pieces, dropping likely hallucinations: Whisper invents text such as "감사합니다"
    on near-silent audio; those pieces have a high no-speech probability and low confidence."""
    return " ".join(x.text.strip() for x in segs
                    if not (x.no_speech_prob > 0.6 and x.avg_logprob < -0.7) and not CREDITS_RE.search(x.text)).strip()


# Whisper's stock phrases on silence or noise (it learned them from video subtitles).
HALLUCINATIONS = {"감사합니다", "시청해주셔서 감사합니다", "시청해 주셔서 감사합니다", "구독과 좋아요 부탁드립니다",
                  "다음 영상에서 만나요", "다음 시간에 만나요", "MBC 뉴스", "thank you", "thanks for watching",
                  "thank you for watching", "you", "we'll see you next time", "see you next time", "bye", "bye-bye"}


def is_hallucination(text: str, dur_s: float) -> bool:
    """A short piece whose whole text is one of Whisper's stock phrases (video endings, thanks)."""
    norm = re.sub(r"[\s.!?~,]+", " ", text).strip().lower()
    return dur_s < 4.0 and norm in HALLUCINATIONS


class Engine:
    """Thread-safe wrapper around one faster-whisper model (shared by all sessions)."""

    _cache: dict[str, "Engine"] = {}
    _cache_lock = threading.Lock()

    def __init__(self, name: str):
        self.name = name
        self.model = WhisperModel(name, device=config.STT_DEVICE, compute_type=config.STT_COMPUTE_TYPE,
                                  cpu_threads=config.STT_THREADS, download_root=str(config.MODELS_DIR))
        self.lock = threading.Lock()

    @classmethod
    def get(cls, name: str) -> "Engine":
        with cls._cache_lock:
            if name not in cls._cache:
                log.info("loading STT model %s", name)
                cls._cache[name] = Engine(name)
            return cls._cache[name]

    def p_korean(self, audio: np.ndarray) -> float:
        """Probability that the audio is Korean, renormalised over {ko, en}."""
        with self.lock:
            _, _, probs = self.model.detect_language(audio)
        p = dict(probs)
        ko, en = p.get("ko", 0.0), p.get("en", 0.0)
        return ko / (ko + en) if ko + en > 0 else 0.5

    def transcribe_detect(self, audio: np.ndarray, decide: Callable[[float], str], beam_size: int = 5,
                          prompt: str | None = None) -> tuple[str, str]:
        """Language detection + transcription with ONE encoder pass (audio must be <= 30 s).

        `decide(p_korean)` picks the language (it applies the session's switching bias).
        faster-whisper would otherwise encode the audio twice: once to detect, once to decode.
        """
        if len(audio) > 30 * SR:
            lang = decide(self.p_korean(audio))
            return self.transcribe(audio, lang, beam_size, prompt), lang
        with self.lock:
            m = self.model
            feats = m.feature_extractor(audio)
            enc = m.encode(pad_or_trim(feats[:, : feats.shape[-1] - 1]))   # what transcribe() would encode
            probs = dict(m.model.detect_language(enc)[0])
            ko, en = probs.get("<|ko|>", 0.0), probs.get("<|en|>", 0.0)
            lang = decide(ko / (ko + en) if ko + en > 0 else 0.5)
            m.encode = lambda _f: enc   # instance attribute shadows the method for this one call
            try:
                segs, _ = m.transcribe(audio, language=lang, beam_size=beam_size, condition_on_previous_text=False,
                                       without_timestamps=True, initial_prompt=prompt or None, vad_filter=False)
                text = _join(segs)
            finally:
                del m.encode
            return text, lang

    def transcribe(self, audio: np.ndarray, lang: str, beam_size: int = 5, prompt: str | None = None) -> str:
        with self.lock:
            segs, _ = self.model.transcribe(audio, language=lang, beam_size=beam_size,
                                            condition_on_previous_text=False, without_timestamps=True,
                                            initial_prompt=prompt or None, vad_filter=False)
            return _join(segs)


class LangTracker:
    def __init__(self, primary: str):
        self.primary = primary
        self.current = primary

    def decide(self, p_ko: float, duration: float) -> str:
        if duration < MIN_LID_SECONDS:
            return self.current
        p_other = (1 - p_ko) if self.current == "ko" else p_ko
        need = STICKY_THRESHOLD if self.current != self.primary else SWITCH_THRESHOLD
        if duration < SHORT_LID_SECONDS and self.current == self.primary:
            need = SHORT_SWITCH_THRESHOLD  # a short, often quiet bit is a weak sign of a language change
        if p_other > need:
            self.current = "en" if self.current == "ko" else "ko"
        return self.current


def speech_spans(audio: np.ndarray, min_silence_ms: int = 500, max_speech_s: float = float("inf")) -> list[tuple[int, int]]:
    ts = get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=min_silence_ms, speech_pad_ms=200,
                                                 max_speech_duration_s=max_speech_s))
    return [(t["start"], t["end"]) for t in ts]


def quietest(audio: np.ndarray, at: int, radius_s: float = 0.75) -> int:
    """Sample index of the quietest 50 ms window within +-radius of `at` (a safe place to cut)."""
    win = int(0.05 * SR)
    lo, hi = max(0, at - int(radius_s * SR)), min(len(audio) - win, at + int(radius_s * SR))
    if hi <= lo:
        return at
    frames = np.lib.stride_tricks.sliding_window_view(audio[lo:hi + win], win)[::win // 2]
    return lo + int(np.argmin((frames ** 2).mean(axis=1))) * (win // 2) + win // 2


def split_at(spans: list[tuple[int, int]], cuts: list[int]) -> list[tuple[int, int]]:
    """Split spans so no span crosses a cut point."""
    out = []
    for s, e in spans:
        for c in cuts:
            if s < c < e:
                if c - s > int(0.3 * SR):
                    out.append((s, c))
                s = c
        if e - s > int(0.3 * SR):
            out.append((s, e))
    return out


def group_spans_bounded(spans, cuts: list[int], max_len_s=20.0, max_gap_s=1.0) -> list[tuple[int, int]]:
    """Like group_spans, but never merges across a cut point."""
    out, cur = [], None
    for s, e in spans:
        crosses = cur is not None and any(cur[1] <= c <= s for c in cuts)
        if cur and not crosses and (e - cur[0]) / SR <= max_len_s and (s - cur[1]) / SR < max_gap_s:
            cur[1] = e
        else:
            if cur:
                out.append(tuple(cur))
            cur = [s, e]
    if cur:
        out.append(tuple(cur))
    return out


def group_spans(spans, max_len_s=20.0, max_gap_s=1.0) -> list[tuple[int, int]]:
    out, cur = [], None
    for s, e in spans:
        if cur and (e - cur[0]) / SR <= max_len_s and (s - cur[1]) / SR < max_gap_s:
            cur[1] = e
        else:
            if cur:
                out.append(tuple(cur))
            cur = [s, e]
    if cur:
        out.append(tuple(cur))
    return out


# --------------------------------------------------------------------------- live


_FLUSH = object()


@dataclass
class LiveEvent:
    kind: str            # "partial" | "final"
    text: str
    lang: str
    start_ms: int
    end_ms: int


class LiveTranscriber:
    """Consumes 16 kHz float32 audio, emits partial and final segments via `emit` (called from its thread).

    A segment is finalised when speech is followed by FINAL_SILENCE seconds of silence, or when it
    grows past MAX_SEGMENT seconds (cut at the longest pause). Partials are greedy decodes of the
    pending speech, at most every PARTIAL_EVERY seconds, skipped when the transcriber is behind.
    Partials use the fast STT_LIVE_MODEL; finals (what is saved) use the accurate STT_LIVE_FINAL_MODEL.
    """

    FINAL_SILENCE = 0.6
    MAX_SEGMENT = 10.0
    PARTIAL_EVERY = config.STT_LIVE_PARTIAL_EVERY
    CHECK_EVERY = 0.5

    def __init__(self, primary: str, emit: Callable[[LiveEvent], None], prompt: str = "",
                 start_sample: int = 0, on_done: Callable[[], None] | None = None,
                 partial_every: float | None = None, final_beam: int | None = None):
        self.engine = Engine.get(config.STT_LIVE_MODEL)              # partials
        self.final_engine = Engine.get(config.STT_LIVE_FINAL_MODEL)  # finished sentences (saved)
        self.final_beam = final_beam or config.STT_LIVE_FINAL_BEAM
        if partial_every is not None:
            self.PARTIAL_EVERY = partial_every
        self.lang = LangTracker(primary)
        self.emit = emit
        self.on_done = on_done
        self.prompt = prompt
        self.q: queue.Queue = queue.Queue()
        self.buf = np.zeros(0, dtype=np.float32)
        self.buf_start = start_sample          # absolute sample index of buf[0]
        self.received = start_sample
        self.last_check = 0
        self.last_partial = 0.0
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    # called from the event loop
    def feed(self, pcm16: bytes):
        self.q.put(np.frombuffer(pcm16, dtype="<i2").astype(np.float32) / 32768.0)

    def flush(self, on_done: Callable[[], None] | None = None):
        """Finalise whatever speech is pending (pause, or the end of the recording).
        on_done runs on the worker thread once every earlier chunk has been transcribed."""
        self.q.put(_FLUSH if on_done is None else (_FLUSH, on_done))

    def close(self):
        """Non-blocking: queued audio is still transcribed, then on_done() runs on the worker thread."""
        self.q.put(None)

    @property
    def lag_ms(self) -> int:
        return int(self.q.qsize() * 100)

    def _run(self):
        while True:
            try:
                chunk = self.q.get(timeout=0.3)
            except queue.Empty:
                continue
            if chunk is _FLUSH or (isinstance(chunk, tuple) and chunk[0] is _FLUSH):
                try:
                    self._finalize_all()
                except Exception:
                    log.exception("live STT flush failed")
                if isinstance(chunk, tuple):
                    chunk[1]()
                continue
            if chunk is None:
                try:
                    self._finalize_all()
                except Exception:
                    log.exception("live STT final flush failed")
                if self.on_done:
                    self.on_done()
                return
            self.buf = np.concatenate([self.buf, chunk])
            self.received += len(chunk)
            if (self.received - self.last_check) / SR >= self.CHECK_EVERY:
                self.last_check = self.received
                try:
                    self._step()
                except Exception:  # never let a decode error stop the recording
                    log.exception("live STT step failed")

    def _step(self):
        spans = speech_spans(self.buf)
        dur = len(self.buf) / SR
        if not spans:
            if dur > 3.0:  # pure silence: keep only a short tail
                self._drop(len(self.buf) - int(0.5 * SR))
            return
        first_s, last_e = spans[0][0], spans[-1][1]
        silence_after = (len(self.buf) - last_e) / SR
        speech_len = (last_e - first_s) / SR
        if silence_after >= self.FINAL_SILENCE:
            self._finalize(first_s, last_e)
            self._drop(last_e)
        elif (len(self.buf) - first_s) / SR >= self.MAX_SEGMENT:
            cut = self._best_cut(spans)
            self._finalize(first_s, cut)
            self._drop(cut)
        elif (self.PARTIAL_EVERY > 0 and speech_len >= 1.0
              and time.monotonic() - self.last_partial >= self.PARTIAL_EVERY and self.q.qsize() < 3):
            self.last_partial = time.monotonic()
            audio = self.buf[first_s:]
            text = self.engine.transcribe(audio, self.lang.current, beam_size=1, prompt=self.prompt)
            if text:
                self.emit(LiveEvent("partial", text, self.lang.current, self._ms(first_s), self._ms(len(self.buf))))

    def _best_cut(self, spans) -> int:
        if len(spans) < 2:
            return spans[-1][1]
        gaps = [(spans[i + 1][0] - spans[i][1], spans[i][1]) for i in range(len(spans) - 1)]
        return max(gaps)[1]

    def _finalize(self, s: int, e: int):
        audio = self.buf[s:e]
        if len(audio) < int(0.3 * SR):
            return
        dur = len(audio) / SR
        text, lang = self.final_engine.transcribe_detect(audio, lambda p: self.lang.decide(p, dur),
                                                         beam_size=self.final_beam, prompt=self.prompt)
        if text and not is_hallucination(text, dur):
            self.emit(LiveEvent("final", text, lang, self._ms(s), self._ms(e)))

    def _finalize_all(self):
        spans = speech_spans(self.buf) if len(self.buf) else []
        for s, e in group_spans(spans, max_len_s=self.MAX_SEGMENT):
            self._finalize(s, e)
        self._drop(len(self.buf))

    def _drop(self, n: int):
        n = max(0, min(n, len(self.buf)))
        self.buf = self.buf[n:]
        self.buf_start += n

    def _ms(self, idx: int) -> int:
        return int((self.buf_start + idx) * 1000 / SR)


# --------------------------------------------------------------------------- offline refine


def _letters(t: str) -> int:
    return len(re.sub(r"[\s\W_]+", "", t or ""))


def refine(audio: np.ndarray, primary: str, prompt: str = "",
           progress: Callable[[float], None] | None = None, cut_ms: list[int] | None = None,
           detect_speakers: bool = True, expected: Callable[[int, int], float] | None = None) -> list[dict]:
    """High-accuracy pass over a whole recording. Returns segments with ms timestamps.

    Segments are at most ~25 s and never cross a slide turn (`cut_ms`) or a change of voice,
    so each one maps to exactly one slide and one speaker (lecturer / other).
    Cuts snap to the quietest point nearby so words are not split.
    """
    from . import speakers

    report = progress or (lambda _p: None)
    spans = speech_spans(audio, max_speech_s=25)
    others: list[tuple[int, int]] = []
    if detect_speakers:
        try:
            others = speakers.other_intervals(audio, spans, progress=lambda p: report(p * 0.15))
        except Exception:  # never lose the transcript because the voice check failed
            log.exception("speaker check failed; keeping every voice")
    edges = [x for iv in others for x in iv]
    cuts = sorted({quietest(audio, int(ms * SR / 1000)) for ms in (cut_ms or []) if 0 < ms * SR / 1000 < len(audio)}
                  | {quietest(audio, x, radius_s=0.5) for x in edges if 0 < x < len(audio)})
    groups = group_spans_bounded(split_at(spans, cuts), cuts, max_len_s=25)   # fewer, fuller 30 s windows

    engine = Engine.get(config.STT_REFINE_MODEL)
    tracker = LangTracker(primary)
    out = []
    for i, (s, e) in enumerate(groups):
        other = speakers.overlap_ratio(s, e, others) >= 0.5
        chunk = audio[s:e]
        dur = len(chunk) / SR
        if other:  # don't let a neighbour's voice flip the lecture's language tracking
            lang = "ko" if engine.p_korean(chunk) >= 0.5 else "en"
            text = engine.transcribe(chunk, lang, beam_size=5, prompt=prompt)
        else:
            text, lang = engine.transcribe_detect(chunk, lambda p: tracker.decide(p, dur), beam_size=5, prompt=prompt)
        # Whisper now and then skips most of a long, noisy chunk. If the live captions heard far more
        # here, transcribe the two halves separately and keep that if it recovers more.
        want = expected(int(s * 1000 / SR), int(e * 1000 / SR)) if expected and dur >= 8 else 0
        if want >= 30 and _letters(text) < 0.7 * want:
            mid = quietest(audio, (s + e) // 2, radius_s=1.5)
            parts = [engine.transcribe(audio[a:b], lang, beam_size=5, prompt=prompt) for a, b in ((s, mid), (mid, e))]
            retry = " ".join(t for t in parts if t)
            log.info("refine %d-%d ms: %d letters, live heard ~%d, halves gave %d", s * 1000 // SR, e * 1000 // SR,
                     _letters(text), want, _letters(retry))
            if _letters(retry) > _letters(text):
                text = retry
        if text and not is_hallucination(text, dur):
            out.append({"start_ms": int(s * 1000 / SR), "end_ms": int(e * 1000 / SR), "lang": lang, "text": text,
                        "speaker": "other" if other else "lecturer"})
        report(0.15 + 0.85 * (i + 1) / max(1, len(groups)))
    return out
