import { useLanguage } from "../design/Language";
import { useState } from "react";
import { AlertCircle, CheckCircle2, Crosshair, FileUp, FlaskConical, RefreshCw, Sparkles } from "lucide-react";
import { Dialog } from "../phase1/shared";
import type { ModelSession } from "./engine";
import { displacementComparison, reportFreshness, resolveFinding, type AnalysisFinding, type AnalysisReport } from "./analysis";
import "./analysis.css";

export function formatValue(value: number | null) {
  return value === null ? "未提供" : new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 6 }).format(value);
}
function findingLabel(finding: AnalysisFinding) {
  const comparison = displacementComparison(finding);
  return comparison.exceeded === null ? "待补充" : comparison.exceeded ? "超过目标" : "未超过目标";
}

export default function AnalysisPanel({ session, report, caseChanged = false, activeId, onFinding, onImport, onDemo, onAbaqus, error }: {
  session: ModelSession; report: AnalysisReport | null; caseChanged?: boolean; activeId: string | null;
  onFinding: (finding: AnalysisFinding) => void; onImport: (file: File) => void;
  onDemo: () => void; onAbaqus: () => void; onTree?: () => void; error: string;
}) {
  const { t } = useLanguage();
  const freshness = report ? reportFreshness(report, session) : null;
  const current = !caseChanged && report?.status === "completed" && freshness?.state === "current";
  const stale = caseChanged || freshness?.state === "stale";
  const statusLabel = report?.status === "failed" ? "运行未确认完成" : !report ? "尚未导入结果" : stale ? "需要重新计算" : current ? "与当前模型一致" : "结果待核对";
  return <aside className="m-analysis-panel" aria-label={t("分析结果")}>
    <div className="a-results-toolbar">
      <div className="a-results-heading"><h2>{t("分析结果")}</h2><span className={"a-results-status " + (current ? "current" : report ? "warning" : "")} role="status">
        {stale ? <RefreshCw size={13}/> : current ? <CheckCircle2 size={13}/> : null}{t(statusLabel)}
      </span>{report && <span className="a-result-count">{report.analysis?.findings.length || 0} {t(" 条结果")}</span>}</div>
      <div className="a-import-actions">
        <label className="m-button secondary a-upload"><FileUp size={16}/>{t("导入报告")}<input type="file" accept=".json,application/json" aria-label={t("导入分析结果报告")} onChange={(event) => {
            const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) onImport(file);
          }}/>
        </label>
        <button className="a-text-button" onClick={onAbaqus}>{t("如何获取报告")}</button>
      </div>
    </div>
    <div className={"a-scroll " + (report ? "a-has-report" : "")}>
      {error && <p className="a-notice warning" role="alert">{t(error)}</p>}
      {!report ? <div className="a-empty"><Crosshair size={28}/><h3>{t("让结果找到部件")}</h3>
        <p>{t("导入包含构件编号的 Abaqus 报告，即可查看数值、定位模型并向 AI 提问。")}</p>
        <button className="m-button secondary" onClick={onDemo}><FlaskConical size={16}/>{t("体验联动示例")}</button>
        <small>{t("示例使用独立模型，不改变当前工作。")}</small>
      </div> : <>
        <div className="a-report-summary">
          {freshness?.state !== "current" && <div className="a-notice warning a-stale-notice"><strong>{stale ? t("需要重新计算") : t("此报告暂不能关联模型")}</strong><p>{t(freshness?.reason ?? "")}</p><small>{t("旧数值仅供回看，不代表修改后的模型。")}</small></div>}
          <div className={"a-report-meta " + (report.analysis?.source === "demonstration" ? "demo" : "")}>
            <strong>{report.analysis?.source === "demonstration" ? t("交互示例 · 非真实计算") : report.status === "completed" && report.analysis?.source==="browser-beam-fe" ? t("简化梁有限元求解完成") : report.status === "completed" ? t("已导入运行报告") : t("运行未确认完成")}</strong>
            <span>{report.bridgeId} {t(" · 报告 v")}{report.revision} {t(" / 当前 v")}{session.revision}</span>
            <p>{t(report.message)}</p>
          </div>
          <button className="a-text-button" onClick={onDemo}>{t("重新体验示例")}</button>
        </div>
        {!report.analysis?.findings.length ? <p className="a-notice">{t("这份报告只有运行状态，没有可定位的部件结果。请按新版运行说明导出位移结果及构件映射。")}</p> : <div className="a-findings" aria-label={t("计算结果列表")}>
          {report.analysis.findings.map((finding) => {
            const { component } = resolveFinding(finding, session);
            const located = !!component && current && report.status === "completed";
            const label = report.status === "failed" ? "运行未确认完成" : stale ? "旧结果 · 需要重新计算" : !current ? "待核对结果" : component ? findingLabel(finding) : "暂未定位";
            return <button key={finding.id} className={"a-finding " + (activeId === finding.id ? "active " : "") + (stale ? "stale" : "")}
              aria-pressed={activeId === finding.id} onClick={() => onFinding(finding)}>
              <span className="a-finding-top"><span>{t(label)}</span><span>{finding.componentId || t("无构件编号")}</span></span>
              <strong>{t(finding.title)}</strong>
              <span className="a-finding-values"><span>{t("位移 ")}<b>{formatValue(finding.actual)} {finding.actual === null ? "" : finding.unit}</b></span><span>{t("目标 ")}{formatValue(finding.limit)} {finding.limit === null ? "" : finding.unit}</span></span>
              <span className="a-finding-action">{located ? <Crosshair size={14}/> : <AlertCircle size={14}/>}{located ? t("定位部件 · 右侧查看详情") : stale ? t("查看旧结果与失效原因") : !current ? t("查看报告核对说明") : t("查看未定位原因")}</span>
            </button>;
          })}
        </div>}
      </>}
    </div>
  </aside>;
}

