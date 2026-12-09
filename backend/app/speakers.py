"""Who is speaking: the lecturer or someone else (the student and friends next to the mic).

Runs after the class (in the refine pass), fully offline:
1. A speaker-embedding model (CAM++, 28 MB ONNX via sherpa-onnx) turns every 2 s of speech into a voice vector.
2. The lecturer is the voice that talks the most: start from the average vector and refine it with the
   windows closest to it (the lecturer dominates a lecture recording).
3. Windows far from the lecturer's voice are "other". Isolated windows are smoothed away and only
   runs of at least MIN_OTHER_S count, so a cough or one-word answer doesn't split the lecture.

Nothing is deleted: segments from other voices are hidden in the transcript and left out of the notes,
and can be shown or restored in the UI.
"""
import logging
import threading
import urllib.request
from pathlib import Path

import numpy as np

from . import config

log = logging.getLogger("speakers")
SR = config.SAMPLE_RATE

MODEL_URL = ("https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/"
             "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx")
WIN_S, HOP_S = 2.0, 1.5
MIN_WIN_S = 0.8
MIN_OTHER_S = 2.5

_ext = None
_lock = threading.Lock()


def _extractor():
    global _ext
    with _lock:
        if _ext is None:
            import sherpa_onnx

            path = config.MODELS_DIR / "speaker" / "campplus.onnx"
            if not path.exists():
                log.info("downloading speaker model")
                path.parent.mkdir(parents=True, exist_ok=True)
                tmp = path.with_suffix(".part")
                urllib.request.urlretrieve(MODEL_URL, tmp)
                tmp.rename(path)
            _ext = sherpa_onnx.SpeakerEmbeddingExtractor(sherpa_onnx.SpeakerEmbeddingExtractorConfig(
                model=str(path), num_threads=config.STT_THREADS))
        return _ext


def _windows(spans: list[tuple[int, int]]) -> list[tuple[int, int]]:
    out = []
    for s, e in spans:
        p = s
        while p < e:
            q = min(e, p + int(WIN_S * SR))
            if q - p >= int(MIN_WIN_S * SR):
                out.append((p, q))
            if q == e:
                break
            p += int(HOP_S * SR)
    return out


def other_intervals(audio: np.ndarray, spans: list[tuple[int, int]],
                    progress=None) -> list[tuple[int, int]]:
    """Sample intervals spoken by someone other than the lecturer. Empty if undecidable."""
    wins = _windows(spans)
    if len(wins) < 20:          # too little speech to tell voices apart reliably
        return []
    ext = _extractor()
    emb = []
    for i, (s, e) in enumerate(wins):
        st = ext.create_stream()
        st.accept_waveform(SR, audio[s:e])
        st.input_finished()
        emb.append(ext.compute(st))
        if progress and i % 50 == 0:
            progress(i / len(wins))
    E = np.asarray(emb, dtype=np.float32)
    E /= np.linalg.norm(E, axis=1, keepdims=True) + 1e-9

    c = E.mean(0)
    for _ in range(3):
        c /= np.linalg.norm(c)
        sims = E @ c
        c = E[sims >= np.median(sims)].mean(0)
    c /= np.linalg.norm(c)
    sims = E @ c

    # Threshold relative to how consistent the lecturer's voice is in this recording
    # (a distant, echoing classroom mic gives lower self-similarity than a clean video).
    thr = float(np.clip(np.median(sims) - 0.35, 0.25, 0.45))
    other = sims < thr
    # smooth: a window's label is the majority of itself and its neighbours (in time order)
    sm = other.copy()
    for i in range(1, len(other) - 1):
        sm[i] = (int(other[i - 1]) + int(other[i]) + int(other[i + 1])) >= 2
    log.info("speaker check: %d windows, threshold %.2f, other %.1f%%", len(wins), thr, 100 * sm.mean())

    # merge consecutive "other" windows into intervals; keep runs long enough to matter
    out: list[list[int]] = []
    for (s, e), o in zip(wins, sm):
        if not o:
            continue
        if out and s <= out[-1][1] + int(0.5 * SR):
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return [(s, e) for s, e in out if (e - s) / SR >= MIN_OTHER_S]


def overlap_ratio(s: int, e: int, intervals: list[tuple[int, int]]) -> float:
    if e <= s:
        return 0.0
    tot = sum(max(0, min(e, b) - max(s, a)) for a, b in intervals)
    return tot / (e - s)
