// Mirrors docs/API.md
export type Lang = "ko" | "en";
export type Source = "mic" | "tab" | "system";
export type SessionStatus = "recording" | "recorded" | "transcribing" | "refining" | "done" | "error";
export type AiKind = "summary" | "notes";

export interface Course {
  id: number;
  name: string;
  language: Lang;
  glossary: string;
  materials_subdir: string | null;
  session_count?: number;   // recordings in the folder (GET /api/courses)
  last_date?: string | null;
  total_s?: number;
}

export interface SessionSummary {
  id: number;
  course_id: number;
  course_name: string;
  date: string;
  seq: number;
  language: Lang;
  source: Source;
  status: SessionStatus;
  duration_s: number;
  started_at: string;
  dir: string;
  deck: string | null;          // loaded lecture PDF
  deck_prefix: string | null;   // "7" -> slide labels "7-12"
  original_deleted: number;
  segment_count: number;        // transcript lines (0 after the original was deleted)
  has_summary: number;          // 요약 노트 made (0/1)
  has_notes: number;            // 정리 노트 made (0/1)
}

export interface Segment {
  id: number;
  start_ms: number;
  end_ms: number;
  lang: Lang;
  text: string;
  text_ko: string | null;
  source: "live" | "refined";
  slide?: string | null;        // slide the student had open, e.g. "7-12"
  speaker?: "lecturer" | "other";        // from the voice check after class
  excluded?: HiddenReason | null;        // hidden from the transcript and notes
  excluded_note?: string | null;
}

export type HiddenReason = "other_speaker" | "off_topic" | "manual";
export const HIDDEN_LABELS: Record<HiddenReason, string> = {
  other_speaker: "다른 목소리",
  off_topic: "수업과 무관",
  manual: "직접 숨김",
};

export interface SlideMark {
  at_ms: number;
  page: number;
  label: string;
}

export interface Bookmark {
  id: number;
  at_ms: number;
  note: string;
}

export interface Material {
  name: string;
  size: number;
  origin: "upload" | "folder";
}

export interface AiOutput {
  kind: AiKind;
  markdown: string;
  model: string;
  created_at: string;
  cost_usd: number;
}

export interface Job {
  id: string;
  kind: string;
  status: "queued" | "running" | "done" | "error";
  progress: number;
  message: string;
}

export interface SessionDetail extends SessionSummary {
  segments: Segment[];
  bookmarks: Bookmark[];
  materials: Material[];
  slide_marks: SlideMark[];
  outputs: Partial<Record<AiKind, AiOutput>>;
  elaborated: boolean;
  audio_available: boolean;
  job: Job | null;
}

export interface Settings {
  anthropic_key_set: boolean;
  models: Record<string, string>;
  audio_retention: "delete_after_refine" | "keep" | "none";
  live_load: "normal" | "balanced" | "low";
  stt_device: string;
  data_dir: string;
  materials_dir: string | null;
}

export type LiveEvent =
  | { type: "ready"; received_ms: number }
  | { type: "partial"; text: string; lang: Lang; start_ms: number }
  | { type: "final"; segment: Segment }
  | { type: "revise"; remove: number[]; segment: Segment } // review pass: these lines become one corrected line
  | { type: "translation"; segment_id: number; text_ko: string }
  | { type: "status"; received_ms: number; stt_lag_ms: number }
  | { type: "error"; code: string; message: string }
  | { type: "finished" };

export const AI_LABELS: Record<AiKind, string> = {
  summary: "요약 노트",
  notes: "정리 노트",
};

export const SOURCE_LABELS: Record<Source, string> = {
  mic: "마이크",
  tab: "노트북 소리",
  system: "노트북 소리",
};

export const STATUS_LABELS: Record<SessionStatus, string> = {
  recording: "녹음 중",
  recorded: "녹음됨",
  transcribing: "받아쓰는 중",
  refining: "정리 중",
  done: "완료",
  error: "오류",
};
