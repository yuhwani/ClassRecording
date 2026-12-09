"""SQLite access. Text files in each session folder are the source of truth; the DB indexes them."""
import sqlite3
import threading
from contextlib import contextmanager

from .config import DATA_DIR

_DB_PATH = DATA_DIR / "app.db"
_lock = threading.RLock()
_conn = sqlite3.connect(_DB_PATH, check_same_thread=False, isolation_level=None)
_conn.row_factory = sqlite3.Row
_conn.execute("PRAGMA journal_mode=WAL")
_conn.execute("PRAGMA foreign_keys=ON")

SCHEMA = """
CREATE TABLE IF NOT EXISTS courses (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  language TEXT NOT NULL DEFAULT 'ko',
  glossary TEXT NOT NULL DEFAULT '',
  materials_subdir TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY,
  course_id INTEGER NOT NULL REFERENCES courses(id),
  date TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 1,
  language TEXT NOT NULL,
  source TEXT NOT NULL,
  dir TEXT NOT NULL,
  status TEXT NOT NULL,
  duration_s REAL NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  UNIQUE(course_id, date, seq)
);
CREATE TABLE IF NOT EXISTS segments (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
  lang TEXT NOT NULL, text TEXT NOT NULL, text_ko TEXT,
  source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_segments_session ON segments(session_id, source, start_ms);
CREATE TABLE IF NOT EXISTS bookmarks (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  at_ms INTEGER NOT NULL, note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS ai_outputs (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cost_usd REAL NOT NULL,
  path TEXT NOT NULL, created_at TEXT NOT NULL
);
-- Which slide/page the student had open, in audio time. A segment belongs to the last mark
-- at or before its start. Marks follow the student's page turns exactly (they may lag the lecture).
CREATE TABLE IF NOT EXISTS slide_marks (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  at_ms INTEGER NOT NULL, page INTEGER NOT NULL, label TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_slide_marks_session ON slide_marks(session_id, at_ms);
"""
_conn.executescript(SCHEMA)

# Columns added after the first release (SQLite has no ADD COLUMN IF NOT EXISTS).
for _sql in ("ALTER TABLE sessions ADD COLUMN deck TEXT",            # PDF file name in materials/
             "ALTER TABLE sessions ADD COLUMN deck_prefix TEXT",     # e.g. "7" -> labels "7-12"
             "ALTER TABLE sessions ADD COLUMN original_deleted INTEGER NOT NULL DEFAULT 0",
             # refined segments: who spoke, and whether the line is hidden from the transcript/notes
             "ALTER TABLE segments ADD COLUMN speaker TEXT NOT NULL DEFAULT 'lecturer'",   # lecturer | other
             "ALTER TABLE segments ADD COLUMN excluded TEXT",        # NULL | other_speaker | off_topic | manual
             "ALTER TABLE segments ADD COLUMN excluded_note TEXT"):  # why (from Claude for off_topic)
    try:
        _conn.execute(_sql)
    except sqlite3.OperationalError:
        pass


@contextmanager
def tx():
    with _lock:
        _conn.execute("BEGIN")
        try:
            yield _conn
            _conn.execute("COMMIT")
        except Exception:
            _conn.execute("ROLLBACK")
            raise


def query(sql: str, args=()) -> list[dict]:
    with _lock:
        return [dict(r) for r in _conn.execute(sql, args).fetchall()]


def one(sql: str, args=()) -> dict | None:
    rows = query(sql, args)
    return rows[0] if rows else None


def execute(sql: str, args=()) -> int:
    with _lock:
        cur = _conn.execute(sql, args)
        return cur.lastrowid
