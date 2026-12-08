import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, today } from "../api/client";
import type { Course, Lang } from "../api/types";
import { CoursePicker } from "../components/CoursePicker";
import { useLoad } from "../hooks";

export function UploadPage() {
  const nav = useNavigate();
  const { data: courses, setData: setCourses } = useLoad(api.courses, []);
  const [course, setCourse] = useState<Course | null>(null);
  const [date, setDate] = useState(today());
  const [lang, setLang] = useState<Lang>("ko");
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const pickFile = (f: File | undefined) => {
    if (!f) return;
    setFile(f);
    if (f.lastModified) {
      const d = new Date(f.lastModified);
      setDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    }
  };

  const submit = async () => {
    if (!course || !file) return;
    setErr(null);
    setProgress(0);
    try {
      const s = await api.upload(file, course.id, date, lang, setProgress);
      nav(`/sessions/${s.id}`);
    } catch (e) {
      setErr((e as Error).message);
      setProgress(null);
    }
  };

  return (
    <div className="page narrow">
      <h1>영상·녹음 파일 업로드</h1>
      <div className="card stack">
        <label className="field">
          <span>과목</span>
          {courses && (
            <CoursePicker courses={courses} value={course?.id ?? null}
              onChange={(c) => { setCourse(c); setLang(c.language); }}
              onCreated={(c) => { setCourses([...courses, c]); setCourse(c); setLang(c.language); }} />
          )}
        </label>
        <div className="grid2">
          <label className="field">
            <span>수업 날짜</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="field">
            <span>주 언어</span>
            <select value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
              <option value="ko">한국어</option>
              <option value="en">영어</option>
            </select>
          </label>
        </div>
        <label className="drop big"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); pickFile(e.dataTransfer.files[0]); }}>
          <input type="file" accept="video/*,audio/*,.mkv" onChange={(e) => pickFile(e.target.files?.[0])} />
          {file ? <><b>{file.name}</b><span className="muted">{(file.size / 1024 / 1024).toFixed(1)} MB</span></>
            : <>영상(mp4, mkv, webm, mov)이나 녹음(mp3, m4a, wav)을 끌어다 놓거나 클릭해서 고르세요</>}
        </label>
        {progress !== null && (
          <div>
            <div className="small">{progress < 1 ? `업로드 중 ${Math.round(progress * 100)}%` : "오디오 추출 중…"}</div>
            <div className="progress"><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>
          </div>
        )}
        {err && <div className="error-text">{err}</div>}
        <button className="btn primary big" disabled={!course || !file || progress !== null} onClick={submit}>
          업로드하고 받아쓰기
        </button>
        <div className="muted small">업로드한 파일은 정밀 받아쓰기로 바로 처리되고, 끝나면 수업 목록에 추가됩니다.</div>
      </div>
    </div>
  );
}
