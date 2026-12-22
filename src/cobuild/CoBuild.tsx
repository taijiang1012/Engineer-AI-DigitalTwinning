import { useSearchParams } from "react-router-dom";
import { drawingId, openProject, saveProject, type ProjectInfo, type SavedProject } from "./projects";
import { differences, simulate, type Copy } from "./iteration";
import { paramNames } from "./parameters";
import RecentProjects from "./RecentProjects";
import { ReviewCard, ManualForm, ModePanel, ChangeTable } from "./Panels";
import React, { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Bot, Check, CircleHelp, Download, FileText, Pause, Play, RotateCcw, Send, TriangleAlert } from "lucide-react";
import WorkbenchHeader from "../design/WorkbenchHeader";
import { useLanguage } from "../design/Language";
import { useTheme } from "../design/Theme";
import { StateCard } from "../phase1/shared";
import { CoBuildAgent, claudeTransport, type Transport } from "./agent";
import { reference, hangerX, hangerGrid, cableHeight } from "./drawing";
import type { AnalysisRun, LoadCaseName } from "./fe";
import type { Component } from "./model";
import { offlineAgent } from "./offline";
import { localClaudeTransport } from "./localClaude";
import { storedKey } from "../setup/connector";
import { savedSetup } from "../setup/runner";
import { pendingQuestion, stageList, type Session, type Stage } from "./session";
import "./cobuild.css";
import "./iteration.css";

const Scene = lazy(() => import("./Scene"));

type Setup = {
  transport: "offline" | "claude" | "local";
  mode: "personal" | "trial";
  credential: string;
  pdf?: { name: string; data: string };
};

const stageNames: Record<Stage, [string, string]> = {
  read: ["读图", "Read drawings"],
  cable: ["主缆", "Cable"],
  hangers: ["吊杆", "Hangers"],
  deck: ["桥面", "Deck"],
  enclosure: ["围护", "Enclosure"],
  supports_loads: ["支座与荷载", "Supports & loads"],
  analysis: ["分析", "Analysis"],
  review: ["核对", "Review"],
};

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

type OpenTask = { agent: CoBuildAgent; info: ProjectInfo };

export default function CoBuild() {
  const { locale } = useLanguage();
  const en = locale === "en";
  const T: Copy = (zh, english) => (en ? english : zh);
  const { dark } = useTheme();
  const [search, navigate] = useSearchParams();
  const id = search.get("project");
  const localReady = Boolean(savedSetup()?.agents.claude?.ok && storedKey());
  const [setup, setSetup] = useState<Setup>({
    transport: localReady ? "local" : "offline",
    mode: "personal",
    credential: "",
  });
  const [name, setName] = useState("");
  const [task, setTask] = useState<OpenTask>();
  const [saved, setSaved] = useState<SavedProject>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string>();
  const active = task && task.info.id === id ? task : undefined;
  useEffect(() => {
    if (active) return;
    setSelected(undefined);
    setTask(undefined);
    setSaved(undefined);
    setError("");
    setName("");
    setSetup({ transport: localReady ? "local" : "offline", mode: "personal", credential: "" });
    if (!id) return;
    let alive = true;
    void openProject(id)
      .then((record) => {
        if (!alive) return;
        if (!record) throw Error("Missing project");
        const { checkpoint, ...info } = record;
        if (info.kind === "offline") {
          const agent = CoBuildAgent.reopen(
            offlineAgent(info.locale, 350, checkpoint.offline),
            { locale: info.locale },
            checkpoint,
          );
          setTask({ agent, info });
        } else {
          setSaved(record);
          setName(info.name);
          setSetup({ transport: info.kind === "claude" ? "claude" : "local", mode: "personal", credential: "" });
        }
      })
      .catch(() => {
        if (alive)
          setError(
            T("未找到本机存档，请使用创建工程时的浏览器。", "Project unavailable. Open it in the original browser."),
          );
      });
    return () => {
      alive = false;
    };
  }, [id, active]);

  async function start() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const language = saved?.locale ?? locale;
      const pdf = setup.transport !== "offline" ? setup.pdf : undefined;
      const drawing = pdf && (await drawingId(pdf.data));
      if (saved && saved.drawing !== drawing)
        throw Error(T("请选择建模时的原始图纸。", "Select the same PDF used for this project."));
      const transport: Transport =
        setup.transport === "offline"
          ? offlineAgent(language)
          : setup.transport === "local"
            ? localClaudeTransport({ key: storedKey(), locale: language, pdf: pdf! })
            : claudeTransport({ mode: setup.mode, credential: setup.credential, locale: language, pdf: pdf! });
      const { checkpoint, ...original } = saved ?? {};
      const info: ProjectInfo = checkpoint
        ? (original as ProjectInfo)
        : {
            id: crypto.randomUUID(),
            name:
              name.trim() ||
              pdf?.name ||
              T("人行悬索桥", "Suspension footbridge") + " · " + new Date().toLocaleTimeString(locale),
            kind: transport.kind,
            locale: language,
            drawing,
            versions: 0,
            serial: 0,
            updated: Date.now(),
          };
      const agent = checkpoint
        ? CoBuildAgent.reopen(transport, { locale: language }, checkpoint)
        : new CoBuildAgent(transport, { locale: language });
      setTask({ agent, info });
      setSaved(undefined);
      setSetup({ transport: "offline", mode: "personal", credential: "" });
      if (!id) navigate({ project: info.id });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cb-app">
      <WorkbenchHeader />
      {active ? (
        <Studio
          key={active.info.id}
          task={active}
          T={T}
          dark={dark}
          selected={selected}
          setSelected={setSelected}
          onReset={() => navigate({})}
        />
      ) : id && !saved ? (
        <main className="cb-setup">
          <section>
            <p role="status">{error || T("读取项目中…", "Opening project…")}</p>
            <button onClick={() => navigate({})}>{T("返回项目", "Back to projects")}</button>
          </section>
        </main>
      ) : (
        <SetupCard
          {...{ T, setup, setSetup, localReady, name, setName, error, busy }}
          resume={!!saved}
          onStart={() => void start()}
        />
      )}
    </div>
  );
}

