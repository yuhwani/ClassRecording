/** Small line icons (24×24, stroke = currentColor) used instead of emoji so the UI looks the same everywhere. */
const PATHS = {
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z M19 11a7 7 0 0 1-14 0 M12 18v3",
  library: "M4 4h4v16H4z M10 4h4v16h-4z M16.5 4.6l3.8 1 -3.9 15.4 -3.8-1",
  download: "M12 4v11 M7 10l5 5 5-5 M5 20h14",
  settings: "M4 7h10 M18 7h2 M4 17h4 M12 17h8 M14 4.5v5 M8 14.5v5",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z M14 3v5h5 M9 13h6 M9 17h4",
  pencil: "M4 20h4L19 9l-4-4L4 16Z M13.5 6.5l4 4",
  trash: "M4 7h16 M10 11v6 M14 11v6 M6 7l1 13h10l1-13 M9 7V4h6v3",
  plus: "M12 5v14 M5 12h14",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z M20 20l-4-4",
  star: "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9Z",
  pause: "M8 5v14 M16 5v14",
  play: "M7 4.5v15l12-7.5Z",
  stop: "M6 6h12v12H6z",
  speaker: "M4 9.5h3.5L12 5v14l-4.5-4.5H4Z M16 9a4 4 0 0 1 0 6 M18.5 6.5a7.5 7.5 0 0 1 0 11",
  check: "M5 12.5l4.5 4.5L19 7",
  sparkles: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z M19 15l.7 2.3L22 18l-2.3.7L19 21l-.7-2.3L16 18l2.3-.7Z",
  arrowLeft: "M19 12H5 M11 6l-6 6 6 6",
  arrowDown: "M12 5v14 M6 13l6 6 6-6",
  chevronDown: "M6 9l6 6 6-6",
  chevronRight: "M9 6l6 6-6 6",
  chevronLeft: "M15 6l-6 6 6 6",
  panelRight: "M4 5h16v14H4z M15 5v14",
  record: "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z",
} as const;

export type IconName = keyof typeof PATHS;
const FILLED: IconName[] = ["play", "stop", "record"];

export function Icon({ name, size = 16, className = "" }: { name: IconName; size?: number; className?: string }) {
  const filled = FILLED.includes(name);
  return (
    <svg className={`icon ${className}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"
      fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth={filled ? 0 : 1.8}
      strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  );
}
