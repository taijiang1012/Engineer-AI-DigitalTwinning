import { LocalAbaqusState, LocalSolveButton, useLocalAbaqus } from "./FemLocalAbaqus";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLanguage } from "../design/Language";
import { connectorUrl, storedKey } from "../setup/connector";
import "./femComponentPanel.css";

type SharedSection = {
  elset: string;
  keyword: string;
  sectionType: string;
  totalElementCount: number;
  otherElementCount: number;
  otherComponents: { id: string; name: string; elset: string }[];
};

type SharedMaterial = {
  material: string;
  otherComponents: { id: string; name: string; elset: string }[];
  otherElsets: string[];
};

type ComponentCandidate = {
  kind?: string;
  id?: string;
  label?: string;
  elset?: string;
  elementCount?: number;
  keyword?: string;
  sectionType?: string;
};

type SectionInfo = { keyword: string; elset: string; sectionType: string; params: Record<string, unknown> };

type ChangeRecord = { change_id: string; component_ids?: string[]; property?: string; created?: string };

type ComponentResponse = {
  status: "ok" | "ambiguous" | "not_found";
  reason?: string;
  task: string;
  run: string;
  version: string;
  modelFile?: string;
  modelSha256?: string;
  units?: string;
  id?: string;
  name?: string;
  elsets?: string[];
  elementTypes?: string[];
  elementCount?: number;
  elementIds?: string[];
  instances?: unknown[];
  pickedMember?: string | null;
  kind?: string;
  sections?: SectionInfo[];
  section?: {
    keyword: string;
    elset: string;
    material: string | null;
    sectionType: string;
    params: Record<string, unknown>;
  } | null;
  material?: { name: string; defined: boolean; lines?: string[] } | null;
  source?: {
    entryId?: string;
    source?: string;
    pages?: number[];
  } | null;
  sharedSectionComponents?: SharedSection[];
  sharedMaterialComponents?: SharedMaterial[];
  candidates?: ComponentCandidate[];
};

type ClarificationOption = {
  property: string;
  label: string;
  labelZh: string;
  formula: string;
};

type ProofInfo = {
  proofPassed: boolean;
  numberingPreserved: boolean;
  nodesBefore: number;
  nodesAfter: number;
  nodesChangedCount: number;
  elementsBefore: number;
  elementsAfter: number;
  changedCount: number;
  unchangedCount: number;
  outsideTargetChangedCount: number;
  changedElements: {
    elementId: string;
    inTarget: boolean;
    diffFields: string[];
  }[];
};

type PreviewResponse = {
  status: "ok" | "needs_clarification" | "ambiguous" | "not_found" | "rejected_by_proof" | "error";
  reason?: string;
  code?: string;
  previewId?: string;
  previewDigest?: string;
  baseVersion?: string;
  baseModelSha256?: string;
  afterModelSha256?: string;
  componentIds?: string[];
  property?: string;
  originalValue?: number;
  newValue?: number;
  unit?: string;
  baseUnit?: string;
  unitConversion?: { factor: number; from: string; to: string };
  formulas?: string[];
  changes?: { elset: string; property: string; originalValue: number; newValue: number; unit: string }[];
  affectedElsets?: string[];
  splitRequired?: boolean;
  sharedSections?: SharedSection[];
  sharedMaterials?: SharedMaterial[];
  recomputeItems?: string[];
  clarificationOptions?: ClarificationOption[];
  candidates?: ComponentCandidate[];
  proof?: ProofInfo;
  remodelWarning?: string;
};

type DecisionResponse = {
  status: string;
  changeId?: string | null;
  newModelSha256?: string | null;
  modelStatus?: string | null;
  deduplicated?: boolean;
  proof?: ProofInfo;
  pluginNote?: { status: string; delivered: boolean; reason?: string | null };
  error?: string;
};

type QaFact =
  | { kind: "material"; name: string; lines: string[] }
  | { kind: "section"; elset: string; sectionType: string; params: Record<string, unknown>; units?: string | null }
  | { kind: "elements"; elsets: string[]; count: number; types: string[] }
  | { kind: "shared"; sectionElements: number; materials: { material: string; components: string[] }[] }
  | { kind: "source"; entry?: string | null; text: string }
  | { kind: "version"; version: string; sha256: string };

type QaRecord = {
  status: "answered" | "forwarded";
  answeredBy: "record" | "plugin_note";
  question: string;
  answer: string | null;
  facts?: QaFact[];
  citations: string[];
  deliveryStatus: "sent" | "waiting" | "failed" | null;
  deliveryReason?: string | null;
  componentId?: string | null;
  version?: string;
};

export type FemComponentPanelProps = {
  baseUrl?: string;
  connectorKey?: string;
  taskName?: string;
  runId?: string;
  version?: string;
  selectedId?: string;
  onVersionCreated?: (changeId: string, modelSha256: string) => void;
};

