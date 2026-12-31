import { useLanguage } from "../design/Language";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, BookOpen, Box, Check, CheckCircle2, ChevronDown, FileText, Info, PanelRightClose, Save, ShieldCheck } from "lucide-react";
import { validSection, fields, parameterSchema, type ModelComponent, type ModelSession, type Parameters } from "../modeling/engine";
import { getEvidence, setEvidence, type EvidenceRecord, type TaskState } from "./workflow";
import { formatParamValue, stripTrailingId } from "./format";
import "./inspector.css";

type ParameterKey = keyof Parameters;
type ParameterDraft = Record<ParameterKey, string>;
type EvidenceDraft = Pick<EvidenceRecord, "source" | "reference" | "note">;
type EvidenceDrafts = Record<ParameterKey, EvidenceDraft>;

const parameterKeys: ParameterKey[] = ["length", "width", "height", "material", "elasticModulus", "density", "poisson", "offsetX", "offsetZ"];
const materialNames: Record<Parameters["material"], string> = {
  "C40 concrete": "C40 混凝土",
  "C50 concrete": "C50 混凝土",
  "Structural steel": "结构钢",
};
const sourceLabels: Record<EvidenceRecord["source"], string> = {
  import: "导入值",
  drawing: "图纸",
  measurement: "实测",
  assumption: "建模假设",
  engineer: "人工核对",
};
const keyLabel = (key: ParameterKey) => key === "material" ? "材料" : fields.find((item) => item.key === key)?.label ?? key;
const keyUnit = (key: ParameterKey) => fields.find((item) => item.key === key)?.unit ?? "";
const displayValue = (key: ParameterKey, value: string | number) => key === "material" ? materialNames[value as Parameters["material"]] ?? String(value) : formatParamValue(key, value);
const parameterDraft = (parameters: Parameters): ParameterDraft => Object.fromEntries(parameterKeys.map((key) => [key, String(parameters[key])])) as ParameterDraft;
const evidenceDraft = (record?: EvidenceRecord): EvidenceDraft => ({ source: record?.source ?? "drawing", reference: record?.reference ?? "", note: record?.note ?? "" });
const allEvidenceDrafts = (task: TaskState, componentId: string): EvidenceDrafts => Object.fromEntries(parameterKeys.map((key) => [key, evidenceDraft(getEvidence(task, componentId, key))])) as EvidenceDrafts;
const sameEvidenceDraft = (left: EvidenceDraft, right: EvidenceDraft) => left.source === right.source && left.reference === right.reference && left.note === right.note;

function parseDraft(draft: ParameterDraft) {
  const candidate = Object.fromEntries(parameterKeys.map((key) => [key, key === "material" ? draft[key] : draft[key].trim() === "" ? Number.NaN : Number(draft[key])]));
  const parsed = parameterSchema.safeParse(candidate);
  const errors: Partial<Record<ParameterKey, string>> = {};
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as ParameterKey;
      const definition = fields.find((item) => item.key === key);
      errors[key] = key === "material" ? "请选择支持的材料。" : !draft[key]?.trim() || !Number.isFinite(Number(draft[key])) ? "请输入有效数值。" : `允许范围：${definition?.min}–${definition?.max} ${definition?.unit === "—" ? "" : definition?.unit}`;
    }
  }
  return { parsed, errors };
}

export type TaskInspectorProps = {
  session: ModelSession;
  component: ModelComponent;
  task: TaskState;
  blocked: boolean;
  onTaskChange: (next: TaskState) => void;
  onApply: (parameters: Parameters) => void;
  onConfirmMaterial: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onCollapse?: () => void;
};

