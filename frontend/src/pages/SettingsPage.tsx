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

export function SettingsPage() {
  const { data: settings, setData } = useLoad(api.settings, []);
  const { data: courses, setData: setCourses } = useLoad(api.courses, []);
  const { data: folders } = useLoad(api.materialsFolders, []);
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const save = async (patch: Partial<Settings> & { anthropic_key?: string }) => {
    const s = await api.saveSettings(patch);
    setData(s);
    setMsg("저장했습니다");
    setTimeout(() => setMsg(null), 2000);
  };

  const patchCourse = async (c: Course, patch: Partial<Course>) => {
    const u = await api.patchCourse(c.id, patch);
    setCourses((courses ?? []).map((x) => (x.id === u.id ? u : x)));
  };

  if (!settings) return <div className="page">불러오는 중…</div>;

  return (
    <div className="page narrow">
      <h1>설정 {msg && <span className="saved">{msg}</span>}</h1>

      <section className="card stack-sm">
        <h3>Claude API 키</h3>
        <div className="muted small">
          등록만 해두면 번역·요약 등 버튼을 누를 때만 사용합니다. 키는 이 노트북의 데이터 폴더에만 저장되고 화면에 다시 표시되지 않습니다.
        </div>
        <div className="row">
          <span className={settings.anthropic_key_set ? "ok" : "warn"}>{settings.anthropic_key_set ? "● 등록됨" : "● 미등록"}</span>
          <input type="password" placeholder="sk-ant-..." value={key} onChange={(e) => setKey(e.target.value)} />
          <button className="btn" disabled={!key.trim()} onClick={async () => { await save({ anthropic_key: key }); setKey(""); }}>
            {settings.anthropic_key_set ? "변경" : "등록"}
          </button>
        </div>
      </section>

      <section className="card stack-sm">
        <h3>기능별 Claude 모델</h3>
        {MODEL_KEYS.map(([k, label]) => (
          <label key={k} className="field-row">
            <span>{label}</span>
            <select value={settings.models[k]} onChange={(e) => save({ models: { ...settings.models, [k]: e.target.value } })}>
              {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
        ))}
      </section>

      <section className="card stack-sm">
        <h3>녹음 파일 보관</h3>
        <select value={settings.audio_retention} onChange={(e) => save({ audio_retention: e.target.value as Settings["audio_retention"] })}>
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
        {courses?.map((c) => (
          <div key={c.id} className="course-settings stack-sm">
            <div className="row">
              <strong>{c.name}</strong>
              <select value={c.language} onChange={(e) => patchCourse(c, { language: e.target.value as Course["language"] })}>
                <option value="ko">한국어 수업</option>
                <option value="en">영어 수업</option>
              </select>
              {settings.materials_dir && (
                <select value={c.materials_subdir ?? ""} onChange={(e) => patchCourse(c, { materials_subdir: e.target.value || null })}>
                  <option value="">자료 폴더 연결 안 함</option>
                  {folders?.map((f) => <option key={f} value={f}>{f}</option>)}
                </select>
              )}
            </div>
            <textarea rows={2} placeholder="용어집: 이 과목에 자주 나오는 전공 용어를 쉼표로 (받아쓰기 정확도가 올라갑니다)"
              defaultValue={c.glossary} onBlur={(e) => e.target.value !== c.glossary && patchCourse(c, { glossary: e.target.value })} />
          </div>
        ))}
      </section>
    </div>
  );
}