function useAutosave(task: OpenTask) {
  const [status, setStatus] = useState<"saving" | "saved" | "conflict" | "failed">("saving");
  const writes = useRef(Promise.resolve());
  const latest = useRef(0);
  useEffect(() => {
    const save = () => {
      const snapshot = task.agent.checkpoint();
      const request = ++latest.current;
      setStatus("saving");
      writes.current = writes.current.then(async () => {
        try {
          task.info = await saveProject(task.info, snapshot);
          if (task.agent.isObserved() && request === latest.current) setStatus("saved");
        } catch (error) {
          if (task.agent.isObserved())
            setStatus(error instanceof Error && error.message === "conflict" ? "conflict" : "failed");
        }
      });
    };
    const unsubscribe = task.agent.subscribe(save);
    if (task.agent.getState().status === "idle") void task.agent.start();
    else if (!latest.current) setStatus("saved");
    const pause = () => task.agent.pause();
    window.addEventListener("pagehide", pause);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", pause);
      // Ignore the StrictMode probe mount without letting an abandoned job run.
      queueMicrotask(() => {
        if (!task.agent.isObserved()) pause();
      });
    };
  }, [task]);
  return status;
}

function SetupCard({
  T,
  setup,
  setSetup,
  onStart,
  localReady,
  name,
  setName,
  resume,
  error,
  busy,
}: {
  T: Copy;
  setup: Setup;
  setSetup: (s: Setup) => void;
  onStart: () => void;
  localReady: boolean;
  name: string;
  setName: (v: string) => void;
  resume: boolean;
  error: string;
  busy: boolean;
}) {
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState("");
  const ready =
    setup.transport === "offline" ||
    (setup.transport === "local" ? !!setup.pdf && localReady : !!setup.pdf && setup.credential.trim().length > 0);
  const pdfInput = (
    <label>
      {T("结构图纸 PDF（10 MB 以内）", "Structural drawings PDF (10 MB or less)")}
      <input
        type="file"
        accept="application/pdf"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          if (file.size > 10_000_000 || !/\.pdf$/i.test(file.name)) {
            e.target.value = "";
            setSetup({ ...setup, pdf: undefined });
            setReadError(T("请选择不超过 10 MB 的 PDF 图纸。", "Choose a PDF drawing up to 10 MB."));
            return;
          }
          setReadError("");
          setReading(true);
          try {
            setSetup({ ...setup, pdf: { name: file.name, data: await readFile(file) } });
          } catch {
            setSetup({ ...setup, pdf: undefined });
            setReadError(T("读取失败，请重选图纸。", "Could not read the file. Select your PDF again."));
          } finally {
            setReading(false);
          }
        }}
      />
      {readError && <small role="alert">{readError}</small>}
    </label>
  );
  return (
    <main className="cb-setup">
      <section>
        <RecentProjects />
        <a className="cb-loop-link" href="#/calibration">{T("已有 INP？进入 AI 迭代校准","Already have an INP? Start AI calibration")} →</a>
        <p className="cb-eyebrow">{T("AI 协同建模", "AI Co-Build")}</p>
        <h1>{T("逐步组装人行悬索桥", "Assemble a suspension footbridge")}</h1>
        <p className="cb-lead">
          {T(
            "AI 读图后按阶段放置构件：主缆、吊杆、桥面、围护、支座与荷载，再运行分析。图纸缺失或矛盾时它会停下来给你选项；你也可以暂停后直接告诉它怎么改，或点选某个构件让它修改。每次修改后的分析结果都会和上一版以及设计院在 S1.04 给出的结果对比。",
            "The AI reads the drawings and places the bridge stage by stage: cable, hangers, deck, enclosure, supports and loads, then runs the analysis. When the drawings are missing a value or contradict themselves it stops and gives you options. You can pause and tell it what to change, or click a component and ask it to change that one. Every analysis is compared with the previous one and with the design office's results on sheet S1.04.",
          )}
        </p>
        <figure className="cable-section">
          <figcaption>
            {T("主缆纵剖面", "Cable profile")} <code>S4.03</code>
          </figcaption>
          <svg
            viewBox="-42 -19 84 25"
            role="img"
            aria-label={T("各吊杆处主缆相对桥面高度", "Cable heights above the deck at hanger stations")}
          >
            <path d="M-40 0H40" stroke="currentColor" strokeWidth=".4" />
            {hangerX.map((x, i) => (
              <g key={x}>
                <path d={`M${x} 0V${-cableHeight[i]}`} stroke="currentColor" strokeWidth=".22" />
                <circle cx={x} cy={-cableHeight[i]} r=".48" fill="var(--wb-accent)" />
                {[0, 4, 9].includes(i) && (
                  <text x={x} y="4" textAnchor="middle">
                    {hangerGrid[i]}
                  </text>
                )}
              </g>
            ))}
            <polyline
              points={hangerX.map((x, i) => [x, -cableHeight[i]].join(",")).join(" ")}
              stroke="var(--wb-accent)"
              strokeWidth=".45"
              fill="none"
            />
          </svg>
        </figure>
        <p className="cb-note">
          {T(
            "示例工程：UIUC Hydrosystems 实验楼人行悬索桥（10 根吊杆，跨度约 95 ft）。",
            "Example: the pedestrian suspension bridge at the UIUC Hydrosystems Laboratory (10 hangers, about 95 ft).",
          )}
        </p>
      </section>
      <section className="cb-card">
        <label className="cb-project-name">
          {T("项目名称", "Project name")}
          <input
            value={name}
            disabled={resume}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            placeholder={T("人行悬索桥", "Suspension footbridge")}
          />
        </label>
        <h2>{resume ? T("重新连接项目", "Reconnect to project") : T("选择 AI", "Choose the AI")}</h2>
        {resume && (
          <p className="cb-note">
            {T(
              "已保存模型和进度。请重新选择原始图纸并连接原 AI，图纸和密钥不保存在项目中。",
              "Model and progress saved. Reconnect the original AI with the same PDF. Credentials and PDFs are excluded from saves.",
            )}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <label className={"cb-choice" + (setup.transport === "offline" ? " on" : "")}>
          <input
            type="radio"
            disabled={resume}
            checked={setup.transport === "offline"}
            onChange={() => setSetup({ ...setup, transport: "offline" })}
          />
          <span>
            <b>{T("离线演示", "Offline demo")}</b>
            {T(
              "不需要密钥。使用已从图纸整理出的数据，按固定步骤建模，会问 4 个图纸里确实存在的问题，只理解少数几类指令。",
              "No key needed. Uses values already taken from the drawings, follows a fixed plan, asks the 4 questions the drawings really leave open, and understands only a few kinds of instruction.",
            )}
          </span>
        </label>
        <label className={"cb-choice" + (setup.transport === "local" ? " on" : "") + (localReady ? "" : " off")}>
          <input
            type="radio"
            checked={setup.transport === "local"}
            disabled={resume || !localReady}
            onChange={() => setSetup({ ...setup, transport: "local" })}
          />
          <span>
            <b>{T("我电脑上的 Claude Code", "Claude Code on my computer")}</b>
            {localReady ? (
              T(
                "通过一键部署连接，用你自己的 Claude 账号读图建模。Claude Code 在本机以无工具模式运行，只能读你上传的图纸、按格式回答。",
                "Connected through One-click setup; uses your own Claude account. Claude Code runs with no tools: it can only read the drawings you upload and answer in the required format.",
              )
            ) : (
              <>
                {T("先完成", "Complete ")}
                <a href="#/setup">{T("一键部署", "One-click setup")}</a>
                {T("并通过 Claude Code 测试。", " with a passing Claude Code test first.")}
              </>
            )}
          </span>
        </label>
        {setup.transport === "local" && <div className="cb-fields">{pdfInput}</div>}
        <label className={"cb-choice" + (setup.transport === "claude" ? " on" : "")}>
          <input
            type="radio"
            disabled={resume}
            checked={setup.transport === "claude"}
            onChange={() => setSetup({ ...setup, transport: "claude" })}
          />
          <span>
            <b>{T("Claude（网站 API Key）", "Claude (site API key)")}</b>
            {T(
              "Claude 直接读你上传的 PDF 图纸，自己决定步骤和提问，能处理任意文字指令。每一步都会调用一次 API。",
              "Claude reads the PDF you upload, plans its own steps and questions, and handles any instruction. Each step is one API call.",
            )}
          </span>
        </label>
        {setup.transport === "claude" && (
          <div className="cb-fields">
            {pdfInput}
            <div className="cb-row">
              <label>
                <input
                  type="radio"
                  checked={setup.mode === "personal"}
                  onChange={() => setSetup({ ...setup, mode: "personal" })}
                />{" "}
                {T("我的 Anthropic API Key", "My Anthropic API key")}
              </label>
              <label>
                <input
                  type="radio"
                  checked={setup.mode === "trial"}
                  onChange={() => setSetup({ ...setup, mode: "trial" })}
                />{" "}
                {T("实验访问码", "Lab trial code")}
              </label>
            </div>
            <input
              type="password"
              autoComplete="off"
              placeholder={setup.mode === "personal" ? "sk-ant-…" : T("访问码", "Trial code")}
              value={setup.credential}
              onChange={(e) => setSetup({ ...setup, credential: e.target.value })}
            />
            <small>
              {T(
                "密钥只随每一步请求发给本站服务器再转给 Anthropic，不会保存。",
                "The key goes with each step to this site's server and on to Anthropic; it is not stored.",
              )}
            </small>
          </div>
        )}
        <button className="cb-primary" disabled={!ready || reading || busy} onClick={onStart}>
          <Play size={16} /> {resume ? T("恢复项目", "Reopen project") : T("开始建模", "Start building")}
        </button>
      </section>
    </main>
  );
}

function Studio({
  task,
  T,
  dark,
  selected,
  setSelected,
  onReset,
}: {
  task: OpenTask;
  T: Copy;
  dark: boolean;
  selected?: string;
  setSelected: (id: string | undefined) => void;
  onReset: () => void;
}) {
  const { agent } = task;
  const save = useAutosave(task);
  const s = useSyncExternalStore(agent.subscribe, agent.getState);
  const [view, setView] = useState<"model" | "analysis" | "modal" | "history">("model");
  const [target, setTarget] = useState(0);
  const [baseline, setBaseline] = useState(0);
  const [viewReset, setViewReset] = useState(0);
  const [preview, showPreview] = useState(false);
  const [showDeformed, setShowDeformed] = useState(true);
  const [loadCase, setLoadCase] = useState<LoadCaseName>("TL");
  const question = pendingQuestion(s);
  const component = s.model.components.find((c) => c.id === selected);
  const count = s.runs.length;
  const current = target || count;
  const base = baseline && baseline !== current ? baseline : current > 1 ? current - 1 : count > 1 ? 2 : 0;
  const lastRun = s.runs.at(-1);
  const previewModel = useMemo(() => {
    if (!s.proposal || !preview) return;
    try {
      return simulate(s, { ...s.proposal, blocks: s.proposal.amended ?? s.proposal.blocks }).next.model;
    } catch {
      return;
    }
  }, [s, preview]);
  const select = (id: string | undefined) => {
    setView("model");
    setTarget(0);
    if (s.proposal) return;
    setSelected(id);
    if (id) agent.note("select", { id });
  };
  const deformed =
    !previewModel && showDeformed && lastRun && lastRun.revision === s.model.revision
      ? lastRun.results[loadCase].cableDisplacementIn.map((d) => d * 100)
      : undefined;
  const exportLog = () => {
    const blob = new Blob([JSON.stringify({ ...agent.exportLog(), project: task.info }, null, 2)], {
      type: "application/json",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "cobuild-session-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-") + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const center = useRef<HTMLElement>(null);
  const right = useRef<HTMLElement>(null);
  const previousCount = useRef(count);
  useEffect(() => {
    if (count > previousCount.current && count > 1) {
      setTarget(0);
      setBaseline(0);
      setView("analysis");
    }
    previousCount.current = count;
  }, [count]);
  useEffect(() => {
    center.current?.scrollTo(0, 0);
  }, [view, count]);
  useEffect(() => {
    right.current?.scrollTo(0, 0);
    if ((s.proposal || question) && matchMedia("(max-width:760px)").matches)
      right.current?.scrollIntoView({ block: "start" });
  }, [s.proposal?.revision, question, selected]);
  useEffect(() => {
    if (s.proposal?.scope) setSelected(s.proposal.scope);
    if (!s.proposal) showPreview(false);
  }, [s.proposal?.scope, !!s.proposal]);
  const saveLabel = {
    saved: T("本机已保存", "Saved locally"),
    saving: T("保存中…", "Saving…"),
    conflict: T(
      "其他标签页已更新，当前更改未保存。请导出后刷新。",
      "Updated in another tab. Unsaved changes. Export and reload.",
    ),
    failed: T("保存失败，请先导出记录。", "Save failed. Export before leaving."),
  }[save];
  const pair = (view === "modal" || view === "analysis") && count > 0;
  const historical = pair && current !== count;
  return (
    <main className="cb-studio">
      <div className="cb-command">
        <div className="cb-identity">
          <b>{task.info.name}</b>
          <span className="cb-version">{count ? "V" + count : T("草稿", "Draft")}</span>
          <span role="status" className={"cb-storage " + save}>
            {saveLabel}
          </span>
        </div>
        <div role="status">
          <StatusPill s={s} T={T} />
        </div>
        <Controls s={s} agent={agent} T={T} onReset={onReset} onExport={exportLog} />
      </div>
      <Timeline s={s} T={T} />
      <aside className="cb-left">
        <Steps s={s} T={T} selected={selected} onSelect={select} />
      </aside>
      <section ref={center} className={"cb-center" + (view !== "model" ? " results-focus" : "")}>
        <div className="cb-views" role="group" aria-label={T("工作视图", "Project views")}>
          {(["model", "analysis", "modal", "history"] as const).map((v, i) => (
            <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>
              {
                [
                  T("三维模型", "3D model"),
                  T("分析对比", "Analysis"),
                  T("模态校准", "Calibration"),
                  T("版本记录", "Versions") + (count ? " · " + count : ""),
                ][i]
              }
            </button>
          ))}
        </div>
        {view === "model" && (
          <div className="cb-view-tools">
            <select
              disabled={!!s.proposal}
              aria-label={T("选择构件", "Select component")}
              value={component?.id ?? ""}
              onChange={(e) => select(e.target.value || undefined)}
            >
              <option value="">
                {T("全部构件", "All components")} ({s.model.components.length})
              </option>
              {s.model.components.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label} · {c.id}
                </option>
              ))}
            </select>
            <button onClick={() => setViewReset((v) => v + 1)}>
              <RotateCcw size={15} />
              {T("重置视角", "Reset view")}
            </button>
          </div>
        )}
        <div className="cb-viewport">
          <Suspense fallback={<StateCard title={T("正在加载三维视图…", "Loading 3D view…")} />}>
            <Scene
              model={previewModel ?? s.model}
              selected={selected}
              onSelect={select}
              dark={dark}
              deformed={deformed}
              fitKey={viewReset}
            />
          </Suspense>
          <div className="cb-overlay">
            {s.proposal && (
              <button className="cb-toggle" aria-pressed={preview} onClick={() => showPreview(!preview)}>
                {preview ? T("查看原模型", "Show original") : T("预览修改后的模型", "Preview proposed model")}
              </button>
            )}
            {preview && s.proposal && (
              <span className="cb-toggle">
                {previewModel
                  ? T("预览 · 未复算", "Preview · unsolved")
                  : T("参数有误，显示原模型", "Invalid input · original shown")}
              </span>
            )}
            {lastRun && !previewModel && (
              <label className="cb-toggle">
                <input type="checkbox" checked={showDeformed} onChange={(e) => setShowDeformed(e.target.checked)} />{" "}
                {T("显示变形（放大 100 倍，" + loadCase + "）", "Deformed cable (×100, " + loadCase + ")")}
              </label>
            )}
          </div>
          <div className="cb-legend">
            <span>
              <i className="sw review" />
              {T("待核对（AI 不确定）", "Needs review (AI unsure)")}
            </span>
            <span>
              <i className="sw selected" />
              {T("已选中", "Selected")}
            </span>
            <span>{T("点击构件可选中", "Click a part to select it")}</span>
          </div>
        </div>
        {view === "model" && lastRun && !previewModel && (
          <div className="cb-quick">
            <span>
              V{count} · {loadCase}
            </span>
            <span>
              {T("主缆最大拉力", "Peak tension")}{" "}
              <b>{Math.max(...lastRun.results[loadCase].cableTensionK).toFixed(2)} k</b>
            </span>
            <span>
              {T("最大位移", "Peak displacement")}{" "}
              <b>{Math.max(...lastRun.results[loadCase].cableDisplacementIn).toFixed(2)} in</b>
            </span>
            <button
              onClick={() => {
                setTarget(0);
                setView("analysis");
              }}
            >
              {T("展开对比", "Expand results")}
            </button>
          </div>
        )}
        {pair && (
          <div className="cb-pair">
            <label>
              {T("查看", "View")}
              <select
                value={current}
                onChange={(e) => {
                  setTarget(Number(e.target.value));
                  setBaseline(0);
                }}
              >
                {s.runs.map((r, i) => (
                  <option key={r.id} value={i + 1}>
                    V{i + 1} · {r.label}
                  </option>
                ))}
              </select>
            </label>
            {count > 1 && (
              <label>
                {T("基准", "Baseline")}
                <select value={base} onChange={(e) => setBaseline(Number(e.target.value))}>
                  {s.runs.map(
                    (r, i) =>
                      current !== i + 1 && (
                        <option key={r.id} value={i + 1}>
                          V{i + 1} · {r.label}
                        </option>
                      ),
                  )}
                </select>
              </label>
            )}
          </div>
        )}
        {pair && view === "analysis" && (
          <>
            <Analysis
              runs={s.runs}
              index={current}
              baseline={base}
              T={T}
              loadCase={loadCase}
              setLoadCase={setLoadCase}
            />
            {base > 0 && (
              <section className="cb-analysis">
                <h3>
                  {T("参数变化", "Parameter changes")} · V{base} → V{current}
                </h3>
                <ChangeTable rows={differences(s.runs[base - 1].model, s.runs[current - 1].model)} T={T} />
              </section>
            )}
          </>
        )}
        {pair && view === "modal" && <ModePanel {...{ s, T, agent, current, base }} project={task.info} />}
        {view === "history" && count > 0 && (
          <section className="cb-analysis cb-history">
            <h3>{T("模型版本", "Model versions")}</h3>
            <p>
              {T(
                "每次复算成功后保存完整模型与三个工况。恢复旧版将生成新版本，保留已有记录。",
                "Each successful solve saves the model and all three cases. Restoring creates a new version and keeps existing records.",
              )}
            </p>
            {s.runs
              .map((r, i) => (
                <article key={r.id}>
                  <b>
                    V{i + 1} · {r.label}
                  </b>
                  <small>
                    {new Date(r.time).toLocaleString(task.info.locale)} · {r.model.components.length}{" "}
                    {T("个构件", "parts")} ·{" "}
                    {s.modal?.byVersion[i + 1] ? T("已关联振型", "Modes attached") : T("静力结果", "Static results")}
                  </small>
                  {i > 0 && (
                    <details>
                      <summary>{T("查看参数变化", "Inspect changes")}</summary>
                      <ChangeTable rows={differences(s.runs[i - 1].model, r.model)} T={T} />
                    </details>
                  )}
                  <div className="cb-controls">
                    <button
                      onClick={() => {
                        setTarget(i + 1);
                        setBaseline(0);
                        setView("analysis");
                      }}
                    >
                      {T("查看分析", "View results")}
                    </button>
                    <button onClick={() => {setTarget(i + 1);setBaseline(0);setView("modal");}}>
                      {T("迭代校准", "Calibration")}
                    </button>
                    {i + 1 < count ? (
                      <>
                        <button
                          onClick={() => {
                            setTarget(0);
                            setBaseline(i + 1);
                            setView("analysis");
                          }}
                        >
                          {T("与当前版对比", "Compare to latest")}
                        </button>
                        <button
                          disabled={s.status === "running" || !!s.proposal}
                          onClick={() => agent.proposeRestore(i)}
                        >
                          {T("恢复", "Restore")} V{i + 1}
                        </button>
                      </>
                    ) : (
                      <span className="cb-version">{T("当前版", "Current")}</span>
                    )}
                  </div>
                </article>
              ))
              .reverse()}
          </section>
        )}
        {!count && view !== "model" && (
          <section className="cb-analysis">
            <h3>{T("尚未生成初版", "Awaiting the first model")}</h3>
            <p>
              {T(
                "完成装配和首次静力计算后即可查看 V1、对比结果和关联实测振型。当前进度以草稿保存。",
                "Finish assembly and the first static analysis to create V1, review results and attach measured modes. Work in progress is saved as a draft.",
              )}
            </p>
            <button onClick={() => setView("model")}>{T("返回模型", "Back to model")}</button>
          </section>
        )}
      </section>
      <aside ref={right} className="cb-right">
        {s.notice && (
          <p className="cb-notice" role="status">
            {s.notice}
          </p>
        )}
        {historical && !s.proposal && !question ? (
          <section className="cb-analysis">
            <h3>
              {T("查看历史版本", "Viewing historical version")} V{current}
            </h3>
            <p>
              {T("当前模型为", "The active model is")} V{count}
              {T(
                "。切回当前版进行编辑，或恢复历史版本后继续。",
                ". Switch to the active model or restore this snapshot to continue.",
              )}
            </p>
            <div className="cb-controls">
              <button onClick={() => select(undefined)}>{T("当前模型", "Current model")}</button>
              <button disabled={s.status === "running"} onClick={() => agent.proposeRestore(current - 1)}>
                {T("恢复", "Restore")} V{current}
              </button>
            </div>
          </section>
        ) : s.proposal ? (
          <ReviewCard key={s.proposal.revision} {...{ s, agent, T }} />
        ) : (
          <>
            {question && <QuestionCard key={question.toolUseId} s={s} agent={agent} T={T} onSelect={setSelected} />}
            {component && (
              <ComponentCard key={component.id + "-" + s.model.revision} c={component} agent={agent} s={s} T={T} />
            )}
            <Conversation key={component?.id ?? "all"} s={s} agent={agent} T={T} selected={component} />
          </>
        )}
      </aside>
    </main>
  );
}

