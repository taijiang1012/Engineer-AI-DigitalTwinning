import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import { AlertTriangle, Check, Lock, Play, RefreshCw, ShieldAlert, Upload, XCircle } from "lucide-react";
import { useLanguage } from "../design/Language";
import {
  fem,
  type FemCalEvaluation,
  type FemCalFreqOp,
  type FemCalMacOp,
  type FemCalPlanMode,
  type FemCalRole,
  type FemCalStatus,
  type FemRefDirectionRow,
} from "../setup/connector";
import "./femStopB.css";

function newIdemKey(): string {
  const bytes = new Uint8Array(10);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return Math.random().toString(16).slice(2) + Date.now().toString(16);
}

function fmtTime(raw: string | null | undefined): string {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toISOString().replace("T", " ").slice(0, 19) + "Z";
}

function fmtNum(v: number | null | undefined, digits = 3): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return v.toFixed(digits);
}

function buildInitialDraft(data: FemCalStatus): FemCalPlanMode[] {
  const measured = data.measured;
  if (!measured) return [];
  const existing = new Map<string, FemCalPlanMode>();
  for (const m of data.currentPlan?.modes ?? []) {
    existing.set(m.label, m);
  }
  return measured.modes.map((m) => {
    const prev = existing.get(m.label);
    if (prev) return { ...prev };
    return {
      label: m.label,
      role: "required",
      freq_tol_pct: data.defaults.freq_tol_pct,
      freq_op: data.defaults.freq_op,
      mac_min: data.defaults.mac_min,
      mac_op: data.defaults.mac_op,
      pinned_mode: null,
      pinned_version: null,
    };
  });
}

function modeTypeLabel(type: string | null | undefined, en: boolean): string {
  const map: Record<string, [string, string]> = {
    vertical: ["竖弯", "Vertical"],
    torsion: ["扭转", "Torsion"],
    lateral: ["横向", "Lateral"],
    longitudinal: ["纵向", "Longitudinal"],
    local: ["局部", "Local"],
    mixed: ["混合", "Mixed"],
    unknown: ["未分类", "Unclassified"],
  };
  const pair = type ? map[type] : undefined;
  return pair ? (en ? pair[1] : pair[0]) : (en ? "Unclassified" : "未分类");
}

function originBucketLabel(bucket: string, en: boolean): string {
  const map: Record<string, [string, string]> = {
    pattern: ["误差规律", "Error pattern"],
    literature: ["文献经验", "Literature"],
    property: ["构件属性", "Component property"],
    ai: ["模型推断", "Model inference"],
    engineer: ["工程师提出", "Engineer"],
    unknown: ["未注明来源", "Unspecified"],
  };
  const pair = map[bucket];
  return pair ? (en ? pair[1] : pair[0]) : (en ? "Unspecified" : "未注明来源");
}

function strengthLabel(strength: string, en: boolean): string {
  if (strength === "strong") return en ? "Strong" : "强";
  if (strength === "medium") return en ? "Medium" : "中";
  return en ? "Weak" : "弱";
}

