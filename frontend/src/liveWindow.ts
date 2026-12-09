import { useEffect, useState } from "react";
import { preopenPopout } from "./components/Popout";

/**
 * Which session's recording screen is shown in the separate recording window (null = none).
 * The window is rendered by <App>, not by a page, so it stays open and live while this window
 * moves between pages. Call open() inside a click: the browser only allows popups there.
 */
type Listener = (id: number | null) => void;

class LiveWindow {
  sessionId: number | null = null;
  private listeners = new Set<Listener>();

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private set(id: number | null) {
    this.sessionId = id;
    this.listeners.forEach((fn) => fn(id));
  }

  /** Opens (or focuses) the recording window. Returns false if the browser blocked it. */
  open(id: number): boolean {
    const w = preopenPopout(this.sessionId === id);
    if (!w) return false;
    w.focus();
    this.set(id);
    return true;
  }

  /** Use a window already opened inside the click (see preopenPopout). */
  adopt(id: number) {
    this.set(id);
  }

  close() {
    this.set(null);
  }
}

export const liveWindow = new LiveWindow();

export function useLiveWindow(): number | null {
  const [id, setId] = useState(liveWindow.sessionId);
  useEffect(() => liveWindow.subscribe(setId), []);
  return id;
}
