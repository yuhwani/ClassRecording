import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, today } from "../api/client";
import type { Course, Lang } from "../api/types";
import { ensureMicPermission, listMics, type CaptureSource } from "../audio/capture";
import { recorder } from "../audio/recorder";
import { CoursePicker } from "../components/CoursePicker";
import { useLoad, useRecorder } from "../hooks";

export function StartPage() {
  const nav = useNavigate();
  const rec = useRecorder();
  const { data: courses, setData: setCourses } = useLoad(api.courses, []);
  const [course, setCourse] = useState<Course | null>(null);
  const [date, setDate] = useState(today());
  const [lang, setLang] = useState<Lang>("ko");
  const [source, setSource] = useState<CaptureSource>("mic");
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (source !== "mic") return;
    ensureMicPermission().then(listMics).then(setMics).catch(() => setErr("마이크 권한을 허용해야 녹음할 수 있습니다."));
  }, [source]);

  const pick = (c: Course) => {
    setCourse(c);
    setLang(c.language);
  };

  const start = async () => {
    if (!course) return;
    setBusy(true);
    setErr(null);
    try {
      // Session first, then capture inside this click (needed for tab sharing permission).
      const s = await api.createSession({ course_id: course.id, date, language: lang, source });
      try {
        await recorder.start(s.id, source, [], micId || undefined);
      } catch (e) {
        await api.stop(s.id).catch(() => undefined);
        throw e;
      }
      nav(`/live/${s.id}`);
    } catch (e) {
      const msg = (e as Error).message;
      setErr(msg.includes("Permission") || msg.includes("NotAllowed") ? "권한이 거부되었거나 공유를 취소했습니다." : msg);
    } finally {
      setBusy(false);
    }
  };

  if (rec.active && rec.sessionId) {
    return (
      <div className="page">
        <h1>녹음 시작</h1>
        <div className="card">
          <p>지금 녹음 중인 수업이 있습니다.</p>
          <button className="btn" onClick={() => nav(`/live/${rec.sessionId}`)}>녹음 화면으로 가기</button>
        </div>
      </div>
    );
  }

  return (
    <div className="page narrow">
      <h1>녹음 시작</h1>
      <div className="card stack">
        <label className="field">
          <span>과목</span>
          {courses && (
            <CoursePicker courses={courses} value={course?.id ?? null} onChange={pick}
              onCreated={(c) => { setCourses([...courses, c]); pick(c); }} />
          )}
        </label>
        <div className="grid2">
          <label className="field">
            <span>날짜</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="field">
            <span>주 언어</span>
            <select value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
              <option value="ko">한국어</option>
              <option value="en">영어</option>
            </select>
            <small>수업 중 다른 언어로 바뀌면 자동으로 감지합니다.</small>
          </label>
        </div>
        <div className="field">
          <span>소리 가져올 곳</span>
          <div className="choice">
            <button className={`choice-item${source === "mic" ? " on" : ""}`} onClick={() => setSource("mic")}>
              <strong>🎙️ 마이크</strong>
              <small>강의실 대면 수업</small>
            </button>
            <button className={`choice-item${source === "tab" ? " on" : ""}`} onClick={() => setSource("tab")}>
              <strong>🔊 노트북 소리 (탭 공유)</strong>
              <small>노트북에서 틀어놓은 온라인 강의</small>
            </button>
          </div>
        </div>
        {source === "mic" && mics.length > 0 && (
          <label className="field">
            <span>마이크</span>
            <select value={micId} onChange={(e) => setMicId(e.target.value)}>
              <option value="">기본 마이크</option>
              {mics.map((m) => <option key={m.deviceId} value={m.deviceId}>{m.label || m.deviceId}</option>)}
            </select>
          </label>
        )}
        {source === "tab" && (
          <div className="hint">
            시작하면 공유할 화면을 고르는 창이 뜹니다. <b>강의 영상이 열린 탭</b>을 고르고 <b>'탭 오디오도 공유'</b>를 켜두세요.
            노트북은 음소거해도 됩니다. 단, 영상 플레이어의 음소거 버튼은 누르지 마세요.
          </div>
        )}
        {err && <div className="error-text">{err}</div>}
        <button className="btn primary big" disabled={!course || busy} onClick={start}>
          {busy ? "준비 중…" : "● 녹음 시작"}
        </button>
      </div>
    </div>
  );
}
