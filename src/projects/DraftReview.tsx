import { useMemo, useState } from "react";
import { Box, CheckCircle2, TriangleAlert } from "lucide-react";
import { useLanguage } from "../design/Language";
import { columns, emptySection, finishDraft, kinds, materials, sectionFieldLabels, sectionFields, sectionKeys, sectionLabels, sectionOptions, validateRow, type Draft, type Intake, type Key, type SectionText } from "./intake";

export type ReviewedDraft = {
  input: ReturnType<typeof finishDraft>["input"];
  intake: Intake;
  questions: string[];
  answers: string[];
  source: string;
};

export default function DraftReview({ draft, questions, model, plan, source, onCreate }: {
  draft: Draft; questions: string[]; model?: string; plan?: string; source: string;
  onCreate: (draft: ReviewedDraft) => void;
}) {
  const { locale, t } = useLanguage();
  const en = locale === "en";
  const [rows, setRows] = useState(draft.rows);
  const [index, select] = useState(0);
  const [answers, setAnswers] = useState(() => questions.map(() => ""));
  const [accepted, accept] = useState(false);
  const [error, setError] = useState("");
  const checks = useMemo(() => rows.map(validateRow), [rows]);
  const invalid = checks.filter(c => c.invalid.length).length;
  const missing = answers.filter(a => !a.trim()).length;
  const row = rows[index];
  const update = (key: Key, value: string) => {
    accept(false);
    setError("");
    setRows(rows.map((r, i) => i === index ? { ...r, values: { ...r.values, [key]: value } } : r));
  };
  const section = row.section ?? emptySection();
  const initialSection = draft.rows[index].section ?? emptySection();
  const updateSection = (patch: Partial<SectionText>) => {
    accept(false);
    setError("");
    setRows(rows.map((r, i) => i === index ? { ...r, section: { ...(r.section ?? emptySection()), ...patch } } : r));
  };
  const options = sectionOptions(row.kind);
  // Show unused but supplied thicknesses too, so they can be cleared instead of silently dropped.
  const sectionInputs = sectionKeys.filter(k => sectionFields(section.type).includes(k) || section[k]);
  function create() {
    if (invalid || !accepted) return;
    try {
      const { input, parts } = finishDraft(draft, rows, en);
      onCreate({ input, intake: { parts, model, plan }, questions, answers: answers.map(a => a.trim()), source });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  return <section className="in-review" aria-label={en ? "Review draft" : "核对构件草稿"}>
    <header><h3>{en ? "Check the component schedule" : "核对构件草稿"}</h3>
      <span>{rows.length} {en ? "parts" : "个构件"} · {invalid} {en ? "incomplete" : "个需补录"} · {missing} {en ? "open questions" : "项待确认"}</span>
    </header>
    {questions.length > 0 && <div className="in-questions">
      <strong>{en ? "Review questions" : "待确认事项"}</strong>
      <p>{en ? "Answers document your decision. Edit the values below separately. Open items follow the draft into the workspace." : "回答会随初模保存。涉及数值的决定请同步填入构件栏，未答事项会带入工作台。"}</p>
      {questions.map((q, i) => <label key={i}>{q}
        <input className="pr-name-input" value={answers[i]} maxLength={500} placeholder={en ? "Answer or leave open" : "填写依据或处理决定，也可留待初模中核对"}
          onChange={e => { accept(false); setAnswers(answers.map((a, j) => i === j ? e.target.value : a)); }}/>
      </label>)}
    </div>}
    <div className="in-review-grid">
      <div className="in-list" aria-label={en ? "Component schedule" : "构件清单"}>
        {rows.map((r, i) => <button type="button" key={r.id} aria-pressed={i === index} onClick={() => select(i)}>
          {checks[i].invalid.length ? <TriangleAlert size={16} className="in-warn"/> : <CheckCircle2 size={16}/>}
          <code>{r.id}</code><span>{t(r.name)}</span>
          <small>{checks[i].invalid.length || (r.generated ? en ? "Auto ID" : "自动编号" : "")}</small>
        </button>)}
      </div>
      <div className="in-values">
        <header><b>{row.id} · {t(kinds[row.kind][1])}</b><span>{row.source || source}</span></header>
        <p>{en ? "Centre in metres · X longitudinal, Y vertical, Z transverse. Missing offsets start at zero." : "中心坐标用米表示，X 纵向、Y 竖向、Z 横向。未指定的附加偏移按 0 处理。"}</p>
        <div className="in-fields">{columns.map(col => {
          const key = col.key;
          const value = row.values[key];
          const bad = checks[index].invalid.includes(key);
          const initial = draft.rows[index].values[key];
          const unit = col.unit === "—" ? "" : col.unit;
          const label = t(col.label) + (unit ? " · " + unit : "");
          return <label key={key}>{label}
            {key === "material"
              ? <select className="pr-name-input" aria-invalid={bad} value={value} onChange={e => update(key, e.target.value)}>
                {bad && <option value={value}>{value || (en ? "Choose" : "请选择")}</option>}
                {materials.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
              : <input className="pr-name-input" inputMode="decimal" aria-label={row.id + " " + key} value={value} aria-invalid={bad}
                placeholder={en ? "Required" : "需补录"} onChange={e => update(key, e.target.value)}/>}
            {bad ? <small className="in-warn">{key === "material" ? (en ? "Check grade" : "核对材料牌号") : "min" in col ? col.min + " – " + col.max : en ? "Enter a number" : "需填写有效数值"}</small>
              : value !== initial && <small>{initial ? (en ? "Original " : "原值 ") + initial : en ? "Entered" : "已补录"}</small>}
          </label>;
        })}</div>
        {(options.length > 0 || section.type || sectionInputs.length > 0) && <fieldset className="in-section">
          <legend>{en ? "Cross-section (optional)" : "截面（可选）"}</legend>
          <p>{en ? "Thicknesses in metres. Enter only values shown on the drawing; nothing is assumed." : "厚度以米计，按图纸填写，系统不会推测缺失厚度。"}</p>
          <div className="in-fields">
            <label>{en ? "Section" : "截面类型"}
              <select className="pr-name-input" aria-label={row.id + " section"} aria-invalid={checks[index].invalid.includes("section")} value={section.type}
                onChange={e => updateSection({ type: e.target.value as SectionText["type"] })}>
                <option value="">{en ? "Not specified" : "未指定"}</option>
                {[...new Set([...options, ...(section.type ? [section.type] : [])])].map(type =>
                  <option key={type} value={type}>{sectionLabels[type][en ? 1 : 0]}</option>)}
              </select>
              {checks[index].invalid.includes("section")
                ? <small className="in-warn">{section.type && !options.includes(section.type)
                  ? (en ? "Not available for this component" : "该构件不适用此截面")
                  : (en ? "Thicknesses must fit inside width and height" : "厚度须小于构件宽度和高度")}</small>
                : section.type !== initialSection.type && <small>{en ? "Original " : "原值 "}{initialSection.type ? sectionLabels[initialSection.type][en ? 1 : 0] : en ? "none" : "未指定"}</small>}
            </label>
            {sectionInputs.map(key => {
              const bad = checks[index].invalid.includes(key);
              const used = sectionFields(section.type).includes(key);
              return <label key={key}>{sectionFieldLabels[key][en ? 1 : 0]} · m
                <input className="pr-name-input" inputMode="decimal" aria-label={row.id + " " + key} value={section[key]} aria-invalid={bad}
                  placeholder={en ? "Required" : "需补录"} onChange={e => updateSection({ [key]: e.target.value })}/>
                {bad ? <small className="in-warn">{used ? (en ? "Enter a positive thickness" : "需填写正的厚度") : (en ? "Not used by this section; clear it" : "此截面不使用，请清空")}</small>
                  : section[key] !== initialSection[key] && <small>{initialSection[key] ? (en ? "Original " : "原值 ") + initialSection[key] : en ? "Entered" : "已补录"}</small>}
              </label>;
            })}
          </div>
        </fieldset>}
        {!!invalid && <button type="button" className="in-link" onClick={() => {
          const next = checks.findIndex((c, i) => c.invalid.length && i > index);
          select(next < 0 ? checks.findIndex(c => c.invalid.length) : next);
        }}>{en ? "Go to missing values" : "定位需补录的构件"} →</button>}
      </div>
    </div>
    <div className="in-confirm">
      <label><input type="checkbox" disabled={!!invalid} checked={accepted} onChange={e => accept(e.target.checked)}/>
        {en ? "Use these values for a preliminary model. Materials, connections and open items still need review." : "按以上数值生成初模，材料、连接和未答问题仍需核对。"}</label>
      <button className="pr-primary" type="button" onClick={create} disabled={!accepted || !!invalid}><Box size={16}/>{en ? "Create initial model" : "生成三维初模"}</button>
    </div>
    {error && <p role="alert" className="pr-error">{error}</p>}
  </section>;
}