const SECTION_NAMES: Record<string, [string, string]> = {
  SOLID_AREA: ["杆件（按面积）", "Bar (by area)"],
  TRUSS: ["杆件（按面积）", "Bar (by area)"],
  SHELL: ["板壳", "Shell"],
  CIRC: ["圆截面梁", "Circular beam"],
  GENERAL: ["通用梁截面", "General beam section"],
  BOX: ["箱形梁", "Box beam"],
  RECT: ["矩形梁", "Rectangular beam"],
  I: ["工字梁", "I-beam"],
  PIPE: ["圆管梁", "Pipe beam"],
};
const PROP_NAMES: Record<string, [string, string]> = {
  area: ["面积", "Area"],
  diameter: ["直径", "Diameter"],
  radius: ["半径", "Radius"],
  thickness: ["厚度", "Thickness"],
  integrationPoints: ["厚度方向积分点", "Integration points"],
  I11: ["惯性矩 I11", "Inertia I11"],
  I12: ["惯性积 I12", "Product of inertia I12"],
  I22: ["惯性矩 I22", "Inertia I22"],
  J: ["扭转常数 J", "Torsion constant J"],
  raw: ["尺寸", "Dimensions"],
  dim_l: ["轴线到底边 l", "Axis to bottom l"],
  dim_h: ["高 h", "Height h"],
  dim_a: ["宽 a", "Width a"],
  dim_b: ["高 b", "Height b"],
  dim_b1: ["下翼缘宽 b1", "Bottom flange width b1"],
  dim_b2: ["上翼缘宽 b2", "Top flange width b2"],
  dim_t1: ["板厚 t1", "Plate thickness t1"],
  dim_t2: ["板厚 t2", "Plate thickness t2"],
  dim_t3: ["板厚 t3", "Plate thickness t3"],
  dim_t4: ["板厚 t4", "Plate thickness t4"],
  dim_r: ["外半径 r", "Outer radius r"],
  dim_t: ["壁厚 t", "Wall thickness t"],
};
export const femPropName = (key: string, en: boolean) => PROP_NAMES[key]?.[en ? 1 : 0] ?? key;
const REASONS: Record<string, [string, string]> = {
  no_change: ["这个数值不会改变模型，请换一个值。", "This value leaves the model unchanged. Enter a different one."],
  unsupported_property: ["这种截面没有这个属性，请换一个属性。", "This section has no such property. Choose another one."],
  unsupported_section_type: ["暂不支持在这里修改这种截面，请回到建模步骤修改。", "This section type cannot be edited here. Change it in the modeling step."],
  invalid_target_value: ["这个数值会让截面不成立（例如为负或板厚超过外形），请换一个值。", "The section would not be a valid shape with this value."],
  no_section_assignment: ["模型文件里没有给这个构件指定截面，无法修改。", "The model file assigns no section to this component."],
};
const num = (v: unknown) => (typeof v === "number" ? String(Number(v.toPrecision(6))) : String(v ?? "—"));
const LENGTH_POWER: Record<string, number> = { area: 2, diameter: 1, radius: 1, thickness: 1, I11: 4, I12: 4, I22: 4, J: 4 };
const SUPERSCRIPT: Record<string, string> = { "^2": "²", "^4": "⁴" };
const prettyUnit = (u?: string) => (u || "").replace(/\^[24]/, (m) => SUPERSCRIPT[m]);

function sectionText(sec: { sectionType: string; params: Record<string, unknown> }, units: string | null | undefined, en: boolean): string {
  const i = en ? 1 : 0;
  const len = /^(mm|m|in)(?=-)/i.exec(units || "")?.[1].toLowerCase() ?? "";
  const shown = Object.entries(sec.params || {}).map(([k, v]) => {
    const p = len ? LENGTH_POWER[k] ?? (k.startsWith("dim_") ? 1 : undefined) : undefined;
    return `${PROP_NAMES[k]?.[i] ?? k} ${num(v)}${p ? ` ${prettyUnit(len + (p > 1 ? `^${p}` : ""))}` : ""}`;
  });
  return `${SECTION_NAMES[sec.sectionType]?.[i] ?? sec.sectionType} · ${shown.join(en ? ", " : "，")}`;
}

function editableProps(sections: SectionInfo[]): string[] {
  const of = (s: SectionInfo) =>
    s.keyword === "SOLID SECTION" || s.keyword === "TRUSS SECTION" || (s.keyword === "BEAM SECTION" && s.sectionType === "CIRC") ? ["section", "area", "diameter"]
      : s.keyword === "SHELL SECTION" ? ["thickness"]
        : s.keyword === "BEAM GENERAL SECTION" ? ["area", "I11", "I22", "J"]
          // An I profile's height is not offered: its axis is fixed from the bottom, so a new height would shift the beam.
          : Object.keys(s.params).filter((k) => k.startsWith("dim_") && k !== "dim_l" && !(s.sectionType === "I" && k === "dim_h"));
  return sections.length ? sections.map(of).reduce((a, b) => a.filter((x) => b.includes(x))) : [];
}

