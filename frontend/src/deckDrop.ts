import { useState, type DragEvent } from "react";

export const DECK_ACCEPT = ".pdf,.ppt,.pptx,.odp";
const DECK_EXT = DECK_ACCEPT.split(",");

const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

/**
 * Drag-and-drop of a lecture deck (PDF/PPT) onto an element. Spread `handlers` on the drop target;
 * `over` is true while a file is dragged over it. A dropped file of another type calls onReject.
 */
export function useDeckDrop(onFile: (f: File) => void, onReject?: (name: string) => void) {
  const [over, setOver] = useState(false);
  const handlers = {
    onDragOver: (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setOver(true);
    },
    onDragLeave: (e: DragEvent) => {
      // leaving into a child element is not leaving the target
      if (!(e.currentTarget as Node).contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      setOver(false);
      const f = e.dataTransfer.files[0];
      if (!f) return;
      if (DECK_EXT.some((x) => f.name.toLowerCase().endsWith(x))) onFile(f);
      else onReject?.(f.name);
    },
  };
  return { over, handlers };
}

/**
 * A file dropped outside a drop target would make the browser open it in place of the app,
 * ending a recording. Call once per window (the app window and the recording popup).
 */
export function blockStrayDrops(w: Window) {
  const stop = (e: globalThis.DragEvent) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault();
  };
  w.addEventListener("dragover", stop);
  w.addEventListener("drop", stop);
}
