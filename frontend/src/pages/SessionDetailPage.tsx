import { useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useParams } from "react-router-dom";
import { api, fmtTime } from "../api/client";
import { AI_LABELS, SOURCE_LABELS, STATUS_LABELS, type AiKind, type SessionDetail } from "../api/types";
import { Transcript } from "../components/Transcript";
import { useLoad } from "../hooks";

const KINDS: AiKind[] = ["correction", "translation", "summary", "key_points", "exam_prep"];
type Tab = "transcript" | AiKind;

const working = (d: SessionDetail) =>
  !!d.job && (d.job.status === "queued" || d.job.status === "running") || ["recorded", "transcribing"].includes(d.status);

export function SessionDetailPage() {
  const id = Number(useParams().id);
  const { data: s, reload, setData } = useLoad(() => api.session(id), [id], working, 3000);
  const { data: settings } = useLoad(api.settings, []);
  const [tab, setTab] = useState<Tab>("transcript");
  const audio = useRef<HTMLAudioElement>(null);

  if (!s) return <div className="page">불러오는 중…</div>;
  const job = s.job && s.job.status !== "done" ? s.job : null;
  const transcribing = ["recorded", "transcribing"].includes(s.status);

  const seek = (ms: number) => {
    if (!audio.current) return;
    audio.current.currentTime = ms / 1000;
    void audio.current.play();
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{s.course_name} · {s.date}{s.seq > 1 ? ` (${s.seq})` : ""}</h1>
          <div className="muted row">
            <span className="badge">{SOURCE_LABELS[s.source]}</span>
            <span>주 언어 {s.language === "ko" ? "한국어" : "영어"}</span>
            {s.duration_s > 0 && <span>{fmtTime(s.duration_s * 1000)}</span>}
            <span className={`status status-${s.status}`}>{STATUS_LABELS[s.status]}</span>
          </div>
        </div>
      </div>

      {job && (
        <div className={`banner${job.status === "error" ? " error" : ""}`}>
          {job.message}
          {job.status !== "error" && <div className="progress"><div style={{ width: `${Math.round(job.progress * 100)}%` }} /></div>}
        </div>
      )}

      {s.audio_available && <audio ref={audio} controls src={`/api/sessions/${id}/audio`} className="player" />}

      <div className="detail-grid">
        <div className="detail-main">
          <div className="tabs">
            <button className={tab === "transcript" ? "on" : ""} onClick={() => setTab("transcript")}>
              받아쓰기{s.segments[0]?.source === "live" && transcribing ? " (실시간본)" : ""}
            </button>
            {KINDS.map((k) => (
              <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)} disabled={!s.outputs[k]}>
                {AI_LABELS[k]}
              </button>
            ))}
          </div>
          {tab === "transcript" ? (
            <Transcript segments={s.segments} bookmarks={s.bookmarks} onSeek={s.audio_available ? seek : undefined}
              onSegmentUpdate={(seg) => setData({ ...s, segments: s.segments.map((x) => (x.id === seg.id ? seg : x)) })} />
          ) : (
            <article className="markdown">
              <div className="muted small">
                {s.outputs[tab]?.model} · {s.outputs[tab]?.created_at} · ${s.outputs[tab]?.cost_usd.toFixed(3)}
              </div>
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{s.outputs[tab]?.markdown ?? ""}</ReactMarkdown>
            </article>
          )}
        </div>
        <aside className="detail-side">
          <AiPanel session={s} keySet={!!settings?.anthropic_key_set} disabled={transcribing || !!job}
            onStarted={reload} />
          <MaterialsPanel session={s} onChanged={reload} />
        </aside>
      </div>
    </div>
  );
}

function AiPanel({ session, keySet, disabled, onStarted }: {
  session: SessionDetail; keySet: boolean; disabled: boolean; onStarted: () => void;
}) {
  const hasNonKo = session.segments.some((x) => x.lang !== "ko");
  const [kinds, setKinds] = useState<AiKind[]>(KINDS.filter((k) => k !== "translation" || hasNonKo));
  const [est, setEst] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const toggle = (k: AiKind) => {
    setEst(null);
    setKinds((x) => (x.includes(k) ? x.filter((y) => y !== k) : [...x, k]));
  };

  const estimate = async () => {
    setErr(null);
    setBusy(true);
    try {
      const e = await api.estimate(session.id, kinds);
      setEst(`예상 비용 약 $${e.usd.toFixed(2)} (입력 ${e.input_tokens.toLocaleString()} / 출력 약 ${e.output_tokens.toLocaleString()} 토큰)`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const run = async (list: AiKind[]) => {
    setErr(null);
    try {
      await api.runAi(session.id, list);
      onStarted();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="card stack-sm">
      <h3>Claude로 정리하기</h3>
      {!keySet && <div className="hint">설정에서 Claude API 키를 등록하면 사용할 수 있습니다.</div>}
      {KINDS.map((k) => (
        <label key={k} className="check">
          <input type="checkbox" checked={kinds.includes(k)} onChange={() => toggle(k)} />
          {AI_LABELS[k]}
          {session.outputs[k] && <span className="muted small"> · 완료됨</span>}
          {k === "translation" && !hasNonKo && <span className="muted small"> · 영어 구간 없음</span>}
        </label>
      ))}
      {est && <div className="small">{est}</div>}
      {err && <div className="error-text">{err}</div>}
      <div className="row">
        <button className="btn ghost" disabled={!keySet || disabled || busy || kinds.length === 0} onClick={estimate}>비용 보기</button>
        <button className="btn primary" disabled={!keySet || disabled || kinds.length === 0} onClick={() => run(kinds)}>선택 실행</button>
      </div>
      <button className="btn" disabled={!keySet || disabled} onClick={() => run(KINDS.filter((k) => k !== "translation" || hasNonKo))}>
        전체 정리
      </button>
      {disabled && <div className="muted small">받아쓰기나 다른 작업이 끝나면 실행할 수 있습니다.</div>}
    </div>
  );
}

function MaterialsPanel({ session, onChanged }: { session: SessionDetail; onChanged: () => void }) {
  const { data: folderFiles } = useLoad(() => api.folderMaterials(session.course_id), [session.course_id]);
  const [err, setErr] = useState<string | null>(null);
  const have = new Set(session.materials.map((m) => m.name));

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setErr(null);
    try {
      await api.uploadMaterials(session.id, [...files]);
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const link = async (name: string) => {
    try {
      await api.linkMaterials(session.id, [name]);
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="card stack-sm">
      <h3>강의자료</h3>
      <div className="muted small">교정·정리할 때 Claude가 함께 참고합니다. (PDF, 이미지, 텍스트)</div>
      {session.materials.map((m) => <div key={m.name} className="file">📄 {m.name}</div>)}
      <label className="drop">
        <input type="file" multiple accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.pptx,.docx" onChange={(e) => upload(e.target.files)} />
        파일 선택 또는 끌어다 놓기
      </label>
      {folderFiles && folderFiles.length > 0 && (
        <>
          <div className="muted small">과목 자료 폴더</div>
          {folderFiles.map((f) => (
            <div key={f.name} className="file row">
              <span>📁 {f.name}</span>
              {have.has(f.name) ? <span className="muted small">추가됨</span>
                : <button className="btn tiny ghost" onClick={() => link(f.name)}>추가</button>}
            </div>
          ))}
        </>
      )}
      {err && <div className="error-text">{err}</div>}
    </div>
  );
}
