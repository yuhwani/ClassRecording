import { Fragment, useEffect, useRef, useState } from "react";
import { api, fmtTime } from "../api/client";
import type { Bookmark, Lang, Segment } from "../api/types";

interface Props {
  segments: Segment[];
  partial?: { text: string; lang: Lang } | null;
  bookmarks?: Bookmark[];
  autoScroll?: boolean;
  onSegmentUpdate?: (s: Segment) => void;
  onSeek?: (ms: number) => void;
  currentSlide?: string | null; // slide for the in-progress (partial) line
}

export function Transcript({ segments, partial, bookmarks = [], autoScroll, onSegmentUpdate, onSeek, currentSlide }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (autoScroll && follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [segments.length, partial?.text, autoScroll, follow]);

  const onScroll = () => {
    const el = box.current;
    if (el) setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
  };

  const translate = async (s: Segment) => {
    setBusy(s.id);
    setErr(null);
    try {
      onSegmentUpdate?.(await api.translateSegment(s.id));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const starred = (s: Segment) => bookmarks.some((b) => b.at_ms >= s.start_ms - 2000 && b.at_ms <= s.end_ms + 2000);

  return (
    <div className="transcript" ref={box} onScroll={onScroll}>
      {segments.length === 0 && !partial && <div className="empty">아직 받아쓴 내용이 없습니다.</div>}
      {segments.map((s, i) => (
        <Fragment key={s.id}>
        {s.slide && s.slide !== segments[i - 1]?.slide && <div className="slide-head">[ {s.slide} ]</div>}
        <div className={`seg${starred(s) ? " starred" : ""}`}>
          <button className="ts" onClick={() => onSeek?.(s.start_ms)} disabled={!onSeek} title={onSeek ? "이 시점부터 재생" : undefined}>
            {fmtTime(s.start_ms)}
          </button>
          <span className={`lang lang-${s.lang}`}>{s.lang.toUpperCase()}</span>
          <div className="seg-body">
            <div className="seg-text">{s.text}</div>
            {s.text_ko && <div className="seg-ko">{s.text_ko}</div>}
          </div>
          {s.lang !== "ko" && !s.text_ko && (
            <button className="btn tiny ghost" onClick={() => translate(s)} disabled={busy === s.id}>
              {busy === s.id ? "번역 중…" : "번역"}
            </button>
          )}
        </div>
        </Fragment>
      ))}
      {partial && currentSlide && currentSlide !== segments[segments.length - 1]?.slide && (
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
        <button className="btn tiny follow" onClick={() => setFollow(true)}>↓ 최신 자막으로</button>
      )}
    </div>
  );
}
