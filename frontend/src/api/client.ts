import type {
  AiKind, Bookmark, Course, Job, Lang, Material, Segment, SessionDetail, SessionSummary, Settings, Source,
} from "./types";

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
  materialsFolders: () => req<string[]>("GET", "/api/materials-folders"),
  folderMaterials: (courseId: number) => req<Material[]>("GET", `/api/courses/${courseId}/folder-materials`),

  sessions: (courseId?: number) => req<SessionSummary[]>("GET", `/api/sessions${courseId ? `?course_id=${courseId}` : ""}`),
  createSession: (b: { course_id: number; date: string; language: Lang; source: Source }) =>
    req<SessionSummary>("POST", "/api/sessions", b),
  session: (id: number) => req<SessionDetail>("GET", `/api/sessions/${id}`),
  stop: (id: number) => req<SessionSummary>("POST", `/api/sessions/${id}/stop`),
  bookmark: (id: number, at_ms: number, note = "") => req<Bookmark>("POST", `/api/sessions/${id}/bookmarks`, { at_ms, note }),
  uploadMaterials: (id: number, files: File[]) => {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    return req<Material[]>("POST", `/api/sessions/${id}/materials`, fd);
  },
  linkMaterials: (id: number, names: string[]) => req<Material[]>("POST", `/api/sessions/${id}/materials/link`, { names }),

  estimate: (id: number, kinds: AiKind[]) =>
    req<{ usd: number; input_tokens: number; output_tokens: number }>("POST", `/api/sessions/${id}/ai/estimate`, { kinds }),
  runAi: (id: number, kinds: AiKind[]) => req<Job>("POST", `/api/sessions/${id}/ai`, { kinds }),
  translateSegment: (segId: number) => req<Segment>("POST", `/api/segments/${segId}/translate`),
  job: (id: string) => req<Job>("GET", `/api/jobs/${id}`),

  upload: (file: File, courseId: number, date: string, language: Lang, onProgress?: (p: number) => void) =>
    new Promise<SessionSummary>((resolve, reject) => {
      // XHR for upload progress (fetch has no upload progress events)
      const fd = new FormData();
      fd.append("file", file);
      fd.append("course_id", String(courseId));
      fd.append("date", date);
      fd.append("language", language);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/uploads");
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => {
        const body = JSON.parse(xhr.responseText || "{}");
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else reject(new ApiError(typeof body.detail === "string" ? body.detail : `업로드 실패 (${xhr.status})`));
      };
      xhr.onerror = () => reject(new ApiError("업로드 중 연결이 끊겼습니다"));
      xhr.send(fd);
    }),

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
