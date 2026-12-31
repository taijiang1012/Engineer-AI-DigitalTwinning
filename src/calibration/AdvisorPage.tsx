import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Copy, Laptop, Unplug } from "lucide-react";
import WorkbenchHeader from "../design/WorkbenchHeader";
import { useLanguage } from "../design/Language";
import {
  browserConnector,
  storedKey,
  buildAtLeast,
  expectedBuild,
  type AgentName,
  type ConnectorTools,
} from "../setup/connector";
import { HelperNotice, useCalibrationOrigin } from "./navigation";
import { request } from "./runner";
import { hostAdvisor, type HostState } from "./relay";
import "./calibration.css";

export default function AdvisorPage() {
  const { suffix } = useCalibrationOrigin();
  const { locale } = useLanguage();
  const t = (zh: string, en: string) => (locale === "en" ? en : zh);
  const [tools, setTools] = useState<ConnectorTools>();
  const [agent, select] = useState<AgentName>("codex");
  const [state, setState] = useState<HostState>();
  const [code, setCode] = useState("");
  const [copied, copy] = useState(false);
  const [busy, check] = useState(true);
  const [message, report] = useState<"local" | "closed" | "copy" | "">("");
  const active = useRef<AbortController | null>(null);
  const attempt = useRef(0);
  async function refresh(pair = false) {
    const id = ++attempt.current;
    check(true);
    report("");
    try {
      const key = pair ? await browserConnector.pair() : storedKey();
      if (!key) throw Error();
      const local = await browserConnector.tools(key);
      if (!buildAtLeast(local.build, expectedBuild)) throw Error();
      if (id === attempt.current) {
        setTools(local);
        select(local.codex === "ready" ? "codex" : "claude");
      }
    } catch {
      if (id === attempt.current) {
        setTools(undefined);
        report("local");
      }
    } finally {
      if (id === attempt.current) check(false);
    }
  }
  useEffect(() => {
    void refresh();
    const leave = () => active.current?.abort();
    window.addEventListener("pagehide", leave);
    return () => {
      attempt.current++;
      leave();
      window.removeEventListener("pagehide", leave);
    };
  }, []);
  async function start() {
    if (active.current || tools?.[agent] !== "ready") return;
    const controller = new AbortController();
    active.current = controller;
    copy(false);
    report("");
    check(true);
    try {
      await hostAdvisor(
        agent,
        (agent, context, signal) => request("/calibration/advice", signal, { agent, context }),
        controller.signal,
        (s, token) => {
          if (controller.signal.aborted) return;
          setState(s);
          setCode(token ?? "");
          check(false);
          report("");
        },
      );
    } catch {
      if (!controller.signal.aborted) report("closed");
    } finally {
      active.current = null;
      setState(undefined);
      check(false);
      setCode("");
    }
  }
  const status = {
    waiting: t("等待求解电脑配对", "Waiting for the solver computer"),
    ready: t("已连接，等待下一轮", "Connected and ready"),
    thinking: t("正在分析六阶误差", "Reviewing the six modes"),
    error: t("未获得建议，请检查 AI 登录状态", "No advice returned. Check your AI sign-in."),
  };
  const label = agent === "codex" ? "Codex" : "Claude Code";
  return (
    <div className="it-page">
      <WorkbenchHeader />
      <main className="wb-container it-advisor">
        <Link to={"/calibration" + suffix}>← {t("模态校准", "Modal calibration")}</Link>
        <h1>{t("用这台电脑提供 AI 建议", "Provide AI advice from this computer")}</h1>
        <section className="it">
          <div className="it-box">
            <div className="it-bar">
              <h2>
                <Laptop size={18} /> {tools?.machine ?? t("个人电脑", "Personal computer")}
              </h2>
              <span>{t("无需 Abaqus", "No Abaqus needed")}</span>
            </div>
            {!state ? (
              <>
                <p>
                  {t(
                    "在 Mac 或其他已登录 AI 的电脑上打开此页。配对后，另一台电脑负责审批和 Abaqus 求解。",
                    "Open this page where you are signed in to your AI. The other computer handles approvals and Abaqus.",
                  )}
                </p>
                {tools && (tools.claude === "ready" || tools.codex === "ready") ? (
                  <>
                    <label>
                      {t("本机 AI", "Local AI")}
                      <select value={agent} onChange={(e) => select(e.target.value as AgentName)} disabled={busy}>
                        <option value="codex" disabled={tools.codex !== "ready"}>
                          Codex
                        </option>
                        <option value="claude" disabled={tools.claude !== "ready"}>
                          Claude Code
                        </option>
                      </select>
                    </label>
                    <p className="it-note">
                      {t(
                        "仅与自己的求解电脑配对。允许它在一小时内向所选 AI 请求最多 8 次校准建议，计入你的账户用量。可以随时停止。",
                        "Only pair with your own solver. Allow up to 8 calibration requests in one hour using your AI account. Stop at any time.",
                      )}
                    </p>
                    <button className="it-primary" onClick={() => void start()} disabled={busy}>
                      {t("允许并生成一次性配对码", "Allow and create a one-time code")}
                    </button>
                  </>
                ) : (
                  <>
                    {!tools && <HelperNotice page="advisor" />}
                    {!busy && (
                      <p>
                        {t(
                          "请确认本机助手正在运行，并已登录 Codex 或 Claude Code。",
                          "Start the local assistant and sign in to Codex or Claude Code.",
                        )}
                      </p>
                    )}
                    <div className="it-actions">
                      {!tools && (
                        <button disabled={busy} onClick={() => void refresh(true)}>
                          {t("授权本机助手", "Pair local assistant")}
                        </button>
                      )}
                      <button disabled={busy} onClick={() => void refresh()}>
                        {busy ? t("正在检测…", "Checking…") : t("重新检测", "Recheck")}
                      </button>
                      <Link to="/setup" target="_blank" rel="noopener noreferrer">{t("设置本机 AI", "Set up local AI")} ↗</Link>
                    </div>
                  </>
                )}
              </>
            ) : (
              <>
                <div className="it-bar" role="status">
                  <h3>
                    {label} · {status[state.phase]}
                  </h3>
                  <span>
                    {state.uses} / 8 · {t("到期", "Expires")} {new Date(state.expires).toLocaleTimeString(locale)}
                  </span>
                </div>
                {code && (
                  <>
                    <p>
                      {t(
                        "在 CAEN 浏览器打开同一网站的「模态校准」，选择「连接另一台电脑的 AI」，10 分钟内粘贴此码。",
                        "In the CAEN browser open Modal calibration on this site, choose Connect AI on another computer, then paste the code within 10 minutes.",
                      )}
                    </p>
                    <div className="it-actions it-pair">
                      <code dir="ltr">{code}</code>
                      <button
                        className="it-primary"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(code);
                            copy(true);
                            report("");
                          } catch {
                            report("copy");
                          }
                        }}
                      >
                        <Copy size={15} />
                        {copied ? t("已复制", "Copied") : t("复制配对码", "Copy code")}
                      </button>
                    </div>
                  </>
                )}
                <p>
                  {t(
                    "保持此页打开并让电脑保持唤醒。配对码仅供你自己使用。",
                    "Keep this page open and the computer awake. Keep the code private.",
                  )}
                </p>
                <button onClick={() => active.current?.abort()}>
                  <Unplug size={16} />
                  {t("停止提供建议", "Stop sharing AI")}
                </button>
              </>
            )}
            {message && (
              <p role="alert">
                {message === "copy"
                  ? t("请直接选中并复制配对码。", "Select the code and copy it manually.")
                  : message === "local"
                    ? t("尚未连接本机助手。", "Local assistant is not paired.")
                    : t(
                        "会话已结束或连接中断。需要时重新配对。",
                        "Session ended or disconnected. Pair again if needed.",
                      )}
              </p>
            )}
          </div>
          <p className="it-muted">
            {t(
              "浏览器加密传递参数比例、六阶频率误差、MAC 和建议。所选 AI 会看到这些数值。模型文件、原始测量和登录凭据留在各自电脑。",
              "Browsers encrypt the ratios, six frequency errors, MAC values and replies in transit. The selected AI sees the numbers. Model files, raw measurements and credentials stay on their respective computers.",
            )}
          </p>
        </section>
      </main>
    </div>
  );
}
