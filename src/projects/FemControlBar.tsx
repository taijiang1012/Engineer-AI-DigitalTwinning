import { useCallback, useEffect, useState } from "react";
import { Pause, Play, Power, ShieldAlert, Square } from "lucide-react";
import { useLanguage } from "../design/Language";
import {
  fem,
  type FemCodeSystem,
  type FemControlAction,
  type FemDeclaration,
  type FemRunItem,
} from "../setup/connector";
import {
  canPauseRun,
  canResumeRun,
  canStopRun,
  formatCodeSystemLabel,
  formatRunStateLabel,
} from "./femControl";

export interface FemControlBarProps {
  taskName: string;
  connectorKey: string;
  runId?: string | null;
  runState?: string | null;
  declaration?: FemDeclaration | null;
  /** True when viewing a non-active historical run (read-only). */
  readOnly?: boolean;
  /** List of runs for this task (optional; fetched when omitted). */
  runs?: FemRunItem[];
  activeRunId?: string | null;
  selectedRunId?: string | null;
  onSelectRun?: (runId: string) => void;
  /** Called after control or declare completes so the caller can refresh its snapshot. */
  onChanged?: (nextState?: string | null) => void;
  /** Optional separate host-process kill callback (distinct from stopping the run). */
  onKillHost?: () => Promise<void> | void;
  compact?: boolean;
}

