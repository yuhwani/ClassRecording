"""Run one STT engine over the benchmark clips and save transcripts + timing.

Usage: python run_stt.py <engine> [clip ...]
  engine: fw:<model>        faster-whisper on CPU int8 (e.g. fw:large-v3, fw:large-v3-turbo, fw:small)
          qwen:<hf repo>    Qwen3-ASR via transformers on CPU (e.g. qwen:Qwen/Qwen3-ASR-1.7B)
Clips default to all. Language: ko_* -> Korean, en_* -> English, mix -> auto-detect.
Output: C:/ClassRecordingData/bench/results/<engine-slug>/<clip>.txt and <clip>.json
"""
import json
import sys
import time
from pathlib import Path

import soundfile as sf
import truststore

truststore.inject_into_ssl()  # use Windows cert store (HTTPS inspection on this machine)

ROOT = Path("C:/ClassRecordingData/bench")
DATA = ROOT / "data"
CLIPS = ["ko_coding", "ko_prof", "en_mit", "mix"]


def clip_lang(clip: str):
    if clip.startswith("ko"):
        return "ko"
    if clip.startswith("en"):
        return "en"
    return None


class FasterWhisper:
    def __init__(self, model: str):
        from faster_whisper import WhisperModel
        self.m = WhisperModel(model, device="cpu", compute_type="int8", cpu_threads=8,
                              download_root=str(ROOT / "models"))

    def transcribe(self, wav: Path, lang):
        audio, _ = sf.read(str(wav), dtype="float32")  # 16kHz mono; avoids faster-whisper/PyAV version clash
        segs, info = self.m.transcribe(audio, language=lang, beam_size=5, vad_filter=True,
                                       condition_on_previous_text=False)
        out = [{"start": s.start, "end": s.end, "text": s.text.strip()} for s in segs]
        return out, {"detected_language": info.language, "language_probability": info.language_probability}


class Qwen:
    LANG = {"ko": "Korean", "en": "English"}

    def __init__(self, repo: str):
        import torch
        from qwen_asr import Qwen3ASRModel
        torch.set_num_threads(8)
        self.m = Qwen3ASRModel.from_pretrained(repo, dtype=torch.float32, device_map="cpu",
                                               max_inference_batch_size=4, max_new_tokens=1024)

    def transcribe(self, wav: Path, lang):
        # Split into <=20 s speech groups (same VAD as the app); a whole 10-minute file in one
        # request hits max_new_tokens and truncates the output.
        from faster_whisper.vad import VadOptions, get_speech_timestamps
        audio, _ = sf.read(str(wav), dtype="float32")
        ts = get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=500, speech_pad_ms=200))
        groups, cur = [], None
        for t in ts:
            if cur and (t["end"] - cur[0]) / 16000 <= 20 and (t["start"] - cur[1]) / 16000 < 1.0:
                cur[1] = t["end"]
            else:
                if cur:
                    groups.append(cur)
                cur = [t["start"], t["end"]]
        if cur:
            groups.append(cur)
        rs = self.m.transcribe(audio=[(audio[s:e], 16000) for s, e in groups],
                               language=self.LANG.get(lang) if lang else None)
        segs = [{"start": s / 16000, "end": e / 16000, "text": r.text, "lang": r.language}
                for (s, e), r in zip(groups, rs)]
        return segs, {"detected_language": rs[0].language if rs else None}


def main():
    engine = sys.argv[1]
    clips = sys.argv[2:] or CLIPS
    kind, name = engine.split(":", 1)
    slug = engine.replace(":", "_").replace("/", "_")
    out_dir = ROOT / "results" / slug
    out_dir.mkdir(parents=True, exist_ok=True)

    t0 = time.perf_counter()
    eng = FasterWhisper(name) if kind == "fw" else Qwen(name)
    load_s = time.perf_counter() - t0
    print(f"[{engine}] loaded in {load_s:.1f}s", flush=True)

    for clip in clips:
        wav = DATA / f"{clip}.wav"
        dur = sf.info(str(wav)).duration
        t0 = time.perf_counter()
        segs, meta = eng.transcribe(wav, clip_lang(clip))
        el = time.perf_counter() - t0
        text = "\n".join(s["text"] for s in segs)
        (out_dir / f"{clip}.txt").write_text(text, encoding="utf-8")
        (out_dir / f"{clip}.json").write_text(json.dumps(
            {"engine": engine, "clip": clip, "audio_s": dur, "elapsed_s": el, "rtf": el / dur,
             "load_s": load_s, "meta": meta, "segments": segs}, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"[{engine}] {clip}: {dur:.0f}s audio in {el:.0f}s (RTF {el / dur:.2f})", flush=True)


if __name__ == "__main__":
    main()
