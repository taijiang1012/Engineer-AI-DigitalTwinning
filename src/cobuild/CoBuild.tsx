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

const Scene = lazy(() => import("./Scene"));

type Setup = { transport: "offline" | "claude" | "local"; mode: "personal" | "trial"; credential: string; pdf?: { name: string; data: string } };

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

const paramNames: Record<string, [string, string]> = {
  x: ["位置 x (ft)", "Position x (ft)"], side: ["端", "End"], widthFt: ["宽 (ft)", "Width (ft)"], heightFt: ["高 (ft)", "Height (ft)"],
  areaIn2: ["面积 (in²)", "Area (in²)"], diameterIn: ["直径 (in)", "Diameter (in)"], Eksi: ["E (ksi)", "E (ksi)"],
  anchorWestX: ["西锚 x (ft)", "West anchor x (ft)"], anchorWestY: ["西锚高 (ft)", "West anchor y (ft)"],
  anchorEastX: ["东锚 x (ft)", "East anchor x (ft)"], anchorEastY: ["东锚高 (ft)", "East anchor y (ft)"],
  cableY: ["主缆高 (ft)", "Cable height (ft)"], section: ["截面", "Section"], Ain2: ["A (in²)", "A (in²)"], IxIn4: ["Ix (in⁴)", "Ix (in⁴)"],
  xStart: ["起点 (ft)", "Start (ft)"], xEnd: ["终点 (ft)", "End (ft)"], spacingFt: ["间距 (ft)", "Spacing (ft)"], count: ["数量", "Count"],
  slabPsf: ["楼板 (psf)", "Slab (psf)"], concrete: ["混凝土", "Concrete"], type: ["类型", "Type"],
  dlPerHangerK: ["DL / 吊杆 (k)", "DL per hanger (k)"], sidlLlPerHangerK: ["SIDL+LL / 吊杆 (k)", "SIDL+LL per hanger (k)"],
};

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export default function CoBuild() {
  const { locale } = useLanguage();
  const en = locale === "en";
  const T = (zh: string, en_: string) => (en ? en_ : zh);
  const { dark } = useTheme();
  const localReady = Boolean(savedSetup()?.agents.claude?.ok && storedKey());
  const [setup, setSetup] = useState<Setup>({ transport: localReady ? "local" : "offline", mode: "personal", credential: "" });
  const [agent, setAgent] = useState<CoBuildAgent | null>(null);
  const [selected, setSelected] = useState<string>();
  const [fitKey, setFitKey] = useState(0);

  const start = () => {
    const transport: Transport = setup.transport === "offline"
      ? offlineAgent(en ? "en" : "zh-CN")
      : setup.transport === "local"
      ? localClaudeTransport({ key: storedKey(), locale: en ? "en" : "zh-CN", pdf: setup.pdf! })
      : claudeTransport({ mode: setup.mode, credential: setup.credential, locale: en ? "en" : "zh-CN", pdf: setup.pdf! });
    const next = new CoBuildAgent(transport, { locale: en ? "en" : "zh-CN" });
    setAgent(next);
    setSelected(undefined);
    setFitKey((k) => k + 1);
    void next.start();
  };
  const reset = () => { agent?.pause(); setAgent(null); setSelected(undefined); };

  return (
    <div className="cb-app">
      <WorkbenchHeader />
      {agent ? <Studio key={String(fitKey)} agent={agent} T={T} dark={dark} selected={selected} setSelected={setSelected} fitKey={fitKey} onReset={reset} />
        : <SetupCard T={T} setup={setup} setSetup={setSetup} onStart={start} localReady={localReady} />}
    </div>
  );
}

