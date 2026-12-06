import { useLanguage } from "../design/Language";
import React, { useEffect, useRef, useState } from "react";
import { MessageSquare, Send, Sparkles } from "lucide-react";
import { changes, interpretPrompt, type ModelComponent, type ModelSession, type Parameters } from "../modeling/engine";
import { assistantModels, suggestParameters, type AssistantModel } from "../modeling/assistant";
import { buildAnalysisContext, reportFreshness, type AnalysisReport } from "../modeling/analysis";
import { assessModel, type TaskState } from "./workflow";

type Message = { role: "user" | "assistant"; text: string };
export default function TaskAssistant({ session, component, task, report, blocked, onProposal, onBusy }: {
  session: ModelSession; component: ModelComponent; task: TaskState; report: AnalysisReport | null;
  blocked: boolean; onProposal: (parameters: Parameters, source: string) => void; onBusy: (value: boolean) => void;
}) {
  const { t } = useLanguage();
  const key = "smartbridge.task-chat.v1." + session.bridgeId;
  const [messages, setMessages] = useState<Message[]>(() => {
    try { const data = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(data) ? data.filter((m: Message) => ["user", "assistant"].includes(m.role) && typeof m.text === "string").slice(-30) : []; } catch { return []; }
  });
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState<AssistantModel>("local");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const latestSnapshot = useRef("");
  latestSnapshot.current = JSON.stringify({ id: component.id, revision: session.revision, parameters: component.parameters });
  useEffect(() => () => { abort.current?.abort(); onBusy(false); }, [onBusy]);
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(messages)); } catch { /* Main task remains usable without chat persistence. */ } }, [messages, key]);
  const send = async (text: string) => {
    if (!text.trim() || busy || blocked) return;
    const instruction = text.trim();
    setPrompt("");
    setMessages((v) => [...v.slice(-28), { role: "user", text: instruction }]);
    setBusy(true); onBusy(true);
    const snapshot = latestSnapshot.current;
    const controller = new AbortController(); abort.current = controller;
    try {
      let message: string;
      let proposed: Parameters | undefined;
      if (model === "local") {
        const local = interpretPrompt(instruction, component.parameters);
        if (local.parameters) { proposed = local.parameters; message = local.message; }
        else if (/待|确认|检查|下一步|pending|to verify|review items|next step/i.test(instruction)) {
          const issues = assessModel(session).filter((c) => c.status !== "pass");
          message = issues.length ? "当前记录中有 " + issues.length + " 项待核对：" + issues.slice(0, 3).map((c) => c.title).join("；") + "。可以在任务总览逐项定位。这里只读取当前记录，没有修改模型。" : "当前参数与编号检查未发现错误。请在总览确认本轮模型，再设置工况运行分析；这些检查尚未验证连接关系或结构安全。";
        } else if (/结果|位移|重算|result|displacement|deflection|recalculat/i.test(instruction)) {
          const finding = report?.analysis?.findings.find((f) => f.componentId === component.id);
          message = !report ? "当前项目还没有计算报告。完成模型核对后，可运行浏览器内的等效梁分析，或导入本地 Abaqus 报告。" : report.status !== "completed" ? "这份报告记录了一次失败的运行，不能作为已完成分析。请检查本地求解日志并修复后重算。" : report.analysis?.source === "demonstration" ? "当前是交互演示报告，数值不是实际有限元求解结果。请运行简化梁分析或导入真实求解报告。" : reportFreshness(report, session).state !== "current" ? "这份报告与当前模型不一致，需重新计算。旧数值只能用于回看。" : finding ? component.id + " 的记录位移为 " + (finding.actual === null ? "未提供" : Number(finding.actual.toPrecision(5))) + " " + finding.unit + "。" + (finding.limit === null ? "尚未给定目标值，不能判断是否超过目标。" : "目标值为 " + finding.limit + " " + finding.unit + "。") + "数值本身不能确定原因，需要结合荷载、支承和材料继续核查。" : "当前报告没有所选构件的位移结果。请在分析页核对报告中的完整构件编号。";
        } else {
          const evidence = task.evidence.filter((e) => e.componentId === component.id);
          message = "当前选中 " + component.name + "（" + component.id + "），尺寸为 " + [component.parameters.length, component.parameters.width, component.parameters.height].join(" × ") + " m。已有 " + evidence.length + " 条来源记录。离线助手可解释当前记录或按明确指令生成参数预览，例如“高度改为 1.5 米”；开放式分析可连接模型提供商。";
        }
      } else {
        if (!apiKey.trim()) throw new Error("请先在连接设置中填写对应提供商的 API 密钥。");
        const finding = report?.analysis?.findings.find((f) => f.componentId === component.id);
        const context = report && finding && reportFreshness(report, session).state === "current" && /解释|原因|分析|为什么|结果|explain|reason|analy[sz]|why|result/i.test(instruction) ? buildAnalysisContext(report, finding, session) : undefined;
        const result = await suggestParameters(model, apiKey.trim(), instruction, component.id, component.parameters, controller.signal, context, {
          purpose: task.purpose, evidence: task.evidence.filter((e) => e.componentId === component.id),
          decisions: task.decisions.slice(-6).map(({ kind, note, revision, at }) => ({ kind, note, revision, at })), conversation: messages.slice(-8),
        });
        message = result.message; proposed = result.parameters;
      }
      if (controller.signal.aborted) return;
      if (snapshot !== latestSnapshot.current) { message = "模型或所选构件已变化，本次建议已取消。请基于当前状态重新提问。"; proposed = undefined; }
      if (proposed && changes(component.parameters, proposed).length) { onProposal(proposed, model === "local" ? "本地指令解析 · 由你确认" : assistantModels[model]); message += " 修改已生成预览，应用后才会改变模型。"; }
      setMessages((v) => [...v.slice(-28), { role: "assistant", text: message }]);
    } catch (error) {
      if (!controller.signal.aborted) setMessages((v) => [...v, { role: "assistant", text: error instanceof Error ? error.message : "请求未完成，请重试。" }]);
    } finally { if (!controller.signal.aborted) { setBusy(false); onBusy(false); } }
  };
  return <section className="tw-assistant" aria-label={t("任务助手")}>
    <header><span className="tw-assistant-mark"><Sparkles size={18}/></span><div><h2>{t("与任务助手讨论")}</h2><p>{t("已关联 ")}{component.id} {t(" · 模型 v")}{session.revision}</p></div><select aria-label={t("选择任务助手模型")} value={model} disabled={busy} onChange={(e) => { setModel(e.target.value as AssistantModel); setApiKey(""); }}>
      {Object.entries(assistantModels).map(([id, label]) => <option key={id} value={id}>{id === "local" ? t("离线记录助手") : t(label)}</option>)}
    </select></header>
    {model !== "local" && <details className="tw-ai-settings"><summary>{t("模型连接设置")}</summary><label>{t("提供商 API 密钥")}<input type="password" autoComplete="off" value={apiKey} disabled={busy} onChange={(e) => setApiKey(e.target.value)} /></label><p>{t("密钥仅保留在当前页面内存。发送时，指令、当前构件、相关来源和最近对话将发给所选提供商。")}</p></details>}
    <div className="tw-chat" aria-live="polite">{messages.length ? messages.slice(-8).map((m, i) => <div className={"tw-chat-message " + m.role} key={i}><span>{m.role === "user" ? t("你") : model === "local" ? t("记录助手") : t("任务助手")}</span><p>{m.role === "assistant" ? t(m.text) : m.text}</p></div>) : <div className="tw-chat-empty"><MessageSquare size={20}/><p>{t("选中构件后，询问参数依据、查看待确认项，或提出一项明确修改。")}</p></div>}{busy && <p className="tw-chat-busy">{t("正在处理当前请求…")}</p>}</div>
    <div className="tw-chat-shortcuts">{["解释所选构件", "还有哪些待确认项？", "解释当前结果"].map((text) => <button key={text} disabled={busy || blocked} onClick={() => void send(t(text))}>{t(text)}</button>)}</div>
    <form onSubmit={(e) => { e.preventDefault(); void send(prompt); }}><label className="tw-sr-only" htmlFor="tw-prompt">{t("向任务助手提问")}</label><textarea id="tw-prompt" rows={2} value={prompt} maxLength={2000} disabled={busy} onChange={(e) => setPrompt(e.target.value)} placeholder={t("例如：这根主梁的参数依据是什么？")}/><button className="tw-primary" disabled={busy || blocked || !prompt.trim()} aria-label={t("发送任务指令")}><Send size={17}/></button></form>
  </section>;
}
