import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FolderClock,
  Link2,
  Lock,
  RefreshCw,
} from "lucide-react";
import WorkbenchHeader from "../design/WorkbenchHeader";
import { useLanguage } from "../design/Language";
import ResultsWorkspace from "../analysis/ResultsWorkspace";
import {
  fem,
  type FemResultsList,
  type FemSheetData,
  type FemStopAStatus,
} from "../setup/connector";
import FemCalibration from "./FemCalibration";
import FemCredibility from "./FemCredibility";
import FemEnvCard from "./FemEnvCard";
import FemExtensions from "./FemExtensions";
import FemModelViewer from "./FemModelViewer";
import FemProgress, { parseFemSnapshot, type FemProgressSnapshot } from "./FemProgress";
import FemSensitivity from "./FemSensitivity";
import FemStopA from "./FemStopA";
import FemStopB from "./FemStopB";
import FemStopC from "./FemStopC";
import FemTranslateCopy from "./FemTranslateCopy";
import FemVersions from "./FemVersions";
import { importCardSheet } from "./importSheet";
import { isRunPausedOrPausing } from "./femControl";
import {
  mergeProjectCards,
  resolveCardTitle,
  type ProjectCard,
} from "./projectCards";
import {
  readFemImports,
  readFemTaskLinks,
  readProjects,
} from "./store";
import { isAuthRejected, useFemHub } from "./useFemHub";
import "./femTaskPage.css";

export type TaskStage = "build" | "review" | "solve" | "calibrate" | "deliver" | "records";
type NumberedStage = "build" | "review" | "solve" | "calibrate" | "deliver";
type CalTab = "stopb" | "calibrate" | "sensitivity";
type DeliverTab = "credibility" | "stopc" | "translate";

type LocationState = {
  proposalBase?: { id: string; at: number } | null;
  calTab?: CalTab;
} | null;

const NUMBERED_STAGES: NumberedStage[] = ["build", "review", "solve", "calibrate", "deliver"];
const ALL_STAGES: TaskStage[] = [...NUMBERED_STAGES, "records"];

function isValidStage(value?: string): value is TaskStage {
  return Boolean(value && ALL_STAGES.includes(value as TaskStage));
}

function extractComponentNames(sheetData?: FemSheetData): Record<string, string> {
  const names: Record<string, string> = {};
  const buildComps = sheetData?.build?.components ?? {};
  const sheetRows: unknown[] = [];
  if (sheetData?.sheet && typeof sheetData.sheet === "object") {
    const comps = (sheetData.sheet as Record<string, unknown>).components;
    if (Array.isArray(comps)) sheetRows.push(...comps);
  }
  const byId = new Map<string, string>();
  for (const row of sheetRows) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const label = typeof rec.name === "string" && rec.name.trim()
      ? rec.name.trim()
      : typeof rec.label === "string" && rec.label.trim()
        ? rec.label.trim()
        : "";
    if (id && label) byId.set(id, label);
  }
  for (const [compId, comp] of Object.entries(buildComps)) {
    const elset = typeof comp.elset === "string" && comp.elset.trim() ? comp.elset.trim() : compId;
    const displayName = byId.get(compId) ?? byId.get(elset);
    if (displayName) {
      names[elset] = displayName;
      names[compId] = displayName;
    }
  }
  for (const [id, label] of byId.entries()) {
    if (!names[id]) names[id] = label;
  }
  return names;
}