function SetupCard({ T, setup, setSetup, onStart, localReady }: { T: (zh: string, en: string) => string; setup: Setup; setSetup: (s: Setup) => void; onStart: () => void; localReady: boolean }) {
  const [reading, setReading] = useState(false);
  const ready = setup.transport === "offline" || (setup.transport === "local" ? !!setup.pdf && localReady : !!setup.pdf && setup.credential.trim().length > 0);
  const pdfInput = (
    <label>{T("结构图纸 PDF（10 MB 以内）", "Structural drawings PDF (10 MB or less)")}
      <input type="file" accept="application/pdf" onChange={async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setReading(true);
        try { setSetup({ ...setup, pdf: { name: file.name, data: await readFile(file) } }); } finally { setReading(false); }
      }} />
    </label>
  );
  return (
    <main className="cb-setup">
      <section>
        <p className="cb-eyebrow">{T("AI 协同建模", "AI Co-Build")}</p>
        <h1>{T("逐步组装人行悬索桥", "Assemble a suspension footbridge")}</h1>
        <p className="cb-lead">{T(
          "AI 读图后按阶段放置构件：主缆、吊杆、桥面、围护、支座与荷载，再运行分析。图纸缺失或矛盾时它会停下来给你选项；你也可以暂停后直接告诉它怎么改，或点选某个构件让它修改。每次修改后的分析结果都会和上一版以及设计院在 S1.04 给出的结果对比。",
          "The AI reads the drawings and places the bridge stage by stage: cable, hangers, deck, enclosure, supports and loads, then runs the analysis. When the drawings are missing a value or contradict themselves it stops and gives you options. You can pause and tell it what to change, or click a component and ask it to change that one. Every analysis is compared with the previous one and with the design office's results on sheet S1.04.")}</p>
        <figure className="cable-section">
          <figcaption>{T("主缆纵剖面", "Cable profile")} <code>S4.03</code></figcaption>
          <svg viewBox="-42 -19 84 25" role="img" aria-label={T("各吊杆处主缆相对桥面高度", "Cable heights above the deck at hanger stations")}>
            <path d="M-40 0H40" stroke="currentColor" strokeWidth=".4"/>
            {hangerX.map((x,i) => <g key={x}>
              <path d={`M${x} 0V${-cableHeight[i]}`} stroke="currentColor" strokeWidth=".22"/>
              <circle cx={x} cy={-cableHeight[i]} r=".48" fill="var(--wb-accent)"/>
              {[0,4,9].includes(i) && <text x={x} y="4" textAnchor="middle">{hangerGrid[i]}</text>}
            </g>)}
            <polyline points={hangerX.map((x,i)=>[x,-cableHeight[i]].join(",")).join(" ")} stroke="var(--wb-accent)" strokeWidth=".45" fill="none"/>
          </svg>
        </figure>
        <p className="cb-note">{T("示例工程：UIUC Hydrosystems 实验楼人行悬索桥（10 根吊杆，跨度约 95 ft）。", "Example: the pedestrian suspension bridge at the UIUC Hydrosystems Laboratory (10 hangers, about 95 ft).")}</p>
      </section>
      <section className="cb-card">
        <h2>{T("选择 AI", "Choose the AI")}</h2>
        <label className={"cb-choice" + (setup.transport === "offline" ? " on" : "")}>
          <input type="radio" checked={setup.transport === "offline"} onChange={() => setSetup({ ...setup, transport: "offline" })} />
          <span><b>{T("离线演示", "Offline demo")}</b>{T("不需要密钥。使用已从图纸整理出的数据，按固定步骤建模，会问 4 个图纸里确实存在的问题，只理解少数几类指令。", "No key needed. Uses values already taken from the drawings, follows a fixed plan, asks the 4 questions the drawings really leave open, and understands only a few kinds of instruction.")}</span>
        </label>
        <label className={"cb-choice" + (setup.transport === "local" ? " on" : "") + (localReady ? "" : " off")}>
          <input type="radio" checked={setup.transport === "local"} disabled={!localReady} onChange={() => setSetup({ ...setup, transport: "local" })} />
          <span><b>{T("我电脑上的 Claude Code", "Claude Code on my computer")}</b>{localReady
            ? T("通过一键部署连接，用你自己的 Claude 账号读图建模。Claude Code 在本机以无工具模式运行，只能读你上传的图纸、按格式回答。", "Connected through One-click setup; uses your own Claude account. Claude Code runs with no tools: it can only read the drawings you upload and answer in the required format.")
            : <>{T("先完成", "Complete ")}<a href="#/setup">{T("一键部署", "One-click setup")}</a>{T("并通过 Claude Code 测试。", " with a passing Claude Code test first.")}</>}</span>
        </label>
        {setup.transport === "local" && <div className="cb-fields">{pdfInput}</div>}
        <label className={"cb-choice" + (setup.transport === "claude" ? " on" : "")}>
          <input type="radio" checked={setup.transport === "claude"} onChange={() => setSetup({ ...setup, transport: "claude" })} />
          <span><b>{T("Claude（网站 API Key）", "Claude (site API key)")}</b>{T("Claude 直接读你上传的 PDF 图纸，自己决定步骤和提问，能处理任意文字指令。每一步都会调用一次 API。", "Claude reads the PDF you upload, plans its own steps and questions, and handles any instruction. Each step is one API call.")}</span>
        </label>
        {setup.transport === "claude" && (
          <div className="cb-fields">
            {pdfInput}
            <div className="cb-row">
              <label><input type="radio" checked={setup.mode === "personal"} onChange={() => setSetup({ ...setup, mode: "personal" })} /> {T("我的 Anthropic API Key", "My Anthropic API key")}</label>
              <label><input type="radio" checked={setup.mode === "trial"} onChange={() => setSetup({ ...setup, mode: "trial" })} /> {T("实验访问码", "Lab trial code")}</label>
            </div>
            <input type="password" autoComplete="off" placeholder={setup.mode === "personal" ? "sk-ant-…" : T("访问码", "Trial code")}
              value={setup.credential} onChange={(e) => setSetup({ ...setup, credential: e.target.value })} />
            <small>{T("密钥只随每一步请求发给本站服务器再转给 Anthropic，不会保存。", "The key goes with each step to this site's server and on to Anthropic; it is not stored.")}</small>
          </div>
        )}
        <button className="cb-primary" disabled={!ready || reading} onClick={onStart}><Play size={16} /> {T("开始建模", "Start building")}</button>
      </section>
    </main>
  );
}

