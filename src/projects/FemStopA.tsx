import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check, Download, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { useLanguage } from "../design/Language";
import {
  fem,
  type FemStopAEvidence,
  type FemStopAStatus,
} from "../setup/connector";
import "./femStopA.css";

function fmtVal(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function fmtTime(raw: string | null | undefined): string {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toISOString().replace("T", " ").slice(0, 19) + "Z";
}

function newIdemKey(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return Math.random().toString(16).slice(2) + Date.now().toString(16);
}

export default function FemStopA({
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

  const [status, setStatus] = useState<FemStopAStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [comment, setComment] = useState("");
  const [checkedAi, setCheckedAi] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await fem.stopa(connectorKey, taskName, runId);
      setStatus(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("读取停点 A 状态失败。", "Failed to load Stop A status."));
    } finally {
      setLoading(false);
    }
  }, [connectorKey, taskName, runId, en]);

  useEffect(() => {
    setCheckedAi({});
    setComment("");
    setNotice("");
    void load();
  }, [taskName, runId, load]);

  function toggleAiConfirm(qid: string) {
    setCheckedAi((prev) => ({ ...prev, [qid]: !prev[qid] }));
  }

  async function submitSignoff(action: "approve" | "request_changes") {
    if (!status || submitting || readOnly) return;
    setError("");
    setNotice("");
    const confirmedAiIds = status.unconfirmedAiIds.filter((id) => Boolean(checkedAi[id]));
    if (action === "approve") {
      if (status.openQuestions.length > 0) {
        setError(copy("仍有未回答的必答问题，请先回答后再签认。", "Unanswered required questions remain."));
        return;
      }
      const missing = status.unconfirmedAiIds.filter((id) => !checkedAi[id]);
      if (missing.length > 0) {
        setError(copy(`请先逐条确认 AI 代答：${missing.join(", ")}`, `Please confirm each AI proxy answer first: ${missing.join(", ")}`));
        return;
      }
    } else if (!comment.trim()) {
      setError(copy("要求修改时请填写修改意见。", "Please enter requested changes before submitting."));
      return;
    }

    setSubmitting(true);
    try {
      const res = await fem.stopaSignoff(connectorKey, {
        task: taskName,
        run: runId,
        action,
        comment: comment.trim(),
        confirmedAiIds,
        modelSha256: status.modelSha256 ?? undefined,
        idempotencyKey: `${action}-${runId}-${status.modelSha256?.slice(0, 12) ?? "none"}-${newIdemKey()}`,
      });
      setStatus(res.status);
      setNotice(
        res.duplicate
          ? copy("已记录过相同决定，未重复写入。", "Identical decision already recorded; skipped duplicate.")
          : action === "approve"
            ? copy("停点 A 签认已记录并写回插件。", "Stop A sign-off recorded and written back to plugin.")
            : copy("修改意见已记录并写回插件。", "Change request recorded and written back to plugin."),
      );
      setComment("");
      setCheckedAi({});
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("提交签认失败。", "Failed to submit sign-off."));
    } finally {
      setSubmitting(false);
    }
  }

  async function downloadDelivery() {
    if (!status?.delivery.available || downloading) return;
    setError("");
    setDownloading(true);
    try {
      const { blob, filename } = await fem.stopaDelivery(connectorKey, taskName, runId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("下载交付包失败。", "Failed to download delivery package."));
    } finally {
      setDownloading(false);
    }
  }

  function renderDiff(ev: FemStopAEvidence) {
    if (!ev.beforeAvailable || !ev.afterAvailable) {
      return (
        <span className="fsa-badge is-unchanged">
          {copy("无修改前快照", "No before snapshot")}
        </span>
      );
    }
    if (ev.modelChanged === false) {
      return (
        <span className="fsa-badge is-unchanged">
          {copy("模型未变化", "Model unchanged")}
        </span>
      );
    }
    if (ev.modelChanged === null) {
      return (
        <span className="fsa-badge is-unchanged">
          {copy("缺少可比较的模型文件", "No comparable model file")}
        </span>
      );
    }
    const noDetail = ev.paramsDiff.length === 0 && !ev.inpDiff?.changed;
    return (
      <>
        <span className="fsa-badge is-changed">
          {copy("模型已变化", "Model changed")}
        </span>
        <div className="fsa-diff" data-testid={`stopa-diff-${ev.questionId}`}>
          {(ev.sharedWith?.length ?? 0) > 0 && (
            <div className="fsa-diff-row">
              <span>{copy(
                `与 ${ev.sharedWith?.join("、")} 的回答在同一次重建中生效，以下差异无法逐题拆分。`,
                `Applied in the same rebuild as ${ev.sharedWith?.join(", ")}; the differences below cannot be split by question.`,
              )}</span>
            </div>
          )}
          {noDetail && (
            <div className="fsa-diff-row">
              <span>{copy("模型文件已改变，但不在材料、截面、单元数、支座、质量这些摘要项内。", "The model file changed outside the summarised materials, sections, elements, supports and mass.")}</span>
            </div>
          )}
          {ev.inpDiff?.values?.map((v) => (
            <div key={v.name} className="fsa-diff-row">
              <span>{v.name}:</span>
              <span>{v.before} → {v.after}</span>
            </div>
          ))}
          {ev.paramsDiff.map((d) => (
            <div key={d.key} className="fsa-diff-row">
              <span>params.{d.key}:</span>
              <span>{fmtVal(d.before)} → {fmtVal(d.after)}</span>
            </div>
          ))}
          {ev.inpDiff && ev.inpDiff.changed && (
            <>
              {(ev.inpDiff.materials.added.length > 0 || ev.inpDiff.materials.removed.length > 0) && (
                <div className="fsa-diff-row">
                  <span>{copy("材料", "Materials")}:</span>
                  <span>
                    {ev.inpDiff.materials.added.length > 0 ? `+${ev.inpDiff.materials.added.join(",")}` : ""}
                    {ev.inpDiff.materials.removed.length > 0 ? ` -${ev.inpDiff.materials.removed.join(",")}` : ""}
                  </span>
                </div>
              )}
              {(ev.inpDiff.sections.added.length > 0 || ev.inpDiff.sections.removed.length > 0) && (
                <div className="fsa-diff-row">
                  <span>{copy("截面", "Sections")}:</span>
                  <span>
                    {ev.inpDiff.sections.added.length > 0 ? `+${ev.inpDiff.sections.added.join(",")}` : ""}
                    {ev.inpDiff.sections.removed.length > 0 ? ` -${ev.inpDiff.sections.removed.join(",")}` : ""}
                  </span>
                </div>
              )}
              {ev.inpDiff.elements.delta !== 0 && (
                <div className="fsa-diff-row">
                  <span>{copy("单元数", "Elements")}:</span>
                  <span>{ev.inpDiff.elements.before} → {ev.inpDiff.elements.after} ({ev.inpDiff.elements.delta > 0 ? "+" : ""}{ev.inpDiff.elements.delta})</span>
                </div>
              )}
              {(ev.inpDiff.supports.added.length > 0 || ev.inpDiff.supports.removed.length > 0) && (
                <div className="fsa-diff-row">
                  <span>{copy("支座", "Supports")}:</span>
                  <span>{ev.inpDiff.supports.beforeCount} → {ev.inpDiff.supports.afterCount}</span>
                </div>
              )}
              {(ev.inpDiff.mass.beforeCount !== ev.inpDiff.mass.afterCount || Math.abs(ev.inpDiff.mass.totalDelta) > 1e-9) && (
                <div className="fsa-diff-row">
                  <span>{copy("质量", "Mass")}:</span>
                  <span>{ev.inpDiff.mass.beforeTotal} → {ev.inpDiff.mass.afterTotal}</span>
                </div>
              )}
            </>
          )}
        </div>
      </>
    );
  }

  const allAiChecked = status
    ? status.unconfirmedAiIds.every((id) => Boolean(checkedAi[id]))
    : false;
  const approveBlocked = !status
    || !status.modelSha256
    || status.openQuestions.length > 0
    || !allAiChecked;

  const signoff = status?.signoff;
  const signoffInvalid = Boolean(signoff && signoff.valid === false);
  const signoffApproved = Boolean(signoff && signoff.action === "approve" && signoff.valid);

  return (
    <section className="fsa-panel" data-testid="fem-stopa-panel" aria-label={copy("确认模型（停点 A）", "Confirm Model (Stop A)")}>
      <div className="fsa-head">
        <h4>
          {copy("确认模型", "Confirm model")}
          <small className="fsa-head-sub">{copy("停点 A", "Stop A")}</small>
        </h4>
        <button type="button" className="fsa-btn is-ghost" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={13} aria-hidden="true" />
          {copy("刷新", "Refresh")}
        </button>
      </div>

      {status && (
        <div className="fsa-meta">
          <span>{copy("模型", "Model")}: <code>{status.modelFile ?? "—"}</code></span>
          <span>SHA-256: <code>{status.modelSha256 ? status.modelSha256.slice(0, 12) : "—"}</code></span>
          <span>{copy("已答", "Answered")}: {status.evidence.length}</span>
          <span>{copy("待答", "Open")}: {status.openQuestions.length}</span>
        </div>
      )}

      {error && (
        <p role="alert" className="fsa-banner is-err">
          <XCircle size={15} aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
      {notice && (
        <p role="status" className="fsa-banner is-ok">
          <Check size={15} aria-hidden="true" />
          <span>{notice}</span>
        </p>
      )}

      {signoffInvalid && (
        <p role="alert" className="fsa-banner is-warn" data-testid="stopa-invalidated-banner">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>
            {copy(
              `旧签认（${signoff?.id}）已失效：模型 SHA-256 已变化，请重新审核并签认。`,
              `Previous sign-off (${signoff?.id}) is invalidated: model SHA-256 changed. Please review and sign off again.`,
            )}
          </span>
        </p>
      )}

      {signoffApproved && (
        <p role="status" className="fsa-banner is-ok" data-testid="stopa-approved-banner">
          <ShieldCheck size={15} aria-hidden="true" />
          <span>
            {copy(
              `当前模型已签认（${signoff?.id} · ${fmtTime(signoff?.timestamp)}）`,
              `Current model signed off (${signoff?.id} · ${fmtTime(signoff?.timestamp)})`,
            )}
            {signoff?.comment ? ` — ${signoff.comment}` : ""}
          </span>
        </p>
      )}

      {status && (() => {
        const openCount = status.openQuestions.length;
        const aiCount = status.unconfirmedAiIds.length;
        const blockCount = status.modelChecks?.recorded ? status.modelChecks.counts.blocking : 0;
        const warnCount = status.modelChecks?.recorded ? status.modelChecks.counts.warning : 0;
        const allZero = openCount === 0 && aiCount === 0 && blockCount === 0 && warnCount === 0;
        return (
          <div className="fsa-summary-box" data-testid="stopa-confirm-summary">
            <strong>{copy("需要您确认的事", "Items to confirm")}</strong>
            {allZero ? (
              <span className="fsa-summary-clear" data-testid="stopa-summary-clear">
                {copy("没有待处理的问题", "No items need your attention")}
              </span>
            ) : (
              <div className="fsa-summary-counts">
                <span className={`fsa-badge ${openCount > 0 ? "is-ai" : "is-engineer"}`}>
                  {copy(`未答问题 ${openCount}`, `Open questions: ${openCount}`)}
                </span>
                <span className={`fsa-badge ${aiCount > 0 ? "is-ai" : "is-engineer"}`}>
                  {copy(`待确认 AI 代答 ${aiCount}`, `Unconfirmed AI: ${aiCount}`)}
                </span>
                {status.modelChecks?.recorded && (
                  <>
                    <span className={`fsa-badge ${blockCount > 0 ? "is-ai" : "is-unchanged"}`}>
                      {copy(`阻塞检查 ${blockCount}`, `Blocking: ${blockCount}`)}
                    </span>
                    <span className={`fsa-badge ${warnCount > 0 ? "is-ai" : "is-unchanged"}`}>
                      {copy(`警告检查 ${warnCount}`, `Warning: ${warnCount}`)}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {status && status.evidence.some((ev) => ev.aiProxy && !ev.aiConfirmed) && (
        <div className="fsa-evidence-list" data-testid="stopa-ai-evidence-list">
          {status.evidence.filter((ev) => ev.aiProxy && !ev.aiConfirmed).map((ev) => (
            <article
              key={ev.questionId}
              className="fsa-ev-card is-ai"
              data-testid={`stopa-ev-${ev.questionId}`}
            >
              <div className="fsa-ev-top">
                <span className="fsa-qid">{ev.questionId}</span>
                <span className="fsa-badge is-ai">
                  <AlertTriangle size={11} aria-hidden="true" />
                  {copy("AI 代答，未经工程师确认", "AI proxy answer, unconfirmed by engineer")}
                </span>
                <span className="fsa-time">{fmtTime(ev.answeredAt)}</span>
              </div>
              <p className="fsa-qtext">{ev.questionText}</p>
              <p className="fsa-answer">{ev.answer || "—"}</p>
              <div>{renderDiff(ev)}</div>
              {!readOnly && (
                <label className="fsa-confirm-row">
                  <input
                    type="checkbox"
                    checked={Boolean(checkedAi[ev.questionId])}
                    onChange={() => toggleAiConfirm(ev.questionId)}
                    data-testid={`stopa-confirm-ai-${ev.questionId}`}
                  />
                  <span>
                    {copy(
                      `我已核对并确认 ${ev.questionId} 的 AI 代答`,
                      `I have reviewed and confirm the AI proxy answer for ${ev.questionId}`,
                    )}
                  </span>
                </label>
              )}
            </article>
          ))}
        </div>
      )}

      {status && !readOnly && (() => {
        const signoffForm = (
          <div className="fsa-signoff-box">
            <label htmlFor={`fsa-comment-${runId}`}>
              {copy("确认备注 / 修改意见", "Confirmation note / change comment")}
            </label>
            <textarea
              id={`fsa-comment-${runId}`}
              className="fsa-textarea"
              rows={2}
              maxLength={2000}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={copy("可选填备注；要求修改时必须填写原因…", "Optional note; required when requesting changes…")}
            />
            {status.openQuestions.length > 0 && (
              <p className="fsa-banner is-warn">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>
                  {copy(
                    `还有 ${status.openQuestions.length} 个未回答的必答问题，暂不可签认。`,
                    `${status.openQuestions.length} unanswered required question(s) block sign-off.`,
                  )}
                </span>
              </p>
            )}
            {status.unconfirmedAiIds.length > 0 && !allAiChecked && (
              <p className="fsa-banner is-warn" data-testid="stopa-ai-blocker">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>
                  {copy(
                    `存在未确认的 AI 代答（${status.unconfirmedAiIds.join(", ")}），请逐条勾选确认后再签认。`,
                    `Unconfirmed AI proxy answers (${status.unconfirmedAiIds.join(", ")}) must be individually confirmed before sign-off.`,
                  )}
                </span>
              </p>
            )}
            <div className="fsa-actions">
              <button
                type="button"
                className="fsa-btn is-approve"
                data-testid="stopa-approve-btn"
                disabled={submitting || approveBlocked}
                onClick={() => void submitSignoff("approve")}
              >
                <ShieldCheck size={14} aria-hidden="true" />
                {copy("确认模型", "Confirm model")}
              </button>
              <button
                type="button"
                className="fsa-btn"
                data-testid="stopa-changes-btn"
                disabled={submitting || !comment.trim()}
                onClick={() => void submitSignoff("request_changes")}
              >
                {copy("要求修改", "Request changes")}
              </button>
            </div>
          </div>
        );
        if (signoffApproved) {
          return (
            <details className="fsa-disclosure" data-testid="stopa-reconfirm-disclosure">
              <summary>{copy("重新确认或要求修改", "Re-confirm or request changes")}</summary>
              <div style={{ marginTop: 10 }}>{signoffForm}</div>
            </details>
          );
        }
        return signoffForm;
      })()}

      {status && status.evidence.some((ev) => !(ev.aiProxy && !ev.aiConfirmed)) && (
        <details className="fsa-disclosure" data-testid="stopa-evidence-list">
          <summary>
            {copy(
              `查看已记录的问答与模型差异（${status.evidence.filter((ev) => !(ev.aiProxy && !ev.aiConfirmed)).length} 项）`,
              `Show recorded answers & model diffs (${status.evidence.filter((ev) => !(ev.aiProxy && !ev.aiConfirmed)).length})`,
            )}
          </summary>
          <div className="fsa-evidence-list" style={{ marginTop: 10 }}>
            {status.evidence.filter((ev) => !(ev.aiProxy && !ev.aiConfirmed)).map((ev) => (
              <article
                key={ev.questionId}
                className="fsa-ev-card"
                data-testid={`stopa-ev-${ev.questionId}`}
              >
                <div className="fsa-ev-top">
                  <span className="fsa-qid">{ev.questionId}</span>
                  <span className={`fsa-badge ${ev.aiProxy ? "is-ai" : "is-engineer"}`}>
                    {ev.aiProxy && <AlertTriangle size={11} aria-hidden="true" />}
                    {ev.aiProxy
                      ? copy("AI 代答（已由工程师确认）", "AI proxy (confirmed by engineer)")
                      : copy("工程师", "Engineer")}
                  </span>
                  <span className="fsa-time">{fmtTime(ev.answeredAt)}</span>
                </div>
                <p className="fsa-qtext">{ev.questionText}</p>
                <p className="fsa-answer">{ev.answer || "—"}</p>
                <div>{renderDiff(ev)}</div>
              </article>
            ))}
          </div>
        </details>
      )}

      {status && status.modelChecks && (
        <details className="fsa-disclosure" data-testid="stopa-model-checks">
          <summary>
            <span>{copy("初版模型检查分级（只读）", "Initial Model Review Checks (read-only)")}</span>
            {status.modelChecks.recorded ? (
              <span className="fsa-summary-counts" style={{ marginLeft: 8 }}>
                <span className="fsa-badge is-ai">{copy(`阻塞 ${status.modelChecks.counts.blocking}`, `Blocking: ${status.modelChecks.counts.blocking}`)}</span>
                <span className="fsa-badge is-ai">{copy(`警告 ${status.modelChecks.counts.warning}`, `Warning: ${status.modelChecks.counts.warning}`)}</span>
                <span className="fsa-badge is-unchanged">{copy(`提示 ${status.modelChecks.counts.info}`, `Info: ${status.modelChecks.counts.info}`)}</span>
                <span className="fsa-badge is-engineer">{copy(`通过 ${status.modelChecks.counts.pass}`, `Pass: ${status.modelChecks.counts.pass}`)}</span>
              </span>
            ) : (
              <span className="fsa-badge is-unchanged" style={{ marginLeft: 8 }}>{copy("没有记录", "Not recorded")}</span>
            )}
          </summary>
          <div className="fsa-evidence-list" style={{ marginTop: 10 }}>
            {status.modelChecks.recorded && status.modelChecks.items.filter((c) => c.level !== "pass").map((c) => {
              const levelLabel = c.level === "blocking"
                ? copy("阻塞", "Blocking")
                : c.level === "warning"
                  ? copy("警告", "Warning")
                  : copy("提示", "Info");
              const ownerLabel = c.owner === "engineer"
                ? copy("由工程师处理", "Handled by engineer")
                : c.owner === "assistant"
                  ? copy("由建模助手处理", "Handled by assistant")
                  : c.owner === "solver"
                    ? copy("由求解器处理", "Handled by solver")
                    : copy("无需处理", "No action needed");
              return (
                <article key={c.id} className={`fsa-ev-card ${c.level === "blocking" || c.level === "warning" ? "is-ai" : ""}`} data-testid={`stopa-check-${c.id}`}>
                  <div className="fsa-ev-top">
                    <strong>{en ? c.titleEn : c.titleZh}</strong>
                    <span className={`fsa-badge ${c.level === "blocking" || c.level === "warning" ? "is-ai" : "is-unchanged"}`}>
                      {levelLabel}
                    </span>
                    {c.severityRecognized === false && (
                      <span className="fsa-badge is-ai">{copy("级别未识别", "Unrecognized severity")}</span>
                    )}
                    <span className="fsa-badge is-unchanged">{ownerLabel}</span>
                  </div>
                  {en ? (
                    <p className="fsa-qtext">
                      {c.severityRecognized === false ? `Unrecognized severity (${c.rawSeverity ?? "missing"}); treated as warning. ` : ""}
                      {c.message}
                    </p>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      <p className="fsa-qtext">{c.messageZh || c.message}</p>
                      {c.message && (
                        <p className="fsa-qtext" style={{ fontSize: 12, opacity: 0.78 }}>
                          <strong>插件原文：</strong>{c.message}
                        </p>
                      )}
                    </div>
                  )}
                  <div style={{ fontSize: 12, opacity: 0.9, display: "flex", flexDirection: "column", gap: 2 }}>
                    <span>
                      <strong>{copy("涉及构件：", "Affected components: ")}</strong>
                      {c.components.length > 0 ? c.components.join(", ") : copy("未标注具体构件集合", "No specific set listed")}
                      {c.nodeCount > 0 ? copy(`（${c.nodeCount} 个节点）`, ` (${c.nodeCount} nodes)`) : ""}
                    </span>
                    <span>
                      <strong>{copy("为什么重要：", "Why it matters: ")}</strong>
                      {en ? c.whyImportantEn : c.whyImportantZh}
                    </span>
                  </div>
                </article>
              );
            })}
            {status.modelChecks.recorded && status.modelChecks.counts.pass > 0 && (
              <details style={{ fontSize: 12.5 }}>
                <summary style={{ cursor: "pointer" }}>
                  {copy(`查看已通过的检查（${status.modelChecks.counts.pass} 项）`, `Show passed checks (${status.modelChecks.counts.pass})`)}
                </summary>
                <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6 }}>
                  {status.modelChecks.items.filter((c) => c.level === "pass").map((c) => (
                    <div key={c.id} className="fsa-diff-row">
                      <span><strong>{en ? c.titleEn : c.titleZh}</strong>:</span>
                      <span>
                        {en ? c.message : (
                          <>
                            {c.messageZh || c.message}
                            {c.message ? <span style={{ opacity: 0.72, marginLeft: 6 }}>（插件原文：{c.message}）</span> : null}
                          </>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        </details>
      )}

      {status && (
        <div className="fsa-delivery-bar">
          <div className="fsa-delivery-info">
            <span>
              {copy("求解状态", "Solve")}: <strong>{status.delivery.solveStatus === "solved" ? copy("已求解", "Solved") : copy("未求解", "Unsolved")}</strong>
            </span>
            <span>
              CAE: <strong>{status.delivery.caeStatus === "available" ? copy("已生成", "Available") : copy("未生成，需要 Abaqus", "Not generated, requires Abaqus")}</strong>
            </span>
          </div>
          <button
            type="button"
            className="fsa-btn is-deliver-quiet"
            data-testid="stopa-download-btn"
            disabled={!status.delivery.available || downloading}
            onClick={() => void downloadDelivery()}
          >
            <Download size={14} aria-hidden="true" />
            {downloading
              ? copy("正在打包…", "Packaging…")
              : copy("下载交付包 (.zip)", "Download delivery (.zip)")}
          </button>
        </div>
      )}
    </section>
  );
}
