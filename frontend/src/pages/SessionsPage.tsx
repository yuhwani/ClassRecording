import { useState } from "react";
import { Link } from "react-router-dom";
import { api, fmtTime } from "../api/client";
import { SOURCE_LABELS, STATUS_LABELS, type SessionSummary } from "../api/types";
import { useLoad } from "../hooks";

const busy = (s: SessionSummary) => ["recording", "recorded", "transcribing", "refining"].includes(s.status);

export function SessionsPage() {
  const { data: courses } = useLoad(api.courses, []);
  const [courseId, setCourseId] = useState<number | undefined>();
  const { data: sessions, error } = useLoad(() => api.sessions(courseId), [courseId], (d) => d.some(busy), 4000);

  const grouped = new Map<string, SessionSummary[]>();
  sessions?.forEach((s) => grouped.set(s.course_name, [...(grouped.get(s.course_name) ?? []), s]));

  return (
    <div className="page">
      <div className="page-head">
        <h1>수업 목록</h1>
        <select value={courseId ?? ""} onChange={(e) => setCourseId(e.target.value ? Number(e.target.value) : undefined)}>
          <option value="">모든 과목</option>
          {courses?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      {error && <div className="banner error">{error}</div>}
      {sessions?.length === 0 && (
        <div className="card empty">아직 수업이 없습니다. <Link to="/">녹음을 시작</Link>하거나 <Link to="/upload">파일을 업로드</Link>하세요.</div>
      )}
      {[...grouped.entries()].map(([course, list]) => (
        <section key={course} className="course-group">
          <h2>{course}</h2>
          <div className="session-list">
            {list.map((s) => (
              <Link key={s.id} to={s.status === "recording" ? `/live/${s.id}` : `/sessions/${s.id}`} className="session-row">
                <span className="date">{s.date}{s.seq > 1 ? ` (${s.seq})` : ""}</span>
                <span className={`lang lang-${s.language}`}>{s.language.toUpperCase()}</span>
                <span className="badge">{SOURCE_LABELS[s.source]}</span>
                <span className="muted">{s.duration_s ? fmtTime(s.duration_s * 1000) : ""}</span>
                <span className={`status status-${s.status}`}>{STATUS_LABELS[s.status]}</span>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