function Studio({ agent, T, dark, selected, setSelected, fitKey, onReset }: {
  agent: CoBuildAgent; T: (zh: string, en: string) => string; dark: boolean;
  selected?: string; setSelected: (id: string | undefined) => void; fitKey: number; onReset: () => void;
}) {
  const s = useSyncExternalStore(agent.subscribe, agent.getState);
  const [focusResults, setFocusResults] = useState(false);
  const [viewReset, setViewReset] = useState(0);
  const [showDeformed, setShowDeformed] = useState(true);
  const [loadCase, setLoadCase] = useState<LoadCaseName>("TL");
  const question = pendingQuestion(s);
  const component = s.model.components.find((c) => c.id === selected);
  const lastRun = s.runs.at(-1);
  const select = (id: string | undefined) => { setFocusResults(false); setSelected(id); if (id) agent.note("select", { id }); };
  const scale = 100;
  const deformed = showDeformed && lastRun ? lastRun.results[loadCase].cableDisplacementIn.map((d) => d * scale) : undefined;
  const exportLog = () => {
    const blob = new Blob([JSON.stringify(agent.exportLog(), null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "cobuild-session-" + new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-") + ".json";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <main className="cb-studio">
      <div className="cb-command">
        <div role="status"><StatusPill s={s} T={T} /></div>
        <Controls s={s} agent={agent} T={T} onReset={onReset} onExport={exportLog} />
      </div>
      <Timeline s={s} T={T} />
      <aside className="cb-left">
        <Steps s={s} T={T} selected={selected} onSelect={select} />
      </aside>
      <section className={lastRun && focusResults ? "cb-center results-focus" : "cb-center"}>
        <div className="cb-view-tools">
          <select aria-label={T("选择构件", "Select component")} value={component?.id ?? ""}
            onChange={(e) => select(e.target.value || undefined)}>
            <option value="">{T("全部构件", "All components")} ({s.model.components.length})</option>
            {s.model.components.map(c => <option key={c.id} value={c.id}>{c.label} · {c.id}</option>)}
          </select>
          {lastRun && <button aria-pressed={focusResults} onClick={() => setFocusResults(v => !v)}>
            {focusResults ? T("返回模型", "Show model") : T("展开对比", "Expand results")}
          </button>}
          {!focusResults && <button onClick={() => setViewReset(v => v + 1)}><RotateCcw size={15}/>{T("重置视角", "Reset view")}</button>}
        </div>
        <div className="cb-viewport">
          <Suspense fallback={<StateCard title={T("正在加载三维视图…", "Loading 3D view…")} />}>
            <Scene model={s.model} selected={selected} onSelect={select} dark={dark} deformed={deformed} fitKey={fitKey + viewReset} />
          </Suspense>
          <div className="cb-overlay">

            {lastRun && <label className="cb-toggle"><input type="checkbox" checked={showDeformed} onChange={(e) => setShowDeformed(e.target.checked)} /> {T("显示变形（放大 100 倍，" + loadCase + "）", "Deformed cable (×100, " + loadCase + ")")}</label>}
          </div>
          <div className="cb-legend">
            <span><i className="sw review" />{T("待核对（AI 不确定）", "Needs review (AI unsure)")}</span>
            <span><i className="sw selected" />{T("已选中", "Selected")}</span>
            <span>{T("点击构件可选中", "Click a part to select it")}</span>
          </div>
        </div>
        {s.runs.length > 0 && <Analysis runs={s.runs} T={T} loadCase={loadCase} setLoadCase={setLoadCase} />}
      </section>
      <aside className="cb-right">
        {question && <QuestionCard key={question.toolUseId} s={s} agent={agent} T={T} onSelect={setSelected} />}
        {component && <ComponentCard c={component} agent={agent} T={T} />}
        <Conversation s={s} agent={agent} T={T} selected={component} />
      </aside>
    </main>
  );
}

function StatusPill({ s, T }: { s: Session; T: (zh: string, en: string) => string }) {
  const text = {
    idle: T("准备中", "Getting ready"),
    running: T("AI 正在建模：", "AI is building: ") + T(...stageNames[s.stage]),
    paused: T("已暂停 — 可以给 AI 指令", "Paused — you can give the AI an instruction"),
    awaiting_answer: T("等待你的回答", "Waiting for your answer"),
    done: T("完成", "Done"),
    error: T("出错：", "Error: ") + (s.error ?? ""),
  }[s.status];
  return <span className={"cb-pill " + s.status}>{s.status === "running" && <span className="cb-dot" />}{text}</span>;
}

function Controls({ s, agent, T, onReset, onExport }: { s: Session; agent: CoBuildAgent; T: (zh: string, en: string) => string; onReset: () => void; onExport: () => void }) {
  return (
    <div className="cb-controls">
      {s.status === "running"
        ? <button className="cb-primary" onClick={() => agent.pause()}><Pause size={16} /> {T("暂停", "Pause")}</button>
        : <button className="cb-primary" disabled={s.status !== "paused" && s.status !== "error"} onClick={() => agent.resume()}><Play size={16} /> {s.status === "error" ? T("重试", "Retry") : T("继续", "Continue")}</button>}
      <button onClick={onExport} title={T("导出交互记录（JSON，用于研究分析）", "Export the interaction log (JSON, for research)")}><Download size={16} /> {T("导出记录", "Export log")}</button>
      <button onClick={onReset}><RotateCcw size={16} /> {T("重新开始", "Start over")}</button>
    </div>
  );
}

function Timeline({ s, T }: { s: Session; T: (zh: string, en: string) => string }) {
  const current = stageList.indexOf(s.stage);
  return (
    <ol className="cb-timeline">
      {stageList.map((stage, i) => (
        <li key={stage} aria-current={i === current && s.status !== "done" ? "step" : undefined} className={i < current || s.status === "done" ? "done" : i === current ? "now" : ""}>
          <span>{i < current || s.status === "done" ? <Check size={14}/> : i + 1}</span>{T(...stageNames[stage])}
        </li>
      ))}
    </ol>
  );
}

function Steps({ s, T, selected, onSelect }: { s: Session; T: (zh: string, en: string) => string; selected?: string; onSelect: (id: string) => void }) {
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [s.steps.length]);
  return (
    <div className="cb-steps">
      <h3>{T("AI 的每一步", "Every step the AI took")} <small>{s.steps.filter((x) => x.status === "done").length}</small></h3>
      <ol>
        {s.steps.map((step) => (
          <li key={step.id} className={step.status + (step.componentId && step.componentId === selected ? " selected" : "") + " t-" + step.tool}
            onClick={() => step.componentId && onSelect(step.componentId)}>
            <div className="cb-step-title">
              {step.status === "error" && <TriangleAlert size={14} />}
              {step.tool === "ask_user" && <CircleHelp size={14} />}
              <span>{step.status === "skipped" ? T("已跳过：", "Skipped: ") + step.tool : step.title}</span>
            </div>
            {step.detail && <p>{step.detail}</p>}
            {step.sheets.length > 0 && <div className="cb-sheets">{step.sheets.map((x) => <span key={x}>{x}</span>)}</div>}
          </li>
        ))}
        <li ref={end} className="cb-end" />
      </ol>
    </div>
  );
}

function QuestionCard({ s, agent, T, onSelect }: { s: Session; agent: CoBuildAgent; T: (zh: string, en: string) => string; onSelect: (id: string | undefined) => void }) {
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
      <p className="cb-eyebrow"><CircleHelp size={16} /> {T("AI 需要你决定", "The AI needs your decision")}</p>
      <h2>{q.question}</h2>
      <p className="cb-why">{q.why}</p>
      {q.sheets.length > 0 && <div className="cb-sheets">{q.sheets.map((x) => <span key={x}>{x}</span>)}</div>}
      <div className="cb-options">
        {q.options.map((o, i) => (
          <button key={o.id} onClick={() => agent.answer({ optionId: o.id })} className={i === 0 ? "first" : ""}>
            <b>{o.label}</b>{o.detail && <span>{o.detail}</span>}
          </button>
        ))}
      </div>
      <form className="cb-other" onSubmit={(e) => { e.preventDefault(); if (other.trim()) agent.instruct(other); setOther(""); }}>
        <input value={other} onChange={(e) => setOther(e.target.value)} placeholder={T("都不对？直接写你的要求", "None of these? Write what you want instead")} />
        <button disabled={!other.trim()}><Send size={14} /></button>
      </form>
    </section>
  );
}

function ComponentCard({ c, agent, T }: { c: Component; agent: CoBuildAgent; T: (zh: string, en: string) => string }) {
  const review = c.confidence < 0.7 && c.status === "proposed";
  return (
    <section className={"cb-component" + (review ? " review" : "")}>
      <div className="cb-component-head">
        <h3>{c.label}</h3>
        <span className={"cb-badge " + c.status}>{{ proposed: T("AI 提出", "Proposed"), confirmed: T("已确认", "Confirmed"), edited: T("已修改", "Edited") }[c.status]}</span>
      </div>
      <table>
        <tbody>
          {Object.entries(c.params).map(([k, v]) => <tr key={k}><th>{paramNames[k] ? T(...paramNames[k]) : k}</th><td>{String(v)}</td></tr>)}
        </tbody>
      </table>
      <p className="cb-source"><FileText size={14} /> {c.source.sheets.join(", ") || "—"}{c.source.note && " · " + c.source.note}</p>
      <p className="cb-confidence">{T("AI 置信度", "AI confidence")} <meter min={0} max={1} low={0.7} optimum={1} value={c.confidence} /> {Math.round(c.confidence * 100)}%</p>
      {c.status !== "confirmed" && <button onClick={() => agent.confirm(c.id)}><Check size={14} /> {T("我核对过，确认", "I checked it — confirm")}</button>}
    </section>
  );
}

function Conversation({ s, agent, T, selected }: { s: Session; agent: CoBuildAgent; T: (zh: string, en: string) => string; selected?: Component }) {
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [s.chat.length]);
  const examples = selected
    ? [T("把这根吊杆直径改成 2 英寸", "Make this hanger 2 in diameter")]
    : [T("所有吊杆直径改成 2 英寸", "Hanger diameter 2 in for all hangers"), T("边梁换成 W27x84", "Use W27x84 girders"), T("活载改成 100 psf", "Live load 100 psf")];
  const send = (value: string) => { if (!value.trim()) return; void agent.instruct(value, selected?.id); setText(""); };
  return (
    <section className="cb-chat">
      <h3><Bot size={16} /> {T("和 AI 对话", "Talk to the AI")}</h3>
      <div className="cb-messages">
        {s.chat.length === 0 && <p className="cb-empty">{T("建模过程中随时可以暂停，然后在下面写指令。AI 会丢掉还没执行的步骤，按你的要求重新安排。", "Pause at any time and write an instruction below. The AI drops the steps it had not yet run and re-plans around what you said.")}</p>}
        {s.chat.map((m, i) => (
          <div key={i} className={"cb-msg " + m.from}>
            {m.componentId && <span className="cb-tag">{m.componentId}</span>}
            {m.text}
          </div>
        ))}
        {s.summary && <div className="cb-msg agent summary">{s.summary}</div>}
        <div ref={end} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); send(text); }}>
        {selected && <span className="cb-tag">{T("针对 ", "About ") + selected.label}</span>}
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }}
          placeholder={s.status === "running" ? T("发送会先打断 AI 当前的计划", "Sending interrupts the AI's current plan") : T("告诉 AI 要改什么…", "Tell the AI what to change…")} />
        <div className="cb-examples">
          {examples.map((x) => <button type="button" key={x} onClick={() => setText(x)}>{x}</button>)}
          <button type="submit" className="cb-primary" disabled={!text.trim()}><Send size={14} /> {T("发送", "Send")}</button>
        </div>
      </form>
    </section>
  );
}

