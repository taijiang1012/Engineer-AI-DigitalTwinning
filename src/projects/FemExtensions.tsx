import { useCallback, useEffect, useRef, useState } from "react";
import { useLanguage } from "../design/Language";
import {
  fem,
  type FemRefDirectionRow,
  type FemRefsResponse,
  type FemResearchLogResponse,
  type FemResearchLogEvent,
} from "../setup/connector";
import FemWalking from "./FemWalking";
import "./femExtensions.css";

type Props = {
  taskName: string;
  projectName?: string;
  connectorKey: string;
  runId?: string;
  readOnly?: boolean;
};

type ExtTab = "refs" | "walking" | "research";

function fmtDate(iso: string | null | undefined, en: boolean): string {
  if (!iso) return en ? "No time recorded" : "没有时间记录";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(en ? "en-US" : "zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function friendlyError(err: unknown, en: boolean): string {
  const msg = err instanceof Error ? err.message : String(err || "");
  if (!msg) return en ? "Request failed." : "请求失败，请稍后重试。";
  if (/non-finite|nan|infinity/i.test(msg)) {
    return en ? "Numbers like NaN or Infinity are not allowed." : "不允许输入 NaN 或 Infinity 等非有限数值。";
  }
  if (/symlink|traversal/i.test(msg)) {
    return en ? "Unsafe file path or symlink was rejected." : "已拒绝不安全的文件路径或符号链接。";
  }
  return en ? "Request failed. Check the local assistant and try again." : "请求失败，请检查本机助手的连接后再试。";
}

function originLabel(origin: FemRefDirectionRow["origins"][number], en: boolean): string {
  switch (origin) {
    case "literature":
      return en ? "Literature" : "文献";
    case "pattern":
      return en ? "Error pattern" : "误差规律";
    case "property":
      return en ? "Component property" : "构件属性";
    case "ai":
      return en ? "Model inference" : "模型自身推断";
    case "engineer":
      return en ? "Engineer input" : "工程师补充";
    default:
      return en ? "Source unspecified" : "来源未注明";
  }
}

function roleLabel(role: string, en: boolean): string {
  switch (role) {
    case "PRIOR_GUIDANCE":
      return en ? "Prior guidance" : "先验指导";
    case "METHOD_EVIDENCE":
      return en ? "Method evidence" : "方法依据";
    case "CASE_OBSERVATION":
      return en ? "Other bridge case (reference only)" : "其他桥梁案例（仅作参考）";
    case "CAUTION_LIMITATION":
      return en ? "Caution / limitation" : "注意事项与限制";
    case "METRIC_DEFINITION":
      return en ? "Metric definition" : "指标定义";
    default:
      return en ? "General" : "一般参考";
  }
}

function logKindLabel(kind: string, en: boolean): string {
  switch (kind) {
    case "advice":
      return en ? "Advice" : "建议";
    case "answer":
      return en ? "Answer" : "回答";
    case "change":
      return en ? "Change" : "变更";
    case "revert":
      return en ? "Rollback" : "回退";
    case "operation":
      return en ? "Operation" : "操作";
    case "walking":
      return en ? "Pedestrian response" : "行人响应";
    case "refs":
      return en ? "Literature" : "文献";
    default:
      return en ? "Event" : "记录";
  }
}

const logActions: Record<string, [string, string]> = {
  review_answer: ["回答问题", "Answer question"],
  review_submit: ["提交回答", "Submit answers"],
  stopa_decision: ["停点 A 决定", "Stop A decision"],
  stopb_decision: ["冻结停点 B 验证计划", "Freeze Stop B plan"],
  stopc_decision: ["停点 C 决定", "Stop C decision"],
  calibration_proposal: ["创建校准提案", "Create calibration proposal"],
  proposal_approve: ["批准校准提案", "Approve proposal"],
  proposal_reject: ["拒绝校准提案", "Reject proposal"],
  round_create: ["建立校准轮次", "Create round"],
  round_revert: ["从早期版本继续校准", "Resume from an earlier version"],
  round_reconfirm: ["重新授权校准轮次", "Reauthorize round"],
  batch_create: ["建立敏感性批次", "Create sensitivity batch"],
  batch_approve: ["批准敏感性批次", "Approve sensitivity batch"],
  batch_reject: ["拒绝敏感性批次", "Reject sensitivity batch"],
  batch_results: ["导入敏感性结果", "Import sensitivity results"],
  component_change_apply: ["应用构件修改", "Apply component change"],
  component_change_reject: ["拒绝构件修改", "Reject component change"],
  component_ask: ["提出构件问题", "Ask about a component"],
  branch_create: ["从检查点开分支", "Branch from checkpoint"],
  run_switch: ["切换运行", "Switch run"],
  upload_record: ["上传行走记录", "Upload walking record"],
  upload_metadata: ["上传行走记录表", "Upload walking record table"],
  predict: ["冻结行人预测", "Freeze walking prediction"],
  reveal_test: ["揭示测试组", "Reveal test group"],
  reveal_blind: ["揭示盲组", "Reveal blind group"],
};

function logSummary({ meta }: FemResearchLogEvent, en: boolean) {
  const decisions: Record<string, [string, string]> = {
    approve: ["批准", "Approved"], request_changes: ["要求修改", "Requested changes"],
    freeze: ["冻结", "Frozen"], accept: ["接受", "Accepted"],
    repair: ["要求修正", "Repair requested"], need_info: ["需要补充资料", "Requested information"],
  };
  return [
    decisions[String(meta.action)]?.[en ? 1 : 0],
    meta.questionId, meta.proposalId, meta.roundId, meta.batchId, meta.componentId,
    Array.isArray(meta.componentIds) && meta.componentIds.join(", "),
    typeof meta.questionCount === "number" && (en ? `${meta.questionCount} answers` : `${meta.questionCount} 条回答`),
  ].filter(v => typeof v === "string" && v).join(" · ") || "—";
}

export default function FemExtensions({ taskName, projectName, connectorKey, runId, readOnly }: Props) {
  const { locale } = useLanguage();
  const en = locale === "en";

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ExtTab>("refs");

  // Literature state
  const [refsData, setRefsData] = useState<FemRefsResponse | null>(null);
  const [refsLoading, setRefsLoading] = useState(false);
  const [refsError, setRefsError] = useState<string | null>(null);
  const [refsQ, setRefsQ] = useState("");
  const [refsTopic, setRefsTopic] = useState("");
  const [refsRole, setRefsRole] = useState("");
  const [refsSystem, setRefsSystem] = useState("");
  const [showMaint, setShowMaint] = useState(false);

  // Research log state
  const [logData, setLogData] = useState<FemResearchLogResponse | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [logNotice, setLogNotice] = useState<string | null>(null);
  const [confirmDeleteLog, setConfirmDeleteLog] = useState(false);

  const loadRefs = useCallback(async (opts?: { q?: string; topic?: string; role?: string; system?: string }) => {
    setRefsLoading(true);
    setRefsError(null);
    try {
      const res = await fem.refs(connectorKey, {
        task: taskName,
        run: runId,
        q: opts?.q ?? refsQ,
        topic: opts?.topic ?? refsTopic,
        role: opts?.role ?? refsRole,
        system: opts?.system ?? refsSystem,
        limit: 40,
      });
      setRefsData(res);
    } catch (err) {
      setRefsError(friendlyError(err, en));
    } finally {
      setRefsLoading(false);
    }
  }, [connectorKey, taskName, runId, refsQ, refsTopic, refsRole, refsSystem, en]);

  const loadLog = useCallback(async () => {
    setLogLoading(true);
    setLogError(null);
    try {
      const res = await fem.researchLog(connectorKey, taskName, runId);
      setLogData(res);
    } catch (err) {
      setLogError(friendlyError(err, en));
    } finally {
      setLogLoading(false);
    }
  }, [connectorKey, taskName, runId, en]);

  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    if (open && tab === "refs" && !refsData && !refsLoading && !refsError) void loadRefs();
  }, [open, tab, refsData, refsLoading, refsError, loadRefs]);
  useEffect(() => {
    if (open && tab === "research") void loadLog();
  }, [open, tab, loadLog]);

  const handleToggleLog = async (nextEnabled: boolean) => {
    setLogError(null);
    setLogNotice(null);
    setLogLoading(true);
    try {
      await fem.setResearchLogConfig(connectorKey, { task: taskName, run: runId, enabled: nextEnabled });
      await loadLog();
      setLogNotice(
        nextEnabled
          ? (en ? "Research logging is now turned on." : "已打开研究日志记录。")
          : (en ? "Research logging is now turned off." : "已关闭研究日志记录。"),
      );
    } catch (err) {
      setLogError(friendlyError(err, en));
    } finally {
      setLogLoading(false);
    }
  };

  const handleExportLog = async (redact: boolean) => {
    setLogError(null);
    setLogNotice(null);
    setLogLoading(true);
    try {
      const payload = await fem.exportResearchLog(connectorKey, { task: taskName, projectName, run: runId, redact });
      if (!active.current) return;
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = redact ? "research-log-redacted.json" : "research-log.json";
      a.click();
      URL.revokeObjectURL(url);
      setLogNotice(
        redact
          ? (en ? "Exported redacted research log with stable pseudonyms." : "已导出脱敏研究日志（敏感名称、路径与自由文字已替换为稳定代号）。")
          : (en ? "Exported research log." : "已导出研究日志。"),
      );
    } catch (err) {
      setLogError(friendlyError(err, en));
    } finally {
      setLogLoading(false);
    }
  };

  const handleDeleteLog = async () => {
    setLogError(null);
    setLogNotice(null);
    setLogLoading(true);
    try {
      const res = await fem.deleteResearchLog(connectorKey, { task: taskName, run: runId, confirm: true });
      setConfirmDeleteLog(false);
      await loadLog();
      setLogNotice(
        en
          ? `Deleted ${res.deletedEvents} research log event(s). Engineering audit records were not affected.`
          : `已删除 ${res.deletedEvents} 条研究日志。工程审计记录不受影响。`,
      );
    } catch (err) {
      setLogError(friendlyError(err, en));
    } finally {
      setLogLoading(false);
    }
  };

  return (
    <section className="fem-ext-card" data-testid="fem-extensions">
      <button
        type="button"
        className="fem-ext-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <div className="fem-ext-toggle-main">
          <span className="fem-ext-title">
            {en ? "Extensions: Literature, Pedestrian Response & Research Log" : "扩展功能：文献与适用范围、行人响应、研究日志"}
          </span>
          <span className="fem-ext-subtitle">
            {en
              ? "Optional tools kept separate from the main workflow."
              : "可选的只读参考、验收后验证与行为日志工具，折叠收起不打扰主流程。"}
          </span>
        </div>
        <span className="fem-ext-badge">{open ? (en ? "Collapse" : "收起") : (en ? "Expand" : "展开")}</span>
      </button>

      {open && (
        <div className="fem-ext-body">
          <div className="fem-ext-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "refs"}
              className={`fem-ext-tab ${tab === "refs" ? "active" : ""}`}
              onClick={() => setTab("refs")}
            >
              {en ? "Literature & Ranges" : "文献与适用范围"}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "walking"}
              className={`fem-ext-tab ${tab === "walking" ? "active" : ""}`}
              onClick={() => setTab("walking")}
            >
              {en ? "Pedestrian Response" : "行人响应"}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "research"}
              className={`fem-ext-tab ${tab === "research" ? "active" : ""}`}
              onClick={() => setTab("research")}
            >
              {en ? "Research Log" : "研究日志"}
            </button>
          </div>

          {tab === "refs" && (
            <div className="fem-ext-list">
              <div className="fem-ext-notice">
                {en
                  ? "Literature cards are read-only guidance from the running plugin library. Values reported for other bridges are reference only and cannot be directly applied to this structure."
                  : "文献卡片仅从运行中的插件文献库只读读取。别的桥的参数数值只作参考，界面不提供“直接套用”，也不能替代工程师决定。"}
              </div>

              {refsData && (
                <div className="fem-ext-stats">
                  <span className="fem-ext-stat">
                    <strong>{refsData.version.sources}</strong>
                    {en ? "sources" : "份来源"}
                  </span>
                  <span className="fem-ext-stat">
                    <strong>{refsData.version.cards}</strong>
                    {en ? "evidence cards" : "张证据卡"}
                  </span>
                  <span className="fem-ext-stat">
                    <strong>{refsData.version.cardsChecked}</strong>
                    {en ? "checked" : "已核查"}
                  </span>
                  <span className="fem-ext-stat">
                    <strong>{refsData.version.cardsUnchecked}</strong>
                    {en ? "unchecked" : "未核查"}
                  </span>
                  <span className="fem-ext-stat fem-ext-mono">
                    {en ? "Library version" : "文献库版本"}: {refsData.version.hash || "—"} ({refsData.version.date || "—"})
                  </span>
                </div>
              )}

              <div className="fem-ext-filters">
                <div className="fem-ext-field">
                  <label htmlFor="fem-ext-q">{en ? "Keyword" : "关键词"}</label>
                  <input
                    id="fem-ext-q"
                    value={refsQ}
                    onChange={(e) => setRefsQ(e.target.value)}
                    placeholder={en ? "e.g. bearing, damping, cable" : "如：支座、阻尼、吊杆"}
                  />
                </div>
                <div className="fem-ext-field">
                  <label htmlFor="fem-ext-topic">{en ? "Topic" : "主题"}</label>
                  <select id="fem-ext-topic" value={refsTopic} onChange={(e) => setRefsTopic(e.target.value)}>
                    <option value="">{en ? "All topics" : "全部主题"}</option>
                    {(refsData?.topics || []).map((t) => (
                      <option key={t.topic} value={t.topic}>
                        {t.topic} ({t.count})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="fem-ext-field">
                  <label htmlFor="fem-ext-role">{en ? "Evidence role" : "证据类型"}</label>
                  <select id="fem-ext-role" value={refsRole} onChange={(e) => setRefsRole(e.target.value)}>
                    <option value="">{en ? "All roles" : "全部类型"}</option>
                    <option value="PRIOR_GUIDANCE">{en ? "Prior guidance" : "先验指导"}</option>
                    <option value="METHOD_EVIDENCE">{en ? "Method evidence" : "方法依据"}</option>
                    <option value="CASE_OBSERVATION">{en ? "Other bridge case" : "其他桥梁案例"}</option>
                    <option value="CAUTION_LIMITATION">{en ? "Caution / limitation" : "注意事项"}</option>
                    <option value="METRIC_DEFINITION">{en ? "Metric definition" : "指标定义"}</option>
                  </select>
                </div>
                <div className="fem-ext-field">
                  <label htmlFor="fem-ext-sys">{en ? "Code system" : "规范体系"}</label>
                  <select id="fem-ext-sys" value={refsSystem} onChange={(e) => setRefsSystem(e.target.value)}>
                    <option value="">{en ? "All systems" : "全部体系"}</option>
                    <option value="US">US</option>
                    <option value="CN">CN</option>
                    <option value="EU">EU</option>
                    <option value="neutral">{en ? "Neutral" : "通用文献"}</option>
                  </select>
                </div>
                <button
                  type="button"
                  className="fem-ext-btn primary"
                  disabled={refsLoading}
                  onClick={() => void loadRefs()}
                >
                  {refsLoading ? (en ? "Searching…" : "检索中…") : (en ? "Search cards" : "检索证据卡")}
                </button>
              </div>

              {refsError && <div className="fem-ext-notice danger">{refsError}</div>}

              {refsLoading && !refsData && (
                <div className="fem-ext-muted">{en ? "Loading plugin literature library…" : "正在读取插件文献库…"}</div>
              )}

              {refsData && (
                <>
                  <div className="fem-ext-muted">
                    {en
                      ? `Showing ${refsData.cards.length} of ${refsData.totalMatched} matching card(s).`
                      : `共匹配 ${refsData.totalMatched} 张证据卡，当前显示前 ${refsData.cards.length} 张。`}
                  </div>
                  <div className="fem-ext-list">
                    {refsData.cards.map((c) => (
                      <article key={c.cardId} className="fem-ext-item">
                        <div className="fem-ext-item-head">
                          <strong>{c.title}</strong>
                          <div className="fem-ext-badges">
                            <span className={`fem-ext-badge ${c.isChecked ? "ok" : "warn"}`}>
                              {c.isChecked ? (en ? "Checked against source" : "已核查原文") : (en ? "Unverified draft" : "未核查草稿")}
                            </span>
                            <span className="fem-ext-badge">{roleLabel(c.evidenceRole, en)}</span>
                            <span className="fem-ext-badge">{c.system}</span>
                          </div>
                        </div>
                        <div className="fem-ext-muted">
                          {c.source}
                          {c.year ? ` (${c.year})` : ""}
                          {" · "}
                          {en ? "Page" : "页码"}: {c.printedPage || c.pdfPage || "—"}
                          {c.pdfPage && c.printedPage && String(c.printedPage) !== String(c.pdfPage)
                            ? ` (PDF p.${c.pdfPage})`
                            : ""}
                          {c.doi ? ` · DOI: ${c.doi}` : ""}
                        </div>
                        <div>{c.claim}</div>
                        {c.limitations && (
                          <div className="fem-ext-muted">
                            {en ? "Scope & limitations: " : "适用限制："}
                            {c.limitations}
                          </div>
                        )}
                        {c.isCaseObservation && (
                          <div className="fem-ext-muted">
                            {en
                              ? "Reference only: these values belong to the cited bridge and cannot be applied directly."
                              : "仅作参考：该数值属于所引桥梁，不可直接套用到当前结构。"}
                          </div>
                        )}
                      </article>
                    ))}
                  </div>

                  {refsData.ranges.length > 0 && (
                    <>
                      <h4 className="fem-ext-subhead">{en ? "Value ranges by code system" : "分规范体系的参考范围"}</h4>
                      <div className="fem-ext-table-wrap">
                        <table className="fem-ext-table">
                          <thead>
                            <tr>
                              <th>{en ? "Quantity" : "物理量"}</th>
                              <th>{en ? "Unit" : "单位"}</th>
                              <th>{en ? "Entries (not merged)" : "各体系取值（不合并）"}</th>
                              <th>{en ? "Difference" : "差异提示"}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {refsData.ranges.map((r) => (
                              <tr key={r.id}>
                                <td>{(en ? r.title.en : r.title.zh) || r.title.en || r.id}</td>
                                <td>{r.unit || "—"}</td>
                                <td>
                                  {r.entries.map((e, i) => (
                                    <div key={i}>
                                      <strong>{e.system || "—"}</strong>:{" "}
                                      {e.value !== undefined && e.value !== null
                                        ? e.value
                                        : `${e.lower ?? "—"} – ${e.upper ?? "—"}`}
                                      {e.status ? ` (${e.status === "verified" ? (en ? "checked" : "已核查") : (en ? "working value" : "暂定值")})` : ""}
                                    </div>
                                  ))}
                                </td>
                                <td>
                                  {r.conflict ? (
                                    <span className="fem-ext-badge warn">{en ? "Differs by code" : "体系间不同"}</span>
                                  ) : (
                                    <span className="fem-ext-muted">{r.entries.length < 2
                                      ? (en ? "No comparison" : "没有比较") : (en ? "No conflict reported" : "未报告差异")}</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}

                  <h4 className="fem-ext-subhead">{en ? "Calibration direction table (by source)" : "校准方向表（按依据来源分开标明）"}</h4>
                  {!refsData.directions.available ? (
                    <div className="fem-ext-muted">
                      {en
                        ? "No calibration direction table has been generated for this run yet."
                        : "当前运行还没有生成校准方向表。"}
                    </div>
                  ) : (
                    <>
                      <div className="fem-ext-badges">
                        <span className="fem-ext-badge src-literature">
                          {en ? "Literature" : "文献"}: {refsData.directions.counts.literature || 0}
                        </span>
                        <span className="fem-ext-badge src-pattern">
                          {en ? "Error pattern" : "误差规律"}: {refsData.directions.counts.pattern || 0}
                        </span>
                        <span className="fem-ext-badge src-property">
                          {en ? "Component property" : "构件属性"}: {refsData.directions.counts.property || 0}
                        </span>
                        <span className="fem-ext-badge src-ai">
                          {en ? "Model inference" : "模型自身推断"}: {refsData.directions.counts.ai || 0}
                        </span>
                        <span className="fem-ext-badge">
                          {originLabel("unknown", en)}: {refsData.directions.counts.unknown || 0}
                        </span>
                      </div>
                      <div className="fem-ext-table-wrap">
                        <table className="fem-ext-table">
                          <thead>
                            <tr>
                              <th>{en ? "Direction" : "方向"}</th>
                              <th>{en ? "Component" : "构件"}</th>
                              <th>{en ? "Origin (separated)" : "依据来源（分开标明）"}</th>
                              <th>{en ? "Reason / expectation" : "理由与预期影响"}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {refsData.directions.rows.map((row, idx) => (
                              <tr key={`${row.id}-${idx}`}>
                                <td>{row.title || row.id}</td>
                                <td>{row.component || "—"}</td>
                                <td>
                                  <div className="fem-ext-badges">
                                    {(row.origins.length ? row.origins : ["unknown"] as const).map((o) => (
                                      <span key={o} className={`fem-ext-badge src-${o}`}>
                                        {originLabel(o, en)}
                                      </span>
                                    ))}
                                  </div>
                                </td>
                                <td>
                                  {row.why || row.expects ? <>{row.why}<div>{row.expects}</div></> : "—"}
                                  {row.otherSystem && <div className="fem-ext-muted">
                                    {en ? "Other code system. Reference only." : "先例来自其他规范体系，仅供参考。"}
                                  </div>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}

                  <div className="fem-ext-row">
                    <button type="button" className="fem-ext-btn" onClick={() => setShowMaint((v) => !v)}>
                      {showMaint
                        ? (en ? "Hide read-only coverage & unchecked list" : "收起只读覆盖率与未核查清单")
                        : (en ? "View read-only coverage & unchecked list" : "查看只读覆盖率与未核查清单")}
                    </button>
                    <span className="fem-ext-muted">
                      {en ? "Editing the plugin library is disabled here." : "网站不提供修改插件文献库的操作。"}
                    </span>
                  </div>

                  {showMaint && (
                    <div className="fem-ext-list">
                      <div className="fem-ext-muted">
                        {en
                          ? `Unchecked cards: ${refsData.maintenance.uncheckedTotal} (showing up to ${refsData.maintenance.uncheckedCards.length}).`
                          : `未核查证据卡共 ${refsData.maintenance.uncheckedTotal} 张（列表最多显示 ${refsData.maintenance.uncheckedCards.length} 张）。`}
                      </div>
                      {refsData.maintenance.coverage.available && refsData.maintenance.coverage.output && (
                        <pre className="fem-ext-pre">{refsData.maintenance.coverage.output}</pre>
                      )}
                      {refsData.maintenance.uncheckedCards.length > 0 && (
                        <div className="fem-ext-table-wrap">
                          <table className="fem-ext-table">
                            <thead>
                              <tr>
                                <th>{en ? "Card" : "卡片编号"}</th>
                                <th>{en ? "Source" : "来源"}</th>
                                <th>{en ? "Topic" : "主题"}</th>
                                <th>{en ? "Page" : "页码"}</th>
                                <th>{en ? "Status" : "状态"}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {refsData.maintenance.uncheckedCards.map((u) => (
                                <tr key={u.cardId}>
                                  <td className="fem-ext-mono">{u.cardId}</td>
                                  <td>{u.title}</td>
                                  <td>{u.topic}</td>
                                  <td>{u.printedPage || u.pdfPage || "—"}</td>
                                  <td>
                                    <span className="fem-ext-badge warn">
                                      {en ? "Unverified" : "未核查"}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {tab === "walking" && (
            <FemWalking taskName={taskName} connectorKey={connectorKey} runId={runId} readOnly={readOnly} en={en}/>
          )}

          {tab === "research" && (
            <div className="fem-ext-list">
              <div className="fem-ext-notice">
                {en
                  ? "Research log is stored separately from engineering audit records. It is turned off by default and never records model internal thinking."
                  : "研究日志与工程审计分开存放。默认关闭，仅在您明确打开后开始记录，不记录模型的内部思考。"}
              </div>

              {readOnly && <span className="fem-ext-muted">{en ? "Historical runs are read-only." : "历史运行仅供查阅，无法更改日志设置或删除记录。"}</span>}
              {logError && <div className="fem-ext-notice danger">{logError} <button type="button" className="fem-ext-btn" disabled={logLoading} onClick={() => void loadLog()}>{en ? "Reload log" : "重新读取日志"}</button></div>}
              {logNotice && <div className="fem-ext-notice">{logNotice}</div>}

              {logLoading && !logData && (
                <div className="fem-ext-muted">{en ? "Loading research log…" : "正在读取研究日志…"}</div>
              )}

              {logData && (
                <>
                  <div className="fem-ext-row">
                    <span className={`fem-ext-badge ${logData.enabled ? "ok" : ""}`}>
                      {logData.enabled ? (en ? "Recording ON" : "记录已开启") : (en ? "Recording OFF (default)" : "记录已关闭（默认）")}
                    </span>
                    <button
                      type="button"
                      className={`fem-ext-btn ${logData.enabled ? "" : "primary"}`}
                      disabled={readOnly || logLoading}
                      onClick={() => void handleToggleLog(!logData.enabled)}
                    >
                      {logData.enabled
                        ? (en ? "Turn off research log" : "关闭研究日志")
                        : (en ? "Turn on research log" : "打开研究日志")}
                    </button>
                    <button
                      type="button"
                      className="fem-ext-btn"
                      disabled={logLoading}
                      onClick={() => void handleExportLog(true)}
                    >
                      {en ? "Export redacted JSON" : "导出脱敏日志"}
                    </button>
                    <button
                      type="button"
                      className="fem-ext-btn"
                      disabled={logLoading}
                      onClick={() => void handleExportLog(false)}
                    >
                      {en ? "Export raw JSON" : "导出原始日志"}
                    </button>
                    {!confirmDeleteLog ? (
                      <button
                        type="button"
                        className="fem-ext-btn danger"
                        disabled={readOnly || logLoading || logData.totalCount === 0}
                        onClick={() => setConfirmDeleteLog(true)}
                      >
                        {en ? "Delete research log" : "删除研究日志"}
                      </button>
                    ) : (
                      <div className="fem-ext-row">
                        <span className="fem-ext-muted">
                          {en
                            ? "Delete only research log? Engineering audit stays intact."
                            : "仅删除研究日志，不影响工程审计，确认删除？"}
                        </span>
                        <button
                          type="button"
                          className="fem-ext-btn danger"
                          disabled={readOnly || logLoading}
                          onClick={() => void handleDeleteLog()}
                        >
                          {en ? "Confirm delete" : "确认删除"}
                        </button>
                        <button
                          type="button"
                          className="fem-ext-btn"
                          onClick={() => setConfirmDeleteLog(false)}
                        >
                          {en ? "Cancel" : "取消"}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="fem-ext-two-col">
                    <div className="fem-ext-item">
                      <strong className="fem-ext-subhead">{en ? "What is recorded" : "记录什么"}</strong>
                      <ul className="fem-ext-muted">
                        <li>{en ? "Question IDs, submitted answers and decisions at stops A, B and C. Answer text is excluded." : "记录问题编号、回答提交和停点 A、B、C 的决定，不记录回答正文。"}</li>
                        <li>{en ? "Calibration proposals and decisions, new rounds, rollbacks and renewed authorization." : "记录校准提案及审批、轮次建立、回退和重新授权。"}</li>
                        <li>{en ? "Sensitivity batch creation, decisions and result imports." : "记录敏感性批次的建立、审批和结果导入。"}</li>
                        <li>{en ? "Component questions and edit decisions, branches and run switches." : "记录构件提问、修改应用或拒绝、分支建立与运行切换。"}</li>
                        <li>{en ? "Walking uploads, frozen predictions and reveals, excluding blind signals." : "记录行走数据上传、预测冻结与揭示，不记录盲组内容。"}</li>
                        <li>{en ? "Time and outcome of successful operations." : "记录以上成功操作的时间与结果。"}</li>
                      </ul>
                    </div>
                    <div className="fem-ext-item">
                      <strong className="fem-ext-subhead">{en ? "What is NOT recorded" : "不记录什么"}</strong>
                      <ul className="fem-ext-muted">
                        <li>{en ? "Model internal thinking or reasoning trace" : "模型的内部思考过程"}</li>
                        <li>{en ? "Raw drawings or binary ODB files" : "原始图纸或 ODB 二进制文件"}</li>
                        <li>{en ? "Connection codes or credentials" : "连接码或凭据"}</li>
                        <li>{en ? "Engineering audit entries (stored separately)" : "工程审计记录（独立保存）"}</li>
                      </ul>
                    </div>
                  </div>

                  <h4 className="fem-ext-subhead">
                    {en ? `Recorded events (${logData.totalCount})` : `已记录事件（${logData.totalCount} 条）`}
                  </h4>
                  {logData.events.length === 0 ? (
                    <div className="fem-ext-muted">
                      {logData.enabled
                        ? (en ? "No events recorded yet." : "暂时还没有记录到事件。")
                        : (en ? "Research logging is turned off. Turn it on above to begin recording." : "研究日志当前已关闭；如需记录，请点击上方“打开研究日志”。")}
                    </div>
                  ) : (
                    <div className="fem-ext-table-wrap">
                      <table className="fem-ext-table">
                        <thead>
                          <tr>
                            <th>{en ? "Time" : "时间"}</th>
                            <th>{en ? "Type" : "类型"}</th>
                            <th>{en ? "Action" : "动作"}</th>
                            <th>{en ? "Summary" : "摘要"}</th>
                            <th>{en ? "Outcome" : "结果"}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {logData.events.map((ev) => (
                            <tr key={ev.eventId}>
                              <td>{fmtDate(ev.ts, en)}</td>
                              <td>{logKindLabel(ev.kind, en)}</td>
                              <td>{logActions[ev.action]?.[en ? 1 : 0] ?? logKindLabel(ev.kind, en)}</td>
                              <td>{logSummary(ev, en)}</td>
                              <td>{ev.outcome === "ok" ? (en ? "Completed" : "已完成") : (en ? "Unconfirmed" : "未确认")}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