export default function FemControlBar({
  taskName,
  connectorKey,
  runId,
  runState,
  declaration,
  readOnly = false,
  runs: propRuns,
  activeRunId,
  selectedRunId,
  onSelectRun,
  onChanged,
  onKillHost,
  compact = false,
}: FemControlBarProps) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const copy = (zh: string, enText: string) => (en ? enText : zh);

  const [pendingAction, setPendingAction] = useState<FemControlAction | null>(null);
  const [optimisticPause, setOptimisticPause] = useState(false);
  const [controlMsg, setControlMsg] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(null);
  const [killConfirm, setKillConfirm] = useState(false);
  const [killBusy, setKillBusy] = useState(false);

  const [showDeclare, setShowDeclare] = useState(false);
  const [declNoMore, setDeclNoMore] = useState<boolean>(Boolean(declaration?.noMoreSources));
  const [declCode, setDeclCode] = useState<string>(declaration?.codeSystem ?? "");
  const [declBusy, setDeclBusy] = useState(false);
  const [declMsg, setDeclMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [fetchedRuns, setFetchedRuns] = useState<FemRunItem[]>([]);
  const [fetchedActive, setFetchedActive] = useState<string | null>(null);

  useEffect(() => {
    setDeclNoMore(Boolean(declaration?.noMoreSources));
    setDeclCode(declaration?.codeSystem ?? "");
  }, [declaration?.noMoreSources, declaration?.codeSystem]);

  useEffect(() => {
    if (runState === "paused" || runState === "stopped" || runState === "completed" || runState === "failed") {
      setOptimisticPause(false);
    } else if (runState === "running" || runState === "resuming" || runState === "waiting") {
      if (pendingAction !== "pause") setOptimisticPause(false);
    }
  }, [runState, pendingAction]);

  const loadRuns = useCallback(async () => {
    if (propRuns || !connectorKey || !/^sb-fem-[0-9a-f]{12}$/.test(taskName)) return;
    try {
      const res = await fem.runs(connectorKey, taskName);
      setFetchedRuns(res.runs);
      setFetchedActive(res.activeRun);
    } catch {
      // Runs list is supplementary; keep current UI working.
    }
  }, [propRuns, connectorKey, taskName]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  const runs = propRuns ?? fetchedRuns;
  const effectiveActive = activeRunId ?? fetchedActive;
  const effectiveState = optimisticPause && runState !== "paused" ? "pause_requested" : runState;
  const isPauseRequested = effectiveState === "pause_requested";
  const isReadOnly = readOnly || Boolean(selectedRunId && effectiveActive && selectedRunId !== effectiveActive);

  async function doControl(action: FemControlAction) {
    if (pendingAction || isReadOnly) return;
    setPendingAction(action);
    setControlMsg(null);
    if (action === "pause") {
      setOptimisticPause(true);
      setControlMsg({
        kind: "warn",
        text: copy("已收到，将在安全点生效。", "Request received; will take effect at a safe point."),
      });
    }
    try {
      const res = await fem.control(connectorKey, {
        name: taskName,
        run: runId ?? undefined,
        action,
      });
      if (!res.ok) {
        if (action === "pause") setOptimisticPause(false);
        setControlMsg({
          kind: "err",
          text: res.message || copy("控制指令未生效。", "Control command did not take effect."),
        });
      } else {
        if (action === "pause") {
          setControlMsg({
            kind: "warn",
            text:
              res.runState === "paused"
                ? copy("运行已暂停。", "Run is paused.")
                : copy("已收到，将在安全点生效。", "Request received; will take effect at a safe point."),
          });
        } else if (action === "resume") {
          setOptimisticPause(false);
          setControlMsg({
            kind: "ok",
            text: copy("已请求继续运行。", "Resume requested."),
          });
        } else {
          setOptimisticPause(false);
          setControlMsg({
            kind: "ok",
            text: copy("已停止运行，已有记录保留。", "Run stopped; existing records are kept."),
          });
        }
        onChanged?.(res.runState);
      }
    } catch (e) {
      if (action === "pause") setOptimisticPause(false);
      setControlMsg({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function submitDeclare() {
    if (declBusy || isReadOnly) return;
    setDeclBusy(true);
    setDeclMsg(null);
    try {
      await fem.declare(connectorKey, {
        name: taskName,
        run: runId ?? undefined,
        no_more_sources: declNoMore,
        code_system: (declCode || "") as FemCodeSystem | "",
      });
      setDeclMsg({
        kind: "ok",
        text: copy("声明已更新并写入运行台账。", "Declaration updated in the run ledger."),
      });
      onChanged?.(runState);
    } catch (e) {
      setDeclMsg({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setDeclBusy(false);
    }
  }

  async function confirmKillHost() {
    if (!onKillHost || killBusy) return;
    setKillBusy(true);
    try {
      await onKillHost();
      setKillConfirm(false);
    } finally {
      setKillBusy(false);
    }
  }

  const stateBadgeClass =
    effectiveState === "paused" || effectiveState === "pause_requested"
      ? "is-warn"
      : effectiveState === "stopped" || effectiveState === "failed"
        ? "is-err"
        : effectiveState === "running" || effectiveState === "resuming"
          ? "is-info"
          : effectiveState === "completed" || effectiveState === "done"
            ? "is-ok"
            : "";

  const currentDeclText = [
    declaration?.noMoreSources === true
      ? copy("不再补充资料", "No more sources")
      : declaration?.noMoreSources === false
        ? copy("可继续补充资料", "More sources may follow")
        : copy("资料完整性：未定", "Sources: undecided"),
    `${copy("规范体系", "Code system")}: ${formatCodeSystemLabel(declaration?.codeSystem, en)}`,
  ].join(" · ");

  return (
    <div className={`fc-bar${compact ? " is-compact" : ""}`} data-run-state={effectiveState ?? ""}>
      <div className="fc-row">
        <span className={`fc-state-badge ${stateBadgeClass}`} role="status">
          {formatRunStateLabel(effectiveState, en)}
          {effectiveState && <small> ({effectiveState})</small>}
        </span>

        {runs.length > 0 && onSelectRun && (
          <label className="fc-run-select">
            <span>{copy("运行", "Run")}</span>
            <select
              aria-label={copy("切换查看运行", "Switch viewed run")}
              value={selectedRunId ?? runId ?? effectiveActive ?? ""}
              onChange={(e) => onSelectRun(e.target.value)}
            >
              {runs.map((item) => (
                <option key={item.runId} value={item.runId}>
                  {item.runId}
                  {item.active ? copy(" [当前]", " [active]") : ""}
                  {item.state ? ` · ${formatRunStateLabel(item.state, en)}` : ""}
                </option>
              ))}
            </select>
          </label>
        )}

        {isReadOnly && (
          <span className="fc-readonly-tag">
            {copy("只读查看历史运行", "Read-only run view")}
          </span>
        )}

        <div className="fc-actions">
          <button
            type="button"
            className="fc-btn"
            disabled={isReadOnly || Boolean(pendingAction) || !canPauseRun(effectiveState)}
            onClick={() => void doControl("pause")}
          >
            <Pause size={13} aria-hidden="true" />
            {copy("暂停（在安全点生效）", "Pause (at safe point)")}
          </button>
          <button
            type="button"
            className="fc-btn"
            disabled={isReadOnly || Boolean(pendingAction) || !canResumeRun(effectiveState)}
            onClick={() => void doControl("resume")}
          >
            <Play size={13} aria-hidden="true" />
            {copy("继续", "Resume")}
          </button>
          <button
            type="button"
            className="fc-btn is-stop"
            disabled={isReadOnly || Boolean(pendingAction) || !canStopRun(effectiveState)}
            onClick={() => void doControl("stop")}
          >
            <Square size={12} aria-hidden="true" />
            {copy("停止运行", "Stop run")}
          </button>
          <button
            type="button"
            className="fc-btn"
            aria-expanded={showDeclare}
            onClick={() => setShowDeclare((v) => !v)}
          >
            {copy("资料声明", "Declaration")}
          </button>
          {onKillHost && (
            <button
              type="button"
              className="fc-btn is-secondary"
              disabled={killBusy}
              onClick={() => setKillConfirm(true)}
              title={copy("不同于停止运行：直接关闭主机进程", "Different from Stop run: terminates the host process")}
            >
              <Power size={13} aria-hidden="true" />
              {copy("关闭主机进程", "Close host process")}
            </button>
          )}
        </div>
      </div>

      {isPauseRequested && !controlMsg && (
        <p role="status" className="fc-notice is-warn">
          {copy("已收到，将在安全点生效。", "Request received; will take effect at a safe point.")}
        </p>
      )}
      {controlMsg && (
        <p role="status" className={`fc-notice is-${controlMsg.kind}`}>
          {controlMsg.text}
        </p>
      )}

      <div className="fc-decl-summary">{currentDeclText}</div>

      {showDeclare && (
        <div className="fc-decl-panel">
          <div className="fc-decl-fields">
            <label className="fc-check">
              <input
                type="checkbox"
                checked={declNoMore}
                disabled={isReadOnly || declBusy}
                onChange={(e) => setDeclNoMore(e.target.checked)}
              />
              {copy("不再补充资料", "No more sources will be provided")}
            </label>
            <label className="fc-select-label">
              <span>{copy("规范体系", "Code system")}</span>
              <select
                aria-label={copy("声明规范体系", "Declare code system")}
                value={declCode}
                disabled={isReadOnly || declBusy}
                onChange={(e) => setDeclCode(e.target.value)}
              >
                <option value="">{copy("未定", "Undecided")}</option>
                <option value="US">US</option>
                <option value="CN">CN</option>
                <option value="US+CN">US+CN</option>
              </select>
            </label>
            <button
              type="button"
              className="fc-btn is-primary"
              disabled={isReadOnly || declBusy}
              onClick={() => void submitDeclare()}
            >
              {declBusy ? copy("保存中…", "Saving…") : copy("保存声明", "Save declaration")}
            </button>
          </div>
          {declMsg && (
            <p role="status" className={`fc-notice is-${declMsg.kind}`}>
              {declMsg.text}
            </p>
          )}
        </div>
      )}

      {killConfirm && onKillHost && (
        <div className="fc-kill-confirm" role="alertdialog" aria-label={copy("确认关闭主机进程", "Confirm closing host process")}>
          <p>
            <ShieldAlert size={14} aria-hidden="true" />{" "}
            {copy(
              "关闭主机进程会直接终止后台服务进程，不同于“停止运行”（后者在安全点结束工程运行并保留记录）。确定要关闭主机进程吗？",
              "Closing the host process immediately terminates the background server process. This is different from Stop run, which ends the engineering run at a safe point and preserves records. Close the host process?",
            )}
          </p>
          <div className="fc-actions">
            <button type="button" className="fc-btn is-danger" disabled={killBusy} onClick={() => void confirmKillHost()}>
              {killBusy ? copy("关闭中…", "Closing…") : copy("确认关闭主机进程", "Confirm close host")}
            </button>
            <button type="button" className="fc-btn" disabled={killBusy} onClick={() => setKillConfirm(false)}>
              {copy("取消", "Cancel")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