function StatusPill({ s, T }: { s: Session; T: (zh: string, en: string) => string }) {
  const text = {
    reviewing: T("等待审核", "Review changes"),
    idle: T("准备中", "Getting ready"),
    running: T("AI 正在建模：", "AI is building: ") + T(...stageNames[s.stage]),
    paused: T("已暂停 — 可以给 AI 指令", "Paused — you can give the AI an instruction"),
    awaiting_answer: T("等待你的回答", "Waiting for your answer"),
    done: T("完成", "Done"),
    error: T("出错：", "Error: ") + (s.error ?? ""),
  }[s.status];
  return (
    <span className={"cb-pill " + s.status}>
      {s.status === "running" && <span className="cb-dot" />}
      {text}
    </span>
  );
}

function Controls({
  s,
  agent,
  T,
  onReset,
  onExport,
}: {
  s: Session;
  agent: CoBuildAgent;
  T: (zh: string, en: string) => string;
  onReset: () => void;
  onExport: () => void;
}) {
  return (
    <div className="cb-controls">
      {s.status === "running" ? (
        <button className="cb-primary" onClick={() => agent.pause()}>
          <Pause size={16} /> {T("暂停", "Pause")}
        </button>
      ) : (
        (s.status === "paused" || s.status === "error") && (
          <button className="cb-primary" onClick={() => agent.resume()}>
            <Play size={16} /> {s.status === "error" ? T("重试", "Retry") : T("继续", "Continue")}
          </button>
        )
      )}
      {!s.proposal && s.status !== "running" && (s.runs.length > 1 || s.undoDraft) && (
        <button onClick={() => agent.proposeRestore(s.undoDraft ? undefined : s.runs.length - 2)}>
          {T("撤销修改", "Undo edit")}
        </button>
      )}
      <button
        onClick={onExport}
        title={T("导出交互记录（JSON，用于研究分析）", "Export the interaction log (JSON, for research)")}
      >
        <Download size={16} /> {T("导出记录", "Export log")}
      </button>
      <button onClick={onReset}>
        <RotateCcw size={16} /> {T("切换项目", "Switch project")}
      </button>
    </div>
  );
}

