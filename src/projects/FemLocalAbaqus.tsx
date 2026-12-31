import { useCallback, useEffect, useRef, useState } from "react";
import { Play, Square } from "lucide-react";
import { useLanguage } from "../design/Language";
import { fem, type FemAutoStatus, type FemCalParamItem, type FemCalRoundsStatus } from "../setup/connector";
import "./femCalibration.css";

function useCopy() {
  const { locale } = useLanguage();
  const en = locale === "en";
  return { en, copy: (zh: string, enText: string) => (en ? enText : zh) };
}

type Solvable = "model" | "round" | "batch" | "rsm" | "candidate" | "change";

/** The one local Abaqus run of this computer for a task: its state, and the ways to start and stop it. */
export function useLocalAbaqus(connectorKey: string, taskName: string, runId: string | undefined, onEnd: () => void) {
  const { en } = useCopy();
  const [status, setStatus] = useState<FemAutoStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = status?.state.status === "running";
  const ended = useRef(onEnd);
  ended.current = onEnd;

  const load = useCallback(async () => {
    if (!connectorKey || !taskName) return;
    try {
      setStatus(await fem.calAuto(connectorKey, taskName, runId));
    } catch {
      // An older local assistant has no such route: the card then stays hidden
    }
  }, [connectorKey, taskName, runId]);

  useEffect(() => {
    setStatus(null);
    void load();
  }, [load]);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 3000);
    return () => {
      clearInterval(timer);
      ended.current();
    };
  }, [running, load]);
  const target = status?.state.target;
  useEffect(() => {
    if (running) ended.current(); // a new round appeared: refresh the timeline
  }, [target, running]);

  const send = async (body: { action: "start" | "stop" } | { action: "solve"; kind: Solvable; id?: string }) => {
    setBusy(true);
    setError("");
    try {
      setStatus(await fem.calAutoControl(connectorKey, { task: taskName, run: runId, ...body }));
    } catch (err) {
      setError(err instanceof Error ? err.message : en ? "The local assistant did not answer." : "本地助手没有响应。");
    } finally {
      setBusy(false);
    }
  };
  return { status, running, available: Boolean(status?.abaqusAvailable), busy: busy || running, error, setError, send };
}

export type LocalAbaqus = ReturnType<typeof useLocalAbaqus>;

export function LocalSolveButton({ local, kind, id, disabled, className = "fcal-btn is-primary" }: { local: LocalAbaqus; kind: Solvable; id?: string; disabled?: boolean; className?: string }) {
  const { copy } = useCopy();
  if (!local.available) return null;
  return (
    <button type="button" className={className} disabled={disabled || local.busy} onClick={() => void local.send({ action: "solve", kind, id })}>
      <Play size={13} aria-hidden="true" />
      {copy("在本机求解", "Solve on this computer")}
    </button>
  );
}

/** What the local run is doing, or why it ended. */
export function LocalAbaqusState({ local }: { local: LocalAbaqus }) {
  const { en, copy } = useCopy();
  const state = local.status?.state;
  const tone = state?.status === "failed" ? "is-err" : state?.status === "done" ? "is-ok" : state?.status === "running" ? "is-info" : "is-warn";
  return (
    <div className="fcal-local">
      {local.error && <p role="alert" className="fcal-banner is-err"><span>{local.error}</span></p>}
      {state && state.status !== "idle" && (
        <>
          <p role="status" className={`fcal-banner ${tone}`}><span>{en ? state.en : state.zh}</span></p>
          {(state.errors?.length ?? 0) > 0 && state.status === "failed" && <pre className="fcal-errors">{state.errors!.join("\n")}</pre>}
          {state.workDir && <p className="fcal-muted">{copy("求解文件夹", "Work folder")}: <code>{state.workDir}</code></p>}
          {state.log.length > 1 && (
            <details className="fcal-muted">
              <summary>{copy("过程记录", "Log")}（{state.log.length}）</summary>
              <ol className="fcal-muted">
                {state.log.map((l, i) => <li key={i}>{new Date(l.t).toLocaleTimeString()} {en ? l.en : l.zh}</li>)}
              </ol>
            </details>
          )}
        </>
      )}
    </div>
  );
}

const short = (v: number) => (Math.abs(v) >= 1e6 ? v.toExponential().replace("e+", "e") : String(v));

function isoIn(hours: number) {
  return new Date(Date.now() + hours * 3600_000).toISOString().replace(/\.\d+Z$/, "Z");
}

