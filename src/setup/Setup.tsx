import React, { useEffect, useMemo, useSyncExternalStore } from "react";
import { useNavigate } from "react-router-dom";
import { Bot, Check, CircleAlert, Cpu, Download, Link2, Loader2, Play, RefreshCw, Rocket, Square, Terminal, TriangleAlert, Upload, Wrench } from "lucide-react";
import WorkbenchHeader from "../design/WorkbenchHeader";
import { useLanguage } from "../design/Language";
import { browserConnector, installerFor, isPreview, previewOrigin, siteOrigin, storedKey, type AgentName } from "./connector";
import { saveSetup, savedSetup, SetupRunner, stepOrder, type Step, type StepId } from "./runner";
import "./setup.css";

type T = (zh: string, en: string) => string;

const titles: Record<StepId, [string, string, string, string]> = {
  connector: ["本机助手", "Local helper", "让网页能和这台电脑通信的小程序，只需安装一次，之后开机自动运行。", "A small program that lets this page talk to your computer. Install once; it starts with the computer."],
  pair: ["配对这个浏览器", "Pair this browser", "只有配对过的浏览器才能使用这台电脑。", "Only a paired browser can use this computer."],
  ai: ["AI 测试", "AI test", "向本机的 Claude Code 或 Codex 发一个问题，检查能否正确回答。", "Sends a question to Claude Code or Codex on this computer and checks the answer."],
  abaqus: ["Abaqus 测试", "Abaqus test", "用 Abaqus 实际求解一个小梁模型，确认程序和许可证可用。", "Solves a small beam model in Abaqus to confirm the program and the licence work."],
};

function statusText(id: StepId, step: Step, T: T, installer: ReturnType<typeof installerFor>) {
  const map: Record<string, string> = {
    "": T("等待", "Waiting"),
    probing: T("正在查找本机助手…", "Looking for the local helper…"),
    missing: isPreview
      ? T("没找到预览助手。在本仓库终端运行 npm run helper:preview（只接受 " + previewOrigin + "，端口 8790，单独配对），启动后这里会自动继续。", "Preview helper not found. In this repository run npm run helper:preview (accepts only " + previewOrigin + " on port 8790, with its own pairing). This page continues by itself.")
      : installer?.os === "mac"
      ? T("没找到本机助手。下载后解压，右键 Install-Mac.command 选“打开”。装好后这里会自动继续。", "Not found. Download and unzip, then right-click Install-Mac.command and choose Open. This page continues by itself.")
      : installer?.os === "windows"
      ? T("没找到本机助手。下载后双击 Enable-Modeling.cmd（Windows 提示时选“更多信息 → 仍要运行”）。装好后这里会自动继续。", "Not found. Download and double-click Enable-Modeling.cmd (if Windows warns, choose More info → Run anyway). This page continues by itself.")
      : T("请在要运行模型的 Windows 或 Mac 电脑上打开本页。", "Open this page on the Windows or Mac computer that will run the models."),
    outdated: isPreview
      ? T("预览助手版本较旧（" + (step.detail || "未知") + "），请停止后重新运行 npm run helper:preview。", "The preview helper is out of date (" + (step.detail || "unknown") + "). Stop it and run npm run helper:preview again.")
      : T("本机助手版本较旧（" + (step.detail || "未知") + "），请下载新版安装程序运行一次，会自动替换。", "The local helper is out of date (" + (step.detail || "unknown") + "). Download and run the new installer once; it replaces the old one."),
    timeout: T("等待安装超时。", "Timed out waiting for the installer."),
    ready: T("已连接，版本 ", "Connected, build ") + (step.detail ?? ""),
    checking: T("正在检查…", "Checking…"),
    approve: T("请在这台电脑弹出的窗口里点“允许”。", "Click Allow in the window that opened on this computer."),
    declined: T("配对没有完成（被拒绝或超时）。", "Pairing did not complete (declined or timed out)."),
    paired: T("已配对：", "Paired with ") + (step.detail ?? ""),
    waitingSignin: T("请在弹出的浏览器页面完成登录，完成后自动测试。", "Finish signing in on the page that opened; the test runs afterwards."),
    testing: T("正在测试 ", "Testing ") + (step.detail === "codex" ? "Codex" : "Claude Code") + T("（约 10–60 秒）…", " (about 10–60 s)…"),
    passed: T("通过：", "Passed: ") + (step.detail ?? "").split(",").map((a) => (a === "codex" ? "Codex" : "Claude Code")).join("、"),
    testFailed: T("AI 没有正确回答：", "The AI did not answer correctly: ") + (step.detail ?? ""),
    noAgent: T("没有已登录的 Claude Code 或 Codex。可以在下面登录；不登录也能用网站的 API Key 模式。", "No signed-in Claude Code or Codex. Sign in below, or use the site's API-key mode instead."),
    notFound: T("没有检测到 Abaqus（可选）。不装也能用浏览器里的分析。", "Abaqus not found (optional). The in-browser analysis works without it."),
    solving: T("正在用 Abaqus 求解小模型（约 30 秒–2 分钟，会占用一个许可证）…", "Solving a small model in Abaqus (about 30 s–2 min, uses one licence)…"),
    solved: T("求解成功：前三阶频率 ", "Solved: first three frequencies ") + (step.detail ?? ""),
    solveFailed: T("求解失败：", "Solve failed: ") + (step.detail ?? ""),
  };
  return map[step.code] ?? step.code;
}

