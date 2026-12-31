import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { CheckCircle2, ChevronDown, ChevronUp, FileUp, Link2, Plus, RefreshCw, X } from "lucide-react";
import { z } from "zod";
import WorkbenchHeader from "../design/WorkbenchHeader";
import { useLanguage } from "../design/Language";
import { sessionKey, sessionSchema } from "../modeling/engine";
import { femSheetToProject } from "../modeling/femSheet";
import { fem, type FemSheetData } from "../setup/connector";
import AiPlanning from "./AiPlanning";
import type { ReviewedDraft } from "./DraftReview";
import FemEnvCard from "./FemEnvCard";
import FemProgress, { parseFemSnapshot, type FemProgressSnapshot } from "./FemProgress";
import { isRunPausedOrPausing } from "./femControl";
import { intakeSchema } from "./intake";
import ProjectCardView from "./ProjectCardView";
import { mergeProjectCards, resolveCardTitle, type ProjectCard, type WorkbenchProgress } from "./projectCards";
import {
  createProject,
  deleteProjectGroup,
  readDismissedFemTasks,
  readFemImports,
  readFemTaskLinks,
  readProjects,
  sampleProjectInput,
  saveFemTaskLink,
  setProjectGroupArchived,
  type FemTaskLink,
  type Project,
} from "./store";
import { isAuthRejected, useFemHub } from "./useFemHub";
import "./projects.css";

function savedValue(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
}

function projectProgress(project: Project): WorkbenchProgress | null {
  try {
    const session = sessionSchema.parse(savedValue(sessionKey(project.id)));
    if (session.bridgeId !== project.id) return null;
    return { count: session.components.length, updatedAt: session.history[0]?.time };
  } catch {
    return null;
  }
}