function factText(f: QaFact, en: boolean): string {
  switch (f.kind) {
    case "material": return en ? `Material: ${f.name}` : `材料：${f.name}`;
    case "section": return `${en ? "Section" : "截面"} ${f.elset}${en ? ": " : "："}${sectionText(f, f.units, en)}`;
    case "elements": return en ? `${f.count} element(s) of type ${f.types.join(", ")}, in sets ${f.elsets.join(", ")}` : `共 ${f.count} 个单元（${f.types.join("、")}），所在集合：${f.elsets.join("、")}`;
    case "shared": {
      const mats = f.materials.map((m) => `${m.material}${en ? ": " : "："}${m.components.join(", ") || "—"}`).join("; ");
      return en ? `${f.sectionElements} other element(s) share this section. Same material: ${mats || "none"}` : `另有 ${f.sectionElements} 个单元共用这个截面。同材料的构件：${mats || "无"}`;
    }
    case "source": return en ? `Recorded source: ${f.text}` : `记录的来源：${f.text}`;
    case "version": return en ? `Version ${f.version}, model fingerprint ${f.sha256.slice(0, 12)}` : `版本 ${f.version}，模型指纹 ${f.sha256.slice(0, 12)}`;
  }
}

function deliveryText(status: QaRecord["deliveryStatus"], en: boolean): string {
  if (status === "sent") return en ? "Sent to assistant" : "已发送";
  if (status === "waiting") return en ? "Waiting for assistant" : "等待处理";
  if (status === "failed") return en ? "Delivery failed" : "发送失败";
  return en ? "Not sent" : "未发送";
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function FemComponentPanel({
  baseUrl = connectorUrl,
  connectorKey = storedKey(),
  taskName = "",
  runId = "",
  version = "baseline",
  selectedId = "",
  onVersionCreated,
}: FemComponentPanelProps) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const copy = (zh: string, enText: string) => (en ? enText : zh);

  const [activeVersion, setActiveVersion] = useState(version);
  const [targetId, setTargetId] = useState(selectedId);
  const [info, setInfo] = useState<ComponentResponse | null>(null);
  const [elementInput, setElementInput] = useState("");
  const [changes, setChanges] = useState<ChangeRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");

  // Edit preview state
  const [property, setProperty] = useState("section");
  const [mode, setMode] = useState<"percent" | "value" | "delta">("percent");
  const [valueInput, setValueInput] = useState("5");
  const [unitInput, setUnitInput] = useState("");
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState("");

  // Decision state
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [applied, setApplied] = useState<DecisionResponse | null>(null);
  const [decisionError, setDecisionError] = useState("");

  // Q&A state
  const [question, setQuestion] = useState("");
  const [askBusy, setAskBusy] = useState(false);
  const [askError, setAskError] = useState("");
  const [qaList, setQaList] = useState<QaRecord[]>([]);

  // Monotonic request sequence so stale late responses are discarded on version/component switch.
  const reqSeqRef = useRef(0);
  const enRef = useRef(en);
  enRef.current = en;

  useEffect(() => {
    setActiveVersion(version);
  }, [version]);

  useEffect(() => {
    setTargetId(selectedId);
  }, [selectedId]);

  const headers = useCallback((): Record<string, string> => {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (connectorKey) h.Authorization = `Bearer ${connectorKey}`;
    return h;
  }, [connectorKey]);

  const loadComponent = useCallback(
    async (idToLoad: string, verToLoad: string) => {
      if (!taskName || !idToLoad) {
        setInfo(null);
        setLoadError("");
        return;
      }
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setLoadError("");
      setPreview(null);
      setPreviewError("");
      setApplied(null);
      setDecisionError("");
      try {
        const params = new URLSearchParams({ task: taskName, version: verToLoad, id: idToLoad });
        if (runId) params.set("run", runId);
        const res = await fetch(`${baseUrl}/fem/tasks/component?${params.toString()}`, {
          headers: connectorKey ? { Authorization: `Bearer ${connectorKey}` } : undefined,
        });
        const data = await res.json();
        if (seq !== reqSeqRef.current) return; // Discard late response
        if (!res.ok) {
          setInfo(null);
          setLoadError(data?.error || (enRef.current ? "Could not load component details." : "无法读取构件信息。"));
          return;
        }
        setInfo(data as ComponentResponse);
      } catch {
        if (seq !== reqSeqRef.current) return;
        setInfo(null);
        setLoadError(enRef.current ? "Could not reach the local assistant." : "无法连接本地执行助手。");
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    },
    [baseUrl, connectorKey, taskName, runId],
  );

  const loadChanges = useCallback(async () => {
    if (!taskName) return;
    try {
      const params = new URLSearchParams({ task: taskName });
      if (runId) params.set("run", runId);
      const res = await fetch(`${baseUrl}/fem/tasks/component/changes?${params.toString()}`, {
        headers: connectorKey ? { Authorization: `Bearer ${connectorKey}` } : undefined,
      });
      if (res.ok) setChanges(((await res.json()).changes || []) as ChangeRecord[]);
    } catch { /* the component request already reports a lost connection */ }
  }, [baseUrl, connectorKey, taskName, runId]);
  useEffect(() => { void loadChanges(); }, [loadChanges]);

  const allowed = editableProps(info?.sections || []);
  const allowedKey = allowed.join();
  useEffect(() => {
    if (allowedKey) setProperty((p) => (allowedKey.split(",").includes(p) ? p : allowedKey.split(",")[0]));
  }, [allowedKey]);
  // An edited form no longer matches the preview on screen.
  useEffect(() => { setPreview((p) => (p?.status === "ok" ? null : p)); }, [mode, valueInput, unitInput]);

  useEffect(() => {
    setQaList([]);
    setQuestion("");
    setAskError("");
  }, [targetId, activeVersion]);

  useEffect(() => {
    void loadComponent(targetId, activeVersion);
  }, [targetId, activeVersion, loadComponent]);

  async function runPreview(overrideProperty?: string) {
    if (!taskName || !targetId) return;
    const numeric = Number(valueInput);
    if (!valueInput.trim() || !Number.isFinite(numeric)) {
      setPreviewError(copy("请输入有效的有限数值。", "Please enter a valid finite number."));
      return;
    }
    const seq = reqSeqRef.current; // a new component or version makes this answer stale
    setPreviewBusy(true);
    setPreviewError("");
    setApplied(null);
    setDecisionError("");
    const propToUse = overrideProperty ?? property;
    if (overrideProperty) setProperty(overrideProperty);
    try {
      const payload: Record<string, unknown> = {
        task: taskName,
        version: activeVersion,
        componentIds: [info?.id || targetId],
        property: propToUse,
        mode,
        value: numeric,
        unit: mode === "percent" ? "%" : unitInput.trim(),
      };
      if (runId) payload.run = runId;
      const res = await fetch(`${baseUrl}/fem/tasks/component/changes/preview`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (seq !== reqSeqRef.current) return;
      if (!res.ok) {
        setPreview(null);
        setPreviewError(data?.error || copy("预览生成失败。", "Failed to generate preview."));
        return;
      }
      setPreview(data as PreviewResponse);
    } catch {
      setPreview(null);
      setPreviewError(copy("预览请求失败，请检查连接。", "Preview request failed. Check connection."));
    } finally {
      setPreviewBusy(false);
    }
  }

  async function decide(action: "apply" | "reject") {
    if (!preview?.previewId || !preview.baseModelSha256 || !preview.previewDigest) return;
    setDecisionBusy(true);
    setDecisionError("");
    try {
      const res = await fetch(`${baseUrl}/fem/tasks/component/changes/decision`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          task: taskName,
          run: runId || undefined,
          previewId: preview.previewId,
          baseModelSha256: preview.baseModelSha256,
          previewDigest: preview.previewDigest,
          decision: action,
          requestId: `${preview.previewId}-${action}`,
          by: "engineer",
        }),
      });
      const data = (await res.json()) as DecisionResponse;
      if (!res.ok) {
        setDecisionError(data?.error || copy("提交决定失败。", "Failed to submit decision."));
        return;
      }
      setApplied(data);
      if (action === "apply" && data.changeId && data.newModelSha256) {
        onVersionCreated?.(data.changeId, data.newModelSha256);
        void loadChanges();
      }
    } catch {
      setDecisionError(copy("提交决定时网络错误。", "Network error while submitting decision."));
    } finally {
      setDecisionBusy(false);
    }
  }

  const local = useLocalAbaqus(connectorKey, taskName, runId || undefined, () => void loadChanges());

  async function downloadPackage(changeId: string) {
    try {
      const params = new URLSearchParams({ task: taskName, change: changeId });
      if (runId) params.set("run", runId);
      const res = await fetch(`${baseUrl}/fem/tasks/component/solve-package?${params.toString()}`, {
        headers: connectorKey ? { Authorization: `Bearer ${connectorKey}` } : undefined,
      });
      if (!res.ok) {
        setDecisionError(copy("无法下载求解包。", "Could not download solve package."));
        return;
      }
      const blob = await res.blob();
      triggerDownload(blob, `solve-${changeId}.zip`);
    } catch {
      setDecisionError(copy("下载求解包时网络错误。", "Network error while downloading solve package."));
    }
  }

  async function submitQuestion(forwardText?: string) {
    const q = (forwardText ?? question).trim();
    if (!q || !taskName) return;
    const seq = reqSeqRef.current;
    setAskBusy(true);
    setAskError("");
    try {
      const res = await fetch(`${baseUrl}/fem/tasks/component/ask`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          task: taskName,
          run: runId || undefined,
          version: activeVersion,
          componentId: info?.id || targetId || undefined,
          question: q,
          forward: forwardText !== undefined || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAskError(data?.error || copy("提问失败。", "Could not submit question."));
        return;
      }
      if (seq !== reqSeqRef.current) return;
      setQaList((prev) => [data as QaRecord, ...prev]);
      if (forwardText === undefined) setQuestion("");
    } catch {
      setAskError(copy("提问时网络错误。", "Network error while sending question."));
    } finally {
      setAskBusy(false);
    }
  }

  if (!taskName || !targetId) {
    return (
      <section className="fcomp-panel" aria-label={copy("构件详情与局部修改", "Component details and local edits")}>
        <div className="fcomp-head">
          <div>
            <h3>{copy("构件详情与局部修改", "Component details and local edits")}</h3>
            <p className="fcomp-sub">
              {copy("在模型中选择一个构件后，可查看属性、来源并安全修改。", "Select a component in the model to inspect its properties, sources, and apply safe local edits.")}
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="fcomp-panel" aria-label={copy("构件详情与局部修改", "Component details and local edits")}>
      <div className="fcomp-head">
        <div>
          <h3>{info?.name || targetId}</h3>
          <p className="fcomp-sub">
            <label>
              {copy("版本：", "Version: ")}
              <select className="fcomp-select fcomp-version" value={activeVersion} onChange={(e) => setActiveVersion(e.target.value)}>
                <option value="baseline">{copy("初始模型", "Initial model")}</option>
                {changes.map((c) => (
                  <option key={c.change_id} value={c.change_id}>
                    {c.change_id} · {(c.component_ids || []).join(", ")} {PROP_NAMES[c.property || ""]?.[en ? 1 : 0] ?? c.property}
                  </option>
                ))}
                {activeVersion !== "baseline" && !changes.some((c) => c.change_id === activeVersion) && <option value={activeVersion}>{activeVersion}</option>}
              </select>
            </label>
            {info?.modelSha256 ? <> · {copy("模型指纹", "Model fingerprint")} <code>{info.modelSha256.slice(0, 12)}</code></> : null}
          </p>
        </div>
        <button type="button" className="fcomp-btn" disabled={loading} onClick={() => void loadComponent(targetId, activeVersion)}>
          {loading ? copy("正在读取…", "Loading…") : copy("刷新构件", "Refresh component")}
        </button>
      </div>

      {loadError && (
        <div className="fcomp-banner is-error" role="alert">
          {loadError}
        </div>
      )}

      {info?.status === "ambiguous" && (
        <div className="fcomp-banner is-warn" role="status">
          <strong>{copy("没有完全一致的编号，请从相近的构件中选一个：", "No exact match. Choose one of these:")}</strong>
          <div className="fcomp-chips" style={{ marginTop: 8 }}>
            {(info.candidates || []).map((c, idx) => (
              <button
                key={`${c.id || c.elset || idx}`}
                type="button"
                className="fcomp-btn"
                onClick={() => setTargetId(c.id || c.elset || "")}
              >
                {c.id || c.elset} {c.label && c.label !== c.id ? `· ${c.label}` : ""}
              </button>
            ))}
          </div>
        </div>
      )}

      {info?.status === "not_found" && (
        <div className="fcomp-banner is-warn" role="status">
          {copy("未在当前版本模型中找到唯一对应的构件。", "No unique component was found in this model version.")}
        </div>
      )}

      {info?.status === "ok" && (
        <>
          {info.kind !== "element" && (info.elementCount || 0) > 1 && (
            <div className="fcomp-banner is-warn" role="note">
              {info.pickedMember
                ? copy(`你点的是 ${info.pickedMember}。下面的内容和修改针对整个 ${info.id}（${info.elementCount} 个单元）。`, `You picked ${info.pickedMember}. The details and edits below apply to all of ${info.id} (${info.elementCount} elements).`)
                : copy(`下面的内容和修改针对整个 ${info.id}（${info.elementCount} 个单元）。`, `The details and edits below apply to all of ${info.id} (${info.elementCount} elements).`)}
              <div className="fcomp-row" style={{ marginTop: 8 }}>
                <div className="fcomp-field">
                  <label htmlFor="fcomp-element">{copy("只改其中一个单元，请填单元编号", "To edit one element only, enter its number")}</label>
                  <input id="fcomp-element" className="fcomp-input" inputMode="numeric" list="fcomp-element-list" value={elementInput} onChange={(e) => setElementInput(e.target.value)} />
                  <datalist id="fcomp-element-list">{(info.elementIds || []).map((e) => <option key={e} value={e} />)}</datalist>
                </div>
                <button type="button" className="fcomp-btn" disabled={!/^\d+$/.test(elementInput.trim())} onClick={() => setTargetId(`${info.id}#${elementInput.trim()}`)}>
                  {copy("只看这个单元", "Show this element")}
                </button>
              </div>
            </div>
          )}
          {info.kind === "element" && targetId !== selectedId && (
            <button type="button" className="fcomp-btn" onClick={() => setTargetId(selectedId)}>{copy("回到整个构件", "Back to the whole component")}</button>
          )}
          <div className="fcomp-meta-grid">
            <div className="fcomp-meta-card">
              <div className="fcomp-meta-label">{copy("构件编号", "Component ID")}</div>
              <div className="fcomp-meta-value"><code>{info.id}</code></div>
            </div>
            <div className="fcomp-meta-card">
              <div className="fcomp-meta-label">{copy("单元集合", "Element sets")}</div>
              <div className="fcomp-meta-value">{(info.elsets || []).join(", ") || copy("无", "None")}</div>
            </div>
            <div className="fcomp-meta-card">
              <div className="fcomp-meta-label">{copy("单元数量", "Elements")}</div>
              <div className="fcomp-meta-value">
                {info.elementCount ?? 0} {(info.elementTypes || []).length ? `(${info.elementTypes?.join(", ")})` : ""}
              </div>
            </div>
            <div className="fcomp-meta-card">
              <div className="fcomp-meta-label">{copy("材料", "Material")}</div>
              <div className="fcomp-meta-value">{info.material?.name || copy("无记录", "No record")}</div>
            </div>
            <div className="fcomp-meta-card">
              <div className="fcomp-meta-label">{copy("截面", "Section")}</div>
              <div className="fcomp-meta-value">
                {(info.sections || (info.section ? [info.section] : [])).map((s, i) => <div key={i}>{(info.sections?.length || 0) > 1 ? `${s.elset}${en ? ": " : "："}` : ""}{sectionText(s, info.units, en)}</div>)}
                {!info.section && !info.sections?.length ? copy("无截面记录", "No section record") : null}
              </div>
            </div>
            <div className="fcomp-meta-card">
              <div className="fcomp-meta-label">{copy("资料来源", "Source")}</div>
              <div className="fcomp-meta-value">
                {info.source?.source
                  ? `${info.source.source}${info.source.pages?.length ? ` (${info.source.pages.map((p) => (en ? `p${p}` : `第${p}页`)).join(", ")})` : ""}`
                  : copy("台账中没有记录", "Not recorded in ledger")}
              </div>
            </div>
          </div>

          {(info.sharedSectionComponents?.length || 0) > 0 && (
            <div className="fcomp-banner is-warn">
              <strong>{copy("共用截面提示：", "Shared section warning: ")}</strong>
              {info.sharedSectionComponents?.map((s) =>
                copy(
                  `集合 ${s.elset} 与另外 ${s.otherElementCount} 个单元共用同一截面。局部修改时会先拆分集合，确保其他单元不变。`,
                  `Set ${s.elset} shares its section with ${s.otherElementCount} other element(s). A local edit splits the set first so other elements stay unchanged.`,
                ),
              ).join(" ")}
            </div>
          )}

          {(info.sharedMaterialComponents?.length || 0) > 0 && (
            <div className="fcomp-sub">
              {copy("共用材料的其他构件：", "Other components sharing this material: ")}
              {info.sharedMaterialComponents?.map((m) =>
                `${m.material} (${m.otherComponents.map((c) => c.id).join(", ") || m.otherElsets.join(", ")})`,
              ).join("; ")}
            </div>
          )}

          <div className="fcomp-section">
            <h4>{copy("局部修改预览", "Preview local edit")}</h4>
            <p className="fcomp-sub">
              {copy(
                "仅修改副本文件；建模脚本本身不会改变，重新建模会丢失这次改动。",
                "Only a copy of the model file is edited. The modeling script itself is not modified, and re-modeling will lose this change.",
              )}
            </p>
            {!allowed.length && <div className="fcomp-banner is-warn" role="note">{REASONS.unsupported_section_type[en ? 1 : 0]}</div>}
            <div className="fcomp-row">
              <div className="fcomp-field">
                <label htmlFor="fcomp-prop">{copy("属性", "Property")}</label>
                <select id="fcomp-prop" className="fcomp-select" value={property} disabled={!allowed.length} onChange={(e) => { setProperty(e.target.value); setPreview(null); }}>
                  {allowed.map((p) => (
                    <option key={p} value={p}>{p === "section" ? copy("截面（下一步选面积或直径）", "Section (choose area or diameter next)") : PROP_NAMES[p][en ? 1 : 0]}</option>
                  ))}
                </select>
              </div>
              <div className="fcomp-field">
                <label htmlFor="fcomp-mode">{copy("方式", "Mode")}</label>
                <select id="fcomp-mode" className="fcomp-select" value={mode} onChange={(e) => setMode(e.target.value as "percent" | "value" | "delta")}>
                  <option value="percent">{copy("百分比变化 (%)", "Percent change (%)")}</option>
                  <option value="value">{copy("目标值", "Target value")}</option>
                  <option value="delta">{copy("增量", "Delta")}</option>
                </select>
              </div>
              <div className="fcomp-field">
                <label htmlFor="fcomp-val">{copy("数值", "Value")}</label>
                <input id="fcomp-val" className="fcomp-input" type="number" step="any" value={valueInput} onChange={(e) => setValueInput(e.target.value)} />
              </div>
              {mode !== "percent" && (
                <div className="fcomp-field">
                  <label htmlFor="fcomp-unit">{copy("单位", "Unit")}</label>
                  <input id="fcomp-unit" className="fcomp-input" placeholder={copy("留空用模型单位", "Empty: model unit")} value={unitInput} onChange={(e) => setUnitInput(e.target.value)} />
                </div>
              )}
            </div>
            <div className="fcomp-row">
              <button type="button" className="fcomp-btn is-primary" disabled={previewBusy || !allowed.length} onClick={() => void runPreview()}>
                {previewBusy ? copy("正在生成预览…", "Generating preview…") : copy("生成修改预览", "Generate change preview")}
              </button>
            </div>

            {previewError && <div className="fcomp-banner is-error" role="alert">{previewError}</div>}

            {preview?.status === "needs_clarification" && (
              <div className="fcomp-banner is-warn" role="status">
                <strong>{copy("需要澄清修改含义：", "Clarification required: ")}</strong>
                {copy("请先确认要调整的具体几何量：", "Choose the exact property to change:")}
                <div className="fcomp-row" style={{ marginTop: 8 }}>
                  {(preview.clarificationOptions || []).map((opt) => (
                    <button key={opt.property} type="button" className="fcomp-btn" onClick={() => void runPreview(opt.property)}>
                      {en ? opt.label : opt.labelZh} · <code>{opt.formula}</code>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {(preview?.status === "error" || preview?.status === "rejected_by_proof") && (
              <div className="fcomp-banner is-error" role="alert">
                {preview.status === "rejected_by_proof"
                  ? copy("核对未通过：这次修改会影响其他单元或编号，已拒绝。", "Rejected: this edit would also affect other elements or numbering.")
                  : REASONS[preview.code || ""]?.[en ? 1 : 0] ?? copy(`无法修改：${preview.reason || ""}`, preview.reason || "This edit was rejected.")}
              </div>
            )}

            {(preview?.status === "ambiguous" || preview?.status === "not_found") && (
              <div className="fcomp-banner is-warn" role="status">
                {copy("无法唯一确定要改的构件，请先选定一个准确的编号。", "The target is not unique. Select an exact ID first.")}
              </div>
            )}

            {preview?.status === "ok" && (
              <div className="fcomp-banner is-ok" role="status">
                <div>
                  <strong>{copy("修改预览已就绪", "Preview ready")}</strong> ·{" "}
                  {!preview.changes?.length && <>{PROP_NAMES[preview.property || ""]?.[en ? 1 : 0]} {num(preview.originalValue)} → <b>{num(preview.newValue)}</b> {prettyUnit(preview.unit)}</>}
                </div>
                {preview.changes?.map((c, i) => (
                  <div key={i}>{c.elset}{en ? ": " : "："}{PROP_NAMES[c.property]?.[en ? 1 : 0] ?? c.property} {num(c.originalValue)} → <b>{num(c.newValue)}</b> {prettyUnit(c.unit)}</div>
                ))}
                {preview.formulas?.map((f, i) => (
                  <div key={i} className="fcomp-cite"><code>{f}</code></div>
                ))}
                {preview.proof && (
                  <div style={{ marginTop: 6 }}>
                    <span className={preview.proof.proofPassed ? "fcomp-proof-ok" : "fcomp-proof-bad"}>
                      {preview.proof.proofPassed
                        ? copy(
                            `逐单元核验通过：改变 ${preview.proof.changedCount} 个单元，未改变 ${preview.proof.unchangedCount} 个单元，节点编号、单元编号以及模型其余内容不变。`,
                            `Element proof passed: ${preview.proof.changedCount} changed, ${preview.proof.unchangedCount} unchanged; numbering and the rest of the model are as before.`,
                          )
                        : copy("逐单元核验未通过。", "Element proof failed.")}
                    </span>
                  </div>
                )}
                <div className="fcomp-row" style={{ marginTop: 8 }}>
                  <button type="button" className="fcomp-btn is-primary" disabled={decisionBusy || !!applied} onClick={() => void decide("apply")}>
                    {copy("确认应用并生成新版本", "Apply and create new version")}
                  </button>
                  <button type="button" className="fcomp-btn is-danger" disabled={decisionBusy || !!applied} onClick={() => void decide("reject")}>
                    {copy("拒绝此次预览", "Reject preview")}
                  </button>
                </div>
              </div>
            )}

            {decisionError && <div className="fcomp-banner is-error" role="alert">{decisionError}</div>}

            {applied?.status === "rejected" && (
              <div className="fcomp-banner" role="status">{copy("已放弃这次修改，模型没有变化。", "Edit discarded. The model was not changed.")}</div>
            )}

            {applied && applied.status === "applied" && (
              <div className="fcomp-banner is-warn" role="status">
                <div>
                  <strong>{copy("已生成新版本（未求解）：", "Created new version (unsolved): ")}</strong>
                  <code>{applied.changeId}</code>
                </div>
                <div>
                  {copy(
                    "旧版本计算结果不会继承。建模脚本本身没有修改，重新建模会丢失此改动。",
                    "Old results are not inherited. The modeling script itself was not modified; re-modeling will lose this change.",
                  )}
                </div>
                {applied.pluginNote && (
                  <div>{copy("通知建模助手：", "Note to the modeling assistant: ")}{deliveryText(applied.pluginNote.status as QaRecord["deliveryStatus"], en)}</div>
                )}
                {applied.changeId && (
                  <div className="fcomp-row" style={{ marginTop: 6 }}>
                    <button type="button" className="fcomp-btn" onClick={() => void downloadPackage(applied.changeId!)}>
                      {copy("下载该版本的求解包", "Download solve package for this version")}
                    </button>
                    <LocalSolveButton className="fcomp-btn" local={local} kind="change" id={applied.changeId} />
                    <button type="button" className="fcomp-btn" onClick={() => setActiveVersion(applied.changeId!)}>
                      {copy("在新版本上继续", "Continue on this version")}
                    </button>
                  </div>
                )}
                {local.status?.state.target === applied.changeId && <LocalAbaqusState local={local} />}
              </div>
            )}
          </div>

          <div className="fcomp-section">
            <h4>{copy("针对当前构件提问", "Ask about this component")}</h4>
            <p className="fcomp-sub">
              {copy(
                "提问会自动附上构件编号、集合、版本与属性。已有记录的问题直接引用回答；需要判断的问题转给建模助手。",
                "Questions automatically attach the component ID, element sets, version, and properties. Recorded facts are answered with citations; questions that need judgement go to the modeling assistant.",
              )}
            </p>
            <textarea
              className="fcomp-textarea"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={copy("例如：这个构件用的是什么材料和截面？来源图纸第几页？", "Example: What material and section does this component use? Which drawing page?")}
            />
            <div className="fcomp-row">
              <button type="button" className="fcomp-btn is-primary" disabled={askBusy || !question.trim()} onClick={() => void submitQuestion()}>
                {askBusy ? copy("正在提交…", "Sending…") : copy("提交问题", "Send question")}
              </button>
            </div>
            {askError && <div className="fcomp-banner is-error" role="alert">{askError}</div>}
            {qaList.map((item, idx) => (
              <div key={idx} className="fcomp-qa-item">
                <div><strong>{item.question}</strong></div>
                {item.answeredBy === "record" ? (
                  <>
                    {(item.facts || []).map((f, i) => <div key={i}>{factText(f, en)}</div>)}
                    <div className="fcomp-cite">
                      {copy("依据记录回答 · 出处：", "Answered from records · Citations: ")}
                      {item.citations.join("; ")}
                    </div>
                    <button type="button" className="fcomp-btn" disabled={askBusy} onClick={() => void submitQuestion(item.question)}>
                      {copy("没答到点上，转给建模助手", "Not what I asked: send to the assistant")}
                    </button>
                  </>
                ) : (
                  <div className="fcomp-cite">
                    {copy("已转给建模助手 · 状态：", "Forwarded to the modeling assistant · Status: ")}
                    <b>{deliveryText(item.deliveryStatus, en)}</b>
                    <div>{copy("回复会出现在“建模助手对话”里。", "The reply appears in Assistant Chat.")}</div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
