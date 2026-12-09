import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Icon } from "./Icon";

GlobalWorkerOptions.workerSrc = workerUrl;

interface Props {
  url: string;
  page: number;
  onPage: (page: number, total: number) => void;
  label: (page: number) => string;
}

/**
 * One page at a time, fitted to the panel. ← → / PageUp PageDown turn pages.
 * Works inside a popup window too (listens on the window that owns the element).
 */
export function PdfViewer({ url, page, onPage, label }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const total = doc?.numPages ?? 0;

  useEffect(() => {
    let alive = true;
    const task = getDocument({ url });
    task.promise.then((d) => {
      if (!alive) return;
      setDoc(d);
      onPage(Math.min(Math.max(1, page), d.numPages), d.numPages);
    }).catch((e) => alive && setErr(`강의자료를 열 수 없습니다: ${(e as Error).message}`));
    return () => {
      alive = false;
      void task.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  // re-render on panel resize (sidebar / transcript panel toggles, window resize)
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const win = el.ownerDocument.defaultView ?? window;
    const ro = new win.ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!doc || !canvas.current || size.w < 10) return;
    let cancelled = false;
    let task: { cancel(): void; promise: Promise<void> } | null = null;
    void doc.getPage(page).then((p) => {
      if (cancelled || !canvas.current) return;
      const base = p.getViewport({ scale: 1 });
      const scale = Math.min(size.w / base.width, (size.h - 4) / base.height);
      const dpr = canvas.current.ownerDocument.defaultView?.devicePixelRatio ?? 1;
      const vp = p.getViewport({ scale: scale * dpr });
      const c = canvas.current;
      // pdf.js registers the PDF's embedded fonts in THIS window's document. A canvas inside the
      // pop-out window can't see them (Korean text turns into boxes), so render off-screen here
      // and copy the pixels over.
      const off = c.ownerDocument === document ? c : document.createElement("canvas");
      off.width = vp.width;
      off.height = vp.height;
      task = p.render({ canvas: off, viewport: vp });
      task.promise.then(() => {
        if (cancelled) return;
        if (off !== c) {
          c.width = vp.width;
          c.height = vp.height;
          c.getContext("2d")?.drawImage(off, 0, 0);
        }
        c.style.width = `${vp.width / dpr}px`;
        c.style.height = `${vp.height / dpr}px`;
      }).catch(() => undefined); // cancelled by a newer render
      if (off === c) {
        c.style.width = `${vp.width / dpr}px`;
        c.style.height = `${vp.height / dpr}px`;
      }
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, page, size]);

  useEffect(() => {
    const el = wrap.current;
    if (!el || !total) return;
    const win = el.ownerDocument.defaultView ?? window;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return;
      if (["ArrowRight", "PageDown", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        if (page < total) onPage(page + 1, total);
      } else if (["ArrowLeft", "PageUp", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        if (page > 1) onPage(page - 1, total);
      }
    };
    win.addEventListener("keydown", onKey);
    return () => win.removeEventListener("keydown", onKey);
  }, [page, total, onPage]);

  return (
    <div className="pdf">
      <div className="pdf-stage" ref={wrap}>
        {err ? <div className="error-text">{err}</div> : <canvas ref={canvas} />}
      </div>
      <div className="pdf-bar">
        <button className="btn tiny" disabled={page <= 1} onClick={() => onPage(page - 1, total)}><Icon name="chevronLeft" size={14} /> 이전</button>
        <span className="pdf-page">
          <input type="number" min={1} max={total || 1} value={page}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (n >= 1 && n <= total) onPage(n, total);
            }} />
          / {total || "…"}
        </span>
        <span className="slide-chip">[ {label(page)} ]</span>
        <button className="btn tiny" disabled={!total || page >= total} onClick={() => onPage(page + 1, total)}>다음 <Icon name="chevronRight" size={14} /></button>
      </div>
    </div>
  );
}
