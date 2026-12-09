import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, today } from "../api/client";
import type { Course, Lang } from "../api/types";
import { ensureMicPermission, listMics, type CaptureSource } from "../audio/capture";
import { recorder } from "../audio/recorder";
import { CoursePicker } from "../components/CoursePicker";
import { preopenPopout } from "../components/Popout";
import { liveWindow } from "../liveWindow";
import { DECK_ACCEPT, useDeckDrop } from "../deckDrop";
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
  const [deckFile, setDeckFile] = useState<File | null>(null);
  const [deckFolderName, setDeckFolderName] = useState("");
  const { data: folderFiles } = useLoad(() => (course?.materials_subdir ? api.folderMaterials(course.id) : Promise.resolve([])),
    [course?.id, course?.materials_subdir]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const deckDrop = useDeckDrop((f) => { setDeckFile(f); setDeckFolderName(""); setErr(null); },
    (name) => setErr(`${name}: PDF 또는 PPT 파일만 불러올 수 있습니다.`));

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
    // The recording screen always opens in its own window. Open it now, inside the click, or the
    // browser blocks it. For tab sharing the share picker comes first (the popup would cover it).
    let popup = source === "mic" ? preopenPopout() : null;
    try {
      // Session first, then capture inside this click (needed for tab sharing permission).
      const s = await api.createSession({ course_id: course.id, date, language: lang, source });
      try {
        await recorder.start(s.id, source, [], micId || undefined);
      } catch (e) {
        await api.stop(s.id).catch(() => undefined);
        throw e;
      }
      // Capture is running; load the deck afterwards (a failure here doesn't stop the recording).
      try {
        if (deckFile) await api.uploadDeck(s.id, deckFile);
        else if (deckFolderName) await api.linkDeck(s.id, deckFolderName);
      } catch (e) {
        alert(`강의자료를 불러오지 못했습니다: ${(e as Error).message}
녹음 화면에서 다시 불러올 수 있습니다.`);
      }
      if (source === "tab") popup = preopenPopout();
      // recording screen in its own window; this window shows the session (원본 as it is written)
      if (popup) {
        liveWindow.adopt(s.id);
        nav(`/sessions/${s.id}`);
      } else {
        nav(`/live/${s.id}`);
      }
    } catch (e) {
      popup?.close();
      const msg = (e as Error).message;
      setErr(msg.includes("Permission") || msg.includes("NotAllowed") ? "권한이 거부되었거나 공유를 취소했습니다." : msg);
    } finally {
      setBusy(false);
    }
  };

  if (rec.active && rec.sessionId) {
    return (
      <div className="page">
        <h1>실시간 녹음</h1>
        <div className="card stack-sm">
          <p>지금 녹음 중인 수업이 있습니다.</p>
          <div className="row">
            <button className="btn primary" onClick={() => rec.sessionId && liveWindow.open(rec.sessionId)}>녹음 창 보기</button>
            <button className="btn" onClick={() => nav(`/sessions/${rec.sessionId}`)}>원본 보기</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page narrow">
      <h1>실시간 녹음</h1>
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
        <div className="field">
          <span>강의자료 불러오기 <small>(선택)</small></span>
          <label className={`drop${deckDrop.over ? " over" : ""}`} {...deckDrop.handlers}>
            <input type="file" accept={DECK_ACCEPT}
              onChange={(e) => { setDeckFile(e.target.files?.[0] ?? null); setDeckFolderName(""); }} />
            {deckFile ? `📄 ${deckFile.name}` : "PDF·PPT 파일을 여기로 끌어다 놓거나 눌러서 선택"}
          </label>
          {folderFiles && folderFiles.length > 0 && (
            <select value={deckFolderName} onChange={(e) => { setDeckFolderName(e.target.value); setDeckFile(null); }}>
              <option value="">과목 자료 폴더에서 고르기…</option>
              {folderFiles.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
            </select>
          )}
          <small>불러오면 왼쪽에 자료, 오른쪽에 자막이 나오고, 넘기는 페이지가 [ 7-12 ]처럼 자막에 함께 저장됩니다.
            파일 이름의 숫자(예: Chapter7.pdf → 7)가 챕터 표시가 되며, 녹음 화면에서 바꿀 수 있습니다. 없어도 녹음은 됩니다.</small>
        </div>
        {err && <div className="error-text">{err}</div>}
        <button className="btn primary big" disabled={!course || busy} onClick={start}>
          {busy ? "준비 중…" : "● 실시간 녹음 시작"}
        </button>
      </div>
    </div>
  );
}
