import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, BookOpen, CheckCircle2, Image as ImageIcon, Link2, Lock, MessageSquare, RefreshCw, Send, Unlock, X } from "lucide-react";
import { useLanguage } from "../design/Language";
import {
  fem,
  type FemDialogueDeliveryStatus,
  type FemDialogueMessage,
  type FemDrawingBbox,
  type FemLinkComponent,
  type FemLinkProperty,
  type FemLinksIndexResponse,
} from "../setup/connector";
import { ConnectorError } from "../setup/connector";
import { citationLabel, factLines, factUnmatched } from "./femDialogueFacts";
import { FemGlossaryView, type GlossaryTermId } from "./FemGlossary";
import "./femDialogue.css";

export type DialogueTab = "chat" | "glossary" | "links";
export type DialogueView = "progress" | "overview" | "sources" | "model" | "records" | "analysis" | "calibration";
const VIEW_LABELS: Record<DialogueView, [string, string]> = {
  progress: ["读图进度", "Reading progress"], overview: ["总览", "Overview"], sources: ["图纸资料", "Sources"], model: ["三维模型", "3D model"],
  records: ["记录", "Records"], analysis: ["计算结果", "Analysis"], calibration: ["校准", "Calibration"],
};

function errorText(cause: unknown, en: boolean, zh: string, enText: string) {
  if (cause instanceof ConnectorError && cause.status === 409) return en ? "This record has changed. The latest version is now shown; check it and try again." : "这条记录已有变化，已更新为最新内容。请核对后重试。";
  return en ? enText : zh;
}

