import { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { Check, Download, Pause, Play, RefreshCw, FolderOpen, CircleAlert } from "lucide-react";
import { useLanguage } from "../design/Language";
import WorkbenchHeader from "../design/WorkbenchHeader";
import Calibration from "../projects/Calibration";
import { HelperNotice, useCalibrationOrigin } from "./navigation";
import { ComparisonCharts } from "../projects/ModeComparison";
import { measurementSchema, modeLabels, type Measurements } from "../projects/modalCalibration";
import {
  type Cycle,
  type Advisor,
  type Scope,
  type Input,
  type Reason,
  type Round,
  exampleInput,
  startCycle,
  pause,
  resume,
  stop,
  decide,
  bestRound,
} from "./engine";
import { commit, historyFor, type Saved } from "./store";
import { advance, download, getContext, Interrupted, saveFile, type Context } from "./runner";
import { browserConnector } from "../setup/connector";
import { joinAdvisor, type RemoteAdvisor } from "./relay";
import "./calibration.css";

type Copy = (zh: string, en: string) => string;
type Measure = { name: string; data: Measurements };
const number = (v: number) => Number(v.toPrecision(8)).toString();
const failText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const agentName = (a: Advisor, t: Copy) =>
  a === "numeric" ? t("数值搜索", "Numerical search") : a === "codex" ? "Codex" : "Claude Code";
function describe(code: string, t: Copy) {
  const messages: Record<string, string> = {
    pair: t(
      "启动本机助手后，授权这个浏览器连接求解电脑。",
      "Start the local assistant and pair this browser on the solver computer.",
    ),
    offline: t("连接中断。检查本机助手后再继续。", "Connection interrupted. Check the local assistant and resume."),
    relay: t(
      "跨电脑连接中断或次数已用完。请重新配对后继续。",
      "The AI connection ended or reached its limit. Pair again to continue.",
    ),
    "advisor-failed": t(
      "另一台电脑的 AI 未能返回建议。请检查登录和用量后继续。",
      "The other computer returned no advice. Check sign-in and usage before resuming.",
    ),
    update: t("本机助手需要更新到 2026.12.4 或更高版本。", "Update the local assistant to 2026.12.4 or later."),
    reselect: t(
      "助手已重启。重新选择相同的 INP 与测点映射，再恢复本轮。",
      "The assistant restarted. Select the same INP and mapping, then resume.",
    ),
    mapping: t("实测通道与节点映射不一致，请核对名称。", "Check measurement names against the sensor mapping."),
    bounds: t(
      "参数区间需包含初值，单侧不能超过 20%，复算轮数为 1–8。",
      "Bounds must bracket the initial value within ±20%. Choose 1–8 trials.",
    ),
    "wrong-job": t("作业与本轮批准信息不一致，已拒绝使用结果。", "Job does not match this approval. Result rejected."),
    "invalid-result": t("未获得有效振型，未记录为达标。", "No valid mode shapes were returned."),
    choice: t("AI 返回了范围外的建议。", "The AI proposed an invalid option."),
    conflict: t(
      "另一个标签页已更新此任务。请刷新，没有再提交作业。",
      "Another tab updated this task. Reload to continue.",
    ),
    storage: t("无法保存校准记录，已停止提交。", "Could not save this task. No further jobs will start."),
    timeout: t("状态查询超时。恢复时将查询原作业。", "Polling timed out. Resume to retrieve the original job."),
    reading: t("请检查六阶实测 JSON 文件。", "Check the six-mode measurement JSON file."),
  };
  return messages[code] ?? code.slice(0, 550);
}

export default function CalibrationPage() {
  const { locale, t } = useLanguage();
  const en = locale === "en";
  const { project, fromUnknown, suffix, back } = useCalibrationOrigin();
  const scope = {
    key: project ? "standalone:" + project.id : "standalone",
    name: en ? "Independent modal case" : "独立模态案例",
  };
  return (
    <div className="it-page">
      <WorkbenchHeader />
      <main className="wb-container">
        <Link className="it-back" to={back}>
          ← {project ? (en ? "Return to " : "返回") + t(project.name) : en ? "Modeling workspace" : "建模工作台"}
        </Link>
        <div className="it-bar">
          <h1>{en ? "Modal calibration" : "模态校准"}</h1>
          <Link className="cb-loop-link" to={"/advisor" + suffix} target="_blank" rel="noopener noreferrer">
            {en ? "Provide AI advice from this computer" : "用这台电脑提供 AI 建议"} ↗
          </Link>
        </div>
        <div className="it it-context">
          {fromUnknown && <p role="status">{en
            ? "Source project unavailable in this browser. Showing independent calibration history."
            : "此浏览器没有来源项目，当前显示独立校准记录。"}</p>}
          <p className="it-note">{en
            ? "Calibration uses a separately selected Abaqus INP and sensor mapping. It does not read the 3D model or write results back to it."
            : "校准使用单独选择的 Abaqus INP 和测点映射，不会读取工作台三维模型或向模型写回结果。"}</p>
          <details key={scope.key} className="it-box it-offline">
            <summary>{en ? "Compare measured and computed modes offline" : "离线对比实测与计算振型"}</summary>
            <p>{en
              ? "Choose measured.json and modes.json from the same case. Files stay in this tab. No solver or AI connection is required."
              : "选择同一案例的 measured.json 与 modes.json。文件仅在本标签页中读取，无需连接求解器或 AI。"}</p>
            <Calibration hidden={false} mappingNote="" onData={() => {}} />
          </details>
        </div>
        <CalibrationLab key={scope.key} scope={scope} />
      </main>
    </div>
  );
}

export function CalibrationLab({
  scope,
  measurement,
  onSaved,
}: {
  scope: Scope;
  measurement?: Measure;
  onSaved?: (cycle: Cycle) => void;
}) {
  const { locale } = useLanguage();
  const t: Copy = (zh, en) => (locale === "en" ? en : zh);
  const [list, setList] = useState<Saved[]>([]);
  const [current, select] = useState("");
  const [ready, loaded] = useState(false);
  const [writing, writingSet] = useState(false);
  const [error, fail] = useState("");
  const [stage, setStage] = useState("");
  const [remote, setRemote] = useState<RemoteAdvisor>();
  const running = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const entry = list.find((v) => v.cycle.id === current);
  const s = entry?.cycle;
  const live = s?.phase === "solve" || s?.phase === "advise";
  useEffect(
    () => () => {
      remote?.close();
    },
    [remote],
  );
  useEffect(() => {
    if (s && (!s.input.remoteAdvisor || ["stopped", "passed", "failed"].includes(s.phase))) setRemote(undefined);
  }, [s]);
  const mismatch = !!(
    s &&
    s.input.origin === "abaqus" &&
    s.input.sourceOfMeasurements === "project" &&
    JSON.stringify(s.input.measured) !== JSON.stringify(measurement?.data)
  );
  useEffect(() => {
    let active = true;
    void historyFor(scope.key).then(
      (rows) => {
        if (!active) return;
        setList(rows.map((row) => ({ ...row, cycle: pause(row.cycle) })));
        select(rows[0]?.cycle.id ?? "");
        loaded(true);
      },
      () => {
        if (active) fail("storage");
      },
    );
    return () => {
      active = false;
      running.current?.abort();
    };
  }, [scope.key]);
  async function change(next: Cycle) {
    if (lock.current) return;
    lock.current = true;
    writingSet(true);
    setStage("");
    running.current?.abort();
    try {
      const value = await commit(next, next.id === entry?.cycle.id ? entry.serial : 0);
      onSaved?.(next);
      setList((old) => [value, ...old.filter((o) => o.cycle.id !== value.cycle.id)]);
      select(value.cycle.id);
    } catch (e) {
      fail(failText(e) === "conflict" ? "conflict" : "storage");
    } finally {
      lock.current = false;
      writingSet(false);
    }
  }
  useEffect(() => {
    if (!s || !live || error || mismatch) return;
    const controller = new AbortController();
    running.current = controller;
    const timer = setTimeout(
      async () => {
        try {
          const next = await advance(s, controller.signal, setStage, undefined, undefined, remote);
          if (!controller.signal.aborted) void change(next);
        } catch (e) {
          if (controller.signal.aborted) return;
          if (failText(e) === "relay") setRemote(undefined);
          const retry = e instanceof Interrupted || s.phase === "advise";
          void change({
            ...(retry ? pause(s) : { ...s, phase: "failed" as const, automatic: false }),
            failure: e instanceof Error && e.name === "ZodError" ? "invalid-result" : failText(e),
          });
        }
      },
      s.automatic ? 1100 : 150,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [s, error, mismatch, remote]);
  const disabled = writing || !!error;
  return (
    <section className="it" aria-label={t("迭代校准", "Iterative calibration")}>
      <div className="it-bar">
        <h2>
          {t("迭代校准", "Iterative calibration")}
          {scope.version ? " · V" + scope.version : ""}
        </h2>
        {!!list.length && (
          <div className="it-actions">
            <select
              aria-label={t("校准记录", "Calibration history")}
              value={current}
              disabled={(live && !mismatch) || disabled}
              onChange={(e) => {
                select(e.target.value);
                setStage("");
              }}
            >
              <option value="">{t("新任务", "New task")}</option>
              {list.map(({ cycle: c }) => (
                <option value={c.id} key={c.id}>
                  {c.input.origin === "example" ? t("演示", "Demo") : c.input.deck} ·{" "}
                  {new Date(c.started).toLocaleString(locale)} · {c.id.slice(0, 4)}
                </option>
              ))}
            </select>
            {s && (
              <button disabled={(live && !mismatch) || disabled} onClick={() => select("")}>
                {t("新建校准", "New calibration")}
              </button>
            )}
          </div>
        )}
      </div>
      {error && <p role="alert">{describe(error, t)}</p>}
      {!ready && !error ? <p>{t("正在读取校准记录…", "Reading history…")}</p> : null}
      {mismatch && (
        <p role="alert">
          {t(
            "项目实测数据已变，本轮已冻结。请使用新建校准。",
            "Measurements changed. This run is frozen. Create a new calibration.",
          )}
        </p>
      )}
      {ready &&
        (s ? (
          <Review key={s.id} {...{ s, t, stage, change, remote, setRemote }} locked={disabled || mismatch} />
        ) : (
          <Setup {...{ t, scope, measurement, remote, setRemote }} locked={disabled} begin={change} />
        ))}
    </section>
  );
}

function stopMessage(reason: Reason, t: Copy) {
  return {
    unmatched: t(
      "六阶配对不完整。请核查左右测点、提取频段及振型参与度。",
      "Not all six modes matched. Check sensor pairs, frequency range and participation.",
    ),
    limit: t("已用完批准的复算轮数。请复核最佳轮次。", "Trial budget reached. Review the best result."),
    stalled: t(
      "连续三轮没有改善。请核查边界条件、质量和预应力。",
      "Three trials without improvement. Review supports, mass and prestress.",
    ),
    bounds: t("可尝试的变化已触及限值或过小。", "No distinct step remains inside the approved bounds."),
    rejected: t("建议已拒绝，没有提交该轮作业。", "Proposal rejected. No trial submitted."),
    agent: t("AI 请求工程师复核，未继续提交。", "The advisor requests human review. No more trials submitted."),
    cancelled: t("已取消后续迭代。", "Further iterations cancelled."),
    changed: t("输入已变化，请新建任务。", "Inputs changed. Create a new task."),
  }[reason];
}
function Review({
  s,
  t,
  stage,
  locked,
  change,
  remote,
  setRemote,
}: {
  s: Cycle;
  t: Copy;
  stage: string;
  locked: boolean;
  change: (next: Cycle) => void;
} & ConnectionProps) {
  const [selection, set] = useState<number>();
  const [fileError, fail] = useState("");
  const [reselecting, pick] = useState(false);
  const demo = s.input.origin === "example",
    best = bestRound(s);
  const latest = s.rounds.at(-1),
    p = s.proposals.at(-1);
  const display = selection === undefined ? latest : s.rounds[selection];
  const active = s.phase === "solve" || s.phase === "advise";
  const approved = s.phase === "review" && p;
  const status: Record<Cycle["phase"], string> = {
    solve: demo ? t("正在计算示例", "Computing example") : t("Abaqus 求解", "Abaqus job"),
    advise:
      s.input.advisor === "numeric"
        ? t("正在计算试算方向", "Estimating the next step")
        : t("AI 正在分析六阶残差", "AI reviewing six residuals"),
    review: t("等待工程师批准", "Awaiting approval"),
    passed: demo ? t("合成示例达标", "Synthetic example passed") : t("六阶均满足阈值", "All six meet thresholds"),
    stopped: t("已停止", "Stopped"),
    failed: t("本轮失败", "Trial failed"),
    paused: t("已暂停", "Paused"),
  };
  const stages: Record<string, string> = {
    queued: t("准备提交", "Preparing"),
    model: t("写入输入文件", "Preparing INP"),
    solve: t("计算中", "Solving"),
    extract: t("提取 ODB 振型", "Extracting ODB modes"),
    save: t("保存 CAE", "Saving CAE"),
    complete: t("核对结果", "Verifying results"),
  };
  const act = (next: Cycle) => {
    set(undefined);
    void change(next);
  };
  return (
    <div className="it-stack">
      <div className="it-box">
        <div className="it-bar">
          <b>{demo ? t("合成演示 · 未调用 Abaqus", "Synthetic demo · no Abaqus") : "Abaqus · " + s.input.deck}</b>
          <span>
            {agentName(s.input.advisor, t)}
            {s.input.remoteAdvisor ? t("（另一台电脑）", " (remote)") : ""} · {s.input.material} {demo ? "" : "E"} ·{" "}
            {number(s.input.lower)} – {number(s.input.upper)}
          </span>
        </div>
        <div className="it-bar">
          <h3 role="status">
            {status[s.phase]}{" "}
            {s.phase === "solve" ? "· R" + s.rounds.length + " · " + (stages[stage || "queued"] ?? "") : ""}
          </h3>
          <span>
            {t("已复算", "Trials")} {Math.max(0, s.rounds.length - 1)} / {s.input.limit}
          </span>
        </div>
        <div className="it-track" aria-label={t("复算历史", "Trial history")}>
          {Array.from({ length: s.input.limit + 1 }, (_, i) => (
            <span
              key={i}
              data-state={
                s.rounds[i]?.passed === 6
                  ? "pass"
                  : s.rounds[i]
                    ? "done"
                    : i === s.rounds.length && (active || approved)
                      ? "current"
                      : "idle"
              }
            >
              R{i}
            </span>
          ))}
        </div>
        {s.reason && <p className="it-note">{stopMessage(s.reason, t)}</p>}
        {s.input.remoteAdvisor && (s.phase === "paused" || s.phase === "review") && (
          <Connection {...{ remote, setRemote, t }} required={s.input.advisor} />
        )}
        {s.failure && (
          <p role="alert">
            <CircleAlert size={15} /> {describe(s.failure, t)}
          </p>
        )}
        {s.phase === "passed" && (
          <p>
            {demo
              ? t("仅证明演示流程已完成，不代表实桥校准结果。", "This validates the example workflow only.")
              : t(
                  "已停止提交。请继续核查静力平衡、测点假设及模态物理意义。",
                  "No further submissions. Verify equilibrium, sensor assumptions and mode identities.",
                )}
          </p>
        )}
        {active && (
          <div className="it-actions">
            <button disabled={locked} onClick={() => act(pause(s))}>
              <Pause size={15} />
              {t("暂停后续迭代", "Pause iterations")}
            </button>
            {s.automatic && <span>{t("已授权自动复算", "Automatic trials authorized")}</span>}
          </div>
        )}
        {s.phase === "paused" && (
          <div className="it-actions">
            <button
              className="it-primary"
              disabled={
                locked ||
                reselecting ||
                !!(s.input.remoteAdvisor && s.pausedFrom === "advise" && remote?.agent !== s.input.advisor)
              }
              onClick={async () => {
                if (s.failure === "reselect") {
                  pick(true);
                  try {
                    const result = await getContext(true);
                    if (result.case?.source !== s.input.source) throw Error("wrong-job");
                    fail("");
                  } catch (e) {
                    fail(describe(failText(e), t));
                    return;
                  } finally {
                    pick(false);
                  }
                }
                act(resume(s));
              }}
            >
              <Play size={15} />
              {s.failure === "reselect"
                ? t("选择原 INP 并继续", "Select original INP and resume")
                : t("恢复并逐轮审核", "Resume with manual review")}
            </button>
            <Link to="/setup" target="_blank" rel="noopener noreferrer">{t("检查本机助手", "Check setup")}</Link>
            <button disabled={locked} onClick={() => act(stop(s, "cancelled"))}>
              {t("结束迭代", "End iterations")}
            </button>
          </div>
        )}
        {(active || s.phase === "paused") && !demo && (
          <small>
            {t(
              "保持此页面打开。暂停或离开将阻止下一轮提交，已启动的 Abaqus 作业会继续。恢复时查询原作业。",
              "Keep this view open. Pausing or leaving prevents further submissions. Running Abaqus jobs continue and reconnect on resume.",
            )}
          </small>
        )}
        {s.pending && !demo && (
          <small>
            {t("作业", "Job")} <code>{s.pending.job}</code>
          </small>
        )}
        {!demo && (
          <details>
            <summary>{t("输入来源与执行范围", "Input source and scope")}</summary>
            <p>
              {s.input.deck} · {s.input.file} · {s.input.channels.length} {t("个通道", "channels")}
            </p>
            <p>{s.input.mapping}</p>
            <code>{s.input.source}</code>
            <p>
              {t(
                "每轮以选中的整桥 INP 生成独立副本。工作台模型不会覆盖这个文件。",
                "Every trial uses a fresh copy of the selected INP. The workbench does not overwrite the deck.",
              )}
            </p>
          </details>
        )}
      </div>
      {fileError && <p role="alert">{fileError}</p>}
      {approved && p && (
        <section className="it-proposal">
          <div className="it-bar">
            <h3>
              {s.input.advisor === "numeric"
                ? t("数值试算建议", "Numerical proposal")
                : t("AI 校准建议", "AI calibration proposal")}
            </h3>
            <b>
              R{p.from} → R{s.rounds.length}
            </b>
          </div>
          <div className="it-delta">
            {s.input.material} {demo ? "" : "E"} &nbsp;{number(s.rounds[p.from].value)} →{" "}
            <strong>{number(p.value)}</strong> ({p.value > s.rounds[p.from].value ? "+" : ""}
            {(100 * (p.value / s.rounds[p.from].value - 1)).toFixed(2)}%)
          </div>
          <p>{p.reason}</p>
          <p className="it-muted">{p.watch}</p>
          <p>
            {t(
              "只改上述参数。单步不超过 6%，自动模式最多再算 ",
              "Only this parameter may change, by at most 6% per step. Automatic mode allows up to ",
            )}
            {s.input.limit + 1 - s.rounds.length}
            {t(
              " 轮。达标、连续三轮无改善或数据异常即停止。",
              " further trials. Stops at targets, three non-improving trials or invalid data.",
            )}
          </p>
          <div className="it-actions">
            <button disabled={locked} className="it-primary" onClick={() => act(decide(s, "series"))}>
              <Check size={16} />
              {t("批准并自动迭代", "Approve automatic trials")}
            </button>
            <button disabled={locked} onClick={() => act(decide(s, "once"))}>
              {t("仅批准本轮", "Approve once")}
            </button>
            <button disabled={locked} onClick={() => act(decide(s, "rejected"))}>
              {t("拒绝并停止", "Reject and stop")}
            </button>
          </div>
        </section>
      )}
      {s.phase === "solve" && p && (
        <p className="it-note">
          {agentName(p.advisor, t)} · {s.input.material} {number(s.rounds[p.from].value)} → {number(p.value)} ·{" "}
          {p.reason}
        </p>
      )}
      {display && latest && best && (
        <div className="it-box">
          <div className="it-bar">
            <h3>
              {t("六阶核对", "Six-mode check")} · R{display.index}
            </h3>
            <strong>
              {display.passed}/6 {t("达标", "passed")}
            </strong>
          </div>
          <p className="it-muted">
            {t("逐阶 |频率误差| < 5% 且 MAC > 0.8。当前最佳", "Each |frequency error| < 5% and MAC > 0.8. Best")} R
            {best.index} · {s.input.material} {number(best.value)}
          </p>
          <div className="it-rounds">
            {s.rounds.map((r) => (
              <button
                key={r.index}
                aria-pressed={display.index === r.index}
                onClick={() => set(r === latest ? undefined : r.index)}
              >
                R{r.index} · {r.passed}/6
              </button>
            ))}
          </div>
          <Results row={display} t={t} />
          <div className="it-bar">
            <span>
              {s.input.material} {number(display.value)} · {new Date(display.at).toLocaleString()}
            </span>
            {!demo && (
              <div className="it-actions">
                {display.artifacts?.map((ext) => (
                  <button
                    key={ext}
                    onClick={() => {
                      fail("");
                      void download(display.job, ext, display.index).catch(() =>
                        fail(t("请连接原执行电脑后重试。", "Reconnect the original execution computer.")),
                      );
                    }}
                  >
                    <Download size={14} />R{display.index}.{ext}
                  </button>
                ))}
              </div>
            )}
          </div>
          {!demo && display.caeWarning && (
            <small>
              {t("该轮 CAE 导出未成功，请查看作业目录。", "CAE export was not verified. Check the job folder.")}
            </small>
          )}
          {display.folder && <small>{display.folder}</small>}
          {display.index > 0 && (
            <ComparisonCharts
              measured={{ name: s.input.file, data: s.input.measured }}
              initial={{ name: "R0", data: s.rounds[0].solution }}
              revised={{ name: "R" + display.index, data: display.solution }}
              labels={["R0", "R" + display.index]}
            />
          )}
        </div>
      )}
      {!!s.proposals.length && (
        <details className="it-box">
          <summary>
            {t("建议与审批记录", "Proposal and approval log")} · {s.proposals.length}
          </summary>
          {s.proposals.map((q, i) => (
            <article key={i}>
              <b>
                R{i + 1} · {agentName(q.advisor, t)} · {number(q.value)} ·{" "}
                {q.decision
                  ? {
                      once: t("单轮批准", "Approved once"),
                      series: t("批量授权", "Series approved"),
                      auto: t("按授权执行", "Within authorization"),
                      rejected: t("已拒绝", "Rejected"),
                    }[q.decision]
                  : t("待审批", "Pending")}
              </b>
              <p>{q.reason}</p>
              <small>
                {q.watch} · {new Date(q.decidedAt ?? q.at).toLocaleString()}
              </small>
            </article>
          ))}
        </details>
      )}
      <div className="it-bar">
        <small>{t("记录保存在本浏览器", "Saved in this browser")}</small>
        <button
          onClick={() =>
            saveFile(
              new Blob([JSON.stringify(s, null, 2)], { type: "application/json" }),
              "calibration-" + s.input.origin + "-" + s.id.slice(0, 8) + ".json",
            )
          }
        >
          <Download size={14} />
          {t("导出校准记录", "Export calibration")}
        </button>
      </div>
    </div>
  );
}

function Results({ row, t }: { row: Round; t: Copy }) {
  return (
    <div className="it-table">
      <table>
        <thead>
          <tr>
            {[
              t("目标", "Target"),
              t("配对阶次", "Mode"),
              t("参考 Hz", "Ref Hz"),
              t("计算 Hz", "FE Hz"),
              t("误差", "Error"),
              "MAC",
              t("判定", "Check"),
            ].map((x) => (
              <th key={x}>{x}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {modeLabels.map((k) => {
            const m = row.report.matches.find((m) => m.label === k);
            return (
              <tr key={k}>
                <th>{k}</th>
                {m ? (
                  <>
                    <td>{m.mode}</td>
                    <td>{m.measuredHz.toFixed(3)}</td>
                    <td>{m.calculatedHz.toFixed(3)}</td>
                    <td>{(100 * m.relativeError).toFixed(2)}%</td>
                    <td>{m.mac.toFixed(3)}</td>
                    <td data-pass={m.passes}>{m.passes ? t("达标", "Pass") : t("未达标", "Outside")}</td>
                  </>
                ) : (
                  <td colSpan={6}>{t("未匹配", "Unmatched")}</td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type ConnectionProps = { remote?: RemoteAdvisor; setRemote: (p?: RemoteAdvisor) => void };
function Connection({ t, remote, setRemote, required }: ConnectionProps & { t: Copy; required?: Advisor }) {
  const { suffix } = useCalibrationOrigin();
  const [code, enter] = useState("");
  const [busy, check] = useState(false);
  const [error, fail] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function connect() {
    if (!code.trim() || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    check(true);
    fail("");
    try {
      const peer = await joinAdvisor(code, controller.signal);
      if (controller.signal.aborted || (required && required !== peer.agent)) {
        peer.close();
        fail("mismatch");
      } else setRemote(peer);
    } catch {
      fail("connect");
    } finally {
      active.current = null;
      enter("");
      check(false);
    }
  }
  return remote ? (
    <div className="it-bar it-remote">
      <strong>
        {agentName(remote.agent, t)} · {t("另一台电脑已配对", "Remote AI paired")}
      </strong>
      <span>
        {t("到期", "Expires")} {new Date(remote.expires).toLocaleTimeString()}
      </span>
      <button onClick={() => setRemote(undefined)}>{t("断开配对", "Disconnect")}</button>
    </div>
  ) : (
    <details className="it-remote" open={required ? true : undefined}>
      <summary>{t("连接另一台电脑的 AI", "Connect AI on another computer")}</summary>
      <div className="it-stack">
        <p>
          {t("在已登录 AI 的电脑上打开", "On the computer signed into your AI, open ")}
          <Link to={"/advisor" + suffix} target="_blank" rel="noopener noreferrer">
            {t("提供 AI 建议", "Provide AI advice")}
          </Link>
          {t(
            "（#/advisor），生成一次性配对码。将它粘贴到这里，求解电脑无需安装 Codex 或 Claude Code。",
            " (#/advisor). Create a one-time code and paste it here. The solver needs no Codex or Claude Code installation.",
          )}
        </p>
        <div className="it-actions it-pair">
          <input
            aria-label={t("一次性配对码", "One-time code")}
            autoComplete="off"
            type="password"
            maxLength={64}
            placeholder={t("粘贴一次性配对码", "Paste one-time code")}
            value={code}
            disabled={busy}
            onChange={(e) => enter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void connect();
            }}
          />
          <button disabled={busy || !code.trim()} onClick={() => void connect()}>
            {busy ? t("正在连接…", "Connecting…") : t("连接 AI", "Connect AI")}
          </button>
          {busy && <button onClick={() => active.current?.abort()}>{t("取消", "Cancel")}</button>}
        </div>
        {error && (
          <p role="alert">
            {error === "mismatch" && required
              ? t("请使用同一个 AI 重新配对", "Pair with the original AI") + " · " + agentName(required, t)
              : t(
                  "未连接。请保持另一台电脑的页面打开，并检查配对码是否有效。",
                  "Unable to connect. Keep the other page open and use an unused code.",
                )}
          </p>
        )}
        <small>
          {t(
            "只和自己的电脑配对。校准时，加密传递参数比例、六阶误差、MAC 和建议。模型与原始测量留在求解电脑。",
            "Pair only with your own computer. The encrypted exchange carries ratios, six modal errors, MAC and advice. The model and raw measurements stay here.",
          )}
        </small>
      </div>
    </details>
  );
}
function Setup({
  t,
  scope,
  measurement,
  locked,
  begin,
  remote,
  setRemote,
}: {
  t: Copy;
  scope: Scope;
  measurement?: Measure;
  locked: boolean;
  begin: (c: Cycle) => void;
} & ConnectionProps) {
  const { locale } = useLanguage();
  const [ctx, setCtx] = useState<Context>();
  const [checking, setChecking] = useState(true);
  const [message, show] = useState("");
  const [material, choose] = useState("");
  const [advisor, advise] = useState<Advisor>("codex");
  const [demoAdvisor, setDemoAdvisor] = useState<Advisor>("numeric");
  const selectedPeer = useRef(remote);
  const [percent, limitPct] = useState("10");
  const [max, maxSet] = useState("5");
  const [ack, confirm] = useState(false);
  const [local, setLocal] = useState<Measure>();
  const [uploaded, setUpload] = useState<Measure>();
  const [bad, badFile] = useState(false);
  const requestId = useRef(0);
  const m = bad ? undefined : uploaded ?? local ?? measurement;
  const channels = new Set(ctx?.case?.channels);
  const missing = m?.data.modes[0].sensors.filter((sensor) => !channels.has(sensor.name)) ?? [];
  const invalidBounds = !(Number(percent) >= 1 && Number(percent) <= 20 &&
    Number.isInteger(Number(max)) && Number(max) >= 1 && Number(max) <= 8);
  async function read(select = false, pair = false) {
    const id = ++requestId.current;
    setChecking(true);
    show("");
    confirm(false);
    try {
      if (pair) await browserConnector.pair();
      const context = await getContext(select);
      if (id !== requestId.current) return;
      setCtx(context);
      setLocal(undefined);
      setUpload(undefined);
      badFile(false);
      const c = context.case;
      const preferred =
        selectedPeer.current?.agent ?? (context.codex ? "codex" : context.claude ? "claude" : "numeric");
      advise(preferred);
      setDemoAdvisor(selectedPeer.current?.agent ?? "numeric");
      choose(Object.keys(c?.materials ?? {}).find((n) => /conc|slab|deck/i.test(n)) ?? "");
      if (c?.measured) {
        try {
          setLocal({
            name: c.measured.name,
            data: measurementSchema.parse(JSON.parse(c.measured.content.replace(/^\uFEFF/, ""))),
          });
        } catch {
          badFile(true);
          show("reading");
        }
      }
    } catch (e) {
      if (id === requestId.current) {
        show(failText(e));
        setCtx(undefined);
      }
    } finally {
      if (id === requestId.current) setChecking(false);
    }
  }
  useEffect(() => {
    void read();
    return () => {
      requestId.current++;
    };
  }, []);
  const c = ctx?.case;
  const original = c?.materials[material] ?? 0;
  const tol = Number(percent) / 100;
  const lower = original * (1 - tol),
    upper = original * (1 + tol);
  const aiSelect = (v: Advisor, fn: (value: Advisor) => void) => (
    <label>
      {t("方案来源", "Advisor")}
      <select value={v} onChange={(e) => fn(e.target.value as Advisor)}>
        {(["codex", "claude"] as const).map((agent) => (
          <option key={agent} value={agent} disabled={!ctx?.[agent] && remote?.agent !== agent}>
            {agentName(agent, t)}
            {remote?.agent === agent ? t(" · 另一台电脑", " · remote") : ""}
          </option>
        ))}
        <option value="numeric">{t("数值搜索（不调用 AI）", "Numerical search (no AI)")}</option>
      </select>
    </label>
  );
  function start(demo: boolean) {
    try {
      const input: Input = demo
        ? { ...exampleInput(locale), advisor: demoAdvisor }
        : {
            origin: "abaqus",
            source: c!.source,
            deck: c!.deck,
            mapping: c!.mapping,
            channels: c!.channels,
            measured: m!.data,
            file: m!.name,
            sourceOfMeasurements: uploaded ? "upload" : local ? "connector" : "project",
            material,
            original,
            lower,
            upper,
            limit: Number(max),
            advisor,
            locale,
          };
      if (!demo && (!ack || !ctx?.abaqus || !m || !c || missing.length || invalidBounds)) return;
      if (remote?.agent === input.advisor) input.remoteAdvisor = true;
      else if (input.advisor !== "numeric" && !ctx?.[input.advisor]) throw Error("relay");
      begin(startCycle(input, scope));
    } catch (e) {
      show(failText(e));
    }
  }
  return (
    <div className="it-setup">
      <div className="it-box">
        <h3>{t("选择整桥模型", "Choose a bridge model")}</h3>
        <p>
          {t(
            "先核对基准，计算六阶误差。AI 只在你批准的材料和范围内建议下一轮试算。",
            "Check the baseline and six modal errors. The AI can only propose trials within the selected material and limits.",
          )}
        </p>
        <div className="it-bar">
          <strong>{ctx?.machine ?? t("本机助手", "Local assistant")}</strong>
          <span>
            {checking
              ? t("检查中…", "Checking…")
              : ctx?.abaqus
                ? t("已找到 Abaqus", "Abaqus detected")
                : t("Abaqus 未就绪", "Abaqus unavailable")}
          </span>
        </div>
        {!ctx && <HelperNotice page="calibration" />}
        {message && <p role="alert">{describe(message, t)}</p>}
        <div className="it-actions">
          {!ctx && (
            <button disabled={checking} onClick={() => void read(false, true)}>
              {t("授权本机助手", "Pair local assistant")}
            </button>
          )}
          {ctx && (
            <button onClick={() => void read(true)} disabled={checking}>
              <FolderOpen size={16} />
              {t("选择本机 INP", "Select local INP")}
            </button>
          )}
          <button disabled={checking} onClick={() => void read()}>
            <RefreshCw size={14} />
            {t("重新检测", "Recheck")}
          </button>
          <Link to="/setup" target="_blank" rel="noopener noreferrer">{t("一键部署", "One-click setup")} ↗</Link>
          {!ctx && (
            <a href="/abaqus/Start-Solver.zip" download>
              {t("Windows 免安装求解包", "Portable Windows solver")} ↓
            </a>
          )}
        </div>
        {!ctx && (
          <small>
            {t(
              "实验室电脑已有 Python 3.9+ 和 Abaqus 时，解压免安装包，双击 Start-Solver.cmd，再授权本机助手。",
              "For a lab PC with Python 3.9+ and Abaqus, extract the portable ZIP, double-click Start-Solver.cmd, then pair the local assistant.",
            )}
          </small>
        )}
        <p className="it-muted">
          {t(
            "在求解电脑上选择已核对的 .inp。同目录放 sensor_mapping.json 和 measured.json。也可在选好模型后导入实测。",
            "Choose a reviewed .inp on the solver computer beside sensor_mapping.json and measured.json. You can also add measurements after selecting a model.",
          )}
        </p>
        {ctx && !ctx.codex && !ctx.claude && !remote && (
          <p>
            {t(
              "本机可以只运行 Abaqus。连接另一台电脑的 AI，或使用数值搜索。",
              "This machine can run Abaqus alone. Connect your AI on another computer or use numerical search.",
            )}
          </p>
        )}
        <Connection
          {...{ remote, t }}
          setRemote={(peer) => {
            selectedPeer.current = peer;
            setRemote(peer);
            const next = peer?.agent ?? (ctx?.codex ? "codex" : ctx?.claude ? "claude" : "numeric");
            advise(next);
            setDemoAdvisor(next);
            confirm(false);
          }}
        />
        {c && (
          <>
            <strong>
              {c.deck} · {c.channels.length} {t("测点", "channels")} · {c.pairs} {t("组桥面配对", "deck pairs")}
            </strong>
            {c.mapping && <p className="it-note">{c.mapping}</p>}
            <details>
              <summary>{t("查看通道与模型标识", "Inspect channels and model ID")}</summary>
              <div className="it-table">
                <table>
                  <thead>
                    <tr>
                      <th>{t("测点", "Channel")}</th>
                      <th>{t("节点", "Node")}</th>
                      <th>DOF</th>
                      <th>{t("对侧", "Pair")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.nodes.map((node, i) => {
                      const pair = c.edgePairs.find((edge) => edge.includes(i));
                      const partner = pair ? c.channels[pair[0] === i ? pair[1] : pair[0]] : "—";
                      return (
                        <tr key={i}>
                          <th>{c.channels[i]}</th>
                          <td>
                            {node.instance ? node.instance + "." : ""}
                            {node.node}
                          </td>
                          <td>{node.dof}</td>
                          <td>{partner}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <code>{c.source}</code>
            </details>
            <label>
              {t("实测数据", "Measurements")} · {m?.name ?? t("未选择", "None")}{" "}
              {uploaded
                ? t("（已导入）", "(imported)")
                : local
                  ? t("（本机）", "(local)")
                  : measurement
                    ? t("（项目）", "(project)")
                    : ""}
              <input
                type="file"
                disabled={checking}
                accept=".json"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  const n = ++requestId.current;
                  confirm(false);
                  setUpload(undefined);
                  badFile(true);
                  show("");
                  setChecking(true);
                  try {
                    if (file.size > 2000000) throw Error();
                    const data = measurementSchema.parse(JSON.parse((await file.text()).replace(/^\uFEFF/, "")));
                    if (n === requestId.current) {
                      setUpload({ name: file.name, data });
                      badFile(false);
                    }
                  } catch {
                    show("reading");
                  } finally {
                    setChecking(false);
                  }
                }}
              />
            </label>
            {missing.length > 0 && <p role="alert">{describe("mapping", t)} {missing.map((s) => s.name).join(", ")}</p>}
            {m?.data.notes && m.data.notes !== c.mapping && <p>{m.data.notes}</p>}
            <div className="it-fields" onChange={() => confirm(false)}>
              <label>
                {t("可调材料 · 弹性模量 E", "Material · Young’s modulus E")}
                <select value={material} onChange={(e) => choose(e.target.value)}>
                  <option value="">{t("选择材料", "Choose material")}</option>
                  {Object.keys(c.materials).map((key) => (
                    <option key={key} value={key}>
                      {key}
                    </option>
                  ))}
                </select>
              </label>
              {aiSelect(advisor, advise)}
              <label>
                {t("围绕初值 ± %", "Bounds ± %")}
                <input type="number" min={1} max={20} value={percent} onChange={(e) => limitPct(e.target.value)} />
              </label>
              <label>
                {t("最多复算轮数", "Maximum trials")}
                <input type="number" min={1} max={8} value={max} onChange={(e) => maxSet(e.target.value)} />
              </label>
            </div>
            {!!original && (
              <p>
                {t("原始 E", "Original E")} {number(original)} · {t("限值", "Bounds")} {number(lower)} – {number(upper)}{" "}
                {t("（沿用 INP 单位）", "(INP units)")}
              </p>
            )}
            {advisor !== "numeric" && (
              <p>
                {t(
                  "仅向所选 AI 提交归一化候选值、误差与 MAC，无需传输图纸或 INP。",
                  "Only normalized candidates, errors and MAC go to the selected AI. Drawings and INP stay local.",
                )}
              </p>
            )}
            {invalidBounds && <p role="alert">{t("范围需为 1–20%，复算轮数需为 1–8 的整数。", "Use 1–20% and a whole number of trials from 1 to 8.")}</p>}
            <label className="it-check">
              <input type="checkbox" checked={ack} onChange={(e) => confirm(e.target.checked)} />
              {t(
                "已核对 INP、单位、实测与测点映射，确认只调整所选材料。我同意运行基准作业 R0。",
                "I verified the INP, units, measurements and mapping, and approve R0 with only the selected material adjustable.",
              )}
            </label>
            <button
              className="it-primary"
              disabled={locked || checking || !ack || !ctx.abaqus || !m || !material || missing.length > 0 || invalidBounds}
              onClick={() => start(false)}
            >
              <Play size={16} />
              {t("运行 Abaqus 基准分析", "Run Abaqus baseline")}
            </button>
          </>
        )}
      </div>
      <div className="it-box it-demo">
        <h3>{t("先试一次审批流程", "Try the approval flow")}</h3>
        <p>
          {t(
            "用双侧弹簧质量系统和合成目标体验提案、复算及自动停止。示例不调用 Abaqus，也不会更改工程。",
            "Use a coupled mass–spring model and synthetic targets to try proposal review and automatic stopping. No Abaqus job or project changes.",
          )}
        </p>
        {aiSelect(demoAdvisor, setDemoAdvisor)}
        {demoAdvisor !== "numeric" && (
          <small>
            {t("将向所选 AI 提交合成误差与候选值。", "Synthetic residuals and candidates go to your selected AI.")}
          </small>
        )}
        <button disabled={locked || checking} onClick={() => start(true)}>
          <Play size={16} />
          {t("启动合成演示", "Run synthetic demo")}
        </button>
        <p className="it-muted">
          {t(
            "逐阶要求 |频率误差| < 5% 且 MAC > 0.8。六阶全部满足才会通过。",
            "Every mode must meet |frequency error| < 5% and MAC > 0.8. All six must pass.",
          )}
        </p>
      </div>
    </div>
  );
}
