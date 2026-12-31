import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Eye, RefreshCw, ShieldAlert, XCircle } from "lucide-react";
import { useLanguage } from "../design/Language";
import { fem, type FemCredItem, type FemCredItemId, type FemCredOverallCode, type FemCredStatus } from "../setup/connector";
import "./femCredibility.css";

function newIdemKey(prefix: string): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
    return `${prefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  return `${prefix}-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 8)}`;
}

export const CRED_ITEM_LABELS: Record<FemCredItemId, [string, string]> = {
  fit: ["模态拟合", "Modal fit"],
  motion: ["测点参与度", "Sensor motion"],
  state: ["设计状态", "Design state"],
  check: ["留出检验", "Hold-out check"],
  supports: ["支座反力", "Support reactions"],
  weight: ["自重核对", "Total weight"],
  modes: ["频段覆盖", "Mode coverage"],
  count: ["自由度计数", "Parameter count"],
  ranges: ["参数范围", "Parameter ranges"],
};

const OVERALL_META: Record<FemCredOverallCode, { zh: string; en: string; tone: "ok" | "warn" | "info" | "err" }> = {
  success: { zh: "满足工具判定条件", en: "Meets tool criteria", tone: "ok" },
  check_pending: { zh: "等待留出检验揭示", en: "Waiting for hold-out reveal", tone: "warn" },
  check_failed: { zh: "留出检验未通过", en: "Hold-out check failed", tone: "err" },
  not_shown: { zh: "证据不足（没有可用的模态对比，或拟合参数不少于模态数）", en: "Not enough evidence (no mode comparison, or too many fitted parameters)", tone: "warn" },
  undetermined: { zh: "数据无法区分等效解", en: "Undetermined by data", tone: "warn" },
  not_reached: { zh: "未达到检查条件", en: "Not reached", tone: "err" },
};

function itemStatusLabel(status: FemCredItem["status"], en: boolean): string {
  if (status === "pass") return en ? "Pass" : "通过";
  if (status === "fail") return en ? "Fail" : "不通过";
  if (status === "pending_reveal") return en ? "Pending reveal" : "待揭示";
  return en ? "Not checked" : "未检查";
}

export default function FemCredibility({
  taskName,
  connectorKey,
  runId,
  readOnly = false,
  onChanged,
}: {
  taskName: string;
  connectorKey: string;
  runId: string;
  readOnly?: boolean;
  onChanged?: () => void;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const copy = (zh: string, enText: string) => (en ? enText : zh);

  const [version, setVersion] = useState("baseline");
  const [data, setData] = useState<FemCredStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  // Two-step reveal confirmation state
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [revealReason, setRevealReason] = useState("");
  const [revealAck, setRevealAck] = useState(false);
  const [revealBusy, setRevealBusy] = useState(false);

  const load = useCallback(async (targetVersion?: string) => {
    const v = targetVersion || version;
    setLoading(true);
    setError("");
    try {
      const res = await fem.credibility(connectorKey, taskName, v, runId);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("无法加载可信度检查。", "Could not load credibility checks."));
    } finally {
      setLoading(false);
    }
  }, [connectorKey, taskName, runId, version, en]);

  useEffect(() => {
    void load(version);
  }, [taskName, runId, version]);

  const toggleExpand = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const canReveal = Boolean(
    !readOnly
    && data
    && data.planId
    && data.resultVersion
    && data.items.some((i) => i.id === "check" && i.status === "pending_reveal")
  );

  const submitReveal = async () => {
    if (!data || !data.planId || !revealReason.trim() || !revealAck) return;
    setRevealBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fem.calReveal(connectorKey, {
        task: taskName,
        run: runId,
        version: data.version,
        expected_plan_id: data.planId,
        reason: revealReason.trim(),
        idempotencyKey: newIdemKey("rev"),
      });
      setConfirmOpen(false);
      setRevealReason("");
      setRevealAck(false);
      setNotice(
        res.duplicate
          ? copy("本次留出揭示已记录（幂等重复请求，未重写历史）。", "Hold-out reveal was already recorded (idempotent request; history preserved).")
          : copy("已先冻结预测并完成留出模态揭示。该数据此后不可再当作独立盲检。", "Prediction frozen and hold-out modes revealed. This data can no longer be treated as an independent blind check.")
      );
      await load(data.version);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("留出揭示失败。", "Hold-out reveal failed."));
    } finally {
      setRevealBusy(false);
    }
  };

  const overallMeta = data ? OVERALL_META[data.overall] : null;
  const versions = data?.availableVersions?.length ? data.availableVersions : ["baseline"];

  return (
    <section className="fcred-panel" aria-label={copy("九项可信度检查与留出揭示", "Nine credibility checks and hold-out reveal")}>
      <div className="fcred-head">
        <h4>{copy("九项可信度检查与留出揭示", "Credibility Checks & Hold-out Reveal")}</h4>
        <div className="fcred-controls">
          <label htmlFor="fcred-version-select" style={{ fontSize: "0.78rem", color: "var(--fp-muted)" }}>
            {copy("版本", "Version")}
          </label>
          <select
            id="fcred-version-select"
            className="fcred-select"
            value={version}
            disabled={loading}
            onChange={(e) => {
              setConfirmOpen(false);
              setVersion(e.target.value);
            }}
          >
            {versions.map((v) => (
              <option key={v} value={v}>
                {v === "baseline" ? copy("初版 (baseline)", "Baseline (baseline)") : v.startsWith("CHG-") ? copy(`局部修改 ${v}`, `Local edit ${v}`) : v}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="fcred-btn"
            disabled={loading}
            onClick={() => void load(version)}
          >
            <RefreshCw size={14} aria-hidden="true" />
            {copy("刷新检查结果", "Refresh checks")}
          </button>
          {canReveal && !confirmOpen && (
            <button
              type="button"
              className="fcred-btn is-warn"
              disabled={revealBusy || readOnly}
              onClick={() => setConfirmOpen(true)}
            >
              <Eye size={14} aria-hidden="true" />
              {copy("揭示留出模态（需二次确认）", "Reveal hold-out modes (confirm)")}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="fcred-banner is-err" role="alert">
          <XCircle size={15} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="fcred-banner is-info" role="status">
          <CheckCircle2 size={15} aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {loading && !data && (
        <div className="fcred-banner is-info">
          {copy("正在计算所选版本的九项可信度检查……", "Loading the nine credibility checks for this version...")}
        </div>
      )}

      {data && overallMeta && (
        <>
          <div className={`fcred-banner is-${overallMeta.tone}`}>
            {overallMeta.tone === "ok" ? (
              <CheckCircle2 size={16} aria-hidden="true" />
            ) : (
              <AlertTriangle size={16} aria-hidden="true" />
            )}
            <div style={{ display: "grid", gap: "4px", width: "100%" }}>
              <div className="fcred-overall-row">
                <strong>{en ? overallMeta.en : overallMeta.zh}</strong>
                <span className="fcred-code">{data.overall}</span>
                {data.independenceLost && (
                  <span className="fcred-pill is-fail">
                    {copy("independence_lost：已丧失盲检独立性", "independence_lost: Blind check lost")}
                  </span>
                )}
              </div>
              <div className="fcred-meta">
                <span>{copy("版本：", "Version: ")}{data.version}</span>
                <span>{copy("结果：", "Result: ")}{data.resultVersion || copy("无绑定求解结果", "No bound result")}</span>
                {data.modelSha256 && <span>SHA: {data.modelSha256.slice(0, 12)}</span>}
                {data.planId && <span>{copy("计划：", "Plan: ")}{data.planId}</span>}
              </div>
            </div>
          </div>

          {data.not_checked.length > 0 && (
            <div className="fcred-banner is-warn" role="status">
              <ShieldAlert size={15} aria-hidden="true" />
              <span>
                {copy(
                  `未检查项（${data.not_checked.length}）：${data.not_checked.map((k) => CRED_ITEM_LABELS[k]?.[0] || k).join("、")}。未检查不算不通过，也不能作为已验证证据。`,
                  `Not checked (${data.not_checked.length}): ${data.not_checked.map((k) => CRED_ITEM_LABELS[k]?.[1] || k).join(", ")}. Unchecked items do not fail, nor do they count as evidence.`
                )}
              </span>
            </div>
          )}

          {confirmOpen && (
            <div className="fcred-confirm-box" role="dialog" aria-label={copy("确认揭示留出模态", "Confirm hold-out reveal")}>
              <strong>
                {copy(
                  "二次确认：即将冻结当前预测并揭示留出模态",
                  "Confirm reveal: freeze current prediction and reveal hold-out modes"
                )}
              </strong>
              <span>
                {copy(
                  "注意：揭示后，这些留出数据不可再当盲检；后续任何新校准轮次或新计划若再次使用同一实测数据，都会被标记为 independence_lost，旧判断将保留。",
                  "Warning: once revealed, this hold-out data can no longer be treated as an independent blind check. Any later calibration round or plan using the same data will be flagged independence_lost, and prior verdicts are preserved."
                )}
              </span>
              <input
                type="text"
                className="fcred-input"
                placeholder={copy("请输入执行揭示的理由（必填）", "Enter reason for revealing hold-out modes (required)")}
                value={revealReason}
                onChange={(e) => setRevealReason(e.target.value)}
                disabled={revealBusy}
              />
              <label style={{ display: "flex", alignItems: "flex-start", gap: "6px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={revealAck}
                  onChange={(e) => setRevealAck(e.target.checked)}
                  disabled={revealBusy}
                />
                <span>
                  {copy(
                    "我已确认揭示后该数据不可再当独立盲检，并同意先冻结当前预测再揭示判定。",
                    "I understand this data can no longer be used as an independent blind check after reveal, and agree to freeze the prediction first."
                  )}
                </span>
              </label>
              <div className="fcred-confirm-actions">
                <button
                  type="button"
                  className="fcred-btn is-danger"
                  disabled={revealBusy || !revealReason.trim() || !revealAck}
                  onClick={() => void submitReveal()}
                >
                  {revealBusy
                    ? copy("正在冻结并揭示……", "Freezing & revealing...")
                    : copy("确认冻结预测并揭示留出模态", "Confirm: freeze prediction & reveal")}
                </button>
                <button
                  type="button"
                  className="fcred-btn"
                  disabled={revealBusy}
                  onClick={() => {
                    setConfirmOpen(false);
                    setRevealReason("");
                    setRevealAck(false);
                  }}
                >
                  {copy("取消", "Cancel")}
                </button>
              </div>
            </div>
          )}

          <div className="fcred-table-wrap">
            <table className="fcred-table">
              <thead>
                <tr>
                  <th>{copy("检查项", "Check")}</th>
                  <th>{copy("状态", "Status")}</th>
                  <th>{copy("说明与原因", "Reason")}</th>
                  <th>{copy("阈值", "Threshold")}</th>
                  <th>{copy("证据", "Evidence")}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => {
                  const isOpen = Boolean(expanded[item.id]);
                  const labelPair = CRED_ITEM_LABELS[item.id] || [item.id, item.id];
                  return (
                    <tr key={item.id}>
                      <td>
                        <strong>{en ? labelPair[1] : labelPair[0]}</strong>
                        <div className="fcred-ev-src">{item.id}</div>
                      </td>
                      <td>
                        <span className={`fcred-pill is-${item.status}`}>
                          {itemStatusLabel(item.status, en)}
                        </span>
                      </td>
                      <td>
                        <div>{item.reason}</div>
                        {isOpen && item.evidence.length > 0 && (
                          <div className="fcred-ev-list" style={{ marginTop: "8px" }}>
                            {item.evidence.map((ev, idx) => (
                              <div key={`${item.id}-ev-${idx}`} className="fcred-ev-row">
                                <span>
                                  <strong>{ev.label}</strong>:{" "}
                                  {ev.value === null || ev.value === undefined ? "—" : `${ev.value}${ev.unit ? " " + ev.unit : ""}`}
                                </span>
                                {ev.source_file && <span className="fcred-ev-src">{ev.source_file}</span>}
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>
                        {item.threshold ? (
                          <span>
                            {item.threshold}
                            {item.threshold_is_default && (
                              <div className="fcred-ev-src">
                                {copy("默认，未经工程师确认", "Default, unconfirmed")}
                              </div>
                            )}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        {item.evidence.length > 0 ? (
                          <button
                            type="button"
                            className="fcred-ev-toggle"
                            onClick={() => toggleExpand(item.id)}
                          >
                            {isOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                            {copy(`${item.evidence.length} 条`, `${item.evidence.length}`)}
                          </button>
                        ) : (
                          <span style={{ color: "var(--fp-muted)", fontSize: "0.76rem" }}>
                            {copy("无", "None")}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <p className="fcred-disclaimer">
            {copy(
              "说明：工具判定通过或数值达标不代表结构安全，最终工程接受与适用范围须由工程师独立确认。",
              "Note: Passing tool checks or meeting numerical targets does not imply structural safety. Final engineering acceptance remains the engineer's responsibility."
            )}
          </p>
        </>
      )}
    </section>
  );
}