export default function FemTaskPage() {
  const { task = "", stage: rawStage } = useParams<{ task: string; stage?: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { locale, formatMessage, t } = useLanguage();
  const en = locale === "en";
  const copy = useCallback((zh: string, english: string) => (en ? english : zh), [en]);

  const [storeVersion, setStoreVersion] = useState(0);
  const bumpStore = useCallback(() => setStoreVersion((v) => v + 1), []);
  const [showEnvDetails, setShowEnvDetails] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pageError, setPageError] = useState("");
  const [viewedRunId, setViewedRunId] = useState<string | null>(null);
  const [viewedSnapshot, setViewedSnapshot] = useState<FemProgressSnapshot | null>(null);
  const [peekedStages, setPeekedStages] = useState<Partial<Record<TaskStage, boolean>>>({});

  const [stopa, setStopa] = useState<FemStopAStatus | null>(null);
  const [resultsMeta, setResultsMeta] = useState<FemResultsList | null>(null);
  const [gatesLoaded, setGatesLoaded] = useState(false);
  const [gateRefreshTick, setGateRefreshTick] = useState(0);
  const [sawChecking, setSawChecking] = useState(false);

  const locState = location.state as LocationState;
  const [calTab, setCalTab] = useState<CalTab>(locState?.calTab ?? "stopb");
  const [deliverTab, setDeliverTab] = useState<DeliverTab>("credibility");
  const [proposalBase, setProposalBase] = useState<{ id: string; at: number } | null>(
    locState?.proposalBase ?? null,
  );

  // Sync router state when navigating from records ("从此轮继续") to calibrate.
  useEffect(() => {
    const state = location.state as LocationState;
    if (state?.proposalBase) {
      setProposalBase(state.proposalBase);
      setCalTab(state.calTab ?? "calibrate");
    } else if (state?.calTab) {
      setCalTab(state.calTab);
    }
  }, [location.state]);

  const pollTargets = useMemo(() => (task ? [task] : []), [task]);
  const { connector, tasks, liveByTask, refreshTasks } = useFemHub(pollTargets);

  useEffect(() => {
    if (connector.checking || connector.paired) setSawChecking(true);
  }, [connector.checking, connector.paired]);

  const stored = useMemo(
    () => ({
      projects: readProjects(),
      femImports: readFemImports(),
      trackedTasks: readFemTaskLinks(),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storeVersion],
  );

  const merged = useMemo(
    () =>
      mergeProjectCards({
        projects: stored.projects,
        femTasks: tasks,
        femImports: stored.femImports,
        trackedTasks: stored.trackedTasks,
        paired: connector.paired,
        liveByTask,
      }),
    [stored, tasks, connector.paired, liveByTask],
  );

  const card: ProjectCard | undefined = useMemo(
    () => [...merged.inProgress, ...merged.completed].find((c) => c.taskName === task),
    [merged, task],
  );

  const live = liveByTask[task];
  const activeRunId = live?.snapshot?.runId ?? card?.femTask?.runId ?? null;
  const viewingHistorical = Boolean(viewedRunId && activeRunId && viewedRunId !== activeRunId);
  const currentRunId = viewingHistorical ? viewedRunId : activeRunId;

  // Reset historic run selection when switching tasks.
  useEffect(() => {
    setViewedRunId(null);
    setViewedSnapshot(null);
    setPeekedStages({});
    setStopa(null);
    setResultsMeta(null);
    setGatesLoaded(false);
  }, [task]);

  // Poll historic snapshot when viewing a historical run.
  useEffect(() => {
    if (!task || !viewingHistorical || !connector.paired || !connector.key) {
      setViewedSnapshot(null);
      return;
    }
    let alive = true;
    const load = () => {
      fem.progress(connector.key, task, viewedRunId!)
        .then((raw) => { if (alive) setViewedSnapshot(parseFemSnapshot(raw)); })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 4000);
    return () => { alive = false; clearInterval(timer); };
  }, [task, viewingHistorical, viewedRunId, connector.paired, connector.key]);

  const effectiveSnapshot = viewingHistorical ? (viewedSnapshot ?? undefined) : live?.snapshot;

  const snapshotSignal = useMemo(() => {
    const s = live?.snapshot;
    if (!s) return "";
    return JSON.stringify([
      s.runId,
      s.state,
      s.busy,
      s.atReview,
      s.steps?.map((st) => [st.id, st.status, st.running]),
    ]);
  }, [live?.snapshot]);

  const refreshGates = useCallback(() => {
    setGateRefreshTick((n) => n + 1);
  }, []);

  // Load gate data (fem.stopa and fem.results) from connector.
  useEffect(() => {
    if (!connector.paired || !connector.key || !task) {
      setStopa(null);
      setResultsMeta(null);
      setGatesLoaded(false);
      return;
    }
    if (!currentRunId) {
      setStopa(null);
      setResultsMeta(null);
      setGatesLoaded(Boolean(snapshotSignal));
      return;
    }
    let alive = true;
    const runArg = currentRunId ?? undefined;
    Promise.all([
      fem.stopa(connector.key, task, runArg).catch(() => null),
      fem.results(connector.key, task, runArg).catch(() => null),
    ]).then(([sa, res]) => {
      if (!alive) return;
      if (sa) setStopa(sa);
      if (res) setResultsMeta(res);
      setGatesLoaded(true);
    });
    return () => { alive = false; };
  }, [connector.paired, connector.key, task, currentRunId, snapshotSignal, gateRefreshTick]);

  const handleChanged = useCallback(() => {
    refreshTasks();
    refreshGates();
  }, [refreshTasks, refreshGates]);

  const resultsCountRef = useRef<number | null>(null);
  const handleResultCountChange = useCallback((count: number) => {
    if (resultsCountRef.current === null) {
      resultsCountRef.current = count;
      return;
    }
    if (resultsCountRef.current !== count) {
      resultsCountRef.current = count;
      refreshGates();
    }
  }, [refreshGates]);

  // Derived unlock state strictly from server data.
  const hasModel = Boolean(stopa?.modelSha256);
  const signoff = stopa?.signoff ?? null;
  const signoffInvalid = Boolean(signoff && signoff.valid === false);
  const modelSigned = Boolean(signoff && signoff.action === "approve" && signoff.valid === true);
  const resultCount = resultsMeta?.versions?.length ?? 0;
  const hasResults = resultCount > 0;

  const waitingQuestionCount = effectiveSnapshot
    ? effectiveSnapshot.questions.length
    : (card?.waitingQuestionCount ?? 0);
  const isWaitingQuestions = Boolean(
    effectiveSnapshot
      ? effectiveSnapshot.questions.length > 0
      : card?.stage === "waiting_answers",
  );
  const isBuilding = Boolean(
    effectiveSnapshot?.busy ||
    effectiveSnapshot?.host?.busy ||
    effectiveSnapshot?.steps?.some((s) => s.running),
  );

  const stageUnlocked = useCallback((s: TaskStage): boolean => {
    switch (s) {
      case "build":
      case "records":
        return true;
      case "review":
        return hasModel;
      case "solve":
        return modelSigned;
      case "calibrate":
      case "deliver":
        return modelSigned && hasResults;
    }
  }, [hasModel, modelSigned, hasResults]);

  const lockInfo = useCallback((s: TaskStage): { reason: string; target: NumberedStage; buttonLabel: string } | null => {
    if (stageUnlocked(s)) return null;
    if (s === "review") {
      return {
        reason: copy(
          "模型文件尚未生成，请先完成建模并回答等待中的问题。",
          "The model file is not built yet. Finish building and answer pending questions first.",
        ),
        target: "build",
        buttonLabel: copy("返回建模", "Go to build"),
      };
    }
    if (s === "solve") {
      if (!hasModel) {
        return {
          reason: copy(
            "模型尚未生成，请先完成建模。",
            "The model is not built yet. Complete the build step first.",
          ),
          target: "build",
          buttonLabel: copy("返回建模", "Go to build"),
        };
      }
      if (signoffInvalid) {
        return {
          reason: copy(
            "模型文件已发生变化，先前的签认已失效，请重新查看并确认模型。",
            "The model file changed, so the previous sign-off is no longer valid. Review and confirm the model again.",
          ),
          target: "review",
          buttonLabel: copy("去重新确认模型", "Re-confirm model"),
        };
      }
      return {
        reason: copy(
          "请先在「查看并确认模型」中签认当前模型，再进入 Abaqus 求解。",
          "Confirm the current model in Review before opening Abaqus solve.",
        ),
        target: "review",
        buttonLabel: copy("去确认模型", "Go to review"),
      };
    }
    // calibrate or deliver
    if (!hasModel) {
      return {
        reason: copy("模型尚未生成，请先完成建模。", "The model is not built yet. Complete the build step first."),
        target: "build",
        buttonLabel: copy("返回建模", "Go to build"),
      };
    }
    if (signoffInvalid) {
      return {
        reason: copy(
          "模型已变化，先前的签认已失效，请重新确认模型后再查看结果与校准。",
          "The model changed and the previous sign-off is invalid. Re-confirm the model first.",
        ),
        target: "review",
        buttonLabel: copy("去重新确认模型", "Re-confirm model"),
      };
    }
    if (!modelSigned) {
      return {
        reason: copy("请先确认模型，再进行求解与校准。", "Confirm the model before solving and calibrating."),
        target: "review",
        buttonLabel: copy("去确认模型", "Go to review"),
      };
    }
    return {
      reason: copy(
        "还没有已导入的求解结果版本，请先在 Abaqus 求解中上传或完成一次求解。",
        "No solve result version is available yet. Complete or upload a solve result first.",
      ),
      target: "solve",
      buttonLabel: copy("去 Abaqus 求解", "Go to solve"),
    };
  }, [stageUnlocked, copy, hasModel, signoffInvalid, modelSigned]);

  // Determine redirect stage when /projects/:task is opened without a stage.
  const defaultStage: NumberedStage | null = useMemo(() => {
    if (!connector.paired) return sawChecking && !connector.checking ? "build" : null;
    if (!gatesLoaded) return null;
    if (isWaitingQuestions || isBuilding) return "build";
    if (hasModel && !modelSigned) return "review";
    if (modelSigned && !hasResults) return "solve";
    if (modelSigned && hasResults) return "calibrate";
    return "build";
  }, [connector.paired, connector.checking, sawChecking, gatesLoaded, isWaitingQuestions, isBuilding, hasModel, modelSigned, hasResults]);

  const activeStage: TaskStage | null = rawStage ? (isValidStage(rawStage) ? rawStage : "build") : null;

  if (!rawStage) {
    if (defaultStage) {
      return <Navigate to={`/projects/${encodeURIComponent(task)}/${defaultStage}`} replace />;
    }
    return (
      <div className="pr-app ftp-page" data-testid="fem-task-page">
        <WorkbenchHeader />
        <main className="ftp-main wb-container">
          <p className="ftp-loading" role="status">{copy("正在读取项目状态…", "Loading project status…")}</p>
        </main>
      </div>
    );
  }

  if (!isValidStage(rawStage)) {
    return <Navigate to={`/projects/${encodeURIComponent(task)}/build`} replace />;
  }

  const stage = activeStage!;
  const projectTitle =
    (card ? resolveCardTitle(card) : undefined) ||
    stopa?.projectName ||
    copy("未命名桥梁", "Untitled bridge");
  const shortId = card?.shortId ?? (task.startsWith("sb-fem-") ? task.slice(7, 13) : undefined);

  const stageLabels: Record<TaskStage, string> = {
    build: copy("建模", "Build"),
    review: copy("查看并确认模型", "Review & Confirm"),
    solve: copy("Abaqus 求解", "Abaqus Solve"),
    calibrate: copy("对比与校准", "Compare & Calibrate"),
    deliver: copy("验收交付", "Verify & Deliver"),
    records: copy("版本与工具", "Versions & Tools"),
  };

  const stepStateOf = (s: NumberedStage): "done" | "current" | "open" | "locked" => {
    if (s === stage) return "current";
    if (!stageUnlocked(s)) return "locked";
    if (s === "build" && hasModel && !isWaitingQuestions && !isBuilding) return "done";
    if (s === "review" && modelSigned) return "done";
    if (s === "solve" && hasResults) return "done";
    return "open";
  };

  const statusLine = !connector.paired
    ? copy("未连接本机助手", "Local helper not paired")
    : !currentRunId
      ? copy("等待本机助手启动任务", "Waiting for local helper to start run")
      : isWaitingQuestions
        ? copy(`待回答 ${waitingQuestionCount} 个问题`, `${waitingQuestionCount} ${waitingQuestionCount === 1 ? "question" : "questions"} to answer`)
        : isBuilding
          ? copy("建模中", "Building model")
          : signoffInvalid
            ? copy("模型已变化，需要重新确认", "Model changed; re-confirmation needed")
            : modelSigned && hasResults
              ? copy("已有求解结果", "Solve results available")
              : modelSigned
                ? copy("模型已确认，待求解", "Model confirmed, ready to solve")
                : hasModel
                  ? copy("模型待确认", "Model awaiting confirmation")
                  : copy("准备中", "Preparing");

  const missingPlugin = Boolean(connector.env && !connector.env.plugin);
  const missingAbaqus = Boolean(connector.env && !connector.env.abaqus);
  const replayReasons: string[] = [];
  if (viewingHistorical) replayReasons.push(copy("当前查看的是历史运行记录", "viewing a historical run"));
  if (missingPlugin) replayReasons.push(copy("本机未检测到建模插件", "modeling plugin is not detected"));
  if (missingAbaqus) replayReasons.push(copy("本机未检测到 Abaqus 求解器", "Abaqus solver is not detected"));
  const effectiveReadOnly = viewingHistorical || missingPlugin;

  const envMissingCount = connector.env
    ? [connector.env.claude === "ready", Boolean(connector.env.plugin), Boolean(connector.env.pymupdf)].filter((ok) => !ok).length
    : 0;
  const envHasFailure = connector.paired && !connector.checking && (Boolean(connector.error) || (connector.env !== null && envMissingCount > 0));
  const showEnvBanner =
    connector.outdated ||
    !connector.paired ||
    envHasFailure;

  const handleOpenInWorkbench = async () => {
    if (!card || importing) return;
    setImporting(true);
    setPageError("");
    try {
      const project = await importCardSheet(card, { paired: connector.paired, key: connector.key }, en);
      bumpStore();
      navigate("/modeling/" + project.id + "?view=model");
    } catch (cause) {
      if (isAuthRejected(cause)) connector.disconnect();
      setPageError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setImporting(false);
    }
  };

  const bridgeId = task.startsWith("sb-") ? task.slice(3) : task;
  const modelNames = extractComponentNames(live?.sheet);
  const sheetUnits = (() => {
    const raw = live?.sheet?.sheet;
    if (raw && typeof raw === "object") {
      const u = (raw as Record<string, unknown>).units;
      if (typeof u === "string" && u.trim()) return u.trim();
    }
    return undefined;
  })();
  const viewerUnits = sheetUnits ?? live?.sheet?.build?.units ?? live?.sheet?.params?._units;
  const openQuestions = stopa?.openQuestions ?? live?.sheet?.openQuestions ?? [];

  const isLocked = !stageUnlocked(stage);
  const isPeeked = Boolean(peekedStages[stage]);
  const currentLock = isLocked ? lockInfo(stage) : null;
  const canShowStageContent = !isLocked || isPeeked;

  // Next-step bar calculation.
  const nextBar = (() => {
    if (stage === "records") {
      return {
        label: copy("返回项目", "Back to project"),
        to: `/projects/${encodeURIComponent(task)}/${defaultStage ?? "build"}`,
        disabled: false,
        hint: copy("查看当前项目的步骤进度。", "Return to the active step for this project."),
      };
    }
    const idx = NUMBERED_STAGES.indexOf(stage);
    if (idx < 0 || idx >= NUMBERED_STAGES.length - 1) {
      return {
        label: copy("查看版本与工具", "View versions & tools"),
        to: `/projects/${encodeURIComponent(task)}/records`,
        disabled: false,
        hint: copy("已完成主要步骤，可在版本与工具中归档或回溯。", "Main steps complete. Inspect versions or tools anytime."),
      };
    }
    const nextStage = NUMBERED_STAGES[idx + 1];
    const nextUnlocked = stageUnlocked(nextStage);
    const nextLock = lockInfo(nextStage);
    const labelMap: Record<NumberedStage, string> = {
      build: copy("前往建模", "Go to build"),
      review: copy("查看并确认模型", "Review model"),
      solve: copy("进入 Abaqus 求解", "Go to Abaqus solve"),
      calibrate: copy("进入对比与校准", "Go to calibrate"),
      deliver: copy("进入验收交付", "Go to delivery"),
    };
    return {
      label: labelMap[nextStage],
      to: `/projects/${encodeURIComponent(task)}/${nextStage}`,
      disabled: !nextUnlocked,
      hint: nextUnlocked
        ? copy(`下一步：${stageLabels[nextStage]}`, `Next: ${stageLabels[nextStage]}`)
        : nextLock?.reason ?? "",
    };
  })();

  const handleContinueFromRound = (id: string) => {
    navigate(`/projects/${encodeURIComponent(task)}/calibrate`, {
      state: { proposalBase: { id, at: Date.now() }, calTab: "calibrate" as CalTab },
    });
  };

  return (
    <div className="pr-app ftp-page" data-testid="fem-task-page" data-stage={stage}>
      <WorkbenchHeader />
      <main className="ftp-main wb-container">
        <div className="ftp-top">
          <div className="ftp-title-group">
            <Link to="/projects" className="ftp-back-link">
              <ArrowLeft size={14} aria-hidden="true" />
              {copy("全部项目", "All projects")}
            </Link>
            <div className="ftp-heading-row">
              <h1 className="ftp-title">
                {projectTitle}
                {shortId && <small className="ftp-short-id">#{shortId}</small>}
              </h1>
              <Link
                to={`/projects/${encodeURIComponent(task)}/records`}
                className={"ftp-records-link" + (stage === "records" ? " is-active" : "")}
                aria-current={stage === "records" ? "page" : undefined}
                data-testid="task-records-link"
              >
                <FolderClock size={14} aria-hidden="true" />
                {copy("版本与工具", "Versions & Tools")}
              </Link>
            </div>
            <p className="ftp-status-line" role="status">{statusLine}</p>
          </div>
        </div>

        <nav className="ftp-stepper" aria-label={copy("项目步骤", "Project steps")}>
          <ol>
            {NUMBERED_STAGES.map((s, idx) => {
              const state = stepStateOf(s);
              return (
                <li key={s}>
                  <Link
                    to={`/projects/${encodeURIComponent(task)}/${s}`}
                    className={`ftp-step is-${state}`}
                    aria-current={s === stage ? "step" : undefined}
                    data-testid={`task-step-${s}`}
                    data-state={state}
                  >
                    <span className="ftp-step-num" aria-hidden="true">
                      {state === "done" ? (
                        <Check size={13} />
                      ) : state === "locked" ? (
                        <Lock size={12} />
                      ) : (
                        idx + 1
                      )}
                    </span>
                    <span className="ftp-step-label">{stageLabels[s]}</span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </nav>

        {showEnvBanner && (
          <section className="pr-pair-banner ftp-env-banner" aria-label={t("本机助手配对")}>
            {connector.outdated ? (
              <p role="alert" className="pr-ai-error">
                {t("本机连接器版本过旧，请重新下载安装后再试。")}
              </p>
            ) : !connector.paired ? (
              <>
                <div className="pr-env-bar">
                  <span className="pr-env-bar-text">
                    {copy("本机助手未配对 · 配对后可查看模型、进度与执行操作", "Local helper not paired · pair to view model, progress, and run actions")}
                  </span>
                  <div className="pr-env-bar-actions">
                    <button
                      type="button"
                      className="pr-env-bar-toggle"
                      aria-expanded={showEnvDetails}
                      onClick={() => setShowEnvDetails((v) => !v)}
                    >
                      {showEnvDetails ? t("收起") : t("详情")}
                      {showEnvDetails ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                    </button>
                    <button
                      type="button"
                      className="fem-env-btn fem-env-btn-primary pr-env-bar-btn"
                      disabled={connector.checking}
                      onClick={() => void connector.pair()}
                    >
                      <Link2 size={14} aria-hidden="true" />
                      {t("配对")}
                    </button>
                  </div>
                </div>
                {connector.error && <p className="pr-ai-error" role="alert">{connector.error}</p>}
                {showEnvDetails && (
                  <div className="pr-env-bar-details">
                    <FemEnvCard
                      env={connector.env}
                      connected={connector.connected}
                      paired={connector.paired}
                      busy={connector.checking}
                      onPair={() => void connector.pair()}
                      onRetry={() => void connector.retry()}
                    />
                  </div>
                )}
              </>
            ) : envHasFailure ? (
              <>
                <div className="pr-env-bar is-warn" role="status">
                  <span className="pr-env-bar-text">
                    {connector.error
                      ? `${t("本机环境检查暂时失败")}（${connector.error}）`
                      : formatMessage("本机环境还差 {0} 项", envMissingCount)}
                  </span>
                  <div className="pr-env-bar-actions">
                    <button
                      type="button"
                      className="pr-env-bar-toggle"
                      aria-expanded={showEnvDetails}
                      onClick={() => setShowEnvDetails((v) => !v)}
                    >
                      {showEnvDetails ? t("收起") : t("详情")}
                      {showEnvDetails ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                    </button>
                    <button
                      type="button"
                      className="fem-env-btn pr-env-bar-btn"
                      disabled={connector.checking}
                      onClick={() => void connector.retry()}
                    >
                      <RefreshCw size={14} aria-hidden="true" />
                      {t("重新检查")}
                    </button>
                  </div>
                </div>
                {showEnvDetails && (
                  <div className="pr-env-bar-details">
                    <FemEnvCard
                      env={connector.env}
                      connected={connector.connected}
                      paired={connector.paired}
                      busy={connector.checking}
                      onPair={() => void connector.pair()}
                      onRetry={() => void connector.retry()}
                    />
                  </div>
                )}
              </>
            ) : null}
          </section>
        )}

        {pageError && (
          <p className="pr-error" role="alert">{pageError}</p>
        )}

        <div className="ftp-content">
          {!connector.paired || !connector.key ? (
            <section className="ftp-empty-panel">
              <h2>{copy("需要连接本机助手", "Connect local helper")}</h2>
              <p>{copy("配对本机助手后，可以查看任务进度、三维模型、求解结果和校准记录。", "Pair the local helper to view task progress, 3D model, solve results, and calibration records.")}</p>
              <button
                type="button"
                className="pr-primary"
                disabled={connector.checking}
                onClick={() => void connector.pair()}
              >
                <Link2 size={15} aria-hidden="true" />
                {t("配对")}
              </button>
            </section>
          ) : isLocked && !isPeeked && currentLock ? (
            <section className="ftp-lock-panel" data-testid="task-lock-panel">
              <div className="ftp-lock-icon" aria-hidden="true">
                <Lock size={20} />
              </div>
              <div className="ftp-lock-body">
                <h2>{copy(`${stageLabels[stage]}尚未解锁`, `${stageLabels[stage]} is locked`)}</h2>
                <p>{currentLock.reason}</p>
                <div className="ftp-lock-actions">
                  <Link
                    to={`/projects/${encodeURIComponent(task)}/${currentLock.target}`}
                    className="pr-primary ftp-btn-link"
                  >
                    {currentLock.buttonLabel}
                  </Link>
                  <button
                    type="button"
                    className="ftp-peek-btn"
                    data-testid="task-peek"
                    onClick={() => setPeekedStages((prev) => ({ ...prev, [stage]: true }))}
                  >
                    {copy("只查看，不解锁", "View without unlocking")}
                  </button>
                </div>
              </div>
            </section>
          ) : canShowStageContent ? (
            <>
              {isLocked && isPeeked && currentLock && (
                <p className="fp-notice is-warn ftp-peek-banner" role="status">
                  {copy("当前以只查看模式打开，步骤尚未解锁：", "Viewing without unlocking — ")}
                  {currentLock.reason}
                </p>
              )}

              {stage === "build" && (
                <div className="ftp-stage-build">
                  {hasModel && !isWaitingQuestions && !isBuilding && (
                    <p className="ftp-ready-line" role="status" data-testid="task-model-ready-banner">
                      <CheckCircle2 size={16} aria-hidden="true" />
                      <span>
                        {modelSigned
                          ? copy("模型已建好，也已确认。", "The model is built and confirmed.")
                          : copy(
                            "模型已建好，没有等待回答的问题。请点击下方按钮查看并确认模型。",
                            "Model is ready with no pending questions. Use the button below to review and confirm it.",
                          )}
                      </span>
                    </p>
                  )}

                  {card?.femTask?.started === false && !effectiveSnapshot?.runId ? (
                    <p className="ftp-notice-box">{t("任务已创建，等待本机 Claude Code 开始。")}</p>
                  ) : (
                    <FemProgress
                      snapshot={effectiveSnapshot}
                      offline={live?.offline || !connector.key}
                      taskName={task}
                      connectorKey={connector.key}
                      inputFiles={live?.sheet?.drawings}
                      title={copy("建模进度", "Modeling progress")}
                      emptyText={t("任务已创建，等待本机 Claude Code 开始。")}
                      readOnly={effectiveReadOnly}
                      replayReasons={replayReasons}
                      noAbaqus={missingAbaqus && !viewingHistorical}
                      activeRunId={activeRunId}
                      selectedRunId={viewedRunId ?? activeRunId}
                      onSelectRun={(id) => {
                        if (id === activeRunId) { setViewedRunId(null); setViewedSnapshot(null); }
                        else setViewedRunId(id);
                      }}
                      onRefresh={handleChanged}
                      onKillHost={async () => {
                        await fem.stop(connector.key, task);
                        handleChanged();
                      }}
                      onAnswer={async (id, answers) => {
                        await fem.review(connector.key, { name: task, runId: id, answers });
                        handleChanged();
                      }}
                    />
                  )}
                </div>
              )}

              {stage === "review" && (
                <div className="ftp-stage-review">
                  {currentRunId ? (
                    <div className="ftp-viewer-frame">
                      <FemModelViewer
                        taskName={task}
                        connectorKey={connector.key}
                        runId={currentRunId}
                        modelSha256={stopa?.modelSha256}
                        names={modelNames}
                        units={viewerUnits}
                      />
                    </div>
                  ) : (
                    <p className="ftp-notice-box">{copy("暂无可展示的模型文件。", "No model file available to display yet.")}</p>
                  )}

                  {openQuestions.length > 0 && (
                    <section className="ftp-open-questions" aria-label={copy("待确认问题与假设", "Open questions")}>
                      <div className="ftp-open-q-head">
                        <h3>{copy(`待确认问题（${openQuestions.length}）`, `Open questions (${openQuestions.length})`)}</h3>
                        <Link to={`/projects/${encodeURIComponent(task)}/build`} className="ftp-quiet-link">
                          {copy("前往建模页回答", "Answer in build step")}
                        </Link>
                      </div>
                      <ul>
                        {openQuestions.map((q) => (
                          <li key={q.id}>
                            <span className="ftp-open-q-id">{q.id}</span>
                            <span>{q.text}</span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {currentRunId && (
                    <FemStopA
                      taskName={task}
                      connectorKey={connector.key}
                      runId={currentRunId}
                      readOnly={effectiveReadOnly}
                      onChanged={handleChanged}
                    />
                  )}

                  {card && Boolean(live?.sheet?.sheet) && (
                    <div className="ftp-workbench-row">
                      <button
                        type="button"
                        className="ftp-quiet-link"
                        disabled={importing || isRunPausedOrPausing(effectiveSnapshot?.state)}
                        onClick={() => void handleOpenInWorkbench()}
                      >
                        {importing ? t("正在导入…") : copy("在参数工作台中打开", "Open in parametric workbench")}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {stage === "solve" && (
                <div className="ftp-stage-solve">
                  <ResultsWorkspace
                    bridgeId={bridgeId}
                    taskName={task}
                    compactEmpty
                    onResultCountChange={handleResultCountChange}
                  />
                </div>
              )}

              {stage === "calibrate" && currentRunId && (
                <div className="ftp-stage-calibrate">
                  <div className="ftp-subtabs" role="tablist" aria-label={copy("对比与校准面板", "Calibration panels")}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={calTab === "stopb"}
                      className={"ftp-subtab" + (calTab === "stopb" ? " is-active" : "")}
                      onClick={() => setCalTab("stopb")}
                    >
                      {copy("校准准备与授权", "Plan & Authorization")}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={calTab === "calibrate"}
                      className={"ftp-subtab" + (calTab === "calibrate" ? " is-active" : "")}
                      onClick={() => setCalTab("calibrate")}
                    >
                      {copy("参数校准", "Calibration")}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={calTab === "sensitivity"}
                      className={"ftp-subtab" + (calTab === "sensitivity" ? " is-active" : "")}
                      onClick={() => setCalTab("sensitivity")}
                    >
                      {copy("灵敏度分析", "Sensitivity")}
                    </button>
                  </div>

                  {calTab === "stopb" && (
                    <FemStopB
                      taskName={task}
                      connectorKey={connector.key}
                      runId={currentRunId}
                      readOnly={effectiveReadOnly}
                      onChanged={handleChanged}
                    />
                  )}
                  {calTab === "calibrate" && (
                    <FemCalibration
                      requestedBase={proposalBase}
                      taskName={task}
                      connectorKey={connector.key}
                      runId={currentRunId}
                      readOnly={effectiveReadOnly}
                      onChanged={handleChanged}
                    />
                  )}
                  {calTab === "sensitivity" && (
                    <FemSensitivity
                      taskName={task}
                      connectorKey={connector.key}
                      runId={currentRunId}
                      readOnly={effectiveReadOnly}
                      onChanged={handleChanged}
                    />
                  )}
                </div>
              )}

              {stage === "deliver" && currentRunId && (
                <div className="ftp-stage-deliver">
                  <div className="ftp-subtabs" role="tablist" aria-label={copy("验收交付面板", "Delivery panels")}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={deliverTab === "credibility"}
                      className={"ftp-subtab" + (deliverTab === "credibility" ? " is-active" : "")}
                      onClick={() => setDeliverTab("credibility")}
                    >
                      {copy("可信度检查", "Credibility")}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={deliverTab === "stopc"}
                      className={"ftp-subtab" + (deliverTab === "stopc" ? " is-active" : "")}
                      onClick={() => setDeliverTab("stopc")}
                    >
                      {copy("验收签认", "Sign-off")}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={deliverTab === "translate"}
                      className={"ftp-subtab" + (deliverTab === "translate" ? " is-active" : "")}
                      onClick={() => setDeliverTab("translate")}
                    >
                      {copy("英文副本", "Translated Copy")}
                    </button>
                  </div>

                  {deliverTab === "credibility" && (
                    <FemCredibility
                      taskName={task}
                      connectorKey={connector.key}
                      runId={currentRunId}
                      readOnly={effectiveReadOnly}
                      onChanged={handleChanged}
                    />
                  )}
                  {deliverTab === "stopc" && (
                    <FemStopC
                      taskName={task}
                      connectorKey={connector.key}
                      runId={currentRunId}
                      readOnly={effectiveReadOnly}
                      onChanged={handleChanged}
                    />
                  )}
                  {deliverTab === "translate" && (
                    <FemTranslateCopy
                      taskName={task}
                      connectorKey={connector.key}
                      runId={currentRunId}
                      runState={effectiveSnapshot?.state}
                      readOnly={effectiveReadOnly}
                    />
                  )}
                </div>
              )}

              {stage === "records" && currentRunId && (
                <div className="ftp-stage-records">
                  <FemVersions
                    taskName={task}
                    connectorKey={connector.key}
                    runId={currentRunId}
                    offline={Boolean(live?.offline)}
                    onChanged={handleChanged}
                    onContinueFromRound={handleContinueFromRound}
                  />
                  <FemExtensions
                    key={JSON.stringify([task, currentRunId, connector.key])}
                    projectName={projectTitle}
                    taskName={task}
                    connectorKey={connector.key}
                    runId={currentRunId}
                    readOnly={effectiveReadOnly}
                  />
                </div>
              )}
            </>
          ) : null}
        </div>

        <footer className="ftp-next-bar" data-testid="task-next">
          <p className="ftp-next-hint">{nextBar.hint}</p>
          {nextBar.disabled ? (
            <button type="button" className="pr-primary ftp-next-btn" disabled>
              {nextBar.label}
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          ) : (
            <Link to={nextBar.to} className="pr-primary ftp-next-btn ftp-btn-link">
              {nextBar.label}
              <ArrowRight size={15} aria-hidden="true" />
            </Link>
          )}
        </footer>
      </main>
    </div>
  );
}
