import { NavLink, Route, Routes } from "react-router-dom";
import { fmtTime } from "./api/client";
import { useRecorder } from "./hooks";
import { LivePage } from "./pages/LivePage";
import { SessionDetailPage } from "./pages/SessionDetailPage";
import { SessionsPage } from "./pages/SessionsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { StartPage } from "./pages/StartPage";
import { UploadPage } from "./pages/UploadPage";

export function App() {
  const rec = useRecorder();
  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand">ClassRecording</div>
        <NavLink to="/" end>● 녹음 시작</NavLink>
        <NavLink to="/sessions">수업 목록</NavLink>
        <NavLink to="/upload">파일 업로드</NavLink>
        <NavLink to="/settings">설정</NavLink>
        {rec.active && rec.sessionId && (
          <NavLink to={`/live/${rec.sessionId}`} className="now-recording">
            <span className="rec-dot" /> 녹음 중 {fmtTime(rec.elapsedMs)}
          </NavLink>
        )}
      </nav>
      <main>
        <Routes>
          <Route path="/" element={<StartPage />} />
          <Route path="/live/:id" element={<LivePage />} />
          <Route path="/sessions" element={<SessionsPage />} />
          <Route path="/sessions/:id" element={<SessionDetailPage />} />
          <Route path="/upload" element={<UploadPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Routes>
      </main>
    </div>
  );
}
