import { siteName, useLanguage } from "../design/Language";
import React, { lazy, Suspense, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Box, Check, CheckCircle2, ChevronRight, ClipboardCheck, Clock3, Download, FileCheck2, FileText, FolderOpen, Layers, ListChecks, MessageSquare, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Search, SlidersHorizontal, TriangleAlert, Waypoints } from "lucide-react";
import { api } from "../api/client";
import type { Bridge } from "../api/schema";
import { chinese } from "../design/chinese";
import { HeaderControls } from "../design/Theme";
import { StateCard } from "../phase1/shared";
import { findProject } from "../projects/store";
import { sessionKey, transition, type ModelSession, type Parameters } from "../modeling/engine";
import { exportJob, reportFreshness, reportSchema, type AnalysisReport } from "../modeling/analysis";
import FEAWorkspace from "../modeling/FEAWorkspace";
import ResultsWorkspace from "../analysis/ResultsWorkspace";
import { listResults } from "../analysis/store";
import { fem, storedKey } from "../setup/connector";
import { resolveProjectTaskNameById } from "../projects/femPdf";
import { readCase, sameCase } from "../modeling/beamResultSchema";
import AnalysisPanel, { AnalysisDetail, SupplementDialog } from "../modeling/AnalysisPanel";
import AbaqusRun from "../modeling/AbaqusRun";
import ChangeHistory from "../modeling/ChangeHistory";
import { assessModel, addDecision, applyConfirmations, currentConfirmations, isDecisionCurrent, syncConfirmations, usableResults, readTaskState, saveTaskState, type TaskState } from "./workflow";
import { pendingTargets } from "./target";
import BearingReview from "./BearingReview";
import TaskInspector from "./TaskInspector";
import TaskAssistant from "./TaskAssistant";
import { prepareTaskSession } from "./session";
import "../modeling/style.css";
import "./workspace.css";
import TaskModel, { type Proposal } from "./TaskModel";
import TaskOverview, { type OverviewBlock } from "./TaskOverview";
import TaskSources from "./TaskSources";
import BlockTabs, { type Pair } from "./BlockTabs";
import { modelingSteps } from "../modeling/modelSheet";
import { partStatus } from "../modeling/partStatus";

