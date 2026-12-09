import { Fragment, useEffect, useRef, useState } from "react";
import { api, fmtTime } from "../api/client";
import { HIDDEN_LABELS, type Bookmark, type Lang, type Segment } from "../api/types";
import { Icon } from "./Icon";

interface Props {
  segments: Segment[];
  partial?: { text: string; lang: Lang } | null;
  bookmarks?: Bookmark[];
  autoScroll?: boolean;
  onSegmentUpdate?: (s: Segment) => void;
  onSeek?: (ms: number) => void;
  currentSlide?: string | null; // slide for the in-progress (partial) line
  showHidden?: boolean;         // show lines hidden as other voices / off-topic (greyed, restorable)
  editable?: boolean;           // allow hiding / restoring lines
}

export function Transcript({ segments, partial, bookmarks = [], autoScroll, onSegmentUpdate, onSeek, currentSlide,
  showHidden = false, editable = false }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const visible = showHidden ? segments : segments.filter((s) => !s.excluded);

  useEffect(() => {
    if (autoScroll && follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [segments.length, partial?.text, autoScroll, follow]);

  const onScroll = () => {
    const el = box.current;
    if (el) setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
  };

  const run = async (s: Segment, fn: () => Promise<Segment>) => {
    setBusy(s.id);
    setErr(null);
    try {
      onSegmentUpdate?.({ ...s, ...(await fn()) });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const starred = (s: Segment) => bookmarks.some((b) => b.at_ms >= s.start_ms - 2000 && b.at_ms <= s.end_ms + 2000);

  return (
    <div className="transcript" ref={box} onScroll={onScroll}>
      {visible.length === 0 && !partial && <div className="empty">아직 받아쓴 내용이 없습니다.</div>}
      {visible.map((s, i) => (
        <Fragment key={s.id}>
        {s.slide && s.slide !== visible[i - 1]?.slide && <div className="slide-head">[ {s.slide} ]</div>}
        <SegRow s={s} starred={starred(s)} busy={busy === s.id} editable={editable} onSeek={onSeek}
          onRun={(fn) => run(s, fn)} />
        </Fragment>
      ))}
      {partial && currentSlide && currentSlide !== visible[visible.length - 1]?.slide && (
        <div className="slide-head">[ {currentSlide} ]</div>
      )}
      {partial && (
        <div className="seg partial">
          <span className="ts">…</span>
          <span className={`lang lang-${partial.lang}`}>{partial.lang.toUpperCase()}</span>
          <div className="seg-body"><div className="seg-text">{partial.text}</div></div>
        </div>
      )}
      {err && <div className="error-text">{err}</div>}
      {autoScroll && !follow && (
        <button className="btn tiny follow" onClick={() => setFollow(true)}><Icon name="arrowDown" size={14} /> 최신 자막으로</button>
      )}
    </div>
  );
}

export interface SegRowProps {
  s: Segment;
  starred: boolean;
  busy: boolean;
  editable: boolean;
  onSeek?: (ms: number) => void;
  onRun: (fn: () => Promise<Segment>) => void;
  highlight?: string;
}

/** One transcript line: time (click to play), language, text, tags, translate / hide buttons. */
export function SegRow({ s, starred, busy, editable, onSeek, onRun, highlight }: SegRowProps) {
  return (
    <div className={`seg${starred ? " starred" : ""}${s.excluded ? " hidden-seg" : ""}`}>
      <button className="ts" onClick={() => onSeek?.(s.start_ms)} disabled={!onSeek} title={onSeek ? "이 시점부터 재생" : undefined}>
        {fmtTime(s.start_ms)}
      </button>
      <span className={`lang lang-${s.lang}`}>{s.lang.toUpperCase()}</span>
      <div className="seg-body">
        {(s.excluded || s.speaker === "other") && (
          <div className="seg-tags">
            {s.speaker === "other" && <span className="tag">다른 목소리</span>}
            {s.excluded && <span className="tag warn">숨김 · {HIDDEN_LABELS[s.excluded]}</span>}
            {s.excluded_note && <span className="muted small">{s.excluded_note}</span>}
          </div>
        )}
        <div className="seg-text">{highlight ? <Highlight text={s.text} q={highlight} /> : s.text}</div>
        {s.text_ko && <div className="seg-ko">{s.text_ko}</div>}
      </div>
      <div className="seg-actions">
        {s.lang !== "ko" && !s.text_ko && !s.excluded && (
          <button className="btn tiny ghost" onClick={() => onRun(() => api.translateSegment(s.id))} disabled={busy}>
            {busy ? "번역 중…" : "번역"}
          </button>
        )}
        {editable && s.source === "refined" && (
          s.excluded
            ? <button className="btn tiny" onClick={() => onRun(() => api.hideSegment(s.id, false))} disabled={busy}>되살리기</button>
            : <button className="btn tiny ghost hide-btn" onClick={() => onRun(() => api.hideSegment(s.id, true))} disabled={busy}
                title="원본과 노트에서 이 문장을 뺍니다">숨기기</button>
        )}
      </div>
    </div>
  );
}

/** text with every (case-insensitive) occurrence of q marked */
export function Highlight({ text, q }: { text: string; q: string }) {
  const esc = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${esc})`, "gi"));
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</>;
}
