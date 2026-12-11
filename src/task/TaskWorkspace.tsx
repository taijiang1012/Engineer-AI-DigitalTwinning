import { siteName, useLanguage } from "../design/Language";
import React, { lazy, Suspense, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Box, Check, CheckCircle2, ChevronRight, ClipboardCheck, Clock3, Download, FileCheck2, FileText, FolderOpen, Layers, ListChecks, RotateCcw, Search, TriangleAlert, Waypoints } from "lucide-react";
import { api } from "../api/client";
import type { Bridge } from "../api/schema";
import { chinese } from "../design/chinese";
import { HeaderControls } from "../design/Theme";
import { Dialog, StateCard, ViewBoundary } from "../phase1/shared";
import { findProject } from "../projects/store";
import { sessionKey, transition, type ModelSession, type Parameters } from "../modeling/engine";
import { exportJob, reportFreshness, reportSchema, type AnalysisReport } from "../modeling/analysis";
import FEAWorkspace from "../modeling/FEAWorkspace";
import AnalysisPanel from "../modeling/AnalysisPanel";
import AbaqusRun from "../modeling/AbaqusRun";
import ChangeHistory from "../modeling/ChangeHistory";
import { assessModel, addDecision, isDecisionCurrent, readTaskState, saveTaskState, type TaskState } from "./workflow";
import TaskInspector from "./TaskInspector";
import TaskAssistant from "./TaskAssistant";
import { prepareTaskSession } from "./session";
import "../modeling/style.css";
import "./workspace.css";
const Scene = lazy(() => import("../modeling/ModelScene"));
type View = "overview" | "model" | "analysis" | "records";
const views = [
  { id: "overview" as const, title: "任务总览", subtitle: "检查输入与确认模型", icon: ListChecks },
  { id: "model" as const, title: "模型与依据", subtitle: "构件、参数与来源", icon: Box },
  { id: "analysis" as const, title: "分析与比较", subtitle: "设置工况、重算与对照", icon: Waypoints },
  { id: "records" as const, title: "决策与记录", subtitle: "查看本轮判断与修改", icon: FileText },
];
function downloadJSON(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function formatTime(value: string, locale: string) { return new Date(value).toLocaleString(locale, { timeZone: "America/Detroit", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
export default function TaskWorkspace() {
  const { localize, t } = useLanguage();
  const { id = "SB-0002" } = useParams();
  const query = useQuery({ queryKey: ["bridge", id], queryFn: ({ signal }) => api.bridge(id, signal), networkMode: "always" });
  if (query.isPending) return <div className="tw-loading"><StateCard title={t("正在打开工程任务…")}/></div>;
  if (query.isError) return <div className="tw-loading"><StateCard kind="error" title={t("无法打开这个任务")} description={localize(query.error.message)} onRetry={() => void query.refetch()} action={<Link to="/projects">{t("返回工程任务")}</Link>}/></div>;
  return <TaskStudio key={id} bridge={query.data}/>;
}
function TaskStudio({ bridge }: { bridge: Bridge }) {
  const { locale, localize, formatMessage, t } = useLanguage();
  const project = findProject(bridge.id);
  const [session, dispatch] = useReducer(transition, bridge, (b): ModelSession => {
    let raw: string | null = null;
    try { raw = localStorage.getItem(sessionKey(b.id)); } catch { /* Load imported inputs in memory when storage is unavailable. */ }
    return prepareTaskSession(b, raw, project?.inputs);
  });
  const reportKey = "smartbridge.analysis.v1." + bridge.id;
  const [report, setReport] = useState<AnalysisReport | null>(() => {
    try { const r = reportSchema.parse(JSON.parse(localStorage.getItem(reportKey) || "null")); return r.bridgeId === bridge.id ? r : null; } catch { return null; }
  });
  const [archives, setArchives] = useState<AnalysisReport[]>(() => {
    try { return reportSchema.array().parse(JSON.parse(localStorage.getItem(reportKey + ".history") || "[]")).filter((r) => r.bridgeId === bridge.id); } catch { return []; }
  });
  const [task, setTask] = useState(() => readTaskState(bridge.id));
  const [view, setView] = useState<View>("overview");
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState("");
  const [storageError, setStorageError] = useState("");
  const [showAbaqus, setShowAbaqus] = useState(false);
  const [reportError, setReportError] = useState("");
  const [ack, setAck] = useState(false);
  const [reviewNote, setReviewNote] = useState("");
  const [resultsNote, setResultsNote] = useState("");
  const [dirty, setDirty] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [proposal, setProposal] = useState<{ id: string; parameters: Parameters; source: string } | null>(null);
  const [focus, setFocus] = useState<{ componentId: string; token: number }>();
  const importSequence = useRef(0);
  const currentSession = useRef(session); currentSession.current = session;
  const selected = session.components.find((c) => c.id === session.selected) || session.components[0];
  const checks = useMemo(() => assessModel(session), [session]);
  const errors = checks.filter((c) => c.status === "error");
  const warnings = checks.filter((c) => c.status === "warning");
  const modelReviewed = isDecisionCurrent(task, session, "model");
  const resultsReviewed = isDecisionCurrent(task, session, "results", report || undefined);
  const freshness = report ? reportFreshness(report, session) : null;
  const currentReport = report?.status === "completed" && freshness?.state === "current" && report.analysis?.source !== "demonstration" && !!report.analysis?.findings.some((f) => f.actual !== null);
  const blocked = dirty || aiBusy || !!proposal;
  const status = report && !currentReport ? "需要重新计算" : !modelReviewed ? "等待模型核对" : !report ? "可以开始分析" : !resultsReviewed ? "等待结果查阅" : "本轮结果已查阅";
  const sourceName = project?.sourceName || "内置桥梁示例参数";
  const updateTask = (next: TaskState) => {
    try { saveTaskState(next); setTask(next); setStorageError(""); }
    catch { setStorageError("任务记录未能保存。请释放浏览器存储空间，并导出任务记录备份。"); }
  };
  useEffect(() => {
    try { localStorage.setItem(sessionKey(bridge.id), JSON.stringify(session)); setStorageError(""); }
    catch { setStorageError("当前模型未能保存到浏览器。关闭页面前请导出任务记录。"); }
  }, [session, bridge.id]);
  useEffect(() => { setAck(false); setReviewNote(""); }, [session.revision]);
  useEffect(() => {
    const prevent = (e: BeforeUnloadEvent) => { if (blocked) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", prevent); return () => window.removeEventListener("beforeunload", prevent);
  }, [blocked]);
  const changeView = (next: View) => { if (blocked) { setNotice("请先完成当前请求，或应用／放弃修改草稿，再切换任务页面。"); return; } setView(next); setNotice(""); };
  const goReview = () => { changeView("overview"); if (!blocked) requestAnimationFrame(() => document.getElementById("tw-model-review")?.scrollIntoView({ behavior: "smooth", block: "center" })); };
  const choose = (id: string) => {
    if (blocked) { setNotice("请先完成当前请求，或应用／放弃修改草稿，再选择其他构件。"); return; }
    dispatch({ type: "select", id }); setFocus((v) => ({ componentId: id, token: (v?.token || 0) + 1 })); setNotice("");
  };
  const commitReport = (next: AnalysisReport) => {
    const nextArchives = report && JSON.stringify(report) !== JSON.stringify(next) ? [report, ...archives].slice(0, 20) : archives;
    try { localStorage.setItem(reportKey, JSON.stringify(next)); localStorage.setItem(reportKey + ".history", JSON.stringify(nextArchives)); }
    catch { setStorageError("计算已完成，但报告未能持久保存；请导出任务记录。"); }
    setReport(next); setArchives(nextArchives); setReportError(""); setResultsNote("");
    setNotice(next.status === "completed" ? "计算报告已载入。请核查计算范围和模型版本，再记录查阅意见。" : "已载入失败报告。请查看求解器信息并修复后重新运行。");
  };
  const importReport = async (file: File) => {
    const sequence = ++importSequence.current;
    try {
      if (file.size > 1_000_000) throw new Error("报告请小于 1 MB。");
      const next = reportSchema.parse(JSON.parse(await file.text()));
      if (sequence !== importSequence.current) return;
      if (next.bridgeId !== currentSession.current.bridgeId) throw new Error("报告属于其他项目，请使用当前项目导出的任务参数运行。");
      commitReport(next);
    } catch (error) { if (sequence === importSequence.current) setReportError(error instanceof Error && error.name !== "ZodError" ? error.message : "报告格式不符合要求。请使用 SmartBridge 本地运行器生成的结果 JSON。"); }
  };
  const decide = (kind: "model" | "results") => {
    try {
      const next = addDecision(task, session, kind, kind === "model" ? reviewNote.trim() : resultsNote.trim(), report || undefined);
      saveTaskState(next); setTask(next); setNotice(kind === "model" ? "当前模型核对记录已保存，可以设置工况并运行分析。" : "本轮结果查阅记录已保存。你可以继续提出方案并重新计算。");
      setAck(false);
    } catch (error) { setNotice(error instanceof Error ? error.message : "未能保存确认记录。"); }
  };
  const apply = (parameters: Parameters, source = "人工参数编辑") => { dispatch({ type: "apply", id: selected.id, parameters, source }); setProposal(null); setDirty(false); setNotice("参数修改已应用。请重新核对模型并计算当前版本。"); };
  const exportTask = () => downloadJSON("smartbridge-task-v" + session.revision + ".json", {
    ...exportJob(session), schema: "smartbridge-task-record-v1", exportedAt: new Date().toISOString(), name: chinese(bridge.name), sourceName,
    session, task, report, archives,
  });
  const scene = <section className="tw-model-view" aria-label={t("交互式参数模型")}><header><div><span className="tw-eyebrow">{t("交互式参数模型")}</span><h2>{t(selected.name)}<code>{selected.id}</code></h2></div><span className="tw-model-tag">v{session.revision} · {session.components.length} {t(" 个构件")}</span></header><div className="tw-scene"><ViewBoundary label={t("三维模型")}><Suspense fallback={<StateCard title={t("正在加载模型…")}/>}><Scene autoFit session={session} length={bridge.length} onSelect={choose} showCloud={false} focus={focus} preview={proposal || undefined}/></Suspense></ViewBoundary></div><footer><span><i/> {t(" 选中构件")}</span><span>{t("拖动旋转 · 滚轮缩放 · 点击构件查看依据")}</span><span>{proposal ? t("修改预览 · 尚未应用") : t("参数几何 · 未叠加求解结果")}</span></footer></section>;
  return <div className="tw-app" lang={locale}>
    <a className="tw-skip" href="#tw-main">{t("跳至任务内容")}</a>
    <header className="tw-header"><Link className="tw-brand" to="/projects" onClick={(e) => { if (blocked) { e.preventDefault(); setNotice("请先完成当前请求，或应用／放弃修改草稿。"); } }}><span className="sb-brand-mark"><Layers size={20}/></span><span className="sb-brand-name">{siteName}</span><small>{t("工程任务")}</small></Link><div className="tw-breadcrumb"><span>{t("我的项目")}</span><ChevronRight size={14}/><strong>{localize(bridge.name)}</strong></div><div className="tw-header-actions"><span className="tw-version">{t("模型 v")}{session.revision}</span><HeaderControls/><button onClick={exportTask} className="tw-export" aria-label={t("导出任务记录")}><Download size={16}/><span>{t("导出任务记录")}</span></button></div></header>
    <div className="tw-shell"><aside className="tw-sidebar"><Link className="tw-back" to="/projects" onClick={(e) => { if (blocked) { e.preventDefault(); setNotice("请先完成当前请求，或应用／放弃修改草稿，再返回项目。"); } }}><ArrowLeft size={15}/>{t("全部工程任务")}</Link><div className="tw-project-title"><span className="tw-eyebrow">{t("当前任务")}</span><h1>{localize(bridge.name)}</h1><p>{t("静力分析与方案比较")}</p></div><nav aria-label={t("工程任务页面")}>{views.map(({ id, title, subtitle, icon: Icon }) => <button key={id} aria-current={view === id ? "page" : undefined} onClick={() => changeView(id)}><Icon size={18}/><span><strong>{t(title)}</strong><small>{t(subtitle)}</small></span>{id === "overview" && modelReviewed ? <Check size={15}/> : id === "analysis" && currentReport ? <Check size={15}/> : <ChevronRight size={14}/>}</button>)}</nav><div className="tw-sidebar-divider"/><div className="tw-components-heading"><span>{t("构件浏览")}</span><small>{session.components.length}</small></div><label className="tw-search"><Search size={14}/><input aria-label={t("搜索任务构件")} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("名称或编号")}/></label><div className="tw-components">{session.components.filter((c) => (c.name + t(c.name) + c.id).toLowerCase().includes(search.toLowerCase())).map((c) => <button key={c.id} aria-pressed={c.id === selected.id} onClick={() => choose(c.id)}><Box size={14}/><span>{t(c.name)}</span><code>{c.id}</code></button>)}</div><div className="tw-runtime"><span><i/>{t("浏览器梁求解可用")}</span><span>{t("Abaqus · 本地文件交接")}</span><small>{t("记录保存在当前浏览器")}</small></div></aside>
    <div className="tw-workarea"><div className={"tw-statusbar " + (currentReport && resultsReviewed ? "done" : "")} role="status"><div><span className="tw-status-symbol">{resultsReviewed && currentReport ? <CheckCircle2 size={17}/> : <ClipboardCheck size={17}/>}</span><strong>{t(status)}</strong><span>{!modelReviewed ? t("核对模型和已知假设，再开始本轮分析。") : currentReport ? t("报告已关联当前模型快照。") : t("选择构件、确认工况，运行简化梁分析。")}</span></div><button onClick={() => modelReviewed ? changeView("analysis") : goReview()}>{!modelReviewed ? t("去核对") : currentReport ? t("查看结果") : t("设置工况")}</button></div>
      {(notice || storageError) && <div className={"tw-notice " + (storageError ? "warning" : "")} role={storageError ? "alert" : "status"}>{t(storageError) || t(notice)}<button aria-label={t("关闭提示")} disabled={!!storageError} onClick={() => setNotice("")}>×</button></div>}
      {report && !currentReport && <div className="tw-stale"><RotateCcw size={16}/><span>{t(freshness?.reason ?? "") || t("本次运行未产生可用结果。")} {t(" 历史报告已保留。")}</span><button onClick={() => changeView("analysis")}>{t("重新分析")}</button></div>}
      <main id="tw-main" className={"tw-main view-" + view} tabIndex={-1}><div className="tw-content">
        <div className="tw-page-title"><div><span className="tw-eyebrow">{view === "overview" ? t("本轮工程任务") : t("任务工作区")}</span><h2>{t(views.find((v) => v.id === view)?.title ?? "")}</h2></div><span className="tw-source"><FolderOpen size={14}/>{t(sourceName)}</span></div>
        {(view === "overview" || view === "analysis") && <div className="tw-flow-links">
          <Link className="tw-secondary" to={"/modeling/"+bridge.id+"/live"} onClick={e=>{if(blocked){e.preventDefault();setNotice("请先完成当前请求，或应用／放弃修改草稿。");}}}>{locale==="en"?"Open assembly progress":"查看建模过程"}</Link>
          <Link className="tw-secondary" to="/comparison" onClick={e=>{if(blocked){e.preventDefault();setNotice("请先完成当前请求，或应用／放弃修改草稿。");}}}>{locale==="en"?"Compare model versions":"初版与校准版对比"}</Link>
        </div>}
        <label className="tw-mobile-component-picker">{t("当前构件")}<select aria-label={t("选择模型构件")} value={selected.id} onChange={(e) => choose(e.target.value)} disabled={blocked}>{session.components.map((c) => <option key={c.id} value={c.id}>{t(c.name)} · {c.id}</option>)}</select><button onClick={() => document.getElementById("tw-inspector")?.scrollIntoView({ behavior: "smooth" })}>{t("查看参数与依据")}</button></label>
        {view === "overview" && <>
          <section className="tw-overview-lead"><div><h3>{modelReviewed ? t("模型已核对，开始比较你的方案。") : t("先核对模型，再让计算支持判断。")}</h3><p>{t("输入、判断和结果始终对应同一份模型。每次修改后，都能看到哪些内容需要重新核查。")}</p><label>{t("本轮任务用途")}<input aria-label={t("本轮任务用途")} value={task.purpose === "核对构件参数，比较静力响应" ? t(task.purpose) : task.purpose} maxLength={300} onChange={(e) => updateTask({ ...task, purpose: e.target.value })}/></label></div><div className="tw-progress-summary">{warnings.length + errors.length > 0 ? <><strong>{warnings.length + errors.length}<small> / {checks.length}</small></strong><span>{t("项输入待核对")}</span></> : <><strong>{checks.length}</strong><span>{t("项输入检查全部通过")}</span></>}<p>{checks.filter((c) => c.status === "pass").length} {t(" 项通过 · ")}{errors.length} {t(" 项错误")}</p><button className="tw-text-button" onClick={() => document.getElementById("tw-checks")?.scrollIntoView({ behavior: "smooth" })}>{t("查看检查内容")}</button></div></section>
          {scene}
          <section className="tw-check-panel" id="tw-checks"><header><div><h3><ListChecks size={18}/>{t("当前模型检查")}</h3><p>{t("核对输入完整性和工具兼容性；连接与结构合理性仍需工程师判断。")}</p></div><span>{errors.length ? t("需要修正") : t("检查完成")}</span></header><div className="tw-check-list">{checks.map((check) => <div key={check.id} className={"tw-check " + check.status}>{check.status === "pass" ? <CheckCircle2 size={17}/> : <TriangleAlert size={17}/>}<div><strong>{check.componentId ? check.componentId + " · " : ""}{t(check.title)}</strong><p>{t(check.detail)}</p></div>{check.componentId && <button onClick={() => { choose(check.componentId!); if (!blocked) setView("model"); }}>{t("查看构件")}</button>}</div>)}</div></section>
          <section id="tw-model-review" className={"tw-review " + (modelReviewed ? "reviewed" : "")}><div className="tw-review-icon"><ClipboardCheck size={23}/></div><div><h3>{modelReviewed ? t("本轮模型核对已记录") : t("需要你的判断：当前模型能否用于本轮分析？")}</h3><p>{modelReviewed ? formatMessage("记录绑定模型 v{0}。参数变化后，会再次提示核对。", session.revision) : t("确认几何、材料与建模假设，并写下接受的简化或仍需补充的资料。")}</p>{!modelReviewed && <><label className="tw-sr-only" htmlFor="tw-review-note">{t("模型核对意见")}</label><textarea id="tw-review-note" rows={2} maxLength={1000} value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} placeholder={t("例如：本轮采用示例材料，仅比较主梁高度对静力位移的影响。")}/><label className="tw-ack"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)}/>{t("我已核对当前参数和上述提示，接受本轮建模假设。")}</label><button className="tw-primary" disabled={!ack || !reviewNote.trim() || !!errors.length || blocked} onClick={() => decide("model")}><Check size={16}/>{t("记录模型核对")}</button></>}{modelReviewed && <button className="tw-primary" onClick={() => changeView("analysis")}>{t("设置工况并分析")}</button>}</div></section>
        </>}
        {view === "model" && <>{scene}<section className="tw-model-explanation"><h3>{t("选择一个构件，核对它从哪里来。")}</h3><p>{t("右侧可修改参数、保存来源依据。修改会生成新的模型版本；当前结果和核对记录不会自动沿用。")}</p><div><span>{t("长度与截面：m")}</span><span>{t("偏移：mm")}</span><span>{t("弹性模量：MPa")}</span></div></section><TaskAssistant session={session} component={selected} task={task} report={report} blocked={dirty || !!proposal} onBusy={setAiBusy} onProposal={(parameters, source) => setProposal({ id: selected.id, parameters, source })}/></>}
        {view === "analysis" && <>{!modelReviewed && <div className="tw-analysis-gate"><ClipboardCheck size={21}/><div><strong>{t("先记录当前模型的核对意见")}</strong><p>{t("你仍可查看旧报告；运行本轮计算前，请先完成模型核对。")}</p></div><button className="tw-secondary" onClick={goReview}>{t("去核对模型")}</button></div>}<FEAWorkspace session={session} report={report} archives={archives} blocked={blocked || !modelReviewed} onReport={commitReport} onAbaqus={() => setShowAbaqus(true)} onChoose={(id) => { choose(id); if (!blocked) setView("model"); }} onMaterial={(id) => { dispatch({ type: "confirm_material", id, source: "工程师在工况页核对材料参数" }); }}><AnalysisPanel session={session} report={report} activeId={null} error={reportError} onFinding={(finding) => { if (finding.componentId && session.components.some((c) => c.id === finding.componentId) && freshness?.state === "current") { choose(finding.componentId); if (!blocked) setView("model"); } else setNotice("这条结果尚不能与当前模型唯一关联，请核对报告编号和版本。"); }} onImport={(file) => void importReport(file)} onDemo={() => setNotice("本任务使用真实简化梁求解；请设置工况运行，或导入本地 Abaqus 报告。")} onAbaqus={() => setShowAbaqus(true)}/></FEAWorkspace>{currentReport && <section className="tw-review reviewed"><div className="tw-review-icon"><FileCheck2 size={23}/></div><div><h3>{resultsReviewed ? t("本轮结果查阅已记录") : t("计算完成后，记录你的判断")}</h3><p>{t("说明结果能支持什么判断、哪些指标和假设还需要补充验证。此记录不表示结构安全认证。")}</p>{!resultsReviewed && <><textarea aria-label={t("结果查阅意见")} rows={2} maxLength={1000} value={resultsNote} onChange={(e) => setResultsNote(e.target.value)} placeholder={t("填写本轮结果的用途、限制和下一步计划…")}/><button className="tw-primary" disabled={!modelReviewed || !resultsNote.trim() || blocked} onClick={() => decide("results")}><Check size={16}/>{t("保存结果查阅意见")}</button></>}</div></section>}<TaskAssistant session={session} component={selected} task={task} report={report} blocked={dirty || !!proposal} onBusy={setAiBusy} onProposal={(parameters, source) => setProposal({ id: selected.id, parameters, source })}/></>}
        {view === "records" && <><section className="tw-decisions"><header><h3>{t("工程师决策记录")}</h3><span>{task.decisions.length} {t(" 条")}</span></header>{task.decisions.length ? [...task.decisions].reverse().map((decision) => <article key={decision.id}><div className="tw-decision-icon"><ClipboardCheck size={18}/></div><div><h4>{decision.kind === "model" ? t("模型核对") : t("结果查阅")}<span>v{decision.revision}</span></h4><p>{decision.note}</p><small><Clock3 size={12}/>{formatTime(decision.at, locale)} {t(" · 当前浏览器记录")}{isDecisionCurrent({ ...task, decisions: [decision] }, session, decision.kind, report || undefined) ? t(" · 对应当前模型／结果") : t(" · 历史记录")}</small></div></article>) : <div className="tw-empty-record"><ClipboardCheck size={28}/><p>{t("核对模型或查阅结果后，这里会保留意见、时间和对应版本。")}</p></div>}</section><ChangeHistory session={session} blocked={blocked} onUndo={() => dispatch({ type: "undo" })} onSelectComponent={(id) => { choose(id); if (!blocked) setView("model"); }}/></>}
        <footer className="tw-content-footer"><span>{t("任务工作台 · 第一版")}</span><span>{t("简化梁计算与本地 Abaqus 文件交接 · 所有确认仅记录本轮工程判断")}</span></footer>
      </div><aside className="tw-inspector-column" id="tw-inspector"><TaskInspector session={session} component={selected} task={task} blocked={aiBusy || !!proposal} onTaskChange={updateTask} onApply={(parameters) => apply(parameters)} onConfirmMaterial={() => dispatch({ type: "confirm_material", id: selected.id })} onDirtyChange={setDirty}/></aside></main>
    </div></div>
    {proposal && <Dialog title={t("检查助手提出的修改")} subtitle={selected.name + " · " + selected.id} onClose={() => setProposal(null)}><div className="tw-proposal"><p>{t("来源：")}{proposal.source}{t("。应用后生成新版本，并需要重新核对与计算。")}</p><dl>{Object.entries(proposal.parameters).filter(([key, value]) => value !== selected.parameters[key as keyof Parameters]).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(selected.parameters[key as keyof Parameters])} → {String(value)}</dd></div>)}</dl><div><button className="tw-secondary" onClick={() => setProposal(null)}>{t("放弃建议")}</button><button className="tw-primary" onClick={() => apply(proposal.parameters, proposal.source)}>{t("应用修改")}</button></div></div></Dialog>}
    {showAbaqus && <AbaqusRun session={session} blocked={blocked || !modelReviewed} report={report} error={reportError} onImport={(file) => void importReport(file)} onResults={() => { setShowAbaqus(false); setView("analysis"); }} onClose={() => setShowAbaqus(false)}/>}
  </div>;
}
