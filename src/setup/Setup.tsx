import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Check, ChevronDown, Copy, Download, FolderOpen, Link2, Loader2,
  Play, RefreshCw, Square, Terminal, TriangleAlert,
} from "lucide-react";
import WorkbenchHeader from "../design/WorkbenchHeader";
import { useLanguage } from "../design/Language";
import {
  browserConnector, detectSetupOs, isPreview, macDmgFile, macInstallCommand,
  previewOrigin, siteOrigin, storedKey, windowsInstallerFile,
  type SetupComponent, type SetupComponentId,
} from "./connector";
import {
  safeReturnPath, saveSetup, savedSetup, SetupRunner,
  type SetupState, type StepId,
} from "./runner";
import "./setup.css";

type T = (zh: string, en: string) => string;

const componentNames: Record<SetupComponentId, [string, string]> = {
  python: ["Python 运行环境", "Python runtime"],
  pymupdf: ["读图组件 (PyMuPDF)", "Drawing reader (PyMuPDF)"],
  bash: ["脚本环境 (Bash)", "Script shell (Bash)"],
  claude: ["Claude Code", "Claude Code"],
  plugin: ["建模插件", "Modeling plugin"],
};

function componentStateLabel(state: SetupComponent["state"], T: T): string {
  switch (state) {
    case "ready": return T("已就绪", "Ready");
    case "installing": return T("正在安装…", "Installing…");
    case "missing": return T("未安装", "Missing");
    case "failed": return T("失败", "Failed");
    case "needs_file": return T("需要选择文件", "File needed");
  }
}

function stepLabel(id: StepId, T: T): string {
  switch (id) {
    case "connector": return T("本机助手", "Local helper");
    case "pair": return T("配对浏览器", "Pair browser");
    case "components": return T("安装组件", "Components");
    case "ai": return T("Claude 登录", "Claude sign-in");
    case "abaqus": return T("Abaqus（可选）", "Abaqus (optional)");
  }
}

function activeWizardStep(state: SetupState): StepId | "done" {
  if (state.result?.ready && !state.running) return "done";
  const s = state.steps;
  if (s.connector.status !== "ok") return "connector";
  if (s.pair.status !== "ok") return "pair";
  if (s.components.status !== "ok") return "components";
  if (s.ai.status !== "ok") return "ai";
  return "done";
}

