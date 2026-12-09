import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, fmtTime } from "../api/client";
import { STATUS_LABELS, type SessionSummary } from "../api/types";
import { useLoad } from "../hooks";

const busy = (s: SessionSummary) => ["recording", "recorded", "transcribing", "refining"].includes(s.status);

type View = "course" | "date";
type Filter = "all" | "todo" | "done";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "전체" },
  { key: "todo", label: "구체화 전" },
  { key: "done", label: "구체화 완료" },
];

/** "12월 9일 (수)" */
function dayLabel(date: string) {
  return new Date(`${date}T00:00`).toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "short" });
}
/** "2026년 12월" */
const monthLabel = (date: string) => `${date.slice(0, 4)}년 ${Number(date.slice(5, 7))}월`;

const hasOriginal = (s: SessionSummary) => !s.original_deleted && s.segment_count > 0;
const elaborated = (s: SessionSummary) => !!s.has_summary && !!s.has_notes;

function groupBy<T>(items: T[], key: (x: T) => string): [string, T[]][] {
  const m = new Map<string, T[]>();
  items.forEach((x) => m.set(key(x), [...(m.get(key(x)) ?? []), x]));
  return [...m.entries()];
}

export function SessionsPage() {
  const { data: sessions, error } = useLoad(() => api.sessions(), [], (d) => d.some(busy), 4000);
  const [view, setView] = useState<View>(() => (localStorage.getItem("sessionsView") as View) || "course");
  const [filter, setFilter] = useState<Filter>("all");
  const [courseId, setCourseId] = useState<number | null>(null);

  const changeView = (v: View) => {
    setView(v);
    localStorage.setItem("sessionsView", v);
  };

  const courses = useMemo(() => groupBy(sessions ?? [], (s) => s.course_name), [sessions]);
  const list = useMemo(() => (sessions ?? []).filter((s) =>
    (courseId === null || s.course_id === courseId) &&
    (filter === "all" || (filter === "done" ? elaborated(s) : !elaborated(s)))), [sessions, courseId, filter]);

  if (!sessions) return <div className="page">{error ? <div className="banner error">{error}</div> : "불러오는 중…"}</div>;

  return (
    <div className="page">
      <div className="page-head">
        <h1>수업 목록</h1>
        <div className="seg-switch">
          <button className={view === "course" ? "on" : ""} onClick={() => changeView("course")}>과목별</button>
          <button className={view === "date" ? "on" : ""} onClick={() => changeView("date")}>날짜별</button>
        </div>
      </div>
      {error && <div className="banner error">{error}</div>}

      {sessions.length === 0 ? (
        <div className="card empty">아직 수업이 없습니다. <Link to="/">실시간 녹음</Link>을 시작하세요.</div>
      ) : (
        <>
          <div className="list-filters">
            <div className="chips">
              <button className={`chip${courseId === null ? " on" : ""}`} onClick={() => setCourseId(null)}>모든 과목</button>
              {courses.map(([name, ss]) => (
                <button key={name} className={`chip${courseId === ss[0].course_id ? " on" : ""}`}
                  onClick={() => setCourseId(courseId === ss[0].course_id ? null : ss[0].course_id)}>
                  {name} <span className="chip-n">{ss.length}</span>
                </button>
              ))}
            </div>
            <div className="chips">
              {FILTERS.map((f) => (
                <button key={f.key} className={`chip${filter === f.key ? " on" : ""}`} onClick={() => setFilter(f.key)}>{f.label}</button>
              ))}
            </div>
          </div>

          {list.length === 0 && <div className="card empty">조건에 맞는 수업이 없습니다.</div>}

          {view === "course"
            ? groupBy(list, (s) => s.course_name).map(([name, ss]) => <CourseCard key={name} name={name} sessions={ss} />)
            : groupBy(list, (s) => monthLabel(s.date)).map(([month, ss]) => (
              <section key={month} className="list-group">
                <h2 className="list-group-title">{month} <span className="muted small">{ss.length}회</span></h2>
                <div className="session-table">
                  {ss.map((s) => <SessionRow key={s.id} s={s} showCourse />)}
                </div>
              </section>
            ))}
        </>
      )}
    </div>
  );
}

function CourseCard({ name, sessions }: { name: string; sessions: SessionSummary[] }) {
  const total = sessions.reduce((t, s) => t + (s.duration_s || 0), 0);
  const done = sessions.filter(elaborated).length;
  return (
    <section className="list-group course-card">
      <div className="course-card-head">
        <h2 className="list-group-title">{name}</h2>
        <span className="muted small">
          {sessions.length}회 · 총 {fmtTime(total * 1000)} · 구체화 {done}/{sessions.length} · 최근 {dayLabel(sessions[0].date)}
        </span>
      </div>
      <div className="session-table">
        {sessions.map((s) => <SessionRow key={s.id} s={s} />)}
      </div>
    </section>
  );
}

function SessionRow({ s, showCourse = false }: { s: SessionSummary; showCourse?: boolean }) {
  const nav = useNavigate();
  const recording = s.status === "recording";
  const base = recording ? `/live/${s.id}` : `/sessions/${s.id}`;
  const open = (tab?: string) => nav(tab && !recording ? `${base}?tab=${tab}` : base);
  const original = hasOriginal(s);

  return (
    <div className="session-row" role="link" tabIndex={0} onClick={() => open()} onKeyDown={(e) => e.key === "Enter" && open()}>
      <div className="sr-date">
        <strong>{dayLabel(s.date)}</strong>
        {s.seq > 1 && <span className="muted small"> ({s.seq}번째)</span>}
      </div>
      <div className="sr-main">
        {showCourse && <span className="sr-course">{s.course_name}</span>}
        <span className="muted small">
          {s.duration_s ? fmtTime(s.duration_s * 1000) : "-"}
          {" · "}{s.language === "ko" ? "한국어" : "영어"}
          {s.deck && <> · 📄 {s.deck}</>}
        </span>
      </div>
      <div className="sr-docs" onClick={(e) => e.stopPropagation()}>
        {s.status !== "done" && <span className={`status status-${s.status}`}>{STATUS_LABELS[s.status]}</span>}
        <DocPill label="원본" on={original} off={s.original_deleted ? "삭제함" : "없음"} onClick={() => open("original")} />
        <DocPill label="요약" on={!!s.has_summary} off="아직" onClick={() => open("summary")} />
        <DocPill label="정리" on={!!s.has_notes} off="아직" onClick={() => open("notes")} />
      </div>
    </div>
  );
}

function DocPill({ label, on, off, onClick }: { label: string; on: boolean; off: string; onClick: () => void }) {
  return (
    <button className={`doc-pill${on ? " on" : ""}`} onClick={onClick} disabled={!on} title={on ? `${label} 열기` : `${label}: ${off}`}>
      {on ? "✓" : "–"} {label}
    </button>
  );
}