/** One approval for a bounded number of rounds, then solve, import, compare and go on by itself. */
export default function FemAutoCalibration({ connectorKey, taskName, runId, local, params, rounds, readOnly, onChanged }: {
  connectorKey: string;
  taskName: string;
  runId?: string;
  local: LocalAbaqus;
  params: FemCalParamItem[];
  rounds: FemCalRoundsStatus;
  readOnly: boolean;
  onChanged: () => void;
}) {
  const { copy } = useCopy();
  const usable = params.filter((p) => p.eligible && p.lower !== null && p.upper !== null && p.lower < p.upper);
  const [off, setOff] = useState<Record<string, boolean>>({});
  const [maxRounds, setMaxRounds] = useState("8");
  const [noImprove, setNoImprove] = useState("3");
  const [hours, setHours] = useState("24");
  const [reason, setReason] = useState("");
  const [granting, setGranting] = useState(false);
  if (!local.status) return null;

  const chosen = usable.filter((p) => !off[p.path]);
  const n = Number(maxRounds);
  const h = Number(hours);
  const k = Number(noImprove);
  const active = rounds.multiRoundAuth?.active ?? false;
  const valid = chosen.length > 0 && reason.trim() && Number.isInteger(n) && n >= 1 && n <= 50 && h > 0 && h <= 720 && Number.isInteger(k) && k >= 1 && k <= 50;

  async function approveAndStart(event: React.FormEvent) {
    event.preventDefault();
    if (!valid || granting) return;
    setGranting(true);
    local.setError("");
    try {
      const why = reason.trim();
      await fem.calUpdateBudget(connectorKey, {
        task: taskName, run: runId, max_rounds: Math.min(200, rounds.roundCount + n), max_solves: Math.min(500, rounds.solveCount + n), max_no_improve: k, reason: why,
      });
      await fem.calMultiRoundAuth(connectorKey, {
        task: taskName, run: runId, action: "grant", max_rounds: n, max_solves: n, expires_at: isoIn(h), reason: why,
        allowed_params: chosen.map((p) => ({ path: p.path, lower: p.lower!, upper: p.upper! })),
      });
      await local.send({ action: "start" });
      onChanged();
    } catch (err) {
      local.setError(err instanceof Error ? err.message : copy("授权失败。", "Could not authorise."));
    } finally {
      setGranting(false);
    }
  }

  return (
    <div className="fcal-section" data-testid="fcal-auto-card">
      <div className="fcal-section-head">
        <h5>{copy("自动校准（本机 Abaqus）", "Automatic calibration (Abaqus on this computer)")}</h5>
        <span className={`fcal-badge ${local.available ? "is-ok" : "is-warn"}`}>
          {local.available ? copy("已找到 Abaqus", "Abaqus found") : copy("本机没有 Abaqus", "No Abaqus here")}
        </span>
      </div>
      {!local.available ? (
        <p className="fcal-muted">{copy("在装有 Abaqus 的电脑上打开本网站，就可以自动求解。这里仍可下载求解包，到别的电脑上求解后再上传结果。", "Open this site on a computer with Abaqus to solve automatically. Here you can still download solve packages and upload the results.")}</p>
      ) : local.running ? (
        <button type="button" className="fcal-btn" onClick={() => void local.send({ action: "stop" })}>
          <Square size={13} aria-hidden="true" />{copy("当前求解结束后停止", "Stop after the current solve")}
        </button>
      ) : !rounds.planId ? (
        <p className="fcal-muted">{copy("请先在停点 B 冻结验证计划。", "Freeze a verification plan at Stop B first.")}</p>
      ) : active ? (
        <button type="button" className="fcal-btn is-primary" disabled={readOnly || local.busy} onClick={() => void local.send({ action: "start" })}>
          <Play size={13} aria-hidden="true" />{copy("在当前授权内开始", "Start within the current authorisation")}
        </button>
      ) : usable.length === 0 ? (
        <p className="fcal-muted">{copy("请先在下方的参数登记表里，为要校准的参数登记上下限和依据。", "First register bounds and a basis for the parameters to calibrate, in the table below.")}</p>
      ) : (
        <form className="fcal-auto-form" onSubmit={(e) => void approveAndStart(e)}>
          <p className="fcal-muted">{copy(
            "批准一次后，网站会自动调整参数、求解、导入结果并与实测对比，直到达标、不再改善或用完次数。它只改下面勾选的参数，只在已登记的范围内改；留出检验的模态不参与。",
            "After one approval the site changes parameters, solves, imports the results and compares them with the measurement until the plan is met, nothing improves or the rounds run out. It changes only the parameters ticked below, within their registered bounds; hold-out modes are not used.")}</p>
          <fieldset className="fcal-checks" disabled={readOnly || granting}>
            <legend>{copy("可以调整的参数", "Parameters it may change")}</legend>
            {usable.map((p) => (
              <label key={p.path}>
                <input type="checkbox" checked={!off[p.path]} onChange={(e) => setOff({ ...off, [p.path]: !e.target.checked })} />
                <span><code>{p.path}</code> [{short(p.lower!)}, {short(p.upper!)}] {p.unit}</span>
              </label>
            ))}
          </fieldset>
          <div className="fcal-grid-3">
            <div className="fcal-field">
              <label htmlFor="fcal-auto-rounds">{copy("最多再求解几轮", "Rounds to solve at most")}</label>
              <input id="fcal-auto-rounds" type="number" min={1} max={50} className="fcal-input" value={maxRounds} onChange={(e) => setMaxRounds(e.target.value)} />
            </div>
            <div className="fcal-field">
              <label htmlFor="fcal-auto-noimp">{copy("连续几轮没有改善就停", "Stop after rounds without improvement")}</label>
              <input id="fcal-auto-noimp" type="number" min={1} max={50} className="fcal-input" value={noImprove} onChange={(e) => setNoImprove(e.target.value)} />
            </div>
            <div className="fcal-field">
              <label htmlFor="fcal-auto-hours">{copy("授权有效时间（小时）", "Authorisation valid for (hours)")}</label>
              <input id="fcal-auto-hours" type="number" min={1} max={720} className="fcal-input" value={hours} onChange={(e) => setHours(e.target.value)} />
            </div>
          </div>
          <div className="fcal-field">
            <label htmlFor="fcal-auto-reason">{copy("批准理由（会记入记录）", "Reason for the approval (kept in the record)")}</label>
            <input id="fcal-auto-reason" className="fcal-input" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="fcal-actions">
            <button type="submit" className="fcal-btn is-primary" disabled={readOnly || granting || local.busy || !valid}>
              <Play size={13} aria-hidden="true" />{copy("批准并开始自动校准", "Approve and start")}
            </button>
          </div>
        </form>
      )}
      <LocalAbaqusState local={local} />
    </div>
  );
}
