# API 계약 (v0.2)

프론트(`frontend/`)와 백엔드(`backend/`, FastAPI) 사이의 계약.
모든 경로는 같은 출처(`http://localhost:8282`)이고, 개발 중에는 Vite가 `/api`, `/ws`를 백엔드로 프록시한다.

## 공통 타입

```ts
type Lang = "ko" | "en";
type PrimaryLang = Lang;                       // 과목·수업의 주 언어 (구간별로 자동 전환됨)
type Source = "mic" | "tab" | "system";
type SessionStatus = "recording" | "recorded" | "transcribing" | "refining" | "done" | "error";
type AiKind = "summary" | "notes";             // 요약 노트, 정리 노트

interface Course { id: number; name: string; language: PrimaryLang; glossary: string; materials_subdir: string | null }

interface SessionSummary {
  id: number; course_id: number; course_name: string;
  date: string;            // YYYY-MM-DD
  seq: number;             // 같은 날 몇 번째 수업
  language: PrimaryLang; source: Source; status: SessionStatus;
  duration_s: number; started_at: string; dir: string;
  deck: string | null;          // 불러온 강의자료 (PDF. PPT는 PDF로 변환해 저장)
  deck_prefix: string | null;   // 슬라이드 표시 앞 번호. "7" -> "7-12"
  original_deleted: number;     // 1이면 원본(받아쓰기·녹음) 삭제됨
}

interface Segment {
  id: number; start_ms: number; end_ms: number; lang: Lang; text: string; text_ko: string | null;
  source: "live" | "refined";
  slide: string | null;    // 그 문장을 말할 때 학생이 보고 있던 슬라이드 ("7-12")
  speaker: "lecturer" | "other";                      // 녹음 후 목소리 구분 결과 (실시간본은 항상 lecturer)
  excluded: "other_speaker" | "off_topic" | "manual" | null;   // 숨김: 원본 화면·다운로드·노트에서 빠짐
  excluded_note: string | null;                       // 숨긴 이유 (off_topic은 Claude가 쓴 이유)
}
interface SlideMark { at_ms: number; page: number; label: string }   // 페이지를 넘긴 시점 (오디오 시간)
interface Bookmark { id: number; at_ms: number; note: string }
interface Material { name: string; size: number; origin: "upload" | "folder" }
interface AiOutput { kind: AiKind; markdown: string; model: string; created_at: string; cost_usd: number }

interface SessionDetail extends SessionSummary {
  segments: Segment[]; slide_marks: SlideMark[]; bookmarks: Bookmark[]; materials: Material[];
  outputs: Partial<Record<AiKind, AiOutput>>;
  elaborated: boolean;     // 구체화 완료 (요약·정리 노트 둘 다 있음)
  audio_available: boolean;
  job: Job | null;         // 진행 중인 처리 (정밀 받아쓰기, 구체화)
}

interface Job { id: string; kind: "transcribe" | "elaborate"; status: "queued" | "running" | "done" | "error"; progress: number; message: string }

interface Settings {
  anthropic_key_set: boolean;
  models: Record<AiKind | "live_translate", string>;   // 기본값 "claude-opus-5-5"
  audio_retention: "delete_after_refine" | "keep" | "none";
  live_load: "normal" | "balanced" | "low";   // CPU에서만 적용 (회색 자막 2초 / 4초 / 없음+beam 1)
  stt_device: "cpu" | "cuda";                 // 읽기 전용. GPU면 live_load 무시, 정확도 우선 설정
  data_dir: string; materials_dir: string | null;
}
```

슬라이드 배정 규칙: 문장은 시작 시각 + min(1.5초, 길이/2) 시점에 열려 있던 슬라이드에 속한다.
원본에는 학생이 넘긴 그대로 표시하고, 구체화할 때 Claude가 내용이 맞지 않는 부분은 맞는 슬라이드를 찾아 정리한다.
정밀 받아쓰기는 문장을 25초 이하로, 페이지를 넘긴 시점과 목소리가 바뀌는 시점에서 끊어서
문장 하나가 슬라이드 하나, 화자 하나에만 속하게 한다.

## REST

