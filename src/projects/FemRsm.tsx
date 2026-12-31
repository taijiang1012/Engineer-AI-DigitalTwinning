import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Download, RefreshCw, Upload, XCircle } from "lucide-react";
import { useLanguage } from "../design/Language";
import {
  fem,
  type FemCalParamsStatus,
  type FemCalRsmRun,
  type FemCalRsmStatus,
} from "../setup/connector";
import { LocalAbaqusState, LocalSolveButton, useLocalAbaqus } from "./FemLocalAbaqus";
import "./femSensitivity.css";

function newReqId(prefix: string): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
    return `${prefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  return `${prefix}-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 8)}`;
}

function fmtNum(v: number | null | undefined, digits = 3): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return Math.abs(v) >= 1000 ? v.toPrecision(5) : v.toFixed(digits);
}

export default function FemRsm({
  taskName,
  connectorKey,
  runId,
  paramsStatus,
  readOnly,
  onChanged,
}: {
  taskName: string;
  connectorKey: string;
  runId: string;
  paramsStatus: FemCalParamsStatus | null;
  readOnly?: boolean;
  onChanged?: () => void;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const t = useCallback((zh: string, enText: string) => (en ? enText : zh), [en]);

  const [status, setStatus] = useState<FemCalRsmStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedParams, setSelectedParams] = useState<string[]>([]);
  const [nFit, setNFit] = useState<string>("12");
  const [valLimitPct, setValLimitPct] = useState<string>("5");
  const [decisionReason, setDecisionReason] = useState<string>("");
  const [promoteReason, setPromoteReason] = useState<string>("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fem.calRsm(connectorKey, taskName, runId);
      setStatus(res);
      setSelectedId((prev) => {
        if (prev && res.runs.some((r) => r.rsm_id === prev)) return prev;
        return res.runs.length > 0 ? res.runs[res.runs.length - 1].rsm_id : null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("读取响应面状态失败。", "Could not load response-surface status."));
    } finally {
      setLoading(false);
    }
  }, [connectorKey, taskName, runId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const eligibleParams = useMemo(
    () => (paramsStatus?.params ?? []).filter((p) => p.kind === "uncertain" && p.registered && !!p.basis && !p.locked),
    [paramsStatus],
  );

  const active: FemCalRsmRun | null = useMemo(() => {
    const list = status?.runs ?? [];
    if (!list.length) return null;
    if (selectedId) {
      const found = list.find((r) => r.rsm_id === selectedId);
      if (found) return found;
    }
    return list[list.length - 1];
  }, [status, selectedId]);

  const toggleParam = (path: string) => {
    setSelectedParams((prev) => (prev.includes(path) ? prev.filter((x) => x !== path) : [...prev, path]));
  };

  const handleDesign = async () => {
    if (readOnly || busy || selectedParams.length === 0) return;
    const n = Number(nFit);
    if (!Number.isInteger(n) || n < 4 || n > 120) {
      setError(t("拟合样本数必须是 4 到 120 之间的整数。", "Fitting sample count must be an integer between 4 and 120."));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fem.calRsmDesign(connectorKey, {
        task: taskName,
        run: runId,
        params: selectedParams,
        n_fit: n,
      });
      setSelectedId(res.rsm.rsm_id);
      setNotice(
        t(
          `已设计响应面样本（拟合 ${res.rsm.n_fit} 个，留出验证 ${res.rsm.n_validation} 个），等待工程师批准。`,
          `Designed response-surface samples (${res.rsm.n_fit} fit, ${res.rsm.n_validation} validation). Waiting for engineer approval.`,
        ),
      );
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("设计响应面样本失败。", "Failed to design response-surface samples."));
    } finally {
      setBusy(false);
    }
  };

  const handleDecision = async (action: "approve" | "reject") => {
    if (!active || readOnly || busy) return;
    if (action === "reject" && !decisionReason.trim()) {
      setError(t("拒绝方案时请填写原因。", "Please provide a reason when rejecting."));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fem.calRsmDecide(connectorKey, {
        task: taskName,
        run: runId,
        rsm_id: active.rsm_id,
        action,
        reason: decisionReason.trim() || undefined,
        requestId: newReqId("rsm-dec"),
      });
      setDecisionReason("");
      setNotice(
        action === "approve"
          ? t("已批准样本范围与数量，可导出批量求解包。", "Approved range and sample count. You can now export the batch solve package.")
          : t("已拒绝该响应面设计。", "Rejected this response-surface design."),
      );
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("提交决定失败。", "Failed to submit decision."));
    } finally {
      setBusy(false);
    }
  };

  const local = useLocalAbaqus(connectorKey, taskName, runId, () => {
    void load();
    onChanged?.();
  });

  const handleDownloadPackage = async () => {
    if (!active || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const pkg = await fem.calRsmPackage(connectorKey, taskName, active.rsm_id, runId);
      const url = URL.createObjectURL(pkg.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = pkg.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(
        t(
          `已导出批量求解包 ${pkg.filename}，解压后在求解机运行 run_batch.py。`,
          `Exported batch solve package ${pkg.filename}. Extract and run run_batch.py on your solver machine.`,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t("导出批量求解包失败。", "Failed to export batch solve package."));
    } finally {
      setBusy(false);
    }
  };

  const handleUploadResults = async (file: File | null) => {
    if (!file || !active || readOnly || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fem.calRsmUploadResults(connectorKey, taskName, active.rsm_id, file, runId);
      setNotice(
        t(
          `已上传：成功 ${res.stored.length}，去重 ${res.duplicates.length}，失败 ${res.failed.length}，不匹配 ${res.unmatched.length}，尚缺 ${res.missingSampleIds.length}。`,
          `Uploaded: ${res.stored.length} stored, ${res.duplicates.length} duplicate(s), ${res.failed.length} failed, ${res.unmatched.length} unmatched, ${res.missingSampleIds.length} missing.`,
        ),
      );
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("上传求解结果失败。", "Failed to upload results."));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handleFit = async () => {
    if (!active || readOnly || busy) return;
    const lim = Number(valLimitPct);
    if (!Number.isFinite(lim) || lim <= 0 || lim > 50) {
      setError(t("验证误差上限必须在 0 到 50% 之间。", "Validation error limit must be between 0 and 50%."));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fem.calRsmFit(connectorKey, {
        task: taskName,
        run: runId,
        rsm_id: active.rsm_id,
        max_val_err_pct: lim,
      });
      if (!res.ok) {
        setError(res.error || t("留出验证误差超限，已阻止给出候选解。", "Hold-out validation error exceeded the limit; candidates withheld."));
      } else {
        setNotice(t("响应面拟合与候选搜索已完成。候选点须真实求解后才能成为校准轮次。", "Response-surface fit and candidate search finished. Candidates require a real solve before becoming calibration rounds."));
      }
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("响应面拟合失败。", "Response-surface fit failed."));
    } finally {
      setBusy(false);
    }
  };

  const handleCandidatePackage = async (cid: string) => {
    if (!active || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const pkg = await fem.calRsmCandidatePackage(connectorKey, taskName, active.rsm_id, cid, runId);
      const url = URL.createObjectURL(pkg.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = pkg.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(
        t(
          `已导出候选点 ${cid} 的验证求解包。真实求解并上传结果后，才可提升为校准轮次。`,
          `Exported verification solve package for candidate ${cid}. Upload its real solve before promoting it to a round.`,
        ),
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("导出候选验证求解包失败。", "Failed to export candidate solve package."));
    } finally {
      setBusy(false);
    }
  };

  const handlePromote = async (cid: string) => {
    if (!active || readOnly || busy) return;
    if (!promoteReason.trim()) {
      setError(t("将候选点提升为校准轮次时必须填写批准理由。", "A reason is required when promoting a candidate to a calibration round."));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fem.calRsmPromote(connectorKey, {
        task: taskName,
        run: runId,
        rsm_id: active.rsm_id,
        candidate_id: cid,
        reason: promoteReason.trim(),
        requestId: newReqId("rsm-prom"),
      });
      setPromoteReason("");
      setNotice(t(`候选点 ${cid} 已基于真实求解记录为校准轮次 ${res.roundId}。`, `Promoted verified candidate ${cid} to calibration round ${res.roundId}.`));
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("提升候选点失败（候选点须先完成真实求解）。", "Could not promote candidate (real solve required first)."));
    } finally {
      setBusy(false);
    }
  };

  const envReady = status?.env?.ready ?? false;

  return (
    <section className="fs-panel" style={{ marginTop: "1rem" }} aria-label={t("响应面拟合与候选搜索", "Response-surface fitting & candidates")}>
      <div className="fs-head">
        <div>
          <h3 className="fs-title">{t("响应面拟合与候选解搜索", "Response-surface fitting & candidate search")}</h3>
          <p className="fs-sub">
            {t(
              "在工程师批准的参数范围和样本数内设计样本（含留出验证样本），导出批量求解包并上传结果后拟合频率与振型相似度。留出验证误差超限时不会给出候选；候选点必须真实求解后才能成为校准轮次。",
              "Designs samples (with validation hold-outs) within approved parameter bounds, exports one batch solve package, fits frequencies and MAC after upload, and withholds candidates if validation error exceeds the limit. Candidates must be really solved before becoming rounds.",
            )}
          </p>
        </div>
        <button type="button" className="fs-btn" onClick={() => void load()} disabled={loading || busy}>
          <RefreshCw size={14} aria-hidden="true" />
          {t("刷新响应面", "Refresh")}
        </button>
      </div>

      {!loading && status && !envReady && (
        <p className="fs-note is-warn" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />{" "}
          {t(
            `当前环境缺少响应面依赖：${status.env.missing.join("、")}。系统不会自动安装或用其他算法替代。`,
            `Missing response-surface dependencies: ${status.env.missing.join(", ")}. Dependencies are never auto-installed or substituted.`,
          )}
        </p>
      )}

      {error && (
        <p className="fs-note is-err" role="alert">
          <XCircle size={14} aria-hidden="true" /> {error}
        </p>
      )}
      {notice && (
        <p className="fs-note is-ok" role="status">
          <Check size={14} aria-hidden="true" /> {notice}
        </p>
      )}

      {loading ? (
        <p className="fs-note">{t("正在读取响应面状态……", "Loading response-surface status...")}</p>
      ) : (
        <>
          <h4 className="fs-section-title">{t("1. 设计响应面样本", "1. Design response-surface samples")}</h4>
          {eligibleParams.length === 0 ? (
            <p className="fs-note">
              {t(
                "没有可用于采样的未锁定不确定参数。请先在上方参数登记表登记参数范围与依据（锁定参数不能参与）。",
                "No unlocked uncertain parameters are registered. Register parameter bounds and basis above first (locked parameters are excluded).",
              )}
            </p>
          ) : (
            <div className="fs-param-list" role="group" aria-label={t("选择响应面参数", "Select response-surface parameters")}>
              {eligibleParams.map((p) => (
                <label key={p.path} className={`fs-param-item${busy || readOnly || !envReady ? " is-disabled" : ""}`}>
                  <input
                    type="checkbox"
                    checked={selectedParams.includes(p.path)}
                    onChange={() => toggleParam(p.path)}
                    disabled={busy || readOnly || !envReady}
                  />
                  <span className="fs-param-meta">
                    <span className="fs-param-path">{p.path}</span>
                    <span className="fs-param-sub">
                      {fmtNum(p.currentValue)} {p.unit} · [{fmtNum(p.lower)}, {fmtNum(p.upper)}]
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}

          <div className="fs-grid" style={{ marginTop: "0.5rem" }}>
            <div className="fs-field">
              <label htmlFor="rsm-nfit">{t("拟合样本数（另加留出验证样本）", "Fitting samples (plus validation samples)")}</label>
              <input
                id="rsm-nfit"
                type="number"
                min={4}
                max={120}
                value={nFit}
                onChange={(e) => setNFit(e.target.value)}
                disabled={busy || readOnly || !envReady}
              />
            </div>
            <div className="fs-field">
              <label htmlFor="rsm-vallim">{t("留出验证误差上限（%，默认 5%，未经工程师确认）", "Validation error limit (%, default 5%, unconfirmed)")}</label>
              <input
                id="rsm-vallim"
                type="number"
                min={0.1}
                max={50}
                step={0.5}
                value={valLimitPct}
                onChange={(e) => setValLimitPct(e.target.value)}
                disabled={busy || readOnly}
              />
            </div>
          </div>

          <div className="fs-actions">
            <button
              type="button"
              className="fs-btn is-primary"
              onClick={() => void handleDesign()}
              disabled={busy || readOnly || !envReady || selectedParams.length === 0}
            >
              {t("生成响应面样本（含留出验证样本）", "Design samples (with validation set)")}
            </button>
          </div>

          {(status?.runs.length ?? 0) === 0 ? (
            <p className="fs-note">{t("还没有响应面设计记录。", "No response-surface runs yet.")}</p>
          ) : (
            <>
              <div className="fs-batch-tabs" role="tablist">
                {(status?.runs ?? []).map((r) => (
                  <button
                    key={r.rsm_id}
                    type="button"
                    role="tab"
                    aria-selected={active?.rsm_id === r.rsm_id}
                    className={`fs-batch-tab${active?.rsm_id === r.rsm_id ? " is-active" : ""}`}
                    onClick={() => setSelectedId(r.rsm_id)}
                  >
                    {r.rsm_id} · {r.status === "approved" ? t("已批准", "Approved") : r.status === "rejected" ? t("已拒绝", "Rejected") : t("待批准", "Pending")} ({r.sample_count})
                  </button>
                ))}
              </div>

              {active && (
                <div>
                  <p className="fs-note">
                    {t(
                      `拟合样本 ${active.n_fit} 个，留出验证样本 ${active.n_validation} 个，成功建模 ${active.sample_count} 个。`,
                      `${active.n_fit} fit sample(s), ${active.n_validation} validation sample(s), ${active.sample_count} built successfully.`,
                    )}
                    {(active.holdoutHiddenCount ?? 0) > 0 && (
                      <> {t(`已隐藏 ${active.holdoutHiddenCount} 个留出模态数值（揭示前不显示）。`, `${active.holdoutHiddenCount} hold-out mode(s) hidden until reveal.`)}</>
                    )}
                  </p>

                  {active.status === "pending" && (
                    <div className="fs-actions">
                      <input
                        type="text"
                        placeholder={t("批准/拒绝说明（拒绝必填）", "Reason (required when rejecting)")}
                        value={decisionReason}
                        onChange={(e) => setDecisionReason(e.target.value)}
                        disabled={busy || readOnly}
                        style={{ flex: "1 1 220px", padding: "0.45rem 0.6rem", borderRadius: 6, border: "1px solid var(--border, #cbd5e1)", background: "var(--surface, #fff)", color: "var(--text, #1c2430)" }}
                      />
                      <button type="button" className="fs-btn is-primary" onClick={() => void handleDecision("approve")} disabled={busy || readOnly || !!status?.paused}>
                        <Check size={14} aria-hidden="true" />
                        {t("批准范围和样本数", "Approve range & sample count")}
                      </button>
                      <button type="button" className="fs-btn is-danger" onClick={() => void handleDecision("reject")} disabled={busy || readOnly}>
                        <XCircle size={14} aria-hidden="true" />
                        {t("拒绝", "Reject")}
                      </button>
                    </div>
                  )}

                  {active.status === "approved" && (local.running || local.error || local.status?.state.target?.startsWith(active.rsm_id)) && (
                    <LocalAbaqusState local={local} />
                  )}
                  {active.status === "approved" && (
                    <div className="fs-actions">
                      <button type="button" className="fs-btn is-primary" onClick={() => void handleDownloadPackage()} disabled={busy || !!status?.paused}>
                        <Download size={14} aria-hidden="true" />
                        {t("导出批量求解包", "Export batch solve package")}
                      </button>
                      <LocalSolveButton className="fs-btn is-primary" local={local} kind="rsm" id={active.rsm_id} disabled={busy || readOnly || !!status?.paused} />
                      <input ref={fileRef} type="file" accept=".zip" hidden onChange={(e) => void handleUploadResults(e.target.files?.[0] ?? null)} />
                      <button type="button" className="fs-btn" onClick={() => fileRef.current?.click()} disabled={busy || readOnly}>
                        <Upload size={14} aria-hidden="true" />
                        {t("上传结果包", "Upload results")}
                      </button>
                      <button type="button" className="fs-btn is-primary" onClick={() => void handleFit()} disabled={busy || readOnly || !envReady}>
                        {t("拟合响应面并检查留出误差", "Fit surface & check hold-out errors")}
                      </button>
                    </div>
                  )}

                  {active.fit && (
                    <>
                      <h4 className="fs-section-title">{t("2. 拟合与留出验证误差", "2. Fit & hold-out validation error")}</h4>
                      <div className="fs-table-wrap">
                        <table className="fs-table">
                          <thead>
                            <tr>
                              <th>{t("模态", "Mode")}</th>
                              <th>{t("角色", "Role")}</th>
                              <th>{t("交叉验证误差", "LOO Error")}</th>
                              <th>{t("留出最大误差", "Validation Max Error")}</th>
                              <th>{t("状态", "Status")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {active.fit.labels.map((lab) => {
                              const m = active.fit?.modes[lab];
                              if (!m || m.hidden) {
                                return (
                                  <tr key={lab}>
                                    <td className="fs-mono">{lab}</td>
                                    <td>{t("留出", "Hold-out")}</td>
                                    <td colSpan={3}>{t("已隐藏（冻结预测并完成真实求解揭示前不显示）", "Hidden until reveal")}</td>
                                  </tr>
                                );
                              }
                              return (
                                <tr key={lab}>
                                  <td className="fs-mono">{lab}</td>
                                  <td>{m.role === "holdout" ? t("留出", "Hold-out") : t("必达", "Required")}</td>
                                  <td>{fmtNum(m.loo_rmse_pct, 2)}%</td>
                                  <td>{fmtNum(m.val_max_pct, 2)}%</td>
                                  <td>
                                    <span className={`fs-badge ${m.ok ? "is-ok" : "is-err"}`}>
                                      {m.ok ? t("通过", "Pass") : t("超限", "Exceeds limit")}
                                    </span>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      {!active.fit.val_passed && (
                        <p className="fs-note is-err" role="alert">
                          {active.fit.val_failed_modes.some((m) => m.reason === "没有验证数据")
                            ? t("缺少有效的留出验证误差（没有验证数据），已阻止生成候选解。", "Missing valid validation error data; no candidates are provided.")
                            : t("留出验证样本误差超出允许上限，已阻止生成候选解。", "Validation error exceeded the allowed limit; no candidates are provided.")}
                        </p>
                      )}
                    </>
                  )}

                  {active.calibration && (
                    <>
                      <h4 className="fs-section-title">{t("3. 可接受解集与预测区间", "3. Acceptable set & prediction intervals")}</h4>
                      <p className="fs-note">
                        {t(
                          `搜索 ${active.calibration.n_cloud} 个点，找到 ${active.calibration.n_acceptable} 个可接受解。`,
                          `Searched ${active.calibration.n_cloud} points; found ${active.calibration.n_acceptable} acceptable solution(s).`,
                        )}
                      </p>
                      {active.calibration.n_acceptable === 0 && (
                        <p className="fs-note is-err" role="alert">
                          <AlertTriangle size={14} aria-hidden="true" />{" "}
                          {active.calibration.acceptable_is_best_200
                            ? t("可接受解集为空（当前展示的是最接近的 200 个点，不代表满足误差要求）。请检查下方警告后再决定。", "The acceptable set is empty (showing the closest 200 points, which do not satisfy the tolerance). Review the warnings below.")
                            : t("可接受解集为空，没有满足误差要求的参数组合。", "The acceptable set is empty; no parameter combination satisfies the tolerance.")}
                        </p>
                      )}
                      {(active.calibration.warnings ?? []).map((w, idx) => (
                        <p
                          key={`${w.kind}-${idx}`}
                          className={`fs-note ${w.severity === "high" ? "is-err" : "is-warn"}`}
                          role="alert"
                        >
                          <AlertTriangle size={14} aria-hidden="true" /> {w.text}
                        </p>
                      ))}
                      {(active.calibration.identifiability ?? []).length > 0 && (
                        <div className="fs-table-wrap" style={{ marginBottom: "0.6rem" }}>
                          <table className="fs-table">
                            <thead>
                              <tr>
                                <th>{t("参数", "Parameter")}</th>
                                <th>{t("可接受区间", "Acceptable range")}</th>
                                <th>{t("占先验范围比例", "Share of prior range")}</th>
                                <th>{t("可辨识性", "Identifiability")}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {active.calibration.identifiability.map((idRow) => (
                                <tr key={idRow.name}>
                                  <td className="fs-mono">{idRow.name}</td>
                                  <td className="fs-mono">[{fmtNum(idRow.lower, 4)}, {fmtNum(idRow.upper, 4)}]</td>
                                  <td>{fmtNum(idRow.share * 100, 1)}%</td>
                                  <td>
                                    <span className={`fs-badge ${idRow.level === "not_determined" ? "is-warn" : idRow.level === "determined" ? "is-ok" : ""}`}>
                                      {idRow.level === "determined"
                                        ? t("可辨识", "Identifiable")
                                        : idRow.level === "partly"
                                          ? t("部分可辨识", "Partly identifiable")
                                          : t("不可辨识", "Not identifiable")}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {active.calibration.prediction && Object.keys(active.calibration.prediction).length > 0 && (
                        <div className="fs-table-wrap">
                          <table className="fs-table">
                            <thead>
                              <tr>
                                <th>{t("留出模态", "Hold-out mode")}</th>
                                <th>{t("预测点 (Hz)", "Point (Hz)")}</th>
                                <th>{t("预测区间 (Hz)", "Interval (Hz)")}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {Object.entries(active.calibration.prediction).map(([lab, iv]) => (
                                <tr key={lab}>
                                  <td className="fs-mono">{lab}</td>
                                  <td>{fmtNum(iv.point, 3)}</td>
                                  <td>[{fmtNum(iv.lo, 3)}, {fmtNum(iv.hi, 3)}]</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  )}

                  {active.candidates.length > 0 && (
                    <>
                      <h4 className="fs-section-title">{t("4. 接近标称值的候选与等效解（须真实求解后才能成为轮次）", "4. Candidates & equivalent solutions (real solve required before promotion)")}</h4>
                      <div className="fs-actions" style={{ marginBottom: "0.5rem" }}>
                        <input
                          type="text"
                          placeholder={t("提升为校准轮次的批准理由（必填）", "Approval reason for promoting candidate (required)")}
                          value={promoteReason}
                          onChange={(e) => setPromoteReason(e.target.value)}
                          disabled={busy || readOnly}
                          style={{ flex: "1 1 260px", padding: "0.45rem 0.6rem", borderRadius: 6, border: "1px solid var(--border, #cbd5e1)", background: "var(--surface, #fff)", color: "var(--text, #1c2430)" }}
                        />
                      </div>
                      <div className="fs-table-wrap">
                        <table className="fs-table">
                          <thead>
                            <tr>
                              <th>{t("候选", "Candidate")}</th>
                              <th>{t("参数取值", "Parameter values")}</th>
                              <th>{t("验证状态", "Verification")}</th>
                              <th>{t("操作", "Action")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {active.candidates.map((c) => (
                              <tr key={c.candidate_id}>
                                <td className="fs-mono">{c.candidate_id}</td>
                                <td className="fs-mono">
                                  {Object.entries(c.x).map(([k, v]) => `${k}=${fmtNum(v, 4)}`).join(", ")}
                                </td>
                                <td>
                                  <span className={`fs-badge ${c.real_solved ? "is-ok" : "is-warn"}`}>
                                    {c.promoted_round_id
                                      ? t(`已成轮次 ${c.promoted_round_id}`, `Round ${c.promoted_round_id}`)
                                      : c.real_solved
                                        ? t("已真实求解", "Real solve ready")
                                        : t("未真实求解", "Not really solved")}
                                  </span>
                                </td>
                                <td style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                                  <button type="button" className="fs-btn" onClick={() => void handleCandidatePackage(c.candidate_id)} disabled={busy}>
                                    <Download size={12} aria-hidden="true" />
                                    {t("导出验证求解包", "Export solve package")}
                                  </button>
                                  {!c.real_solved && <LocalSolveButton className="fs-btn is-primary" local={local} kind="candidate" id={`${active.rsm_id}:${c.candidate_id}`} disabled={busy || readOnly} />}
                                  <button
                                    type="button"
                                    className="fs-btn is-primary"
                                    onClick={() => void handlePromote(c.candidate_id)}
                                    disabled={busy || readOnly || !c.real_solved || !!c.promoted_round_id || !promoteReason.trim()}
                                    title={
                                      !c.real_solved
                                        ? t("候选点须先完成真实求解并上传结果", "Real solve required first")
                                        : !promoteReason.trim()
                                          ? t("请先填写批准理由", "Enter an approval reason first")
                                          : undefined
                                    }
                                  >
                                    {t("提升为校准轮次", "Promote to round")}
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