function Timeline({ s, T }: { s: Session; T: (zh: string, en: string) => string }) {
  const current = stageList.indexOf(s.stage);
  return (
    <ol className="cb-timeline">
      {stageList.map((stage, i) => (
        <li
          key={stage}
          aria-current={i === current && s.status !== "done" ? "step" : undefined}
          className={i < current || s.status === "done" ? "done" : i === current ? "now" : ""}
        >
          <span>{i < current || s.status === "done" ? <Check size={14} /> : i + 1}</span>
          {T(...stageNames[stage])}
        </li>
      ))}
    </ol>
  );
}

function Steps({
  s,
  T,
  selected,
  onSelect,
}: {
  s: Session;
  T: (zh: string, en: string) => string;
  selected?: string;
  onSelect: (id: string) => void;
}) {
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [s.steps.length]);
  return (
    <div className="cb-steps">
      <h3>
        {T("AI 的每一步", "Every step the AI took")} <small>{s.steps.filter((x) => x.status === "done").length}</small>
      </h3>
      <ol>
        {s.steps.map((step) => (
          <li
            key={step.id}
            className={
              step.status + (step.componentId && step.componentId === selected ? " selected" : "") + " t-" + step.tool
            }
            onClick={() => step.componentId && onSelect(step.componentId)}
          >
            <div className="cb-step-title">
              {step.status === "error" && <TriangleAlert size={14} />}
              {step.tool === "ask_user" && <CircleHelp size={14} />}
              <span>{step.status === "skipped" ? T("已跳过：", "Skipped: ") + step.tool : step.title}</span>
            </div>
            {step.detail && <p>{step.detail}</p>}
            {step.sheets.length > 0 && (
              <div className="cb-sheets">
                {step.sheets.map((x) => (
                  <span key={x}>{x}</span>
                ))}
              </div>
            )}
          </li>
        ))}
        <li ref={end} className="cb-end" />
      </ol>
    </div>
  );
}

