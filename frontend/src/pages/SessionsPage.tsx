import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, fmtTime } from "../api/client";
import { STATUS_LABELS, type SessionSummary } from "../api/types";
import { useLoad } from "../hooks";

/**
 * 수업 목록, laid out like a university course search: a folding 검색조건 box
 * (학년도/학기, one search field chosen by radio, checkboxes, 검색 button) above a result table.
 * The applied conditions live in the URL, so 뒤로 from a session comes back to the same results.
 */

const busy = (s: SessionSummary) => ["recording", "recorded", "transcribing", "refining"].includes(s.status);

// ----------------------------------------------------------------------------- 학년도 / 학기

const TERMS = ["1학기", "여름학기", "2학기", "겨울학기"] as const;
type Term = (typeof TERMS)[number];

/** Korean academic calendar: Mar-Jun 1학기, Jul-Aug 여름, Sep-Dec 2학기, Jan-Feb 겨울 (of the previous 학년도). */
function termOf(date: string): { year: number; term: Term } {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  if (m <= 2) return { year: y - 1, term: "겨울학기" };
  if (m <= 6) return { year: y, term: "1학기" };
  if (m <= 8) return { year: y, term: "여름학기" };
  return { year: y, term: "2학기" };
}

// ----------------------------------------------------------------------------- conditions

type By = "course" | "period" | "deck";
const BY_LABELS: Record<By, string> = { course: "과목명", period: "기간", deck: "강의자료명" };

const FLAGS = {
  original: "원본 있음",
  summary: "요약 노트 있음",
  notes: "정리 노트 있음",
  todo: "구체화 전",
  english: "영어 수업만",
  deck: "강의자료 있음",
} as const;
type Flag = keyof typeof FLAGS;

const SORTS = { new: "최신순", old: "오래된순", course: "과목순" } as const;
type Sort = keyof typeof SORTS;

interface Cond {
  year: string; // "" = 전체
  term: string; // "" = 전체
  by: By;
  course: string; // course id, "" = 전체
  from: string;
  to: string;
  deck: string;
  flags: Flag[];
  sort: Sort;
}

const EMPTY: Cond = { year: "", term: "", by: "course", course: "", from: "", to: "", deck: "", flags: [], sort: "new" };

function readCond(p: URLSearchParams): Cond {
  return {
    year: p.get("year") ?? "", term: p.get("term") ?? "",
    by: (p.get("by") as By) || "course", course: p.get("course") ?? "",
    from: p.get("from") ?? "", to: p.get("to") ?? "", deck: p.get("deck") ?? "",
    flags: (p.get("flags")?.split(",").filter((f) => f in FLAGS) ?? []) as Flag[],
    sort: (p.get("sort") as Sort) in SORTS ? (p.get("sort") as Sort) : "new",
  };
}

function writeCond(c: Cond): URLSearchParams {
  const p = new URLSearchParams();
  (Object.entries(c) as [keyof Cond, Cond[keyof Cond]][]).forEach(([k, v]) => {
    const s = Array.isArray(v) ? v.join(",") : v;
    if (s && s !== EMPTY[k]) p.set(k, s);
  });
  return p;
}

const hasOriginal = (s: SessionSummary) => !s.original_deleted && s.segment_count > 0;
const elaborated = (s: SessionSummary) => !!s.has_summary && !!s.has_notes;

function matches(s: SessionSummary, c: Cond): boolean {
  const t = termOf(s.date);
  if (c.year && t.year !== Number(c.year)) return false;
  if (c.term && t.term !== c.term) return false;
  if (c.by === "course" && c.course && s.course_id !== Number(c.course)) return false;
  if (c.by === "period" && ((c.from && s.date < c.from) || (c.to && s.date > c.to))) return false;
  if (c.by === "deck" && c.deck && !(s.deck ?? "").toLowerCase().includes(c.deck.trim().toLowerCase())) return false;
  const f = new Set(c.flags);
  if (f.has("original") && !hasOriginal(s)) return false;
  if (f.has("summary") && !s.has_summary) return false;
  if (f.has("notes") && !s.has_notes) return false;
  if (f.has("todo") && elaborated(s)) return false;
  if (f.has("english") && s.language !== "en") return false;
  if (f.has("deck") && !s.deck) return false;
  return true;
}

function sortSessions(list: SessionSummary[], sort: Sort) {
  const by = (a: SessionSummary, b: SessionSummary) => a.date.localeCompare(b.date) || a.seq - b.seq;
  if (sort === "old") return [...list].sort(by);
  if (sort === "course") return [...list].sort((a, b) => a.course_name.localeCompare(b.course_name, "ko") || -by(a, b));
  return [...list].sort((a, b) => -by(a, b));
}