function makeRequestId(prefix = "dlg"): string {
  const rand = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

function statusLabel(status: FemDialogueDeliveryStatus, en: boolean): string {
  switch (status) {
    case "sent": return en ? "Sent" : "已发送";
    case "waiting": return en ? "Saved, assistant not running" : "已保存，助手未运行";
    case "pending": return en ? "Being handled" : "正在处理";
    case "answered": return en ? "Answered" : "已回复";
    case "executed": return en ? "Executed" : "已执行";
    case "failed": return en ? "Not sent" : "发送失败";
    default: return en ? "Answered from records" : "来自任务记录";
  }
}

/** Sent to the assistant's chat (it replies there), as opposed to a note that nobody has to answer. */
function awaitingReply(m: FemDialogueMessage): boolean {
  const source = m.statusEvidence?.source;
  return (source === "/api/chat" || source === "logs/chat.jsonl") && (m.deliveryStatus === "sent" || m.deliveryStatus === "pending");
}

export function FemAuthImage({
  taskName,
  connectorKey,
  runId,
  path,
  alt,
  boxes = [],
}: {
  taskName: string;
  connectorKey: string;
  runId?: string;
  path: string;
  alt: string;
  /** Regions in percent of the whole page. Give them only with a whole-page image. */
  boxes?: FemDrawingBbox[];
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let active = true;
    let objUrl: string | null = null;
    setUrl(null);
    setErr(false);
    void fem.dialogueImageBlob(connectorKey, taskName, path, runId).then((blob) => {
      if (!active) return;
      objUrl = URL.createObjectURL(blob);
      setUrl(objUrl);
    }).catch(() => {
      if (active) setErr(true);
    });
    return () => {
      active = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [connectorKey, taskName, path, runId]);

  if (err) {
    return <p className="fd-notice is-warn">{en ? "Could not load drawing image." : "暂时无法加载这张图纸图片。"}</p>;
  }
  if (!url) {
    return <p className="fd-notice">{en ? "Loading drawing image…" : "正在加载图纸图片…"}</p>;
  }
  return (
    <div className="fd-img-wrap">
      <img src={url} alt={alt} />
      {boxes.map((b, i) => (
        <div key={i} className="fd-img-bbox" role="img" aria-label={en ? "Located drawing region" : "图纸定位区域"}
          style={{ left: `${b.x0}%`, top: `${b.y0}%`, width: `${b.x1 - b.x0}%`, height: `${b.y1 - b.y0}%` }} />
      ))}
    </div>
  );
}

const FIELD_LABELS: Record<string, [string, string]> = {
  material: ["材料", "Material"],
  section: ["截面", "Section"],
  connection: ["连接", "Connection"],
  basis: ["依据", "Basis"],
};

export default function FemDialogueDrawer({
  open,
  onClose,
  taskName,
  connectorKey,
  runId,
  contextView,
  contextComponent,
  readOnly = false,
  initialTab = "chat",
  initialTerm,
  initialComponentId,
}: {
  open: boolean;
  onClose: () => void;
  taskName: string;
  connectorKey: string;
  runId?: string;
  contextView: DialogueView;
  /** The component open on the page behind the dialogue, so that "this member" has a meaning. */
  contextComponent?: { id: string; name: string } | null;
  readOnly?: boolean;
  initialTab?: DialogueTab;
  initialTerm?: GlossaryTermId;
  initialComponentId?: string | null;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const copy = (zh: string, enText: string) => (en ? enText : zh);

  const [tab, setTab] = useState<DialogueTab>(initialTab);
  const [messages, setMessages] = useState<FemDialogueMessage[]>([]);
  const [loadingMsg, setLoadingMsg] = useState(false);
  const [msgError, setMsgError] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const pendingReqRef = useRef<{ text: string; forward: boolean; id: string } | null>(null);

  // Links state
  const [links, setLinks] = useState<FemLinksIndexResponse | null>(null);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [linksError, setLinksError] = useState("");
  const [linkMode, setLinkMode] = useState<"components" | "pages" | "sheet">("components");
  const [selectedPage, setSelectedPage] = useState<string | null>(null);
  const [pageQuery, setPageQuery] = useState("");
  const [appliedPageQuery, setAppliedPageQuery] = useState("");
  const linksReqSeqRef = useRef(0);
  const [selectedCompId, setSelectedCompId] = useState<string | null>(initialComponentId ?? null);
  const [corrTarget, setCorrTarget] = useState<{ comp: FemLinkComponent; prop: FemLinkProperty; requestId: string } | null>(null);
  const [corrNewVal, setCorrNewVal] = useState("");
  const [corrNote, setCorrNote] = useState("");
  const [corrBusy, setCorrBusy] = useState(false);
  const [corrStatus, setCorrStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const drawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  // Keyboard: focus moves in on opening, stays inside, and returns on closing.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    drawerRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); closeRef.current(); }
      if (e.key !== "Tab" || !drawerRef.current) return;
      const items = [...drawerRef.current.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], summary")].filter(x => !x.hasAttribute("disabled") && x.offsetParent);
      const first = items[0], last = items[items.length - 1], at = document.activeElement;
      if (e.shiftKey ? at === first || at === drawerRef.current : at === last) { e.preventDefault(); (e.shiftKey ? last : first)?.focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    return () => { document.removeEventListener("keydown", onKey, true); before?.focus?.(); };
  }, [open]);

  useEffect(() => {
    if (initialComponentId) {
      setSelectedCompId(initialComponentId);
      setLinkMode("components");
    }
  }, [initialComponentId]);

  const loadMessages = useCallback(async () => {
    if (!open || !taskName || !connectorKey) return;
    setLoadingMsg(true);
    setMsgError("");
    try {
      const res = await fem.dialogueList(connectorKey, taskName, runId);
      setMessages(res.messages ?? []);
    } catch {
      setMsgError(en ? "Could not load conversation history. Check the local assistant connection." : "无法读取对话记录，请检查本机助手连接。");
    } finally {
      setLoadingMsg(false);
    }
  }, [open, taskName, connectorKey, runId, en]);

  // Replies are written by the assistant while this panel is open: look again until none is outstanding
  const waiting = messages.some(awaitingReply);
  useEffect(() => {
    if (!open || tab !== "chat" || !waiting) return;
    const timer = window.setInterval(() => {
      fem.dialogueList(connectorKey, taskName, runId).then((res) => setMessages(res.messages ?? []), () => {});
    }, 5000);
    return () => window.clearInterval(timer);
  }, [open, tab, waiting, connectorKey, taskName, runId]);

  const loadLinks = useCallback(async (q?: string) => {
    if (!open || !taskName || !connectorKey) return;
    const seq = ++linksReqSeqRef.current;
    setLoadingLinks(true);
    setLinksError("");
    try {
      const res = await fem.linksIndex(connectorKey, taskName, runId, q);
      if (seq !== linksReqSeqRef.current) return;
      setLinks(res);
    } catch {
      if (seq !== linksReqSeqRef.current) return;
      setLinksError(en ? "Could not load drawing and property links." : "无法读取图纸与属性关联信息。");
    } finally {
      if (seq === linksReqSeqRef.current) setLoadingLinks(false);
    }
  }, [open, taskName, connectorKey, runId, en]);

  useEffect(() => {
    if (open && tab === "chat") void loadMessages();
  }, [open, tab, loadMessages]);

  useEffect(() => {
    if (open && tab === "links") void loadLinks(appliedPageQuery);
  }, [open, tab, appliedPageQuery, loadLinks]);

  async function sendQuestion(text: string, forward: boolean) {
    const clean = text.trim();
    if (!clean || sending) return;
    // Reuse requestId if the exact same request is retried during a double click
    const req =
      pendingReqRef.current && pendingReqRef.current.text === clean && pendingReqRef.current.forward === forward
        ? pendingReqRef.current
        : { text: clean, forward, id: makeRequestId("dlg") };
    pendingReqRef.current = req;
    setSending(true);
    setMsgError("");
    try {
      const rec = await fem.dialogueAsk(connectorKey, {
        task: taskName,
        run: runId,
        question: clean,
        requestId: req.id,
        contextView,
        contextComponent: contextComponent?.id,
        forward,
      });
      setMessages((prev) => {
        const exists = prev.some((m) => m.messageId === rec.messageId);
        return exists ? prev.map((m) => (m.messageId === rec.messageId ? rec : m)) : [...prev, rec];
      });
      setDraft("");
      pendingReqRef.current = null;
    } catch {
      setMsgError(en ? "Failed to send message. You can retry safely without creating duplicates." : "发送失败，可直接重试，不会产生重复记录。");
    } finally {
      setSending(false);
    }
  }

  async function retryMessage(messageId: string) {
    setSending(true);
    setMsgError("");
    try {
      const updated = await fem.dialogueRetry(connectorKey, { task: taskName, run: runId, messageId });
      setMessages((prev) => prev.map((m) => (m.messageId === messageId ? updated : m)));
    } catch {
      setMsgError(en ? "Retry failed. Check whether the local assistant host is running." : "重发失败，请确认本机建模助手是否已启动。");
    } finally {
      setSending(false);
    }
  }

  async function toggleLock(comp: FemLinkComponent, prop: FemLinkProperty) {
    try {
      await fem.linksLock(connectorKey, { task: taskName, run: runId, componentId: comp.id, field: prop.field, valueSha256: prop.valueSha256, locked: !prop.locked });
      await loadLinks();
    } catch (cause) {
      await loadLinks();
      setLinksError(errorText(cause, en, "无法更新锁定状态。", "Could not update the lock."));
    }
  }

  async function submitCorrection() {
    if (!corrTarget || !corrNewVal.trim() || corrBusy) return;
    const { comp, prop, requestId } = corrTarget;
    setCorrBusy(true);
    setCorrStatus(null);
    try {
      const page = comp.pages.find(p => !p.uncertain);
      const res = await fem.linksCorrection(connectorKey, {
        task: taskName, run: runId, componentId: comp.id, field: prop.field, valueSha256: prop.valueSha256,
        newValue: corrNewVal.trim(), page: page ? `${page.file} p${page.page}`.slice(-80) : undefined, note: corrNote.trim() || undefined, requestId,
      });
      if (res.deliveryStatus === "sent") {
        setCorrStatus({ ok: true, text: copy("更正请求已发送给建模助手。助手采纳后，这里会显示“已采纳”。", "Correction sent to the assistant. It shows as adopted once the assistant changes the value.") });
        setCorrTarget(null);
        setCorrNewVal("");
        setCorrNote("");
      } else {
        // The same request id is used again, so pressing send once more cannot create a second correction.
        setCorrStatus({ ok: false, text: res.deliveryStatus === "waiting"
          ? copy("更正请求已保存，但建模助手没有运行。启动助手后请再按一次发送。", "Correction saved, but the assistant is not running. Start it, then send again.")
          : copy("更正请求已保存，但没有发送成功。请再按一次发送。", "Correction saved but not sent. Send it again.") });
      }
      await loadLinks();
    } catch (cause) {
      if (cause instanceof ConnectorError && cause.status === 409) { setCorrTarget(null); await loadLinks(); }
      setCorrStatus({ ok: false, text: errorText(cause, en, "更正请求没有提交，请稍后重试。", "The correction was not submitted. Try again later.") });
    } finally {
      setCorrBusy(false);
    }
  }

  if (!open) return null;

  const activePageObj = links?.pages.find((p) => p.key === selectedPage) ?? links?.pages[0] ?? null;
  const pageName = (p: { page: number; file: string }) => (links && links.fileCount > 1 ? `${p.file} · ` : "") + copy(`第 ${p.page} 页`, `Page ${p.page}`);
  const filteredComps = selectedCompId
    ? (links?.components ?? []).filter((c) => c.id === selectedCompId)
    : (links?.components ?? []);

  // In the body, so the styles of the page that opened it do not reach in.
  return createPortal(
    <div
      className="fd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={copy("建模助手对话框", "Assistant dialogue")}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="fd-drawer" ref={drawerRef} tabIndex={-1}>
        <header className="fd-head">
          <div className="fd-head-title">
            <h3>{copy("建模助手与资料联动", "Modeling Assistant & Links")}</h3>
            <p>
              {copy("当前页面：", "On page: ")}{VIEW_LABELS[contextView][en ? 1 : 0]}
              {contextComponent && ` · ${contextComponent.name}（${contextComponent.id}）`}
            </p>
          </div>
          <button type="button" className="fd-icon-btn" onClick={onClose} aria-label={copy("关闭对话框", "Close dialogue")}>
            <X size={16} />
          </button>
        </header>

        <nav className="fd-tabs" role="tablist" aria-label={copy("面板切换", "Panel tabs")}>
          <button type="button" role="tab" aria-selected={tab === "chat"} className={`fd-tab ${tab === "chat" ? "is-active" : ""}`} onClick={() => setTab("chat")}>
            <MessageSquare size={14} aria-hidden="true" />
            {copy("对话", "Chat")}
          </button>
          <button type="button" role="tab" aria-selected={tab === "glossary"} className={`fd-tab ${tab === "glossary" ? "is-active" : ""}`} onClick={() => setTab("glossary")}>
            <BookOpen size={14} aria-hidden="true" />
            {copy("术语图解", "Glossary")}
          </button>
          <button type="button" role="tab" aria-selected={tab === "links"} className={`fd-tab ${tab === "links" ? "is-active" : ""}`} onClick={() => setTab("links")}>
            <Link2 size={14} aria-hidden="true" />
            {copy("图纸与属性联动", "Drawing Links")}
          </button>
        </nav>

        <div className="fd-body">
          {tab === "chat" && (
            <>
              <div className="fd-shortcuts">
                {[
                  [copy("当前进度和等待事项", "Current progress and waiting items")],
                  [copy("图纸资料清单", "Source drawings inventory")],
                  [copy("支座和边界条件", "Supports and bearings")],
                  [copy("频率与振型结果", "Frequencies and mode shapes")],
                  [copy("检查结果", "Check results")],
                  [copy("校准轮次与预算", "Calibration rounds and budget")],
                ].map(([label]) => (
                  <button key={label} type="button" className="fd-chip" disabled={sending} onClick={() => void sendQuestion(label, false)}>
                    {label}
                  </button>
                ))}
              </div>

              {msgError && <p role="alert" className="fd-notice is-err">{msgError}</p>}
              {loadingMsg && !messages.length && <p className="fd-notice">{copy("正在恢复对话历史…", "Restoring dialogue history…")}</p>}
              {!loadingMsg && !messages.length && (
                <div className="fd-empty">
                  {copy(
                    "可以直接问，例如“主梁用什么材料”“前 3 阶频率”“第 9 页有哪些构件”。能从记录里查到的会立即回答并列出出处。需要判断或修改的问题会转给建模助手。",
                    "Ask, for example, “What material is the main girder?” or “First 3 modes”. Questions the records can answer are answered at once with their source. Questions that need judgment or a change go to the assistant.",
                  )}
                </div>
              )}

              <div className="fd-msg-list" aria-live="polite">
                {messages.map((m) => (
                  <article key={m.messageId} className="fd-msg" data-message-id={m.messageId}>
                    <div className="fd-msg-q">{m.question}</div>
                    <div className="fd-msg-meta">
                      <span className={`fd-badge ${m.answeredBy === "record" ? "is-record" : `is-${m.deliveryStatus ?? "sent"}`}`}>
                        {m.deliveryStatus === "executed" && <CheckCircle2 size={11} aria-hidden="true" />}
                        {statusLabel(m.deliveryStatus, en)}
                      </span>
                      {m.statusEvidence?.source && (
                        <span>
                          {copy("证据来源：", "Evidence: ")}
                          {m.statusEvidence.source === ".fem/inbox_read.jsonl"
                            ? copy("助手已读取收件箱", "Assistant read inbox")
                            : m.statusEvidence.source === ".fem/inbox.jsonl"
                              ? copy("已进入收件箱", "Queued in inbox")
                              : m.statusEvidence.source === "ledger/evidence.json"
                                ? copy("已写入任务决定", "Recorded in decisions")
                                : m.statusEvidence.source === "logs/chat.jsonl"
                                  ? copy("建模助手的对话记录", "The assistant's chat log")
                                : copy("收件接口确认", "Receipt confirmed")}
                        </span>
                      )}
                      {m.deduplicated && <span>{copy("（已去重）", "(deduplicated)")}</span>}
                    </div>

                    {m.facts && m.facts.length > 0 && (
                      <ul className="fd-facts">
                        {m.facts.map((fact, idx) => (
                          <li key={idx}>{factLines(fact, en).map((line, i) => <div key={i}>{line}</div>)}</li>
                        ))}
                      </ul>
                    )}

                    {m.replies?.map((x, i) => <p key={i} className="fd-reply">{x.text}</p>)}
                    {awaitingReply(m) && !m.replies?.length && (
                      <p className="fd-notice">{copy("建模助手正在回答，一般不到一分钟。", "The assistant is answering, usually within a minute.")}</p>
                    )}

                    {m.answeredBy === "plugin_note" && !m.statusEvidence?.source && m.deliveryStatus === "sent" && (
                      <p className="fd-citations">
                        {copy("已发出，目前没有执行回执，因此保持“已发送”状态。", "Sent to the assistant. Without execution evidence, status remains Sent.")}
                      </p>
                    )}

                    {m.deliveryReason && m.deliveryStatus === "failed" && (
                      <p className="fd-notice is-err">{copy("建模助手没有收到，可以重发。", "The assistant did not receive it. You can send it again.")}<details><summary>{copy("查看原因", "Details")}</summary>{m.deliveryReason}</details></p>
                    )}

                    {m.citations && m.citations.length > 0 && (
                      <div className="fd-citations">
                        {copy("出处：", "Sources: ")}{m.citations.map(x => citationLabel(x, en)).join(" · ")}
                      </div>
                    )}

                    <div className="fd-msg-actions">
                      {m.answeredBy === "record" && !readOnly && (
                        <button type="button" className={`fd-btn ${m.facts?.every(factUnmatched) ? "is-primary" : ""}`} disabled={sending} onClick={() => void sendQuestion(m.question, true)}>
                          <Send size={12} aria-hidden="true" />
                          {copy("转给建模助手", "Forward to assistant")}
                        </button>
                      )}
                      {(m.deliveryStatus === "failed" || m.deliveryStatus === "waiting") && (
                        <button type="button" className="fd-btn" disabled={sending} onClick={() => void retryMessage(m.messageId)}>
                          <RefreshCw size={12} aria-hidden="true" />
                          {copy("重发", "Retry")}
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}

          {tab === "glossary" && <FemGlossaryView initialTerm={initialTerm} />}

          {tab === "links" && (
            <>
              <div className="fd-shortcuts" role="group" aria-label={copy("联动视图", "Link view")}>
                <button type="button" className={`fd-chip ${linkMode === "components" ? "is-active" : ""}`} onClick={() => setLinkMode("components")}>
                  {copy("按构件查看", "By component")}
                </button>
                <button type="button" className={`fd-chip ${linkMode === "pages" ? "is-active" : ""}`} onClick={() => setLinkMode("pages")}>
                  {copy("按图纸页查看", "By drawing page")}
                </button>
                <button type="button" className={`fd-chip ${linkMode === "sheet" ? "is-active" : ""}`} onClick={() => setLinkMode("sheet")} data-testid="fd-link-mode-sheet">
                  {copy("信息表与复读差异", "Sheet & reread diff")}
                </button>
                {selectedCompId && (
                  <button type="button" className="fd-chip" onClick={() => setSelectedCompId(null)}>
                    {copy("显示全部构件", "Show all components")}
                  </button>
                )}
              </div>

              {linksError && <p role="alert" className="fd-notice is-err">{linksError}</p>}
              {corrStatus && <p role={corrStatus.ok ? "status" : "alert"} className={`fd-notice ${corrStatus.ok ? "is-ok" : "is-warn"}`}>{corrStatus.text}</p>}
              {loadingLinks && !links && <p className="fd-notice">{copy("正在读取图纸与属性关联…", "Loading drawing and property links…")}</p>}

              {corrTarget && (
                <div className="fd-link-card" style={{ borderColor: "var(--accent)" }}>
                  <strong>{copy("提交更正请求：", "Request correction: ")}{corrTarget.comp.id} · {FIELD_LABELS[corrTarget.prop.field]?.[en ? 1 : 0]}</strong>
                  <small className="fd-citations">{copy("当前值：", "Current: ")}{corrTarget.prop.value}</small>
                  <input className="fd-input" value={corrNewVal} onChange={(e) => setCorrNewVal(e.target.value)} placeholder={copy("填写建议的更正值…", "Enter corrected value…")} />
                  <input className="fd-input" value={corrNote} onChange={(e) => setCorrNote(e.target.value)} placeholder={copy("补充说明或图纸依据（可选）…", "Reason or drawing note (optional)…")} />
                  <div className="fd-msg-actions">
                    <button type="button" className="fd-btn is-primary" disabled={corrBusy || !corrNewVal.trim()} onClick={() => void submitCorrection()}>
                      {copy("发送更正请求给助手", "Send correction request")}
                    </button>
                    <button type="button" className="fd-btn" onClick={() => setCorrTarget(null)}>{copy("取消", "Cancel")}</button>
                  </div>
                </div>
              )}

              {links && linkMode === "components" && (
                <div className="fd-link-list">
                  {filteredComps.length === 0 && <p className="fd-empty">{copy("当前任务没有已记录的构件。", "No components recorded in this run yet.")}</p>}
                  {filteredComps.map((comp) => (
                    <article key={comp.id} className="fd-link-card">
                      <div className="fd-link-card-head">
                        <strong>{comp.id} · {comp.name}</strong>
                        <div className="fd-shortcuts">
                          {comp.pages.map((pg) => (
                            <button key={pg.key} type="button" className="fd-chip" onClick={() => { setSelectedPage(pg.key); setLinkMode("pages"); }}>
                              <ImageIcon size={11} aria-hidden="true" />
                              {pageName(pg)}{pg.uncertain && copy("（可能）", " (possible)")}
                            </button>
                          ))}
                        </div>
                      </div>
                      {comp.source && <p className="fd-citations">{comp.source}</p>}
                      {comp.properties.map((prop) => (
                        <div key={prop.field} className={`fd-prop-row ${prop.changedSinceLock ? "is-drift" : ""}`}>
                          <div style={{ display: "flex", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                            <span>
                              <strong>{FIELD_LABELS[prop.field]?.[en ? 1 : 0] ?? prop.field}：</strong>
                              {prop.value}
                            </span>
                            <div className="fd-msg-actions" style={{ marginTop: 0 }}>
                              <button
                                type="button"
                                className="fd-btn"
                                disabled={readOnly}
                                onClick={() => {
                                  setCorrTarget({ comp, prop, requestId: makeRequestId("cor") });
                                  setCorrNewVal(prop.value);
                                  setCorrStatus(null);
                                }}
                              >
                                {copy("更正", "Correct")}
                              </button>
                              <button
                                type="button"
                                className="fd-btn"
                                disabled={readOnly}
                                onClick={() => void toggleLock(comp, prop)}
                              >
                                {prop.locked ? <Unlock size={12} aria-hidden="true" /> : <Lock size={12} aria-hidden="true" />}
                                {prop.locked ? copy("解锁", "Unlock") : copy("锁定", "Lock")}
                              </button>
                            </div>
                          </div>
                          {prop.changedSinceLock && (
                            <span role="alert" style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, color: "#b45309" }}>
                              <AlertTriangle size={12} aria-hidden="true" />
                              {copy(`锁定值已被后续更新改动：原锁定为“${prop.lockedValue}”`, `Locked value changed later: was "${prop.lockedValue}"`)}
                            </span>
                          )}
                          {links.corrections.filter(x => x.componentId === comp.id && x.field === prop.field).slice(-1).map(x => (
                            <span key={x.correctionId} className="fd-citations">
                              {copy("更正为", "Correction to")} {x.newValue}{copy("：", ": ")}{x.adopted ? copy("已采纳", "adopted") : statusLabel(x.deliveryStatus, en)}
                            </span>
                          ))}
                        </div>
                      ))}
                    </article>
                  ))}
                </div>
              )}

              {links && linkMode === "sheet" && (() => {
                const sd = links.sheetDetails;
                const noRec = copy("没有记录", "Not recorded");
                const statusWord = (st: string | null) => {
                  if (!st) return noRec;
                  const map: Record<string, [string, string]> = {
                    given: ["资料给出", "Given"],
                    convention: ["按约定", "Convention"],
                    estimated: ["估计", "Estimated"],
                    missing: ["缺失", "Missing"],
                    decided: ["人工决定", "Engineer decision"],
                    na: ["不适用", "N/A"],
                  };
                  return map[st]?.[en ? 1 : 0] ?? st;
                };
                const catWord = (c: string) => {
                  const map: Record<string, [string, string]> = {
                    material: ["材料", "Material"],
                    component: ["构件", "Component"],
                    support: ["支座", "Support"],
                    nonstructural: ["非结构质量", "Non-structural"],
                  };
                  return map[c]?.[en ? 1 : 0] ?? c;
                };
                return (
                  <div className="fd-link-list" data-testid="fd-sheet-details">
                    <article className="fd-link-card">
                      <div className="fd-link-card-head">
                        <strong>{copy("建模信息表", "Modeling Information Sheet")}</strong>
                        <span className="fd-badge">{copy("单位：", "Units: ")}{sd?.units ?? noRec}</span>
                      </div>
                      {!sd?.sheetRecorded || sd.rows.length === 0 ? (
                        <p className="fd-empty">{noRec}</p>
                      ) : (
                        <div style={{ overflowX: "auto" }}>
                          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                            <thead>
                              <tr>
                                <th style={{ textAlign: "left", padding: "6px 4px", borderBottom: "1px solid var(--border, #d1d5db)" }}>{copy("条目", "Item")}</th>
                                <th style={{ textAlign: "left", padding: "6px 4px", borderBottom: "1px solid var(--border, #d1d5db)" }}>{copy("类别", "Category")}</th>
                                <th style={{ textAlign: "left", padding: "6px 4px", borderBottom: "1px solid var(--border, #d1d5db)" }}>{copy("状态", "Status")}</th>
                                <th style={{ textAlign: "left", padding: "6px 4px", borderBottom: "1px solid var(--border, #d1d5db)" }}>{copy("原始值", "Raw value")}</th>
                                <th style={{ textAlign: "left", padding: "6px 4px", borderBottom: "1px solid var(--border, #d1d5db)" }}>{copy("统一单位值", "Unified value")}</th>
                                <th style={{ textAlign: "left", padding: "6px 4px", borderBottom: "1px solid var(--border, #d1d5db)" }}>{copy("来源位置", "Source location")}</th>
                                <th style={{ textAlign: "left", padding: "6px 4px", borderBottom: "1px solid var(--border, #d1d5db)" }}>{copy("依据", "Basis")}</th>
                                <th style={{ textAlign: "left", padding: "6px 4px", borderBottom: "1px solid var(--border, #d1d5db)" }}>{copy("替代方案", "Alternatives")}</th>
                                <th style={{ textAlign: "left", padding: "6px 4px", borderBottom: "1px solid var(--border, #d1d5db)" }}>{copy("可能影响", "Potential impact")}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {sd.rows.map((r) => (
                                <tr key={r.id}>
                                  <td style={{ padding: "6px 4px", borderBottom: "1px solid var(--border, #e5e7eb)" }}><strong>{r.name}</strong></td>
                                  <td style={{ padding: "6px 4px", borderBottom: "1px solid var(--border, #e5e7eb)" }}>{catWord(r.category)}</td>
                                  <td style={{ padding: "6px 4px", borderBottom: "1px solid var(--border, #e5e7eb)" }}>{statusWord(r.status)}</td>
                                  <td style={{ padding: "6px 4px", borderBottom: "1px solid var(--border, #e5e7eb)" }}>{r.rawValue ?? noRec}</td>
                                  <td style={{ padding: "6px 4px", borderBottom: "1px solid var(--border, #e5e7eb)" }}>{r.unifiedValue ?? noRec}</td>
                                  <td style={{ padding: "6px 4px", borderBottom: "1px solid var(--border, #e5e7eb)" }}>{r.sourceLocation ?? noRec}</td>
                                  <td style={{ padding: "6px 4px", borderBottom: "1px solid var(--border, #e5e7eb)" }}>{r.basis ?? noRec}</td>
                                  <td style={{ padding: "6px 4px", borderBottom: "1px solid var(--border, #e5e7eb)" }}>{r.alternative ?? noRec}</td>
                                  <td style={{ padding: "6px 4px", borderBottom: "1px solid var(--border, #e5e7eb)" }}>{r.impact ?? noRec}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </article>

                    <article className="fd-link-card" data-testid="fd-reread-diff">
                      <div className="fd-link-card-head">
                        <strong>{copy("关键数据复读差异对照", "Key-data Reread Diff")}</strong>
                        {sd?.rereadDiff.recorded && (
                          <span className="fd-badge">
                            {copy(`共 ${sd.rereadDiff.items.length} 项复读记录`, `${sd.rereadDiff.items.length} reread item(s)`)}
                          </span>
                        )}
                      </div>
                      {!sd?.rereadDiff.recorded ? (
                        <p className="fd-empty">{noRec}</p>
                      ) : sd.rereadDiff.items.length === 0 ? (
                        <p className="fd-empty">{copy("已记录复读检查，当前没有差异条目。", "Reread check recorded with no difference items.")}</p>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          {sd.rereadDiff.notAnswered.length > 0 && (
                            <p className="fd-notice is-warn">
                              {copy(`仍有 ${sd.rereadDiff.notAnswered.length} 项关键数据未完成复读：${sd.rereadDiff.notAnswered.join("、")}`, `${sd.rereadDiff.notAnswered.length} key item(s) still awaiting reread: ${sd.rereadDiff.notAnswered.join(", ")}`)}
                            </p>
                          )}
                          {sd.rereadDiff.items.map((it) => (
                            <div key={it.id} className="fd-prop-row" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                              <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                                <strong>{it.id}</strong>
                                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                                  {it.numbersDiffer && <span className="fd-badge is-warn">{copy("数值差异", "Numbers differ")}</span>}
                                  {it.formDiffers && <span className="fd-badge">{copy("形式差异", "Form differs")}</span>}
                                  <span className="fd-badge is-record">
                                    {it.status === "resolved" ? copy("已解决", "Resolved") : (it.status ? it.status : noRec)}
                                  </span>
                                </div>
                              </div>
                              <div style={{ fontSize: 12 }}>
                                <div><strong>{copy("首次读数：", "First read: ")}</strong>{it.first ?? noRec}{it.firstWhere ? ` (${it.firstWhere})` : ""}</div>
                                <div><strong>{copy("独立复读：", "Reread: ")}</strong>{it.second ?? noRec}{it.secondWhere ? ` (${it.secondWhere})` : ""}</div>
                                <div><strong>{copy("处理说明：", "Resolution: ")}</strong>{it.resolution ?? noRec}</div>
                              </div>
                              {it.pages.length > 0 && (
                                <div className="fd-shortcuts">
                                  {it.pages.map((pg) => (
                                    <button key={pg.key} type="button" className="fd-chip" onClick={() => { setSelectedPage(pg.key); setLinkMode("pages"); }}>
                                      <ImageIcon size={11} aria-hidden="true" />
                                      {copy(`打开图纸第 ${pg.page} 页`, `Open page ${pg.page}`)}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </article>
                  </div>
                );
              })()}

              {links && linkMode === "pages" && (
                <div className="fd-link-list">
                  {links.pageSummary && (
                    <div className="fd-link-card" data-testid="fd-page-summary">
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 12.5 }}>
                        <span>{copy(`共 ${links.pageSummary.total} 页`, `${links.pageSummary.total} pages`)}</span>
                        <span className="fd-badge is-record">{copy(`细读 ${links.pageSummary.read}`, `${links.pageSummary.read} read closely`)}</span>
                        <span className="fd-badge">{copy(`概览 ${links.pageSummary.overview}`, `${links.pageSummary.overview} overview`)}</span>
                        <span className="fd-badge">{copy(`未读 ${links.pageSummary.unread}`, `${links.pageSummary.unread} unread`)}</span>
                        {links.pageSummary.needsVision > 0 && (
                          <span className="fd-badge is-warn">{copy(`需视觉读取（无文字） ${links.pageSummary.needsVision}`, `Needs vision (no text): ${links.pageSummary.needsVision}`)}</span>
                        )}
                        {links.pageSummary.notExtracted > 0 && (
                          <span className="fd-badge">{copy(`文字未提取 ${links.pageSummary.notExtracted}`, `Text not extracted: ${links.pageSummary.notExtracted}`)}</span>
                        )}
                      </div>
                      {(links.referencedNotReadClosely?.length ?? 0) > 0 && (
                        <div style={{ marginTop: 8 }} data-testid="fd-ref-not-close">
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12.5, color: "#b45309", marginBottom: 4 }}>
                            <AlertTriangle size={13} aria-hidden="true" />
                            <strong>{copy("引用了但未细读的页面：", "Referenced pages not read closely:")}</strong>
                          </div>
                          <div className="fd-shortcuts">
                            {links.referencedNotReadClosely!.map((p) => (
                              <button
                                key={p.key}
                                type="button"
                                className="fd-chip"
                                onClick={() => setSelectedPage(p.key)}
                              >
                                {pageName(p)} · {p.readLevel === "overview" ? copy("仅概览", "overview only") : copy("未读", "unread")}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {(links.unreadPages?.length ?? 0) > 0 && (
                        <details style={{ marginTop: 6, fontSize: 12.5 }}>
                          <summary style={{ cursor: "pointer" }}>
                            {copy(`查看未读页面清单（${links.unreadPages!.length} 页）`, `Show unread pages (${links.unreadPages!.length})`)}
                          </summary>
                          <div className="fd-shortcuts" style={{ marginTop: 6 }}>
                            {links.unreadPages!.map((p) => (
                              <button key={p.key} type="button" className="fd-chip" onClick={() => setSelectedPage(p.key)}>
                                {pageName(p)}
                              </button>
                            ))}
                          </div>
                        </details>
                      )}
                    </div>
                  )}

                  {(links.overviewFiles?.length ?? 0) > 0 && (
                    <details className="fd-link-card" data-testid="fd-overview-thumbs">
                      <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 600 }}>
                        {copy(`图纸总览缩略图（${links.overviewFiles!.length} 张）`, `Drawing overview sheets (${links.overviewFiles!.length})`)}
                      </summary>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 8, marginTop: 8 }}>
                        {links.overviewFiles!.map((ov, idx) => (
                          <div key={ov} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <FemAuthImage
                              taskName={taskName}
                              connectorKey={connectorKey}
                              runId={runId}
                              path={ov}
                              alt={copy(`图纸总览图 ${idx + 1}`, `Drawing overview sheet ${idx + 1}`)}
                            />
                            <small className="fd-citations">{copy(`总览 ${idx + 1}`, `Overview ${idx + 1}`)}</small>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}

                  <form
                    style={{ display: "flex", gap: 6, alignItems: "center" }}
                    onSubmit={(e) => { e.preventDefault(); setAppliedPageQuery(pageQuery.trim()); }}
                  >
                    <input
                      type="search"
                      className="fd-input"
                      data-testid="fd-page-search-input"
                      style={{ flex: 1, minWidth: 0 }}
                      value={pageQuery}
                      onChange={(e) => setPageQuery(e.target.value)}
                      placeholder={copy("按关键词检索图纸文字…", "Search extracted drawing text…")}
                      aria-label={copy("检索图纸文字", "Search drawing text")}
                    />
                    <button type="submit" className="fd-btn" style={{ whiteSpace: "nowrap", flexShrink: 0 }} disabled={loadingLinks}>
                      {copy("检索", "Search")}
                    </button>
                    {appliedPageQuery && (
                      <button
                        type="button"
                        className="fd-btn"
                        style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                        onClick={() => { setPageQuery(""); setAppliedPageQuery(""); }}
                      >
                        {copy("清除", "Clear")}
                      </button>
                    )}
                  </form>

                  {links.pages.length === 0 ? (
                    <p className="fd-empty">{copy("当前任务还没有图纸页或来源页引用。", "No drawing pages or page references found yet.")}</p>
                  ) : (
                    <>
                      <div className="fd-shortcuts">
                        {links.pages.map((p) => {
                          const isMatch = appliedPageQuery ? p.searchMatch === true : false;
                          const levelMark = p.readLevel === "read"
                            ? copy("细读", "read")
                            : p.readLevel === "overview"
                              ? copy("概览", "ovw")
                              : copy("未读", "unread");
                          const textMark = p.textExtracted
                            ? (p.needsVision ? copy(" · 需视觉读取", " · vision") : "")
                            : copy(" · 未提取", " · no idx");
                          return (
                            <button
                              key={p.key}
                              type="button"
                              className={`fd-chip ${activePageObj?.key === p.key ? "is-active" : ""}`}
                              style={isMatch ? { borderColor: "var(--accent)", fontWeight: 600 } : undefined}
                              onClick={() => setSelectedPage(p.key)}
                            >
                              {pageName(p)} · {levelMark}{textMark} ({p.components.length})
                            </button>
                          );
                        })}
                      </div>
                      {appliedPageQuery && (
                        <p className="fd-citations" data-testid="fd-page-search-summary">
                          {copy(
                            `关键词“${appliedPageQuery}”匹配 ${links.pages.filter((p) => p.searchMatch === true).length} 页（未提取文字的页不计入文字匹配）。`,
                            `"${appliedPageQuery}" matched ${links.pages.filter((p) => p.searchMatch === true).length} page(s) (pages without extracted text are not searched).`,
                          )}
                        </p>
                      )}
                      {activePageObj && (
                        <article className="fd-link-card">
                          <div className="fd-link-card-head">
                            <strong>{activePageObj.file} · {copy(`第 ${activePageObj.page} 页`, `page ${activePageObj.page}`)}</strong>
                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                              <span className="fd-badge is-record">
                                {activePageObj.readLevel === "read"
                                  ? copy("已细读", "Read closely")
                                  : activePageObj.readLevel === "overview"
                                    ? copy("已概览", "Overview")
                                    : copy("未读", "Unread")}
                              </span>
                              {activePageObj.textExtracted ? (
                                activePageObj.needsVision ? (
                                  <span className="fd-badge is-warn">{copy("需视觉读取（未检测到文字）", "Needs vision reading (no text)")}</span>
                                ) : (
                                  <span className="fd-badge">{copy(`已提取 ${activePageObj.textChars ?? 0} 字`, `${activePageObj.textChars ?? 0} chars extracted`)}</span>
                                )
                              ) : (
                                <span className="fd-badge">{copy("没有提取文字记录", "Text not extracted")}</span>
                              )}
                            </div>
                          </div>
                          {activePageObj.matchSnippet && (
                            <p className="fd-citations" style={{ background: "var(--surface-2, rgba(0,0,0,0.04))", padding: "6px 8px", borderRadius: 6 }}>
                              <strong>{copy("匹配片段：", "Match: ")}</strong>…{activePageObj.matchSnippet}…
                            </p>
                          )}
                          {!activePageObj.matchSnippet && activePageObj.textPreview && (
                            <p className="fd-citations">{activePageObj.textPreview}{(activePageObj.textChars ?? 0) > activePageObj.textPreview.length ? "…" : ""}</p>
                          )}
                          {activePageObj.fullPageFile ? (
                            <>
                              <FemAuthImage
                                taskName={taskName}
                                connectorKey={connectorKey}
                                runId={runId}
                                path={activePageObj.fullPageFile}
                                alt={copy(`图纸第 ${activePageObj.page} 页`, `Drawing page ${activePageObj.page}`)}
                                boxes={activePageObj.crops.flatMap((c) => c.bbox ?? [])}
                              />
                              {!activePageObj.crops.some((c) => c.hasCropCoords) && (
                                <p className="fd-citations">
                                  {copy("读图时没有在这一页截取局部。", "No detail was cropped from this page.")}
                                </p>
                              )}
                            </>
                          ) : activePageObj.crops[0] ? (
                            <>
                              <FemAuthImage
                                taskName={taskName}
                                connectorKey={connectorKey}
                                runId={runId}
                                path={activePageObj.crops[0].file}
                                alt={copy(`图纸第 ${activePageObj.page} 页局部`, `Drawing page ${activePageObj.page} crop`)}
                              />
                            </>
                          ) : (
                            <p className="fd-notice">{copy("没有找到这一页的渲染图像。", "No rendered image found for this page.")}</p>
                          )}

                          <strong style={{ fontSize: 13 }}>{copy("本页关联的构件", "Components referencing this page")}</strong>
                          {activePageObj.components.length === 0 ? (
                            <p className="fd-citations">{copy("暂无构件引用此页。", "No components reference this page.")}</p>
                          ) : (
                            <div className="fd-shortcuts">
                              {activePageObj.components.map((c) => (
                                <button
                                  key={c.id}
                                  type="button"
                                  className="fd-chip"
                                  onClick={() => { setSelectedCompId(c.id); setLinkMode("components"); }}
                                >
                                  {c.id} · {c.name}{c.uncertain && copy("（可能）", " (possible)")}
                                </button>
                              ))}
                            </div>
                          )}
                        </article>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {tab === "chat" && (
          <footer className="fd-foot">
            <textarea
              className="fd-textarea"
              value={draft}
              disabled={sending}
              maxLength={4000}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={copy("输入问题，例如：第 3 阶频率是多少？", "Ask a question, for example: what is mode 3?")}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && draft.trim()) {
                  void sendQuestion(draft, false);
                }
              }}
            />
            <div className="fd-foot-row">
              <button type="button" className="fd-btn" disabled={readOnly || sending || !draft.trim()} onClick={() => void sendQuestion(draft, true)}>
                <Send size={13} aria-hidden="true" />
                {copy("转给建模助手", "Forward to assistant")}
              </button>
              <button type="button" className="fd-btn is-primary" disabled={sending || !draft.trim()} onClick={() => void sendQuestion(draft, false)}>
                <MessageSquare size={13} aria-hidden="true" />
                {sending ? copy("正在发送…", "Sending…") : copy("提问", "Ask")}
              </button>
            </div>
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}