function QuestionCard({
  s,
  agent,
  T,
  onSelect,
}: {
  s: Session;
  agent: CoBuildAgent;
  T: (zh: string, en: string) => string;
  onSelect: (id: string | undefined) => void;
}) {
  const q = pendingQuestion(s)!;
  const [other, setOther] = useState("");
  // Point at the component the question is about while it is open, then let go of it.
  useEffect(() => {
    if (!q.componentIds[0]) return;
    onSelect(q.componentIds[0]);
    return () => onSelect(undefined);
  }, [q.toolUseId]);
  return (
    <section className="cb-question" aria-live="polite">
      <p className="cb-eyebrow">
        <CircleHelp size={16} /> {T("AI 需要你决定", "The AI needs your decision")}
      </p>
      <h2>{q.question}</h2>
      <p className="cb-why">{q.why}</p>
      {q.sheets.length > 0 && (
        <div className="cb-sheets">
          {q.sheets.map((x) => (
            <span key={x}>{x}</span>
          ))}
        </div>
      )}
      <div className="cb-options">
        {q.options.map((o, i) => (
          <button key={o.id} onClick={() => agent.answer({ optionId: o.id })} className={i === 0 ? "first" : ""}>
            <b>{o.label}</b>
            {o.detail && <span>{o.detail}</span>}
          </button>
        ))}
      </div>
      <form
        className="cb-other"
        onSubmit={(e) => {
          e.preventDefault();
          if (other.trim()) agent.instruct(other);
          setOther("");
        }}
      >
        <input
          value={other}
          onChange={(e) => setOther(e.target.value)}
          placeholder={T("都不对？直接写你的要求", "None of these? Write what you want instead")}
        />
        <button disabled={!other.trim()}>
          <Send size={14} />
        </button>
      </form>
    </section>
  );
}

