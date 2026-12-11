import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, fmtTime, today } from "../api/client";
import type { Course, Lang, SessionSummary } from "../api/types";
import { canShareTab, ensureMicPermission, listMics, micBlockedReason, type CaptureSource } from "../audio/capture";
import { recorder } from "../audio/recorder";
import { preopenPopout } from "../components/Popout";
import { DECK_ACCEPT, useDeckDrop } from "../deckDrop";
import { useLoad, useRecorder } from "../hooks";
import { liveWindow } from "../liveWindow";
import { Icon } from "../components/Icon";

/**
 * 실시간 녹음: folders (one per course) that can be made, renamed and deleted. Inside a folder,
 * 녹음 시작 records into it. The open folder is in the URL (?folder=<id>).
 */

/** "12월 9일 (수)" */
const dayLabel = (date: string) =>
  new Date(`${date}T00:00`).toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "short" });

export function StartPage() {
  const rec = useRecorder();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const { data: courses, reload } = useLoad(api.courses, []);
  const folderId = Number(params.get("folder")) || null;
  const folder = courses?.find((c) => c.id === folderId) ?? null;
  const recording = rec.active && !!rec.sessionId;

  const openFolder = (id: number | null) => setParams(id ? { folder: String(id) } : {});

  return (
    <div className="page">
      <div className="crumbs">
        <button className={`crumb${folder ? "" : " here"}`} onClick={() => openFolder(null)}>실시간 녹음</button>
        {folder && <><span className="crumb-sep">›</span><span className="crumb here">{folder.name}</span></>}
      </div>

      {recording && (
        <div className="banner live-banner">
          <span className="rec-dot" />
          <strong>녹음 중</strong>
          <span className="muted">다른 녹음은 지금 녹음을 끝낸 뒤에 시작할 수 있습니다.</span>
          <span className="spacer" />
          <button className="btn primary" onClick={() => rec.sessionId && liveWindow.open(rec.sessionId)}>녹음 창 보기</button>
          <button className="btn" onClick={() => nav(`/sessions/${rec.sessionId}`)}>원본 보기</button>
        </div>
      )}

      {!courses ? "불러오는 중…"
        : folderId && !folder ? (
          <div className="card empty">폴더가 없습니다. <button className="btn tiny" onClick={() => openFolder(null)}>폴더 목록</button></div>
        ) : folder ? (
          <FolderView key={folder.id} folder={folder} recording={recording} onChanged={reload}
            onDeleted={() => { openFolder(null); reload(); }} />
        ) : (
          <FolderGrid courses={courses} onOpen={openFolder} onChanged={reload} />
        )}
    </div>
  );
}

// ----------------------------------------------------------------------------- folder list

function FolderGrid({ courses, onOpen, onChanged }: { courses: Course[]; onOpen: (id: number) => void; onChanged: () => void }) {
  const [adding, setAdding] = useState(courses.length === 0);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
      onChanged();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    }
  };

  const remove = (c: Course) => {
    const n = c.session_count ?? 0;
    if (!confirm(`'${c.name}' 폴더${n ? `와 안에 있는 녹음 ${n}개(원본·요약·정리 노트 포함)` : ""}를 지울까요? 되돌릴 수 없습니다.`)) return;
    void run(() => api.deleteCourse(c.id));
  };

  return (
    <>
      <div className="page-head">
        <h1>실시간 녹음</h1>
        <button className="btn primary" onClick={() => setAdding(true)}>＋ 새 폴더</button>
      </div>
      {err && <div className="banner error">{err}</div>}
      <div className="folder-grid">
        {adding && (
          <FolderForm title="새 폴더" submit="만들기" onCancel={courses.length ? () => setAdding(false) : undefined}
            onSubmit={async (name, language) => {
              if (await run(() => api.createCourse(name, language))) setAdding(false);
            }} />
        )}
        {courses.map((c) => renaming === c.id ? (
          <FolderForm key={c.id} title="이름 바꾸기" submit="저장" initialName={c.name} initialLang={c.language}
            onCancel={() => setRenaming(null)}
            onSubmit={async (name, language) => {
              if (await run(() => api.patchCourse(c.id, { name, language }))) setRenaming(null);
            }} />
        ) : (
          <div key={c.id} className="folder-card" role="button" tabIndex={0} onClick={() => onOpen(c.id)}
            onKeyDown={(e) => e.key === "Enter" && onOpen(c.id)}>
            <div className="folder-icon"><Icon name="folder" size={22} /></div>
            <div className="folder-name">{c.name}</div>
            <div className="muted small">
              {c.session_count ? `녹음 ${c.session_count}개 · 최근 ${dayLabel(c.last_date!)}` : "비어 있음"}
            </div>
            <span className={`lang lang-${c.language} folder-lang`}>{c.language === "ko" ? "한국어" : "영어"}</span>
            <div className="folder-actions" onClick={(e) => e.stopPropagation()}>
              <button className="btn tiny ghost" onClick={() => setRenaming(c.id)} title="이름 바꾸기"><Icon name="pencil" size={14} /></button>
              <button className="btn tiny ghost" onClick={() => remove(c)} title="삭제"><Icon name="trash" size={14} /></button>
            </div>
          </div>
        ))}
      </div>
      {courses.length === 0 && !adding && <div className="card empty">폴더가 없습니다. ＋ 새 폴더로 과목 폴더를 만드세요.</div>}
    </>
  );
}

