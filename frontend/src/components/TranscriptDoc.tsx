import { useMemo, useState } from "react";
import { fmtTime } from "../api/client";
import type { Bookmark, Segment } from "../api/types";
import { SegRow } from "./Transcript";
import { Icon } from "./Icon";

/**
 * The 원본 of a finished lecture, made for 1-2 hour transcripts: lines grouped by slide (or by
 * 10 minutes when no deck was used), each group folds, a table of contents on the left jumps to
 * a group, and a search box narrows the lines to those containing the words.
 */
interface Props {
  segments: Segment[];
  bookmarks: Bookmark[];
  onSeek?: (ms: number) => void;
  showHidden: boolean;
  editable: boolean;
  onSegmentUpdate: (s: Segment) => void;
}

interface Group { key: string; title: string; start: number; end: number; segs: Segment[] }

const BLOCK_MS = 10 * 60_000;
const OPEN_ALL_UP_TO = 6; // groups; longer transcripts start folded

function groupSegments(segs: Segment[]): Group[] {
  const bySlide = segs.some((s) => s.slide);
  const groups: Group[] = [];
  for (const s of segs) {
    const id = bySlide ? (s.slide ?? "") : String(Math.floor(s.start_ms / BLOCK_MS));
    const last = groups[groups.length - 1];
    if (last && last.key.split("@")[0] === id) {
      last.segs.push(s);
      last.end = s.end_ms;
      continue;
    }
    const block = Math.floor(s.start_ms / BLOCK_MS) * BLOCK_MS;
    const title = bySlide ? (s.slide ? `[ ${s.slide} ]` : "자료 없음") : `${fmtTime(block)} ~ ${fmtTime(block + BLOCK_MS)}`;
    groups.push({ key: `${id}@${s.start_ms}`, title, start: s.start_ms, end: s.end_ms, segs: [s] });
  }
  return groups;
}

export function TranscriptDoc({ segments, bookmarks, onSeek, showHidden, editable, onSegmentUpdate }: Props) {
  const visible = useMemo(() => (showHidden ? segments : segments.filter((s) => !s.excluded)), [segments, showHidden]);
  const groups = useMemo(() => groupSegments(visible), [visible]);
  const [open, setOpen] = useState<Set<string> | "all" | "none">(() => (groups.length <= OPEN_ALL_UP_TO ? "all" : "none"));
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const shown = useMemo(() => {
    if (!q) return groups;
    return groups
      .map((g) => ({ ...g, segs: g.segs.filter((s) => s.text.toLowerCase().includes(q) || s.text_ko?.toLowerCase().includes(q)) }))
      .filter((g) => g.segs.length > 0);
  }, [groups, q]);
  const hits = q ? shown.reduce((n, g) => n + g.segs.length, 0) : 0;

  const isOpen = (k: string) => !!q || open === "all" || (open !== "none" && open.has(k));
  const toggle = (k: string) => {
    const cur = open === "all" ? new Set(groups.map((g) => g.key)) : open === "none" ? new Set<string>() : new Set(open);
    if (cur.has(k)) cur.delete(k);
    else cur.add(k);
    setOpen(cur);
  };
  const jump = (k: string) => {
    if (!isOpen(k)) toggle(k);
    requestAnimationFrame(() => document.getElementById(`g-${k}`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const run = async (s: Segment, fn: () => Promise<Segment>) => {
    setBusy(s.id);
    setErr(null);
    try {
      onSegmentUpdate({ ...s, ...(await fn()) });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const starred = (s: Segment) => bookmarks.some((b) => b.at_ms >= s.start_ms - 2000 && b.at_ms <= s.end_ms + 2000);
  const starredGroup = (g: Group) => bookmarks.some((b) => b.at_ms >= g.start - 2000 && b.at_ms <= g.end + 2000);

  if (visible.length === 0) {
    return (
      <div className="card empty">
        {segments.length ? `${segments.length}문장이 모두 숨겨져 있습니다. '숨긴 문장 보기'를 켜면 볼 수 있습니다.` : "받아쓴 내용이 없습니다."}
      </div>
    );
  }

  return (
    <div className="doc-layout">
      <nav className="toc">
        <div className="toc-title">목차 <span className="muted small">{groups.length}개</span></div>
        {shown.map((g) => (
          <button key={g.key} className="toc-item" onClick={() => jump(g.key)}>
            <span className="toc-ts">{fmtTime(g.start)}</span>
            <span className="toc-label">{g.title}{starredGroup(g) && <Icon name="star" size={12} className="star-ico" />}</span>
            <span className="toc-count">{g.segs.length}</span>
          </button>
        ))}
      </nav>

      <div className="doc-main">
        <div className="doc-search">
          <input type="search" placeholder="원본에서 찾기 (예: 시험, 정의, 과제)" value={query} onChange={(e) => setQuery(e.target.value)} />
          {q
            ? <span className="muted small">{hits ? `${hits}문장 찾음` : "찾는 내용이 없습니다"}</span>
            : (
              <>
                <button className="btn tiny ghost" onClick={() => setOpen("all")}>모두 펼치기</button>
                <button className="btn tiny ghost" onClick={() => setOpen("none")}>모두 접기</button>
              </>
            )}
        </div>
        {err && <div className="error-text">{err}</div>}
        {shown.map((g) => (
          <section key={g.key} id={`g-${g.key}`} className={`tgroup${isOpen(g.key) ? " open" : ""}`}>
            <button className="tgroup-head" onClick={() => !q && toggle(g.key)}>
              <span className="caret"><Icon name={isOpen(g.key) ? "chevronDown" : "chevronRight"} size={14} /></span>
              <strong>{g.title}</strong>
              <span className="muted small">{fmtTime(g.start)} ~ {fmtTime(g.end)} · {g.segs.length}문장{starredGroup(g) ? " · 중요 표시" : ""}</span>
              {!isOpen(g.key) && <span className="tgroup-preview">{g.segs[0].text}</span>}
            </button>
            {isOpen(g.key) && g.segs.map((s) => (
              <SegRow key={s.id} s={s} starred={starred(s)} busy={busy === s.id} editable={editable} onSeek={onSeek}
                onRun={(fn) => run(s, fn)} highlight={q || undefined} />
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