export function TaskInspector({ session, component, task, blocked, onTaskChange, onApply, onConfirmMaterial, onDirtyChange, onCollapse }: TaskInspectorProps) {
  const { locale, formatMessage, t } = useLanguage();
  const [tab, setTab] = useState<"parameters" | "evidence">("parameters");
  const [draft, setDraft] = useState(() => parameterDraft(component.parameters));
  const [focusedField, setFocusedField] = useState<Exclude<ParameterKey, "material"> | null>(null);
  const [evidenceField, setEvidenceField] = useState<ParameterKey>("length");
  const [evidenceDrafts, setEvidenceDrafts] = useState(() => allEvidenceDrafts(task, component.id));
  const [evidenceError, setEvidenceError] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const [pendingEvidence, setPendingEvidence] = useState<EvidenceRecord | null>(null);
  const [materialChecked, setMaterialChecked] = useState(false);

  // A model revision changes the meaning of both parameter and evidence drafts.
  useEffect(() => {
    setDraft(parameterDraft(component.parameters));
    setEvidenceDrafts(allEvidenceDrafts(task, component.id));
    setEvidenceError("");
    setSaveMessage("");
    setPendingEvidence(null);
    setMaterialChecked(false);
  }, [component.id, session.revision]);

  const validation = useMemo(() => parseDraft(draft), [draft]);
  const incompatible = validation.parsed.success && !validSection(component.kind, component.section, validation.parsed.data);
  const changedKeys = parameterKeys.filter((key) => key === "material" ? draft[key] !== component.parameters[key] : draft[key].trim() === "" || Number(draft[key]) !== component.parameters[key]);
  const parametersDirty = changedKeys.length > 0;
  const dirtyEvidenceKeys = parameterKeys.filter((key) => !sameEvidenceDraft(evidenceDrafts[key], evidenceDraft(getEvidence(task, component.id, key))));
  const isDirty = parametersDirty || dirtyEvidenceKeys.length > 0;
  useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);
  // The parent persists records. Only acknowledge a save after its updated state
  // comes back; a storage error must leave the draft available for retry.
  useEffect(() => {
    if (!pendingEvidence) return;
    const saved = getEvidence(task, pendingEvidence.componentId, pendingEvidence.field);
    if (saved?.updatedAt !== pendingEvidence.updatedAt || saved.valueSnapshot !== pendingEvidence.valueSnapshot) return;
    setEvidenceDrafts((before) => ({ ...before, [saved.field]: evidenceDraft(saved) }));
    setSaveMessage(`已保存${keyLabel(saved.field)}的依据，关联当前值 ${displayValue(saved.field, saved.valueSnapshot)}。`);
    setPendingEvidence(null);
  }, [task, pendingEvidence]);

  const record = getEvidence(task, component.id, evidenceField);
  const currentValue = component.parameters[evidenceField];
  const evidenceMatches = !!record && record.valueSnapshot === String(currentValue);
  const evidenceCount = parameterKeys.filter((key) => !!getEvidence(task, component.id, key)).length;
  const editor = evidenceDrafts[evidenceField];
  const editorDirty = dirtyEvidenceKeys.includes(evidenceField);
  const canSaveEvidence = !blocked && (editorDirty || !record || !evidenceMatches);

  const updateDraft = (key: ParameterKey, value: string) => {
    setDraft((before) => ({ ...before, [key]: value }));
    setMaterialChecked(false);
  };
  const updateEvidence = (patch: Partial<EvidenceDraft>) => {
    setEvidenceDrafts((before) => ({ ...before, [evidenceField]: { ...before[evidenceField], ...patch } }));
    setEvidenceError("");
    setSaveMessage("");
  };
  const saveEvidence = () => {
    if (!canSaveEvidence) return;
    if (!editor.reference.trim() || !editor.note.trim()) {
      setEvidenceError("请填写资料名称 / 定位及依据说明，再保存记录。");
      return;
    }
    const saved: EvidenceRecord = {
      componentId: component.id,
      field: evidenceField,
      source: editor.source,
      reference: editor.reference.trim(),
      note: editor.note.trim(),
      valueSnapshot: String(currentValue),
      updatedAt: new Date().toISOString(),
    };
    try {
      setPendingEvidence(saved);
      onTaskChange(setEvidence(task, saved));
      setEvidenceError("");
    } catch (error) {
      setPendingEvidence(null);
      setEvidenceError(error instanceof Error ? error.message : "依据记录未能保存，请重试。");
    }
  };

  const numericInput = (key: Exclude<ParameterKey, "material">) => {
    const definition = fields.find((item) => item.key === key)!;
    const id = `ti-${component.id}-${key}`;
    const itemEvidence = getEvidence(task, component.id, key);
    const rawValue = draft[key];
    const formattedValue = formatParamValue(key, rawValue);
    const isFocused = focusedField === key;
    const shownValue = isFocused ? rawValue : formattedValue;
    return <div className="ti-field" key={key}>
      <label htmlFor={id}>{t(definition.label)}</label>
      <div className={`ti-input-wrap${validation.errors[key] ? " ti-invalid" : ""}`}>
        <input id={id} data-parameter={key} type="number" inputMode="decimal" step="any" min={definition.min} max={definition.max} value={shownValue} title={!isFocused && shownValue !== rawValue ? rawValue : undefined} disabled={blocked} onFocus={() => setFocusedField(key)} onBlur={() => setFocusedField((curr) => curr === key ? null : curr)} onChange={(event) => updateDraft(key, event.target.value)} aria-invalid={!!validation.errors[key]} aria-describedby={validation.errors[key] ? `${id}-error` : undefined} />
        <span>{definition.unit}</span>
      </div>
      {validation.errors[key] && <p className="ti-field-error" id={`${id}-error`}>{validation.errors[key]}</p>}
      <button type="button" className={`ti-source-link${itemEvidence && itemEvidence.valueSnapshot !== String(component.parameters[key]) ? " ti-source-stale" : ""}`} onClick={() => { setEvidenceField(key); setTab("evidence"); setSaveMessage(""); setEvidenceError(""); }}>
        <BookOpen size={12} />{itemEvidence ? t(sourceLabels[itemEvidence.source]) + t(itemEvidence.valueSnapshot === String(component.parameters[key]) ? " · 已记录" : " · 值已变化") : t("未附依据")}
      </button>
    </div>;
  };

  const fullName = t(component.name);
  const titleName = stripTrailingId(fullName, component.id);

  return <aside className="ti-inspector" aria-label={t("构件参数与来源依据")}>
    <header className="ti-header">
      <div className="ti-object-icon"><Box size={20} strokeWidth={1.6} /></div>
      <div className="ti-object-title">
        <div className="ti-object-meta">
          <span className="ti-eyebrow">{t("构件检查器")}</span>
          <div className="ti-header-actions">
            <span className="ti-revision">v{session.revision}</span>
            {onCollapse && (
              <button
                type="button"
                className="ti-collapse-btn"
                onClick={onCollapse}
                title={locale === "en" ? "Collapse inspector (I)" : "收起检查器 (I)"}
                aria-label={locale === "en" ? "Collapse inspector" : "收起检查器"}
              >
                <PanelRightClose size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <h2 title={fullName}>{titleName}</h2>
        <div className="ti-id-row"><code className="ti-id-badge" title={component.id}>{component.id}</code></div>
      </div>
    </header>
    <div className="ti-tabs" role="tablist" aria-label={t("构件信息")}>
      <button type="button" role="tab" id="ti-tab-parameters" aria-controls="ti-panel-parameters" aria-selected={tab === "parameters"} className={tab === "parameters" ? "ti-active" : ""} onClick={() => setTab("parameters")}>{t("参数")}{parametersDirty && <i className="ti-dirty-dot" />}</button>
      <button type="button" role="tab" id="ti-tab-evidence" aria-controls="ti-panel-evidence" aria-selected={tab === "evidence"} className={tab === "evidence" ? "ti-active" : ""} onClick={() => setTab("evidence")}>{t("来源依据 ")}<span>{evidenceCount}/{parameterKeys.length}</span>{dirtyEvidenceKeys.length > 0 && <i className="ti-dirty-dot" />}</button>
    </div>
    {tab === "parameters" ? <div className="ti-scroll" role="tabpanel" id="ti-panel-parameters" aria-labelledby="ti-tab-parameters">
      {blocked && <p className="ti-inline-notice"><Info size={15} />{locale === "en" ? "Finish the assistant request or review its preview before editing." : "请先完成助手请求，或应用、放弃修改预览。"}</p>}
      <form className="ti-parameter-form" onSubmit={(event) => { event.preventDefault(); if (!blocked && !incompatible && parametersDirty && validation.parsed.success && !dirtyEvidenceKeys.length) onApply(validation.parsed.data); }}>
        <section className="ti-section">
          <div className="ti-section-heading"><h3>{t("几何尺寸")}</h3><span>{t("单位与模型一致")}</span></div>
          <div className="ti-fields">{numericInput("length")}{numericInput("width")}{numericInput("height")}</div>
        </section>
        <section className="ti-section ti-material-section">
          <div className="ti-section-heading"><h3>{t("材料")}</h3><span className={component.materialConfirmed ? "ti-status-confirmed" : "ti-status-pending"}>{component.materialConfirmed ? t("已人工核对") : t("待人工核对")}</span></div>
          <label className="ti-sr-only" htmlFor={`ti-${component.id}-material`}>{t("材料类型")}</label>
          <select className="ti-select" id={`ti-${component.id}-material`} data-parameter="material" disabled={blocked} value={draft.material} onChange={(event) => updateDraft("material", event.target.value)}>
            {Object.entries(materialNames).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </select>
          <p className="ti-helper">{t("材料名称与下方物理参数分别保存，选择材料后请核对数值。")}</p>
          <details className="ti-details" open={!!validation.errors.elasticModulus || !!validation.errors.density || !!validation.errors.poisson || undefined}>
            <summary><span>{t("材料物理参数")}</span><ChevronDown size={15} /></summary>
            <div className="ti-fields">{numericInput("elasticModulus")}{numericInput("density")}{numericInput("poisson")}</div>
          </details>
        </section>
        <section className="ti-section ti-position-section">
          <details className="ti-details" open={!!validation.errors.offsetX || !!validation.errors.offsetZ || undefined}>
            <summary><span>{t("位置偏移")}</span><ChevronDown size={15} /></summary>
            <div className="ti-fields">{numericInput("offsetX")}{numericInput("offsetZ")}</div>
          </details>
        </section>
        {parametersDirty && <section className="ti-change-preview" aria-label={t("修改预览")}>
          <div className="ti-section-heading"><h3>{t("修改预览")}</h3><span>{changedKeys.length} {t(" 项待应用")}</span></div>
          {changedKeys.map((key) => <div className="ti-change" key={key}><span>{t(keyLabel(key))}</span><div><s>{t(displayValue(key, component.parameters[key]))}</s><ArrowRight size={12} /><b>{t(displayValue(key, draft[key] || "未填写"))}</b>{keyUnit(key) !== "—" && <small>{keyUnit(key)}</small>}</div></div>)}
          <p className="ti-helper">{t("应用后生成新版本；已有分析结果需重新核对。")}</p>
        </section>}
        {incompatible && <p className="ti-field-error" role="alert">{locale === "en" ? "The new dimensions leave no space between the section plates. Check width and height." : "新尺寸与截面板厚冲突，请核对宽度和高度。"}</p>}
        <div className="ti-apply-actions">
          <button type="submit" className="ti-button ti-primary" disabled={blocked || incompatible || !parametersDirty || !validation.parsed.success || !!dirtyEvidenceKeys.length}><Check size={15} />{t("应用修改")}</button>
          <button type="button" className="ti-button ti-secondary" disabled={!parametersDirty} onClick={() => setDraft(parameterDraft(component.parameters))}>{t("放弃")}</button>
        </div>
        {!!dirtyEvidenceKeys.length && parametersDirty && <p className="ti-draft-reminder">{t("来源依据中还有 ")}{dirtyEvidenceKeys.length} {t(" 项未保存的编辑，请先保存或放弃，再应用参数。")}</p>}
      </form>
      <section className={`ti-material-check${component.materialConfirmed ? " ti-is-confirmed" : ""}`}>
        <div className="ti-review-title">{component.materialConfirmed ? <CheckCircle2 size={17} /> : <ShieldCheck size={17} />}<h3>{component.materialConfirmed ? t("当前材料已核对") : t("核对当前材料输入")}</h3></div>
        <p className="ti-review-material">{t(materialNames[component.parameters.material])}</p>
        <div className="ti-material-values"><span>E <b>{formatParamValue("elasticModulus", component.parameters.elasticModulus)}</b> MPa</span><span>ρ <b>{formatParamValue("density", component.parameters.density)}</b> kg/m³</span><span>ν <b>{formatParamValue("poisson", component.parameters.poisson)}</b></span></div>
        {!component.materialConfirmed && <>
          <label className="ti-check-label"><input type="checkbox" checked={materialChecked} disabled={blocked || parametersDirty} onChange={(event) => setMaterialChecked(event.target.checked)} /><span>{t("已对照资料核对上述材料和三个物理参数")}</span></label>
          <button type="button" className="ti-button ti-review-button" disabled={blocked || parametersDirty || !materialChecked} onClick={() => { if (!blocked && !parametersDirty && materialChecked) { onConfirmMaterial(); setMaterialChecked(false); } }}><Check size={14} />{t("确认当前材料输入")}</button>
          {parametersDirty && <p className="ti-helper">{t("请先应用或放弃修改，再确认当前值。")}</p>}
        </>}
        <p className="ti-helper">{t("此操作记录输入核对，不构成结构安全结论。")}</p>
      </section>
    </div> : <div className="ti-scroll" role="tabpanel" id="ti-panel-evidence" aria-labelledby="ti-tab-evidence">
      <section className="ti-section ti-evidence-intro"><FileText size={19} /><div><h3>{t("每个值，都有来处")}</h3><p>{t("记录资料、定位与取值理由。导入值只表示已载入，尚未经过核验。")}</p></div></section>
      <div className="ti-evidence-fields" aria-label={t("选择需要记录依据的参数")}>{parameterKeys.map((key) => {
        const item = getEvidence(task, component.id, key);
        const matches = item?.valueSnapshot === String(component.parameters[key]);
        return <button type="button" key={key} className={evidenceField === key ? "ti-selected" : ""} aria-pressed={evidenceField === key} onClick={() => { setEvidenceField(key); setEvidenceError(""); setSaveMessage(""); }}><span>{t(keyLabel(key))}</span><i className={dirtyEvidenceKeys.includes(key) ? "ti-mark-draft" : item ? matches ? "ti-mark-saved" : "ti-mark-stale" : "ti-mark-empty"} title={dirtyEvidenceKeys.includes(key) ? t("有未保存的编辑") : item ? matches ? t("已有当前值记录") : t("值已变化，请复核依据") : t("未附依据")} /></button>;
      })}</div>
      <form className="ti-evidence-editor" onSubmit={(event) => { event.preventDefault(); saveEvidence(); }}>
        <div className="ti-current-value"><span>{t("当前")}{t(keyLabel(evidenceField))}</span><b>{t(displayValue(evidenceField, currentValue))} <small>{keyUnit(evidenceField) !== "—" ? keyUnit(evidenceField) : ""}</small></b></div>
        <div className={`ti-evidence-state${record && !evidenceMatches ? " ti-evidence-outdated" : ""}`}>
          {record ? <><span>{evidenceMatches ? <Check size={13} /> : <Info size={13} />}{evidenceMatches ? t("记录与当前值一致") : formatMessage("记录关联旧值 {0}，需要复核", displayValue(evidenceField, record.valueSnapshot))}</span><small>{t(sourceLabels[record.source])}{record.source === "import" ? t(" · 未核验") : t(" · 由用户记录")}</small></> : <span><Info size={13} />{t("当前值未附依据")}</span>}
        </div>
        <label className="ti-editor-label" htmlFor="ti-evidence-source">{t("来源类型")}</label>
        <select className="ti-select" id="ti-evidence-source" value={editor.source} disabled={blocked} onChange={(event) => updateEvidence({ source: event.target.value as EvidenceRecord["source"] })}>{Object.entries(sourceLabels).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}</select>
        <label className="ti-editor-label" htmlFor="ti-evidence-reference">{t("资料名称 / 定位 ")}<span>{t("必填")}</span></label>
        <input className="ti-text-input" id="ti-evidence-reference" type="text" value={editor.reference} disabled={blocked} maxLength={500} placeholder={t("例如：图纸名称、页码或测量记录编号")} onChange={(event) => updateEvidence({ reference: event.target.value })} />
        <label className="ti-editor-label" htmlFor="ti-evidence-note">{t("依据说明 ")}<span>{t("必填")}</span></label>
        <textarea className="ti-textarea" id="ti-evidence-note" value={editor.note} disabled={blocked} maxLength={2000} rows={4} placeholder={t("说明如何从资料得到此值；若为假设，请写明理由与待核实内容。")} onChange={(event) => updateEvidence({ note: event.target.value })} />
        {editor.source === "import" && <p className="ti-inline-notice"><Info size={14} />{t("导入记录不会自动标为已验证。")}</p>}
        {evidenceError && <p className="ti-field-error" role="alert">{t(evidenceError)}</p>}
        {saveMessage && <p className="ti-save-message" role="status"><CheckCircle2 size={14} />{t(saveMessage)}</p>}
        <div className="ti-evidence-actions"><button type="submit" className="ti-button ti-primary" disabled={!canSaveEvidence}><Save size={14} />{t("保存依据")}</button><button type="button" className="ti-button ti-secondary" disabled={!editorDirty} onClick={() => { setEvidenceDrafts((before) => ({ ...before, [evidenceField]: evidenceDraft(record) })); setEvidenceError(""); setSaveMessage(""); }}>{t("放弃")}</button></div>
        <p className="ti-helper">{t("保存时关联当前已应用的值，参数草稿不包含在内。记录不会自动证明资料或参数正确。")}</p>
        {record?.updatedAt && <p className="ti-record-time">{t("上次记录：")}{new Date(record.updatedAt).toLocaleString(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</p>}
      </form>
    </div>}
  </aside>;
}

export default TaskInspector;
