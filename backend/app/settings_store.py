"""User settings (JSON) and the Claude API key (separate file, never returned by the API)."""
import json
import os
import threading

from .config import DATA_DIR, DEFAULT_MODEL, MATERIALS_DIR, STT_DEVICE

_SETTINGS = DATA_DIR / "settings.json"
_SECRETS = DATA_DIR / ".secrets.json"
_lock = threading.Lock()

AI_KINDS = ["summary", "notes"]
DEFAULTS = {
    "models": {k: DEFAULT_MODEL for k in AI_KINDS + ["live_translate"]},
    "audio_retention": "delete_after_refine",
    "live_load": "balanced",
}


def load() -> dict:
    with _lock:
        data = json.loads(_SETTINGS.read_text(encoding="utf-8")) if _SETTINGS.exists() else {}
    merged = {**DEFAULTS, **data}
    merged["models"] = {**DEFAULTS["models"], **data.get("models", {})}
    return merged


def save(patch: dict) -> dict:
    cur = load()
    if "models" in patch:
        cur["models"].update(patch["models"])
    for k in ("audio_retention", "live_load"):
        if k in patch:
            cur[k] = patch[k]
    with _lock:
        _SETTINGS.write_text(json.dumps(cur, ensure_ascii=False, indent=1), encoding="utf-8")
    return cur


def get_api_key() -> str | None:
    if _SECRETS.exists():
        raw = _SECRETS.read_text(encoding="utf-8-sig").strip()
        try:
            key = json.loads(raw).get("anthropic_api_key") if raw else None
        except (ValueError, AttributeError):
            # The key pasted into the file by hand (no JSON): accept it and store it properly.
            key = raw.splitlines()[0].strip().strip('"') if raw.startswith("sk-") else None
            if key:
                set_api_key(key)
        if key:
            return key
    return os.environ.get("ANTHROPIC_API_KEY") or None


def set_api_key(key: str):
    with _lock:
        _SECRETS.write_text(json.dumps({"anthropic_api_key": key.strip()}), encoding="utf-8")
    try:
        os.chmod(_SECRETS, 0o600)
    except OSError:
        pass


def public() -> dict:
    s = load()
    return {
        **s,
        "anthropic_key_set": get_api_key() is not None,
        "data_dir": str(DATA_DIR),
        "stt_device": STT_DEVICE,
        "materials_dir": str(MATERIALS_DIR) if MATERIALS_DIR else None,
    }