export function AnalysisDetail({ report, finding, session, disabled, onLocate, onData, onSuggest }: {
  report: AnalysisReport; finding: AnalysisFinding; session: ModelSession; disabled: boolean;
  onLocate: () => void; onData: () => void; onSuggest: () => void;
}) {
  const { formatMessage, t } = useLanguage();
  const [showCause, setShowCause] = useState(false);
  const freshness = reportFreshness(report, session);
  const resolution = resolveFinding(finding, session);
  const usable = report.status === "completed" && freshness.state === "current" && !!resolution.component;
  const comparison = displacementComparison(finding);
  return <section className="a-detail" aria-label={t("所选分析结果")}>
    <span className="m-overline">{freshness.state === "stale" ? t("旧计算结果 · 需要重新计算") : report.analysis?.source === "demonstration" ? t("示例结果 · 未执行求解") : t("所选计算结果")}</span>
    <h3>{t(finding.title)}</h3>
    <dl className="a-measurements"><div><dt>{t("位移")}</dt><dd>{formatValue(finding.actual)} {finding.actual === null ? "" : finding.unit}</dd></div>
      <div><dt>{finding.limitSource === "user" ? t("用户补充目标") : t("设定目标")}</dt><dd>{formatValue(finding.limit)} {finding.limit === null ? "" : finding.unit}</dd></div></dl>
    <p className="a-comparison">{finding.actual === null ? t("未提供可用计算值，无法判断是否超过目标。") : finding.limit === null ? t("尚未填写目标值，无法判断是否超过目标。") : comparison.exceeded ? t("这条记录的位移超过设定目标。") : t("这条记录的位移未超过设定目标；其他指标仍需核查。")}</p>
    <p className="a-provenance">{finding.context?.step ? formatMessage("分析步：{0}", finding.context.step) : t("未提供分析步")}{finding.context?.frame !== undefined ? formatMessage(" · 帧 {0}", finding.context.frame) : ""}<br/>{finding.context?.loadCase || t("未提供工况说明")}</p>
    {!usable && report.status !== "failed" && <p className="a-notice warning"><AlertCircle size={16}/>{t(freshness.state !== "current" ? freshness.reason : resolution.reason)} {t(" 当前不关联其他部件的参数。")}</p>}
    {report.status === "failed" && <p className="a-notice warning">{t("运行未确认完成，提取数值仅供核查。")}</p>}
    {finding.supplement && <div className="a-notice"><strong>{t("用户补充")}</strong><span>{finding.supplement.loadCaseNote || t("未补充工况说明")}</span><p>{finding.supplement.note}</p><small>{t("原始计算工况保持不变。")}</small></div>}
    <div className="a-detail-actions">
      <button className="m-button secondary" onClick={() => setShowCause(!showCause)} aria-expanded={showCause}>{t("查看原因")}</button>
      <button className="m-button secondary" disabled={!usable || disabled} onClick={onData}>{t("补充数据")}</button>
      <button className="m-button primary" disabled={!usable || disabled} onClick={onSuggest}><Sparkles size={15}/>{t("让 AI 提出建议")}</button>
      {usable && <button className="a-text-button" disabled={disabled} onClick={onLocate}>{t("在模型中定位")}</button>}
    </div>
    {showCause && <div className="a-cause"><strong>{t("目前能确认的依据")}</strong><p>{finding.detail || t("报告没有提供原因说明。")}</p>
      <p>{t("位移数值不能单独确定原因。可结合荷载、支承与连接、截面和材料设置继续核查；AI 建议会携带这条结果和对应参数。")}</p>
      {finding.context?.instance && <p>{t("实例：")}{finding.context.instance} {t(" · 集合：")}{finding.context.setName || t("未提供")}</p>}
    </div>}
  </section>;
}

