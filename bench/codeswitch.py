"""Code-switching experiment: per-segment language ID biased toward the primary language.

For each VAD speech segment:
  1. detect language with Whisper, keep only ko/en probabilities (renormalised)
  2. switch away from the current language only if the other language's probability exceeds
     `threshold` (or `sticky_threshold` if the previous segment was already the other language)
  3. segments shorter than `min_dur` seconds keep the previous language
  4. transcribe the segment in the chosen language

Usage: python codeswitch.py <fw model> <primary ko|en> [threshold] [sticky_threshold] [min_dur]
Writes results/cs_<model>_<primary>_<thr>/mix.{txt,json} so score.py picks it up.
"""
import json
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf
import truststore

truststore.inject_into_ssl()

from faster_whisper import WhisperModel  # noqa: E402
from faster_whisper.vad import VadOptions, get_speech_timestamps  # noqa: E402

ROOT = Path("C:/ClassRecordingData/bench")
SR = 16000


def segment_speech(audio, max_len=20.0, min_silence_ms=500):
    """VAD speech chunks merged into segments of at most max_len seconds, split at pauses."""
    ts = get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=min_silence_ms, speech_pad_ms=200))
    segs, cur = [], None
    for t in ts:
        s, e = t["start"] / SR, t["end"] / SR
        if cur and e - cur[0] <= max_len and s - cur[1] < 1.0:
            cur[1] = e
        else:
            if cur:
                segs.append(cur)
            cur = [s, e]
    if cur:
        segs.append(cur)
    return segs


def main():
    model_name, primary = sys.argv[1], sys.argv[2]
    thr = float(sys.argv[3]) if len(sys.argv) > 3 else 0.8
    sticky = float(sys.argv[4]) if len(sys.argv) > 4 else 0.6
    min_dur = float(sys.argv[5]) if len(sys.argv) > 5 else 1.0

    m = WhisperModel(model_name, device="cpu", compute_type="int8", cpu_threads=8,
                     download_root=str(ROOT / "models"))
    audio, _ = sf.read(str(ROOT / "data" / "mix.wav"), dtype="float32")
    dur = len(audio) / SR

    t0 = time.perf_counter()
    out, cur_lang = [], primary
    for s, e in segment_speech(audio):
        chunk = audio[int(s * SR):int(e * SR)]
        _, _, probs = m.detect_language(chunk)
        p = dict(probs)
        pk, pe = p.get("ko", 0.0), p.get("en", 0.0)
        p_other_of = {"ko": pe / (pk + pe + 1e-9), "en": pk / (pk + pe + 1e-9)}
        p_switch = p_other_of[cur_lang]  # probability of the language we're NOT currently in
        need = sticky if cur_lang != primary else thr
        if e - s >= min_dur and p_switch > need:
            cur_lang = "en" if cur_lang == "ko" else "ko"
        lang = cur_lang
        segs, _ = m.transcribe(chunk, language=lang, beam_size=5, condition_on_previous_text=False,
                               without_timestamps=True)
        text = " ".join(x.text.strip() for x in segs)
        out.append({"start": s, "end": e, "lang": lang, "p_ko": round(pk / (pk + pe + 1e-9), 3), "text": text})
    el = time.perf_counter() - t0

    slug = f"cs_{model_name}_{primary}_{thr}_{sticky}_{min_dur}"
    d = ROOT / "results" / slug
    d.mkdir(parents=True, exist_ok=True)
    (d / "mix.txt").write_text("\n".join(o["text"] for o in out), encoding="utf-8")
    (d / "mix.json").write_text(json.dumps({"engine": slug, "clip": "mix", "audio_s": dur, "elapsed_s": el,
                                            "rtf": el / dur, "segments": out}, ensure_ascii=False, indent=1),
                                encoding="utf-8")
    print(f"{slug}: {len(out)} segments, RTF {el / dur:.2f}")


if __name__ == "__main__":
    main()
