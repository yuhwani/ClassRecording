import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, fmtTime } from "../api/client";
import { STATUS_LABELS, type SessionSummary } from "../api/types";
import { useLoad } from "../hooks";
import { Icon } from "../components/Icon";

/**
 * 수업 목록, laid out like a university course search: a folding 검색조건 box (one search field
 * chosen by radio, 검색 button) above a result table. The applied conditions live in the URL,
 * so 뒤로 from a session comes back to the same results.
 */

const busy = (s: SessionSummary) => ["recording", "recorded", "transcribing", "refining"].includes(s.status);

/** Korean academic calendar: Mar-Jun 1학기, Jul-Aug 여름, Sep-Dec 2학기, Jan-Feb 겨울 (of the previous 학년도). */
function termLabel(date: string): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  if (m <= 2) return `${y - 1} 겨울학기`;
  if (m <= 6) return `${y} 1학기`;
  if (m <= 8) return `${y} 여름학기`;
  return `${y} 2학기`;
}

type By = "course" | "period" | "deck";
const BY_LABELS: Record<By, string> = { course: "과목명", period: "기간", deck: "강의자료명" };

const SORTS = { new: "최신순", old: "오래된순", course: "과목순" } as const;
type Sort = keyof typeof SORTS;

interface Cond {
  by: By;
  course: string; // course id, "" = 전체
  from: string;
  to: string;
  deck: string;
  sort: Sort;
}

const EMPTY: Cond = { by: "course", course: "", from: "", to: "", deck: "", sort: "new" };

function readCond(p: URLSearchParams): Cond {
  const by = p.get("by") as By;
  const sort = p.get("sort") as Sort;
  return {
    by: by in BY_LABELS ? by : "course", course: p.get("course") ?? "",
    from: p.get("from") ?? "", to: p.get("to") ?? "", deck: p.get("deck") ?? "",
    sort: sort in SORTS ? sort : "new",
  };
}

function writeCond(c: Cond): URLSearchParams {
  const p = new URLSearchParams();
  (Object.keys(c) as (keyof Cond)[]).forEach((k) => {
    if (c[k] && c[k] !== EMPTY[k]) p.set(k, c[k]);
  });
  return p;
}

function matches(s: SessionSummary, c: Cond): boolean {
  if (c.by === "course" && c.course && s.course_id !== Number(c.course)) return false;
  if (c.by === "period" && ((c.from && s.date < c.from) || (c.to && s.date > c.to))) return false;
  if (c.by === "deck" && c.deck && !(s.deck ?? "").toLowerCase().includes(c.deck.trim().toLowerCase())) return false;
  return true;
}

function sortSessions(list: SessionSummary[], sort: Sort) {
  const by = (a: SessionSummary, b: SessionSummary) => a.date.localeCompare(b.date) || a.seq - b.seq;
  if (sort === "old") return [...list].sort(by);
  if (sort === "course") return [...list].sort((a, b) => a.course_name.localeCompare(b.course_name, "ko") || -by(a, b));
  return [...list].sort((a, b) => -by(a, b));
}

const hasOriginal = (s: SessionSummary) => !s.original_deleted && s.segment_count > 0;

/** "12월 9일 (수)" */
const dayLabel = (date: string) =>
  new Date(`${date}T00:00`).toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "short" });

