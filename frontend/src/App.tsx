import { useEffect, useState } from "react";
import { NavLink, Route, Routes } from "react-router-dom";
import { fmtTime } from "./api/client";
import { Popout } from "./components/Popout";
import { useRecorder } from "./hooks";
import { liveWindow, useLiveWindow } from "./liveWindow";
import { DownloadsPage } from "./pages/DownloadsPage";
import { LivePage, LiveScreen } from "./pages/LivePage";
import { SessionDetailPage } from "./pages/SessionDetailPage";
import { SessionsPage } from "./pages/SessionsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { StartPage } from "./pages/StartPage";
import { Icon } from "./components/Icon";

export function App() {
  const rec = useRecorder();
  const liveWin = useLiveWindow();
  const recording = rec.active && !!rec.sessionId;

  // the recording lives in this window: warn before closing or reloading it
  useEffect(() => {
    if (!recording) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [recording]);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("sidebar") === "closed");
  const toggle = () => {
    setCollapsed(!collapsed);
    localStorage.setItem("sidebar", collapsed ? "open" : "closed");
  };

  return (
    <div className={`app${collapsed ? " collapsed" : ""}`}>
      <nav className="sidebar">
        <div className="brand">
          <button className="side-toggle" onClick={toggle} title={collapsed ? "메뉴 열기" : "메뉴 닫기"}>
            {collapsed ? "»" : "«"}
          </button>
          <span className="label">ClassRecording</span>
        </div>
        <NavLink to="/" end title="실시간 녹음"><span className="ico"><Icon name="mic" size={18} /></span><span className="label">실시간 녹음</span></NavLink>
        <NavLink to="/sessions" title="수업 목록"><span className="ico"><Icon name="library" size={18} /></span><span className="label">수업 목록</span></NavLink>
        <NavLink to="/downloads" title="스크립트 다운로드"><span className="ico"><Icon name="download" size={18} /></span><span className="label">스크립트 다운로드</span></NavLink>
        <NavLink to="/settings" title="설정"><span className="ico"><Icon name="settings" size={18} /></span><span className="label">설정</span></NavLink>
        {rec.active && rec.sessionId && (
          <NavLink to={`/sessions/${rec.sessionId}`} className="now-recording" title="녹음 중 (원본 보기)">
            <span className={rec.paused ? "ico" : "rec-dot"}>{rec.paused ? <Icon name="pause" size={14} /> : null}</span>
            <span className="label">{rec.paused ? "일시정지" : "녹음 중"} {fmtTime(rec.elapsedMs)}</span>
          </NavLink>
        )}
      </nav>
      <main>
        <Routes>
          <Route path="/" element={<StartPage />} />
          <Route path="/live/:id" element={<LivePage />} />
          <Route path="/sessions" element={<SessionsPage />} />
          <Route path="/sessions/:id" element={<SessionDetailPage />} />
          <Route path="/downloads" element={<DownloadsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Routes>
      </main>
      {liveWin !== null && (
        <Popout key={liveWin} title="녹음 중 · ClassRecording" onClose={() => liveWindow.close()}
          onBlocked={() => liveWindow.close()}>
          <div className="live popout"><LiveScreen id={liveWin} inPopup /></div>
        </Popout>
      )}
    </div>
  );
}