export default function FemStopB({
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

  const [status, setStatus] = useState<FemCalStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [uploading, setUploading] = useState(false);
  const [freezing, setFreezing] = useState(false);
  const [evaluating, setEvaluating] = useState(false);

  const [draftModes, setDraftModes] = useState<FemCalPlanMode[]>([]);
  const [lockedText, setLockedText] = useState("");
  const [reason, setReason] = useState("");
  const [selectedVersion, setSelectedVersion] = useState("");
  const [activeEval, setActiveEval] = useState<FemCalEvaluation | null>(null);
  const [directions, setDirections] = useState<FemRefDirectionRow[]>([]);
  const [directionsLoaded, setDirectionsLoaded] = useState(false);

  const syncFromStatus = useCallback((data: FemCalStatus) => {
    setStatus(data);
    setDraftModes(buildInitialDraft(data));
    setLockedText((data.currentPlan?.locked_params ?? []).join(", "));
    setActiveEval(data.latestEvaluation ?? null);
    const boundVersions = (data.resultVersions ?? []).filter((v) => v.bindingStatus !== "unbound");
    setSelectedVersion((prev) => {
      if (prev && boundVersions.some((v) => v.version === prev)) return prev;
      return boundVersions[boundVersions.length - 1]?.version ?? "";
    });
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await fem.calibration(connectorKey, taskName, runId);
      syncFromStatus(data);
      try {
        const refData = await fem.refs(connectorKey, { task: taskName, run: runId, limit: 1 });
        setDirections(refData.directions?.rows ?? []);
      } catch {
        setDirections([]);
      } finally {
        setDirectionsLoaded(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("读取停点 B 验证计划状态失败。", "Failed to load Stop B calibration status."));
    } finally {
      setLoading(false);
    }
  }, [connectorKey, taskName, runId, syncFromStatus, en]);

  useEffect(() => {
    setNotice("");
    setReason("");
    void load();
  }, [taskName, runId, load]);

  const boundVersions = useMemo(
    () => (status?.resultVersions ?? []).filter((v) => v.bindingStatus !== "unbound"),
    [status],
  );

  const planHoldoutVisible = useMemo(() => {
    if (status?.currentPlan?.visible_before_freeze?.length) {
      return status.currentPlan.visible_before_freeze;
    }
    const vis = new Set(status?.visibleBeforeFreeze ?? []);
    return draftModes.filter((m) => m.role === "holdout" && vis.has(m.label)).map((m) => m.label);
  }, [status, draftModes]);

  function updateDraft(label: string, patch: Partial<FemCalPlanMode>) {
    setDraftModes((prev) => prev.map((m) => (m.label === label ? { ...m, ...patch } : m)));
  }

  async function handleFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || uploading || readOnly) return;
    setError("");
    setNotice("");
    setUploading(true);
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(copy("上传文件不是有效的 JSON。", "Uploaded file is not valid JSON."));
      }
      await fem.calibrationUploadMeasured(connectorKey, {
        task: taskName,
        run: runId,
        source_name: file.name,
        measured: parsed,
      });
      await load();
      setNotice(copy(`已接收实测文件 ${file.name} 并转换为契约格式。`, `Uploaded ${file.name} and stored in contract format.`));
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("上传实测数据失败。", "Failed to upload measured data."));
    } finally {
      setUploading(false);
    }
  }

  async function handleFreeze() {
    if (!status || !status.measured || freezing || readOnly) return;
    setError("");
    setNotice("");
    const currentId = status.currentPlan?.plan_id ?? null;
    if (currentId && !reason.trim()) {
      setError(copy("修改已冻结的验证计划必须填写修改原因。", "A reason is required when modifying a frozen plan."));
      return;
    }
    const lockedParams = lockedText
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    setFreezing(true);
    try {
      const res = await fem.calibrationFreezePlan(connectorKey, {
        task: taskName,
        run: runId,
        expected_plan_id: currentId,
        reason: reason.trim() || undefined,
        modes: draftModes,
        locked_params: lockedParams,
        visible_before_freeze: draftModes
          .filter((m) => m.role === "holdout" && (status.visibleBeforeFreeze ?? []).includes(m.label))
          .map((m) => m.label),
        idempotencyKey: `plan-${runId}-${newIdemKey()}`,
      });
      setReason("");
      await load();
      setNotice(
        res.duplicate
          ? copy("该验证计划提交已存在，未重复写入。", "Plan submission already recorded; skipped duplicate.")
          : copy(`已冻结验证计划 ${res.plan.plan_id}（v${res.plan.version}）。旧计划与旧评价已保留。`, `Froze plan ${res.plan.plan_id} (v${res.plan.version}). Previous plans and evaluations are preserved.`),
      );
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("冻结验证计划失败。", "Failed to freeze verification plan."));
    } finally {
      setFreezing(false);
    }
  }

  async function handleEvaluate() {
    if (!status?.currentPlan || !selectedVersion || evaluating) return;
    setError("");
    setNotice("");
    setEvaluating(true);
    try {
      const res = await fem.calibrationEvaluate(connectorKey, {
        task: taskName,
        run: runId,
        result_version: selectedVersion,
      });
      setActiveEval(res.evaluation);
      await load();
      setNotice(
        copy(
          `已完成版本 ${selectedVersion} 的逐阶判定（${res.evaluation.evaluation_id}）。`,
          `Completed mode-by-mode evaluation for ${selectedVersion} (${res.evaluation.evaluation_id}).`,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("执行逐阶判定失败。", "Failed to evaluate result version."));
    } finally {
      setEvaluating(false);
    }
  }

  function roleLabel(role: FemCalRole): string {
    if (role === "required") return copy("必达目标", "Required");
    if (role === "report") return copy("只报告", "Report only");
    return copy("留出检验", "Holdout");
  }

  function statusLabel(st: string): string {
    switch (st) {
      case "pass": return copy("通过", "Pass");
      case "fail": return copy("未通过", "Fail");
      case "not_comparable": return copy("不可比", "Not comparable");
      case "ambiguous": return copy("有歧义", "Ambiguous");
      case "hidden": return copy("已隐藏（留出）", "Hidden (holdout)");
      case "met": return copy("必达模态全部达标", "All required modes met");
      case "not_met": return copy("未达标", "Not met");
      case "undetermined": return copy("待定", "Undetermined");
      default: return st;
    }
  }

  const stopAValid = Boolean(status?.stopA.valid);
  const planFrozen = Boolean(status?.currentPlan);
  const planStale = planFrozen && status?.planMatchesMeasured === false;
  const freezeBlocked = !stopAValid || !status?.measured || draftModes.length === 0 || (planFrozen && !reason.trim());

  return (
    <section className="fsb-panel" data-testid="fem-stopb-panel" aria-label={copy("停点 B 验证计划与逐阶判定", "Stop B Verification Plan & Evaluation")}>
      <div className="fsb-head">
        <h4>{copy("停点 B：验证计划与逐阶判定", "Stop B: Verification Plan & Mode Evaluation")}</h4>
        <button type="button" className="fsb-btn is-ghost" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={13} aria-hidden="true" />
          {copy("刷新", "Refresh")}
        </button>
      </div>

      {status && (
        <div className="fsb-meta">
          <span>
            {copy("停点 A", "Stop A")}:{" "}
            <strong data-testid="stopb-stopa-state">
              {stopAValid ? copy("已签认当前模型", "Signed off") : copy("未签认或已失效", "Not signed off")}
            </strong>
          </span>
          <span>
            {copy("当前计划", "Current plan")}:{" "}
            <code data-testid="stopb-current-plan">
              {status.currentPlan ? `${status.currentPlan.plan_id} (v${status.currentPlan.version})` : copy("未冻结", "Not frozen")}
            </code>
          </span>
          {status.measured && (
            <span>
              {copy("实测", "Measured")}: <code>{status.measured.source_name}</code> ({status.measured.modes.length}{copy("阶", " modes")}, {status.measured.units_length})
            </span>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="fsb-banner is-err" data-testid="stopb-error">
          <XCircle size={15} aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
      {notice && (
        <p role="status" className="fsb-banner is-ok" data-testid="stopb-notice">
          <Check size={15} aria-hidden="true" />
          <span>{notice}</span>
        </p>
      )}

      {status && !stopAValid && (
        <p role="alert" className="fsb-banner is-warn" data-testid="stopb-stopa-gate">
          <ShieldAlert size={15} aria-hidden="true" />
          <span>
            {copy(
              "停点 A 尚未对当前模型有效签认。在此之前系统拒绝接收或写入任何实测数据，以保持初版审查独立。",
              "Stop A is not validly signed off for the current model. Uploading measured data is blocked until Stop A is signed off.",
            )}
          </span>
        </p>
      )}

      {planHoldoutVisible.length > 0 && (
        <p role="alert" className="fsb-banner is-warn" data-testid="stopb-not-blind-banner">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>
            {copy(
              `以下留出模态在冻结计划前已展示过（${planHoldoutVisible.join("、")}），因此不是严格盲检。`,
              `Holdout mode(s) (${planHoldoutVisible.join(", ")}) were displayed before freezing the plan; this is not a strict blind check.`,
            )}
          </span>
        </p>
      )}

      {/* 1. Measured data upload */}
      <div className="fsb-card">
        <div className="fsb-card-title">
          <span>{copy("1. 上传实测模态数据（JSON）", "1. Upload Measured Modal Data (JSON)")}</span>
          {!readOnly && (
            <label className={`fsb-file-label ${!stopAValid || uploading ? "is-disabled" : ""}`}>
              <Upload size={13} aria-hidden="true" />
              <span>{uploading ? copy("上传中…", "Uploading…") : copy("选择实测 JSON 并上传", "Select & upload measured JSON")}</span>
              <input
                type="file"
                accept=".json,application/json"
                className="fsb-file-input"
                data-testid="stopb-upload-input"
                disabled={!stopAValid || uploading}
                onChange={(e) => void handleFileUpload(e)}
              />
            </label>
          )}
        </div>
        {!status?.measured ? (
          <p className="fsb-muted">
            {stopAValid
              ? copy("尚未上传实测数据。文件必须显式声明长度单位（m/in/mm/ft/cm），且所有频率必须是有限正数。", "No measured data uploaded yet. Explicit length unit (m/in/mm/ft/cm) and finite positive frequencies are required.")
              : copy("请先完成停点 A 签认后再上传实测数据。", "Complete Stop A sign-off before uploading measured data.")}
          </p>
        ) : (
          <p className="fsb-muted">
            {copy(
              `已载入 ${status.measured.source_name}（长度单位：${status.measured.units_length}，SHA-256：${status.measured.sha256.slice(0, 12)}）。`,
              `Loaded ${status.measured.source_name} (length unit: ${status.measured.units_length}, SHA-256: ${status.measured.sha256.slice(0, 12)}).`,
            )}
          </p>
        )}
      </div>

      {/* 2. Per-mode plan editor & freeze */}
      {planStale && (
        <p role="alert" className="fsb-banner is-warn" data-testid="stopb-plan-stale">
          {copy(
            "实测数据在计划冻结之后换过。旧计划不适用于新数据，请核对各阶目标，填写原因后重新冻结。",
            "The measured data changed after the plan was frozen. The old plan does not cover it: review the targets, give a reason and freeze again.",
          )}
        </p>
      )}
      {status?.measured && (
        <div className="fsb-card">
          <div className="fsb-card-title">
            <span>{copy("2. 逐阶验证计划与冻结", "2. Per-Mode Verification Plan & Freeze")}</span>
            {!planFrozen && (
              <span className="fsb-badge is-warn" data-testid="stopb-default-badge">
                {copy("误差 5% 与 MAC 0.8 为默认，未经确认", "5% & MAC 0.8 are default, unconfirmed")}
              </span>
            )}
            {planFrozen && (
              <span className="fsb-badge is-pass">
                <Lock size={11} aria-hidden="true" />
                {copy("已由工程师冻结确认", "Frozen by engineer")}
              </span>
            )}
          </div>
          <p className="fsb-muted">
            {copy(
              "请核对每阶模态的角色、容许频率误差、比较符（< 或 <=）、MAC 下限与比较符（> 或 >=）及固定配对。默认值 5% 与 0.8 仅作建议，点击冻结后才算工程师确认。",
              "Review each mode's role, frequency tolerance, comparator (< or <=), MAC minimum, comparator (> or >=), and pinned pair. Defaults (5% and 0.8) are suggestions only until you click Freeze.",
            )}
          </p>
          <div className="fsb-table-wrap">
            <table className="fsb-table" data-testid="stopb-plan-table">
              <thead>
                <tr>
                  <th>{copy("标签", "Label")}</th>
                  <th>{copy("实测 Hz", "Measured Hz")}</th>
                  <th>{copy("角色", "Role")}</th>
                  <th>{copy("误差容限 (%)", "Freq tol (%)")}</th>
                  <th>{copy("MAC 下限", "MAC min")}</th>
                  <th>{copy("固定配对（阶 / 版本）", "Pinned (mode / ver)")}</th>
                </tr>
              </thead>
              <tbody>
                {draftModes.map((pm) => {
                  const mm = status.measured?.modes.find((x) => x.label === pm.label);
                  return (
                    <tr key={pm.label} data-testid={`stopb-plan-row-${pm.label}`}>
                      <td className="fsb-mono"><strong>{pm.label}</strong></td>
                      <td className="fsb-mono">
                        {mm?.hidden ? copy("已隐藏", "Hidden") : fmtNum(mm?.frequency, 3)}
                        {!mm?.hasShape && (
                          <div className="fsb-candidates">{copy("无振型数据", "No shape")}</div>
                        )}
                      </td>
                      <td>
                        <select
                          className="fsb-select is-compact"
                          aria-label={`${pm.label} role`}
                          value={pm.role}
                          disabled={readOnly}
                          onChange={(e) => updateDraft(pm.label, { role: e.target.value as FemCalRole })}
                        >
                          <option value="required">{roleLabel("required")}</option>
                          <option value="report">{roleLabel("report")}</option>
                          <option value="holdout">{roleLabel("holdout")}</option>
                        </select>
                      </td>
                      <td>
                        <div className="fsb-row">
                          <select
                            className="fsb-select is-compact"
                            aria-label={`${pm.label} freq op`}
                            value={pm.freq_op}
                            disabled={readOnly}
                            onChange={(e) => updateDraft(pm.label, { freq_op: e.target.value as FemCalFreqOp })}
                          >
                            <option value="<=">&le;</option>
                            <option value="<">&lt;</option>
                          </select>
                          <input
                            type="number"
                            step="0.1"
                            min="0.01"
                            max="100"
                            className="fsb-input is-num"
                            aria-label={`${pm.label} freq tol`}
                            value={pm.freq_tol_pct}
                            disabled={readOnly}
                            onChange={(e) => updateDraft(pm.label, { freq_tol_pct: Number(e.target.value) })}
                          />
                        </div>
                      </td>
                      <td>
                        <div className="fsb-row">
                          <select
                            className="fsb-select is-compact"
                            aria-label={`${pm.label} mac op`}
                            value={pm.mac_op}
                            disabled={readOnly}
                            onChange={(e) => updateDraft(pm.label, { mac_op: e.target.value as FemCalMacOp })}
                          >
                            <option value=">=">&ge;</option>
                            <option value=">">&gt;</option>
                          </select>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            max="1"
                            className="fsb-input is-num"
                            aria-label={`${pm.label} mac min`}
                            value={pm.mac_min}
                            disabled={readOnly}
                            onChange={(e) => updateDraft(pm.label, { mac_min: Number(e.target.value) })}
                          />
                        </div>
                      </td>
                      <td>
                        <div className="fsb-row">
                          <input
                            type="number"
                            min="1"
                            className="fsb-input is-num"
                            placeholder={copy("阶", "Mode")}
                            aria-label={`${pm.label} pinned mode`}
                            value={pm.pinned_mode ?? ""}
                            disabled={readOnly}
                            onChange={(e) => {
                              const val = e.target.value.trim();
                              updateDraft(pm.label, { pinned_mode: val ? Number(val) : null });
                            }}
                          />
                          <input
                            type="text"
                            className="fsb-input"
                            style={{ width: 92 }}
                            placeholder={copy("版本", "Ver")}
                            aria-label={`${pm.label} pinned version`}
                            value={pm.pinned_version ?? ""}
                            disabled={readOnly}
                            onChange={(e) => updateDraft(pm.label, { pinned_version: e.target.value.trim() || null })}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="fsb-row">
            <div className="fsb-field">
              <label htmlFor={`fsb-locked-${runId}`}>{copy("锁定参数（逗号分隔）", "Locked parameters (comma-separated)")}</label>
              <input
                id={`fsb-locked-${runId}`}
                type="text"
                className="fsb-input"
                value={lockedText}
                disabled={readOnly}
                placeholder="materials.C40.nu, ..."
                onChange={(e) => setLockedText(e.target.value)}
              />
            </div>
            <div className="fsb-field">
              <label htmlFor={`fsb-reason-${runId}`}>
                {planFrozen
                  ? copy("修改原因（修改已冻结计划必填）", "Reason (required to change a frozen plan)")
                  : copy("冻结备注（选填）", "Freeze note (optional)")}
              </label>
              <input
                id={`fsb-reason-${runId}`}
                type="text"
                className="fsb-input"
                value={reason}
                disabled={readOnly}
                placeholder={copy("说明为什么冻结或修改当前目标…", "Explain why this plan is frozen or revised…")}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
          </div>

          {!readOnly && (
            <div className="fsb-row">
              <button
                type="button"
                className="fsb-btn is-primary"
                data-testid="stopb-freeze-btn"
                disabled={freezing || freezeBlocked}
                onClick={() => void handleFreeze()}
              >
                <Lock size={14} aria-hidden="true" />
                {freezing
                  ? copy("正在冻结…", "Freezing…")
                  : planFrozen
                    ? copy("冻结新版本计划（保留旧版）", "Freeze new plan version (keep history)")
                    : copy("冻结验证计划并确认参数", "Freeze verification plan")}
              </button>
            </div>
          )}
        </div>
      )}

      {/* 3. Evaluate a bound result version */}
      <div className="fsb-card">
        <div className="fsb-card-title">
          <span>{copy("3. 逐阶评价与频段覆盖", "3. Mode-by-Mode Evaluation & Band Coverage")}</span>
          {activeEval && (
            <span className={`fsb-badge is-${activeEval.overall}`} data-testid="stopb-overall-badge">
              {statusLabel(activeEval.overall)}
            </span>
          )}
        </div>
        <div className="fsb-row">
          <div className="fsb-field" style={{ flex: "0 1 260px" }}>
            <label htmlFor={`fsb-ver-${runId}`}>{copy("绑定到确切模型 SHA 的结果版本", "Result version bound to exact model SHA")}</label>
            <select
              id={`fsb-ver-${runId}`}
              className="fsb-select"
              data-testid="stopb-version-select"
              value={selectedVersion}
              disabled={!planFrozen || boundVersions.length === 0}
              onChange={(e) => setSelectedVersion(e.target.value)}
            >
              {boundVersions.length === 0 && (
                <option value="">{copy("无已绑定求解结果（未求解）", "No bound results (unsolved)")}</option>
              )}
              {boundVersions.map((v) => (
                <option key={v.version} value={v.version}>
                  {v.version} — {v.label} ({v.modelSha256 ? v.modelSha256.slice(0, 8) : "—"})
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="fsb-btn is-primary"
            data-testid="stopb-evaluate-btn"
            disabled={evaluating || !planFrozen || !selectedVersion}
            onClick={() => void handleEvaluate()}
          >
            <Play size={14} aria-hidden="true" />
            {evaluating ? copy("评价中…", "Evaluating…") : copy("对所选版本执行逐阶判定", "Evaluate selected version")}
          </button>
        </div>
        {!planFrozen && (
          <p className="fsb-muted">{copy("请先冻结验证计划，再执行逐阶判定。", "Freeze a verification plan before evaluating results.")}</p>
        )}
        {planFrozen && boundVersions.length === 0 && (
          <p className="fsb-muted">{copy("当前运行尚无绑定模型 SHA-256 的求解结果（未求解）。", "No solved result bound to a model SHA-256 is available yet (unsolved).")}</p>
        )}

        {activeEval && (
          <>
            {activeEval.coverage && (
              <p className={`fsb-banner ${activeEval.coverage.ok === true ? "is-ok" : activeEval.coverage.ok === false ? "is-warn" : "is-info"}`} data-testid="stopb-coverage">
                <span>
                  {copy("提取频段覆盖：", "Extracted band coverage: ")}
                  {fmtNum(activeEval.coverage.feMax, 3)} Hz /{" "}
                  {copy(`要求 ≥ ${activeEval.coverage.factor}× 实测最高频率 = `, `need ≥ ${activeEval.coverage.factor}× max measured = `)}
                  {fmtNum(activeEval.coverage.need, 3)} Hz —{" "}
                  <strong>
                    {activeEval.coverage.ok === true
                      ? copy("已覆盖", "Covered")
                      : activeEval.coverage.ok === false
                        ? copy("覆盖不足，建议补算更多阶", "Insufficient; extract more modes")
                        : copy("无法判断", "Unknown")}
                  </strong>
                </span>
              </p>
            )}

            <div className="fsb-table-wrap">
              <table className="fsb-table" data-testid="stopb-eval-table">
                <thead>
                  <tr>
                    <th>{copy("标签 / 角色", "Label / Role")}</th>
                    <th>{copy("实测 Hz", "Meas Hz")}</th>
                    <th>{copy("计算阶 / Hz", "Calc mode / Hz")}</th>
                    <th>{copy("带符号误差 %", "Signed err %")}</th>
                    <th>MAC</th>
                    <th>{copy("判定", "Status")}</th>
                    <th>{copy("原因与候选", "Reasons & candidates")}</th>
                  </tr>
                </thead>
                <tbody>
                  {activeEval.modes.map((m) => (
                    <tr key={m.label} data-testid={`stopb-eval-row-${m.label}`}>
                      <td>
                        <strong className="fsb-mono">{m.label}</strong>
                        <div className="fsb-candidates">{roleLabel(m.role)}</div>
                      </td>
                      <td className="fsb-mono">{m.status === "hidden" ? "—" : fmtNum(m.measured_hz, 3)}</td>
                      <td className="fsb-mono">
                        {m.status === "hidden" ? "—" : m.calc_mode ? (
                          <>
                            #{m.calc_mode} / {fmtNum(m.calc_hz, 3)}
                            <div className="fsb-candidates">{modeTypeLabel(m.calc_mode_type, en)}{m.calc_mode_type_info?.member_group ? (en ? ` (${m.calc_mode_type_info.member_group} twisting on its own)` : `（${m.calc_mode_type_info.member_group} 自身扭转）`) : ""}</div>
                          </>
                        ) : "—"}
                      </td>
                      <td className="fsb-mono">
                        {m.status === "hidden" || m.error_pct === null
                          ? "—"
                          : `${m.error_pct >= 0 ? "+" : ""}${m.error_pct.toFixed(3)}%`}
                      </td>
                      <td className="fsb-mono">
                        {m.status === "hidden" ? "—" : fmtNum(m.mac, 4)}
                      </td>
                      <td>
                        <span className={`fsb-badge is-${m.status}`}>{statusLabel(m.status)}</span>
                      </td>
                      <td>
                        {m.mac_reason && <div>{m.mac_reason}</div>}
                        {m.reasons.length > 0 && <div>{m.reasons.map((x) => x === "holdout_hidden" ? copy("留出检验：数值先隐藏，到最终检验时才揭示。", "Held out: numbers stay hidden until the final check.") : x).join("；")}</div>}
                        {m.status !== "hidden" && m.candidates.length > 0 && (
                          <div className="fsb-candidates">
                            {copy("候选：", "Candidates: ")}
                            {m.candidates.slice(0, 3).map((c) => `#${c.mode} [${modeTypeLabel(c.type, en)}] (${c.hz.toFixed(3)}Hz, MAC=${c.mac.toFixed(3)})`).join(" · ")}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {activeEval.sensor_mapping && activeEval.sensor_mapping.length > 0 && (
              <>
                <div className="fsb-card-title" style={{ marginTop: 4 }}>
                  <span>{copy("测点映射距离表", "Sensor Mapping Distances")}</span>
                  {activeEval.distance_threshold && (
                    <span className="fsb-muted">{activeEval.distance_threshold.note}</span>
                  )}
                </div>
                <div className="fsb-table-wrap">
                  <table className="fsb-table" data-testid="stopb-sensor-table">
                    <thead>
                      <tr>
                        <th>{copy("测点", "Sensor")}</th>
                        <th>{copy("方向", "Dir")}</th>
                        <th>{copy("最近节点", "Nearest node")}</th>
                        <th>{copy("距离", "Distance")}</th>
                        <th>{copy("是否参与", "Included")}</th>
                        <th>{copy("说明", "Note")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeEval.sensor_mapping.map((s) => (
                        <tr key={s.sensor}>
                          <td className="fsb-mono">{s.sensor}</td>
                          <td className="fsb-mono">{s.direction}</td>
                          <td className="fsb-mono">{s.node ? `${s.instance ?? ""}:${s.node}` : "—"}</td>
                          <td className="fsb-mono">{s.distance !== null ? `${s.distance.toFixed(4)} ${s.unit}` : "—"}</td>
                          <td>
                            <span className={`fsb-badge ${s.included ? "is-pass" : "is-warn"}`}>
                              {s.included ? copy("参与", "Included") : copy("已排除", "Excluded")}
                            </span>
                          </td>
                          <td>{s.reason ?? "—"}</td>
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

      {/* 4. Plan & evaluation history */}
      {status && (status.planHistory.length > 0 || status.evaluations.length > 0) && (
        <div className="fsb-card">
          <div className="fsb-card-title">
            <span>{copy("4. 计划与评价历史（只追加不覆盖）", "4. Plan & Evaluation History (append-only)")}</span>
          </div>
          {activeEval?.diagnosis && (
              <div className="fsb-card" style={{ marginTop: 12 }} data-testid="stopb-diagnosis-card">
                <div className="fsb-card-title">
                  <h4>{copy("首轮误差分析（只读，不修改模型）", "First-round error diagnosis (read-only)")}</h4>
                  <span className="fsb-badge is-info">{copy("只读分析", "Read-only")}</span>
                </div>
                <p className="fsb-muted" style={{ marginTop: 4 }}>
                  {en ? activeEval.diagnosis.overallBias.summaryEn : activeEval.diagnosis.overallBias.summaryZh}
                </p>
                {activeEval.diagnosis.vertVsTorsionDiffPct !== null && (
                  <p className="fsb-muted">
                    {copy("扭转与竖弯平均误差差：", "Torsion vs vertical mean error gap: ")}
                    <strong className="fsb-mono">
                      {activeEval.diagnosis.vertVsTorsionDiffPct >= 0 ? "+" : ""}
                      {activeEval.diagnosis.vertVsTorsionDiffPct.toFixed(2)}%
                    </strong>
                  </p>
                )}
                <p className="fsb-muted">
                  {copy("支座状态：", "Support status: ")}
                  {en ? activeEval.diagnosis.supportStatus.summaryEn : activeEval.diagnosis.supportStatus.summaryZh}
                </p>
                {activeEval.diagnosis.causes.length > 0 && (
                  <div className="fsb-table-wrap" style={{ marginTop: 8 }}>
                    <table className="fsb-table" data-testid="stopb-diagnosis-causes">
                      <thead>
                        <tr>
                          <th>{copy("依据强弱", "Evidence")}</th>
                          <th>{copy("可能原因", "Testable cause")}</th>
                          <th>{copy("依据与引用", "Basis & refs")}</th>
                          <th>{copy("下一步检查", "Next check")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeEval.diagnosis.causes.map((c) => (
                          <tr key={c.id}>
                            <td><span className={`fsb-badge is-${c.strength === "strong" ? "fail" : c.strength === "medium" ? "ambiguous" : "info"}`}>{strengthLabel(c.strength, en)}</span></td>
                            <td>{en ? c.titleEn : c.titleZh}</td>
                            <td>{en ? c.evidenceEn : c.evidenceZh}</td>
                            <td>{en ? c.nextCheckEn : c.nextCheckZh}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {activeEval.diagnosis.modeDetails.length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    {activeEval.diagnosis.modeDetails.map((md) => (
                      <div key={md.label} className="fsb-hist-item" style={{ flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
                        <span>
                          <strong className="fsb-mono">{md.label}</strong> ({modeTypeLabel(md.calcModeType, en)}) —{" "}
                          {md.topEnergyGroups.length > 0
                            ? copy("主要应变能部位：", "Top strain-energy regions: ") + md.topEnergyGroups.map((g) => `${g.group} (${g.sharePct}%)`).join("、")
                            : copy("应变能：没有记录", "Strain energy: no record")}
                        </span>
                        {md.ledgerSimplifications.length > 0 && (
                          <span className="fsb-candidates">
                            {copy("台账简化记录：", "Ledger simplifications: ")}
                            {md.ledgerSimplifications.map((s) => `[${s.id}] ${s.text}`).join("；")}
                          </span>
                        )}
                        {md.sensorNote && <span className="fsb-candidates">{md.sensorNote}</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="fsb-card" style={{ marginTop: 12 }} data-testid="stopb-directions-card">
              <div className="fsb-card-title">
                <h4>{copy("推荐校准方向", "Calibration directions")}</h4>
                <span className="fsb-badge is-info">{directions.length}</span>
              </div>
              {!directionsLoaded ? (
                <p className="fsb-muted">{copy("正在读取校准方向…", "Loading calibration directions…")}</p>
              ) : directions.length === 0 ? (
                <p className="fsb-muted">{copy("没有记录：当前运行尚未生成校准方向表。", "No record: no calibration directions table exists for this run yet.")}</p>
              ) : (
                <div className="fsb-table-wrap">
                  <table className="fsb-table" data-testid="stopb-directions-table">
                    <thead>
                      <tr>
                        <th>{copy("顺序", "Order")}</th>
                        <th>{copy("构件位置", "Component")}</th>
                        <th>{copy("预期影响模态", "Affected modes")}</th>
                        <th>{copy("来源分类", "Origin")}</th>
                        <th>{copy("依据", "Basis")}</th>
                        <th>{copy("试算方法", "Test method")}</th>
                        <th>{copy("预计作业数", "Est. solves")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {directions.map((row, idx) => (
                        <tr key={row.id || idx}>
                          <td className="fsb-mono">{row.first ? copy("优先", "First") : idx + 1}</td>
                          <td><strong>{row.component || row.title || "—"}</strong></td>
                          <td>{row.expects || "—"}</td>
                          <td>
                            {(row.origins ?? ["unknown"]).map((o: string) => (
                              <span key={o} className="fsb-badge is-info" style={{ marginRight: 4 }}>
                                {originBucketLabel(o, en)}
                              </span>
                            ))}
                          </td>
                          <td>{row.why || "—"}</td>
                          <td>{row.test || "—"}</td>
                          <td className="fsb-mono">{row.solves ?? copy("未记录", "No record")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

          {status.planHistory.length > 0 && (
            <div className="fsb-history" data-testid="stopb-plan-history">
              {status.planHistory.map((p) => (
                <div key={p.plan_id} className="fsb-hist-item">
                  <span>
                    <strong className="fsb-mono">{p.plan_id}</strong> (v{p.version}) — {fmtTime(p.created)}
                    {p.reason ? ` · ${p.reason}` : ""}
                  </span>
                  <span className="fsb-mono">SHA {p.plan_sha256.slice(0, 10)}</span>
                </div>
              ))}
            </div>
          )}
          {status.evaluations.length > 0 && (
            <div className="fsb-history" data-testid="stopb-eval-history">
              {status.evaluations.map((ev) => (
                <div key={ev.evaluation_id} className="fsb-hist-item">
                  <span>
                    <strong className="fsb-mono">{ev.evaluation_id}</strong> · {ev.result_version} · {ev.plan_id} · {fmtTime(ev.created)}
                  </span>
                  <button
                    type="button"
                    className="fsb-btn is-ghost"
                    onClick={() => setActiveEval(ev)}
                  >
                    {statusLabel(ev.overall)} — {copy("查看", "View")}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