function Analysis({ runs, T, loadCase, setLoadCase }: { runs: AnalysisRun[]; T: (zh: string, en: string) => string; loadCase: LoadCaseName; setLoadCase: (l: LoadCaseName) => void }) {
  const [pick, setPick] = useState<number>(-1);
  const current = runs.at(-1)!;
  const base = pick >= 0 ? runs[pick] : runs.length > 1 ? runs[runs.length - 2] : undefined;
  const cur = current.results[loadCase];
  const prev = base?.results[loadCase];
  const rows = useMemo(() => {
    const max = (v: number[]) => Math.max(...v);
    return [
      [T("主缆最大拉力 (k)", "Max cable tension (k)"), max(cur.cableTensionK), prev && max(prev.cableTensionK), max([...reference.tensionK[loadCase]])],
      [T("主缆最大位移 (in)", "Max cable displacement (in)"), max(cur.cableDisplacementIn), prev && max(prev.cableDisplacementIn), max([...reference.displacementIn[loadCase]])],
      [T("吊杆最大拉力 (k)", "Max hanger force (k)"), max(cur.hangerForceK), prev && max(prev.hangerForceK), undefined],
      [T("边梁最大弯矩 (k·ft)", "Max girder moment (k·ft)"), cur.maxGirderMomentKft, prev?.maxGirderMomentKft, undefined],
    ] as [string, number, number | undefined, number | undefined][];
  }, [cur, prev, loadCase, T]);
  const fmt = (v: number | undefined, d = 2) => (v === undefined ? "—" : v.toFixed(d));
  return (
    <section className="cb-analysis">
      <div className="cb-analysis-head">
        <h3>{T("分析结果与对比", "Results and comparison")}</h3>
        <div className="cb-seg">{(["DL", "SIDL+LL", "TL"] as LoadCaseName[]).map((l) => <button key={l} className={l === loadCase ? "on" : ""} onClick={() => setLoadCase(l)}>{l}</button>)}</div>
        {runs.length > 1 && (
          <select value={pick} onChange={(e) => setPick(Number(e.target.value))} aria-label={T("对比基准", "Compare with")}>
            <option value={-1}>{T("对比：上一次", "Compare with: previous run")}</option>
            {runs.slice(0, -1).map((r, i) => <option key={r.id + i} value={i}>{T("对比：", "Compare with: ") + "#" + (i + 1) + " " + r.label}</option>)}
          </select>
        )}
      </div>
      <div className="cb-analysis-body">
        <TensionChart cur={cur.cableTensionK} prev={prev?.cableTensionK} ref_={[...reference.tensionK[loadCase]]} T={T} />
        <div className="cb-table-wrap"><table className="cb-table">
          <thead><tr><th /><th title={current.label}>#{runs.length} {short(current.label)}</th><th title={base?.label}>{base ? "#" + (runs.indexOf(base) + 1) + " " + short(base.label) : "—"}</th><th>{T("变化", "Change")}</th><th>S1.04</th></tr></thead>
          <tbody>
            {rows.map(([name, a, b, r]) => {
              const delta = b === undefined ? undefined : a - b;
              return <tr key={name}><th>{name}</th><td>{fmt(a)}</td><td>{fmt(b)}</td>
                <td className={delta === undefined || Math.abs(delta) < 1e-6 ? "" : delta > 0 ? "up" : "down"}>{delta === undefined ? "—" : (delta > 0 ? "+" : "") + delta.toFixed(2) + (b ? " (" + ((delta / b) * 100).toFixed(1) + "%)" : "")}</td>
                <td>{fmt(r)}</td></tr>;
            })}
          </tbody>
        </table></div>
      </div>
      <p className="cb-caveat">{T(
        "单索面二维线性模型：主缆为考虑初始拉力几何刚度的桁架单元，吊杆为桁架，边梁为梁单元；只施加吊杆处集中荷载，不计主缆和边梁自重。S1.04 为设计院结果，仅作参照，差异需要工程师判断。",
        "2D linear model of one cable plane: the cable is truss elements with geometric stiffness from its tension, hangers are trusses, the girder is beam elements; loads are point loads at the hangers; cable and girder self-weight are not included. S1.04 is the design office's result, shown for reference only; differences need an engineer's judgement.")}</p>
    </section>
  );
}