export function SessionsPage() {
  const { data: sessions, error } = useLoad(() => api.sessions(), [], (d) => d.some(busy), 4000);
  const { data: folders } = useLoad(() => api.courses(), []); // folders with no recordings yet too
  const [params, setParams] = useSearchParams();
  const applied = useMemo(() => readCond(params), [params]);
  const [draft, setDraft] = useState<Cond>(applied);
  const [open, setOpen] = useState(true);

  const set = <K extends keyof Cond>(k: K, v: Cond[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const search = (c: Cond = draft) => setParams(writeCond(c), { replace: true });
  const reset = () => { setDraft(EMPTY); search(EMPTY); };

  const courses = useMemo(() => {
    const m = new Map<number, string>();
    (folders ?? []).forEach((c) => m.set(c.id, c.name));
    (sessions ?? []).forEach((s) => m.set(s.course_id, s.course_name));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], "ko"));
  }, [folders, sessions]);

  const results = useMemo(() => sortSessions((sessions ?? []).filter((s) => matches(s, applied)), applied.sort),
    [sessions, applied]);
  const filtered = params.toString() !== "";

  return (
    <div className="page">
      <h1>수업 목록</h1>
      {error && <div className="banner error">{error}</div>}

      <section className="search-box">
        <button className="search-box-head" onClick={() => setOpen(!open)}>
          <span className="caret"><Icon name={open ? "chevronDown" : "chevronRight"} /></span> 검색조건
        </button>
        {open && (
          <form className="search-form" onSubmit={(e) => { e.preventDefault(); search(); }}>
            <label className="sf-label">검색조건</label>
            <div className="sf-field sf-radios">
              {(Object.keys(BY_LABELS) as By[]).map((b) => (
                <label key={b} className="radio">
                  <input type="radio" name="by" checked={draft.by === b} onChange={() => set("by", b)} /> {BY_LABELS[b]}
                </label>
              ))}
            </div>

            <label className="sf-label">{BY_LABELS[draft.by]}</label>
            <div className="sf-field">
              {draft.by === "course" && (
                <select value={draft.course} onChange={(e) => set("course", e.target.value)} className="sf-wide">
                  <option value="">전체 과목</option>
                  {courses.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              )}
              {draft.by === "period" && (
                <>
                  <input type="date" value={draft.from} onChange={(e) => set("from", e.target.value)} />
                  <span className="muted">~</span>
                  <input type="date" value={draft.to} onChange={(e) => set("to", e.target.value)} />
                </>
              )}
              {draft.by === "deck" && (
                <input className="sf-wide" placeholder="강의자료 파일 이름 (예: Chapter7)" value={draft.deck}
                  onChange={(e) => set("deck", e.target.value)} />
              )}
            </div>

            <span />
            <div className="sf-field">
              <button type="submit" className="btn"><Icon name="search" /> 검색</button>
              <button type="button" className="btn ghost" onClick={reset}>초기화</button>
            </div>
          </form>
        )}
      </section>

      <div className="result-head">
        <strong>검색결과</strong>
        <span className="muted">{sessions ? `${results.length}건` : "불러오는 중…"}{filtered ? "" : " (전체)"}</span>
        <span className="spacer" />
        <select value={applied.sort} onChange={(e) => search({ ...applied, sort: e.target.value as Sort })}>
          {(Object.keys(SORTS) as Sort[]).map((k) => <option key={k} value={k}>{SORTS[k]}</option>)}
        </select>
      </div>

      {sessions && applied.by === "course" && applied.course && results.length === 0 ? (
        <div className="card empty">
          '{courses.find(([id]) => String(id) === applied.course)?.[1] ?? "이"}' 폴더에는 아직 녹음이 없습니다.{" "}
          <Link to={`/?folder=${applied.course}`}>이 폴더에서 녹음하기</Link>
        </div>
      ) : sessions && sessions.length === 0 ? (
        <div className="card empty">아직 수업이 없습니다. <Link to="/">실시간 녹음</Link>을 시작하세요.</div>
      ) : sessions && results.length === 0 ? (
        <div className="card empty">조건에 맞는 수업이 없습니다. <button className="btn tiny" onClick={reset}>조건 초기화</button></div>
      ) : (
        <div className="table-wrap">
          <table className="result-table">
            <thead>
              <tr>
                <th>학기</th><th>과목명</th><th>날짜</th><th>길이</th><th>언어</th><th>강의자료</th>
                <th className="c">원본</th><th className="c">요약 노트</th><th className="c">정리 노트</th>
              </tr>
            </thead>
            <tbody>
              {results.map((s) => <Row key={s.id} s={s} />)}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Row({ s }: { s: SessionSummary }) {
  const nav = useNavigate();
  const recording = s.status === "recording";
  const open = (tab?: string) =>
    nav(recording ? `/sessions/${s.id}` : `/sessions/${s.id}${tab ? `?tab=${tab}` : ""}`, { state: { fromList: true } });
  const doc = (on: boolean, tab: string, off: string) => (
    <td className="c" onClick={(e) => e.stopPropagation()}>
      {on
        ? <button className="doc-pill on" onClick={() => open(tab)}><Icon name="check" size={12} /> 열기</button>
        : <span className="doc-off">{off}</span>}
    </td>
  );
  return (
    <tr onClick={() => open()} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && open()}>
      <td className="muted nowrap">{termLabel(s.date)}</td>
      <td className="strong">{s.course_name}</td>
      <td className="nowrap">
        {dayLabel(s.date)}{s.seq > 1 && <span className="muted small"> ({s.seq}번째)</span>}
        {s.status !== "done" && <span className={`status status-${s.status}`}> {STATUS_LABELS[s.status]}</span>}
      </td>
      <td className="nowrap">{s.duration_s ? fmtTime(s.duration_s * 1000) : "-"}</td>
      <td>{s.language === "ko" ? "한국어" : "영어"}</td>
      <td className="deck-cell" title={s.deck ?? ""}>{s.deck ?? <span className="doc-off">-</span>}</td>
      {doc(hasOriginal(s), "original", s.original_deleted ? "삭제함" : "-")}
      {doc(!!s.has_summary, "summary", "-")}
      {doc(!!s.has_notes, "notes", "-")}
    </tr>
  );
}
