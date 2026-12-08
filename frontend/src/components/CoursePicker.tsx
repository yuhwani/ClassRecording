import { useState } from "react";
import { api } from "../api/client";
import type { Course, Lang } from "../api/types";

interface Props {
  courses: Course[];
  value: number | null;
  onChange: (course: Course) => void;
  onCreated: (course: Course) => void;
}

export function CoursePicker({ courses, value, onChange, onCreated }: Props) {
  const [adding, setAdding] = useState(courses.length === 0);
  const [name, setName] = useState("");
  const [lang, setLang] = useState<Lang>("ko");
  const [err, setErr] = useState<string | null>(null);

  const create = async () => {
    try {
      const c = await api.createCourse(name, lang);
      onCreated(c);
      setAdding(false);
      setName("");
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  if (adding) {
    return (
      <div className="stack-sm">
        <div className="row">
          <input autoFocus placeholder="과목 이름 (예: 자료구조)" value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && name.trim() && create()} />
          <select value={lang} onChange={(e) => setLang(e.target.value as Lang)} title="주 언어">
            <option value="ko">한국어 수업</option>
            <option value="en">영어 수업</option>
          </select>
          <button className="btn" disabled={!name.trim()} onClick={create}>추가</button>
          {courses.length > 0 && <button className="btn ghost" onClick={() => setAdding(false)}>취소</button>}
        </div>
        {err && <div className="error-text">{err}</div>}
      </div>
    );
  }
  return (
    <div className="row">
      <select value={value ?? ""} onChange={(e) => {
        const c = courses.find((x) => x.id === Number(e.target.value));
        if (c) onChange(c);
      }}>
        <option value="" disabled>과목 선택</option>
        {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <button className="btn ghost" onClick={() => setAdding(true)}>+ 새 과목</button>
    </div>
  );
}