function ComponentCard({
  c,
  agent,
  T,
  s,
}: {
  s: Session;
  c: Component;
  agent: CoBuildAgent;
  T: (zh: string, en: string) => string;
}) {
  const review = c.confidence < 0.7 && c.status === "proposed";
  return (
    <section className={"cb-component" + (review ? " review" : "")}>
      <div className="cb-component-head">
        <h3>{c.label}</h3>
        <span className={"cb-badge " + c.status}>
          {
            { proposed: T("AI 提出", "Proposed"), confirmed: T("已确认", "Confirmed"), edited: T("已修改", "Edited") }[
              c.status
            ]
          }
        </span>
      </div>
      <table>
        <tbody>
          {Object.entries(c.params).map(([k, v]) => (
            <tr key={k}>
              <th>{paramNames[k] ? T(...paramNames[k]) : k}</th>
              <td>{String(v)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="cb-source">
        <FileText size={14} /> {c.source.sheets.join(", ") || "—"}
        {c.source.note && " · " + c.source.note}
      </p>
      <p className="cb-confidence">
        {T("AI 置信度", "AI confidence")} <meter min={0} max={1} low={0.7} optimum={1} value={c.confidence} />{" "}
        {Math.round(c.confidence * 100)}%
      </p>
      <ManualForm {...{ agent, c, T, s }} />
      {c.status !== "confirmed" && (
        <button onClick={() => agent.confirm(c.id)}>
          <Check size={14} /> {T("我核对过，确认", "I checked it — confirm")}
        </button>
      )}
    </section>
  );
}

function Conversation({
  s,
  agent,
  T,
  selected,
}: {
  s: Session;
  agent: CoBuildAgent;
  T: (zh: string, en: string) => string;
  selected?: Component;
}) {
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [s.chat.length]);
  const examples = selected
    ? ((
        {
          hanger: [T("把这根吊杆直径改成 2 英寸", "Make this hanger 2 in diameter")],
          cable: [T("主缆面积改成 12 平方英寸", "Cable area 12 in²")],
          loadCase: [T("活载改成 100 psf", "Live load 100 psf")],
          girder: [T("边梁换成 W27x84", "Use W27x84 girders")],
        } as Partial<Record<Component["kind"], string[]>>
      )[selected.kind] ?? [])
    : [
        T("所有吊杆直径改成 2 英寸", "Hanger diameter 2 in for all hangers"),
        T("边梁换成 W27x84", "Use W27x84 girders"),
        T("活载改成 100 psf", "Live load 100 psf"),
      ];
  const send = (value: string) => {
    if (!value.trim()) return;
    void agent.instruct(value, selected?.id);
    setText("");
  };
  return (
    <section className="cb-chat">
      <h3>
        <Bot size={16} /> {T("和 AI 对话", "Talk to the AI")}
      </h3>
      <div className="cb-messages">
        {s.chat.length === 0 && (
          <p className="cb-empty">
            {T(
              "建模过程中随时可以暂停，然后在下面写指令。AI 会丢掉还没执行的步骤，按你的要求重新安排。",
              "Pause at any time and write an instruction below. The AI drops the steps it had not yet run and re-plans around what you said.",
            )}
          </p>
        )}
        {s.chat.map((m, i) => (
          <div key={i} className={"cb-msg " + m.from}>
            {m.componentId && <span className="cb-tag">{m.componentId}</span>}
            {m.text}
          </div>
        ))}
        {s.summary && <div className="cb-msg agent summary">{s.summary}</div>}
        <div ref={end} />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        {selected && <span className="cb-tag">{T("针对 ", "About ") + selected.label}</span>}
        <textarea
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send(text);
            }
          }}
          placeholder={
            s.status === "running"
              ? T("发送会先打断 AI 当前的计划", "Sending interrupts the AI's current plan")
              : T("告诉 AI 要改什么…", "Tell the AI what to change…")
          }
        />
        <div className="cb-examples">
          {examples.map((x) => (
            <button type="button" key={x} onClick={() => setText(x)}>
              {x}
            </button>
          ))}
          <button type="submit" className="cb-primary" disabled={!text.trim()}>
            <Send size={14} /> {T("发送", "Send")}
          </button>
        </div>
      </form>
    </section>
  );
}

