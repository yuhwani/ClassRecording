import { useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, fmtTime } from "../api/client";
import { AI_LABELS, SOURCE_LABELS, STATUS_LABELS, type AiKind, type SessionDetail } from "../api/types";
import { BackButton } from "../components/BackButton";
import { NoteDoc } from "../components/NoteDoc";
import { Transcript } from "../components/Transcript";
import { TranscriptDoc } from "../components/TranscriptDoc";
import { useLoad, useRecorder } from "../hooks";
import { liveWindow, useLiveWindow } from "../liveWindow";

type Tab = "original" | AiKind;
const TABS: { key: Tab; label: string }[] = [
  { key: "original", label: "원본" },
  { key: "summary", label: AI_LABELS.summary },
  { key: "notes", label: AI_LABELS.notes },
];

const working = (d: SessionDetail) =>
  !!d.job && (d.job.status === "queued" || d.job.status === "running") || ["recording", "recorded", "transcribing"].includes(d.status);

export function SessionDetailPage() {
  const id = Number(useParams().id);
  const nav = useNavigate();
  const rec = useRecorder();
  const liveWin = useLiveWindow();
  const { data: s, error: loadErr, reload, setData } = useLoad(() => api.session(id), [id], working, 3000);
  const { data: settings } = useLoad(api.settings, []);
  const { data: templates } = useLoad(api.templates, []);
  const [showHidden, setShowHidden] = useState(false);
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => (TABS.some((t) => t.key === params.get("tab")) ? params.get("tab") as Tab : "original"));
  const [err, setErr] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement>(null);

  if (loadErr?.includes("수업이 없습니다")) {
    return (
      <div className="page">
        <BackButton />
        <div className="card empty">이 수업 기록이 없습니다. 받아쓴 말이 하나도 없거나 원본을 지워서 남은 내용이 없으면 기록을 자동으로 지웁니다.</div>
      </div>
    );
  }
  if (!s) return <div className="page">{loadErr ? <div className="banner error">{loadErr}</div> : "불러오는 중…"}</div>;
  const job = s.job && s.job.status !== "done" ? s.job : null;
  const jobRunning = !!job && job.status !== "error";
  const transcribing = ["recording", "recorded", "transcribing"].includes(s.status);
  const deleted = !!s.original_deleted;
  const elaborating = jobRunning && s.job?.kind === "elaborate";
  const recording = s.status === "recording";
  const recordingHere = rec.active && rec.sessionId === id; // this window holds the recorder: show its lines at once

  const seek = (ms: number) => {
    if (!audio.current) return;
    audio.current.currentTime = ms / 1000;
    void audio.current.play();
  };

  const elaborate = async () => {
    setErr(null);
    try {
      await api.elaborate(id);
      reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const deleteOriginal = async () => {
    const warn = s.elaborated ? ""
      : "\n아직 구체화하지 않았습니다. 요약·정리가 없어 남는 내용이 없으므로 이 수업 기록도 함께 지워집니다.";
    if (!confirm(`원본(받아쓰기와 녹음 파일)을 삭제할까요? 되돌릴 수 없습니다.${warn}`)) return;
    setErr(null);
    try {
      const r = await api.deleteOriginal(id);
      if ("removed" in r) nav("/sessions", { replace: true });
      else reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const hiddenCount = s.segments.filter((x) => x.excluded).length;
  const hasContent = tab === "original" ? s.segments.length > 0 : !!s.outputs[tab];
  let elaborateHint = "";
  if (!settings?.anthropic_key_set) elaborateHint = "설정에서 Claude API 키를 등록하세요";
  else if (transcribing) elaborateHint = "녹음과 받아쓰기가 끝나면 누를 수 있습니다";

  return (
    <div className="page">
      <BackButton />
      <div className="page-head">
        <div>
          <h1>{s.course_name} · {s.date}{s.seq > 1 ? ` (${s.seq})` : ""}</h1>
          <div className="muted row">
            <span className="badge">{SOURCE_LABELS[s.source]}</span>
            <span>주 언어 {s.language === "ko" ? "한국어" : "영어"}</span>
            {s.duration_s > 0 && <span>{fmtTime(s.duration_s * 1000)}</span>}
            <span className={`status status-${s.status}`}>{STATUS_LABELS[s.status]}</span>
            {s.deck && (
              <a className="small" href={api.deckUrl(s.id, s.deck)} target="_blank" rel="noreferrer">📄 {s.deck}</a>
            )}
          </div>
        </div>
      </div>

      {job && (
        <div className={`banner${job.status === "error" ? " error" : ""}`}>
          {job.message}
          {job.status !== "error" && <div className="progress"><div style={{ width: `${Math.round(job.progress * 100)}%` }} /></div>}
        </div>
      )}
      {err && <div className="banner error">{err}</div>}

      {recording && (
        recordingHere ? (
          <div className="banner live-banner">
            <span className={rec.paused ? "paused-dot" : "rec-dot"}>{rec.paused ? "⏸" : ""}</span>
            <strong>{rec.paused ? "일시정지" : "녹음 중"} {fmtTime(rec.elapsedMs)}</strong>
            <span className="muted">녹음 화면은 새 창에 있습니다. 이 창에서는 다른 페이지로 가도 녹음이 계속되고, 원본이 아래에 실시간으로 쌓입니다.</span>
            <span className="spacer" />
            <button className="btn primary" onClick={() => liveWindow.open(id)}>{liveWin === id ? "녹음 창 보기" : "녹음 창 열기"}</button>
          </div>
        ) : (
          <div className="banner">
            녹음이 멈춘 상태입니다 (녹음하던 창을 닫았거나 새로고침했습니다). 녹음 화면에서 이어서 녹음하거나 끝낼 수 있습니다.
            <button className="btn tiny" onClick={() => nav(`/live/${id}`)}>녹음 화면 열기</button>
          </div>
        )
      )}
      {s.audio_available && !deleted && !recording && <audio ref={audio} controls src={`/api/sessions/${id}/audio`} className="player" />}

      <div className="doc-tabs">
        {TABS.map((t) => (
          <button key={t.key} className={tab === t.key ? "on" : ""} onClick={() => setTab(t.key)}>
            {t.label}
            {t.key !== "original" && s.outputs[t.key as AiKind] && <span className="dot-done" title="만들어짐" />}
          </button>
        ))}
        <span className="spacer" />
        <a className={`btn tiny${hasContent ? "" : " disabled-link"}`} href={hasContent ? api.downloadUrl(id, tab) : undefined}
          download aria-disabled={!hasContent}>⬇ .txt 다운로드</a>
      </div>

      {tab === "original" && (
        <>
          <div className="doc-actions">
            <button className="btn primary" onClick={elaborate}
              disabled={s.elaborated || elaborating || deleted || transcribing || jobRunning || !settings?.anthropic_key_set}
              title={elaborateHint}>
              {s.elaborated ? "✓ 구체화 완료" : elaborating ? "구체화 중…" : "✨ 구체화 시작"}
            </button>
            <button className="btn danger-outline" onClick={deleteOriginal} disabled={deleted || transcribing || jobRunning}>
              {deleted ? "✓ 원본 삭제됨" : "🗑 원본 삭제"}
            </button>
            <span className="muted small">
              {s.elaborated ? "요약 노트와 정리 노트가 만들어졌습니다."
                : elaborateHint || "누르면 Claude가 원본과 강의자료로 요약 노트와 정리 노트를 채웁니다 (한 번만)."}
            </span>
          </div>
          {deleted ? (
            <div className="card empty">원본을 삭제했습니다. 요약 노트와 정리 노트는 남아 있습니다.</div>
          ) : (
            <>
              {transcribing && s.segments[0]?.source === "live" && (
                <div className="muted small">지금은 실시간 받아쓰기본입니다. 정밀 받아쓰기가 끝나면 바뀝니다.</div>
              )}
              {hiddenCount > 0 && (
                <div className="row small hidden-bar">
                  <span className="muted">
                    교수님이 아닌 목소리와 수업과 무관한 내용 {hiddenCount}문장을 숨겼습니다. 원본 다운로드와 노트에서도 빠집니다.
                  </span>
                  <label className="toggle toggle-hidden">
                    <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} />
                    숨긴 문장 보기
                  </label>
                </div>
              )}
              {recording ? (
                <Transcript segments={recordingHere ? rec.segments : s.segments} partial={recordingHere ? rec.partial : null}
                  bookmarks={s.bookmarks} autoScroll />
              ) : (
              <TranscriptDoc segments={s.segments} bookmarks={s.bookmarks} onSeek={s.audio_available ? seek : undefined}
                showHidden={showHidden} editable={!transcribing}
                onSegmentUpdate={(seg) => setData({ ...s, segments: s.segments.map((x) => (x.id === seg.id ? seg : x)) })} />
              )}
            </>
          )}
        </>
      )}

      {tab !== "original" && (
        s.outputs[tab] ? (
          <NoteDoc markdown={s.outputs[tab]?.markdown ?? ""} meta={
            <div className="muted small">
              {s.outputs[tab]?.model} · {s.outputs[tab]?.created_at} · ${s.outputs[tab]?.cost_usd.toFixed(3)}
            </div>} />
        ) : (
          <article className="markdown template">
            <div className="muted small">
              {elaborating ? "만드는 중입니다…" : "아직 비어 있습니다. 원본 탭에서 '구체화 시작'을 누르면 채워집니다."}
            </div>
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{templates?.[tab] ?? ""}</ReactMarkdown>
          </article>
        )
      )}
    </div>
  );
}
