"""Score every engine result against the human references.

Metrics
  ko_*  : CER  (characters, spaces and punctuation removed)
  en_*  : WER  (lower-cased words, punctuation removed)
  mix   : MER  (mixed error rate: each Hangul syllable is a token, each Latin word is a token)
          + lang_ok: share of reference cues whose time-overlapping output is in the right script
            (needs segment timestamps; '-' for engines without them)
Also reports RTF (processing time / audio time, lower is faster).

Usage: python score.py [results_dir]   -> prints a markdown table, writes results/summary.md
"""
import json
import re
import sys
from pathlib import Path

import jiwer

ROOT = Path("C:/ClassRecordingData/bench")
DATA = ROOT / "data"
RES = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "results"
CLIPS = ["ko_coding", "ko_prof", "en_mit", "mix"]

HANGUL = re.compile(r"[\uac00-\ud7a3]")
LATIN_WORD = re.compile(r"[a-z0-9']+")


def tokens_mixed(text: str) -> list[str]:
    text = text.lower()
    out = []
    for m in re.finditer(r"[\uac00-\ud7a3]|[a-z0-9']+", text):
        out.append(m.group())
    return out


def cer(ref: str, hyp: str) -> float:
    norm = lambda s: re.sub(r"[^\w]|_", "", s.lower())
    return jiwer.cer(norm(ref), norm(hyp) or " ")


def wer(ref: str, hyp: str) -> float:
    norm = lambda s: " ".join(LATIN_WORD.findall(s.lower()))
    return jiwer.wer(norm(ref), norm(hyp) or "x")


def mer(ref: str, hyp: str) -> float:
    return jiwer.wer(" ".join(tokens_mixed(ref)), " ".join(tokens_mixed(hyp)) or "x")


def script_of(text: str):
    h = len(HANGUL.findall(text))
    l = sum(len(w) for w in LATIN_WORD.findall(text.lower()))
    if h + l == 0:
        return None
    return "ko" if h >= l else "en"


def lang_accuracy(cues, segs):
    if not segs or segs[0].get("start") is None:
        return None
    ok = total = 0
    for c in cues:
        text = " ".join(s["text"] for s in segs if s["end"] > c["start"] and s["start"] < c["end"])
        sc = script_of(text)
        if sc is None:
            continue
        total += 1
        ok += sc == c["lang"]
    return ok / total if total else None


def main():
    rows = []
    for eng_dir in sorted(p for p in RES.iterdir() if p.is_dir()):
        row = {"engine": eng_dir.name}
        rtfs = []
        for clip in CLIPS:
            j = eng_dir / f"{clip}.json"
            if not j.exists():
                continue
            r = json.loads(j.read_text(encoding="utf-8"))
            hyp = (eng_dir / f"{clip}.txt").read_text(encoding="utf-8")
            ref = (DATA / f"{clip}.ref.txt").read_text(encoding="utf-8")
            if clip.startswith("ko"):
                row[clip] = cer(ref, hyp)
            elif clip.startswith("en"):
                row[clip] = wer(ref, hyp)
            else:
                row[clip] = mer(ref, hyp)
                cues = json.loads((DATA / "mix.cues.json").read_text(encoding="utf-8"))
                row["mix_lang_ok"] = lang_accuracy(cues, r["segments"])
            rtfs.append(r["rtf"])
        if rtfs:
            row["rtf"] = sum(rtfs) / len(rtfs)
            rows.append(row)

    fmt = lambda v: "-" if v is None else f"{v * 100:.1f}%"
    lines = ["| 엔진 | ko_coding CER | ko_prof CER | en_mit WER | mix MER | mix 언어 일치 | 처리속도 RTF |",
             "|---|---|---|---|---|---|---|"]
    for r in rows:
        lines.append(f"| {r['engine']} | {fmt(r.get('ko_coding'))} | {fmt(r.get('ko_prof'))} | {fmt(r.get('en_mit'))} "
                     f"| {fmt(r.get('mix'))} | {fmt(r.get('mix_lang_ok'))} | {r['rtf']:.2f} |")
    table = "\n".join(lines)
    print(table)
    (RES / "summary.md").write_text(table + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