function Analysis({
  runs,
  T,
  loadCase,
  setLoadCase,
  index,
  baseline,
}: {
  index: number;
  baseline: number;
  runs: AnalysisRun[];
  T: (zh: string, en: string) => string;
  loadCase: LoadCaseName;
  setLoadCase: (l: LoadCaseName) => void;
}) {
  const current = runs[index - 1];
  const base = runs[baseline - 1];
  const cur = current.results[loadCase];
  const prev = base?.results[loadCase];
  const rows = useMemo(() => {
    const max = (v: number[]) => Math.max(...v);
    return [
      [
        T("主缆最大拉力 (k)", "Max cable tension (k)"),
        max(cur.cableTensionK),
        prev && max(prev.cableTensionK),
        max([...reference.tensionK[loadCase]]),
      ],
      [
        T("主缆最大位移 (in)", "Max cable displacement (in)"),
        max(cur.cableDisplacementIn),
        prev && max(prev.cableDisplacementIn),
        max([...reference.displacementIn[loadCase]]),
      ],
      [T("吊杆最大拉力 (k)", "Max hanger force (k)"), max(cur.hangerForceK), prev && max(prev.hangerForceK), undefined],
      [
        T("边梁最大弯矩 (k·ft)", "Max girder moment (k·ft)"),
        cur.maxGirderMomentKft,
        prev?.maxGirderMomentKft,
        undefined,
      ],
    ] as [string, number, number | undefined, number | undefined][];
  }, [cur, prev, loadCase, T]);
  const fmt = (v: number | undefined, d = 2) => (v === undefined ? "—" : v.toFixed(d));
  return (
    <section className="cb-analysis">
      <div className="cb-analysis-head">
        <h3>{T("分析结果与对比", "Results and comparison")}</h3>
        <div className="cb-seg">
          {(["DL", "SIDL+LL", "TL"] as LoadCaseName[]).map((l) => (
            <button key={l} className={l === loadCase ? "on" : ""} onClick={() => setLoadCase(l)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <div className="cb-analysis-body">
        <TensionChart
          cur={cur.cableTensionK}
          prev={prev?.cableTensionK}
          ref_={[...reference.tensionK[loadCase]]}
          T={T}
        />
        <div className="cb-table-wrap">
          <table className="cb-table cb-results">
            <thead>
              <tr>
                <th />
                <th title={current.label}>
                  V{index} {short(current.label)}
                </th>
                <th title={base?.label}>{base ? "V" + baseline + " " + short(base.label) : "—"}</th>
                <th>{T("变化", "Change")}</th>
                <th>S1.04</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([name, a, b, r]) => {
                const delta = b === undefined ? undefined : a - b;
                return (
                  <tr key={name}>
                    <th>{name}</th>
                    <td data-label={"V" + index}>{fmt(a)}</td>
                    <td data-label={base ? "V" + baseline : "—"}>{fmt(b)}</td>
                    <td
                      data-label={T("变化", "Change")}
                      className={delta === undefined || Math.abs(delta) < 1e-6 ? "" : delta > 0 ? "up" : "down"}
                    >
                      {delta === undefined
                        ? "—"
                        : (delta > 0 ? "+" : "") +
                          delta.toFixed(2) +
                          (b ? " (" + ((delta / b) * 100).toFixed(2) + "%)" : "")}
                    </td>
                    <td data-label="S1.04">{fmt(r)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      <p className="cb-caveat">
        {T(
          "单索面二维线性模型：主缆为考虑初始拉力几何刚度的桁架单元，吊杆为桁架，边梁为梁单元；只施加吊杆处集中荷载，不计主缆和边梁自重。S1.04 为设计院结果，仅作参照，差异需要工程师判断。",
          "2D linear model of one cable plane: the cable is truss elements with geometric stiffness from its tension, hangers are trusses, the girder is beam elements; loads are point loads at the hangers; cable and girder self-weight are not included. S1.04 is the design office's result, shown for reference only; differences need an engineer's judgement.",
        )}
      </p>
    </section>
  );
}

const short = (label: string) => (label.length > 16 ? label.slice(0, 15) + "…" : label);

function TensionChart({
  cur,
  prev,
  ref_,
  T,
}: {
  cur: number[];
  prev?: number[];
  ref_: number[];
  T: (zh: string, en: string) => string;
}) {
  const W = 360,
    H = 170,
    pad = { l: 36, r: 8, t: 10, b: 24 };
  const all = [...cur, ...(prev ?? []), ...ref_];
  const top = Math.ceil(Math.max(...all) / 20) * 20,
    bottom = Math.max(0, Math.floor(Math.min(...all) / 20) * 20 - 20);
  const x = (i: number, n: number) => pad.l + (i / (n - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - bottom) / (top - bottom)) * (H - pad.t - pad.b);
  const path = (v: number[]) =>
    v.map((p, i) => (i ? "L" : "M") + x(i, v.length).toFixed(1) + "," + y(p).toFixed(1)).join("");
  const ticks = [bottom, (bottom + top) / 2, top];
  return (
    <figure className="cb-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={T("主缆各段拉力", "Cable tension by segment")}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="grid" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end">
              {t}
            </text>
          </g>
        ))}
        {reference.tensionSegments.map((name, i) => (
          <text key={name} x={x(i, ref_.length)} y={H - 6} textAnchor="middle">
            {name}
          </text>
        ))}
        <path d={path(ref_)} className="ref" />
        {prev && <path d={path(prev)} className="prev" />}
        <path d={path(cur)} className="cur" />
        {cur.map((v, i) => (
          <circle key={i} cx={x(i, cur.length)} cy={y(v)} r={2.6} className="cur-dot" />
        ))}
      </svg>
      <figcaption>
        <span>
          <i className="cur" />
          {T("本次", "This run")}
        </span>
        {prev && (
          <span>
            <i className="prev" />
            {T("对比版本", "Compared run")}
          </span>
        )}
        <span>
          <i className="ref" />
          S1.04
        </span>
        <span>{T("主缆各段拉力 (k)", "Cable tension by segment (k)")}</span>
      </figcaption>
    </figure>
  );
}
