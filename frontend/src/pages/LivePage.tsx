import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, fmtTime, slideLabel } from "../api/client";
import type { Bookmark, SessionDetail, Settings } from "../api/types";
import type { CaptureSource } from "../audio/capture";
import { recorder, type RecorderState } from "../audio/recorder";
import { BackButton } from "../components/BackButton";
import { LevelMeter } from "../components/LevelMeter";
import { PdfViewer } from "../components/PdfViewer";
import { Transcript } from "../components/Transcript";
import { DECK_ACCEPT, useDeckDrop } from "../deckDrop";
import { useLoad, useRecorder } from "../hooks";
import { liveWindow, useLiveWindow } from "../liveWindow";
import { Icon } from "../components/Icon";

const CONN_LABEL = { connecting: "연결 중", open: "저장 중", reconnecting: "재연결 중 (녹음은 계속됨)", closed: "연결 안 됨" };

/** confirm() on the window the click happened in (the popup or this one). */
function ask(e: MouseEvent, msg: string) {
  const w = (e.currentTarget as HTMLElement).ownerDocument.defaultView ?? window;
  return w.confirm(msg);
}

/** /live/:id: the recording screen in this window, unless it is already open in the recording window. */
export function LivePage() {
  const id = Number(useParams().id);
  const liveWin = useLiveWindow();
  if (liveWin === id) {
    return (
      <div className="page">
        <h1>녹음 화면</h1>
        <div className="card stack-sm">
          <p>녹음 화면은 새 창에서 열려 있습니다. 이 창에서는 다른 페이지로 가도 녹음이 계속됩니다 (이 창을 닫거나 새로고침하지만 마세요).</p>
          <div className="row">
            <button className="btn primary" onClick={() => liveWindow.open(id)}>녹음 창 보기</button>
            <Link className="btn" to={`/sessions/${id}`}>원본 보기</Link>
            <button className="btn ghost" onClick={() => liveWindow.close()}>이 창에서 보기</button>
          </div>
        </div>
      </div>
    );
  }
  return <div className="page live"><LiveScreen id={id} inPopup={false} /></div>;
}

