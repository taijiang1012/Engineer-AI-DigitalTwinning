import { useLanguage } from "../design/Language";
import React from "react";
import { sameCase } from "./beamResultSchema";
import { displacementComparison, type AnalysisReport } from "./analysis";
export function compatibleFindings(
  before: AnalysisReport,
  after: AnalysisReport,
) {
  if (
    before.status !== "completed" || after.status !== "completed" ||
    before.bridgeId !== after.bridgeId ||
    (before.analysis?.source === "browser-beam-fe" && (
      !before.analysis.beam || !after.analysis?.beam ||
      !sameCase(before.analysis.beam.case, after.analysis.beam.case)
    )) ||
    before.analysis?.source !== after.analysis?.source ||
    before.analysis?.source === "demonstration"
  )
    return [];
  return (after.analysis?.findings || []).flatMap((a) => {
    const matches = before.analysis?.findings.filter(
      (b) =>
        b.componentId === a.componentId &&
        b.metric === a.metric &&
        b.context?.step === a.context?.step &&
        b.context?.loadCase === a.context?.loadCase &&
        b.context?.frame === a.context?.frame &&
        b.context?.instance === a.context?.instance &&
        b.context?.setType === a.context?.setType &&
        b.context?.setName === a.context?.setName &&
        b.context?.field === a.context?.field,
    );
    const b = matches?.length === 1 ? matches[0] : undefined;
    if (
      !a.componentId ||
      !b ||
      a.actual === null ||
      b.actual === null ||
      !a.context?.loadCase ||
      !a.context.step ||
      a.context.frame === undefined
    )
      return [];
    return [
      {
        before: b,
        after: a,
        beforeMm: displacementComparison(b).actualMm!,
        afterMm: displacementComparison(a).actualMm!,
      },
    ];
  });
}
export function BeamPlot({
  report,
  baseline,
}: {
  report: AnalysisReport;
  baseline?: AnalysisReport;
}) {
  const { t } = useLanguage();
  const beam = report.analysis?.beam,
    previous = baseline?.analysis?.beam;
  if (!beam) return null;
  const max = Math.max(
      0.00001,
      ...beam.displacementMm.map(Math.abs),
      ...(previous?.displacementMm.map(Math.abs) || []),
    ),
    L = Math.max(beam.length, previous?.length || 0),
    scale = 80 / max;
  const points = (b: typeof beam) =>
    b.stations
      .map(
        (x, i) => 35 + (x / L) * 630 + "," + (50 - b.displacementMm[i] * scale),
      )
      .join(" ");
  return (
    <figure className="fe-plot">
      <svg
        viewBox="0 0 700 170"
        role="img"
        aria-label={
          baseline ? t("修改前后位移曲线对比") : t("未变形参考线与计算后的梁位移")
        }
      >
        <line
          x1="35"
          y1="50"
          x2="665"
          y2="50"
          stroke="#7c8fa9"
          strokeDasharray="6 5"
        />
        {previous && (
          <polyline
            points={points(previous)}
            fill="none"
            stroke="#a384d9"
            strokeWidth="3"
          />
        )}
        <polyline
          points={points(beam)}
          fill="none"
          stroke="#2477bc"
          strokeWidth="3"
        />
        <text x="35" y="158" fill="currentColor" fontSize="13">
          0 m
        </text>
        <text x="610" y="158" fill="currentColor" fontSize="13">
          {L.toFixed(2)} m
        </text>
      </svg>
      <figcaption>
        {t("虚线：未变形参考 · 蓝线：当前计算")}{previous ? t(" · 紫线：基准计算") : ""}
        {t("。竖向显示自动放大（")}{scale.toFixed(1)} {t(" px/mm），纵横比例不同。")}</figcaption>
    </figure>
  );
}
export default function ResultComparison({
  report,
  archives,
  baselineId,
  onBaseline,
}: {
  report: AnalysisReport | null;
  archives: AnalysisReport[];
  baselineId: number;
  onBaseline: (n: number) => void;
}) {
  const { t } = useLanguage();
  const baseline = archives[baselineId];
  const matches =
    report && baseline ? compatibleFindings(baseline, report) : [];
  return (
    <section className="fe-comparison">
      <h3>{t("修改前后，对照同一工况。")}</h3>
      <p>
        {t("先保存一次计算作为基准，修改参数后重新计算。相同构件、指标、分析步、帧及荷载说明才会进行数值对比。")}</p>
      <label>
        {t("基准报告")}<select
          value={baselineId}
          onChange={(e) => onBaseline(Number(e.target.value))}
        >
          {!archives.length && <option value={0}>{t("暂无历史计算")}</option>}
          {archives.map((r, i) => (
            <option key={i} value={i}>
              {t("模型 v")}{r.revision} ·{" "}
              {r.analysis?.generatedAt
                ? new Date(r.analysis.generatedAt).toLocaleString()
                : t("导入报告")}{" "}
              · {r.analysis?.source}
            </option>
          ))}
        </select>
      </label>
      {!report ? (
        <p className="fe-notice">{t("请先完成一次分析。")}</p>
      ) : !baseline ? (
        <p className="fe-notice">
          {t("修改构件并重新分析后，上一次报告会自动保留为基准。不会替修改后的模型沿用旧结果。")}</p>
      ) : !matches.length ? (
        <p className="fe-notice">
          {t("两份报告的工况、指标或构件映射不可比较，请核对后重新计算。")}</p>
      ) : (
        <>
          <p>
            {t("基准 v")}{baseline.revision} {t(" / 当前报告 v")}{report.revision} {t(" · 数值统一为 mm")}</p>
          <div className="fe-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t("构件")}</th>
                  <th>{t("基准位移")}</th>
                  <th>{t("重算位移")}</th>
                  <th>{t("差值（重算 − 基准）")}</th>
                </tr>
              </thead>
              <tbody>
                {matches.map((m) => (
                  <tr key={m.after.id}>
                    <td>{m.after.componentId}</td>
                    <td>{m.beforeMm.toPrecision(5)}</td>
                    <td>{m.afterMm.toPrecision(5)}</td>
                    <td>{(m.afterMm - m.beforeMm).toPrecision(5)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {report.analysis?.beam && baseline.analysis?.beam && (
            <BeamPlot report={report} baseline={baseline} />
          )}
          <p>
            {t("位移变化不等于整体安全性结论。尺寸或材料改变后，应结合其他指标与工程规范复核。")}</p>
        </>
      )}
    </section>
  );
}
