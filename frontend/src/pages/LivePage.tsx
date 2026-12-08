import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, fmtTime } from "../api/client";
import type { Bookmark } from "../api/types";
import type { CaptureSource } from "../audio/capture";
import { recorder } from "../audio/recorder";
import { LevelMeter } from "../components/LevelMeter";
import { Transcript } from "../components/Transcript";
import { useLoad, useRecorder } from "../hooks";

const CONN_LABEL = { connecting: "연결 중", open: "저장 중", reconnecting: "재연결 중 (녹음은 계속됨)", closed: "연결 안 됨" };

export function LivePage() {
  const id = Number(useParams().id);
  const nav = useNavigate();
  const rec = useRecorder();
  const { data: session } = useLoad(() => api.session(id), [id]);
  const { data: settings } = useLoad(api.settings, []);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [stopping, setStopping] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const mine = rec.sessionId === id;

  if (!session) return <div className="page">불러오는 중…</div>;

  if (session.status !== "recording" && !mine) {
    return (
      <div className="page">
        <h1>{session.course_name} · {session.date}</h1>
        <div className="card">
          <p>이 수업은 녹음이 끝났습니다.</p>
          <Link className="btn" to={`/sessions/${id}`}>수업 상세 보기</Link>
        </div>
      </div>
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

  const stop = async () => {
    if (!confirm("녹음을 끝낼까요? 끝나면 정밀 받아쓰기가 자동으로 시작됩니다.")) return;
    setStopping(true);
    try {
      await recorder.stop();
      nav(`/sessions/${id}`);
    } catch (e) {
      setErr((e as Error).message);
      setStopping(false);
    }
  };

  const segments = mine ? rec.segments : session.segments;
  const lagging = rec.sttLagMs > 5000;

  return (
    <div className="page live">
      <div className="live-head">
        <div>
          <h1>{session.course_name}</h1>
          <div className="muted">{session.date} · 주 언어 {session.language === "ko" ? "한국어" : "영어"}</div>
        </div>
        {mine && rec.active ? (
          <div className="live-controls">
            <span className="rec-dot" />
            <span className="timer">{fmtTime(rec.elapsedMs)}</span>
            <LevelMeter rms={rec.level} />
            <span className={`conn conn-${rec.conn}`}>{CONN_LABEL[rec.conn]}</span>
            <button className="btn star" onClick={star} title="지금 이 부분이 중요해요">⭐ 중요</button>
            <label className={`toggle${settings?.anthropic_key_set ? "" : " disabled"}`}
              title={settings?.anthropic_key_set ? "한국어가 아닌 문장을 Claude로 번역합니다" : "설정에서 Claude API 키를 등록하세요"}>
              <input type="checkbox" checked={rec.liveTranslate} disabled={!settings?.anthropic_key_set}
                onChange={(e) => recorder.setLiveTranslate(e.target.checked)} />
              실시간 번역
            </label>
            <button className="btn danger" onClick={stop} disabled={stopping}>{stopping ? "저장 중…" : "■ 녹음 끝"}</button>
          </div>
        ) : (
          <div className="live-controls">
            <span className="muted">녹음이 멈춘 상태입니다.</span>
            <button className="btn primary" onClick={() => resume("mic")}>🎙️ 마이크로 이어서 녹음</button>
            <button className="btn" onClick={() => resume("tab")}>🔊 탭 소리로 이어서 녹음</button>
            <button className="btn danger" onClick={async () => { await api.stop(id); nav(`/sessions/${id}`); }}>녹음 끝내기</button>
          </div>
        )}
      </div>
      {rec.error && mine && <div className="banner error">{rec.error} <button className="btn tiny ghost" onClick={() => recorder.dismissError()}>닫기</button></div>}
      {rec.notice && mine && <div className="banner">{rec.notice}</div>}
      {lagging && mine && <div className="banner">받아쓰기가 {Math.round(rec.sttLagMs / 1000)}초 밀려 있습니다. 녹음은 정상적으로 저장되고 있습니다.</div>}
      {err && <div className="banner error">{err}</div>}
      <Transcript segments={segments} partial={mine ? rec.partial : null} bookmarks={bookmarks} autoScroll
        onSegmentUpdate={(s) => recorder.updateSegment(s)} />
    </div>
  );
}
