import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { blockStrayDrops } from "../deckDrop";

export const POPOUT_NAME = "classrecording-live";
export const POPOUT_FEATURES = "width=1440,height=900";

/**
 * Opens the (empty) popup window right inside a click, while the browser still allows popups.
 * <Popout> later takes the same named window over. Returns null if the popup was blocked.
 */
export function preopenPopout(): Window | null {
  const w = window.open("", POPOUT_NAME, POPOUT_FEATURES);
  if (w) w.document.body.innerHTML = '<p style="font-family:sans-serif;padding:2rem;color:#666">녹음 화면 준비 중…</p>';
  return w;
}

/**
 * Renders children into a separate browser window. The window is driven by this page,
 * so the recording (which lives here) keeps going whether the popup is open or closed.
 * Returns null and calls onBlocked if the browser blocked the popup.
 */
export function Popout({ title, onClose, onBlocked, children }: {
  title: string; onClose: () => void; onBlocked: () => void; children: ReactNode;
}) {
  const [root, setRoot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const w = window.open("", POPOUT_NAME, POPOUT_FEATURES);
    if (!w) {
      onBlocked();
      return;
    }
    w.document.title = title;
    w.document.head.innerHTML = "";
    // copy the app's styles (Vite injects <style> in dev, <link> in production)
    document.querySelectorAll('link[rel="stylesheet"], style').forEach((n) => {
      const c = n.cloneNode(true) as HTMLElement;
      if (n instanceof HTMLLinkElement) (c as HTMLLinkElement).href = n.href;
      w.document.head.appendChild(c);
    });
    w.document.body.innerHTML = "";
    w.document.body.className = "popout-body";
    blockStrayDrops(w);
    const div = w.document.createElement("div");
    div.className = "popout-root";
    w.document.body.appendChild(div);
    setRoot(div);

    const closed = () => onClose();
    w.addEventListener("pagehide", closed);
    return () => {
      w.removeEventListener("pagehide", closed);
      w.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return root ? createPortal(children, root) : null;
}