| 메서드 | 경로 | 요청 | 응답 |
|---|---|---|---|
| GET | `/api/courses` | | `Course[]` (폴더 목록 · `session_count`, `last_date`, `total_s` 포함) |
| POST | `/api/courses` | `{name, language}` | `Course` |
| PATCH | `/api/courses/{id}` | `Partial<Course>` | `Course` (이름을 바꾸면 디스크 폴더도 옮김) |
| DELETE | `/api/courses/{id}` | | 폴더와 안의 녹음·요약·노트 전부 삭제 (녹음·작업 중이면 409) |
| GET | `/api/courses/{id}/folder-materials` | | `Material[]` (연결된 로컬 폴더의 PDF·PPT) |
| GET | `/api/sessions` | `?course_id=` | `SessionSummary[]` (최신순) |
| POST | `/api/sessions` | `{course_id, date, language, source}` | `SessionSummary` (폴더 생성, status=recording) |
| GET | `/api/sessions/{id}` | | `SessionDetail` |
| POST | `/api/sessions/{id}/stop` | | `SessionSummary` (정밀 받아쓰기 작업이 자동으로 큐에 들어감) |
| POST | `/api/sessions/{id}/bookmarks` | `{at_ms, note}` | `Bookmark` |
| POST | `/api/sessions/{id}/deck` | multipart `file` (pdf, ppt, pptx, odp), `prefix?` | `SessionSummary`. prefix를 안 주면 파일 이름의 첫 숫자 |
| POST | `/api/sessions/{id}/deck/link` | `{name, prefix?}` (과목 자료 폴더의 파일) | `SessionSummary` |
| PATCH | `/api/sessions/{id}/deck` | `{prefix}` | `SessionSummary` (이후 넘기는 페이지부터 적용) |
| GET | `/api/sessions/{id}/deck?f=` | | PDF (`f`: 이 수업에서 쓴 다른 PDF 이름, 없으면 지금 자료) |
| POST | `/api/sessions/{id}/deck/switch` | `{name}` | `SessionSummary` (이 수업에서 이미 쓴 자료로 되돌림, 챕터 표시는 파일 이름에서) |
| POST | `/api/sessions/{id}/elaborate` | | `Job`. 구체화: ① 수업과 무관한 문장 숨김 ② 요약 노트 ③ 정리 노트 (Claude). 수업당 한 번, 받아쓰기가 끝난 뒤. 40분이 넘는 강의의 정리 노트는 약 30분 구간(슬라이드가 바뀌는 곳에서 자름)으로 나눠 만든 뒤 이어 붙임 |
| PATCH | `/api/segments/{id}` | `{hidden: boolean}` | `Segment`. 문장 직접 숨기기 / 되살리기 |
| GET | `/api/templates` | | `{summary: string, notes: string}` 노트 템플릿 (Markdown). `DATA_DIR/templates/<kind>.md`가 있으면 그걸 씀 |
| POST | `/api/sessions/{id}/delete-original` | | `SessionSummary`. 받아쓰기·슬라이드 기록·녹음 파일 삭제 (노트는 남김). 한 번만. 노트가 하나도 없으면 남는 것이 없으므로 수업 기록 전체를 지우고 `{"removed": true}` |
| GET | `/api/sessions/{id}/download/{original\|summary\|notes}` | | `.txt` 첨부 파일 |
| GET | `/api/downloads.zip?ids=1,2&kinds=original,summary,notes` | | 고른 수업의 문서를 폴더별로 묶은 `.zip` |
| POST | `/api/segments/{id}/translate` | | `Segment` (text_ko 채워짐) |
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
| 오디오 | **바이너리**: PCM16 little-endian, 16kHz, mono. 약 100ms(1600 샘플) 단위. 일시정지 중에는 보내지 않는다 |
| 페이지 넘김 | `{"type":"slide","page":number,"label":"7-12"}`. 서버가 지금까지 받은 오디오 위치에 기록 |
| 일시정지 | `{"type":"pause"}`. 말하던 문장을 바로 확정한다 |
| 실시간 번역 토글 | `{"type":"live_translate","enabled":boolean}` |

연결이 끊긴 동안의 페이지 넘김·일시정지는 클라이언트가 모아뒀다가, 재연결 후 밀린 오디오를 보낸 다음에 보낸다.

### 서버 → 클라이언트
| 메시지 | 형식 |
|---|---|
| 연결 확인 | `{"type":"ready","received_ms":number}`. 클라이언트는 이 위치 이후의 오디오만 재전송 |
| 임시 자막 | `{"type":"partial","text":string,"lang":Lang,"start_ms":number}`. 같은 문장은 계속 덮어씀 |
| 확정 자막 | `{"type":"final","segment":Segment}` (slide 포함) |
| 검토 자막 | `{"type":"revise","remove":[id,...],"segment":Segment}` (약 25초 뒤 정밀 방식으로 다시 받아쓴 문장. `remove`의 줄들을 이 한 줄로 바꿈) |
| 번역 | `{"type":"translation","segment_id":number,"text_ko":string}` |
| 상태 | `{"type":"status","received_ms":number,"stt_lag_ms":number}`. 저장 위치와 받아쓰기 지연 |
| 오류 | `{"type":"error","code":string,"message":string}`. 예: `translate_unavailable` (API 키 없음, 인터넷 끊김) |
