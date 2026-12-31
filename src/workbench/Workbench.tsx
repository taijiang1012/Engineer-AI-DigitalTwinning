import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Boxes, Check, ExternalLink, FolderPlus, Loader2, Play, RefreshCw, Square, TriangleAlert } from "lucide-react";
import WorkbenchHeader from "../design/WorkbenchHeader";
import { useLanguage } from "../design/Language";
import { browserConnector, buildAtLeast, expectedBuild, fem, siteOrigin, storedKey, type FemEnv, type FemRunItem, type FemSnapshot, type FemTask } from "../setup/connector";
import FemControlBar from "../projects/FemControlBar";
import "./workbench.css";

// The modeling workbench: the fem plugin's own dashboard (Claude Code builds, solves and calibrates the Abaqus model
// on this computer) shown inside the website. The connector starts one dashboard per task folder; the engineer
// uploads drawings, answers the stops, chats and changes the model there, without opening Claude Code.

type T = (zh: string, en: string) => string;
type Phase = "checking" | "noConnector" | "ready";

const today = () => new Date().toISOString().slice(0, 10).replace(/-/g, "");

function Check_({ ok, warn, label, children }: { ok: boolean; warn?: boolean; label: string; children?: React.ReactNode }) {
  return (
    <li className={ok ? "ok" : warn ? "warn" : "bad"}>
      <span className="wb2-mark">{ok ? <Check size={14} /> : <TriangleAlert size={14} />}</span>
      <div><b>{label}</b>{!ok && children}</div>
    </li>
  );
}