const short = (label: string) => (label.length > 16 ? label.slice(0, 15) + "…" : label);

function TensionChart({ cur, prev, ref_, T }: { cur: number[]; prev?: number[]; ref_: number[]; T: (zh: string, en: string) => string }) {
  const W = 360, H = 170, pad = { l: 36, r: 8, t: 10, b: 24 };
  const all = [...cur, ...(prev ?? []), ...ref_];
  const top = Math.ceil(Math.max(...all) / 20) * 20, bottom = Math.max(0, Math.floor(Math.min(...all) / 20) * 20 - 20);
  const x = (i: number, n: number) => pad.l + (i / (n - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - bottom) / (top - bottom)) * (H - pad.t - pad.b);
  const path = (v: number[]) => v.map((p, i) => (i ? "L" : "M") + x(i, v.length).toFixed(1) + "," + y(p).toFixed(1)).join("");
  const ticks = [bottom, (bottom + top) / 2, top];
  return (
    <figure className="cb-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={T("主缆各段拉力", "Cable tension by segment")}>
        {ticks.map((t) => <g key={t}><line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="grid" /><text x={pad.l - 6} y={y(t) + 4} textAnchor="end">{t}</text></g>)}
        {reference.tensionSegments.map((name, i) => <text key={name} x={x(i, ref_.length)} y={H - 6} textAnchor="middle">{name}</text>)}
        <path d={path(ref_)} className="ref" />
        {prev && <path d={path(prev)} className="prev" />}
        <path d={path(cur)} className="cur" />
        {cur.map((v, i) => <circle key={i} cx={x(i, cur.length)} cy={y(v)} r={2.6} className="cur-dot" />)}
      </svg>
      <figcaption>
        <span><i className="cur" />{T("本次", "This run")}</span>
        {prev && <span><i className="prev" />{T("对比版本", "Compared run")}</span>}
        <span><i className="ref" />S1.04</span>
        <span>{T("主缆各段拉力 (k)", "Cable tension by segment (k)")}</span>
      </figcaption>
    </figure>
  );
}
