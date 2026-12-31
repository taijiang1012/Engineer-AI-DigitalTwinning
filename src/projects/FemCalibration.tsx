import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Download, RefreshCw, ShieldAlert, Upload, XCircle } from "lucide-react";
import { useLanguage } from "../design/Language";
import {
  fem,
  type FemCalParamItem,
  type FemCalParamsStatus,
  type FemCalRoundsStatus,
} from "../setup/connector";
import FemAutoCalibration, { LocalSolveButton, useLocalAbaqus } from "./FemLocalAbaqus";
import "./femCalibration.css";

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
  return Math.abs(v) >= 1000 ? v.toPrecision(6) : v.toFixed(digits);
}

function roleLabel(role: string, en: boolean): string {
  if (role === "required") return en ? "Required" : "必达";
  if (role === "report") return en ? "Report only" : "仅报告";
  if (role === "holdout") return en ? "Hold-out" : "留出检验";
  return role;
}

function evalStatusLabel(status: string, en: boolean): string {
  if (status === "pass") return en ? "Pass" : "通过";
  if (status === "fail") return en ? "Fail" : "未通过";
  if (status === "not_comparable") return en ? "Not comparable" : "不可比";
  if (status === "ambiguous") return en ? "Ambiguous" : "配对歧义";
  if (status === "hidden") return en ? "Hidden" : "已隐藏";
  return status;
}

function overallLabel(overall: string | null | undefined, en: boolean): string {
  if (!overall) return en ? "Unsolved" : "未求解";
  if (overall === "met") return en ? "Met" : "达标";
  if (overall === "not_met") return en ? "Not met" : "未达标";
  if (overall === "undetermined") return en ? "Undetermined" : "待定";
  return overall;
}

function reproModeLabel(mode: string, en: boolean): string {
  if (mode === "byte_exact") return en ? "Byte-for-byte match" : "字节完全一致";
  if (mode === "content_ignoring_comments") return en ? "Content match (comments ignored)" : "内容一致（忽略注释与空行）";
  if (mode === "mismatch") return en ? "Mismatch" : "不一致";
  return mode;
}

function infeasibleLabel(reason: string | null | undefined, en: boolean): string {
  if (!reason) return "";
  if (reason === "solve_failed") return en ? "Solve failed" : "求解失败";
  if (reason === "model_check_failed") return en ? "Reaction/weight check failed" : "支座反力检查未通过";
  if (reason === "ambiguous_pairing") return en ? "Ambiguous mode pairing" : "模态配对歧义";
  if (reason === "out_of_bounds") return en ? "Parameter out of bounds" : "参数越界";
  return reason;
}

function authInvalidReasonLabel(code: string, en: boolean): string {
  const map: Record<string, [string, string]> = {
    revoked: ["已手动撤销", "Revoked by engineer"],
    expired: ["已过截止时间", "Expired"],
    paused_or_stopped: ["运行已暂停或停止", "Run paused or stopped"],
    control_epoch_changed: ["暂停/恢复状态已变化", "Pause/resume state changed"],
    plan_changed: ["验证计划已变化", "Verification plan changed"],
    measured_changed: ["实测数据已变化", "Measured data changed"],
    model_changed: ["基准模型已变化", "Baseline model changed"],
    locked_params_changed: ["锁定参数已变化", "Locked parameters changed"],
    max_rounds_reached: ["已达授权轮数上限", "Max authorized rounds reached"],
    max_solves_reached: ["已达授权求解数上限", "Max authorized solves reached"],
    param_not_allowed: ["参数不在授权允许列表中", "Parameter is not in the authorized list"],
    param_out_of_auth_bounds: ["参数值超出授权范围", "Proposed value is outside authorized bounds"],
    stop_condition_reached: ["已触发停止条件", "Stop condition is active"],
    run_paused: ["运行已暂停或停止", "Run is paused or stopped"],
    baseline_not_evaluated: ["尚未求解并评价基准模型", "Baseline model has not been evaluated"],
    param_locked: ["参数已被验证计划锁定", "Parameter is locked by the verification plan"],
    precondition_failed: ["前置检查未通过", "Precondition check failed"],
    inactive: ["多轮授权未生效", "Multi-round authorization is inactive"],
  };
  const pair = map[code];
  return pair ? (en ? pair[1] : pair[0]) : (en ? "Conditions changed" : "授权条件已变化");
}

function stopCodeLabel(code: string, en: boolean): string {
  const map: Record<string, [string, string]> = {
    met: ["已达标", "Target met"],
    reaction_missing: ["缺少支座反力检查", "Reaction check missing"],
    budget_exhausted: ["预算已用完", "Budget exhausted"],
    no_improve: ["连续无改善", "No improvement"],
    no_new_candidate: ["无新候选", "No new candidate"],
    boundary_hit: ["触及参数边界", "Parameter boundary hit"],
    ambiguous_pairing: ["模态配对歧义", "Ambiguous pairing"],
    model_check_failed: ["模型/反力检查异常", "Model/reaction check failed"],
    solve_failed: ["求解失败", "Solve failed"],
    license_failed: ["许可失败", "License failed"],
    device_offline: ["设备离线", "Device offline"],
    manual_stop: ["人工停止", "Manual stop"],
  };
  const pair = map[code];
  return pair ? (en ? pair[1] : pair[0]) : code;
}

function stopMessageText(code: string, fallback: string, en: boolean): string {
  if (!en) return fallback;
  const enMap: Record<string, string> = {
    met: "All required modes meet frequency and MAC targets, and reaction/parameter checks are within limits.",
    reaction_missing: "All modal checks passed, but reaction/weight data is missing, so this cannot be marked as met.",
    budget_exhausted: "Reached the engineer-configured maximum rounds or solves.",
    no_improve: "Reached the engineer-configured consecutive no-improvement limit.",
    no_new_candidate: "No untried candidate proposals remain within registered parameter bounds.",
    boundary_hit: "A parameter reached its registered bound; engineer decision required.",
    ambiguous_pairing: "Multiple candidate modes are too close to pair automatically.",
    model_check_failed: "Reaction/weight deviates from 1 by more than 1% (default, unconfirmed) or a parameter is out of bounds.",
    solve_failed: "The latest round failed to solve; inspect the solve logs.",
    license_failed: "Real solve record indicates an Abaqus license failure or unavailability.",
    device_offline: "Execution device or local assistant is offline/unreachable; automatic progression halted.",
    manual_stop: "Engineer manually stopped this calibration run; all history is preserved.",
  };
  return enMap[code] ?? fallback;
}

export function keepReasonText(reason: string | null | undefined, en: boolean): string {
  if (!reason) return "";
  if (reason === "baseline_initial") return en ? "Initial baseline reference" : "初始基准参考";
  if (reason === "baseline_not_evaluated") return en ? "Baseline not evaluated yet" : "基准尚未评价";
  if (reason === "improved_over_best") return en ? "Kept as new best: improved over previous best feasible version" : "保留为最佳：相对上一最佳可行版有改善";
  if (reason === "no_improve_vs_baseline") return en ? "Not kept as best: did not improve over baseline" : "未取代最佳：相比基准模型无改善";
  if (reason === "no_improve_vs_best") return en ? "Not kept as best: did not improve over current best feasible version" : "未取代最佳：相比当前最佳可行版无改善";
  if (reason === "stale_plan") return en ? "Excluded: evaluation is outdated for the current plan/measured data" : "暂不参与比较：当前计划或实测已变化，需重新评价";
  if (reason === "unsolved") return en ? "Pending solve results" : "等待上传求解结果";
  if (reason.startsWith("infeasible:")) {
    const code = reason.slice("infeasible:".length);
    return en ? `Excluded (infeasible): ${infeasibleLabel(code, true)}` : `不计入最佳（不可行）：${infeasibleLabel(code, false)}`;
  }
  return reason;
}

