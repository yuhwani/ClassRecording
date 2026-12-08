# API 계약 (v0.1)

프론트(`frontend/`)와 백엔드(`backend/`, FastAPI) 사이의 계약. 프론트의 목업 모드(`VITE_MOCK=1`)도 이 계약을 그대로 흉내 낸다.
모든 경로는 같은 출처(`http://localhost:8000`)이고, 개발 중에는 Vite가 `/api`, `/ws`를 백엔드로 프록시한다.

## 공통 타입

```ts
type Lang = "ko" | "en";
type PrimaryLang = Lang;                       // 과목·수업의 주 언어 (구간별로 자동 전환됨)
type Source = "mic" | "tab" | "system" | "upload";
type SessionStatus = "recording" | "recorded" | "transcribing" | "refining" | "done" | "error";
type AiKind = "correction" | "translation" | "summary" | "key_points" | "exam_prep";

interface Course { id: number; name: string; language: PrimaryLang; glossary: string; materials_subdir: string | null }

interface SessionSummary {
  id: number; course_id: number; course_name: string;
  date: string;            // YYYY-MM-DD
  seq: number;             // 같은 날 몇 번째 수업
  language: PrimaryLang; source: Source; status: SessionStatus;
  duration_s: number; started_at: string; dir: string;
}

interface Segment { id: number; start_ms: number; end_ms: number; lang: Lang; text: string; text_ko: string | null; source: "live" | "refined" }
interface Bookmark { id: number; at_ms: number; note: string }
interface Material { name: string; size: number; origin: "upload" | "folder" }
interface AiOutput { kind: AiKind; markdown: string; model: string; created_at: string; cost_usd: number }

interface SessionDetail extends SessionSummary {
  segments: Segment[]; bookmarks: Bookmark[]; materials: Material[];
  outputs: Partial<Record<AiKind, AiOutput>>;
  audio_available: boolean;
  job: Job | null;         // 진행 중인 처리 (정밀 받아쓰기, AI 등)
}

interface Job { id: string; kind: "transcribe" | AiKind | "all"; status: "queued" | "running" | "done" | "error"; progress: number; message: string }

interface Settings {
  anthropic_key_set: boolean;
  models: Record<AiKind | "live_translate" | "qa", string>;   // 기본값 "claude-opus-5-5"
  audio_retention: "delete_after_refine" | "keep" | "none";
  data_dir: string; materials_dir: string | null;
}
```

## REST

| 메서드 | 경로 | 요청 | 응답 |
|---|---|---|---|
| GET | `/api/courses` | | `Course[]` |
| POST | `/api/courses` | `{name, language}` | `Course` |
| PATCH | `/api/courses/{id}` | `Partial<Course>` | `Course` |
| GET | `/api/courses/{id}/folder-materials` | | `Material[]` (연결된 로컬 폴더의 파일) |
| GET | `/api/sessions` | `?course_id=` | `SessionSummary[]` (최신순) |
| POST | `/api/sessions` | `{course_id, date, language, source}` | `SessionSummary` (폴더 생성, status=recording) |
| GET | `/api/sessions/{id}` | | `SessionDetail` |
| POST | `/api/sessions/{id}/stop` | | `SessionSummary` (정밀 받아쓰기 작업이 자동으로 큐에 들어감) |
| POST | `/api/sessions/{id}/bookmarks` | `{at_ms, note}` | `Bookmark` |
| POST | `/api/sessions/{id}/materials` | multipart `files[]` | `Material[]` |
| POST | `/api/sessions/{id}/materials/link` | `{names: string[]}` (과목 폴더의 파일 선택) | `Material[]` |
| POST | `/api/sessions/{id}/ai/estimate` | `{kinds: AiKind[]}` | `{usd: number, input_tokens: number, output_tokens: number}` |
| POST | `/api/sessions/{id}/ai` | `{kinds: AiKind[]}` | `Job` (Claude 호출. 버튼을 누를 때만) |
| POST | `/api/segments/{id}/translate` | | `Segment` (text_ko 채워짐) |
| POST | `/api/uploads` | multipart `file`, `course_id`, `date`, `language` | `SessionSummary` (source=upload, 정밀 받아쓰기 작업 시작) |
| GET | `/api/jobs/{id}` | | `Job` |
| GET | `/api/settings` | | `Settings` |
| PUT | `/api/settings` | `Partial<Settings> & {anthropic_key?: string}` | `Settings` (키는 저장만 하고 응답에 절대 포함하지 않음) |
| GET | `/api/sessions/{id}/audio` | `Range` 지원 | 오디오 스트림 (문장 클릭 재생) |

## WebSocket: `/ws/sessions/{id}`

녹음 중인 수업 하나당 연결 하나. 오디오(바이너리)와 이벤트(JSON)를 같은 연결로 주고받는다.

### 클라이언트 → 서버
| 메시지 | 형식 |
|---|---|
| 시작·재연결 | `{"type":"hello","sample_rate":16000,"resume_from_ms":number}`. 재연결이면 서버가 받은 위치부터 다시 보낸다 |
| 오디오 | **바이너리**: PCM16 little-endian, 16kHz, mono. 약 100ms(1600 샘플) 단위 |
| 실시간 번역 토글 | `{"type":"live_translate","enabled":boolean}` |

### 서버 → 클라이언트
| 메시지 | 형식 |
|---|---|
| 연결 확인 | `{"type":"ready","received_ms":number}`. 클라이언트는 이 위치 이후의 오디오만 재전송 |
| 임시 자막 | `{"type":"partial","text":string,"lang":Lang,"start_ms":number}`. 같은 문장은 계속 덮어씀 |
| 확정 자막 | `{"type":"final","segment":Segment}` |
| 번역 | `{"type":"translation","segment_id":number,"text_ko":string}` |
| 상태 | `{"type":"status","received_ms":number,"stt_lag_ms":number}`. 저장 위치와 받아쓰기 지연 |
| 오류 | `{"type":"error","code":string,"message":string}`. 예: `translate_unavailable` (API 키 없음, 인터넷 끊김) |