function StepIcon({ status }: { status: Step["status"] }) {
  if (status === "running") return <Loader2 className="su-spin" size={20} />;
  if (status === "ok") return <Check size={20} />;
  if (status === "action") return <CircleAlert size={20} />;
  if (status === "warn") return <TriangleAlert size={20} />;
  if (status === "fail") return <TriangleAlert size={20} />;
  return <span className="su-dot" />;
}

export default function Setup() {
  const { locale } = useLanguage();
  const T: T = (zh, en) => (locale === "en" ? en : zh);
  const navigate = useNavigate();
  const runner = useMemo(() => new SetupRunner(browserConnector, { getKey: storedKey, save: saveSetup }), []);
  const state = useSyncExternalStore(runner.subscribe, runner.getState);
  const previous = useMemo(savedSetup, [state.result]);
  const installer = installerFor(navigator.platform || navigator.userAgent);
  const wrongOrigin = location.origin !== siteOrigin && !isPreview;
  useEffect(() => () => runner.cancel(), [runner]);

  const download = () => {
    if (!installer) return;
    const link = document.createElement("a");
    link.href = "/abaqus/" + installer.file;
    link.download = installer.file;
    link.click();
  };
  const login = async (agent: AgentName) => {
    try { await runner.login(agent); } finally { void runner.run(["ai"]); }
  };
  const result = state.result;
  const started = stepOrder.some((id) => state.steps[id].status !== "idle");

  return (
    <div className="su-app">
      <WorkbenchHeader />
      <main className="su-main">
        <section className="su-intro">
          <p className="su-eyebrow"><Rocket size={16} /> {T("一键部署", "One-click setup")}</p>
          <h1>{T("检查本机 AI 与 Abaqus", "Check your local AI and Abaqus setup")}</h1>
          <p>{T(
            "点一下，页面会依次检查本机助手、配对浏览器、让 Claude Code 或 Codex 回答一个测试问题、用 Abaqus 解一个小模型。只有需要你动手的地方才会停下来：第一次要运行安装程序、在电脑上点允许、登录 AI 账号。",
            "One click checks the local helper, pairs this browser, asks Claude Code or Codex a test question and solves a small model in Abaqus. It only stops where you need to act: running the installer the first time, clicking Allow on the computer, signing in to the AI.")}</p>
          <p className="su-note">{T(
            "网页本身不能安装软件或启动电脑上的程序，所以第一次需要你运行一次安装程序。浏览器如果询问“允许访问本地网络/本机设备”，请选择允许。",
            "A web page cannot install software or start programs on your computer, so the first time you run the installer yourself. If the browser asks to allow access to devices on your local network, allow it.")}</p>
          {isPreview && <p className="su-note"><Terminal size={16} /> {T(
            "本地预览：请勿运行正式安装程序。在本仓库终端运行 npm run helper:preview，它只接受 " + previewOrigin + "（端口 8790），配对与正式站点分开保存。",
            "Local preview: do not run the production installer. In this repository run npm run helper:preview; it only accepts " + previewOrigin + " (port 8790) and keeps its pairing separate from the deployed site.")}</p>}
          {wrongOrigin && <p className="su-warn"><TriangleAlert size={16} /> {T("当前不是正式站点，本机助手只接受来自 " + siteOrigin + " 的请求，所以这里的检测不会成功。", "This is not the deployed site. The local helper only accepts requests from " + siteOrigin + ", so checks here will not succeed.")}</p>}
          <div className="su-actions">
            {state.running
              ? <button onClick={() => runner.cancel()}><Square size={16} /> {T("停止", "Stop")}</button>
              : <button className="su-primary" onClick={() => void runner.run()}>{started || previous ? <RefreshCw size={18} /> : <Play size={18} />} {started || previous ? T("重新检测", "Run checks again") : T("一键部署", "Set up now")}</button>}
            {previous && !started && <span className="su-prev">{T("上次通过：", "Last passed: ")}{new Date(previous.at).toLocaleString()}</span>}
          </div>
        </section>

        <ol className="su-steps">
          {stepOrder.map((id, i) => {
            const step = state.steps[id];
            return (
              <li key={id} className={"su-step " + step.status}>
                <div className="su-icon"><StepIcon status={step.status} /></div>
                <div className="su-body">
                  <h2><span>{i + 1}</span>{T(titles[id][0], titles[id][1])}</h2>
                  <p className="su-what">{T(titles[id][2], titles[id][3])}</p>
                  {step.status !== "idle" && <p className="su-status" role="status">{statusText(id, step, T, installer)}</p>}
                  {id === "connector" && (step.action === "install" || step.action === "update") && (isPreview
                    ? <p className="su-note"><Terminal size={16} /> <code>npm run helper:preview</code></p>
                    : installer && <button className="su-primary" onClick={download}><Download size={16} /> {T("下载安装程序", "Download installer")} ({installer.file})</button>
                  )}
                  {id === "ai" && state.tools && (step.status === "warn" || step.status === "fail" || step.status === "ok") && (
                    <div className="su-agents">
                      {(["claude", "codex"] as AgentName[]).map((agent) => {
                        const status = state.tools![agent];
                        const name = agent === "claude" ? "Claude Code" : "ChatGPT · Codex";
                        const test = result?.agents[agent];
                        return (
                          <div key={agent} className="su-agent">
                            <Bot size={16} /><b>{name}</b>
                            <span className={"su-chip " + (test?.ok ? "ok" : status)}>{test?.ok ? T("测试通过", "Test passed") + " · " + (test as { seconds: number }).seconds + " s"
                              : { ready: T("已登录", "Signed in"), signedOut: T("未登录", "Signed out"), missing: T("未安装", "Not installed"), pending: T("登录中", "Signing in"), other: T("使用其他认证", "Other auth"), unknown: T("状态未知", "Unknown"), failed: T("登录失败", "Sign-in failed") }[status]}</span>
                            {status === "missing" && <a href={agent === "claude" ? "https://code.claude.com/docs/en/setup" : "https://developers.openai.com/codex/cli/"} target="_blank" rel="noreferrer">{T("安装", "Install")}</a>}
                            {["signedOut", "failed"].includes(status) && <button disabled={state.running} onClick={() => void login(agent)}><Link2 size={14} /> {T("登录", "Sign in")}</button>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {step.action === "retry" && !state.running && (
                    <button onClick={() => void runner.run(id === "ai" || id === "abaqus" ? [id] : undefined)}><RefreshCw size={14} /> {T("重试", "Retry")}</button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>

        {result && !state.running && (
          <section className={"su-done " + (result.ready ? "ok" : "")}>
            {result.ready ? <>
              <h2><Check size={22} /> {T("部署完成", "Setup complete")}</h2>
              <p>{T("这台电脑（", "This computer (")}{result.machine}{T("）已就绪：", ") is ready: ")}
                {[result.agents.claude?.ok && "Claude Code", result.agents.codex?.ok && "Codex", result.abaqus && "frequencies" in result.abaqus && "Abaqus"].filter(Boolean).join(" · ")}</p>
              {!result.agents.claude?.ok && result.agents.codex?.ok && <p className="su-note">{T("协同建模需要直接读 PDF 图纸，目前只支持本机 Claude Code 或网站的 API Key 模式；Codex 可用于其他建模助手功能。", "Co-Build reads the PDF drawings directly, which currently works with local Claude Code or the site's API-key mode; Codex is available to the other modeling assistant features.")}</p>}
              <div className="su-actions">
                <button className="su-primary" onClick={() => navigate("/projects")}><Upload size={18} /> {T("打开工程任务，上传图纸开始建模", "Open Engineering Tasks and start modeling from drawings")}</button>
                {result.abaqus && "frequencies" in result.abaqus && <button onClick={() => navigate("/calibration")}><Wrench size={16} /> {T("打开模态校准（Abaqus）", "Open modal calibration (Abaqus)")}</button>}
              </div>
            </> : <>
              <h2><Cpu size={22} /> {T("还没有完成", "Not ready yet")}</h2>
              <p>{T("至少需要本机助手、配对，以及 AI 或 Abaqus 其中一项通过。按上面标出的步骤处理后点“重新检测”。", "You need the local helper, pairing, and at least one of the AI or Abaqus checks. Fix the marked steps above, then run the checks again.")}</p>
            </>}
          </section>
        )}
      </main>
    </div>
  );
}
