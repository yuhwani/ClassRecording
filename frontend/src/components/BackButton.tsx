import { useLocation, useNavigate } from "react-router-dom";
import { Icon } from "./Icon";

/** "← 수업 목록": back to the list with its search conditions when we came from it, else to the plain list. */
export function BackButton() {
  const nav = useNavigate();
  const fromList = !!(useLocation().state as { fromList?: boolean } | null)?.fromList;
  return (
    <button className="btn ghost back-btn" onClick={() => (fromList ? nav(-1) : nav("/sessions"))}>
      <Icon name="arrowLeft" /> 수업 목록
    </button>
  );
}