export default function Setup() {
  const { locale } = useLanguage();
  const T: T = (zh, en) => (locale === "en" ? en : zh);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const returnTo = safeReturnPath(params.get("from"));
  const runner = useMemo(() => new SetupRunner(browserConnector, { getKey: storedKey, save: saveSetup }), []);
  const state = useSyncExternalStore(runner.subscribe, runner.getState);
  const previous = useMemo(savedSetup, [state.result]);
  const [copied, setCopied] = useState(false);
  const [pickingPlugin, setPickingPlugin] = useState(false);
  const [repairingId, setRepairingId] = useState<SetupComponentId | null>(null);
  const autoStarted = useRef(false);

  const os = detectSetupOs(navigator.platform || "", navigator.userAgent || "");
  const unsupportedOs = os === "other" && !isPreview;
  // Safari blocks an https page from reaching http://127.0.0.1, so the helper would never be found.
  const isSafari = /^((?!chrome|chromium|crios|edg|android).)*safari/i.test(navigator.userAgent);
  const wrongOrigin = location.origin !== siteOrigin && !isPreview;
  const activeStep = activeWizardStep(state);

  useEffect(() => {
    if (autoStarted.current || unsupportedOs || isSafari || wrongOrigin) return;
    autoStarted.current = true;
    void runner.run();
  }, [runner, unsupportedOs, isSafari, wrongOrigin]);

  useEffect(() => () => runner.cancel(), [runner]);

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(macInstallCommand);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const box = document.getElementById("su-mac-cmd");
      if (box) {
        const range = document.createRange();
        range.selectNodeContents(box);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    }
  };

  const downloadFile = (file: string) => {
    const link = document.createElement("a");
    link.href = "/abaqus/" + file;
    link.download = file;
    link.click();
  };

  const handleRepair = async (id: SetupComponentId) => {
    setRepairingId(id);
    try {
      await runner.repairComponent(id);
    } finally {
      setRepairingId(null);
    }
  };

  const handlePickPlugin = async () => {
    setPickingPlugin(true);
    try {
      await runner.pickPluginFile();
    } finally {
      setPickingPlugin(false);
    }
  };

  const handleClaudeLogin = async () => {
    try {
      await runner.login("claude");
    } finally {
      void runner.run(["ai", "abaqus"]);
    }
  };

  const handleCodexLogin = async () => {
    try {
      await runner.login("codex");
    } catch {
      // Keep error quiet inside the optional section; testCodex reports status.
    }
  };

  const coreSteps: StepId[] = ["connector", "pair", "components", "ai"];
  const components = state.setup?.components ?? [];
  const claudeStatus = state.tools?.claude;
  const abaqusDetected = Boolean(state.tools?.abaqus);
  const abaqusSolved = state.result?.abaqus && "frequencies" in state.result.abaqus
    ? state.result.abaqus
    : null;
  const abaqusFailed = state.steps.abaqus.status === "fail" ? state.steps.abaqus.detail : undefined;

  return (
    <div className="su-app" lang={locale}>
      <WorkbenchHeader />
      <main className="su-main">
        <header className="su-header">
          <h1>{T("配置建模环境", "Set up modeling")}</h1>
          <p className="su-lead">
            {T(
              "按页面提示一步步完成配置，完成后即可上传图纸开始建模。",
              "Follow one step at a time. When finished, you can upload drawings and build models."
            )}
          </p>
        </header>

        {!unsupportedOs && !isSafari && !wrongOrigin && activeStep !== "done" && (
          <section className="su-notice" aria-label={T("提前说明", "Before you start")}>
            <p>
              <strong>{T("需要你做的步骤：", "Steps you do: ")}</strong>
              {T(
                "运行一次安装程序、在电脑弹窗点“允许”、登录你自己的 Claude 账号（需包含 Claude Code 的付费方案）。",
                "run the installer once, click Allow when prompted, and sign in with your own Claude account (a paid plan that includes Claude Code)."
              )}
            </p>
            <p>
              <strong>{T("安装位置：", "Where it installs: ")}</strong>
              {T(
                "全部安装在你自己的用户目录，不需要管理员权限。",
                "everything installs inside your own user folder, with no admin rights required."
              )}
            </p>
            <p>
              <strong>{T("数据说明：", "Privacy: ")}</strong>
              {T(
                "图纸通过你自己的 Claude 账号读取，图纸内容会发送至 Anthropic。",
                "drawings are read through your own Claude account, so drawing content is sent to Anthropic."
              )}
            </p>
          </section>
        )}

        {isPreview && (
          <p className="su-banner" role="note">
            <Terminal size={16} aria-hidden="true" />
            {T(
              `本地预览模式：请运行 npm run helper:preview（仅接受 ${previewOrigin}，端口 8790）。`,
              `Local preview: run npm run helper:preview (accepts only ${previewOrigin} on port 8790).`
            )}
          </p>
        )}

        {wrongOrigin && (
          <p className="su-banner is-warn" role="alert">
            <TriangleAlert size={16} aria-hidden="true" />
            {T(
              `当前不是正式站点。本机助手只接受来自 ${siteOrigin} 的请求，请打开正式站点进行配置。`,
              `This is not the deployed site. The local helper only accepts requests from ${siteOrigin}.`
            )}
          </p>
        )}

        {unsupportedOs ? (
          <section className="su-stage" aria-labelledby="su-os-title">
            <h2 id="su-os-title">{T("请在电脑上打开本页", "Open this page on a computer")}</h2>
            <p className="su-desc">
              {T(
                "建模配置需要在 Mac 或 Windows 10/11 电脑上运行。请用你的 Mac 或 Windows 电脑打开本页继续。",
                "Modeling setup runs on a Mac or Windows 10/11 computer. Open this page on your Mac or Windows computer to continue."
              )}
            </p>
          </section>
        ) : isSafari ? (
          <section className="su-stage" aria-labelledby="su-browser-title">
            <h2 id="su-browser-title">{T("请换用 Chrome 或 Edge", "Use Chrome or Edge")}</h2>
            <p className="su-desc">
              {T(
                "Safari 会拦截网页与本机助手的连接。请用 Chrome 或 Edge 打开本页继续。",
                "Safari blocks the connection between this page and the local helper. Open this page in Chrome or Edge to continue."
              )}
            </p>
          </section>
        ) : (
          <>
            <ol className="su-rail" aria-label={T("配置进度", "Setup progress")}>
              {coreSteps.map((id, i) => {
                const status = state.steps[id].status;
                const isActive = activeStep === id;
                const isDone = status === "ok";
                return (
                  <li
                    key={id}
                    className={`su-rail-item${isDone ? " is-done" : ""}${isActive ? " is-active" : ""}`}
                    aria-current={isActive ? "step" : undefined}
                  >
                    <span className="su-rail-num" aria-hidden="true">
                      {isDone ? <Check size={13} /> : i + 1}
                    </span>
                    <span className="su-rail-label">{stepLabel(id, T)}</span>
                  </li>
                );
              })}
            </ol>

            {/* Step 1: Local helper */}
            {activeStep === "connector" && (
              <section className="su-stage" aria-labelledby="su-step-title">
                <h2 id="su-step-title">
                  {state.steps.connector.code === "outdated"
                    ? T("更新本机助手", "Update the local helper")
                    : T("安装本机助手", "Install the local helper")}
                </h2>

                {state.steps.connector.status === "running" && state.steps.connector.code === "probing" && (
                  <p className="su-status" role="status">
                    <Loader2 className="su-spin" size={16} aria-hidden="true" />
                    {T("正在检查本机助手…", "Checking for the local helper…")}
                  </p>
                )}

                {state.steps.connector.code === "outdated" && (
                  <p className="su-desc is-warn" role="status">
                    {T(
                      `检测到旧版本（${state.steps.connector.detail || "未知"}）。重新运行一次安装程序即可更新。`,
                      `An older version was found (${state.steps.connector.detail || "unknown"}). Run the installer once to update.`
                    )}
                  </p>
                )}

                {state.steps.connector.code === "timeout" && (
                  <p className="su-desc is-fail" role="alert">
                    {T("等待本机助手启动超时，请重试。", "Timed out waiting for the local helper. Please retry.")}
                  </p>
                )}

                {state.steps.connector.code === "connectionLost" && (
                  <p className="su-desc is-fail" role="alert">
                    {T("与本机助手的连接连续中断超过 60 秒，请确认助手正在运行后重试。", "Lost connection to the local helper for over 60 s. Make sure it is running, then retry.")}
                    {state.steps.connector.detail ? ` (${state.steps.connector.detail})` : ""}
                  </p>
                )}

                {state.steps.connector.code === "unexpected" && (
                  <p className="su-desc is-fail" role="alert">
                    {T("检查时出现意外错误：", "Unexpected error during setup: ")}
                    {state.steps.connector.detail || ""}
                  </p>
                )}

                {isPreview ? (
                  <div className="su-install-block">
                    <p className="su-desc">
                      {T("在本仓库终端运行：", "Run in this repository's terminal:")}
                    </p>
                    <div className="su-cmd-box">
                      <code>npm run helper:preview</code>
                    </div>
                  </div>
                ) : os === "mac" ? (
                  <div className="su-install-block">
                    <p className="su-desc">
                      {T(
                        "复制下面这一条命令，在“终端”里粘贴并按回车。装好后本页会自动继续。",
                        "Copy this command, paste it into Terminal, and press Return. This page continues automatically."
                      )}
                    </p>
                    <div className="su-cmd-box">
                      <code id="su-mac-cmd">{macInstallCommand}</code>
                      <button type="button" className="su-primary" onClick={() => void copyCommand()}>
                        {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                        {copied ? T("已复制", "Copied") : T("复制", "Copy")}
                      </button>
                    </div>
                    <ol className="su-mini-steps">
                      <li>{T("按 Command + Space，输入 Terminal 打开终端", "Press Command + Space, type Terminal, press Return")}</li>
                      <li>{T("粘贴上面的命令（Command + V）", "Paste the command (Command + V)")}</li>
                      <li>{T("按 Return 运行，完成后回到本页", "Press Return to run, then return to this page")}</li>
                    </ol>
                    <p className="su-secondary-link">
                      {T("备用方式：", "Alternative: ")}
                      <button
                        type="button"
                        className="su-link-btn"
                        onClick={() => downloadFile(macDmgFile)}
                      >
                        <Download size={14} aria-hidden="true" />
                        {T("下载 DMG 安装包", "Download DMG installer")} ({macDmgFile})
                      </button>
                    </p>
                    <p className="su-note">
                      {T(
                        "macOS 会拦截未签名应用，推荐使用上面的命令；如被拦截：系统设置 > 隐私与安全性 > 仍要打开。",
                        "macOS blocks unsigned apps, so the command above is recommended; if blocked: System Settings > Privacy & Security > Open Anyway."
                      )}
                    </p>
                  </div>
                ) : (
                  <div className="su-install-block">
                    <p className="su-desc">
                      {T(
                        "下载并双击安装程序。如果 Windows 提示保护你的电脑，点“更多信息”→“仍要运行”。装好后本页会自动继续。",
                        "Download and double-click the installer. If Windows warns you, click More info → Run anyway. This page continues automatically."
                      )}
                    </p>
                    <div className="su-actions">
                      <button
                        type="button"
                        className="su-primary"
                        onClick={() => downloadFile(windowsInstallerFile)}
                      >
                        <Download size={16} aria-hidden="true" />
                        {T("下载安装程序", "Download installer")} ({windowsInstallerFile})
                      </button>
                    </div>
                  </div>
                )}

                <div className="su-stage-foot">
                  {state.running ? (
                    <span className="su-waiting" role="status">
                      <Loader2 className="su-spin" size={14} aria-hidden="true" />
                      {T("正在等待本机助手启动…", "Waiting for the local helper to start…")}
                    </span>
                  ) : (
                    <button type="button" onClick={() => void runner.run()}>
                      <RefreshCw size={15} aria-hidden="true" />
                      {T("重新检测", "Check again")}
                    </button>
                  )}
                </div>
              </section>
            )}

            {/* Step 2: Pair browser */}
            {activeStep === "pair" && (
              <section className="su-stage" aria-labelledby="su-step-title">
                <h2 id="su-step-title">{T("配对这个浏览器", "Pair this browser")}</h2>
                {state.steps.pair.status === "fail" ? (
                  <>
                    <p className="su-desc is-fail" role="alert">
                      {state.steps.pair.code === "connectionLost"
                        ? T("与本机助手的连接连续中断超过 60 秒，请重试。", "Lost connection to the local helper for over 60 s. Please retry.")
                        : state.steps.pair.code === "unexpected"
                          ? T("配对时出现意外错误：", "Unexpected error during pairing: ") + (state.steps.pair.detail || "")
                          : T(
                              "配对没有完成（已拒绝或超时）。点击重试后会再次弹出确认窗口。",
                              "Pairing did not complete (declined or timed out). Click Retry to prompt again."
                            )}
                    </p>
                    <div className="su-actions">
                      <button type="button" className="su-primary" onClick={() => void runner.run()}>
                        <RefreshCw size={15} aria-hidden="true" />
                        {T("重试配对", "Retry pairing")}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="su-desc" role="status">
                      {T(
                        "请在这台电脑弹出的窗口里点击“允许”，完成后自动进入下一步。",
                        "Click Allow in the window that opened on this computer. This page continues automatically."
                      )}
                    </p>
                    <p className="su-waiting" role="status">
                      <Loader2 className="su-spin" size={14} aria-hidden="true" />
                      {T("等待点击“允许”…", "Waiting for you to click Allow…")}
                    </p>
                  </>
                )}
              </section>
            )}

            {/* Step 3: Components */}
            {activeStep === "components" && (
              <section className="su-stage" aria-labelledby="su-step-title">
                <h2 id="su-step-title">{T("准备建模组件", "Prepare modeling components")}</h2>
                {state.steps.components.status === "running" && (
                  <p className="su-status" role="status">
                    <Loader2 className="su-spin" size={16} aria-hidden="true" />
                    {state.steps.components.code === "installing"
                      ? T("正在安装或检查组件，完成后会自动继续…", "Installing or checking components; continues automatically…")
                      : T("正在检查组件状态…", "Checking component status…")}
                  </p>
                )}

                {state.steps.components.code === "outdated" && (
                  <p className="su-desc is-warn" role="alert">
                    {T(
                      "当前本机助手版本较旧，不支持自动组件检查。请先更新安装程序。",
                      "This local helper is older and does not support component setup. Please update it."
                    )}
                  </p>
                )}

                {state.steps.components.code === "connectionLost" && (
                  <p className="su-desc is-fail" role="alert">
                    {T("与本机助手的连接连续中断超过 60 秒，请重试。", "Lost connection to the local helper for over 60 s. Please retry.")}
                    {state.steps.components.detail ? ` (${state.steps.components.detail})` : ""}
                  </p>
                )}

                {state.steps.components.code === "unexpected" && (
                  <p className="su-desc is-fail" role="alert">
                    {T("检查组件时出现意外错误：", "Unexpected error checking components: ")}
                    {state.steps.components.detail || ""}
                  </p>
                )}

                {state.steps.components.code === "needsFile" && (
                  <div className="su-plugin-box" role="status">
                    <p className="su-desc">
                      {T(
                        "自动下载暂时不可用。请选择你收到的插件压缩包（.zip），助手会校验并安装它。",
                        "Automatic download is temporarily unavailable. Choose the plugin .zip file you were given; the helper will verify and install it."
                      )}
                    </p>
                    <div className="su-actions">
                      <button
                        type="button"
                        className="su-primary"
                        disabled={pickingPlugin}
                        onClick={() => void handlePickPlugin()}
                      >
                        {pickingPlugin
                          ? <Loader2 className="su-spin" size={15} aria-hidden="true" />
                          : <FolderOpen size={15} aria-hidden="true" />}
                        {T("选择插件文件", "Choose plugin file")}
                      </button>
                    </div>
                    {state.pluginError && (
                      <p className="su-inline-err" role="alert">{state.pluginError}</p>
                    )}
                  </div>
                )}

                {state.repairError && (
                  <p className="su-inline-err" role="alert">{state.repairError}</p>
                )}

                {components.length > 0 && (
                  <ul className="su-comp-list" aria-label={T("组件列表", "Components")}>
                    {components.map((c) => {
                      const [zhName, enName] = componentNames[c.id];
                      const canRetry = c.repairable && (c.state === "missing" || c.state === "failed") && !state.running;
                      return (
                        <li key={c.id} className={`su-comp-row is-${c.state}`}>
                          <div className="su-comp-info">
                            <span className="su-comp-name">
                              {T(zhName, enName)}
                              {c.version && <span className="su-comp-ver">{c.version}</span>}
                            </span>
                            {c.detail && <span className="su-comp-detail">{c.detail}</span>}
                          </div>
                          <div className="su-comp-right">
                            <span className={`su-chip is-${c.state}`}>
                              {componentStateLabel(c.state, T)}
                            </span>
                            {canRetry && (
                              <button
                                type="button"
                                disabled={repairingId !== null}
                                onClick={() => void handleRepair(c.id)}
                              >
                                {repairingId === c.id
                                  ? <Loader2 className="su-spin" size={14} aria-hidden="true" />
                                  : <RefreshCw size={14} aria-hidden="true" />}
                                {T("重试", "Retry")}
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {!state.running && state.steps.components.status === "fail" && (
                  <div className="su-stage-foot">
                    <button type="button" onClick={() => void runner.run(["components", "ai", "abaqus"])}>
                      <RefreshCw size={15} aria-hidden="true" />
                      {T("重新检查", "Check again")}
                    </button>
                  </div>
                )}
              </section>
            )}

            {/* Step 4: Claude sign-in & AI test */}
            {activeStep === "ai" && (
              <section className="su-stage" aria-labelledby="su-step-title">
                <h2 id="su-step-title">{T("登录 Claude 并测试", "Sign in to Claude and test")}</h2>

                {state.steps.ai.code === "waitingSignin" && (
                  <>
                    <p className="su-desc" role="status">
                      {T(
                        "已为你打开登录页面。请用包含 Claude Code 的付费账号完成登录，完成后会自动测试。",
                        "Sign-in has been started. Finish signing in with your paid Claude account that includes Claude Code; the test runs automatically."
                      )}
                    </p>
                    <div className="su-actions">
                      <button type="button" onClick={() => void runner.reopenLogin("claude")}>
                        <Link2 size={15} aria-hidden="true" />
                        {T("重新打开登录页", "Re-open sign-in page")}
                      </button>
                      <span className="su-waiting" role="status">
                        <Loader2 className="su-spin" size={14} aria-hidden="true" />
                        {T("等待完成登录…", "Waiting for sign-in…")}
                      </span>
                    </div>
                  </>
                )}

                {state.steps.ai.code === "testing" && (
                  <p className="su-status" role="status">
                    <Loader2 className="su-spin" size={16} aria-hidden="true" />
                    {T("正在向 Claude Code 发送测试问题…", "Sending a test question to Claude Code…")}
                  </p>
                )}

                {state.steps.ai.code === "checking" && (
                  <p className="su-status" role="status">
                    <Loader2 className="su-spin" size={16} aria-hidden="true" />
                    {T("正在检查 Claude 登录状态…", "Checking Claude sign-in status…")}
                  </p>
                )}

                {state.steps.ai.action === "login" && !state.running && (
                  <>
                    <p className="su-desc">
                      {T(
                        "请登录你自己的 Claude 账号（需包含 Claude Code 的付费方案）。",
                        "Sign in with your own Claude account (a paid plan that includes Claude Code)."
                      )}
                    </p>
                    <div className="su-actions">
                      <button type="button" className="su-primary" onClick={() => void handleClaudeLogin()}>
                        <Link2 size={15} aria-hidden="true" />
                        {T("登录 Claude", "Sign in to Claude")}
                      </button>
                      <button type="button" onClick={() => void runner.run(["ai", "abaqus"])}>
                        <RefreshCw size={15} aria-hidden="true" />
                        {T("重新检查", "Check again")}
                      </button>
                    </div>
                  </>
                )}

                {state.steps.ai.status === "fail" && state.steps.ai.action === "retry" && !state.running && (
                  <>
                    <p className="su-desc is-fail" role="alert">
                      {state.steps.ai.code === "connectionLost"
                        ? T("与本机助手的连接连续中断超过 60 秒，请重试。", "Lost connection to the local helper for over 60 s. Please retry.")
                        : state.steps.ai.code === "unexpected"
                          ? T("测试时出现意外错误：", "Unexpected error during test: ")
                          : T("Claude Code 测试未通过：", "Claude Code test failed: ")}
                      {state.steps.ai.detail || ""}
                    </p>
                    <div className="su-actions">
                      <button type="button" className="su-primary" onClick={() => void runner.run(["ai", "abaqus"])}>
                        <RefreshCw size={15} aria-hidden="true" />
                        {T("重新测试", "Retry test")}
                      </button>
                      {claudeStatus === "signedOut" && (
                        <button type="button" onClick={() => void handleClaudeLogin()}>
                          <Link2 size={15} aria-hidden="true" />
                          {T("重新登录", "Sign in again")}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </section>
            )}

            {/* Done */}
            {activeStep === "done" && (
              <section className="su-stage su-done" aria-labelledby="su-done-title">
                <h2 id="su-done-title">
                  <Check size={22} aria-hidden="true" />
                  {T("配置完成", "Setup complete")}
                </h2>
                <p className="su-desc">
                  {T(
                    "这台电脑已准备好读图和建模。",
                    "This computer is ready to read drawings and build models."
                  )}
                  {state.result?.machine ? ` (${state.result.machine})` : ""}
                </p>
                <div className="su-actions">
                  <button
                    type="button"
                    className="su-primary su-cta"
                    onClick={() => navigate(returnTo)}
                  >
                    <Play size={16} aria-hidden="true" />
                    {T("开始建模", "Start modeling")}
                  </button>
                  <button type="button" onClick={() => void runner.run()}>
                    <RefreshCw size={15} aria-hidden="true" />
                    {T("重新检测", "Run again")}
                  </button>
                </div>
              </section>
            )}

            {/* Controls while running */}
            {state.running && activeStep !== "connector" && (
              <div className="su-controls">
                <button type="button" onClick={() => runner.cancel()}>
                  <Square size={14} aria-hidden="true" />
                  {T("停止", "Stop")}
                </button>
              </div>
            )}

            {/* Optional Abaqus detection + separate trial button */}
            {state.tools && (
              <section className="su-optional" aria-labelledby="su-abaqus-title">
                <div className="su-optional-head">
                  <div>
                    <h3 id="su-abaqus-title">{T("Abaqus（可选）", "Abaqus (optional)")}</h3>
                    <p className="su-note">
                      {abaqusSolved
                        ? T(
                            `试算通过：前三阶频率 ${abaqusSolved.frequencies.slice(0, 3).map((f) => f.toFixed(2)).join(", ")} Hz`,
                            `Trial passed: first three frequencies ${abaqusSolved.frequencies.slice(0, 3).map((f) => f.toFixed(2)).join(", ")} Hz`
                          )
                        : abaqusFailed
                          ? T(`试算失败：${abaqusFailed}`, `Trial failed: ${abaqusFailed}`)
                          : abaqusDetected
                            ? T("已检测到 Abaqus，未试算。不影响读图和生成 INP。", "Abaqus detected (not tried). Does not block drawing review or INP export.")
                            : T("未检测到 Abaqus（可选）。不影响读图和生成 INP。", "Abaqus not detected (optional). Does not block drawing review or INP export.")}
                    </p>
                  </div>
                  {abaqusDetected && (
                    <button
                      type="button"
                      disabled={Boolean(state.abaqusBusy)}
                      onClick={() => void runner.testAbaqus()}
                    >
                      {state.abaqusBusy
                        ? <Loader2 className="su-spin" size={14} aria-hidden="true" />
                        : <Play size={14} aria-hidden="true" />}
                      {T("试算", "Run trial")}
                    </button>
                  )}
                </div>
              </section>
            )}

            {/* Collapsed Other section: Codex */}
            {state.tools && (
              <details className="su-other">
                <summary>
                  <span>{T("其他", "Other")}</span>
                  <ChevronDown size={15} aria-hidden="true" />
                </summary>
                <div className="su-other-body">
                  <div className="su-other-row">
                    <div>
                      <strong>ChatGPT · Codex</strong>
                      <p className="su-note">
                        {T("建模不需要 Codex，仅供其他辅助功能使用。", "Not needed for modeling; used only by optional helper features.")}
                      </p>
                    </div>
                    <div className="su-comp-right">
                      <span className={`su-chip${state.codexResult?.ok ? " is-ready" : ""}`}>
                        {state.codexResult?.ok
                          ? T("测试通过", "Test passed")
                          : ({
                              ready: T("已登录", "Signed in"),
                              signedOut: T("未登录", "Signed out"),
                              missing: T("未安装", "Not installed"),
                              pending: T("登录中", "Signing in"),
                              other: T("其他认证", "Other auth"),
                              unknown: T("状态未知", "Unknown"),
                              failed: T("登录失败", "Sign-in failed"),
                            }[state.tools.codex])}
                      </span>
                      {["signedOut", "failed"].includes(state.tools.codex) && (
                        <button type="button" onClick={() => void handleCodexLogin()}>
                          <Link2 size={14} aria-hidden="true" />
                          {T("登录", "Sign in")}
                        </button>
                      )}
                      {state.tools.codex === "ready" && (
                        <button
                          type="button"
                          disabled={Boolean(state.codexBusy)}
                          onClick={() => void runner.testCodex()}
                        >
                          {state.codexBusy
                            ? <Loader2 className="su-spin" size={14} aria-hidden="true" />
                            : <Play size={14} aria-hidden="true" />}
                          {T("测试", "Test")}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </details>
            )}

            {previous?.ready && activeStep !== "done" && (
              <p className="su-prev">
                {T("上次配置通过：", "Last setup passed: ")}
                {new Date(previous.at).toLocaleString()}
              </p>
            )}
          </>
        )}
      </main>
    </div>
  );
}
