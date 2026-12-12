import { useEffect, useState, useRef } from "react";
import { useLanguage } from "../design/Language";

const endpoint = "http://127.0.0.1:8789";
const pairingKey = "engineer-ai.local-pair.v1";
type Agent = "codex" | "claude";
type Tools = {machine: string; python: string; abaqus: boolean} & Record<Agent, string>;
export function browserPair() {
  try { return localStorage.getItem(pairingKey) || ""; } catch { return ""; }
}

export default function LocalAssistant() {
  const { locale } = useLanguage();
  const en = locale === "en";
  const text = (zh: string, english: string) => en ? english : zh;
  const [selected, setSelected] = useState(() => {
    try { return localStorage.getItem("engineer-ai.preferred-agent") || ""; } catch { return ""; }
  });
  const [loginAgent, setLoginAgent] = useState<Agent>();
  const [key, setKey] = useState(browserPair);
  const [tools, setTools] = useState<Tools>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [revision, refresh] = useState(0);
  const [online, setOnline] = useState(false);
  const [checked, setChecked] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const awaitingInstall = useRef(false);
  const platform = navigator.platform.toLowerCase();
  // The macOS disk image can only be rebuilt on a Mac; the zip always carries the current connector.
  const installer = platform.includes("win") ? "Enable-Modeling.cmd" : platform.includes("mac") ? "local-assistant.zip" : "";

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const res = await fetch(endpoint + (key ? "/assistant/tools" : "/assistant/version"), {
          headers: key ? {Authorization: "Bearer " + key} : {}, signal: AbortSignal.timeout(20000),
        });
        const data = res.ok ? await res.json() : null;
        if (stopped) return;
        setChecked(true);
        let available = data?.version === 1 || typeof data?.machine === "string";
        if (key && res.status === 403) {
          const probe = await fetch(endpoint + "/assistant/version", {signal: AbortSignal.timeout(3000)});
          available = probe.ok && (await probe.json()).version === 1;
          if (stopped) return;
        }
        setOnline(available);
        if (!data?.machine && available && awaitingInstall.current) {
          awaitingInstall.current = false;
          void pair();
        }
        setTools(key && data?.machine ? data : undefined);
      } catch {
        if (!stopped) { setChecked(true); setOnline(false); setTools(undefined); }
      } finally {
        if (!stopped) timer = setTimeout(check, 5000);
      }
    }
    void check();
    return () => { stopped = true; clearTimeout(timer); };
  }, [key, revision]);
  async function pair() {
    setBusy(true); setNotice("pairing");
    try {
      const secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2,"0")).join("");
      const res = await fetch(endpoint + "/assistant/pair", {method:"POST", headers:{Authorization:"Bearer " + secret}, signal:AbortSignal.timeout(95000)});
      if (!res.ok) throw Error();
      localStorage.setItem(pairingKey, secret);
      setKey(secret); setNotice("");
      window.dispatchEvent(new Event("engineer-paired"));
    } catch { setNotice("pairFailed"); } finally { setBusy(false); }
  }
  async function login(agent: Agent) {
    setBusy(true); setNotice("");
    try {
      const res = await fetch(endpoint + "/assistant/" + agent + "/login", {method:"POST",
        headers:{Authorization:"Bearer " + key}, signal:AbortSignal.timeout(10000)});
      if (!res.ok) throw Error();
      setLoginAgent(agent); refresh(n => n + 1); setNotice("login");
    } catch { setNotice("failed"); } finally { setBusy(false); }
  }
  const names: Record<Agent,string> = {codex:"ChatGPT · Codex", claude:"Claude Code"};
  const status: Record<string,string> = {
    ready:text("个人账号已登录","Account connected"), signedOut:text("待登录","Signed out"),
    missing:text("未检测到命令行工具","CLI not detected"), pending:text("等待官方登录","Awaiting sign-in"),
    other:text("当前使用其他认证方式","Another authentication method is active"),
    unknown:text("无法确认登录状态","Status unavailable"), failed:text("登录未完成，可重试","Sign-in incomplete; retry"),
  };
  return <section className="pr-start-card local-assistant" aria-label={text("可选：连接本机 Abaqus 与个人 Agent","Optional: connect your computer for Abaqus and your own agent")}>
    <div className="local-summary">
    <h2>{text("可选：连接本机 Abaqus 与个人 Agent","Optional: connect your computer for Abaqus and your own agent")}</h2>
    <p className="local-explainer">{text("浏览器内的建模、核对与梁分析不需要这一步。只有要在自己电脑上运行 Abaqus 三维求解，或让自己的 Claude Code / Codex 协助建模时，才需要安装本机助手并配对。",
      "Not needed for browser modeling, review, or the beam analysis. Install the local helper only if you want to run 3D Abaqus jobs on your own computer, or let your own Claude Code / Codex agent help with modeling.")}</p>
    <p className="local-explainer"><a href="#/setup">{text("用“一键部署”检查并测试这台电脑 →","Check and test this computer with One-click setup →")}</a></p>
    <p role="status">{tools ? <span className="local-badges"><code>{tools.machine}</code><code>Python {tools.python}</code><span>Abaqus {tools.abaqus ? text("已检测到","detected") : text("未检测到","not detected")}</span></span>
      : !checked ? text("正在检测本机…","Checking this computer…")
      : busy && notice === "pairing" ? null
      : downloaded && !online ? text("打开刚下载的安装程序，完成后会自动连接。","Open the downloaded installer. This page will connect automatically.")
      : !installer && !online ? text("请在 Mac 或 Windows 执行电脑上打开。","Open on the Mac or Windows PC that will run the model.") : text("连接执行电脑，使用自己的 Agent 进行建模。", "Connect this computer to model with your own agent.")}</p>
    </div>
    {!tools && (online || installer) && <button className="pr-primary" disabled={!checked || busy} onClick={() => {
      if (online) { void pair(); return; }
      awaitingInstall.current = true;
      setDownloaded(true);
      const link = document.createElement("a");
      link.href = "/abaqus/" + installer;
      link.download = installer;
      link.click();
    }}>{text("启用本机建模","Enable local modeling")}</button>}
    {tools && (["codex","claude"] as Agent[]).map(agent => <div className="local-agent-row" key={agent}>
      <div><strong>{names[agent]}</strong><small>{tools ? status[tools[agent]] : text("等待本机连接","Waiting for computer")}</small></div>
      {tools?.[agent] === "ready" ? <button className="pr-secondary" disabled={selected === agent} onClick={() => {
        setSelected(agent);
        try { localStorage.setItem("engineer-ai.preferred-agent", agent); } catch { /* session selection remains available */ }
      }}>{selected === agent ? text("已选为工作 Agent","Selected agent") : text("选为工作 Agent","Select agent")}</button> : tools?.[agent] === "missing" ? <a href={agent === "claude" ? "https://code.claude.com/docs/en/setup" : "https://developers.openai.com/codex/cli/"} target="_blank" rel="noreferrer">{text("安装工具","Install CLI")}</a>
      : <button className="pr-secondary" disabled={!tools || busy || tools[agent] === "pending"} onClick={() => login(agent)}>
        {tools?.[agent] === "ready" ? text("已连接","Connected") : agent === "codex" ? text("使用 ChatGPT 登录","Sign in with ChatGPT") : text("登录 Claude Code","Sign in to Claude Code")}</button>}
    </div>)}
    {notice && !(notice === "login" && loginAgent && tools?.[loginAgent] === "ready") && <p role="status">{({pairing:text("请在本机弹窗中确认。","Approve the prompt on this computer."),pairFailed:text("授权未完成。请检查本机助手后重试。","Pairing incomplete. Check the assistant and retry."),login:text("请在执行电脑上完成官方账号授权，状态会自动更新。","Complete the official sign-in on the execution computer. Status updates automatically."),failed:text("登录未能启动，请检查本机工具。","Sign-in could not start. Check the installed CLI.")})[notice]}</p>}
  </section>;
}
