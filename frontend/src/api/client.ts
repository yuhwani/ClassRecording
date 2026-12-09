import type {
  AiKind, Bookmark, Course, Job, Lang, Material, Segment, SessionDetail, SessionSummary, Settings, Source,
} from "./types";

/** Slide label shown in the transcript: "7-12" with a chapter prefix, "12" without. */
/** "Chapter 8 - Graphs.pdf" -> "8": the chapter number used in slide labels (same rule as the server). */
export function deckPrefix(filename: string): string {
  return /(\d+)/.exec(filename.replace(/\.[^.]+$/, ""))?.[1] ?? "";
}

export function slideLabel(prefix: string | null | undefined, page: number): string {
  return prefix ? `${prefix}-${page}` : String(page);
}

export class ApiError extends Error {}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const r = await fetch(path, init);
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const j = await r.json();
      if (typeof j.detail === "string") msg = j.detail;
    } catch { /* not json */ }
    throw new ApiError(msg);
  }
  return r.json() as Promise<T>;
}

export const api = {
  courses: () => req<Course[]>("GET", "/api/courses"),
  createCourse: (name: string, language: Lang) => req<Course>("POST", "/api/courses", { name, language }),
  patchCourse: (id: number, patch: Partial<Course>) => req<Course>("PATCH", `/api/courses/${id}`, patch),
  deleteCourse: (id: number) => req<{ deleted: number }>("DELETE", `/api/courses/${id}`),
  zipUrl: (ids: number[], kinds: string[]) => `/api/downloads.zip?ids=${ids.join(",")}&kinds=${kinds.join(",")}`,
  materialsFolders: () => req<string[]>("GET", "/api/materials-folders"),
  folderMaterials: (courseId: number) => req<Material[]>("GET", `/api/courses/${courseId}/folder-materials`),

  sessions: (courseId?: number) => req<SessionSummary[]>("GET", `/api/sessions${courseId ? `?course_id=${courseId}` : ""}`),
  createSession: (b: { course_id: number; date: string; language: Lang; source: Source }) =>
    req<SessionSummary>("POST", "/api/sessions", b),
  session: (id: number) => req<SessionDetail>("GET", `/api/sessions/${id}`),
  stop: (id: number) => req<SessionSummary>("POST", `/api/sessions/${id}/stop`),
  bookmark: (id: number, at_ms: number, note = "") => req<Bookmark>("POST", `/api/sessions/${id}/bookmarks`, { at_ms, note }),
  uploadDeck: (id: number, file: File, prefix?: string) => {
    const fd = new FormData();
    fd.append("file", file);
    if (prefix !== undefined) fd.append("prefix", prefix);
    return req<SessionSummary>("POST", `/api/sessions/${id}/deck`, fd);
  },
  switchDeck: (id: number, name: string) => req<SessionSummary>("POST", `/api/sessions/${id}/deck/switch`, { name }),
  linkDeck: (id: number, name: string) => req<SessionSummary>("POST", `/api/sessions/${id}/deck/link`, { name }),
  setDeckPrefix: (id: number, prefix: string) => req<SessionSummary>("PATCH", `/api/sessions/${id}/deck`, { prefix }),
  deckUrl: (id: number, deck: string) => `/api/sessions/${id}/deck?f=${encodeURIComponent(deck)}`,

  elaborate: (id: number) => req<Job>("POST", `/api/sessions/${id}/elaborate`),
  deleteOriginal: (id: number) => req<SessionSummary | { removed: true }>("POST", `/api/sessions/${id}/delete-original`),
  downloadUrl: (id: number, kind: "original" | AiKind) => `/api/sessions/${id}/download/${kind}`,
  translateSegment: (segId: number) => req<Segment>("POST", `/api/segments/${segId}/translate`),
  hideSegment: (segId: number, hidden: boolean) => req<Segment>("PATCH", `/api/segments/${segId}`, { hidden }),
  templates: () => req<Record<AiKind, string>>("GET", "/api/templates"),
  job: (id: string) => req<Job>("GET", `/api/jobs/${id}`),

  settings: () => req<Settings>("GET", "/api/settings"),
  saveSettings: (patch: Partial<Settings> & { anthropic_key?: string }) => req<Settings>("PUT", "/api/settings", patch),
};

export function wsUrl(path: string): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}${path}`;
}

export function fmtTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${String(m).padStart(2, "0")}:${ss}`;
}

export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