function FolderForm({ title, submit, initialName = "", initialLang = "ko", onSubmit, onCancel }: {
  title: string; submit: string; initialName?: string; initialLang?: Lang;
  onSubmit: (name: string, language: Lang) => void; onCancel?: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [lang, setLang] = useState<Lang>(initialLang);
  return (
    <form className="folder-card editing" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSubmit(name.trim(), lang); }}>
      <div className="muted small">{title}</div>
      <input autoFocus placeholder="폴더 이름 (예: 자료구조)" value={name} onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && onCancel?.()} />
      <select value={lang} onChange={(e) => setLang(e.target.value as Lang)} title="주로 쓰는 언어">
        <option value="ko">한국어 수업</option>
        <option value="en">영어 수업</option>
      </select>
      <div className="row">
        <button type="submit" className="btn primary tiny" disabled={!name.trim()}>{submit}</button>
        {onCancel && <button type="button" className="btn tiny ghost" onClick={onCancel}>취소</button>}
      </div>
    </form>
  );
}

// ----------------------------------------------------------------------------- inside a folder

function FolderView({ folder, recording, onChanged, onDeleted }: {
  folder: Course; recording: boolean; onChanged: () => void; onDeleted: () => void;
}) {
  const nav = useNavigate();
  const { data: sessions } = useLoad(() => api.sessions(folder.id), [folder.id]);
  const [renaming, setRenaming] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const remove = async () => {
    const n = folder.session_count ?? 0;
    if (!confirm(`'${folder.name}' 폴더${n ? `와 안에 있는 녹음 ${n}개(원본·요약·정리 노트 포함)` : ""}를 지울까요? 되돌릴 수 없습니다.`)) return;
    try {
      await api.deleteCourse(folder.id);
      onDeleted();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <>
      <div className="page-head">
        {renaming ? (
          <FolderForm title="이름 바꾸기" submit="저장" initialName={folder.name} initialLang={folder.language}
            onCancel={() => setRenaming(false)}
            onSubmit={async (name, language) => {
              try {
                await api.patchCourse(folder.id, { name, language });
                setRenaming(false);
                onChanged();
              } catch (e) {
                setErr((e as Error).message);
              }
            }} />
        ) : (
          <h1 className="title-ico"><span className="folder-icon sm"><Icon name="folder" size={18} /></span>{folder.name}</h1>
        )}
        {!renaming && (
          <div className="row">
            <button className="btn" onClick={() => setRenaming(true)}><Icon name="pencil" /> 이름 바꾸기</button>
            <button className="btn danger-outline" onClick={remove}><Icon name="trash" /> 폴더 삭제</button>
          </div>
        )}
      </div>
      {err && <div className="banner error">{err}</div>}

      <div className="folder-layout">
        <NewRecording folder={folder} disabled={recording} />
        <section>
          <h2 className="list-group-title">이 폴더의 녹음 <span className="muted small">{sessions?.length ?? 0}개</span></h2>
          {sessions && sessions.length === 0 && <div className="card empty">아직 녹음이 없습니다. 왼쪽에서 녹음을 시작하세요.</div>}
          {sessions && sessions.length > 0 && (
            <div className="table-wrap">
              <table className="result-table">
                <thead><tr><th>날짜</th><th>길이</th><th className="c">원본</th><th className="c">요약</th><th className="c">정리</th></tr></thead>
                <tbody>
                  {sessions.map((s) => (
                    <tr key={s.id} onClick={() => nav(`/sessions/${s.id}`, { state: { fromList: true } })}>
                      <td className="nowrap">
                        {dayLabel(s.date)}{s.seq > 1 && <span className="muted small"> ({s.seq}번째)</span>}
                        {s.status === "recording" && <span className="status status-recording"> 녹음 중</span>}
                      </td>
                      <td className="nowrap">{s.duration_s ? fmtTime(s.duration_s * 1000) : "-"}</td>
                      <Mark on={!s.original_deleted && s.segment_count > 0} />
                      <Mark on={!!s.has_summary} />
                      <Mark on={!!s.has_notes} />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

const Mark = ({ on }: { on: boolean }) => <td className="c">{on ? <span className="mark-on"><Icon name="check" size={14} /></span> : <span className="doc-off">-</span>}</td>;

function NewRecording({ folder, disabled }: { folder: Course; disabled: boolean }) {
  const nav = useNavigate();
  const [date, setDate] = useState(today());
  const [lang, setLang] = useState<Lang>(folder.language);
  const [source, setSource] = useState<CaptureSource>("mic");
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState<string>("");
  const [deckFile, setDeckFile] = useState<File | null>(null);
  const [deckFolderName, setDeckFolderName] = useState("");
  const { data: folderFiles } = useLoad(() => (folder.materials_subdir ? api.folderMaterials(folder.id) : Promise.resolve([])),
    [folder.id, folder.materials_subdir]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const deckDrop = useDeckDrop((f) => { setDeckFile(f); setDeckFolderName(""); setErr(null); },
    (name) => setErr(`${name}: PDF 또는 PPT 파일만 불러올 수 있습니다.`));

  useEffect(() => {
    if (source !== "mic") return;
    const blocked = micBlockedReason();
    if (blocked) { setErr(blocked); return; }
    ensureMicPermission().then(listMics).then(setMics).catch(() => setErr("마이크 권한을 허용해야 녹음할 수 있습니다."));
  }, [source]);

  const start = async () => {
    setBusy(true);
    setErr(null);
    // The recording screen always opens in its own window. Open it now, inside the click, or the
    // browser blocks it. For tab sharing the share picker comes first (the popup would cover it).
    let popup = source === "mic" ? preopenPopout() : null;
    try {
      // Session first, then capture inside this click (needed for tab sharing permission).
      const s: SessionSummary = await api.createSession({ course_id: folder.id, date, language: lang, source });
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
        alert(`강의자료를 불러오지 못했습니다: ${(e as Error).message}\n녹음 화면에서 다시 불러올 수 있습니다.`);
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

  return (
    <section className="card stack new-rec">
      <h2 className="list-group-title">새 녹음</h2>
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
            <strong><Icon name="mic" /> 마이크</strong>
            <small>강의실 대면 수업</small>
          </button>
          {canShareTab && (
            <button className={`choice-item${source === "tab" ? " on" : ""}`} onClick={() => setSource("tab")}>
              <strong><Icon name="speaker" /> 노트북 소리 (탭 공유)</strong>
              <small>노트북에서 틀어놓은 온라인 강의</small>
            </button>
          )}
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
          {deckFile ? <><Icon name="file" /> {deckFile.name}</> : "PDF·PPT 파일을 여기로 끌어다 놓거나 눌러서 선택"}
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
      <div className="rec-start">
        <button className={`rec-btn record big${busy ? " busy" : ""}`} disabled={busy || disabled} onClick={start}
          aria-label="녹음 시작" title={disabled ? "지금 녹음을 끝낸 뒤에 시작할 수 있습니다" : busy ? "준비 중…" : "녹음 시작"}>
          <Icon name="play" size={28} className="play-nudge" />
        </button>
      </div>
      <small className="muted">녹음과 노트는 이 폴더({folder.name})에 저장됩니다.</small>
    </section>
  );
}
