import { useLanguage } from "../design/Language";
import React, { useEffect, useState } from "react";
import type { ModelSession } from "./engine";
import { ambiguousGirderSpan, beamCaseSchema, beamReport, type BeamCase } from "./beamFE";
import { reportFreshness, type AnalysisReport } from "./analysis";
import ResultComparison, { BeamPlot } from "./ResultComparison";
import { caseKey, readCase, sameCase } from "./beamResultSchema";
import "./fea.css";

export default function FEAWorkspace({
  session,
  report,
  archives,
  blocked,
  onReport,
  onAbaqus,
  onChoose,
  onMaterial,
  children,
  initialMode = "compute",
  onCaseChange,
  demo = false,
}: {
  session: ModelSession;
  report: AnalysisReport | null;
  archives: AnalysisReport[];
  blocked: boolean;
  onReport: (r: AnalysisReport) => void;
  onAbaqus: () => void;
  onChoose: (id: string) => void;
  onMaterial: (id: string) => void;
  children: React.ReactNode;
  initialMode?: "compute" | "reports";
  onCaseChange?: (value: BeamCase) => void;
  demo?: boolean;
}) {
  const { locale, t } = useLanguage();
  const [initialCase] = useState(() => readCase(session.bridgeId));
  const [mode, setMode] = useState<"compute" | "compare" | "reports">(initialMode),
    [componentId, setComponentId] = useState(initialCase?.componentId || ""),
    [load, setLoad] = useState(String(initialCase?.load ?? 10)),
    [support, setSupport] = useState<BeamCase["support"]>(initialCase?.support || "pinned"),
    [elements, setElements] = useState(initialCase?.elements ?? 20),
    [ack, setAck] = useState(false),
    [error, setError] = useState(""),
    [caseStorageError, setCaseStorageError] = useState(""),
    [busy, setBusy] = useState(false),
    [baseline, setBaseline] = useState(0);
  const candidates = session.components.filter((c) =>
      ["deck", "girder"].includes(c.kind),
    ),
    part =
      candidates.find((c) => c.id === componentId) ||
      candidates.find((c) => c.id === session.selected) ||
      candidates[0];
  const ambiguous = !!part && ambiguousGirderSpan(part);
  useEffect(() => {
    if (demo || !part) return;
    const next = { componentId: part.id, load: Number(load), support, elements };
    onCaseChange?.(next);
    const parsed = beamCaseSchema.safeParse(next);
    if (!parsed.success || parsed.data.load < 0.0001 || ![10, 20, 40].includes(parsed.data.elements)) return;
    try {
      localStorage.setItem(caseKey(session.bridgeId), JSON.stringify(parsed.data));
      setCaseStorageError("");
    } catch {
      setCaseStorageError("工况设置未能保存到浏览器。切换页面前请记下当前荷载、支承和单元数。");
    }
  }, [session.bridgeId, part?.id, load, support, elements, demo, onCaseChange]);
  useEffect(() => {
    // Case persistence never carries acceptance across a model/case change.
    setAck(false);
    setError("");
  }, [session.bridgeId, session.revision, componentId, part?.id, load, support, elements]);
  const run = () => {
    setError("");
    if (blocked || busy || demo || ambiguous || session.status !== "completed") return;
    if (!ack) {
      setError("请先确认等效梁假设及荷载定义。");
      return;
    }
    if (!part) {
      setError("当前模型没有可用的主梁或桥面构件，请使用 Abaqus 三维分析。");
      return;
    }
    setBusy(true);
    try {
      const r = beamReport(session, {
        componentId: part.id,
        load: Number(load),
        support,
        elements,
      });
      onReport(r);
      setBaseline(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "求解失败");
    } finally {
      setBusy(false);
    }
  };
  const current = report && reportFreshness(report, session).state === "current";
  const beam = report?.analysis?.beam;
  const mismatch = beam && !sameCase(beam.case, {
    componentId: part?.id || "", load: Number(load), support, elements,
  });
  const supportLabels = {
    pinned: t("两端简支"), fixed: t("两端固结"), cantilever: t("左端固结 / 右端自由"),
  };
  return (
    <section className="fe-workspace" aria-label={t("有限元分析工作区")}>
      {session.components.some(c => c.section) && <p role="note">{locale === "en"
        ? "Detailed sections are for 3D review and GLB export. The simplified analysis does not model individual plates or bearing contact."
        : "精细截面用于三维核对和 GLB 导出。简化分析未模拟各板件及支座接触。"}</p>}
      <header>
        <div>
          <h2>{t("有限元分析")}</h2>
        </div>
        <nav aria-label={t("分析功能")}>
          {!demo && ([
            ["compute", "工况设置"],
            ["compare", "前后对比"],
            ["reports", "分析报告"],
          ] as const).map(([v, label]) => (
            <button
              key={v}
              aria-pressed={mode === v}
              onClick={() => setMode(v)}
            >
              {t(label)}
            </button>
          ))}
        </nav>
      </header>
      {mismatch && mode === "reports" && <p className="fe-notice" role="status">
        {locale === "en" ? "The inputs differ from the last run. Recalculate before reviewing results." : "所选构件或工况与上次计算不同，请重新计算后再查阅确认。"}
      </p>}
      {mode === "compute" ? (
        <div className="fe-grid">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run();
            }}
          >
            <h3>{t("矩形等效梁 · 线弹性静力")}</h3>
            <details className="sc-analysis-scope">
              <summary>{t("计算范围与假设")}</summary>
              <p>
                {t("单构件 Euler–Bernoulli 矩形等效梁。线弹性、小变形；不包含整桥三维、接触、开裂或稳定分析。")}</p>
            </details>
            <label>
              {t("分析构件")}<select
                value={part?.id || ""}
                onChange={(e) => {
                  setComponentId(e.target.value);
                  setAck(false);
                }}
              >
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {t(c.name)} · {c.id}{ambiguousGirderSpan(c) ? (locale === "en" ? " · Check axis" : " · 需核对轴向") : ""}
                  </option>
                ))}
              </select>
            </label>
            {ambiguous && <p className="fe-notice" role="alert">
              {locale === "en"
                ? "This solver requires a longitudinal beam with its span along X. Check the member direction and dimensions, or use the Abaqus model."
                : "此计算要求纵向跨度沿 X 轴。请核对梁的轴向和尺寸，或使用 Abaqus 模型。"}
            </p>}
            {!part && <p className="fe-notice">{t("当前模型没有可用的主梁或桥面构件，请使用 Abaqus 三维分析。")}</p>}
            {part && (
              <>
                <dl>
                  <div>
                    <dt>{t("长度 / 宽 / 高")}</dt>
                    <dd>
                      {part.parameters.length} / {part.parameters.width} /{" "}
                      {part.parameters.height} m
                    </dd>
                  </div>
                  <div>
                    <dt>{t("弹性模量")}</dt>
                    <dd>
                      {part.parameters.elasticModulus.toLocaleString()} MPa
                    </dd>
                  </div>
                </dl>
                <button
                  type="button"
                  className="fe-text"
                  onClick={() => onChoose(part.id)}
                >
                  {t("核对或修改此构件参数")}</button>
              </>
            )}
            <label>
              {t("支承条件")}<select
                value={support}
                onChange={(e) => {
                  setSupport(e.target.value as BeamCase["support"]);
                  setAck(false);
                }}
              >
                <option value="pinned">{t("两端简支")}</option>
                <option value="fixed">{t("两端固结")}</option>
                <option value="cantilever">{t("左端固结 / 右端自由")}</option>
              </select>
            </label>
            <label>
              {t("总均布线荷载（kN/m，向下）")}<input
                type="number"
                step="any"
                min="0.0001"
                max="10000"
                required
                value={load}
                onChange={(e) => {
                  setLoad(e.target.value);
                  setAck(false);
                }}
              />
            </label>
            <label>
              {t("梁单元数")}<select
                value={elements}
                onChange={(e) => setElements(Number(e.target.value))}
              >
                {[10, 20, 40].map((n) => (
                  <option key={n} value={n}>
                    {n} {t(" 个单元 / ")}{n + 1} {t(" 个节点")}</option>
                ))}
              </select>
            </label>
            {part && (
              <label className="fe-check">
                <input
                  type="checkbox"
                  checked={!!part.materialConfirmed}
                  disabled={blocked || part.materialConfirmed || session.status !== "completed"}
                  onChange={() => {
                    if (!part.materialConfirmed) onMaterial(part.id);
                  }}
                />
                {t("我已核对本构件的材料参数来源")}</label>
            )}
            <label className="fe-check">
              <input
                type="checkbox"
                checked={ack}
                onChange={(e) => setAck(e.target.checked)}
              />
              {t("我接受单根等效梁假设；荷载由我填写，包含所需自重，不自动叠加。")}</label>
            {error && (
              <p className="fe-notice" role="alert">
                {t(error)}
              </p>
            )}
            {caseStorageError && <p className="fe-notice" role="status">{caseStorageError}</p>}
            <button
              className="fe-primary"
              disabled={!part || ambiguous || blocked || busy || session.status !== "completed"}
            >
              {busy ? t("正在求解…") : t("运行梁有限元分析")}
            </button>
            {session.status !== "completed" && (
              <p>{t("请先完成参数检查与模型装配。")}</p>
            )}
            <button type="button" className="fe-text" onClick={onAbaqus}>
              {t("整桥三维分析：导出到 Abaqus")}</button>
          </form>
          <div className="fe-current">
            <h3>{report ? t("最近一次分析") : t("分析结果将在这里出现")}</h3>
            {report ? (
              <>
                <p className="fe-notice">
                  {mismatch ? t("工况已变化，请重新计算。") : report.status !== "completed" ? t("运行未确认完成")
                    : report.analysis?.source === "demonstration" ? t("交互示例 · 非真实计算")
                    : current
                    ? t("报告与当前模型一致")
                    : t("模型已修改，需重新计算。以下仅为旧结果。")}
                </p>
                {beam && <dl className="fe-run-data">
                  <div><dt>{t("分析构件")}</dt><dd>{beam.case.componentId} · v{report.revision}</dd></div>
                  <div><dt>{t("支承条件")}</dt><dd>{supportLabels[beam.case.support]}</dd></div>
                  <div><dt>{t("梁单元数")}</dt><dd>{beam.case.elements}</dd></div>
                  <div><dt>{locale === "en" ? "Line load" : "均布线荷载"}</dt><dd>{beam.case.load} kN/m</dd></div>
                  <div><dt>{locale === "en" ? "Vertical reactions (L / R)" : "竖向反力（左 / 右）"}</dt><dd>{beam.reactionsKN.map(v => Number(v.toPrecision(6))).join(" / ")} kN</dd></div>
                </dl>}
                <details className="sc-analysis-scope">
                  <summary>{t("报告来源与计算范围")}</summary>
                  <p>{t(report.message)}</p>
                </details>
                <div className="fe-metrics">
                  {report.analysis?.findings.slice(0, 2).map((f) => (
                    <div key={f.id}>
                      <span>{f.componentId} {t(" · 位移")}</span>
                      <strong>
                        {f.actual?.toPrecision(5) ?? t("未提供")} {f.unit}
                      </strong>
                    </div>
                  ))}
                  {report.analysis?.beam && (
                    <div>
                      <span>{t("截面极纤维最大弯曲应力")}</span>
                      <strong>
                        {report.analysis.beam.stressMPa.toPrecision(5)} MPa
                      </strong>
                    </div>
                  )}
                </div>
                <BeamPlot report={report} />
                <button
                  className="fe-secondary"
                  onClick={() => setMode("compare")}
                >
                  {t("查看修改前后对比")}</button>
              </>
            ) : (
              <>
                <div className="fe-empty">
                  {t("模型完成后，设置工况并运行求解；也可导入本地 Abaqus 结果。")}</div>
                <button className="fe-secondary" onClick={onAbaqus}>
                  {t("本地 Abaqus 分析")}</button>
              </>
            )}
          </div>
        </div>
      ) : mode === "compare" && (!current || mismatch) && report ? (
        <p className="fe-notice">
          {mismatch ? (locale === "en" ? "Return to load setup to recalculate." : "请返回工况设置重新计算。") : t("当前模型已改变，请重新分析后再比较；旧结果仍可在报告页回看。")}</p>
      ) : mode === "compare" ? (
        <ResultComparison
          report={report}
          archives={archives}
          baselineId={baseline}
          onBaseline={setBaseline}
        />
      ) : (
        children
      )}
    </section>
  );
}