const FemDialogueDrawer = lazy(() => import("../projects/FemDialogueDrawer"));
import { stripTrailingId } from "./format";
type View = "overview" | "sources" | "model" | "records" | "analysis" | "calibration";
const views = [
  { id: "overview" as const, title: ["总览", "Overview"] as Pair, subtitle: ["现在到哪一步", "Where it stands"] as Pair, icon: ListChecks },
  { id: "sources" as const, title: ["资料", "Sources"] as Pair, subtitle: ["读到了什么，缺什么", "What was read, what is missing"] as Pair, icon: FolderOpen },
  { id: "model" as const, title: ["模型", "Model"] as Pair, subtitle: ["建出来的模型", "The model as built"] as Pair, icon: Box },
  { id: "records" as const, title: ["记录", "Records"] as Pair, subtitle: ["谁决定了什么", "Who decided what"] as Pair, icon: FileText },
  { id: "analysis" as const, title: ["分析结果", "Results"] as Pair, subtitle: ["工况、求解与报告", "Load cases and reports"] as Pair, icon: Waypoints },
  { id: "calibration" as const, title: ["校准", "Calibration"] as Pair, subtitle: ["实测与模态对比", "Measured and computed modes"] as Pair, icon: SlidersHorizontal },
];
function downloadJSON(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function formatTime(value: string, locale: string) { return new Date(value).toLocaleString(locale, { timeZone: "America/Detroit", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
const INSPECTOR_COLLAPSED_KEY = "smartbridge.inspector-collapsed.v1";
const SIDEBAR_COLLAPSED_KEY = "smartbridge.sidebar-collapsed.v1";
function readCollapseFlag(key: string): boolean {
  try { const v = localStorage.getItem(key); return v === "1" || v === "true"; } catch { return false; }
}
function saveCollapseFlag(key: string, value: boolean) {
  try { localStorage.setItem(key, value ? "1" : "0"); } catch { /* ignore storage errors */ }
}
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
  const navigate = useNavigate();
  const project = useMemo(() => findProject(bridge.id), [bridge.id]);
  const [findingId, setFindingId] = useState<string>();
  const [supplement, setSupplement] = useState(false);
  const [beamCase, setBeamCase] = useState(() => readCase(bridge.id));
  const [session, dispatch] = useReducer(transition, bridge, (b): ModelSession => {
    let raw: string | null = null;
    try { raw = localStorage.getItem(sessionKey(b.id)); } catch { /* Load imported inputs in memory when storage is unavailable. */ }
    // Confirmed model checks live with the task record too, keyed by what was checked.
    return applyConfirmations(prepareTaskSession(b, raw, project?.inputs), readTaskState(b.id).checkConfirmations);
  });
  const reportKey = "smartbridge.analysis.v1." + bridge.id;
  const [report, setReport] = useState<AnalysisReport | null>(() => {
    try { const r = reportSchema.parse(JSON.parse(localStorage.getItem(reportKey) || "null")); return r.bridgeId === bridge.id ? r : null; } catch { return null; }
  });
  const [archives, setArchives] = useState<AnalysisReport[]>(() => {
    try { return reportSchema.array().parse(JSON.parse(localStorage.getItem(reportKey + ".history") || "[]")).filter((r) => r.bridgeId === bridge.id); } catch { return []; }
  });
  const [task, setTask] = useState(() => readTaskState(bridge.id));
  const [query, setQuery] = useSearchParams();
  const asked = query.get("view");
  const view = asked === "model" || asked === "sources" || asked === "records" || asked === "analysis" ? asked : "overview";
  const setView = (next: Exclude<View, "calibration">) => {
    const updated = new URLSearchParams(query);
    updated.set("view", next);
    setQuery(updated, { replace: true });
  };
  const pick = (pair: Pair) => locale === "en" ? pair[1] : pair[0];
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState("");
  const [dialogue, setDialogue] = useState<{ key: string } | null>(null);
  const [storageError, setStorageError] = useState("");
  const [showAbaqus, setShowAbaqus] = useState(false);
  const [reportError, setReportError] = useState("");
  const [ack, setAck] = useState(false);
  const [reviewNote, setReviewNote] = useState("");
  const [resultsNote, setResultsNote] = useState("");
  const [dirty, setDirty] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [focus, setFocus] = useState<{ componentId: string; token: number }>();
  const [inspectorCollapsed, setInspectorCollapsed] = useState(() => readCollapseFlag(INSPECTOR_COLLAPSED_KEY));
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readCollapseFlag(SIDEBAR_COLLAPSED_KEY));
  const updateInspectorCollapsed = (next: boolean | ((prev: boolean) => boolean)) => {
    setInspectorCollapsed((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      saveCollapseFlag(INSPECTOR_COLLAPSED_KEY, value);
      return value;
    });
  };
  const updateSidebarCollapsed = (next: boolean | ((prev: boolean) => boolean)) => {
    setSidebarCollapsed((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      saveCollapseFlag(SIDEBAR_COLLAPSED_KEY, value);
      return value;
    });
  };
  const requestSuggestion = useRef<(() => void) | null>(null);
  const importSequence = useRef(0);
  const currentSession = useRef(session); currentSession.current = session;
  const selected = session.components.find((c) => c.id === session.selected) || session.components[0];
  const checks = useMemo(() => assessModel(session), [session]);
  const errors = checks.filter((c) => c.status === "error");
  const warnings = checks.filter((c) => c.status === "warning");
  const questions = useMemo(() => project?.reviewItems ?? [], [project]);
  const openQuestions = useMemo(() => questions.filter((_, i) => !task.reviewAnswers?.[i]?.trim()), [questions, task.reviewAnswers]);
  const modelReviewed = !openQuestions.length && isDecisionCurrent(task, session, "model");
  const finding = report?.analysis?.findings.find(item => item.id === findingId);
  const solvedCase = report?.analysis?.beam?.case;
  const caseChanged = !!(solvedCase && beamCase && !sameCase(solvedCase, beamCase));
  const resultsReviewed = modelReviewed && !caseChanged && isDecisionCurrent(task, session, "results", report || undefined);
  const freshness = report ? reportFreshness(report, session) : null;
  const hasResults = !!report && report.status === "completed";
  const linkedTaskName = useMemo(() => resolveProjectTaskNameById(bridge.id), [bridge.id]);
  const [importedResultCount, setImportedResultCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const loadCount = async () => {
      let localCount = 0;
      let taskCount = 0;
      try {
        const rows = await listResults(bridge.id);
        localCount = rows.length;
      } catch { /* ignore IndexedDB errors */ }
      if (linkedTaskName) {
        const key = storedKey();
        if (key) {
          try {
            const data = await fem.results(key, linkedTaskName);
            taskCount = data.versions.length;
          } catch { /* ignore offline connector */ }
        }
      }
      if (!cancelled) setImportedResultCount(localCount + taskCount);
    };
    void loadCount();
    return () => { cancelled = true; };
  }, [bridge.id, linkedTaskName]);
  const currentReport = !caseChanged && usableResults(session, report ?? undefined);
  const blocked = dirty || aiBusy || !!proposal;
  const pending = useMemo(() => {
    const ids = new Set(checks.flatMap(c => c.status !== "pass" && c.componentId && !c.id.endsWith("-abaqus-id") ? [c.componentId] : []));
    for (const id of pendingTargets(session.components, openQuestions)) ids.add(id);
    return ids;
  }, [checks, session.components, openQuestions]);
  // 3D / list colours: red = a check found a problem, amber = an open question names the part.
  const status = useMemo(() => partStatus({ session, intake: project?.intake, openQuestions, checks }),
    [session, project?.intake, openQuestions, checks]);
  const sourceName = project?.sourceName || "内置桥梁示例参数";
  const updateTask = (next: TaskState) => {
    try { saveTaskState(next); setTask(next); setStorageError(""); }
    catch { setStorageError("任务记录未能保存。请释放浏览器存储空间，并导出任务记录备份。"); }
  };
  useEffect(() => {
    try { localStorage.setItem(sessionKey(bridge.id), JSON.stringify(session)); setStorageError(""); }
    catch { setStorageError("当前模型未能保存到浏览器。关闭页面前请导出任务记录。"); }
  }, [session, bridge.id]);
  useEffect(() => {
    const next = syncConfirmations(task, session);
    if (next !== task) updateTask(next);
  }, [session, task]);
  useEffect(() => { setAck(false); setReviewNote(""); }, [session.revision]);
  useEffect(() => {
    const prevent = (e: BeforeUnloadEvent) => { if (blocked) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", prevent); return () => window.removeEventListener("beforeunload", prevent);
  }, [blocked]);
  useEffect(() => {
    if (view !== "model") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== "i" && e.key !== "I") return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
        if (target.closest?.("[contenteditable='true']")) return;
      }
      if (typeof window.matchMedia === "function" && !window.matchMedia("(min-width: 1100px)").matches) return;
      updateInspectorCollapsed((prev) => !prev);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [view]);
  useEffect(() => {
    const id = requestAnimationFrame(() => { window.dispatchEvent(new Event("resize")); });
    return () => cancelAnimationFrame(id);
  }, [inspectorCollapsed, sidebarCollapsed]);
  const [overviewBlock, setOverviewBlock] = useState<OverviewBlock>(() => openQuestions.length ? "questions" : "next");
  const [modelBlock, setModelBlock] = useState<"scene" | "checks">("scene");
  const [recordsBlock, setRecordsBlock] = useState<"decisions" | "changes">("decisions");
  const steps = useMemo(() => modelingSteps({ session, intake: project?.intake, openQuestions: openQuestions.length, reviewed: modelReviewed }),
    [session, project?.intake, openQuestions.length, modelReviewed]);
  const changeView = (next: View) => {
    if (blocked) { setNotice("请先完成当前请求，或应用／放弃修改草稿，再切换任务页面。"); return; }
    if (next === "calibration") {
      if (!modelReviewed) {
        goReview();
        setNotice(pick(["进入校准前，请先回答问题并审核当前模型。", "Answer outstanding questions and review this model before calibration."]));
        return;
      }
      navigate("/calibration?project=" + encodeURIComponent(bridge.id));
      return;
    }
    setView(next); setNotice("");
  };
  const goReview = () => {
    changeView("overview");
    if (blocked) return;
    setOverviewBlock(openQuestions.length ? "questions" : "next");
    requestAnimationFrame(() => (openQuestions.length ? document.querySelector(".tw-review-answers") : document.getElementById("tw-model-review"))?.scrollIntoView({ behavior: "smooth", block: "center" }));
  };
  const jump = (id: string) => { choose(id); if (!blocked) { setView("model"); setModelBlock("scene"); } };
  const answer = (index: number, text: string) => {
    if (blocked) return;
    setAck(false);
    updateTask({ ...task, reviewAnswers: questions.map((_, j) => j === index ? text : task.reviewAnswers?.[j] ?? "") });
  };
  const statusLine: Pair = errors.length
    ? ["模型有 " + errors.length + " 处输入错误，先在模型页修正。", "The model has " + errors.length + " input error" + (errors.length === 1 ? "" : "s") + "; fix them on the model page first."]
    : openQuestions.length
      ? ["模型已建好，还有 " + openQuestions.length + " 个问题需要你决定。", "The model is built; " + openQuestions.length + " question" + (openQuestions.length === 1 ? "" : "s") + " need your decision."]
      : !modelReviewed
        ? ["问题都已回答，等你审核模型 v" + session.revision + "。", "All questions answered; model v" + session.revision + " awaits your review."]
        : report && !currentReport
          ? ["当前报告不可用于本轮查阅，请核对工况和报告。", "Check the load case and report before reviewing results."]
          : resultsReviewed
            ? ["本轮结果已查阅。", "Results reviewed for this run."]
            : currentReport
              ? ["计算完成，等你查阅结果。", "Results are ready for review."]
              : ["模型 v" + session.revision + " 已审核，可以开始分析或校准。", "Model v" + session.revision + " reviewed. Analysis and calibration are available."];
  const choose = (id: string) => {
    if (blocked) { setNotice("请先完成当前请求，或应用／放弃修改草稿，再选择其他构件。"); return; }
    dispatch({ type: "select", id }); setFocus((v) => ({ componentId: id, token: (v?.token || 0) + 1 })); setNotice("");
  };
  const commitReport = (next: AnalysisReport, annotated = false) => {
    ++importSequence.current;
    if (!annotated) setFindingId(undefined);
    setSupplement(false);
    const nextArchives = !annotated && report && JSON.stringify(report) !== JSON.stringify(next) ? [report, ...archives].slice(0, 20) : archives;
    try { localStorage.setItem(reportKey, JSON.stringify(next)); localStorage.setItem(reportKey + ".history", JSON.stringify(nextArchives)); }
    catch { setStorageError("计算已完成，但报告未能持久保存；请导出任务记录。"); }
    setReport(next); setArchives(nextArchives); setReportError(""); setResultsNote("");
    setNotice(annotated ? (locale === "en" ? "Saved the target. Review the updated report." : "已保存目标，请重新查阅报告。") : next.status === "completed" ? "计算报告已载入。请核查计算范围和模型版本，再记录查阅意见。" : "已载入失败报告。请查看求解器信息并修复后重新运行。");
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
  const openDemo = () => {
    if (blocked) return setNotice("请先完成当前请求，或应用／放弃修改草稿。");
    navigate("/modeling/" + encodeURIComponent(bridge.id) + "/assembly?analysisDemo=1");
  };
  const decide = (kind: "model" | "results") => {
    if (blocked || openQuestions.length || (kind === "model"
      ? !ack || !reviewNote.trim()
      : !modelReviewed || !currentReport || !resultsNote.trim())) return;
    try {
      const next = addDecision(task, session, kind, kind === "model" ? reviewNote.trim() : resultsNote.trim(), report || undefined);
      saveTaskState(next); setTask(next); setNotice(kind === "model" ? "当前模型核对记录已保存，可以设置工况并运行分析。" : "本轮结果查阅记录已保存。你可以继续提出方案并重新计算。");
      setAck(false);
    } catch (error) { setNotice(error instanceof Error ? error.message : "未能保存确认记录。"); }
  };
  const guardNavigation = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (blocked) {
      e.preventDefault();
      setNotice("请先完成当前请求，或应用／放弃修改草稿。");
    }
  };
  const apply = (parameters: Parameters, source = "人工参数编辑") => { dispatch({ type: "apply", id: selected.id, parameters, source }); setProposal(null); setDirty(false); setNotice("参数修改已应用。请重新核对模型并计算当前版本。"); };
  const exportTask = () => downloadJSON("smartbridge-task-v" + session.revision + ".json", {
    ...exportJob(session), schema: "smartbridge-task-record-v1", exportedAt: new Date().toISOString(), name: chinese(bridge.name), sourceName,
    session, task, report, archives, beamCase, intake: project?.intake, reviewItems: project?.reviewItems, structure: bridge.model, length: bridge.length,
  });
  const ask = () => {
    if (blocked) return;
    changeView("model");
    requestAnimationFrame(() => {
      const prompt = document.getElementById("tw-prompt");
      prompt?.focus({ preventScroll: true });
      prompt?.scrollIntoView({ block: "center" });
    });
  };
  const scene = <><TaskModel session={session} project={project} length={bridge.length} selected={selected} focus={focus}
    choose={choose} blocked={blocked} status={status} ask={ask} proposal={proposal}
    discard={() => setProposal(null)} accept={() => {
      if (proposal && proposal.id === selected.id && proposal.revision === session.revision) apply(proposal.parameters, proposal.source);
      else { setProposal(null); setNotice("模型或所选构件已变化，本次建议已取消。请基于当前状态重新提问。"); }
    }}
    download={initial => downloadJSON("smartbridge-model-v" + (initial ? 0 : session.revision) + ".json", {
      schema: "smartbridge-model-v1", name: bridge.name, revision: initial ? 0 : session.revision, structure: bridge.model,
      length: bridge.length, components: initial ? project?.inputs : session.components, sourceName, reviewItems: questions,
      reviewAnswers: initial ? undefined : task.reviewAnswers, intake: project?.intake,
      // A record of the confirmed checks; opening the file starts a new project that asks again.
      checkConfirmations: initial ? undefined : [...currentConfirmations(task.checkConfirmations, session.components).values()],
    })}/>
    {selected.section?.type === "bearing" && selected.y !== undefined &&
      <BearingReview components={session.components} bearing={selected} choose={choose} blocked={blocked}/>}
  </>;
  const assistant = <TaskAssistant suggestionRef={requestSuggestion} session={session} component={selected} task={task}
    report={report} caseChanged={caseChanged} findingId={findingId} blocked={dirty || !!proposal} onBusy={setAiBusy}
    origin={project?.intake?.parts.find(c => c.id === selected.id)} questions={openQuestions}
    onProposal={(parameters, source) => setProposal({ id: selected.id, revision: session.revision, parameters, source })}/>;
  const nextStep = steps.find(step => step.status !== "done");
  const nextBlock = <section className="tw-panel tw-next">
    {nextStep ? <p className="tw-next-line"><strong>{pick(nextStep.title)}</strong>{nextStep.note && <span>{pick(nextStep.note)}</span>}</p>
      : <p className="tw-next-line"><strong>{pick(["建模已完成", "Modeling done"])}</strong><span>{pick(["可以导出模型，或继续修改；修改后需要重新审核。", "Export the model or keep editing; edits need a new review."])}</span></p>}
    {nextStep && ["received", "read", "sheet", "complete"].includes(nextStep.key) && <button className="tw-secondary" onClick={() => changeView("sources")}>{pick(["去资料页看缺什么", "See what is missing"])}<ChevronRight size={14}/></button>}
    {nextStep && ["build", "check"].includes(nextStep.key) && <button className="tw-secondary" onClick={() => { changeView("model"); setModelBlock("checks"); }}>{pick(["去模型页看检查结果", "Open the model checks"])}<ChevronRight size={14}/></button>}
    {openQuestions.length > 0 && <button className="tw-secondary" onClick={() => setOverviewBlock("questions")}>{pick(["先回答问题", "Answer the questions first"])} · {openQuestions.length}</button>}
    <section id="tw-model-review" className={"tw-review " + (modelReviewed ? "reviewed" : "")}><div className="tw-review-icon"><ClipboardCheck size={23}/></div><div><h3>{modelReviewed ? t("本轮模型核对已记录") : t("需要你的判断：当前模型能否用于本轮分析？")}</h3><p>{modelReviewed ? formatMessage("记录绑定模型 v{0}。参数变化后，会再次提示核对。", session.revision) : t("确认几何、材料与建模假设，并写下接受的简化或仍需补充的资料。")}</p>{!modelReviewed && <><label className="tw-sr-only" htmlFor="tw-review-note">{t("模型核对意见")}</label><textarea id="tw-review-note" rows={2} maxLength={1000} value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} placeholder={t("例如：本轮采用示例材料，仅比较主梁高度对静力位移的影响。")}/><label className="tw-ack"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)}/>{t("我已核对当前参数和上述提示，接受本轮建模假设。")}</label><button className="tw-primary" disabled={!ack || !reviewNote.trim() || !!errors.length || !!openQuestions.length || blocked} onClick={() => decide("model")}><Check size={16}/>{t("记录模型核对")}</button></>}</div></section>
    {modelReviewed && <button className="tw-primary tw-start-analysis" onClick={() => changeView("analysis")}>{pick(["设置工况并分析", "Set up analysis"])}<ChevronRight size={14}/></button>}
    {project?.goal === "calibrate" && <div className="tw-next-line">
      <span>{pick(["校准需要核对实测数据、传感器映射和对应的 Abaqus 输入文件。可先运行单构件分析。", "For calibration, verify the measurements, sensor mapping and corresponding Abaqus input deck. You can run a single-member analysis first."])}</span>
      {modelReviewed && <button className="tw-secondary tw-start-calibration" onClick={() => changeView("calibration")}>{pick(["进入校准", "Open calibration"])}<ChevronRight size={14}/></button>}
    </div>}
    <Link className="tw-secondary" to={"/modeling/"+bridge.id+"/assembly"} onClick={guardNavigation}>{pick(["查看建模过程", "Open assembly progress"])}</Link>
  </section>;
  const summary = <section className="tw-model-summary" aria-label={pick(["模型摘要", "Model summary"])}>
    <div className="tw-model-summary-icon"><Box size={20}/></div>
    <dl>
      <div><dt>{pick(["模型版本", "Version"])}</dt><dd>v{session.revision}</dd></div>
      <div><dt>{pick(["构件数量", "Components"])}</dt><dd>{session.components.length}</dd></div>
      <div><dt>{pick(["待确认构件", "Pending"])}</dt><dd className={pending.size ? "warn" : ""}>{pending.size}</dd></div>
      <div><dt>{pick(["当前构件", "Selected"])}</dt><dd>{t(selected.name)} · <code>{selected.id}</code></dd></div>
    </dl>
    <button className="tw-secondary" disabled={blocked} onClick={() => changeView("model")}>{pick(["切换到模型页", "Open model page"])}<ChevronRight size={14}/></button>
  </section>;
  const title = views.find(v => v.id === view)?.title;
  return <div className="tw-app" lang={locale}>
    {dialogue && linkedTaskName && (dialogue.key
      ? <Suspense fallback={null}><FemDialogueDrawer key={linkedTaskName} open onClose={() => setDialogue(null)} taskName={linkedTaskName} connectorKey={dialogue.key} contextView={view} contextComponent={{ id: selected.id, name: localize(selected.name) }}/></Suspense>
      : <div className="tw-notice warning" role="alert">{pick(["还没有连接本机助手。请先到项目页配对。", "The local assistant is not connected. Pair it on the projects page first."])}<button aria-label={t("关闭提示")} onClick={() => setDialogue(null)}>×</button></div>)}
    <a className="tw-skip" href="#tw-main">{t("跳至任务内容")}</a>
    <header className="tw-header"><Link className="tw-brand" to="/projects" onClick={guardNavigation}><span className="sb-brand-mark"><Layers size={20}/></span><span className="sb-brand-name">{siteName}</span><small>{pick(["建模", "Modeling"])}</small></Link><div className="tw-breadcrumb"><span>{pick(["我的模型", "My models"])}</span><ChevronRight size={14}/><strong>{localize(bridge.name)}</strong></div><div className="tw-header-actions"><span className="tw-version">{t("模型 v")}{session.revision}</span><HeaderControls/>{linkedTaskName && <button className="tw-export" onClick={() => setDialogue({ key: storedKey() })}><MessageSquare size={16}/><span>{pick(["建模助手", "Assistant"])}</span></button>}<button onClick={exportTask} className="tw-export" aria-label={t("导出任务记录")}><Download size={16}/><span>{t("导出任务记录")}</span></button></div></header>
    <div className={"tw-shell" + (sidebarCollapsed ? " sidebar-collapsed" : "")}><aside className="tw-sidebar"><div className="tw-sidebar-top"><Link className="tw-back" to="/projects" title={pick(["我的模型", "My models"])} aria-label={pick(["我的模型", "My models"])} onClick={(e) => { if (blocked) { e.preventDefault(); setNotice("请先完成当前请求，或应用／放弃修改草稿，再返回项目。"); } }}><ArrowLeft size={15}/><span className="tw-sidebar-text">{pick(["我的模型", "My models"])}</span></Link><button type="button" className="tw-sidebar-toggle" onClick={() => updateSidebarCollapsed((prev) => !prev)} title={sidebarCollapsed ? pick(["展开导航", "Expand sidebar"]) : pick(["收起导航", "Collapse sidebar"])} aria-label={sidebarCollapsed ? pick(["展开导航", "Expand sidebar"]) : pick(["收起导航", "Collapse sidebar"])} aria-expanded={!sidebarCollapsed}>{sidebarCollapsed ? <PanelLeftOpen size={15}/> : <PanelLeftClose size={15}/>}</button></div><div className="tw-project-title"><span className="tw-eyebrow">{pick(["当前模型", "Current model"])}</span><h1>{localize(bridge.name)}</h1><p>{pick(["建模与审核", "Modeling and review"])}</p></div>
      <nav aria-label={pick(["建模工作区页面", "Workspace pages"])}>
        {views.map(({ id, title, subtitle, icon: Icon }) => {
          const isAnalysis = id === "analysis";
          const hasImported = importedResultCount > 0;
          const secondary = isAnalysis ? !hasResults && !hasImported : id === "calibration" && !hasResults && !hasImported;
          const analysisHint = hasImported
            ? pick([`已有 ${importedResultCount} 版结果`, `${importedResultCount} result${importedResultCount === 1 ? "" : "s"}`])
            : secondary
              ? pick(["需求解后可用", "Requires solve"])
              : null;
          const hint = isAnalysis ? analysisHint : secondary ? pick(["需求解后可用", "Requires solve"]) : null;
          return <button key={id} className={secondary ? "tw-nav-secondary" : undefined} title={pick(title)} aria-label={pick(title)} aria-current={view === id ? "page" : undefined} onClick={() => changeView(id)}><Icon size={18}/><span><strong>{pick(title)}</strong><small>{pick(subtitle)}</small>{hint && <em className="tw-nav-hint" data-testid={isAnalysis ? "sidebar-analysis-hint" : undefined}>{hint}</em>}</span>{id === "overview" && openQuestions.length ? <span className="tw-nav-count">{openQuestions.length}</span> : id === "overview" && modelReviewed ? <Check size={15}/> : <ChevronRight size={14}/>}</button>;
        })}
      </nav>
      <div className="tw-sidebar-divider"/><div className="tw-components-heading"><span>{t("构件浏览")}</span><small>{session.components.length}</small></div><label className="tw-search"><Search size={14}/><input aria-label={t("搜索任务构件")} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("名称或编号")}/></label><div className="tw-components">{session.components.filter((c) => (c.name + t(c.name) + c.id).toLowerCase().includes(search.toLowerCase())).map((c) => {
        const fullName = t(c.name);
        const label = stripTrailingId(fullName, c.id);
        return <button key={c.id} title={fullName.includes(c.id) ? fullName : `${fullName} · ${c.id}`} aria-pressed={c.id === selected.id} onClick={() => choose(c.id)}>{(() => { const tone = status.tones.get(c.id); return tone ? <i className={"tw-part-tone " + tone} role="img" aria-label={tone === "problem" ? pick(["有问题", "Problem"]) : pick(["待回答", "Open question"])}/> : <Box size={14}/>; })()}<span>{label}</span><code>{c.id}</code></button>;
      })}</div><div className="tw-runtime"><small>{t("记录保存在当前浏览器")}</small></div></aside>
    <div className="tw-workarea"><div className={"tw-statusbar " + (modelReviewed ? "done" : "")} role="status"><div><span className="tw-status-symbol">{modelReviewed ? <CheckCircle2 size={17}/> : <ClipboardCheck size={17}/>}</span><strong>{pick(statusLine)}</strong></div>{!modelReviewed && <button onClick={goReview}>{openQuestions.length ? pick(["去回答", "Answer"]) : pick(["去审核", "Review"])}</button>}</div>
      {(notice || storageError) && <div className={"tw-notice " + (storageError ? "warning" : "")} role={storageError ? "alert" : "status"}>{t(storageError) || t(notice)}<button aria-label={t("关闭提示")} disabled={!!storageError} onClick={() => setNotice("")}>×</button></div>}
      <main id="tw-main" className={"tw-main view-" + view + (view === "model" && inspectorCollapsed ? " inspector-collapsed" : "")} tabIndex={-1}><div className="tw-content">
        <div className="tw-page-title"><div><span className="tw-eyebrow">{pick(["建模工作区", "Modeling workspace"])}</span><h2>{title ? pick(title) : ""}</h2></div><span className="tw-source"><FolderOpen size={14}/>{t(sourceName)}</span></div>
        {view === "model" && <label className="tw-mobile-component-picker">{t("当前构件")}<select aria-label={t("选择模型构件")} value={selected.id} onChange={(e) => choose(e.target.value)} disabled={blocked}>{session.components.map((c) => <option key={c.id} value={c.id}>{t(c.name)} · {c.id}</option>)}</select><button onClick={() => document.getElementById("tw-inspector")?.scrollIntoView({ behavior: "smooth" })}>{t("查看参数与依据")}</button></label>}
        {view === "overview" && <TaskOverview block={overviewBlock} onBlock={setOverviewBlock} session={session} questions={questions}
          answers={task.reviewAnswers ?? []} steps={steps} blocked={blocked} onAnswer={answer} onJump={jump} next={nextBlock} summary={summary}/>}
        {view === "sources" && <TaskSources session={session} intake={project?.intake} blocked={blocked} onChoose={jump}/>}
        {view === "model" && <>
          <BlockTabs label={pick(["模型页分块", "Model blocks"])} active={modelBlock} onChange={setModelBlock} blocks={[
            { key: "scene", title: ["三维模型", "3D model"] },
            { key: "checks", title: ["模型检查", "Model checks"], count: errors.length + warnings.length, alert: errors.length > 0 },
          ]}/>
          {modelBlock === "scene" && <>{scene}{assistant}</>}
          {modelBlock === "checks" && <section className="tw-check-panel" id="tw-checks"><header><div><h3><ListChecks size={18}/>{t("当前模型检查")}</h3><p>{pick(["核对输入是否完整、数值是否在范围内；连接与结构是否合理仍需工程师判断。", "Checks that inputs are complete and in range; connections and structural sense still need an engineer."])}</p></div><span>{errors.length ? t("需要修正") : t("检查完成")}</span></header><div className="tw-check-list">{checks.map((check) => <div key={check.id} className={"tw-check " + check.status}>{check.status === "pass" ? <CheckCircle2 size={17}/> : <TriangleAlert size={17}/>}<div><strong>{check.componentId ? check.componentId + " · " : ""}{t(check.title)}</strong><p>{t(check.detail)}</p></div>{check.componentId && <button onClick={() => { choose(check.componentId!); if (!blocked) setModelBlock("scene"); }}>{t("查看构件")}</button>}</div>)}</div></section>}
        </>}
        {view === "analysis" && <ResultsWorkspace bridgeId={bridge.id} taskName={linkedTaskName} onResultCountChange={setImportedResultCount}>
          {!modelReviewed && <div className="tw-analysis-gate"><ClipboardCheck size={21}/><div><strong>{t("先记录当前模型的核对意见")}</strong><p>{t("你仍可查看旧报告；运行本轮计算前，请先完成模型核对。")}</p></div><button className="tw-secondary" onClick={goReview}>{t("去核对模型")}</button></div>}
          {report && (caseChanged || freshness?.state !== "current") && <div className="tw-stale" role="status">
            <TriangleAlert size={17}/>{caseChanged ? t("工况已变化，请重新计算。") : t(freshness?.reason ?? "")}
          </div>}
          <FEAWorkspace session={session} report={report} archives={archives} blocked={blocked || !modelReviewed}
            onReport={commitReport} onCaseChange={setBeamCase} onAbaqus={() => setShowAbaqus(true)}
            onChoose={jump}
            onMaterial={(id) => dispatch({ type: "confirm_material", id, source: "工程师在工况页核对材料参数" })}>
            <AnalysisPanel session={session} caseChanged={caseChanged} report={report} activeId={findingId ?? null} error={reportError}
              onFinding={item => {
                setFindingId(item.id);
                if (item.componentId && currentReport) choose(item.componentId);
                requestAnimationFrame(() => document.querySelector(".a-detail")?.scrollIntoView({block: "center"}));
              }}
              onImport={(file) => void importReport(file)} onDemo={openDemo} onAbaqus={() => setShowAbaqus(true)}/>
            {report && finding && <AnalysisDetail key={finding.id} session={session} report={report} finding={finding}
              disabled={blocked || !currentReport}
              onLocate={() => jump(finding.componentId!)}
              onData={() => setSupplement(true)}
              onSuggest={() => {
                choose(finding.componentId!);
                requestAnimationFrame(() => requestSuggestion.current?.());
              }}/>}
          </FEAWorkspace>
          {currentReport && <section className="tw-review reviewed"><div className="tw-review-icon"><FileCheck2 size={23}/></div><div><h3>{resultsReviewed ? t("本轮结果查阅已记录") : t("计算完成后，记录你的判断")}</h3><p>{t("说明结果能支持什么判断、哪些指标和假设还需要补充验证。此记录不表示结构安全认证。")}</p>{!resultsReviewed && <><textarea aria-label={t("结果查阅意见")} rows={2} maxLength={1000} value={resultsNote} onChange={(e) => setResultsNote(e.target.value)} placeholder={t("填写本轮结果的用途、限制和下一步计划…")}/><button className="tw-primary" disabled={!modelReviewed || !resultsNote.trim() || blocked} onClick={() => decide("results")}><Check size={16}/>{t("保存结果查阅意见")}</button></>}</div></section>}{proposal && scene}{assistant}
        </ResultsWorkspace>}
        {view === "records" && <>
          <BlockTabs label={pick(["记录页分块", "Records blocks"])} active={recordsBlock} onChange={setRecordsBlock} blocks={[
            { key: "decisions", title: ["决定和检查点", "Decisions"], count: task.decisions.length },
            { key: "changes", title: ["修改记录", "Change history"] },
          ]}/>
          {recordsBlock === "decisions" && <section className="tw-decisions"><header><h3>{t("工程师决策记录")}</h3><span>{task.decisions.length} {t(" 条")}</span></header>{task.decisions.length ? [...task.decisions].reverse().map((decision) => <article key={decision.id}><div className="tw-decision-icon"><ClipboardCheck size={18}/></div><div><h4>{decision.kind === "model" ? t("模型核对") : t("结果查阅")}<span>v{decision.revision}</span></h4><p>{decision.note}</p><small><Clock3 size={12}/>{formatTime(decision.at, locale)} {t(" · 当前浏览器记录")}{(decision.kind === "model" || !caseChanged) && isDecisionCurrent({ ...task, decisions: [decision] }, session, decision.kind, report || undefined) ? t(" · 对应当前模型／结果") : t(" · 历史记录")}</small></div></article>) : <div className="tw-empty-record"><ClipboardCheck size={28}/><p>{t("核对模型或查阅结果后，这里会保留意见、时间和对应版本。")}</p></div>}</section>}
          {recordsBlock === "changes" && <ChangeHistory session={session} blocked={blocked} onUndo={() => dispatch({ type: "undo" })} onSelectComponent={(id) => { choose(id); if (!blocked) { setView("model"); setModelBlock("scene"); } }}/>}
        </>}
        <footer className="tw-content-footer"><span>{pick(["建模工作区", "Modeling workspace"])}</span><span>{pick(["所有确认仅记录本轮工程判断，不代表结构安全认证。", "Confirmations record this round of engineering judgement only; they do not certify structural safety."])}</span></footer>
      </div>{view === "model" && (() => {
        const selectedTone = status.tones.get(selected.id);
        const railToneLabel = selectedTone === "problem" ? pick(["有问题", "Problem"]) : selectedTone === "question" ? pick(["待回答", "Open question"]) : undefined;
        return <aside className={"tw-inspector-column" + (inspectorCollapsed ? " is-collapsed" : "")} id="tw-inspector">
          <button
            type="button"
            className="tw-inspector-rail"
            onClick={() => updateInspectorCollapsed(false)}
            title={pick([`展开检查器 · ${selected.id} (I)`, `Expand inspector · ${selected.id} (I)`])}
            aria-label={pick([`展开检查器 ${selected.id}`, `Expand inspector ${selected.id}`])}
            aria-expanded={!inspectorCollapsed}
          >
            <PanelRightOpen size={16} aria-hidden="true"/>
            <span className="tw-inspector-rail-label">{pick(["检查器", "Inspector"])}</span>
            <span className="tw-inspector-rail-id">
              {selectedTone && <i className={"tw-inspector-rail-dot " + selectedTone} role="img" aria-label={railToneLabel} title={railToneLabel}/>}
              <code>{selected.id}</code>
            </span>
          </button>
          <div className="tw-inspector-full">
            <TaskInspector session={session} component={selected} task={task} blocked={aiBusy || !!proposal} onTaskChange={updateTask} onApply={(parameters) => apply(parameters)} onConfirmMaterial={() => dispatch({ type: "confirm_material", id: selected.id })} onDirtyChange={setDirty} onCollapse={() => updateInspectorCollapsed(true)}/>
          </div>
        </aside>;
      })()}</main>
    </div></div>
    {supplement && report?.analysis && finding && <SupplementDialog finding={finding}
      onClose={() => setSupplement(false)}
      onSave={(limit, loadCaseNote, note) => {
        if (!report.analysis || blocked || !currentReport) return;
        const findings = report.analysis.findings.map(item => item.id === finding.id ? {
          ...item, limit, limitSource: "user" as const,
          supplement: {loadCaseNote, note, updatedAt: new Date().toISOString()},
        } : item);
        commitReport({...report, analysis: {...report.analysis, findings}}, true);
      }}/>}
    {showAbaqus && <AbaqusRun session={session} blocked={blocked || !modelReviewed} report={report} error={reportError} onImport={(file) => void importReport(file)} onResults={() => { setShowAbaqus(false); setView("analysis"); }} onClose={() => setShowAbaqus(false)}/>}
  </div>;
}
