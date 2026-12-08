import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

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
    const w = window.open("", "classrecording-live", "width=1440,height=900");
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