export function SupplementDialog({ finding, onSave, onClose }: {
  finding: AnalysisFinding; onSave: (limit: number, loadCase: string, note: string) => void; onClose: () => void;
}) {
  const { t } = useLanguage();
  const [limit, setLimit] = useState(finding.limit === null ? "" : String(finding.limit));
  const [loadCase, setLoadCase] = useState(finding.supplement?.loadCaseNote || "");
  const [note, setNote] = useState(finding.supplement?.note || "");
  const [error, setError] = useState("");
  return <Dialog title={t("补充这条结果的数据")} subtitle={t(finding.title)} onClose={onClose}>
    <form className="a-supplement" onSubmit={(event) => { event.preventDefault(); const value = Number(limit);
      if (!limit.trim() || !Number.isFinite(value) || value <= 0 || !Number.isFinite(value * (finding.unit === "m" ? 1000 : 1))) { setError("请输入大于 0 的有效目标值，并核对单位。"); return; }
      onSave(value, loadCase.trim(), note.trim());
    }}>
      <p>{t("填写你采用的目标和已知信息。保存后会重新比较当前记录，并随 AI 请求一起提供；不会改变模型或计算值。")}</p>
      <label>{t("位移目标（")}{finding.unit}）<input type="number" step="any" value={limit} onChange={(e) => setLimit(e.target.value)} required/></label>
      <label>{t("工况补充说明（不改变原始计算工况）")}<input value={loadCase} maxLength={200} onChange={(e) => setLoadCase(e.target.value)} placeholder={t("例如：静载工况，荷载来源…")}/></label>
      <label>{t("补充说明")}<textarea value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={t("目标依据、已知的边界条件或待核查数据")} rows={3}/></label>
      {error && <p role="alert">{t(error)}</p>}
      <div className="a-detail-actions"><button type="button" className="m-button secondary" onClick={onClose}>{t("取消")}</button><button className="m-button primary" type="submit">{t("保存补充数据")}</button></div>
    </form>
  </Dialog>;
}
