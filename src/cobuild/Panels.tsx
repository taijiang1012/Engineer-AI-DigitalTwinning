import { useMemo, useState } from "react";
import { CalibrationLab } from "../calibration/CalibrationLab";
import { Check, FileUp, Pencil, X } from "lucide-react";
import { ComparisonCharts, example } from "../projects/ModeComparison";
import { compareModes, modeLabels } from "../projects/modalCalibration";
import type { CoBuildAgent } from "./agent";
import { prepareModalFile, simulate, solverUses, type Copy, type Difference, type ModalFiles } from "./iteration";
import type { Component } from "./model";
import type { Session } from "./session";
import { paramNames } from "./parameters";

type Props = { agent: CoBuildAgent; s: Session; T: Copy };
const fieldName = (key: string, T: Copy) => (paramNames[key] ? T(...paramNames[key]) : key);
const choices: Record<string, string[]> = { type: ["pin", "roller"], concrete: ["lightweight", "normal"] };

export function ChangeTable({ rows, T }: { rows: Difference[]; T: Copy }) {
  return (
    <div className="cb-table-wrap">
      <table className="cb-table">
        <thead>
          <tr>
            <th>{T("构件与参数", "Component / parameter")}</th>
            <th>{T("修改前", "Before")}</th>
            <th>{T("修改后", "After")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id + "-" + r.key}>
              <th>
                {r.id} · {fieldName(r.key, T)}
              </th>
              <td>{r.before ?? "—"}</td>
              <td>{r.after ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Field({
  field,
  value,
  onChange,
  label,
}: {
  field: string;
  value: string | number;
  onChange: (v: number | string) => void;
  label: string;
}) {
  if (choices[field])
    return (
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {choices[field].map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    );
  return (
    <input
      aria-label={label}
      type="number"
      step="any"
      required
      defaultValue={value}
      onChange={(e) => onChange(e.target.valueAsNumber)}
    />
  );
}

export function ManualForm({ agent, s, T, c }: { c: Component } & Props) {
  const [editing, edit] = useState(false);
  const [params, set] = useState<Component["params"]>({});
  const changed = Object.fromEntries(Object.entries(params).filter(([k, v]) => c.params[k] !== v));
  const editable = Object.entries(c.params).filter(([key, v]) => typeof v === "number" || choices[key]);
  if (!editing)
    return (
      <button disabled={s.status === "running"} onClick={() => edit(true)}>
        <Pencil size={14} />
        {s.status === "running" ? T("暂停后编辑", "Pause to edit") : T("编辑参数", "Edit parameters")}
      </button>
    );
  return (
    <form
      className="cb-edit"
      onSubmit={(e) => {
        e.preventDefault();
        agent.proposeEdit(c.id, changed);
      }}
    >
      {editable.map(([k, v]) => (
        <label key={k}>
          <span>{fieldName(k, T)}</span>
          <Field label={fieldName(k, T)} field={k} value={v} onChange={(value) => set({ ...params, [k]: value })} />
        </label>
      ))}
      <div className="cb-controls">
        <button className="cb-primary" disabled={!Object.keys(changed).length || s.status === "running"}>
          {T("预览修改", "Preview edit")}
        </button>
        <button
          type="button"
          onClick={() => {
            edit(false);
            set({});
          }}
        >
          {T("取消", "Cancel")}
        </button>
      </div>
    </form>
  );
}

export function ReviewCard({ agent, s, T }: Props) {
  const proposal = s.proposal!;
  const blocks = proposal.amended ?? proposal.blocks;
  const { changes, next } = useMemo(() => simulate(s, proposal), [s, proposal]);
  const ids = [...new Set(changes.map((row) => row.id))];
  const visual = changes.filter(
    (row) =>
      !solverUses(
        next.model.components.find((c) => c.id === row.id) ?? s.model.components.find((c) => c.id === row.id),
        row.key,
      ),
  );
  const [ack, acknowledge] = useState(false);
  const restore = proposal.source === "restore";
  const group = ids.length > 1;
  const version = s.runs.length;
  const approvals =
    proposal.source === "agent"
      ? T("AI 修改建议", "AI proposal")
      : restore
        ? T("恢复版本", "Restore version") + " V" + (proposal.restoreIndex! + 1)
        : T("审核修改", "Review changes");
  return (
    <section className="cb-review" aria-label={approvals}>
      <h3>{approvals}</h3>
      <p>
        {group ? ids.length + T(" 个构件", " components") : ids[0]} ·{" "}
        {version ? "V" + version + " → V" + (version + 1) : T("装配中", "Assembly")}
      </p>
      {!!proposal.blocks.length && (
        <p>{String(proposal.blocks[0].input.reason ?? proposal.blocks[0].input.note ?? "")}</p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          agent.decide(true, ack);
        }}
      >
        <div className="cb-diffs">
          {changes.map((row) => {
            const index = blocks.findIndex(
              (b) =>
                b.input.id === row.id &&
                b.name === "update_component" &&
                Object.hasOwn(b.input.params as object, row.key),
            );
            const label = row.id + " · " + fieldName(row.key, T);
            return (
              <div className="cb-diff" key={row.id + "-" + row.key}>
                <b>{label}</b>
                <span>{row.before ?? "—"} →</span>
                {index >= 0 && (typeof row.after === "number" || choices[row.key]) ? (
                  <Field
                    field={row.key}
                    label={label}
                    value={(blocks[index].input.params as Component["params"])[row.key]}
                    onChange={(value) => {
                      acknowledge(false);
                      agent.amend(
                        blocks.map((b, i) =>
                          index === i
                            ? {
                                ...b,
                                input: { ...b.input, params: { ...(b.input.params as object), [row.key]: value } },
                              }
                            : b,
                        ),
                      );
                    }}
                  />
                ) : (
                  <strong>{row.after ?? "—"}</strong>
                )}
              </div>
            );
          })}
        </div>
        {!!visual.length && (
          <p className="cb-caution">
            {T(
              "以下字段不直接参与二维计算，请另核对关联荷载及截面。",
              "These fields do not directly enter the 2D solver. Check loads and section properties separately.",
            )}{" "}
            {[...new Set(visual.map((r) => fieldName(r.key, T)))].join(", ")}
          </p>
        )}
        <p>
          {version
            ? T(
                "批准后将保留原版，复算三个静力工况。新版本需单独提供模态结果。",
                "Approval preserves the original and recalculates three static cases. Modal results must be supplied separately.",
              )
            : T("批准后更新装配草稿，组装完成后计算。", "Approval updates this draft. Analysis follows assembly.")}
        </p>
        {group && (
          <label className="cb-ack">
            <input type="checkbox" checked={ack} onChange={(e) => acknowledge(e.target.checked)} />
            {T("确认以上全部构件", "Confirm all listed components")}
          </label>
        )}
        {proposal.error && (
          <p role="alert">
            {T("未应用，原模型已保留。", "Not applied. Original retained. ")}
            {proposal.error}
          </p>
        )}
        <div className="cb-controls">
          <button type="submit" disabled={group && !ack} className="cb-primary">
            <Check size={16} />
            {version ? T("批准并复算", "Approve & recalculate") : T("批准修改", "Approve edit")}
          </button>
          <button type="button" onClick={() => agent.decide(false)}>
            <X size={16} />
            {T("拒绝", "Reject")}
          </button>
        </div>
      </form>
    </section>
  );
}

function ModeExample({ T }: { T: Copy }) {
  const files = useMemo(example, []);
  const [visible, show] = useState(false);
  return (
    <details className="cb-mode-example" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>{T("查看合成示例与 JSON 模板", "Synthetic example and JSON templates")}</summary>
      {visible && (
        <>
          <p>
            {T(
              "下图仅演示比较方法。合成数据独立展示，不会写入本项目。",
              "The example uses synthetic data and is kept separate from your project.",
            )}
          </p>
          <div className="cb-controls">
            {Object.values(files).map((file, i) => (
              <a
                key={file.name}
                download={"synthetic-" + file.name + ".json"}
                href={"data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(file.data, null, 2))}
              >
                {
                  [
                    T("实测模板", "Measurement template"),
                    T("初版模板", "Baseline template"),
                    T("修改版模板", "Revised template"),
                  ][i]
                }
              </a>
            ))}
          </div>
          <ComparisonCharts {...files} labels={["R0", "R1"]} />
        </>
      )}
    </details>
  );
}

export function ModePanel({
  s,
  T,
  agent,
  current,
  base,
  project,
}: Props & { current: number; base: number; project: { id: string; name: string } }) {
  const [error, fail] = useState("");
  const [pending, wait] = useState(false);
  const [candidate, stage] = useState<{ modal: ModalFiles; name: string; version?: number }>();
  const measure = s.modal?.measured;
  const files = s.modal?.byVersion ?? {};
  const solution = files[current],
    initial = files[base];
  const report = useMemo(() => measure && solution && compareModes(measure.data, solution.data), [measure, solution]);
  const original = useMemo(() => measure && initial && compareModes(measure.data, initial.data), [measure, initial]);
  async function attach(file: File, n?: number) {
    wait(true);
    fail("");
    try {
      if (file.size > (n ? 20_000_000 : 2_000_000)) throw Error();
      const text = await file.text();
      const latest = agent.getState();
      const modal = prepareModalFile(latest, file.name, text, n);
      if (n || latest.modal?.measured) stage({ modal, name: file.name, version: n });
      else agent.setModal(modal, file.name);
    } catch (e) {
      fail(
        e instanceof Error && e.message === "revision"
          ? T("结果与目标版本不符，原数据未变。", "Result belongs to another revision. Previous data retained.")
          : T(
              "导入失败，请检查 JSON 格式、大小、测点名称及桥面两侧配对。原数据未变。",
              "Import failed. Check JSON, size, channel names and deck pairs. Previous data retained.",
            ),
      );
    } finally {
      wait(false);
    }
  }
  const upload = (title: string, n?: number) => (
    <label className="cb-file">
      <b>
        <FileUp size={15} />
        {title}
      </b>
      <span>{(n ? files[n] : measure)?.name ?? (n ? "modes.json · 20 MB" : "V1–V3 / T1–T3 · JSON · 2 MB")}</span>
      <input
        type="file"
        disabled={pending || !!candidate}
        accept=".json,application/json"
        aria-label={title}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void attach(file, n);
        }}
      />
    </label>
  );
  return (
    <section className="cb-analysis cb-modal">
      <CalibrationLab
        key={project.id + "-" + current}
        scope={{
          key: project.id + "-" + current,
          name: project.name,
          version: current,
          fingerprint: s.runs[current - 1].results.TL.fingerprint,
        }}
        measurement={measure}
        onSaved={(cycle) => {
          const latest = cycle.rounds.at(-1);
          agent.note("modal_iteration", {
            series: cycle.id,
            version: current,
            source: cycle.input.origin,
            stage: cycle.phase,
            reason: cycle.reason,
            round: latest?.index,
            passed: latest?.passed,
            job: latest?.job,
            proposal: cycle.proposals.at(-1),
          });
        }}
      />
      <h3>{T("手动关联外部振型", "Attach external modes manually")}</h3>
      <p>
        {T(
          "实测数据由项目共享，外部振型按模型版本保存。二维静力复算不会产生模态数据。",
          "Measurements are shared. Attach external modes to each version. The 2D static solver does not generate modes.",
        )}
      </p>
      <ModeExample T={T} />
      {upload(T("项目实测", "Project measurements"))}
      <div className="cb-files">
        {base > 0 && upload(T("基准", "Baseline") + " V" + base, base)}
        {upload(T("计算结果", "Solver output") + " V" + current, current)}
      </div>
      {candidate && (
        <div className="cb-notice" role="group" aria-label={T("确认关联", "Confirm attachment")}>
          <b>{candidate.name}</b>
          <p>
            {candidate.version
              ? T(
                  "请核对外部计算文件来源。确认后将更新以下版本的振型数据",
                  "Verify the external solver source. Confirm to update mode shapes for",
                ) +
                " V" +
                candidate.version
              : T("替换项目实测数据并重新核对所有版本？", "Replace project measurements and re-evaluate all versions?")}
          </p>
          <div className="cb-controls">
            <button
              className="cb-primary"
              onClick={() => {
                agent.setModal(candidate.modal, candidate.name, candidate.version);
                stage(undefined);
              }}
            >
              {T("确认关联", "Confirm attachment")}
            </button>
            <button onClick={() => stage(undefined)}>{T("取消", "Cancel")}</button>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <p>
        {T(
          "逐阶核对频率绝对误差 < 5% 且 MAC > 0.8。",
          "Each mode requires absolute frequency error < 5% and MAC > 0.8.",
        )}
      </p>
      {report && report.state !== "compared" && (
        <p role="alert">{T("测点或桥面配对不匹配。", "Check channel names and deck pairs.")}</p>
      )}
      {report?.state === "compared" && (
        <>
          <strong>
            {report.matches.filter((r) => r.passes).length}/6 {T("阶满足阈值", "modes meet thresholds")}
          </strong>
          <div className="cb-table-wrap">
            <table className="cb-table">
              <thead>
                <tr>
                  {[
                    T("目标", "Target"),
                    T("实测 Hz", "Measured Hz"),
                    T("计算 Hz", "FE Hz"),
                    T("误差", "Error"),
                    "MAC",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {modeLabels.map((label) => {
                  const row = report.matches.find((r) => r.label === label);
                  return (
                    <tr key={label}>
                      <th>{label}</th>
                      {row ? (
                        <>
                          <td>{row.measuredHz.toFixed(3)}</td>
                          <td>{row.calculatedHz.toFixed(3)}</td>
                          <td>{(row.relativeError * 100).toFixed(2)}%</td>
                          <td>{row.mac.toFixed(3)}</td>
                        </>
                      ) : (
                        <td colSpan={4}>—</td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {original && original.state !== "compared" && (
            <p role="alert">{T("基准版与实测的测点不匹配。", "Baseline channels do not match measurements.")}</p>
          )}
          {original?.state === "compared" && (
            <ComparisonCharts
              measured={measure}
              initial={initial}
              revised={solution}
              labels={["V" + base, "V" + current]}
            />
          )}
        </>
      )}
    </section>
  );
}
