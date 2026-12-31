import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { CheckCircle2, ChevronDown, ChevronUp, FileUp, Link2, Plus, RefreshCw, X } from "lucide-react";
import { z } from "zod";
import WorkbenchHeader from "../design/WorkbenchHeader";
import { useLanguage } from "../design/Language";
import { sessionKey, sessionSchema } from "../modeling/engine";
import { fem } from "../setup/connector";
import { isSetupReady } from "../setup/runner";
import AiPlanning from "./AiPlanning";
import type { ReviewedDraft } from "./DraftReview";
import FemEnvCard from "./FemEnvCard";
import { importCardSheet } from "./importSheet";
import { intakeSchema } from "./intake";
import ProjectCardView from "./ProjectCardView";
import { mergeProjectCards, type ProjectCard, type WorkbenchProgress } from "./projectCards";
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
  const [storeVersion, setStoreVersion] = useState(0);
  const [sampleRequest, setSampleRequest] = useState(0);
  const [params, setParams] = useSearchParams();
  const sampleHandled = useRef(false);
  const newHandled = useRef(false);
  const setupReady = isSetupReady();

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

  // Include connector discoveries.
  const [discoveredTaskNames, setDiscoveredTaskNames] = useState<string[]>([]);
  const pollTargets = useMemo(
    () => [...new Set([...visibleTaskNames, ...discoveredTaskNames])],
    [visibleTaskNames, discoveredTaskNames],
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

  // /projects?new=1 opens the New Project panel once (e.g. after returning from #/setup).
  useEffect(() => {
    if (params.get("new") !== "1" || newHandled.current) return;
    newHandled.current = true;
    setShowNew(true);
    const next = new URLSearchParams(params);
    next.delete("new");
    setParams(next, { replace: true });
  }, [params, setParams]);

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
    bumpStore();
    refreshTasks();
    navigate(`/projects/${encodeURIComponent(record.task)}/build`);
  };

  const handleImportCard = async (card: ProjectCard) => {
    if (!card.taskProjectId || !card.taskName) return;
    setImportingKey(card.key);
    setError("");
    try {
      const project = await importCardSheet(card, { paired: connector.paired, key: connector.key }, en);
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
    bumpStore();
    refreshTasks();
  };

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
      importing={importingKey === card.key}
      paired={connector.paired}
      noAbaqus={Boolean(connector.env && !connector.env.abaqus)}
      onImport={() => void handleImportCard(card)}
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
          <div className="pr-head-actions">
            {!setupReady && !showNew && !connector.paired && (
              <button type="button" className="pr-primary" onClick={() => navigate("/setup?from=%2Fprojects%3Fnew%3D1")}>
                {en ? "Set up and start modeling" : "一键配置并开始建模"}
              </button>
            )}
            <button
              type="button"
              className={(setupReady || showNew || connector.paired ? "pr-primary" : "pr-secondary") + " pr-new-btn"}
              aria-expanded={showNew}
              onClick={() => setShowNew((v) => !v)}
            >
              {showNew ? <X size={18} /> : <Plus size={18} />}
              {showNew ? t("收起") : t("新建项目")}
            </button>
          </div>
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

        <section className="pr-open-quiet" aria-labelledby="pr-import-title">
          <div className="pr-open-quiet-label">
            <FileUp size={15} aria-hidden="true" />
            <span id="pr-import-title">{en ? "Open exported JSON" : "打开已导出 JSON"}</span>
          </div>
          <label
            className={"pr-upload pr-open-quiet-upload" + (dragging ? " is-dragging" : "")}
            onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              const file = event.dataTransfer.files[0];
              if (file && !busy) void upload(file);
            }}
          >
            <span>{busy ? t("正在读取文件…") : t("导入参数文件")}</span>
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
          <button type="button" onClick={download} className="pr-template">{t("下载参数模板")}</button>
        </section>

        <p className="pr-storage-note">
          {en
            ? "Models and records are saved in this browser. Export the ones you want to keep."
            : "模型与记录保存在当前浏览器，需要保留的请及时导出。"}
        </p>
      </main>
    </div>
  );
}