function paramStatusNoteText(p: FemCalParamItem, en: boolean): string {
  if (!en) return p.statusNote;
  if (p.locked) return "Locked by the verification plan";
  if (p.kind === "known_fact") return "Known fact; cannot be calibrated (F42)";
  if (!p.registered || !p.basis) return "Basis not registered; cannot be proposed";
  return "Eligible for proposals";
}

export default function FemCalibration({
  taskName,
  connectorKey,
  runId,
  readOnly = false,
  onChanged,
  requestedBase = null,
}: {
  taskName: string;
  connectorKey: string;
  runId: string;
  readOnly?: boolean;
  onChanged?: () => void;
  /** Round chosen elsewhere on the page as the starting point of the next proposal. */
  requestedBase?: { id: string; at: number } | null;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const copy = (zh: string, enText: string) => (en ? enText : zh);

  const [paramsData, setParamsData] = useState<FemCalParamsStatus | null>(null);
  const [roundsData, setRoundsData] = useState<FemCalRoundsStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");

  // Parameter registration editor state
  const [editingParam, setEditingParam] = useState<FemCalParamItem | null>(null);
  const [regKind, setRegKind] = useState<"uncertain" | "known_fact">("uncertain");
  const [regLower, setRegLower] = useState("");
  const [regUpper, setRegUpper] = useState("");
  const [regUnit, setRegUnit] = useState("");
  const [regBasis, setRegBasis] = useState("");
  const [regPhys, setRegPhys] = useState("");
  const [regBusy, setRegBusy] = useState(false);

  // Proposal form state
  const [baseSel, setBaseSel] = useState("model");
  useEffect(() => {
    if (!requestedBase) return;
    setBaseSel(requestedBase.id);
    const field = document.getElementById("fcal-base");
    field?.scrollIntoView({ block: "center" });
    field?.focus({ preventScroll: true });
  }, [requestedBase]);
  const [propPath, setPropPath] = useState("");
  const [propNewVal, setPropNewVal] = useState("");
  const [propReason, setPropReason] = useState("");
  const [propExpected, setPropExpected] = useState("");
  const [propExpires, setPropExpires] = useState("24");
  const [propBusy, setPropBusy] = useState(false);

  // Reject reason per proposal
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [decBusy, setDecBusy] = useState<string | null>(null);

  // Budget form state
  const [maxRounds, setMaxRounds] = useState("5");
  const [maxSolves, setMaxSolves] = useState("5");
  const [maxNoImprove, setMaxNoImprove] = useState("2");
  const [budgetReason, setBudgetReason] = useState("");
  const [budgetBusy, setBudgetBusy] = useState(false);

  // F47 exhaustion gate state
  const [exhNote, setExhNote] = useState("");
  const [exhBusy, setExhBusy] = useState(false);

  // F48 bounded multi-round authorization state
  const [mraOpen, setMraOpen] = useState(false);
  const [mraParamPath, setMraParamPath] = useState("");
  const [mraLower, setMraLower] = useState("");
  const [mraUpper, setMraUpper] = useState("");
  const [mraMaxRounds, setMraMaxRounds] = useState("3");
  const [mraMaxSolves, setMraMaxSolves] = useState("3");
  const [mraExpires, setMraExpires] = useState(() => new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 16));
  const [mraReason, setMraReason] = useState("");
  const [mraBusy, setMraBusy] = useState(false);

  // Round actions
  const [roundBusy, setRoundBusy] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [p, r] = await Promise.all([
        fem.calParams(connectorKey, taskName, runId),
        fem.calRounds(connectorKey, taskName, runId),
      ]);
      setParamsData(p);
      setRoundsData(r);
      setMaxRounds(String(r.budget.max_rounds));
      setMaxSolves(String(r.budget.max_solves));
      setMaxNoImprove(String(r.budget.max_no_improve));
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("读取校准状态失败。", "Failed to load calibration state."));
    } finally {
      setLoading(false);
    }
  }, [connectorKey, taskName, runId, en]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const local = useLocalAbaqus(connectorKey, taskName, runId, () => {
    void loadAll();
    onChanged?.();
  });

  const filteredParams = useMemo(() => {
    const items = paramsData?.params ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (p) =>
        p.path.toLowerCase().includes(q) ||
        p.basis.toLowerCase().includes(q) ||
        p.statusNote.toLowerCase().includes(q),
    );
  }, [paramsData, search]);

  const eligibleParams = useMemo(
    () => (paramsData?.params ?? []).filter((p) => p.eligible),
    [paramsData],
  );

  const selectedParam = useMemo(
    () => eligibleParams.find((p) => p.path === propPath) ?? null,
    [eligibleParams, propPath],
  );

  function openRegister(p: FemCalParamItem) {
    setEditingParam(p);
    setRegKind(p.kind ?? "uncertain");
    setRegLower(p.lower !== null && p.lower !== undefined ? String(p.lower) : "");
    setRegUpper(p.upper !== null && p.upper !== undefined ? String(p.upper) : "");
    setRegUnit(p.unit || "");
    setRegBasis(p.basis || "");
    setRegPhys(p.physicalState || "");
    setError("");
    setNotice("");
  }

  async function saveRegister(event: React.FormEvent) {
    event.preventDefault();
    if (!editingParam || regBusy || readOnly) return;
    setError("");
    setNotice("");
    const lowerNum = regLower.trim() === "" ? null : Number(regLower);
    const upperNum = regUpper.trim() === "" ? null : Number(regUpper);
    if (regKind === "uncertain" && (lowerNum === null || upperNum === null || !Number.isFinite(lowerNum) || !Number.isFinite(upperNum))) {
      setError(copy("不确定参数必须填写有效的上下限数字。", "Uncertain parameters require finite lower and upper bounds."));
      return;
    }
    if (!regBasis.trim()) {
      setError(copy("必须填写参数依据，未登记依据的参数不能用于提案。", "Basis is required before a parameter can be proposed."));
      return;
    }
    setRegBusy(true);
    try {
      const res = await fem.calRegisterParam(connectorKey, {
        task: taskName,
        run: runId,
        path: editingParam.path,
        kind: regKind,
        lower: lowerNum,
        upper: upperNum,
        unit: regUnit.trim(),
        basis: regBasis.trim(),
        physical_state: regPhys.trim(),
      });
      setParamsData(res.status);
      setEditingParam(null);
      setNotice(copy(`已登记参数 ${editingParam.path}。`, `Registered parameter ${editingParam.path}.`));
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("登记参数失败。", "Failed to register parameter."));
    } finally {
      setRegBusy(false);
    }
  }

  async function submitProposal(event: React.FormEvent) {
    event.preventDefault();
    if (propBusy || readOnly || !paramsData) return;
    setError("");
    setNotice("");
    if (!selectedParam) {
      setError(copy("请选择一个已登记依据且未锁定的参数。", "Select an eligible registered parameter."));
      return;
    }
    const newVal = Number(propNewVal);
    if (!Number.isFinite(newVal)) {
      setError(copy("新值必须是有效数字。", "New value must be a finite number."));
      return;
    }
    if (!propReason.trim() || !propExpected.trim()) {
      setError(copy("请填写修改理由和预期效果。", "Provide both reason and expected effect."));
      return;
    }
    let base: { kind: "model" | "round"; id: string; model_sha256: string };
    if (baseSel === "model") {
      base = { kind: "model", id: paramsData.baseModel, model_sha256: paramsData.baseModelSha256 };
    } else {
      const rnd = (roundsData?.rounds ?? []).find((r) => r.round_id === baseSel);
      if (!rnd) {
        setError(copy("所选基准轮次不存在。", "Selected base round not found."));
        return;
      }
      base = { kind: "round", id: rnd.round_id, model_sha256: rnd.model_sha256 };
    }
    setPropBusy(true);
    try {
      await fem.calCreateProposal(connectorKey, {
        task: taskName,
        run: runId,
        base,
        changes: [{ path: selectedParam.path, new: newVal }],
        reason: propReason.trim(),
        expected_effect: propExpected.trim(),
        expires_hours: Number(propExpires) || 24,
        idempotencyKey: newIdemKey("prop"),
      });
      setPropNewVal("");
      setPropReason("");
      setPropExpected("");
      setNotice(copy("提案预览已完成并通过基准重现校验，等待工程师批准或拒绝。", "Proposal preview succeeded and passed baseline reproducibility check. Waiting for approval or rejection."));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("创建提案预览失败。", "Failed to create proposal preview."));
    } finally {
      setPropBusy(false);
    }
  }

  async function decide(proposalId: string, action: "approve" | "reject") {
    if (decBusy || readOnly) return;
    setError("");
    setNotice("");
    const reason = (rejectReasons[proposalId] ?? "").trim();
    if (action === "reject" && !reason) {
      setError(copy("拒绝提案必须填写原因。", "A reason is required to reject a proposal."));
      return;
    }
    setDecBusy(proposalId);
    try {
      const res = await fem.calDecideProposal(connectorKey, proposalId, {
        task: taskName,
        run: runId,
        action,
        reason,
        idempotencyKey: newIdemKey(action),
      });
      setNotice(
        res.duplicate
          ? copy("相同的审批请求已执行过，未重复创建新版本。", "Duplicate decision skipped; no extra round created.")
          : action === "approve"
            ? copy(`已批准并生成新轮次 ${res.roundId ?? ""}（范围：恰好这一个版本、一次求解）。`, `Approved and created round ${res.roundId ?? ""} (scope: exactly this one version, one solve).`)
            : copy("已拒绝该提案，未生成新版本。", "Proposal rejected; no new version created."),
      );
      await loadAll();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("提交决定失败。", "Failed to submit decision."));
    } finally {
      setDecBusy(null);
    }
  }

  async function saveBudget(event: React.FormEvent) {
    event.preventDefault();
    if (budgetBusy || readOnly) return;
    setError("");
    setNotice("");
    if (!budgetReason.trim()) {
      setError(copy("修改预算与停止条件时必须填写原因。", "A reason is required when updating budget and stop conditions."));
      return;
    }
    setBudgetBusy(true);
    try {
      await fem.calUpdateBudget(connectorKey, {
        task: taskName,
        run: runId,
        max_rounds: Number(maxRounds),
        max_solves: Number(maxSolves),
        max_no_improve: Number(maxNoImprove),
        reason: budgetReason.trim(),
      });
      setBudgetReason("");
      setNotice(copy("已更新预算与停止条件。", "Updated budget and stop conditions."));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("更新预算失败。", "Failed to update budget."));
    } finally {
      setBudgetBusy(false);
    }
  }

  async function reconfirmRound(roundId: string) {
    if (roundBusy || readOnly) return;
    setRoundBusy(roundId);
    setError("");
    setNotice("");
    try {
      await fem.calReconfirmRound(connectorKey, { task: taskName, run: runId, round_id: roundId });
      setNotice(copy(`已重新确认轮次 ${roundId}，现在可以下载求解包。`, `Reconfirmed round ${roundId}. You can now download the solve package.`));
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("重新确认失败。", "Failed to reconfirm round."));
    } finally {
      setRoundBusy(null);
    }
  }

  async function downloadRoundPkg(roundId: string) {
    if (roundBusy) return;
    setRoundBusy(roundId);
    setError("");
    try {
      const { blob, filename } = await fem.calRoundPackage(connectorKey, taskName, roundId, runId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("下载轮次求解包失败。", "Failed to download round solve package."));
    } finally {
      setRoundBusy(null);
    }
  }

  async function uploadRoundResult(roundId: string, file: File | null) {
    if (!file || roundBusy || readOnly) return;
    setRoundBusy(roundId);
    setError("");
    setNotice("");
    try {
      await fem.uploadResults(connectorKey, taskName, file, {
        run: runId,
        round: roundId,
        label: roundId,
        source: "CAEN manual",
      });
      setNotice(copy(`已上传并绑定轮次 ${roundId} 的求解结果，已完成评价与停止条件判断。`, `Uploaded and bound results for round ${roundId}. Evaluation and stop-condition checks updated.`));
      await loadAll();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("上传该轮结果失败（请确认结果中的模型 SHA 与该轮一致）。", "Failed to upload round results (verify model SHA matches this round)."));
    } finally {
      setRoundBusy(null);
    }
  }

  async function reevaluateRound(roundId: string, resultVersion: string) {
    if (roundBusy || readOnly) return;
    setRoundBusy(roundId);
    setError("");
    setNotice("");
    try {
      await fem.calibrationEvaluate(connectorKey, {
        task: taskName,
        run: runId,
        result_version: resultVersion,
      });
      setNotice(copy(`已按当前计划重新评价轮次 ${roundId}（结果版本 ${resultVersion}）。`, `Re-evaluated round ${roundId} (${resultVersion}) under the current plan.`));
      await loadAll();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("重新评价失败。", "Failed to re-evaluate round."));
    } finally {
      setRoundBusy(null);
    }
  }

  const paused = Boolean(roundsData?.paused);
  const stopCond = roundsData?.stopCondition?.active ? roundsData.stopCondition : null;
  const baselineInfo = roundsData?.baseline ?? null;
  const baselineEvaluated = roundsData ? Boolean(roundsData.baselineEvaluated ?? baselineInfo?.evaluated) : true;
  const approveBlocked = readOnly || paused || Boolean(stopCond) || !baselineEvaluated;

  return (
    <section className="fcal-panel" aria-labelledby="fcal-title" data-testid="fem-calibration">
      <div className="fcal-head">
        <div>
          <h4 id="fcal-title">{copy("校准提案、批准与轮次记录", "Calibration Proposals, Approvals & Rounds")}</h4>
          <p className="fcal-muted">
            {copy(
              "本机有 Abaqus 时可以自动求解；没有时，下载求解包到别的电脑运行，再上传结果 ZIP。",
              "With Abaqus on this computer rounds are solved automatically; without it, download the solve package, run it elsewhere and upload the results ZIP.",
            )}
          </p>
        </div>
        <button type="button" className="fcal-btn" onClick={() => void loadAll()} disabled={loading}>
          <RefreshCw size={13} aria-hidden="true" />
          {copy("刷新校准状态", "Refresh Calibration")}
        </button>
      </div>

      {error && <p role="alert" className="fcal-banner is-err"><XCircle size={15} aria-hidden="true" /><span>{error}</span></p>}
      {notice && <p role="status" className="fcal-banner is-ok"><Check size={15} aria-hidden="true" /><span>{notice}</span></p>}

      {paused && (
        <p role="status" className="fcal-banner is-warn">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{copy("当前运行已暂停或停止：暂停期间禁止批准新轮次和下载新求解包。恢复后之前未执行的批准将失效，需重新确认。", "Run is paused or stopped: approving new rounds and downloading new solve packages are blocked. After resuming, previously unexecuted approvals require reconfirmation.")}</span>
        </p>
      )}

      {!baselineEvaluated && roundsData && (
        <p role="status" className="fcal-banner is-warn" data-testid="fcal-baseline-missing">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{copy("先求解并评价基准模型，再批准新的校准轮次。", "Solve and evaluate the baseline model before approving new calibration rounds.")}</span>
        </p>
      )}

      {stopCond && (
        <p role="status" className="fcal-banner is-warn" data-testid="fcal-stop-condition">
          <ShieldAlert size={15} aria-hidden="true" />
          <span>
            <strong>{stopCodeLabel(stopCond.code, en)}</strong>: {stopMessageText(stopCond.code, stopCond.message, en)}{" "}
            {(en ? stopCond.nextStepEn : stopCond.nextStepZh) && (
              <em>{copy("下一步：", "Next step: ")}{en ? stopCond.nextStepEn : stopCond.nextStepZh}{" "}</em>
            )}
            {copy("达到停止条件后已禁止新批准，直到工程师填写原因修改预算。", "New approvals are blocked until an engineer updates the budget with a reason.")}
          </span>
        </p>
      )}

      {roundsData?.exhaustionGate?.blocking && (
        <div className="fcal-section" data-testid="fcal-exhaustion-gate" style={{ borderColor: "var(--sb-warn, #d97706)" }}>
          <div className="fcal-section-head">
            <h5>{copy("有依据的机制已试尽 — 需要工程师决定", "Grounded mechanisms exhausted — engineer decision required")}</h5>
            <span className="fcal-badge is-warn">{copy("阻塞", "Blocking")}</span>
          </div>
          <p className="fcal-muted">
            {copy("不会自动降低模态容差要求。请选择下一步并记录原因：", "Modal tolerances will never be lowered automatically. Choose a path and record your note:")}
          </p>
          <div className="fcal-field" style={{ marginBottom: 8 }}>
            <label htmlFor="fcal-exh-note">{copy("说明 / 推断记录", "Note / inference record")}</label>
            <input
              id="fcal-exh-note"
              type="text"
              className="fcal-input"
              value={exhNote}
              onChange={(e) => setExhNote(e.target.value)}
              placeholder={copy("若选择记录推断后继续，必须填写推断依据", "Required when continuing with an explicit inference")}
              disabled={readOnly || exhBusy}
            />
          </div>
          <div className="fcal-row" style={{ gap: 8, flexWrap: "wrap" }}>
            {([
              ["add_info", "补资料", "Add more data"],
              ["record_inference_continue", "记录推断后继续", "Record inference & continue"],
              ["proceed_stop_c", "按当前结果进入停点 C", "Proceed to Stop C"],
            ] as const).map(([choiceKey, zhLabel, enLabel]) => (
              <button
                key={choiceKey}
                type="button"
                className="fcal-btn"
                data-testid={`fcal-exh-${choiceKey}`}
                disabled={readOnly || exhBusy}
                onClick={async () => {
                  if (choiceKey === "record_inference_continue" && !exhNote.trim()) {
                    setError(copy("选择“记录推断后继续”时必须填写推断说明。", "Please provide an inference note before continuing."));
                    return;
                  }
                  setExhBusy(true);
                  setError("");
                  try {
                    const res = await fem.calExhaustionDecision(connectorKey, {
                      task: taskName,
                      run: runId,
                      choice: choiceKey,
                      note: exhNote.trim(),
                      plan_sha256: roundsData?.planSha256 ?? null,
                      model_sha256: roundsData?.modelSha256 ?? roundsData?.baseline?.modelSha256 ?? null,
                      requestId: newIdemKey("cal"),
                    });
                    setRoundsData(res.status);
                    setExhNote("");
                    setNotice(copy("已将决定写入记录（未降低任何要求）。", "Decision recorded (no tolerances were lowered)."));
                    onChanged?.();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : copy("保存决定失败。", "Failed to record decision."));
                  } finally {
                    setExhBusy(false);
                  }
                }}
              >
                {copy(zhLabel, enLabel)}
              </button>
            ))}
          </div>
        </div>
      )}

      {roundsData && (
        <FemAutoCalibration connectorKey={connectorKey} taskName={taskName} runId={runId} local={local} params={paramsData?.params ?? []}
          rounds={roundsData} readOnly={readOnly} onChanged={() => void loadAll()} />
      )}

      {roundsData && (
        <div className="fcal-section" data-testid="fcal-auth-card">
          <div className="fcal-section-head">
            <h5>{copy("授权模式", "Authorization mode")}</h5>
            <span className={`fcal-badge ${roundsData.multiRoundAuth?.active ? "is-ok" : "is-info"}`}>
              {roundsData.multiRoundAuth?.active
                ? copy("有界多轮授权生效中", "Bounded multi-round active")
                : copy("逐轮批准（默认）", "Per-round approval (default)")}
            </span>
          </div>
          {roundsData.multiRoundAuth?.active && roundsData.multiRoundAuth.auth ? (
            <div className="fcal-muted" style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
              <span>{copy("已用轮数", "Rounds")}: <strong>{roundsData.multiRoundAuth.auth.used_rounds ?? 0}/{roundsData.multiRoundAuth.auth.max_rounds}</strong></span>
              <span>{copy("已用求解", "Solves")}: <strong>{roundsData.multiRoundAuth.auth.used_solves ?? 0}/{roundsData.multiRoundAuth.auth.max_solves}</strong></span>
              <span>{copy("截止时间", "Expires")}: <code>{roundsData.multiRoundAuth.auth.expires_at}</code></span>
              <span>{copy("参数范围", "Params")}: {(roundsData.multiRoundAuth.auth.allowed_params ?? []).map((p) => `${p.path} [${p.lower}, ${p.upper}]`).join(", ")}</span>
              <button
                type="button"
                className="fcal-btn"
                disabled={readOnly || mraBusy}
                onClick={async () => {
                  setMraBusy(true);
                  setError("");
                  try {
                    const res = await fem.calMultiRoundAuth(connectorKey, {
                      task: taskName,
                      run: runId,
                      action: "revoke",
                      reason: copy("工程师手动撤销多轮授权", "Engineer revoked multi-round authorization"),
                      requestId: newIdemKey("cal"),
                    });
                    setRoundsData(res.status);
                    setNotice(copy("已撤销多轮授权，恢复为逐轮批准。", "Revoked multi-round authorization; back to per-round approval."));
                    onChanged?.();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : copy("撤销授权失败。", "Failed to revoke authorization."));
                  } finally {
                    setMraBusy(false);
                  }
                }}
              >
                {copy("撤销多轮授权", "Revoke authorization")}
              </button>
            </div>
          ) : (
            <>
              {(roundsData.multiRoundAuth?.invalidReasons?.length ?? 0) > 0 && (
                <p className="fcal-muted">
                  {copy("上次多轮授权已失效，原因：", "Previous multi-round authorization invalidated: ")}
                  {(roundsData.multiRoundAuth?.invalidReasons ?? []).map((r) => authInvalidReasonLabel(r, en)).join("、")}
                </p>
              )}
              <button type="button" className="fcal-btn" onClick={() => setMraOpen((v) => !v)} disabled={readOnly}>
                {mraOpen ? copy("收起多轮授权设置", "Hide multi-round form") : copy("授予有界多轮授权", "Grant bounded multi-round auth")}
              </button>
              {mraOpen && (
                <div className="fcal-grid-3" style={{ marginTop: 8 }}>
                  <div className="fcal-field">
                    <label htmlFor="fcal-mra-param">{copy("允许的参数", "Allowed parameter")}</label>
                    <input id="fcal-mra-param" className="fcal-input" value={mraParamPath} onChange={(e) => setMraParamPath(e.target.value)} placeholder="e.g. materials.deck.E" />
                  </div>
                  <div className="fcal-field">
                    <label htmlFor="fcal-mra-lo">{copy("下限", "Lower bound")}</label>
                    <input id="fcal-mra-lo" type="number" step="any" className="fcal-input" value={mraLower} onChange={(e) => setMraLower(e.target.value)} />
                  </div>
                  <div className="fcal-field">
                    <label htmlFor="fcal-mra-hi">{copy("上限", "Upper bound")}</label>
                    <input id="fcal-mra-hi" type="number" step="any" className="fcal-input" value={mraUpper} onChange={(e) => setMraUpper(e.target.value)} />
                  </div>
                  <div className="fcal-field">
                    <label htmlFor="fcal-mra-rounds">{copy("最多轮数", "Max rounds")}</label>
                    <input id="fcal-mra-rounds" type="number" min={1} max={50} className="fcal-input" value={mraMaxRounds} onChange={(e) => setMraMaxRounds(e.target.value)} />
                  </div>
                  <div className="fcal-field">
                    <label htmlFor="fcal-mra-solves">{copy("最多求解数", "Max solves")}</label>
                    <input id="fcal-mra-solves" type="number" min={1} max={200} className="fcal-input" value={mraMaxSolves} onChange={(e) => setMraMaxSolves(e.target.value)} />
                  </div>
                  <div className="fcal-field">
                    <label htmlFor="fcal-mra-exp">{copy("截止时间", "Expires at")}</label>
                    <input id="fcal-mra-exp" type="datetime-local" className="fcal-input" value={mraExpires} onChange={(e) => setMraExpires(e.target.value)} />
                  </div>
                  <div className="fcal-field" style={{ gridColumn: "1 / -1" }}>
                    <label htmlFor="fcal-mra-reason">{copy("授权原因（计划、实测、模型、锁定项变化或暂停即失效）", "Reason (auto-invalidated on plan/measured/model/lock change or pause)")}</label>
                    <input id="fcal-mra-reason" className="fcal-input" value={mraReason} onChange={(e) => setMraReason(e.target.value)} />
                  </div>
                  <div style={{ gridColumn: "1 / -1" }}>
                    <button
                      type="button"
                      className="fcal-btn is-primary"
                      disabled={mraBusy || readOnly}
                      onClick={async () => {
                        const lo = Number(mraLower);
                        const hi = Number(mraUpper);
                        const mr = Number(mraMaxRounds);
                        const ms = Number(mraMaxSolves);
                        if (!mraParamPath.trim() || !Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo || !mraReason.trim()) {
                          setError(copy("请完整填写参数路径、有效上下限和授权原因。", "Fill in parameter path, valid lower < upper bounds, and reason."));
                          return;
                        }
                        const expIso = new Date(mraExpires).toISOString();
                        setMraBusy(true);
                        setError("");
                        try {
                          const res = await fem.calMultiRoundAuth(connectorKey, {
                            task: taskName,
                            run: runId,
                            action: "grant",
                            allowed_params: [{ path: mraParamPath.trim(), lower: lo, upper: hi }],
                            max_rounds: mr,
                            max_solves: ms,
                            expires_at: expIso,
                            reason: mraReason.trim(),
                            requestId: newIdemKey("cal"),
                          });
                          setRoundsData(res.status);
                          setMraOpen(false);
                          setMraReason("");
                          setNotice(copy("已授予有界多轮授权，授权内仍会逐轮保留提案与批准来源记录。", "Bounded multi-round authorization granted; per-round provenance will still be logged."));
                          onChanged?.();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : copy("授予多轮授权失败。", "Failed to grant authorization."));
                        } finally {
                          setMraBusy(false);
                        }
                      }}
                    >
                      {copy("确认授予有界多轮授权", "Confirm bounded authorization")}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {roundsData && (
        <div className="fcal-meta">
          <span>{copy("当前计划", "Plan")}: <code>{roundsData.planId ?? copy("未冻结", "Not frozen")}</code></span>
          <span>{copy("轮数", "Rounds")}: <strong>{roundsData.roundCount}</strong> / {roundsData.budget.max_rounds}</span>
          <span>{copy("求解数", "Solves")}: <strong>{roundsData.solveCount}</strong> / {roundsData.budget.max_solves}</span>
          <span>{copy("连续无改善", "No-improve streak")}: <strong>{roundsData.noImproveStreak}</strong> / {roundsData.budget.max_no_improve}</span>
          <span>{copy("最佳可行版", "Best feasible")}: <code>{roundsData.bestFeasibleId === "baseline" ? copy("基准模型", "Baseline") : (roundsData.bestFeasibleId ?? "—")}</code></span>
          <span>{copy("最后试算版", "Last trial")}: <code>{roundsData.lastTrialId ?? "—"}</code></span>
          <span>{copy(`支座反力/重量默认容许偏离: ±${(roundsData.rfToleranceDefault * 100).toFixed(0)}%（${roundsData.rfToleranceNote}）`, `Default reaction/weight tolerance: ±${(roundsData.rfToleranceDefault * 100).toFixed(0)}% (default, unconfirmed)`)}</span>
        </div>
      )}

      {/* Budget Form */}
      <form className="fcal-section" onSubmit={(e) => void saveBudget(e)}>
        <div className="fcal-section-head">
          <h5>{copy("预算与停止条件", "Budget & Stop Conditions")}</h5>
          {roundsData?.budget.is_default && (
            <span className="fcal-badge is-warn">{copy("默认，未经工程师确认", "Default, unconfirmed")}</span>
          )}
        </div>
        <div className="fcal-grid-3">
          <div className="fcal-field">
            <label htmlFor="fcal-max-rounds">{copy("最多轮数", "Max rounds")}</label>
            <input id="fcal-max-rounds" type="number" min={1} max={200} className="fcal-input" value={maxRounds} onChange={(e) => setMaxRounds(e.target.value)} disabled={readOnly} />
          </div>
          <div className="fcal-field">
            <label htmlFor="fcal-max-solves">{copy("最多求解数", "Max solves")}</label>
            <input id="fcal-max-solves" type="number" min={1} max={500} className="fcal-input" value={maxSolves} onChange={(e) => setMaxSolves(e.target.value)} disabled={readOnly} />
          </div>
          <div className="fcal-field">
            <label htmlFor="fcal-max-no-improve">{copy("连续无改善轮数", "Max no-improve rounds")}</label>
            <input id="fcal-max-no-improve" type="number" min={1} max={50} className="fcal-input" value={maxNoImprove} onChange={(e) => setMaxNoImprove(e.target.value)} disabled={readOnly} />
          </div>
        </div>
        <div className="fcal-actions">
          <input
            type="text"
            className="fcal-input"
            style={{ flex: "1 1 220px" }}
            value={budgetReason}
            onChange={(e) => setBudgetReason(e.target.value)}
            placeholder={copy("填写修改预算与停止条件的原因…", "Reason for updating budget and stop conditions…")}
            disabled={readOnly}
          />
          <button type="submit" className="fcal-btn" disabled={readOnly || budgetBusy}>
            {budgetBusy ? copy("正在保存…", "Saving…") : copy("保存预算与停止条件", "Save Budget & Stop Conditions")}
          </button>
        </div>
      </form>

      {/* Parameter Registry Table */}
      <div className="fcal-section">
        <div className="fcal-section-head">
          <h5>{copy("参数登记表（基准 params.json 数值叶子）", "Parameter Registry (baseline params.json numeric leaves)")}</h5>
          <input
            type="search"
            className="fcal-input"
            style={{ maxWidth: 260 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={copy("搜索参数路径或依据…", "Search path or basis…")}
          />
        </div>
        {!paramsData ? (
          <p className="fcal-muted">{loading ? copy("正在加载参数…", "Loading parameters…") : copy("暂无参数数据。", "No parameter data available.")}</p>
        ) : filteredParams.length === 0 ? (
          <p className="fcal-muted">{copy("没有匹配的参数。", "No matching parameters.")}</p>
        ) : (
          <div className="fcal-table-wrap">
            <table className="fcal-table">
              <thead>
                <tr>
                  <th>{copy("路径", "Path")}</th>
                  <th>{copy("当前值", "Current")}</th>
                  <th>{copy("类型", "Kind")}</th>
                  <th>{copy("范围 [下限, 上限]", "Bounds [lo, hi]")}</th>
                  <th>{copy("单位", "Unit")}</th>
                  <th>{copy("依据 / 状态", "Basis / Status")}</th>
                  <th>{copy("操作", "Action")}</th>
                </tr>
              </thead>
              <tbody>
                {filteredParams.map((p) => (
                  <tr key={p.path}>
                    <td><code>{p.path}</code></td>
                    <td>{fmtNum(p.currentValue, 4)}</td>
                    <td>
                      {p.locked ? (
                        <span className="fcal-badge is-err">{copy("已锁定", "Locked")}</span>
                      ) : p.kind === "known_fact" ? (
                        <span className="fcal-badge is-warn">{copy("已知事实", "Known fact")}</span>
                      ) : p.kind === "uncertain" ? (
                        <span className="fcal-badge is-ok">{copy("不确定量", "Uncertain")}</span>
                      ) : (
                        <span className="fcal-badge is-info">{copy("未登记", "Unregistered")}</span>
                      )}
                    </td>
                    <td>{p.lower !== null && p.upper !== null ? `[${fmtNum(p.lower, 3)}, ${fmtNum(p.upper, 3)}]` : "—"}</td>
                    <td>{p.unit || "—"}</td>
                    <td>
                      <div>{p.basis || paramStatusNoteText(p, en)}</div>
                      {!p.eligible && p.basis && <small className="fcal-muted">{paramStatusNoteText(p, en)}</small>}
                    </td>
                    <td>
                      <button type="button" className="fcal-btn" disabled={readOnly} onClick={() => openRegister(p)}>
                        {p.registered ? copy("编辑登记", "Edit") : copy("登记依据", "Register")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {editingParam && (
          <form className="fcal-card" onSubmit={(e) => void saveRegister(e)}>
            <div className="fcal-section-head">
              <strong>{copy(`登记参数：${editingParam.path}`, `Register: ${editingParam.path}`)}</strong>
              <button type="button" className="fcal-btn" onClick={() => setEditingParam(null)}>{copy("取消", "Cancel")}</button>
            </div>
            <div className="fcal-grid-3">
              <div className="fcal-field">
                <label htmlFor="fcal-reg-kind">{copy("参数性质", "Kind")}</label>
                <select id="fcal-reg-kind" className="fcal-select" value={regKind} onChange={(e) => setRegKind(e.target.value as "uncertain" | "known_fact")}>
                  <option value="uncertain">{copy("不确定量（可校准）", "Uncertain (calibratable)")}</option>
                  <option value="known_fact">{copy("已知事实（禁止校准，F42）", "Known fact (locked from calibration, F42)")}</option>
                </select>
              </div>
              <div className="fcal-field">
                <label htmlFor="fcal-reg-lower">{copy("下限", "Lower bound")}</label>
                <input id="fcal-reg-lower" type="number" step="any" className="fcal-input" value={regLower} onChange={(e) => setRegLower(e.target.value)} />
              </div>
              <div className="fcal-field">
                <label htmlFor="fcal-reg-upper">{copy("上限", "Upper bound")}</label>
                <input id="fcal-reg-upper" type="number" step="any" className="fcal-input" value={regUpper} onChange={(e) => setRegUpper(e.target.value)} />
              </div>
            </div>
            <div className="fcal-grid-2">
              <div className="fcal-field">
                <label htmlFor="fcal-reg-unit">{copy("单位", "Unit")}</label>
                <input id="fcal-reg-unit" type="text" className="fcal-input" value={regUnit} onChange={(e) => setRegUnit(e.target.value)} placeholder="Pa, kg, m..." />
              </div>
              <div className="fcal-field">
                <label htmlFor="fcal-reg-phys">{copy("代表的物理状态", "Physical state represented")}</label>
                <input id="fcal-reg-phys" type="text" className="fcal-input" value={regPhys} onChange={(e) => setRegPhys(e.target.value)} placeholder={copy("例如：开裂混凝土等效刚度", "e.g. effective cracked stiffness")} />
              </div>
            </div>
            <div className="fcal-field">
              <label htmlFor="fcal-reg-basis">{copy("依据（必填）", "Basis (required)")}</label>
              <textarea id="fcal-reg-basis" className="fcal-textarea" value={regBasis} onChange={(e) => setRegBasis(e.target.value)} placeholder={copy("填写规范条文、试验报告或图纸依据…", "Code clause, test report, or drawing basis…")} />
            </div>
            <div className="fcal-actions">
              <button type="submit" className="fcal-btn is-primary" disabled={regBusy}>
                {regBusy ? copy("正在保存登记…", "Saving…") : copy("保存参数登记", "Save Parameter Registration")}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Proposal Form */}
      <form className="fcal-section" onSubmit={(e) => void submitProposal(e)}>
        <div className="fcal-section-head">
          <h5>{copy("新建校准提案并预览 .inp 差异", "Create Calibration Proposal & Preview .inp Diff")}</h5>
        </div>
        {!roundsData?.planId && (
          <p className="fcal-banner is-warn">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{copy("尚未冻结验证计划，不能创建校准提案。请先在停点 B 冻结计划。", "No frozen verification plan yet. Freeze a plan at Stop B before creating proposals.")}</span>
          </p>
        )}
        <div className="fcal-grid-3">
          <div className="fcal-field">
            <label htmlFor="fcal-base">{copy("基准版本", "Base version")}</label>
            <select id="fcal-base" className="fcal-select" value={baseSel} onChange={(e) => setBaseSel(e.target.value)} disabled={readOnly}>
              <option value="model">{copy(`基准模型 ${paramsData?.baseModel ?? "initial.inp"}`, `Baseline ${paramsData?.baseModel ?? "initial.inp"}`)}</option>
              {(roundsData?.rounds ?? []).map((r) => (
                <option key={r.round_id} value={r.round_id}>{r.round_id} ({r.model_file})</option>
              ))}
            </select>
            <small className="fcal-muted" data-testid="fcal-local-edit-note">{copy("局部修改版本不能作为校准起点。", "A local edit version cannot be used as the calibration base.")}</small>
          </div>
          <div className="fcal-field">
            <label htmlFor="fcal-prop-path">{copy("参数（仅限已登记且未锁定）", "Parameter (registered & unlocked)")}</label>
            <select id="fcal-prop-path" className="fcal-select" value={propPath} onChange={(e) => setPropPath(e.target.value)} disabled={readOnly}>
              <option value="">{copy("请选择参数…", "Select parameter…")}</option>
              {eligibleParams.map((p) => (
                <option key={p.path} value={p.path}>{p.path} ({fmtNum(p.currentValue, 4)}, [{fmtNum(p.lower, 3)}, {fmtNum(p.upper, 3)}])</option>
              ))}
            </select>
          </div>
          <div className="fcal-field">
            <label htmlFor="fcal-prop-new">
              {copy("新值", "New value")}
              {selectedParam ? ` (${fmtNum(selectedParam.currentValue, 4)} → ?)` : ""}
            </label>
            <input id="fcal-prop-new" type="number" step="any" className="fcal-input" value={propNewVal} onChange={(e) => setPropNewVal(e.target.value)} disabled={readOnly || !selectedParam} />
          </div>
        </div>
        <div className="fcal-grid-2">
          <div className="fcal-field">
            <label htmlFor="fcal-prop-reason">{copy("修改理由", "Reason")}</label>
            <textarea id="fcal-prop-reason" className="fcal-textarea" value={propReason} onChange={(e) => setPropReason(e.target.value)} placeholder={copy("说明为什么调整该参数…", "Explain why this parameter should change…")} disabled={readOnly} />
          </div>
          <div className="fcal-field">
            <label htmlFor="fcal-prop-expected">{copy("预期效果", "Expected effect")}</label>
            <textarea id="fcal-prop-expected" className="fcal-textarea" value={propExpected} onChange={(e) => setPropExpected(e.target.value)} placeholder={copy("预期对各阶频率和 MAC 的影响…", "Expected effect on modal frequencies and MAC…")} disabled={readOnly} />
          </div>
        </div>
        <div className="fcal-actions">
          <label className="fcal-muted" htmlFor="fcal-prop-exp">{copy("有效期（小时）", "Expires (hours)")}</label>
          <input id="fcal-prop-exp" type="number" min={1} max={720} className="fcal-input" style={{ width: 90 }} value={propExpires} onChange={(e) => setPropExpires(e.target.value)} disabled={readOnly} />
          <button type="submit" className="fcal-btn is-primary" disabled={readOnly || propBusy || !roundsData?.planId || eligibleParams.length === 0}>
            {propBusy ? copy("正在运行建模脚本预览…", "Running build script preview…") : copy("运行预览并创建提案", "Run Preview & Create Proposal")}
          </button>
        </div>
      </form>

      {/* Proposals List */}
      <div className="fcal-section">
        <div className="fcal-section-head">
          <h5>{copy("提案列表与差异预览", "Proposals & Preview Diffs")}</h5>
        </div>
        {(roundsData?.proposals ?? []).length === 0 ? (
          <p className="fcal-muted">{copy("暂无校准提案。", "No calibration proposals yet.")}</p>
        ) : (
          roundsData?.proposals.map((prop) => (
            <div key={prop.proposal_id} className="fcal-card" data-testid={`proposal-${prop.proposal_id}`}>
              <div className="fcal-section-head">
                <div>
                  <code>{prop.proposal_id}</code>{" "}
                  <span className={`fcal-badge ${prop.status === "approved" ? "is-ok" : prop.status === "rejected" ? "is-err" : "is-info"}`}>
                    {prop.status === "approved" ? copy("已批准", "Approved") : prop.status === "rejected" ? copy("已拒绝", "Rejected") : copy("待审批", "Pending")}
                  </span>
                </div>
                <span className="fcal-muted">{copy("有效期至", "Expires")}: {prop.expires_at.slice(0, 19).replace("T", " ")}Z</span>
              </div>
              <div className="fcal-meta">
                <span>{copy("基准", "Base")}: <code>{prop.base.kind}:{prop.base.id}</code></span>
                <span>{copy("脚本", "Script")}: <code>{prop.build_script}</code> ({reproModeLabel(prop.repro_mode, en)})</span>
                <span>{copy("范围", "Scope")}: {copy("恰好这一个版本、一次求解", "Exactly 1 version, 1 solve")}</span>
              </div>
              <div className="fcal-diff">
                {prop.changes.map((ch) => (
                  <div key={ch.path}>{ch.path}: {fmtNum(ch.old, 4)} → {fmtNum(ch.new, 4)} {ch.unit ?? ""} [{fmtNum(ch.lower, 3)}, {fmtNum(ch.upper, 3)}]</div>
                ))}
                {prop.inp_diff?.values?.map((v) => (
                  <div key={v.name}>INP {v.name}: {v.before} → {v.after}</div>
                ))}
                {prop.inp_diff && prop.inp_diff.elements.delta !== 0 && (
                  <div>INP elements: {prop.inp_diff.elements.before} → {prop.inp_diff.elements.after}</div>
                )}
              </div>
              <p className="fcal-muted"><strong>{copy("理由", "Reason")}:</strong> {prop.reason}</p>
              <p className="fcal-muted"><strong>{copy("预期", "Expected")}:</strong> {prop.expected_effect}</p>
              {prop.decision?.by === "multi_round_auth" && (
                <p className="fcal-muted" data-testid={`proposal-auto-approved-${prop.proposal_id}`}>
                  {copy("批准来源：有界多轮授权自动批准", "Approved by: bounded multi-round authorization")}
                  {prop.decision.auth_id ? ` (${prop.decision.auth_id})` : ""}
                </p>
              )}
              {prop.status === "pending" && prop.auto_approval && !prop.auto_approval.approved && (prop.auto_approval.reasons?.length ?? 0) > 0 && (
                <p className="fcal-banner is-warn" data-testid={`proposal-auto-skip-${prop.proposal_id}`} style={{ margin: "6px 0" }}>
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>
                    {copy("未自动批准，保持待审批，原因：", "Left pending (not auto-approved): ")}
                    {(prop.auto_approval.reasons ?? []).map((r) => authInvalidReasonLabel(r, en)).join("、")}
                  </span>
                </p>
              )}
              {prop.status === "pending" && (
                <div className="fcal-actions">
                  <button
                    type="button"
                    className="fcal-btn is-primary"
                    disabled={approveBlocked || decBusy === prop.proposal_id}
                    title={
                      paused
                        ? copy("运行暂停中，不能批准", "Paused — cannot approve")
                        : !baselineEvaluated
                          ? copy("先求解并评价基准模型", "Solve and evaluate the baseline model first")
                          : stopCond
                            ? copy("已触发停止条件，请先更新预算", "Stop condition active — update budget first")
                            : undefined
                    }
                    onClick={() => void decide(prop.proposal_id, "approve")}
                  >
                    <Check size={13} aria-hidden="true" />
                    {copy("批准此版本（1 次求解）", "Approve This Version (1 Solve)")}
                  </button>
                  <input
                    type="text"
                    className="fcal-input"
                    style={{ flex: "1 1 180px" }}
                    value={rejectReasons[prop.proposal_id] ?? ""}
                    onChange={(e) => setRejectReasons((prev) => ({ ...prev, [prop.proposal_id]: e.target.value }))}
                    placeholder={copy("拒绝原因（拒绝时必填）…", "Rejection reason (required to reject)…")}
                    disabled={readOnly}
                  />
                  <button
                    type="button"
                    className="fcal-btn is-danger"
                    disabled={readOnly || decBusy === prop.proposal_id}
                    onClick={() => void decide(prop.proposal_id, "reject")}
                  >
                    <XCircle size={13} aria-hidden="true" />
                    {copy("拒绝提案", "Reject")}
                  </button>
                </div>
              )}
              {prop.decision && (
                <p className="fcal-muted">
                  {copy("决定", "Decision")}: {prop.decision.action === "approve" ? copy("批准", "Approved") : copy("拒绝", "Rejected")}
                  {prop.decision.round_id ? ` → ${prop.decision.round_id}` : ""}
                  {prop.decision.reason ? ` (${prop.decision.reason})` : ""}
                </p>
              )}
            </div>
          ))
        )}
      </div>

      {/* Rounds Timeline */}
      <div className="fcal-section">
        <div className="fcal-section-head">
          <h5>{copy("轮次时间线", "Rounds Timeline")}</h5>
        </div>
        {baselineInfo && (
          <div className={`fcal-card ${baselineInfo.isBest ? "is-best" : ""}`} data-testid="round-baseline">
            <div className="fcal-section-head">
              <div className="fcal-actions">
                <strong>{copy("基准模型", "Baseline Model")}</strong>
                <span className={`fcal-badge ${baselineInfo.evaluated ? "is-ok" : "is-warn"}`}>
                  {baselineInfo.evaluated ? copy("已评价", "Evaluated") : copy("未评价", "Not evaluated")}
                </span>
                {baselineInfo.isBest && <span className="fcal-badge is-ok">{copy("最佳可行版", "Best feasible")}</span>}
              </div>
            </div>
            <div className="fcal-meta">
              <span>{copy("模型", "Model")}: <code>{baselineInfo.modelFile ?? "—"}</code></span>
              <span>{copy("模型 SHA", "Model SHA")}: <code>{baselineInfo.modelSha256 ? baselineInfo.modelSha256.slice(0, 12) : "—"}</code></span>
              <span>{copy("反力/重量", "RFz/W")}: <code>{baselineInfo.rf_z_over_weight !== null && baselineInfo.rf_z_over_weight !== undefined ? baselineInfo.rf_z_over_weight.toFixed(4) : "—"}</code></span>
              <span>{copy("最大误差", "Max |err|")}: <strong>{baselineInfo.evaluation?.summary?.max_abs_error_pct !== null && baselineInfo.evaluation?.summary?.max_abs_error_pct !== undefined ? `${fmtNum(baselineInfo.evaluation.summary.max_abs_error_pct, 2)}%` : "—"}</strong></span>
              <span>{copy("评价", "Eval")}: <strong>{baselineInfo.evaluated ? overallLabel(baselineInfo.evaluation?.overall, en) : copy("未评价", "Not evaluated")}</strong></span>
            </div>
            {baselineInfo.keepReason && (
              <p className="fcal-muted"><strong>{copy("说明", "Note")}:</strong> {keepReasonText(baselineInfo.keepReason, en)}</p>
            )}
            {baselineInfo.evaluation && baselineInfo.evaluation.modes.length > 0 && (
              <div className="fcal-table-wrap">
                <table className="fcal-table">
                  <thead>
                    <tr>
                      <th>{copy("模态", "Mode")}</th>
                      <th>{copy("角色", "Role")}</th>
                      <th>{copy("实测 Hz", "Measured Hz")}</th>
                      <th>{copy("计算 Hz", "Calc Hz")}</th>
                      <th>{copy("误差 %", "Error %")}</th>
                      <th>MAC</th>
                      <th>{copy("状态", "Status")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {baselineInfo.evaluation.modes.map((m) => (
                      <tr key={m.label}>
                        <td><code>{m.label}</code></td>
                        <td>{roleLabel(m.role, en)}</td>
                        <td>{fmtNum(m.measured_hz, 3)}</td>
                        <td>{fmtNum(m.calc_hz, 3)}</td>
                        <td>{fmtNum(m.error_pct, 2)}</td>
                        <td>{fmtNum(m.mac, 3)}</td>
                        <td>{evalStatusLabel(m.status, en)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
        {(roundsData?.rounds ?? []).length === 0 ? (
          <p className="fcal-muted">{copy("尚无已批准的校准轮次。", "No approved calibration rounds yet.")}</p>
        ) : (
          roundsData?.rounds.map((rnd) => {
            const isBest = roundsData.bestFeasibleId === rnd.round_id;
            const isLast = roundsData.lastTrialId === rnd.round_id;
            const displayEval = rnd.evaluation ?? rnd.staleEvaluation ?? null;
            return (
              <div
                key={rnd.round_id}
                className={`fcal-card ${isBest ? "is-best" : ""} ${rnd.invalidatedByPause ? "is-invalid" : ""}`}
                data-testid={`round-${rnd.round_id}`}
              >
                <div className="fcal-section-head">
                  <div className="fcal-actions">
                    <strong>{rnd.round_id}</strong>
                    <span className="fcal-badge is-info">{rnd.solve_status === "solved" ? copy("已求解", "Solved") : rnd.solve_status === "failed" ? copy("求解失败", "Solve failed") : copy("未求解", "Unsolved")}</span>
                    {isBest && <span className="fcal-badge is-ok">{copy("最佳可行版", "Best feasible")}</span>}
                    {isLast && <span className="fcal-badge is-info">{copy("最后试算版", "Last trial")}</span>}
                    {rnd.evaluationStale && <span className="fcal-badge is-warn">{copy("评价已过期", "Evaluation outdated")}</span>}
                    {rnd.feasible === false && <span className="fcal-badge is-err">{copy(`不可行：${infeasibleLabel(rnd.infeasibleReason, false)}`, `Infeasible: ${infeasibleLabel(rnd.infeasibleReason, true)}`)}</span>}
                    {rnd.invalidatedByPause && <span className="fcal-badge is-warn">{copy("暂停恢复后需重新确认", "Reconfirm after pause/resume")}</span>}
                  </div>
                  <div className="fcal-actions">
                    {rnd.evaluationStale && rnd.result_version && !readOnly && (
                      <button
                        type="button"
                        className="fcal-btn is-primary"
                        disabled={roundBusy === rnd.round_id}
                        onClick={() => void reevaluateRound(rnd.round_id, rnd.result_version!)}
                      >
                        <RefreshCw size={13} aria-hidden="true" />
                        {copy("按当前计划重新评价", "Re-evaluate under current plan")}
                      </button>
                    )}
                    {rnd.invalidatedByPause && !readOnly && (
                      <button type="button" className="fcal-btn" disabled={paused || roundBusy === rnd.round_id} onClick={() => void reconfirmRound(rnd.round_id)}>
                        {copy("重新确认批准", "Reconfirm Approval")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="fcal-btn"
                      disabled={paused || Boolean(rnd.invalidatedByPause) || roundBusy === rnd.round_id}
                      onClick={() => void downloadRoundPkg(rnd.round_id)}
                    >
                      <Download size={13} aria-hidden="true" />
                      {copy("下载该轮求解包", "Download Round Package")}
                    </button>
                    {!rnd.result_version && <LocalSolveButton local={local} kind="round" id={rnd.round_id} disabled={readOnly || Boolean(rnd.invalidatedByPause)} />}
                    <label className={`fcal-btn fcal-upload-label ${readOnly || roundBusy === rnd.round_id ? "is-disabled" : ""}`}>
                      <Upload size={13} aria-hidden="true" />
                      {copy("上传该轮结果", "Upload Round Results")}
                      <input
                        type="file"
                        accept=".zip,application/zip"
                        disabled={readOnly || roundBusy === rnd.round_id}
                        onChange={(e) => {
                          const file = e.target.files?.[0] ?? null;
                          e.target.value = "";
                          void uploadRoundResult(rnd.round_id, file);
                        }}
                      />
                    </label>
                  </div>
                </div>
                {rnd.evaluation_error && (
                  <p role="alert" className="fcal-banner is-err">
                    <XCircle size={14} aria-hidden="true" />
                    <span>{copy("评价失败：", "Evaluation failed: ")}{rnd.evaluation_error}</span>
                  </p>
                )}
                <div className="fcal-meta">
                  <span>{copy("父版本", "Parent")}: <code>{rnd.parent.kind}:{rnd.parent.id}</code></span>
                  <span>{copy("模型 SHA", "Model SHA")}: <code>{rnd.model_sha256.slice(0, 12)}</code></span>
                  <span>{copy("反力/重量", "RFz/W")}: <code>{rnd.rf_z_over_weight !== null && rnd.rf_z_over_weight !== undefined ? rnd.rf_z_over_weight.toFixed(4) : "—"}</code></span>
                  <span>
                    {copy("评价", "Eval")}: <strong>{overallLabel(displayEval?.overall, en)}</strong>
                    {rnd.evaluationStale ? ` (${copy("旧计划结论，仅供参考", "outdated plan result")})` : ""}
                  </span>
                </div>
                <div className="fcal-diff">
                  {rnd.changes.map((ch) => (
                    <div key={ch.path}>{ch.path}: {fmtNum(ch.old, 4)} → {fmtNum(ch.new, 4)} {ch.unit ?? ""}</div>
                  ))}
                </div>
                {rnd.keepReason && (
                  <p className="fcal-muted"><strong>{copy("去留理由", "Keep/drop reason")}:</strong> {keepReasonText(rnd.keepReason, en)}</p>
                )}
                <p className="fcal-muted"><strong>{copy("提案理由", "Proposal reason")}:</strong> {rnd.reason}</p>
                {displayEval && displayEval.modes.length > 0 && (
                  <div className="fcal-table-wrap">
                    <table className="fcal-table">
                      <thead>
                        <tr>
                          <th>{copy("模态", "Mode")}</th>
                          <th>{copy("角色", "Role")}</th>
                          <th>{copy("实测 Hz", "Measured Hz")}</th>
                          <th>{copy("计算 Hz", "Calc Hz")}</th>
                          <th>{copy("误差 %", "Error %")}</th>
                          <th>MAC</th>
                          <th>{copy("状态", "Status")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {displayEval.modes.map((m) => (
                          <tr key={m.label}>
                            <td><code>{m.label}</code></td>
                            <td>{roleLabel(m.role, en)}</td>
                            <td>{fmtNum(m.measured_hz, 3)}</td>
                            <td>{fmtNum(m.calc_hz, 3)}</td>
                            <td>{fmtNum(m.error_pct, 2)}</td>
                            <td>{fmtNum(m.mac, 3)}</td>
                            <td>{evalStatusLabel(m.status, en)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {rnd.modeComparison && (rnd.modeComparison.improved.length > 0 || rnd.modeComparison.worsened.length > 0) && (
                  <div className="fcal-meta">
                    {rnd.modeComparison.improved.length > 0 && (
                      <span className="fcal-badge is-ok">
                        {copy("改善", "Improved")}: {rnd.modeComparison.improved.map((m) => `${m.label} (${fmtNum(m.beforeErrPct, 2)}%→${fmtNum(m.afterErrPct, 2)}%)`).join(", ")}
                      </span>
                    )}
                    {rnd.modeComparison.worsened.length > 0 && (
                      <span className="fcal-badge is-err">
                        {copy("变差", "Worsened")}: {rnd.modeComparison.worsened.map((m) => `${m.label} (${fmtNum(m.beforeErrPct, 2)}%→${fmtNum(m.afterErrPct, 2)}%)`).join(", ")}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
