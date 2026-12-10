"""Runtime configuration from environment variables."""
import os
from pathlib import Path

try:  # Use the OS certificate store (needed behind HTTPS inspection on Windows); harmless elsewhere.
    import truststore

    truststore.inject_into_ssl()
except Exception:  # pragma: no cover
    pass

import imageio_ffmpeg

DATA_DIR = Path(os.environ.get("DATA_DIR", "./data")).resolve()
MODELS_DIR = Path(os.environ.get("MODELS_DIR", str(DATA_DIR / "_models"))).resolve()
_materials = os.environ.get("MATERIALS_DIR")
MATERIALS_DIR = Path(_materials).resolve() if _materials else None
STATIC_DIR = Path(os.environ.get("STATIC_DIR", str(Path(__file__).parent.parent / "static"))).resolve()

# STT engine settings. Phase 0 benchmark decides the final values.
STT_LIVE_MODEL = os.environ.get("STT_LIVE_MODEL", "small")
# Live captions: the grey in-progress text uses STT_LIVE_MODEL (fast); a finished sentence is
# transcribed again with STT_LIVE_FINAL_MODEL (accurate), which is what gets saved.
STT_LIVE_FINAL_MODEL = os.environ.get("STT_LIVE_FINAL_MODEL", "large-v3-turbo")
STT_LIVE_FINAL_BEAM = int(os.environ.get("STT_LIVE_FINAL_BEAM", "2"))
# Review pass: ~25 s behind the finished sentences, the same audio is transcribed again the way the
# final transcript is (longer window, beam 5) and replaces those lines.
STT_LIVE_REVIEW = os.environ.get("STT_LIVE_REVIEW", "1") == "1"
# Grey in-progress text: seconds between re-decodes of the sentence being spoken (0 = none).
STT_LIVE_PARTIAL_EVERY = float(os.environ.get("STT_LIVE_PARTIAL_EVERY", "2.0"))
STT_LIVE_REVIEW_WINDOW_MS = int(os.environ.get("STT_LIVE_REVIEW_WINDOW_MS", "25000"))
STT_REFINE_MODEL = os.environ.get("STT_REFINE_MODEL", "large-v3-turbo")
STT_DEVICE = os.environ.get("STT_DEVICE", "cpu")
STT_COMPUTE_TYPE = os.environ.get("STT_COMPUTE_TYPE", "int8")
STT_THREADS = int(os.environ.get("STT_THREADS", "4"))

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
SAMPLE_RATE = 16000

DEFAULT_MODEL = "claude-opus-5-5"

DATA_DIR.mkdir(parents=True, exist_ok=True)
MODELS_DIR.mkdir(parents=True, exist_ok=True)