export default function Projects() {
  const { locale, formatMessage, t } = useLanguage();
  const en = locale === "en";
  const copy = (zh: string, english: string) => en ? english : zh;
  const titleOf = (card: ProjectCard) => card.shortId ? copy("未命名桥梁", "Untitled bridge") : card.title;
  const drawer = useRef<HTMLElement>(null);
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [goal, setGoal] = useState<"model" | "calibrate">("model");
  const [showNew, setShowNew] = useState(false);
  const [showEnvDetails, setShowEnvDetails] = useState(false);
  const [showCompleted, setShowCompleted] = useState(true);
  const [activeTaskName, setActiveTaskName] = useState<string | null>(null);
  const [viewedRunId, setViewedRunId] = useState<string | null>(null);
  const [viewedSnapshot, setViewedSnapshot] = useState<FemProgressSnapshot | null>(null);
  const [storeVersion, setStoreVersion] = useState(0);
  const [sampleRequest, setSampleRequest] = useState(0);
  const [params, setParams] = useSearchParams();
  const sampleHandled = useRef(false);

  const bumpStore = useCallback(() => setStoreVersion((v) => v + 1), []);

  // Re-read localStorage whenever storage changes or we mutate projects/tasks.
  const stored = useMemo(
    () => ({
      projects: readProjects(),
      femImports: readFemImports(),
      trackedTasks: readFemTaskLinks(),
      dismissed: readDismissedFemTasks(),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storeVersion],
  );

  // Determine which task names are in-progress (not archived) so live polling only targets visible in-progress cards.
  const visibleTaskNames = useMemo(() => {
    const preliminary = mergeProjectCards({
      projects: stored.projects,
      femTasks: [],
      femImports: stored.femImports,
      trackedTasks: stored.trackedTasks,
      paired: false,
    });
    const archivedIds = new Set(preliminary.completed.map((c) => c.taskName).filter((x): x is string => Boolean(x)));
    const names = preliminary.inProgress
      .map((c) => c.taskName)
      .filter((x): x is string => Boolean(x));
    return names.filter((n) => !archivedIds.has(n));
  }, [stored]);

  // Include connector discoveries and any task the user explicitly opens.
  const [discoveredTaskNames, setDiscoveredTaskNames] = useState<string[]>([]);
  const pollTargets = useMemo(
    () => [...new Set([...visibleTaskNames, ...discoveredTaskNames, ...(activeTaskName ? [activeTaskName] : [])])],
    [visibleTaskNames, discoveredTaskNames, activeTaskName],
  );

  const { connector, tasks, liveByTask, refreshTasks } = useFemHub(pollTargets);

  const visibleConnectorTasks = useMemo(
    () => tasks.filter((t) => !stored.dismissed.has(t.name.slice(3))),
    [tasks, stored.dismissed],
  );

  const merged = useMemo(
    () =>
      mergeProjectCards({
        projects: stored.projects,
        femTasks: visibleConnectorTasks,
        femImports: stored.femImports,
        trackedTasks: stored.trackedTasks,
        paired: connector.paired,
        liveByTask,
        workbenchOf: projectProgress,
      }),
    [stored, visibleConnectorTasks, connector.paired, liveByTask],
  );

  useEffect(() => {
    if (!connector.paired) {
      setDiscoveredTaskNames([]);
      return;
    }
    const next = merged.inProgress.map((c) => c.taskName).filter((x): x is string => Boolean(x));
    setDiscoveredTaskNames((prev) => {
      const same = prev.length === next.length && prev.every((v, i) => v === next[i]);
      return same ? prev : next;
    });
  }, [connector.paired, merged.inProgress]);

  // /projects?sample=9 loads the nine-part example once inside the expanded New Project panel.
  useEffect(() => {
    if (params.get("sample") !== "9" || sampleHandled.current) return;
    sampleHandled.current = true;
    setShowNew(true);
    setSampleRequest((n) => n + 1);
    const next = new URLSearchParams(params);
    next.delete("sample");
    setParams(next, { replace: true });
  }, [params, setParams]);

  const add = (raw: unknown, source: string, assembly = false, questions?: string[], reviewed?: ReviewedDraft) => {
    try {
      const p = createProject(raw, name || "结构分析项目", source, questions, reviewed?.intake, reviewed?.answers, { goal });
      bumpStore();
      navigate("/modeling/" + p.id + (assembly ? "/assembly" : reviewed ? "?view=model" : ""));
    } catch (e) {
      if (reviewed) throw e;
      setError(
        e instanceof Error && e.name === "ZodError"
          ? "参数文件不符合模板。请核对构件编号、坐标、尺寸与材料参数，或下载参数模板后填写。"
          : e instanceof Error && e.message.includes("0–6")
            ? "构件编号不能重复，请按参数模板填写构件信息。"
            : e instanceof Error
              ? e.message
              : "无法创建项目",
      );
    }
  };

  const upload = async (file: File) => {
    setBusy(true);
    setError("");
    try {
      if (file.size > 5_000_000) throw new Error("参数文件请小于 5 MB。");
      if (!file.name.toLowerCase().endsWith(".json"))
        throw new Error("此处仅支持完整构件 JSON。请在新建项目面板中导入图纸、说明或构件表。");
      const raw = JSON.parse(await file.text());
      if (raw?.schema === "smartbridge-model-v1") {
        const metadata = z
          .object({
            name: z.string().max(100),
            reviewItems: z.array(z.string().max(1000)).max(1100),
            reviewAnswers: z.array(z.string().max(500)).max(1100).optional(),
            intake: intakeSchema.optional(),
          })
          .parse(raw);
        const p = createProject(
          raw,
          name.trim() || metadata.name,
          file.name,
          metadata.reviewItems,
          metadata.intake,
          metadata.reviewAnswers,
          { goal },
        );
        bumpStore();
        navigate("/modeling/" + p.id + "?view=model");
      } else {
        add(raw, file.name);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "文件读取失败");
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(sampleProjectInput(), null, 2)], { type: "application/json" }),
    );
    a.download = "smartbridge-components-template.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const handleFemTaskStarted = (record: FemTaskLink) => {
    setName("");
    setShowNew(false);
    setActiveTaskName(record.task);
    bumpStore();
    refreshTasks();
  };

  const importCardSheet = async (card: ProjectCard) => {
    if (!card.taskProjectId || !card.taskName) return;
    setImportingKey(card.key);
    setError("");
    try {
      let data: FemSheetData | undefined = card.live?.sheet;
      if (!data?.sheet) {
        if (!connector.paired || !connector.key) {
          throw new Error(en ? "Connect the local helper first." : "请先连接并配对本机助手。");
        }
        data = await fem.sheet(connector.key, card.taskName);
      }
      if (!data?.sheet) {
        throw new Error(en ? "Model sheet is not ready yet." : "模型信息表尚未生成，请稍后再试。");
      }
      const input = "openQuestions" in data
        ? data
        : {
            ...data,
            openQuestions: card.live?.snapshot?.questions.map(({ id, text }) => ({ id, text: text.slice(0, 900) })),
          };
      const project = femSheetToProject(input, {
        name: resolveCardTitle(card, data),
        id: card.taskProjectId,
        lang: en ? "en" : "zh",
        goal: card.goal,
      });
      bumpStore();
      navigate("/modeling/" + project.id + "?view=model");
    } catch (cause) {
      if (isAuthRejected(cause)) connector.disconnect();
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setImportingKey(null);
    }
  };

  const handleArchive = (card: ProjectCard, archived: boolean) => {
    // Tasks discovered on another browser have no local row to archive yet.
    if (archived && !card.currentProject && !card.trackedLink && card.taskProjectId && card.femTask) {
      saveFemTaskLink({
        projectId: card.taskProjectId, task: card.femTask.name, name: card.femTask.title ?? "",
        goal: card.goal, started: card.createdAt, archived: true,
      });
    } else {
      setProjectGroupArchived(card.projectIds, card.taskProjectId, archived);
    }
    if (archived && activeTaskName && activeTaskName === card.taskName) setActiveTaskName(null);
    bumpStore();
  };

  const handleDelete = (card: ProjectCard) => {
    const title = titleOf(card) + (card.shortId ? " #" + card.shortId : "");
    const msg = en
      ? `Delete "${title}" from this browser?${card.previousProjects.length ? ` This also removes ${card.previousProjects.length} previous version(s).` : ""}`
      : `确定从当前浏览器删除「${title}」吗？${card.previousProjects.length ? `这会同时删除其中的 ${card.previousProjects.length} 个历史版本。` : ""}`;
    if (!window.confirm(msg)) return;
    if (card.taskName && connector.paired && connector.key && !card.currentProject) {
      void fem.stop(connector.key, card.taskName).catch(() => {});
    }
    deleteProjectGroup(card.projectIds, card.taskProjectId);
    if (activeTaskName && activeTaskName === card.taskName) setActiveTaskName(null);
    bumpStore();
    refreshTasks();
  };

  const activeCard = activeTaskName
    ? [...merged.inProgress, ...merged.completed].find((c) => c.taskName === activeTaskName)
    : undefined;
  const activeRunId = activeCard?.live?.snapshot?.runId ?? activeCard?.femTask?.runId ?? null;
  const viewingHistorical = Boolean(viewedRunId && activeRunId && viewedRunId !== activeRunId);

  useEffect(() => {
    setViewedRunId(null);
    setViewedSnapshot(null);
  }, [activeTaskName]);

  useEffect(() => {
    if (!activeTaskName || !viewingHistorical || !connector.paired || !connector.key) {
      setViewedSnapshot(null);
      return;
    }
    let live = true;
    const load = () => {
      fem.progress(connector.key, activeTaskName, viewedRunId!)
        .then((raw) => { if (live) setViewedSnapshot(parseFemSnapshot(raw)); })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 4000);
    return () => { live = false; clearInterval(timer); };
  }, [activeTaskName, viewingHistorical, viewedRunId, connector.paired, connector.key]);

  const hasOfflinePluginCard = merged.inProgress.some((c) => c.taskProjectId && !connector.paired);
  const envMissingCount = connector.env
    ? [connector.env.claude === "ready", Boolean(connector.env.plugin), Boolean(connector.env.pymupdf)].filter((ok) => !ok).length
    : 0;
  const envReady = connector.paired && Boolean(connector.env) && envMissingCount === 0 && !connector.error;
  const envHasFailure = connector.paired && !connector.checking && (Boolean(connector.error) || (connector.env !== null && envMissingCount > 0));
  const showEnvBar =
    connector.outdated ||
    (connector.connected && !connector.paired) ||
    (connector.paired && (connector.checking || envHasFailure || envReady));

  const renderCard = (card: ProjectCard) => (
    <ProjectCardView
      key={card.key}
      card={card}
      title={titleOf(card)}
      active={activeTaskName === card.taskName}
      importing={importingKey === card.key}
      paired={connector.paired}
      noAbaqus={Boolean(connector.env && !connector.env.abaqus)}
      onProgress={(questions) => {
        if (!card.taskName) return;
        setActiveTaskName(card.taskName);
        requestAnimationFrame(() => {
          const field = questions && drawer.current?.querySelector<HTMLElement>("form :is(select,textarea,input):enabled");
          (field || drawer.current)?.focus({ preventScroll: true });
          (field || drawer.current)?.scrollIntoView({ block: field ? "center" : "start" });
        });
      }}
      onImport={() => void importCardSheet(card)}
      onArchive={() => handleArchive(card, !card.archived)}
      onDelete={() => handleDelete(card)}
    />
  );

  return (
    <div className="pr-app">
      <WorkbenchHeader />
      <main className="pr-main wb-container">
        <div className="pr-top-bar">
          <div className="pr-page-heading">
            <h1>
              {t("进行中")} <span className="pr-count">{merged.inProgress.length}</span>
            </h1>
            <p>
              {en
                ? "Every modeling project appears here as soon as you start it."
                : "新建或启动后，项目会立刻出现在这里，方便随时查看进度和打开工作台。"}
            </p>
          </div>
          <button
            type="button"
            className="pr-primary pr-new-btn"
            aria-expanded={showNew}
            onClick={() => setShowNew((v) => !v)}
          >
            {showNew ? <X size={18} /> : <Plus size={18} />}
            {showNew ? t("收起") : t("新建项目")}
          </button>
        </div>

        {showEnvBar && (
          <section className="pr-pair-banner" aria-label={t("本机助手配对")}>
            {connector.outdated ? (
              <p role="alert" className="pr-ai-error">
                {t("本机连接器版本过旧，请重新下载安装后再试。")}
              </p>
            ) : !connector.paired ? (
              <>
                <div className="pr-env-bar">
                  <span className="pr-env-bar-text">
                    {t("本机助手未配对 · 配对后可查看读图进度")}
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
            ) : connector.checking && !connector.env ? (
              <p className="pr-env-status" role="status">
                {t("本机助手检查中…")}
              </p>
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
            ) : envReady ? (
              <p className="pr-env-status is-ready" role="status">
                <CheckCircle2 size={14} aria-hidden="true" />
                {t("本机助手已连接")}
              </p>
            ) : null}
          </section>
        )}

        {!connector.connected && hasOfflinePluginCard && (
          <p className="pr-offline-banner" role="status">
            {t("连接本机助手后可查看进度")}
          </p>
        )}

        {showNew && (
          <div className="pr-new-panel">
            <AiPlanning
              goal={goal}
              onGoal={setGoal}
              name={name}
              onName={setName}
              sampleRequest={sampleRequest}
              externalConnector={connector}
              onFemTaskStarted={handleFemTaskStarted}
              onCreate={(reviewed) => add(reviewed.input, reviewed.source, false, reviewed.questions, reviewed)}
            />
          </div>
        )}

        {error && (
          <p className="pr-error" role="alert">
            {t(error)}
          </p>
        )}

        {activeCard && activeCard.taskName && (
          <section key={activeCard.taskName} ref={drawer} tabIndex={-1} className="pr-active-drawer" aria-label={t("本机读图进度")}>
            <div className="pr-active-drawer-head">
              <strong>{titleOf(activeCard)}{activeCard.shortId && <small> #{activeCard.shortId}</small>}</strong>
              <button type="button" className="pr-icon-btn" aria-label={t("收起")} onClick={() => setActiveTaskName(null)}>
                <X size={16} />
              </button>
            </div>
            {!connector.paired || !connector.key ? (
              <p className="pr-file-note">{t("连接本机助手后可查看进度")}</p>
            ) : activeCard.femTask?.started === false ? (
              <p className="pr-file-note">{t("任务已创建，等待本机 Claude Code 开始。")}</p>
            ) : (
              <>
                {(() => {
                  const missingPlugin = Boolean(connector.env && !connector.env.plugin);
                  const missingAbaqus = Boolean(connector.env && !connector.env.abaqus);
                  const replayReasons: string[] = [];
                  if (viewingHistorical) replayReasons.push(copy("当前查看的是历史运行记录", "viewing a historical run"));
                  if (missingPlugin) replayReasons.push(copy("本机未检测到建模插件", "modeling plugin is not detected"));
                  if (missingAbaqus) replayReasons.push(copy("本机未检测到 Abaqus 求解器", "Abaqus solver is not detected"));
                  const effectiveReadOnly = viewingHistorical || missingPlugin;
                  return (
                <FemProgress
                  snapshot={viewingHistorical ? (viewedSnapshot ?? undefined) : activeCard.live?.snapshot}
                  offline={activeCard.live?.offline || !connector.key}
                  taskName={activeCard.taskName}
                  projectName={activeCard.title}
                  connectorKey={connector.key}
                  inputFiles={activeCard.live?.sheet?.drawings}
                  title={t("本机读图进度")}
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
                  onRefresh={refreshTasks}
                  onKillHost={async () => {
                    await fem.stop(connector.key, activeCard.taskName!);
                    refreshTasks();
                  }}
                  onAnswer={async (id, answers) => {
                    await fem.review(connector.key, { name: activeCard.taskName!, runId: id, answers });
                    refreshTasks();
                  }}
                />
                  );
                })()}
                {activeCard.stage === "model_ready" && (
                  <div className="pr-fem-actions">
                    <p>{t("模型信息表已生成")}</p>
                    <button
                      type="button"
                      className="pr-primary"
                      disabled={importingKey === activeCard.key || isRunPausedOrPausing(activeCard.live?.snapshot?.state)}
                      onClick={() => void importCardSheet(activeCard)}
                    >
                      {importingKey === activeCard.key ? t("正在导入…") : copy("导入并打开", "Import and open")}
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        )}

        <section className="pr-projects pr-projects-top" aria-label={t("进行中")}>
          {merged.inProgress.length ? (
            <div className="pr-project-grid">{merged.inProgress.map(renderCard)}</div>
          ) : (
            <div className="pr-empty">
              <p>{en ? "No projects in progress yet." : "目前没有进行中的项目。"}</p>
              <span>
                {en
                  ? 'Click "New project" above to upload drawings, check a schedule, or start the 9-part example.'
                  : "点击右上角「新建项目」，上传图纸、核对构件表或试用九构件示例。"}
              </span>
            </div>
          )}
        </section>

        {merged.completed.length > 0 && (
          <section className="pr-projects pr-completed" aria-labelledby="pr-completed-title">
            <button
              type="button"
              className="pr-section-toggle"
              aria-expanded={showCompleted}
              onClick={() => setShowCompleted((v) => !v)}
            >
              <CheckCircle2 size={18} />
              <span id="pr-completed-title">{t("已完成")}</span>
              <span className="pr-count">{merged.completed.length}</span>
            </button>
            {showCompleted && <div className="pr-project-grid">{merged.completed.map(renderCard)}</div>}
          </section>
        )}

        <div className="pr-side">
          <section className="pr-open pr-open-bar" aria-labelledby="pr-import-title">
            <div className="pr-card-heading">
              <FileUp size={18} />
              <h2 id="pr-import-title">{en ? "Open exported JSON" : "打开已导出 JSON"}</h2>
            </div>
            <label
              className={"pr-upload pr-dropzone" + (dragging ? " is-dragging" : "")}
              onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                const file = event.dataTransfer.files[0];
                if (file && !busy) void upload(file);
              }}
            >
              <strong>{busy ? t("正在读取文件…") : t("导入参数文件")}</strong>
              <small>{en ? "Drop or browse · JSON ≤ 5 MB" : "拖入或点击选择 · JSON ≤ 5 MB"}</small>
              <input
                type="file"
                aria-label={t("导入建模参数文件")}
                accept=".json,application/json"
                disabled={busy}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void upload(f);
                }}
              />
            </label>
            <button onClick={download} className="pr-template">{t("下载参数模板")}</button>
          </section>
        </div>

        <p className="pr-storage-note">
          {en
            ? "Models and records are saved in this browser. Export the ones you want to keep."
            : "模型与记录保存在当前浏览器，需要保留的请及时导出。"}
        </p>
      </main>
    </div>
  );
}
