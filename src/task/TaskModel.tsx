import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Download, MessageSquare } from "lucide-react";
import { useLanguage } from "../design/Language";
import { parameterChanges, type ModelComponent, type ModelSession, type Parameters } from "../modeling/engine";
import { StateCard, ViewBoundary } from "../phase1/shared";
import type { Project } from "../projects/store";
import type { ModelFocusRequest } from "../modeling/ModelScene";
import SectionDiagram from "./SectionDiagram";
import { resolveProjectTaskNameById } from "../projects/femPdf";
import FemComponentPanel from "../projects/FemComponentPanel";
import SourceSummary from "./SourceSummary";
import { formatLength, stripTrailingId } from "./format";
import type { PartStatusResult, PartTone } from "../modeling/partStatus";
import "./taskModel.css";

const Scene = lazy(() => import("../modeling/ModelScene"));
export type Proposal = { id: string; revision: number; parameters: Parameters; source: string };

export default function TaskModel({ session, selected, project, length, status, focus, proposal, blocked,
  choose, ask, download, accept, discard }: {
  session: ModelSession; selected: ModelComponent; project?: Project; length: number;
  status: PartStatusResult; focus?: ModelFocusRequest; proposal: Proposal | null; blocked: boolean;
  choose: (id: string) => void; ask: () => void; download: (initial: boolean) => void; accept: () => void; discard: () => void;
}) {
  const { locale, t } = useLanguage();
  const en = locale === "en";
  const [exporting, setExporting] = useState(false);
  const [failed, setFailed] = useState(false);
  async function saveGlb() {
    setExporting(true);
    setFailed(false);
    try {
      const { exportGlb } = await import("../modeling/exportGlb");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await exportGlb(session));
      link.download = "smartbridge-v" + session.revision + ".glb";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    } catch { setFailed(true); }
    finally { setExporting(false); }
  }
  const [labels, setLabels] = useState(false);
  const [compare, setCompare] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const initial = project?.inputs?.find(c => c.id === selected.id);
  const intake = project?.intake?.parts.find(c => c.id === selected.id);
  const change = proposal ? parameterChanges(selected.parameters, proposal.parameters) :
    initial ? parameterChanges(initial.parameters, selected.parameters) : [];
  const overlay = !proposal && compare && !!change.length && initial;
  const base = useMemo(() => overlay ? { ...session, components: session.components.map(c => c.id === overlay.id ? overlay : c) } : session,
    [session, overlay]);
  const initialInputs = project?.inputs;
  const bridgeChanges = useMemo(() => {
    if (!initialInputs?.length) return [];
    const byId = new Map(initialInputs.map(c => [c.id, c]));
    return session.components.flatMap(component => {
      const original = byId.get(component.id);
      if (!original) return [];
      const diffs = parameterChanges(original.parameters, component.parameters);
      return diffs.length ? [{ id: component.id, diffs }] : [];
    });
  }, [initialInputs, session.components]);
  const totalChangedFields = bridgeChanges.reduce((sum, item) => sum + item.diffs.length, 0);
  useEffect(() => { setCompare(false); }, [selected.id]);
  useEffect(() => {
    if (proposal) panel.current?.scrollIntoView({ block: "center" });
  }, [proposal]);
  // Legend entries step through the parts of their colour, in model order.
  const cycle = (tone: PartTone) => {
    const ids = session.components.filter(c => status.tones.get(c.id) === tone).map(c => c.id);
    if (ids.length) choose(ids[(ids.indexOf(selected.id) + 1) % ids.length]);
  };
  const reasons = status.reasons.get(selected.id);
  const p = selected.parameters;
  const pos = (value: number) => formatLength(value, "m");
  const fullName = t(selected.name);
  const displayName = stripTrailingId(fullName, selected.id);
  return <section ref={panel} className="tw-model-view" aria-label={t("交互式参数模型")}>
    <header>
      <div><span className="tw-eyebrow">{project?.intake ? en ? "Parametric assembly" : "参数化装配" : t("交互式参数模型")}</span>
        <h2 title={fullName}>{displayName}<code>{selected.id}</code></h2></div>
      <span className="tw-model-tag">v{session.revision} · {session.components.length} {t(" 个构件")}</span>
      {!!session.revision && project?.inputs && <button type="button" className="tw-secondary" onClick={() => download(true)}>{en ? "Export initial" : "导出初版"}</button>}
      <button type="button" className="tw-secondary" disabled={blocked} onClick={() => download(false)}><Download size={14}/>{en ? "Export model" : "导出模型"}</button>
      {session.components.every(c => c.y !== undefined) &&
        <button className="tw-secondary" type="button" disabled={blocked || exporting} onClick={saveGlb}>
          <Download size={14}/>{exporting ? "…" : "GLB"}
        </button>}
    </header>
    {failed && <p role="alert">{en ? "GLB export failed. Please export the model JSON." : "GLB 导出失败，请导出模型 JSON。"}</p>}
    <div className="tw-scene"><ViewBoundary label={t("三维模型")}><Suspense fallback={<StateCard title={t("正在加载模型…")}/>}>
      <Scene autoFit showIds={labels} partTones={status.tones} session={base} length={length} onSelect={choose}
        showCloud={false} focus={focus} preview={proposal ?? (overlay ? { id: selected.id, parameters: selected.parameters } : undefined)}/>
    </Suspense></ViewBoundary></div>
    <footer>
      <button type="button" className="tw-legend problem" disabled={blocked || !status.problems} onClick={() => cycle("problem")}
        title={en ? "Parts a check found a problem with; click to step through them" : "检查发现问题的构件；点击逐个查看"}>
        <i/>{en ? "Problem" : "有问题"} · {status.problems}</button>
      <button type="button" className="tw-legend question" disabled={blocked || !status.questions} onClick={() => cycle("question")}
        title={en ? "Parts named by an unanswered question; click to step through them" : "未回答问题涉及的构件；点击逐个查看"}>
        <i/>{en ? "Open question" : "待回答"} · {status.questions}</button>
      <span className="tw-legend"><i className="tw-selected-swatch"/>{en ? "Selected" : "选中"}</span>
      <label><input type="checkbox" checked={labels} onChange={e => setLabels(e.target.checked)}/> {en ? "IDs" : "显示编号"}</label>
      <button type="button" className="tw-primary" disabled={blocked} onClick={ask}><MessageSquare size={14}/>{en ? "Ask AI about " : "发给 AI · "}{selected.id}</button>
    </footer>
    <div className="tw-part-details">
      <span>{en ? "Centre" : "中心"} · X {pos(selected.x + p.offsetX / 1000)}　Y {selected.y === undefined ? (en ? "schematic" : "示意") : pos(selected.y)}　Z {pos(selected.z + p.offsetZ / 1000)} m</span>
      {intake && <SourceSummary
        key={selected.id}
        text={intake.source || project?.sourceName}
        taskName={resolveProjectTaskNameById(project?.id ?? session.bridgeId)}
        prefix={intake.generated ? (en ? "Auto ID · " : "自动编号 · ") : undefined}
        suffix={intake.edited.length > 0 ? (en ? " · Entered or corrected " : " · 人工补录或改动 ") + intake.edited.join(", ") : undefined}
        max={3}
      />}
    </div>
    {reasons && <p className="tw-part-problems" role="note"><strong>{en ? "Problem" : "有问题"}</strong>
      {reasons.map(r => en ? t(r.text[1]) : r.text[0]).join(en ? "; " : "；")}</p>}
    <SectionDiagram component={selected} />
    {resolveProjectTaskNameById(project?.id ?? session.bridgeId) && (
      <FemComponentPanel
        taskName={resolveProjectTaskNameById(project?.id ?? session.bridgeId) ?? ""}
        selectedId={selected.id}
      />
    )}
    {!!change.length && <div className={proposal ? "tw-proposal" : "tw-model-diff"} aria-live="polite">
      <strong>{selected.id} · {proposal ? (en ? "Preview only" : "修改预览，尚未应用") : (en ? "Initial → current" : "初版 → 当前")}</strong>
      {proposal ? <p>{proposal.source} · {en ? "Applying creates a revision and requires a new review." : "应用后会生成新版本，需重新核对与计算。"}</p> :
        <label><input type="checkbox" checked={compare} onChange={e => setCompare(e.target.checked)}/> {en ? "Overlay initial geometry" : "叠加初版轮廓"}</label>}
      <dl>{change.map(c => <div key={c.field}><dt>{t(c.label)}</dt><dd><s>{c.before}</s> → <b>{c.after}</b> {c.unit === "—" ? "" : c.unit}</dd></div>)}</dl>
      {proposal && <div><button type="button" className="tw-secondary" onClick={discard}>{t("放弃建议")}</button>
        <button type="button" className="tw-primary" onClick={accept}>{t("应用修改")}</button></div>}
    </div>}
    {!!initialInputs?.length && <details className="tm-bridge-changes">
      <summary className="tm-bridge-changes-summary">
        <ChevronRight size={14} className="tm-bridge-changes-chevron" aria-hidden="true"/>
        <span className="tm-bridge-changes-title">{en ? "Bridge changes (initial → current)" : "全桥改动清单（初版 → 当前）"}</span>
        <span className="tm-bridge-changes-count">
          {bridgeChanges.length
            ? en
              ? `${bridgeChanges.length} ${bridgeChanges.length === 1 ? "part" : "parts"} · ${totalChangedFields} ${totalChangedFields === 1 ? "field" : "fields"}`
              : `${bridgeChanges.length} 个构件 · ${totalChangedFields} 项字段`
            : en ? "0 changes" : "0 项改动"}
        </span>
      </summary>
      <div className="tm-bridge-changes-body">
        {bridgeChanges.length ? <>
          {proposal && <p className="tm-bridge-changes-note">
            {en ? "Unapplied preview is excluded. Apply or discard it before jumping to another part." : "未应用提案不计入改动；应用或放弃后再点击定位构件。"}
          </p>}
          <ul className="tm-bridge-changes-list">
            {bridgeChanges.map(item => {
              const fieldNames = item.diffs.map(d => t(d.label)).join(en ? ", " : "、");
              const isSelected = item.id === selected.id;
              return <li key={item.id}>
                <button
                  type="button"
                  className="tm-bridge-changes-item"
                  disabled={blocked}
                  aria-pressed={isSelected}
                  onClick={() => choose(item.id)}
                >
                  <code className="tm-bridge-changes-id">{item.id}</code>
                  <span className="tm-bridge-changes-fields" title={fieldNames}>{fieldNames}</span>
                  <span className="tm-bridge-changes-badge">
                    {en
                      ? `${item.diffs.length} ${item.diffs.length === 1 ? "field" : "fields"}`
                      : `${item.diffs.length} 项`}
                  </span>
                </button>
              </li>;
            })}
          </ul>
        </> : <p className="tm-bridge-changes-empty">
          {en ? "No applied changes from the initial model." : "当前与初版一致，暂无已应用改动。"}
        </p>}
      </div>
    </details>}
  </section>;
}
