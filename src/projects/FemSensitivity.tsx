import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Download, RefreshCw, Upload, XCircle } from "lucide-react";
import { useLanguage } from "../design/Language";
import {
  fem,
  type FemCalBatch,
  type FemCalBatchesStatus,
  type FemCalBatchVariantInput,
  type FemCalParamsStatus,
  type FemCalRoundsStatus,
} from "../setup/connector";
import FemRsm from "./FemRsm";
import { LocalAbaqusState, LocalSolveButton, useLocalAbaqus } from "./FemLocalAbaqus";
import "./femSensitivity.css";

function newIdemKey(prefix: string): string {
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

function batchStatusText(status: string, en: boolean): string {
  if (status === "approved") return en ? "Approved" : "已批准";
  if (status === "rejected") return en ? "Rejected" : "已拒绝";
  return en ? "Pending approval" : "待批准";
}

function solveStatusText(status: string, en: boolean): string {
  if (status === "ok") return en ? "Solved" : "已求解";
  if (status === "failed") return en ? "Failed" : "失败";
  return en ? "Not solved" : "未求解";
}

export default function FemSensitivity({
  taskName,
  connectorKey,
  runId,
  readOnly,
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
  const t = useCallback((zh: string, enText: string) => (en ? enText : zh), [en]);

  const [status, setStatus] = useState<FemCalBatchesStatus | null>(null);
  const [paramsStatus, setParamsStatus] = useState<FemCalParamsStatus | null>(null);
  const [roundsStatus, setRoundsStatus] = useState<FemCalRoundsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [baseChoice, setBaseChoice] = useState<string>("model");
  const [selectedParams, setSelectedParams] = useState<string[]>([]);
  const [selectedVariants, setSelectedVariants] = useState<Record<string, { enabled: boolean; param_path: string; value: string }>>({});
  const [perturbPct, setPerturbPct] = useState<string>("5");
  const [perturbTouched, setPerturbTouched] = useState(false);
  const [decisionReason, setDecisionReason] = useState<string>("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [bRes, pRes, rRes] = await Promise.all([
        fem.calBatches(connectorKey, taskName, runId),
        fem.calParams(connectorKey, taskName, runId),
        fem.calRounds(connectorKey, taskName, runId),
      ]);
      setStatus(bRes);
      setParamsStatus(pRes);
      setRoundsStatus(rRes);
      setSelectedBatchId((prev) => {
        if (prev && bRes.batches.some((b) => b.batch_id === prev)) return prev;
        return bRes.batches.length > 0 ? bRes.batches[bRes.batches.length - 1].batch_id : null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("读取灵敏度批次状态失败。", "Could not load sensitivity batch status."));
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

  const baseOptions = useMemo(() => {
    const opts: { value: string; label: string; kind: "model" | "round"; id?: string; sha?: string }[] = [];
    const baseModel = roundsStatus?.baseline;
    if (baseModel?.modelFile) {
      opts.push({
        value: "model",
        label: t(`基准模型 (${baseModel.modelFile})`, `Baseline model (${baseModel.modelFile})`),
        kind: "model",
        id: baseModel.modelFile,
        sha: baseModel.modelSha256 ?? undefined,
      });
    } else {
      opts.push({
        value: "model",
        label: t("基准模型", "Baseline model"),
        kind: "model",
      });
    }
    for (const r of roundsStatus?.rounds ?? []) {
      opts.push({
        value: `round:${r.round_id}`,
        label: t(`轮次 ${r.round_id} (${r.model_file})`, `Round ${r.round_id} (${r.model_file})`),
        kind: "round",
        id: r.round_id,
        sha: r.model_sha256,
      });
    }
    return opts;
  }, [roundsStatus, t]);

  const activeBatch: FemCalBatch | null = useMemo(() => {
    const list = status?.batches ?? [];
    if (!list.length) return null;
    if (selectedBatchId) {
      const found = list.find((b) => b.batch_id === selectedBatchId);
      if (found) return found;
    }
    return list[list.length - 1];
  }, [status, selectedBatchId]);

  const chosenVariants = useMemo<FemCalBatchVariantInput[]>(() => {
    const out: FemCalBatchVariantInput[] = [];
    for (const asmp of status?.assumptionAlternatives ?? []) {
      for (const alt of asmp.alternatives) {
        const key = `${asmp.assumption_id}#${alt.index}`;
        const st = selectedVariants[key];
        if (!st?.enabled || !st.param_path.trim() || st.value.trim() === "") continue;
        const num = Number(st.value);
        const val = Number.isFinite(num) && st.value.trim() !== "" && /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(st.value.trim()) ? num : st.value.trim();
        out.push({ assumption_id: asmp.assumption_id, alternative_index: alt.index, param_path: st.param_path.trim(), value: val });
      }
    }
    return out;
  }, [status?.assumptionAlternatives, selectedVariants]);

  const estSolves = selectedParams.length * 2 + chosenVariants.length;
  const usedSolves = status?.solveCount ?? 0;
  const maxSolves = status?.budget?.max_solves ?? 0;
  const wouldExceedBudget = maxSolves > 0 && usedSolves + estSolves > maxSolves;

  const toggleParam = (path: string) => {
    setSelectedParams((prev) => (prev.includes(path) ? prev.filter((x) => x !== path) : [...prev, path]));
  };

  const handleCreateBatch = async () => {
    if (readOnly || busy || (selectedParams.length === 0 && chosenVariants.length === 0)) return;
    const pct = Number(perturbPct);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 50) {
      setError(t("扰动幅度必须在 0 到 50 之间。", "Perturbation must be between 0 and 50%."));
      return;
    }
    const baseOpt = baseOptions.find((o) => o.value === baseChoice) ?? baseOptions[0];
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fem.calCreateBatch(connectorKey, {
        task: taskName,
        run: runId,
        base: { kind: baseOpt.kind, id: baseOpt.id, model_sha256: baseOpt.sha },
        params: selectedParams,
        variants: chosenVariants.length > 0 ? chosenVariants : undefined,
        perturb_pct: perturbTouched ? pct : undefined,
      });
      setSelectedBatchId(res.batch.batch_id);
      setNotice(
        t(
          `已生成批次 ${res.batch.batch_id}：${res.batch.sample_count} 个有效样本，跳过 ${res.batch.skipped_sides.length} 侧，构建失败 ${res.batch.build_failed_count} 个。`,
          `Created batch ${res.batch.batch_id}: ${res.batch.sample_count} valid sample(s), ${res.batch.skipped_sides.length} skipped side(s), ${res.batch.build_failed_count} build failure(s).`,
        ),
      );
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("生成灵敏度批次失败。", "Failed to create sensitivity batch."));
    } finally {
      setBusy(false);
    }
  };

  const handleDecision = async (action: "approve" | "reject") => {
    if (!activeBatch || readOnly || busy) return;
    if (action === "reject" && !decisionReason.trim()) {
      setError(t("拒绝批次时请填写原因。", "Please enter a reason when rejecting a batch."));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fem.calDecideBatch(connectorKey, activeBatch.batch_id, {
        task: taskName,
        run: runId,
        action,
        reason: decisionReason.trim() || undefined,
        idempotencyKey: newIdemKey("batch-dec"),
      });
      setDecisionReason("");
      setNotice(
        res.duplicate
          ? t("已记录过相同的决定（去重）。", "This decision was already recorded (deduplicated).")
          : action === "approve"
            ? t(`已批准批次 ${activeBatch.batch_id}（共 ${res.batch.sample_count} 次求解）。`, `Approved batch ${activeBatch.batch_id} (${res.batch.sample_count} solves).`)
            : t(`已拒绝批次 ${activeBatch.batch_id}。`, `Rejected batch ${activeBatch.batch_id}.`),
      );
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("提交批次决定失败。", "Failed to submit batch decision."));
    } finally {
      setBusy(false);
    }
  };

  const local = useLocalAbaqus(connectorKey, taskName, runId, () => {
    void load();
    onChanged?.();
  });

  const handleDownloadPackage = async () => {
    if (!activeBatch || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const pkg = await fem.calBatchPackage(connectorKey, taskName, activeBatch.batch_id, runId);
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
          `已下载批次求解包 ${pkg.filename}。解压后在 Abaqus Command 执行：abaqus python run_batch.py`,
          `Downloaded ${pkg.filename}. Extract all and run in Abaqus Command: abaqus python run_batch.py`,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : t("下载批次求解包失败。", "Failed to download batch solve package."));
    } finally {
      setBusy(false);
    }
  };

  const handleUploadResults = async (file: File | null) => {
    if (!file || !activeBatch || readOnly || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fem.calUploadBatchResults(connectorKey, taskName, activeBatch.batch_id, file, runId);
      setNotice(
        t(
          `结果已上传：成功 ${res.stored.length} 个，去重跳过 ${res.duplicates.length} 个，失败 ${res.failed.length} 个，不匹配 ${res.unmatched.length} 个，尚缺 ${res.missingSampleIds.length} 个。`,
          `Uploaded: ${res.stored.length} stored, ${res.duplicates.length} duplicate(s) skipped, ${res.failed.length} failed, ${res.unmatched.length} unmatched, ${res.missingSampleIds.length} missing.`,
        ),
      );
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("上传批次结果失败。", "Failed to upload batch results."));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const analysis = activeBatch?.analysis ?? null;
  const maxBarImportance = useMemo(() => {
    const vals = (analysis?.parameters ?? []).map((p) => p.importance);
    return Math.max(...vals, 1e-9);
  }, [analysis]);

  return (
    <section className="fs-panel" aria-label={t("多参数灵敏度与可辨识性", "Multi-parameter sensitivity and identifiability")}>
      <div className="fs-head">
        <div>
          <h3 className="fs-title">{t("多参数试算：灵敏度与可辨识性", "Multi-parameter batch: Sensitivity & identifiability")}</h3>
          <p className="fs-sub">
            {t(
              "按单因素 ± 扰动及关键假设变体生成批次求解包，基于振型 MAC 跟踪计算归一化灵敏度、± 不对称度、反力变化和参数共线性指数 γ（γ > 10 提示不可区分）。下方提供响应面拟合与候选解搜索。",
              "Generates one-at-a-time ± perturbation and assumption-variant batches, computes MAC-tracked normalized sensitivities, ± asymmetry, reaction-force change, and collinearity index γ (γ > 10 flags indistinguishable parameters). Response-surface fitting is available below.",
            )}
          </p>
        </div>
        <button type="button" className="fs-btn" onClick={() => void load()} disabled={loading || busy}>
          <RefreshCw size={14} aria-hidden="true" />
          {t("刷新批次状态", "Refresh batches")}
        </button>
      </div>

      {status?.paused && (
        <p className="fs-note is-warn" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />{" "}
          {t(
            `当前任务处于 ${status.runState} 状态，暂停或停止期间不能批准新批次或下载求解包。`,
            `Run is currently ${status.runState}. Approving new batches and downloading solve packages are blocked.`,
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
        <p className="fs-note">{t("正在读取批次与参数状态……", "Loading batches and parameter registry...")}</p>
      ) : (
        <>
          <div className="fs-summary-grid">
            <div className="fs-stat">
              <div className="fs-stat-label">{t("已用求解预算", "Used solve budget")}</div>
              <div className="fs-stat-value">{usedSolves} / {maxSolves || "—"}</div>
            </div>
            <div className="fs-stat">
              <div className="fs-stat-label">{t("预计本批求解次数", "Planned batch solves")}</div>
              <div className="fs-stat-value">{estSolves}</div>
            </div>
            <div className="fs-stat">
              <div className="fs-stat-label">{t("默认扰动幅度", "Default perturbation")}</div>
              <div className="fs-stat-value">±{status?.defaultPerturbPct ?? 5}%</div>
              <div className="fs-stat-label">{t("默认，未经工程师确认", "Default, unconfirmed by engineer")}</div>
            </div>
          </div>

          <h4 className="fs-section-title">{t("1. 设计灵敏度扰动批次", "1. Design perturbation batch")}</h4>
          <div className="fs-grid">
            <div className="fs-field">
              <label htmlFor="fs-base">{t("基准版本", "Base version")}</label>
              <select
                id="fs-base"
                value={baseChoice}
                onChange={(e) => setBaseChoice(e.target.value)}
                disabled={busy || readOnly}
              >
                {baseOptions.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <div className="fs-field">
              <label htmlFor="fs-perturb">
                {t("±扰动幅度（%，默认 ±5%，未经工程师确认）", "± Perturbation (%, default ±5%, unconfirmed)")}
              </label>
              <input
                id="fs-perturb"
                type="number"
                min={0.1}
                max={50}
                step={0.5}
                value={perturbPct}
                onChange={(e) => { setPerturbPct(e.target.value); setPerturbTouched(true); }}
                disabled={busy || readOnly}
              />
            </div>
          </div>

          {eligibleParams.length === 0 ? (
            <p className="fs-note">
              {t(
                "暂无可用于扰动的不确定参数。请先在上方校准面板登记至少一个 未被锁定、填写了依据和上下限的不确定参数。",
                "No eligible uncertain parameters available. Register at least one unlocked uncertain parameter with basis and bounds in the calibration panel above.",
              )}
            </p>
          ) : (
            <div className="fs-param-list" role="group" aria-label={t("选择要扰动的参数", "Select parameters to perturb")}>
              {eligibleParams.map((p) => {
                const checked = selectedParams.includes(p.path);
                return (
                  <label key={p.path} className={`fs-param-item${busy || readOnly ? " is-disabled" : ""}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleParam(p.path)}
                      disabled={busy || readOnly}
                    />
                    <span className="fs-param-meta">
                      <span className="fs-param-path">{p.path}</span>
                      <span className="fs-param-sub">
                        {fmtNum(p.currentValue)} {p.unit} · [{fmtNum(p.lower)}, {fmtNum(p.upper)}]
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          )}

          {(status?.assumptionAlternatives?.length ?? 0) > 0 && (
            <div style={{ marginTop: "0.75rem" }}>
              <h5 className="fs-section-title" style={{ marginTop: 0 }}>
                {t("关键假设变体（可选，从台账记录的替代方案中选）", "Key assumption variants (optional, from recorded ledger alternatives)")}
              </h5>
              <div className="fs-param-list" role="group" aria-label={t("选择关键假设变体", "Select assumption variants")}>
                {(status?.assumptionAlternatives ?? []).flatMap((asmp) =>
                  asmp.alternatives.map((alt) => {
                    const key = `${asmp.assumption_id}#${alt.index}`;
                    const cur = selectedVariants[key] ?? { enabled: false, param_path: asmp.param || "", value: "" };
                    return (
                      <div key={key} className="fs-param-item" style={{ flexDirection: "column", alignItems: "stretch", gap: "0.35rem" }}>
                        <label style={{ display: "flex", gap: "0.45rem", alignItems: "center" }}>
                          <input
                            type="checkbox"
                            checked={cur.enabled}
                            onChange={(e) => setSelectedVariants((prev) => ({ ...prev, [key]: { ...cur, enabled: e.target.checked } }))}
                            disabled={busy || readOnly}
                          />
                          <span className="fs-param-meta">
                            <span className="fs-param-path">{asmp.assumption_id}: {asmp.title}</span>
                            <span className="fs-param-sub">{alt.text}</span>
                          </span>
                        </label>
                        {cur.enabled && (
                          <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", paddingLeft: "1.4rem" }}>
                            <input
                              type="text"
                              placeholder={t("对应参数路径", "Parameter path")}
                              value={cur.param_path}
                              onChange={(e) => setSelectedVariants((prev) => ({ ...prev, [key]: { ...cur, param_path: e.target.value } }))}
                              disabled={busy || readOnly}
                              style={{ flex: "1 1 160px", padding: "0.3rem 0.45rem", borderRadius: 4, border: "1px solid var(--border, #cbd5e1)" }}
                            />
                            <input
                              type="text"
                              placeholder={t("离散取值", "Discrete value")}
                              value={cur.value}
                              onChange={(e) => setSelectedVariants((prev) => ({ ...prev, [key]: { ...cur, value: e.target.value } }))}
                              disabled={busy || readOnly}
                              style={{ flex: "1 1 110px", padding: "0.3rem 0.45rem", borderRadius: 4, border: "1px solid var(--border, #cbd5e1)" }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  }),
                )}
              </div>
            </div>
          )}

          {wouldExceedBudget && (
            <p className="fs-note is-warn" role="alert">
              {t(
                `预计占用 ${estSolves} 次求解（20 个样本算 20 次），加上已用 ${usedSolves} 次将超出预算上限 ${maxSolves} 次。请先在上方更新求解预算或减少所选参数。`,
                `Estimated ${estSolves} solves plus ${usedSolves} already used exceeds the budget of ${maxSolves}. Update the budget above or select fewer parameters.`,
              )}
            </p>
          )}

          <div className="fs-actions">
            <button
              type="button"
              className="fs-btn is-primary"
              onClick={() => void handleCreateBatch()}
              disabled={busy || readOnly || (selectedParams.length === 0 && chosenVariants.length === 0)}
            >
              {t(
                `生成批次样本并预览（最多 ${estSolves} 次求解）`,
                `Generate batch samples (${estSolves} solves max)`,
              )}
            </button>
          </div>

          {(status?.batches?.length ?? 0) === 0 ? (
            <p className="fs-note">
              {t("尚无灵敏度批次。选择参数并点击“生成批次样本并预览”开始。", "No sensitivity batches yet. Select parameters and generate a batch to begin.")}
            </p>
          ) : (
            <>
              <h4 className="fs-section-title">{t("2. 批次列表与状态", "2. Batch list & status")}</h4>
              <div className="fs-batch-tabs" role="tablist">
                {(status?.batches ?? []).map((b) => (
                  <button
                    key={b.batch_id}
                    type="button"
                    role="tab"
                    aria-selected={activeBatch?.batch_id === b.batch_id}
                    className={`fs-batch-tab${activeBatch?.batch_id === b.batch_id ? " is-active" : ""}`}
                    onClick={() => setSelectedBatchId(b.batch_id)}
                  >
                    {b.batch_id} · {batchStatusText(b.status, en)} ({b.sample_count})
                  </button>
                ))}
              </div>

              {activeBatch && (
                <div>
                  <div className="fs-note">
                    <strong>{activeBatch.batch_id}</strong>{" "}
                    <span className={`fs-badge ${activeBatch.status === "approved" ? "is-ok" : activeBatch.status === "rejected" ? "is-err" : "is-warn"}`}>
                      {batchStatusText(activeBatch.status, en)}
                    </span>{" "}
                    · {t("扰动", "Perturbation")} ±{activeBatch.perturb_pct}% ({activeBatch.perturb_is_default ? t("默认，未经工程师确认", "default, unconfirmed") : t("工程师指定", "engineer specified")})
                    {" · "}
                    {t(`样本数 = ${activeBatch.sample_count}（计为 ${activeBatch.sample_count} 次求解）`, `${activeBatch.sample_count} sample(s) = ${activeBatch.sample_count} solve(s)`)}
                    {activeBatch.build_failed_count > 0 && ` · ${t(`构建失败 ${activeBatch.build_failed_count} 个`, `${activeBatch.build_failed_count} build failed`)}`}
                  </div>

                  {activeBatch.skipped_sides.length > 0 && (
                    <div className="fs-note is-warn">
                      <strong>{t("已跳过越界侧：", "Skipped out-of-bounds sides:")}</strong>
                      <ul>
                        {activeBatch.skipped_sides.map((sk, idx) => (
                          <li key={`${sk.param_path}-${sk.side}-${idx}`}>
                            <span className="fs-mono">{sk.param_path}</span> ({sk.side}): {en ? sk.reason_en : sk.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {activeBatch.status === "pending" && (
                    <div className="fs-actions">
                      <input
                        type="text"
                        placeholder={t("批准/拒绝说明（拒绝必填）", "Reason (required when rejecting)")}
                        value={decisionReason}
                        onChange={(e) => setDecisionReason(e.target.value)}
                        disabled={busy || readOnly}
                        style={{ flex: "1 1 220px", padding: "0.45rem 0.6rem", borderRadius: 6, border: "1px solid var(--border, #cbd5e1)", background: "var(--surface, #fff)", color: "var(--text, #1c2430)" }}
                      />
                      <button
                        type="button"
                        className="fs-btn is-primary"
                        onClick={() => void handleDecision("approve")}
                        disabled={busy || readOnly || !!status?.paused || activeBatch.sample_count === 0}
                      >
                        <Check size={14} aria-hidden="true" />
                        {t(`批准此批 ${activeBatch.sample_count} 个样本`, `Approve ${activeBatch.sample_count} listed sample(s)`)}
                      </button>
                      <button
                        type="button"
                        className="fs-btn is-danger"
                        onClick={() => void handleDecision("reject")}
                        disabled={busy || readOnly}
                      >
                        <XCircle size={14} aria-hidden="true" />
                        {t("拒绝此批次", "Reject batch")}
                      </button>
                    </div>
                  )}

                  {activeBatch.status === "approved" && (local.running || local.error || local.status?.state.target === activeBatch.batch_id) && (
                    <LocalAbaqusState local={local} />
                  )}
                  {activeBatch.status === "approved" && (
                    <div className="fs-actions">
                      <button
                        type="button"
                        className="fs-btn is-primary"
                        onClick={() => void handleDownloadPackage()}
                        disabled={busy || !!status?.paused}
                      >
                        <Download size={14} aria-hidden="true" />
                        {t("下载批次求解包（zip）", "Download batch solve package (zip)")}
                      </button>
                      <LocalSolveButton className="fs-btn is-primary" local={local} kind="batch" id={activeBatch.batch_id} disabled={busy || readOnly || !!status?.paused} />
                      <input
                        ref={fileRef}
                        type="file"
                        accept=".zip"
                        hidden
                        onChange={(e) => void handleUploadResults(e.target.files?.[0] ?? null)}
                      />
                      <button
                        type="button"
                        className="fs-btn"
                        onClick={() => fileRef.current?.click()}
                        disabled={busy || readOnly}
                      >
                        <Upload size={14} aria-hidden="true" />
                        {t("上传批次/补传结果（zip）", "Upload batch or backfill results (zip)")}
                      </button>
                    </div>
                  )}

                  <h4 className="fs-section-title">{t("3. 样本状态表", "3. Sample status table")}</h4>
                  <div className="fs-table-wrap">
                    <table className="fs-table">
                      <thead>
                        <tr>
                          <th>{t("样本", "Sample")}</th>
                          <th>{t("参数", "Parameter")}</th>
                          <th>{t("方向", "Side")}</th>
                          <th>{t("目标值", "Value")}</th>
                          <th>{t("实际变化", "Actual Δp/p")}</th>
                          <th>{t("建模", "Build")}</th>
                          <th>{t("求解", "Solve")}</th>
                          <th>SHA-256</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeBatch.samples.map((s) => (
                          <tr key={s.sample_id}>
                            <td className="fs-mono">{s.sample_id}</td>
                            <td className="fs-mono">{s.param_path}</td>
                            <td>{s.side} ({s.perturb_pct > 0 ? "+" : ""}{fmtNum(s.perturb_pct, 1)}%)</td>
                            <td>{typeof s.value === "number" ? `${fmtNum(s.value)} ${s.unit}` : String(s.value)}</td>
                            <td>{fmtNum(s.actual_rel_change * 100, 2)}%</td>
                            <td>
                              <span className={`fs-badge ${s.build_status === "ok" ? "is-ok" : "is-err"}`}>
                                {s.build_status === "ok" ? t("成功", "OK") : s.build_status === "no_effect" ? t("模型无变化", "No model change") : t("失败", "Failed")}
                              </span>
                            </td>
                            <td>
                              <span className={`fs-badge ${s.solve_status === "ok" ? "is-ok" : s.solve_status === "failed" ? "is-err" : ""}`}>
                                {solveStatusText(s.solve_status, en)}
                              </span>
                            </td>
                            <td className="fs-mono" title={s.build_error || s.solve_reason || s.model_sha256 || ""}>
                              {s.model_sha256 ? s.model_sha256.slice(0, 10) : (s.build_error || "—")}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <h4 className="fs-section-title">{t("4. 灵敏度与可辨识性分析", "4. Sensitivity & identifiability analysis")}</h4>
                  {!analysis || !analysis.ready ? (
                    <p className="fs-note">
                      {en ? (analysis?.message_en || "Waiting for base and sample solve results.") : (analysis?.message_zh || "等待基准模型与样本求解结果。")}
                    </p>
                  ) : (
                    <>
                      <div className={`fs-conclusion${analysis.insufficient_data || analysis.all_indistinguishable || analysis.mode_basis === "calculated" || analysis.insensitive_params?.length ? " is-alert" : ""}`}>
                        <strong>{t("结论：", "Conclusion: ")}</strong>
                        {en ? analysis.conclusion_en : analysis.conclusion_zh}
                        {analysis.collinearity_index_all !== null && (
                          <span>
                            {" "}
                            ({t("整体共线性指数", "Overall γ")} = <strong>{fmtNum(analysis.collinearity_index_all, 2)}</strong>)
                          </span>
                        )}
                      </div>

                      {analysis.excluded_modes.length > 0 && (
                        <div className="fs-note is-warn">
                          <strong>{t("以下模态振型跟踪不可靠，已排除不计入计算：", "Unreliably tracked modes excluded from calculations:")}</strong>
                          <ul>
                            {analysis.excluded_modes.map((em) => (
                              <li key={em.label}>
                                <span className="fs-mono">{em.label}</span>: {em.reason_text} ({t("涉及样本", "samples")}: {em.sample_ids.join(", ")})
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {analysis.holdout_hidden_count > 0 && (
                        <p className="fs-note">
                          {t(
                            `已隐藏 ${analysis.holdout_hidden_count} 个留出模态，不显示其数值。`,
                            `${analysis.holdout_hidden_count} hold-out mode(s) are hidden (no numeric values shown).`,
                          )}
                        </p>
                      )}

                      <div className="fs-table-wrap">
                        <table className="fs-table">
                          <thead>
                            <tr>
                              <th>{t("参数", "Parameter")}</th>
                              <th>{t("重要性 RMS(|S|)", "Importance")}</th>
                              {analysis.effective_modes.map((m) => (
                                <th key={m}>S({m})</th>
                              ))}
                              <th>{t("±最大不对称度", "Max ± Asym.")}</th>
                              <th>{t("反力变化(+/-)", "ΔRF/W (+/-)")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {analysis.parameters.map((pr) => {
                              const maxAsym = Object.values(pr.asymmetry);
                              const asymVal = maxAsym.length ? Math.max(...maxAsym) : null;
                              return (
                                <tr key={pr.path}>
                                  <td className="fs-mono">{pr.path}</td>
                                  <td>{fmtNum(pr.importance, 4)}</td>
                                  {analysis.effective_modes.map((m) => (
                                    <td key={m} className="fs-mono">{fmtNum(pr.sensitivities[m], 4)}</td>
                                  ))}
                                  <td>{asymVal !== null ? `${fmtNum(asymVal * 100, 1)}%` : "—"}</td>
                                  <td className="fs-mono">
                                    {pr.rf_change_plus !== null || pr.rf_change_minus !== null
                                      ? `${fmtNum(pr.rf_change_plus, 4)} / ${fmtNum(pr.rf_change_minus, 4)}`
                                      : "—"}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {(analysis.variants?.length ?? 0) > 0 && (
                        <>
                          <h4 className="fs-section-title">{t("关键假设变体对比", "Key assumption variant comparison")}</h4>
                          <div className="fs-table-wrap">
                            <table className="fs-table">
                              <thead>
                                <tr>
                                  <th>{t("假设", "Assumption")}</th>
                                  <th>{t("替代方案", "Alternative")}</th>
                                  <th>{t("参数与取值", "Parameter & value")}</th>
                                  {analysis.effective_modes.map((m) => (
                                    <th key={m}>Δ{m} (%)</th>
                                  ))}
                                  <th>{t("反力变化", "ΔRF/W")}</th>
                                </tr>
                              </thead>
                              <tbody>
                                {(analysis.variants ?? []).map((v) => (
                                  <tr key={v.sample_id}>
                                    <td>{v.assumption_id}{v.assumption_title ? ` · ${v.assumption_title}` : ""}</td>
                                    <td>{v.alternative}</td>
                                    <td className="fs-mono">{v.param_path}={String(v.value)}</td>
                                    {analysis.effective_modes.map((m) => (
                                      <td key={m} className="fs-mono">
                                        {v.solved && v.deltas_pct[m] !== undefined ? `${v.deltas_pct[m] > 0 ? "+" : ""}${fmtNum(v.deltas_pct[m], 2)}%` : "—"}
                                      </td>
                                    ))}
                                    <td className="fs-mono">{v.rf_change !== null ? fmtNum(v.rf_change, 4) : "—"}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </>
                      )}

                      <h4 className="fs-section-title">{t("灵敏度横条图（相对重要性）", "Sensitivity bar chart (importance)")}</h4>
                      <div className="fs-bars">
                        {analysis.parameters.map((pr) => {
                          const pct = Math.min(100, Math.max(0, (pr.importance / maxBarImportance) * 100));
                          const avgSign = Object.values(pr.sensitivities).reduce((a, b) => a + b, 0);
                          return (
                            <div key={pr.path} className="fs-bar-row">
                              <span className="fs-mono">{pr.path}</span>
                              <div className="fs-bar-track" aria-label={`${pr.path}: ${fmtNum(pr.importance, 4)}`}>
                                <div className={`fs-bar-fill${avgSign < 0 ? " is-neg" : ""}`} style={{ width: `${pct}%` }} />
                              </div>
                              <span className="fs-mono">{fmtNum(pr.importance, 4)}</span>
                            </div>
                          );
                        })}
                      </div>

                      {analysis.pairs.length > 0 && (
                        <>
                          <h4 className="fs-section-title">{t("参数间共线性（γ > 10 不可区分）", "Pairwise collinearity (γ > 10 indistinguishable)")}</h4>
                          <div className="fs-table-wrap">
                            <table className="fs-table">
                              <thead>
                                <tr>
                                  <th>{t("参数 A", "Parameter A")}</th>
                                  <th>{t("参数 B", "Parameter B")}</th>
                                  <th>{t("夹角余弦 cos", "Cosine")}</th>
                                  <th>{t("共线性指数 γ", "Collinearity γ")}</th>
                                  <th>{t("判定", "Status")}</th>
                                </tr>
                              </thead>
                              <tbody>
                                {analysis.pairs.map((pair) => (
                                  <tr key={`${pair.a}-${pair.b}`}>
                                    <td className="fs-mono">{pair.a}</td>
                                    <td className="fs-mono">{pair.b}</td>
                                    <td className="fs-mono">{fmtNum(pair.cosine, 4)}</td>
                                    <td className="fs-mono">{pair.collinearity_index === null ? "∞" : fmtNum(pair.collinearity_index, 2)}</td>
                                    <td>
                                      <span className={`fs-badge ${pair.indistinguishable || pair.no_effect_params?.length ? "is-err" : "is-ok"}`}>
                                        {pair.no_effect_params?.length ? t("参数无影响，无法判定", "No effect, cannot judge") : pair.indistinguishable ? t("不可区分", "Indistinguishable") : t("可区分", "Distinguishable")}
                                      </span>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
      <FemRsm
        taskName={taskName}
        connectorKey={connectorKey}
        runId={runId}
        paramsStatus={paramsStatus}
        readOnly={readOnly}
        onChanged={onChanged}
      />
    </section>
  );
}