/** The recording screen of one session: shown in the recording window or, as a fallback, in a page. */
export function LiveScreen({ id, inPopup }: { id: number; inPopup: boolean }) {
  const nav = useNavigate();
  const rec = useRecorder();
  const { data: session, reload } = useLoad(() => api.session(id), [id]);
  const { data: settings } = useLoad(api.settings, []);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [page, setPage] = useState(1);
  const [showTranscript, setShowTranscript] = useState(true);
  const [stopping, setStopping] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const mine = rec.sessionId === id;
  const startedPage = useRef(false);

  // resume at the page the student was on
  useEffect(() => {
    if (session && !startedPage.current) {
      startedPage.current = true;
      const last = session.slide_marks[session.slide_marks.length - 1];
      if (last) setPage(last.page);
    }
  }, [session]);

  const prefix = session?.deck_prefix ?? null;
  const label = useCallback((p: number) => slideLabel(prefix, p), [prefix]);

  // tell the server which slide is open whenever it changes (and once recording is running)
  useEffect(() => {
    if (mine && rec.active && session?.deck) recorder.setSlide(page, label(page));
  }, [mine, rec.active, session?.deck, page, label]);

  const onPage = useCallback((p: number) => setPage(p), []);

  if (!session) return <div className="card">불러오는 중…</div>;

  if (session.status !== "recording" && !mine) {
    return (
      <>
        {!inPopup && <BackButton />}
        <h1>{session.course_name} · {session.date}</h1>
        <div className="card stack-sm">
          <p>이 수업은 녹음이 끝났습니다.</p>
          <div className="row">
            <Link className="btn" to={`/sessions/${id}`}>수업 보기</Link>
            {inPopup && <button className="btn ghost" onClick={() => liveWindow.close()}>창 닫기</button>}
          </div>
        </div>
      </>
    );
  }

  const resume = async (source: CaptureSource) => {
    setErr(null);
    try {
      await recorder.start(id, source, session.segments);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const star = async () => {
    const b = await api.bookmark(id, Math.round(rec.elapsedMs));
    setBookmarks((x) => [...x, b]);
  };

  const stop = async (e: MouseEvent) => {
    if (!ask(e, "녹음을 끝낼까요? 끝나면 정밀 받아쓰기가 자동으로 시작됩니다.")) return;
    setStopping(true);
    try {
      await recorder.stop();
      liveWindow.close();
      nav(`/sessions/${id}`);
    } catch (er) {
      setErr((er as Error).message);
      setStopping(false);
    }
  };

  const loadDeck = async (file: File | undefined) => {
    if (!file) return;
    setErr(null);
    try {
      await api.uploadDeck(id, file);
      setPage(1);
      reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const changePrefix = async (v: string) => {
    try {
      await api.setDeckPrefix(id, v);
      reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <Workspace session={session} rec={rec} mine={mine} settings={settings} page={page} onPage={onPage}
      label={label} showTranscript={showTranscript} setShowTranscript={setShowTranscript}
      bookmarks={bookmarks} err={err} stopping={stopping} inPopup={inPopup}
      onStar={star} onStop={stop} onLoadDeck={loadDeck} onPrefix={changePrefix} onResume={resume}
      onPopout={() => {
        if (liveWindow.open(id)) nav(`/sessions/${id}`);
        else setErr("팝업이 차단되었습니다. 주소창 오른쪽의 팝업 차단 아이콘에서 허용해 주세요.");
      }}
      onPopin={() => { liveWindow.close(); nav(`/live/${id}`); }}
      onEndWithoutRecorder={async () => { await api.stop(id); liveWindow.close(); nav(`/sessions/${id}`); }} />
  );
}

interface WsProps {
  session: SessionDetail;
  rec: RecorderState;
  mine: boolean;
  settings: Settings | null;
  page: number;
  onPage: (p: number) => void;
  label: (p: number) => string;
  showTranscript: boolean;
  setShowTranscript: (v: boolean) => void;
  bookmarks: Bookmark[];
  err: string | null;
  stopping: boolean;
  inPopup: boolean;
  onStar: () => void;
  onStop: (e: MouseEvent) => void;
  onLoadDeck: (f: File | undefined) => void;
  onPrefix: (v: string) => void;
  onResume: (s: CaptureSource) => void;
  onPopout: () => void;
  onPopin: () => void;
  onEndWithoutRecorder: () => void;
}

function Workspace(p: WsProps) {
  const { session, rec, mine } = p;
  const recording = mine && rec.active;
  const segments = mine ? rec.segments : session.segments;
  const deck = session.deck;
  const [prefix, setPrefix] = useState(session.deck_prefix ?? "");
  const [dropErr, setDropErr] = useState<string | null>(null);
  const deckDrop = useDeckDrop((f) => { setDropErr(null); p.onLoadDeck(f); },
    (name) => setDropErr(`${name}: PDF 또는 PPT 파일만 불러올 수 있습니다.`));
  useEffect(() => setPrefix(session.deck_prefix ?? ""), [session.deck_prefix]);

  return (
    <div className="ws" {...deckDrop.handlers}>
      {deckDrop.over && (
        <div className="drop-overlay"><Icon name="file" size={20} /> 여기에 놓으면 강의자료로 불러옵니다{deck ? " (지금 자료를 바꿉니다)" : ""}</div>
      )}
      <div className="ws-head">
        <div className="ws-title">
          <strong>{session.course_name}</strong>
          <span className="muted small">{session.date} · {session.language === "ko" ? "한국어" : "영어"}</span>
        </div>
        {recording ? (
          <div className="live-controls">
            {rec.paused ? <span className="paused-dot"><Icon name="pause" size={14} /> 일시정지됨</span> : <span className="rec-dot" />}
            <span className="timer">{fmtTime(rec.elapsedMs)}</span>
            <LevelMeter rms={rec.level} />
            <span className={`conn conn-${rec.conn}`}>{CONN_LABEL[rec.conn]}</span>
            {rec.paused
              ? <button className="btn primary" onClick={() => recorder.resume()}><Icon name="play" size={14} /> 재개</button>
              : <button className="btn" onClick={() => recorder.pause()}><Icon name="pause" size={14} /> 일시정지</button>}
            <button className="btn star" onClick={p.onStar} title="지금 이 부분이 중요해요"><Icon name="star" size={14} /> 중요</button>
            <label className={`toggle${p.settings?.anthropic_key_set ? "" : " disabled"}`}
              title={p.settings?.anthropic_key_set ? "한국어가 아닌 문장을 Claude로 번역합니다" : "설정에서 Claude API 키를 등록하세요"}>
              <input type="checkbox" checked={rec.liveTranslate} disabled={!p.settings?.anthropic_key_set}
                onChange={(e) => recorder.setLiveTranslate(e.target.checked)} />
              실시간 번역
            </label>
            <button className="btn danger" onClick={p.onStop} disabled={p.stopping}>{p.stopping ? (rec.finishing ? "마지막 문장 정리 중…" : "저장 중…") : <><Icon name="stop" size={12} /> 녹음 끝</>}</button>
          </div>
        ) : (
          <div className="live-controls">
            <span className="muted">녹음이 멈춘 상태입니다.</span>
            <button className="btn primary" onClick={() => p.onResume("mic")}><Icon name="mic" /> 마이크로 이어서 녹음</button>
            <button className="btn" onClick={() => p.onResume("tab")}><Icon name="speaker" /> 탭 소리로 이어서 녹음</button>
            <button className="btn danger" onClick={p.onEndWithoutRecorder}>녹음 끝내기</button>
          </div>
        )}
      </div>

      <div className="ws-tools">
        <label className="btn tiny">
          <Icon name="file" /> {deck ? "다른 자료 불러오기" : "강의자료 불러오기 (PDF·PPT, 끌어다 놓기 가능)"}
          <input type="file" accept={DECK_ACCEPT} hidden onChange={(e) => p.onLoadDeck(e.target.files?.[0])} />
        </label>
        {deck && (
          <>
            <span className="muted small" title={deck}>{deck}</span>
            <label className="small row">
              챕터 표시
              <input className="prefix-input" value={prefix} placeholder="예: 7" onChange={(e) => setPrefix(e.target.value)}
                onBlur={() => prefix !== (session.deck_prefix ?? "") && p.onPrefix(prefix)} />
            </label>
            <button className="btn tiny" onClick={() => p.setShowTranscript(!p.showTranscript)}>
              <Icon name="panelRight" /> {p.showTranscript ? "자막 패널 닫기" : "자막 패널 열기"}
            </button>
          </>
        )}
        <span className="spacer" />
        {p.inPopup
          ? <button className="btn tiny" onClick={p.onPopin}>원래 창으로</button>
          : <button className="btn tiny" onClick={p.onPopout}>⧉ 새 창으로 열기</button>}
      </div>

      {mine && rec.error && <div className="banner error">{rec.error} <button className="btn tiny ghost" onClick={() => recorder.dismissError()}>닫기</button></div>}
      {mine && rec.notice && <div className="banner">{rec.notice}</div>}
      {mine && rec.sttLagMs > 5000 && <div className="banner">받아쓰기가 {Math.round(rec.sttLagMs / 1000)}초 밀려 있습니다. 녹음은 정상적으로 저장되고 있습니다.</div>}
      {p.err && <div className="banner error">{p.err}</div>}
      {dropErr && <div className="banner error">{dropErr}</div>}

      <div className={`ws-body${deck ? " with-deck" : ""}${deck && !p.showTranscript ? " no-transcript" : ""}`}>
        {deck && (
          <PdfViewer url={api.deckUrl(session.id, deck)} page={p.page} onPage={p.onPage} label={p.label} />
        )}
        {(!deck || p.showTranscript) && (
          <Transcript segments={segments} partial={mine ? rec.partial : null} bookmarks={p.bookmarks} autoScroll
            currentSlide={deck ? p.label(p.page) : null} onSegmentUpdate={(s) => recorder.updateSegment(s)} />
        )}
      </div>
    </div>
  );
}