/** "12월 9일 (수)" */
const dayLabel = (date: string) =>
  new Date(`${date}T00:00`).toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "short" });

// ----------------------------------------------------------------------------- page

export function SessionsPage() {
  const { data: sessions, error } = useLoad(() => api.sessions(), [], (d) => d.some(busy), 4000);
  const [params, setParams] = useSearchParams();
  const applied = useMemo(() => readCond(params), [params]);
  const [draft, setDraft] = useState<Cond>(applied);
  const [open, setOpen] = useState(true);

  const set = <K extends keyof Cond>(k: K, v: Cond[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const search = (c: Cond = draft) => setParams(writeCond(c), { replace: true });
  const reset = () => { setDraft(EMPTY); search(EMPTY); };

  // 학년도 options: every 학년도 that has a session, plus the current one
  const years = useMemo(() => {
    const ys = new Set((sessions ?? []).map((s) => termOf(s.date).year));
    ys.add(termOf(new Date().toISOString().slice(0, 10)).year);
    return [...ys].sort((a, b) => b - a);
  }, [sessions]);
  const courses = useMemo(() => {
    const m = new Map<number, string>();
    (sessions ?? []).forEach((s) => m.set(s.course_id, s.course_name));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], "ko"));
  }, [sessions]);

  /** ▲ / ▼: previous / next 학기 (starting from the current one when 전체) */
  const stepTerm = (dir: -1 | 1) => {
    const cur = draft.year && draft.term
      ? { year: Number(draft.year), term: draft.term as Term }
      : termOf(new Date().toISOString().slice(0, 10));
    let i = TERMS.indexOf(cur.term) + dir;
    let year = cur.year;
    if (i < 0) { i = TERMS.length - 1; year -= 1; }
    if (i >= TERMS.length) { i = 0; year += 1; }
    const next = { ...draft, year: String(year), term: TERMS[i] };
    setDraft(next);
    search(next);
  };

  const toggleFlag = (f: Flag) =>
    set("flags", draft.flags.includes(f) ? draft.flags.filter((x) => x !== f) : [...draft.flags, f]);

  const results = useMemo(() => sortSessions((sessions ?? []).filter((s) => matches(s, applied)), applied.sort),
    [sessions, applied]);
  const filtered = params.toString() !== "";

  return (
    <div className="page">
      <h1>수업 목록</h1>
      {error && <div className="banner error">{error}</div>}

      <section className="search-box">
        <button className="search-box-head" onClick={() => setOpen(!open)}>
          <span className="caret">{open ? "⌄" : "›"}</span> 검색조건
        </button>
        {open && (
          <form className="search-form" onSubmit={(e) => { e.preventDefault(); search(); }}>
            <label className="sf-label">학년도/학기</label>
            <div className="sf-field">
              <select value={draft.year} onChange={(e) => set("year", e.target.value)}>
                <option value="">전체 학년도</option>
                {years.map((y) => <option key={y} value={y}>{y} 학년도</option>)}
              </select>
              <select value={draft.term} onChange={(e) => set("term", e.target.value)}>
                <option value="">전체 학기</option>
                {TERMS.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <span className="sf-steps">
                <button type="button" className="btn step" onClick={() => stepTerm(-1)} title="이전 학기">▲</button>
                <button type="button" className="btn step" onClick={() => stepTerm(1)} title="다음 학기">▼</button>
              </span>
            </div>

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
            <div className="sf-field sf-checks">
              {(Object.keys(FLAGS) as Flag[]).map((f) => (
                <label key={f} className="check">
                  <input type="checkbox" checked={draft.flags.includes(f)} onChange={() => toggleFlag(f)} /> {FLAGS[f]}
                </label>
              ))}
            </div>

            <span />
            <div className="sf-field">
              <button type="submit" className="btn">🔍 검색</button>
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

      {sessions && sessions.length === 0 ? (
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
  const t = termOf(s.date);
  const open = (tab?: string) =>
    nav(recording ? `/live/${s.id}` : `/sessions/${s.id}${tab ? `?tab=${tab}` : ""}`, { state: { fromList: true } });
  const doc = (on: boolean, tab: string, off: string) => (
    <td className="c" onClick={(e) => e.stopPropagation()}>
      {on
        ? <button className="doc-pill on" onClick={() => open(tab)}>✓ 열기</button>
        : <span className="doc-off">{off}</span>}
    </td>
  );
  return (
    <tr onClick={() => open()} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && open()}>
      <td className="muted nowrap">{t.year} {t.term}</td>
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
