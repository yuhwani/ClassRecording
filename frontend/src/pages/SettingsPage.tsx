import { useState } from "react";
import { api } from "../api/client";
import { AI_LABELS, type Course, type Settings } from "../api/types";
import { useLoad } from "../hooks";

const MODELS = [
  { id: "claude-opus-5-5", label: "Opus 5.5 (가장 정확, 기본)" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5 (절반 가격)" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5 (가장 저렴)" },
];
const MODEL_KEYS: [string, string][] = [
  ...Object.entries(AI_LABELS),
  ["live_translate", "실시간·문장 번역"],
];

type CourseDraft = Pick<Course, "language" | "materials_subdir" | "glossary">;

export function SettingsPage() {
  const { data: settings, setData } = useLoad(api.settings, []);
  const { data: courses, setData: setCourses } = useLoad(api.courses, []);
  const { data: folders } = useLoad(api.materialsFolders, []);
  // Edits stay here until 저장 is pressed.
  const [key, setKey] = useState("");
  const [models, setModels] = useState<Record<string, string> | null>(null);
  const [retention, setRetention] = useState<Settings["audio_retention"] | null>(null);
  const [load, setLoad] = useState<Settings["live_load"] | null>(null);
  const [courseDraft, setCourseDraft] = useState<Record<number, Partial<CourseDraft>>>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (!settings) return <div className="page">불러오는 중…</div>;

  const curModels = models ?? settings.models;
  const curRetention = retention ?? settings.audio_retention;
  const curLoad = load ?? settings.live_load;
  const course = (c: Course): CourseDraft => ({ language: c.language, materials_subdir: c.materials_subdir, glossary: c.glossary, ...courseDraft[c.id] });
  const editCourse = (c: Course, patch: Partial<CourseDraft>) =>
    setCourseDraft((d) => ({ ...d, [c.id]: { ...d[c.id], ...patch } }));

  const modelsChanged = MODEL_KEYS.some(([k]) => curModels[k] !== settings.models[k]);
  const retentionChanged = curRetention !== settings.audio_retention;
  const loadChanged = curLoad !== settings.live_load;
  const changedCourses = (courses ?? []).filter((c) => {
    const d = course(c);
    return d.language !== c.language || (d.materials_subdir ?? null) !== (c.materials_subdir ?? null) || d.glossary !== c.glossary;
  });
  const dirty = !!key.trim() || modelsChanged || retentionChanged || loadChanged || changedCourses.length > 0;

  const discard = () => { setKey(""); setModels(null); setRetention(null); setLoad(null); setCourseDraft({}); setMsg(null); };

  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const patch: Partial<Settings> & { anthropic_key?: string } = {};
      if (key.trim()) patch.anthropic_key = key.trim();
      if (modelsChanged) patch.models = curModels;
      if (retentionChanged) patch.audio_retention = curRetention;
      if (loadChanged) patch.live_load = curLoad;
      if (Object.keys(patch).length) setData(await api.saveSettings(patch));
      if (changedCourses.length) {
        const updated = await Promise.all(changedCourses.map((c) => api.patchCourse(c.id, course(c))));
        setCourses((courses ?? []).map((x) => updated.find((u) => u.id === x.id) ?? x));
      }
      discard();
      setMsg({ ok: true, text: "저장했습니다" });
      setTimeout(() => setMsg(null), 2500);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page narrow settings-page">
      <h1>설정</h1>

      <section className="card stack-sm">
        <h3>Claude API 키</h3>
        <div className="muted small">
          등록만 해두면 번역·요약 등 버튼을 누를 때만 사용합니다. 키는 이 노트북의 데이터 폴더에만 저장되고 화면에 다시 표시되지 않습니다.
        </div>
        <div className="row">
          <span className={settings.anthropic_key_set ? "ok" : "warn"}>{settings.anthropic_key_set ? "등록됨" : "미등록"}</span>
          <input type="password" placeholder={settings.anthropic_key_set ? "바꿀 때만 새 키 입력 (sk-ant-...)" : "sk-ant-..."}
            value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        </div>
      </section>

      <section className="card stack-sm">
        <h3>기능별 Claude 모델</h3>
        {MODEL_KEYS.map(([k, label]) => (
          <label key={k} className="field-row">
            <span>{label}{curModels[k] !== settings.models[k] && <span className="changed-dot" title="저장 전" />}</span>
            <select value={curModels[k]} onChange={(e) => setModels({ ...curModels, [k]: e.target.value })}>
              {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
        ))}
      </section>

      <section className="card stack-sm">
        <h3>실시간 받아쓰기 부하{loadChanged && <span className="changed-dot" title="저장 전" />}</h3>
        {settings.stt_device === "cuda" ? (
          <div className="muted small">GPU로 받아쓰는 중입니다. 부하 걱정이 없어 항상 가장 정확한 설정(회색 자막 1초마다, 정밀 받아쓰기)으로 돌아갑니다.</div>
        ) : (<>
        <select value={curLoad} onChange={(e) => setLoad(e.target.value as Settings["live_load"])}>
          <option value="normal">보통 — 회색 임시 자막 2초마다 (CPU 가장 많이 씀)</option>
          <option value="balanced">절약 — 회색 임시 자막 4초마다 (약 30% 덜 씀)</option>
          <option value="low">조용 — 회색 임시 자막 없음 (약 절반, 팬 소리 최소)</option>
        </select>
        <div className="muted small">저장되는 문장의 정확도는 세 가지 모두 같습니다. 다음 녹음부터 적용됩니다.</div>
        </>)}
      </section>

      <section className="card stack-sm">
        <h3>녹음 파일 보관{retentionChanged && <span className="changed-dot" title="저장 전" />}</h3>
        <select value={curRetention} onChange={(e) => setRetention(e.target.value as Settings["audio_retention"])}>
          <option value="delete_after_refine">정밀 받아쓰기 후 삭제 (텍스트만 남김)</option>
          <option value="keep">계속 보관 (문장 클릭 재생 가능, 시간당 약 14MB)</option>
          <option value="none">보관 안 함</option>
        </select>
        <div className="muted small">데이터 폴더: {settings.data_dir}</div>
      </section>

      <section className="card stack-sm">
        <h3>과목 설정</h3>
        {!settings.materials_dir && (
          <div className="muted small">자료 폴더를 연결하려면 .env에 MATERIALS_DIR을 지정하고 다시 시작하세요.</div>
        )}
        {courses?.length === 0 && <div className="muted small">아직 폴더가 없습니다.</div>}
        {courses?.map((c) => {
          const d = course(c);
          return (
            <div key={c.id} className="course-settings stack-sm">
              <div className="row">
                <strong>{c.name}</strong>
                {changedCourses.includes(c) && <span className="changed-dot" title="저장 전" />}
                <select value={d.language} onChange={(e) => editCourse(c, { language: e.target.value as Course["language"] })}>
                  <option value="ko">한국어 수업</option>
                  <option value="en">영어 수업</option>
                </select>
                {settings.materials_dir && (
                  <select value={d.materials_subdir ?? ""} onChange={(e) => editCourse(c, { materials_subdir: e.target.value || null })}>
                    <option value="">자료 폴더 연결 안 함</option>
                    {folders?.map((f) => <option key={f} value={f}>{f}</option>)}
                  </select>
                )}
              </div>
              <textarea rows={2} placeholder="용어집: 이 과목에 자주 나오는 전공 용어를 쉼표로 (받아쓰기 정확도가 올라갑니다)"
                value={d.glossary} onChange={(e) => editCourse(c, { glossary: e.target.value })} />
            </div>
          );
        })}
      </section>

      <div className={`save-bar${dirty ? " dirty" : ""}`}>
        <span className={msg ? (msg.ok ? "ok" : "error-text") : "muted small"}>
          {msg ? msg.text : dirty ? "저장하지 않은 변경 사항이 있습니다" : "변경 사항 없음"}
        </span>
        <span className="spacer" />
        <button className="btn" onClick={discard} disabled={!dirty || saving}>되돌리기</button>
        <button className="btn primary" onClick={save} disabled={!dirty || saving}>{saving ? "저장 중…" : "저장"}</button>
      </div>
    </div>
  );
}