export default function Workbench() {
  const { locale } = useLanguage();
  const T: T = (zh, en) => (locale === "en" ? en : zh);
  const key = storedKey();
  const [phase, setPhase] = useState<Phase>("checking");
  const [env, setEnv] = useState<FemEnv>();
  const [tasks, setTasks] = useState<FemTask[]>([]);
  const [root, setRoot] = useState("");
  const [active, setActive] = useState<{ name: string; port: number }>();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [pluginPath, setPluginPath] = useState("");
  const [newName, setNewName] = useState("Bridge_" + today());
  const [runs, setRuns] = useState<FemRunItem[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runSnapshot, setRunSnapshot] = useState<FemSnapshot | null>(null);

  const refresh = useCallback(async () => {
    const info = await browserConnector.info();
    if (!key || !info || !buildAtLeast(info.build, expectedBuild)) { setPhase("noConnector"); return; }
    try {
      const [e, t] = await Promise.all([fem.env(key), fem.tasks(key)]);
      setEnv(e); setTasks(t.tasks); setRoot(t.root); setPhase("ready");
    } catch {
      setPhase("noConnector");
    }
  }, [key]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (phase !== "ready") return;
    const id = setInterval(() => { void fem.tasks(key).then((t) => setTasks(t.tasks)).catch(() => {}); }, 8000);
    return () => clearInterval(id);
  }, [phase, key]);

  const act = async (label: string, work: () => Promise<void>) => {
    setBusy(label); setError("");
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(""); }
  };
  const loadActiveMeta = useCallback(async (taskName: string, targetRun?: string | null) => {
    if (!key || !/^sb-fem-[0-9a-f]{12}$/.test(taskName)) {
      setRuns([]);
      setActiveRunId(null);
      setRunSnapshot(null);
      return;
    }
    try {
      const [runsRes, snap] = await Promise.all([
        fem.runs(key, taskName),
        fem.progress(key, taskName, targetRun ?? undefined),
      ]);
      setRuns(runsRes.runs);
      setActiveRunId(runsRes.activeRun);
      setRunSnapshot(snap);
    } catch {
      // Keep previous state while reconnecting.
    }
  }, [key]);

  useEffect(() => {
    if (!active) {
      setRuns([]);
      setActiveRunId(null);
      setSelectedRunId(null);
      setRunSnapshot(null);
      return;
    }
    void loadActiveMeta(active.name, selectedRunId);
    const id = setInterval(() => void loadActiveMeta(active.name, selectedRunId), 4000);
    return () => clearInterval(id);
  }, [active, selectedRunId, loadActiveMeta]);

  const open = (name: string) => act("open:" + name, async () => {
    const r = await fem.open(key, name);
    setSelectedRunId(null);
    setActive(r);
    setTasks((await fem.tasks(key)).tasks);
  });
  const stop = (name: string) => act("stop:" + name, async () => {
    await fem.stop(key, name);
    if (active?.name === name) setActive(undefined);
    setTasks((await fem.tasks(key)).tasks);
  });
  const setPlugin = () => act("plugin", async () => { await fem.setPlugin(key, pluginPath); await refresh(); });

  const url = active ? "http://127.0.0.1:" + active.port + "/" : "";
  const canRun = !!env?.plugin;

  if (phase !== "ready") {
    return (
      <div className="wb2-app">
        <WorkbenchHeader />
        <main className="wb2-empty">
          {phase === "checking" ? <p><Loader2 className="wb2-spin" size={18} /> {T("正在连接这台电脑…", "Connecting to this computer…")}</p> : <>
            <Link className="wb2-link" to="/cobuild">{T("打开协同建模与版本对比","Open co-build and version comparison")}</Link>
            <h1><Boxes size={22} /> {T("建模工作台", "Modeling workbench")}</h1>
            <p>{T("建模工作台在你的电脑上运行 Claude Code 和 Abaqus。请先完成一键部署（本机助手需要是最新版本）。", "The workbench runs Claude Code and Abaqus on your computer. Complete one-click setup first (the local helper must be up to date).")}</p>
            {location.origin !== siteOrigin && <p className="wb2-note">{T("当前不是正式站点，本机助手不会响应这里的请求。", "This is not the deployed site; the local helper will not answer here.")}</p>}
            <Link className="wb2-primary" to="/setup">{T("去一键部署", "Go to one-click setup")}</Link>
          </>}
        </main>
      </div>
    );
  }

  return (
    <div className="wb2-app">
      <WorkbenchHeader />
      <main className={active && expanded ? "wb2-main expanded" : "wb2-main"}>
        <aside className="wb2-side">
          <Link className="wb2-link" to="/cobuild">{T("打开协同建模与版本对比","Open co-build and version comparison")}</Link>
          <section className="wb2-card">
            <h2><Boxes size={18} /> {T("建模工作台", "Modeling workbench")}</h2>
            <p className="wb2-note">{T("由 fem 插件驱动：Claude Code 读图、建 Abaqus 模型、求解、和实测数据对比并校准。你在右边的页面上传资料、回答问题、和框架对话、修改模型，不用打开 Claude Code。", "Driven by the fem plugin: Claude Code reads the drawings, builds the Abaqus model, solves it, compares with measured data and calibrates. Upload, answer, chat and change the model on the page at right; Claude Code itself stays in the background.")}</p>
            <ul className="wb2-checks">
              <Check_ ok={!!env?.plugin} label={env?.plugin ? T("fem 插件 ", "fem plugin ") + env.version : T("没有找到 fem 插件", "fem plugin not found")}>
                <p>{T("在这台电脑上下载插件（需要有仓库的读取权限），然后填它所在的文件夹：", "Download the plugin on this computer (you need read access to the repository), then give its folder:")}</p>
                <code>git clone https://github.com/taijiang1012/Engineer-AI-DigitalTwinning002 fem-copilot</code>
                <form onSubmit={(e) => { e.preventDefault(); void setPlugin(); }}>
                  <input value={pluginPath} onChange={(e) => setPluginPath(e.target.value)} placeholder={T("例如 C:\\Users\\你\\fem-copilot", "e.g. C:\\Users\\you\\fem-copilot")} />
                  <button disabled={!pluginPath.trim() || !!busy}>{busy === "plugin" ? <Loader2 className="wb2-spin" size={14} /> : null}{T("使用这个文件夹", "Use this folder")}</button>
                </form>
                <small>{T("提交后要在电脑弹出的窗口里点“允许”。", "Then click Allow in the window that opens on this computer.")}</small>
              </Check_>
              <Check_ ok={env?.claude === "ready"} label={env?.claude === "ready" ? T("Claude Code 已登录", "Claude Code signed in") : T("Claude Code 未就绪", "Claude Code not ready")}>
                <p>{T("在一键部署里登录并通过测试。", "Sign in and pass the test in one-click setup.")} <Link to="/setup">{T("一键部署", "One-click setup")}</Link></p>
              </Check_>
              <Check_ ok={!!env?.pymupdf} label={env?.pymupdf ? T("PyMuPDF（读图纸）", "PyMuPDF (reads drawings)") : T("缺少 PyMuPDF，读不了 PDF 图纸", "PyMuPDF missing: PDF drawings cannot be read")}>
                <code>"{env?.python}" -m pip install pymupdf</code>
              </Check_>
              <Check_ ok={!!env?.bash} label={env?.bash ? "Bash" : T("缺少 Bash（插件的检查脚本需要）", "Bash missing (the plugin's checks need it)")}>
                <p>{T("Windows 上安装 Git for Windows 即可。", "On Windows, install Git for Windows.")}</p>
              </Check_>
              <Check_ ok={!!env?.abaqus} warn label={env?.abaqus ? "Abaqus" : T("没有检测到 Abaqus：只能回看结果，不能计算", "Abaqus not found: results can be viewed, not computed")}>
                <p>{T("在 ~/.fem-copilot.json 写 {\"abaqus\": \"…/abaqus.bat\"}，或设环境变量 FEM_ABAQUS_CMD。", "Set {\"abaqus\": \"…/abaqus.bat\"} in ~/.fem-copilot.json, or the FEM_ABAQUS_CMD variable.")}</p>
              </Check_>
            </ul>
            <button className="wb2-link" onClick={() => void refresh()}><RefreshCw size={13} /> {T("重新检查", "Check again")}</button>
          </section>

          <section className="wb2-card">
            <h2>{T("任务", "Tasks")}</h2>
            <p className="wb2-note">{T("每个任务是电脑上的一个文件夹：", "Each task is a folder on this computer: ")}<code>{root}</code></p>
            <form className="wb2-new" onSubmit={(e) => { e.preventDefault(); void open(newName); }}>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} aria-label={T("任务名", "Task name")} pattern="[A-Za-z0-9][A-Za-z0-9_\-]{0,39}" />
              <button className="wb2-primary" disabled={!canRun || !!busy || tasks.some((t) => t.name === newName)}><FolderPlus size={15} /> {T("新建", "New")}</button>
            </form>
            <ul className="wb2-tasks">
              {tasks.length === 0 && <li className="wb2-note">{T("还没有任务。", "No tasks yet.")}</li>}
              {tasks.map((t) => (
                <li key={t.name} className={active?.name === t.name ? "on" : ""}>
                  <button className="wb2-task" disabled={!canRun || !!busy} onClick={() => void open(t.name)}>
                    <b>{t.name}</b>
                    <small>{t.started ? T("已开始", "Started") : T("未开始", "Not started")} · {t.inputs} {T("个资料文件", "input files")}{t.port ? " · " + T("运行中", "running") : ""}</small>
                  </button>
                  {t.port && (
                    <button
                      title={T("关闭主机进程（不同于停止运行：会直接终止后台服务进程）", "Close host process (different from Stop run: terminates the background server process)")}
                      disabled={!!busy}
                      onClick={() => {
                        if (window.confirm(T("关闭主机进程会直接终止后台服务进程，不同于“停止运行”。确定要关闭吗？", "Closing the host process terminates the background server process, unlike Stop run. Continue?"))) {
                          void stop(t.name);
                        }
                      }}
                    >
                      <Square size={13} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
          {error && <p className="wb2-error" role="alert"><TriangleAlert size={15} /> {error}</p>}
        </aside>

        <section className="wb2-frame">
          {active ? <>
            <div className="wb2-bar">
              <b>{active.name}</b>
              <span className="wb2-note">{T("页面来自你电脑上的 fem 仪表板", "This page comes from the fem dashboard on your computer")}</span>
              <button aria-pressed={expanded} onClick={() => setExpanded(v => !v)}>{expanded ? T("显示任务栏", "Show sidebar") : T("展开视图", "Expand view")}</button>
              <a href={url} target="_blank" rel="noreferrer"><ExternalLink size={14} /> {T("在新窗口打开", "Open in a new window")}</a>
            </div>
            {/^sb-fem-[0-9a-f]{12}$/.test(active.name) && (
              <div className="wb2-control-wrap">
                <FemControlBar
                  compact
                  taskName={active.name}
                  connectorKey={key}
                  runId={runSnapshot?.runId ?? activeRunId}
                  runState={runSnapshot?.state}
                  declaration={runSnapshot?.declaration}
                  runs={runs}
                  activeRunId={activeRunId}
                  selectedRunId={selectedRunId ?? activeRunId}
                  readOnly={Boolean(selectedRunId && activeRunId && selectedRunId !== activeRunId)}
                  onSelectRun={(id) => setSelectedRunId(id === activeRunId ? null : id)}
                  onChanged={() => void loadActiveMeta(active.name, selectedRunId)}
                  onKillHost={() => stop(active.name)}
                />
              </div>
            )}
            <iframe key={url} src={url} title={active.name} allow="local-network-access; clipboard-write" />
          </> : (
            <div className="wb2-placeholder">
              {busy.startsWith("open:") ? <p><Loader2 className="wb2-spin" size={18} /> {T("正在启动任务的仪表板…", "Starting the task's dashboard…")}</p> : <>
                <Play size={28} />
                <p>{canRun ? T("新建一个任务，或在左边选一个已有任务。打开后在页面里上传图纸和实测数据，选“建模并校准”，点开始。", "Create a task, or pick one at left. Then upload the drawings and measured data on the page, choose model and calibrate, and press Start.") : T("先按左边的提示装好 fem 插件。", "Set up the fem plugin first (see left).")}</p>
              </>}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
