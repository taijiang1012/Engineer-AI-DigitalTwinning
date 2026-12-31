import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, BookOpen, CheckCircle2, Download, ExternalLink, Info, RotateCcw } from "lucide-react";
import { useLanguage } from "../design/Language";
import {
  EMPTY_REFERENCE_INPUT,
  evaluateReferences,
  exportReferenceCsv,
  extractModelHints,
  type BridgeMaterial,
  type BridgeSpanUnit,
  type BridgeType,
  type BridgeUse,
  type DeflectionInputUnit,
  type ReferenceEvalRow,
  type ReferenceInput,
  type SupportCondition,
} from "./reference";
import type { StoredResultRecord } from "./types";

function storageKeyForBridge(bridgeId: string): string {
  return `smartbridge-reference-input-v1:${bridgeId}`;
}

function loadReferenceInput(bridgeId: string): ReferenceInput {
  try {
    const raw = localStorage.getItem(storageKeyForBridge(bridgeId));
    if (!raw) return { ...EMPTY_REFERENCE_INPUT };
    const parsed = JSON.parse(raw) as Partial<ReferenceInput>;
    return { ...EMPTY_REFERENCE_INPUT, ...parsed };
  } catch {
    return { ...EMPTY_REFERENCE_INPUT };
  }
}

function saveReferenceInput(bridgeId: string, input: ReferenceInput): void {
  try {
    localStorage.setItem(storageKeyForBridge(bridgeId), JSON.stringify(input));
  } catch {
    // ignore storage quota errors
  }
}

function downloadCsv(filename: string, content: string): void {
  const blob = new Blob(["\uFEFF" + content], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ReferenceCompareView({
  bridgeId,
  activeRecord,
}: {
  bridgeId: string;
  activeRecord?: StoredResultRecord;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const pick = (zh: string, e: string) => (en ? e : zh);

  const [input, setInput] = useState<ReferenceInput>(() => loadReferenceInput(bridgeId));
  const [savedAt, setSavedAt] = useState<string>("");

  useEffect(() => {
    setInput(loadReferenceInput(bridgeId));
  }, [bridgeId]);

  const updateField = <K extends keyof ReferenceInput>(key: K, value: ReferenceInput[K]) => {
    setInput((prev) => {
      const next = { ...prev, [key]: value };
      if (key === "spanValue" || key === "spanUnit") {
        next.spanConfirmedFromModel = false;
      }
      saveReferenceInput(bridgeId, next);
      return next;
    });
    setSavedAt(new Date().toLocaleTimeString(en ? "en-US" : "zh-CN", { hour: "2-digit", minute: "2-digit" }));
  };

  const handleReset = () => {
    const empty = { ...EMPTY_REFERENCE_INPUT };
    setInput(empty);
    saveReferenceInput(bridgeId, empty);
    setSavedAt("");
  };

  const res = activeRecord && activeRecord.result.modes.length > 0 ? activeRecord.result : null;
  const hints = useMemo(() => extractModelHints(res), [res]);

  const applyModelSpan = () => {
    if (hints.suggestedSpanValue === null || !hints.suggestedSpanUnit) return;
    setInput((prev) => {
      const next: ReferenceInput = {
        ...prev,
        spanValue: String(hints.suggestedSpanValue),
        spanUnit: hints.suggestedSpanUnit!,
        spanConfirmedFromModel: true,
      };
      saveReferenceInput(bridgeId, next);
      return next;
    });
  };

  const evaluation = useMemo(() => evaluateReferences(input, res), [input, res]);

  const versionLabel = activeRecord
    ? `${activeRecord.label}${activeRecord.taskVersion ? ` (${activeRecord.taskVersion})` : ""}`
    : pick("未选择结果版本", "No result version selected");

  const handleExportCsv = () => {
    const csv = exportReferenceCsv(evaluation, versionLabel, en);
    const safeBridge = bridgeId.replace(/[^a-zA-Z0-9_-]/g, "_");
    downloadCsv(`reference-compare-${safeBridge}.csv`, csv);
  };

  const applicabilityBadge = (row: ReferenceEvalRow) => {
    if (row.notApplicable) {
      return <span className="ar-badge">{pick("不适用", "Not applicable")}</span>;
    }
    if (row.applicability === "applicable") {
      return <span className="ar-badge pass">{pick("适用", "Applicable")}</span>;
    }
    if (row.applicability === "out_of_range") {
      return <span className="ar-badge warn">{pick("超出适用范围", "Out of range")}</span>;
    }
    return <span className="ar-badge">{pick("信息不足", "Insufficient info")}</span>;
  };

  const verifiedBadge = (row: ReferenceEvalRow) =>
    row.entry.verificationStatus === "verified" ? (
      <span className="ar-badge syn">
        <CheckCircle2 size={11} />
        {pick("已核实", "Verified")}
      </span>
    ) : (
      <span className="ar-badge warn">{pick("未核实", "Unverified")}</span>
    );

  return (
    <div className="ar-ref-root" data-testid="reference-compare-view">
      {/* Disclaimer banner */}
      <div className="ar-ref-disclaimer" role="note" data-testid="reference-disclaimer">
        <AlertTriangle size={16} />
        <div>
          <strong>{pick("仅作合理性参考，不能作为验收依据", "For plausibility reference only — cannot be used as acceptance criteria")}</strong>
          <p>
            {pick(
              "经验公式与规范频段仅用于初步核查模型量级是否合理，本页面不输出通过/不通过（pass/fail）结论。活载挠度限值（L/800）仅能与活载挠度比较，不能与自重挠度比较。",
              "Empirical formulas and code bands are strictly for plausibility checks; this page never reports pass/fail verdicts. The L/800 limit applies only to live-load deflection, never self-weight deflection.",
            )}
          </p>
        </div>
      </div>

      {/* Bound result version header */}
      <div className="ar-panel ar-ref-meta">
        <div>
          <h3>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <BookOpen size={17} />
              {pick("与经验值 / 规范对比", "Comparison with Empirical & Code References")}
            </span>
            <button
              type="button"
              className="ar-btn"
              data-testid="reference-export-csv"
              onClick={handleExportCsv}
            >
              <Download size={14} />
              {pick("导出 CSV", "Export CSV")}
            </button>
          </h3>
          <p className="ar-solve-sub" data-testid="reference-bound-version">
            {pick("当前绑定结果版本：", "Bound result version: ")}
            <strong>{versionLabel}</strong>
            {activeRecord?.modelSha256 ? ` · SHA-256 ${activeRecord.modelSha256.slice(0, 8)}` : ""}
            {savedAt ? pick(` · 输入已于 ${savedAt} 保存到本浏览器`, ` · Inputs saved locally at ${savedAt}`) : pick(" · 输入自动保存在本浏览器该桥记录中", " · Inputs auto-save to this browser for this bridge")}
          </p>
        </div>
      </div>

      {/* User inputs panel */}
      <section className="ar-panel" aria-label={pick("桥梁与对比参数输入", "Bridge & comparison inputs")}>
        <h3>
          <span>{pick("工程师输入（未输入时不计算）", "Engineer inputs (blank fields are not computed)")}</span>
          <button type="button" className="ar-btn" onClick={handleReset}>
            <RotateCcw size={13} />
            {pick("清空输入", "Clear inputs")}
          </button>
        </h3>

        <div className="ar-ref-grid">
          <div className="ar-ref-field">
            <label htmlFor="ref-span">{pick("主跨跨径 L", "Main span L")}</label>
            <div className="ar-ref-inline">
              <input
                id="ref-span"
                type="number"
                step="any"
                min="0"
                className="ar-input"
                data-testid="ref-span-input"
                placeholder={pick("请输入跨径", "Enter span")}
                value={input.spanValue}
                onChange={(e) => updateField("spanValue", e.target.value)}
              />
              <select
                aria-label={pick("跨径单位", "Span unit")}
                className="ar-select"
                data-testid="ref-span-unit"
                value={input.spanUnit}
                onChange={(e) => updateField("spanUnit", e.target.value as BridgeSpanUnit)}
              >
                <option value="m">m</option>
                <option value="ft">ft</option>
                <option value="in">in</option>
                <option value="mm">mm</option>
              </select>
            </div>
            {input.spanConfirmedFromModel && (
              <small className="ar-ref-hint-ok">{pick("由模型得到（已由工程师确认）", "Derived from model (confirmed by engineer)")}</small>
            )}
            {evaluation.spanMeters !== null && (
              <small className="ar-ref-hint">
                {pick(`换算：${evaluation.spanMeters.toFixed(3)} m`, `Converted: ${evaluation.spanMeters.toFixed(3)} m`)}
              </small>
            )}
            {hints.suggestedSpanValue !== null && hints.suggestedSpanUnit && !input.spanConfirmedFromModel && (
              <div className="ar-ref-model-hint">
                <span className="ar-badge syn">{pick("由模型得到", "From model")}</span>
                <span>
                  {pick(
                    `X 方向包围盒长度约 ${hints.suggestedSpanValue} ${hints.suggestedSpanUnit}（这是模型总长；多跨桥请改填主跨）`,
                    `Model X-extent ≈ ${hints.suggestedSpanValue} ${hints.suggestedSpanUnit} (total model length; for several spans enter the main span)`,
                  )}
                </span>
                <button type="button" className="ar-btn" data-testid="ref-confirm-model-span" onClick={applyModelSpan}>
                  {pick("确认采用", "Confirm & use")}
                </button>
              </div>
            )}
          </div>

          <div className="ar-ref-field">
            <label htmlFor="ref-type">{pick("桥型", "Bridge type")}</label>
            <select
              id="ref-type"
              className="ar-select"
              data-testid="ref-bridge-type"
              value={input.bridgeType}
              onChange={(e) => updateField("bridgeType", e.target.value as BridgeType)}
            >
              <option value="">{pick("请选择…", "Select…")}</option>
              <option value="girder">{pick("梁桥", "Girder")}</option>
              <option value="box-girder">{pick("箱梁桥", "Box girder")}</option>
              <option value="truss">{pick("桁架桥", "Truss")}</option>
              <option value="arch">{pick("拱桥", "Arch")}</option>
              <option value="cable-stayed">{pick("斜拉桥", "Cable-stayed")}</option>
              <option value="suspension">{pick("悬索桥", "Suspension")}</option>
              <option value="other">{pick("其他", "Other")}</option>
            </select>
          </div>

          <div className="ar-ref-field">
            <label htmlFor="ref-use">{pick("用途", "Bridge use")}</label>
            <select
              id="ref-use"
              className="ar-select"
              data-testid="ref-bridge-use"
              value={input.bridgeUse}
              onChange={(e) => updateField("bridgeUse", e.target.value as BridgeUse)}
            >
              <option value="">{pick("请选择…", "Select…")}</option>
              <option value="highway">{pick("公路桥", "Highway")}</option>
              <option value="pedestrian">{pick("人行桥", "Pedestrian")}</option>
              <option value="highway-pedestrian">{pick("公路兼人行桥", "Highway + pedestrian")}</option>
              <option value="railway">{pick("铁路桥", "Railway")}</option>
              <option value="other">{pick("其他", "Other")}</option>
            </select>
          </div>

          <div className="ar-ref-field">
            <label htmlFor="ref-material">{pick("主要材料", "Primary material")}</label>
            <select
              id="ref-material"
              className="ar-select"
              value={input.material}
              onChange={(e) => updateField("material", e.target.value as BridgeMaterial)}
            >
              <option value="">{pick("请选择…", "Select…")}</option>
              <option value="prestressed-concrete">{pick("预应力混凝土", "Prestressed concrete")}</option>
              <option value="reinforced-concrete">{pick("钢筋混凝土", "Reinforced concrete")}</option>
              <option value="steel">{pick("钢结构", "Steel")}</option>
              <option value="composite">{pick("钢-混组合", "Steel-concrete composite")}</option>
              <option value="timber">{pick("木结构", "Timber")}</option>
              <option value="other">{pick("其他", "Other")}</option>
            </select>
          </div>

          <div className="ar-ref-field">
            <label htmlFor="ref-support">{pick("支承形式", "Support condition")}</label>
            <select
              id="ref-support"
              className="ar-select"
              data-testid="ref-support"
              value={input.support}
              onChange={(e) => updateField("support", e.target.value as SupportCondition)}
            >
              <option value="">{pick("请选择…", "Select…")}</option>
              <option value="simply-supported">{pick("简支", "Simply supported")}</option>
              <option value="continuous">{pick("连续", "Continuous")}</option>
              <option value="cantilever">{pick("悬臂", "Cantilever")}</option>
              <option value="fixed">{pick("固结", "Fixed")}</option>
              <option value="other">{pick("其他", "Other")}</option>
            </select>
          </div>

          <div className="ar-ref-field">
            <label htmlFor="ref-vert-mode">{pick("对应竖向一阶模态", "Mapped 1st vertical mode")}</label>
            <select
              id="ref-vert-mode"
              className="ar-select"
              data-testid="ref-vert-mode"
              value={input.pinnedVerticalMode}
              onChange={(e) => updateField("pinnedVerticalMode", e.target.value)}
            >
              <option value="">
                {hints.suggestedVerticalMode
                  ? pick(
                      `自动：M${hints.suggestedVerticalMode.mode} · ${hints.suggestedVerticalMode.freqHz.toFixed(4)} Hz（待确认）`,
                      `Auto: M${hints.suggestedVerticalMode.mode} · ${hints.suggestedVerticalMode.freqHz.toFixed(4)} Hz`,
                    )
                  : pick("自动建议（当前无模态）", "Auto suggest (no modes)")}
              </option>
              {res?.modes.map((m) => (
                <option key={m.mode} value={String(m.mode)}>
                  M{m.mode} · {m.freqHz.toFixed(4)} Hz{m.isLocal ? pick(" [局部]", " [local]") : ""}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Optional analytical beam inputs */}
        <details className="ar-ref-details">
          <summary>{pick("可选：均匀简支梁解析解参数（EI、m 及来源）", "Optional: Euler-Bernoulli beam inputs (EI, m & sources)")}</summary>
          <div className="ar-ref-grid" style={{ marginTop: 10 }}>
            <div className="ar-ref-field">
              <label htmlFor="ref-ei">{pick("抗弯刚度 EI (N·m²)", "Flexural rigidity EI (N·m²)")}</label>
              <input
                id="ref-ei"
                type="number"
                step="any"
                min="0"
                className="ar-input"
                placeholder="e.g. 2.5e10"
                value={input.eiValue}
                onChange={(e) => updateField("eiValue", e.target.value)}
              />
            </div>
            <div className="ar-ref-field">
              <label htmlFor="ref-ei-src">{pick("EI 数据来源（必填）", "EI source (required)")}</label>
              <input
                id="ref-ei-src"
                type="text"
                className="ar-input"
                placeholder={pick("如：图纸截面计算 / 材性试验", "e.g., Drawing section calc")}
                value={input.eiSource}
                onChange={(e) => updateField("eiSource", e.target.value)}
              />
            </div>
            <div className="ar-ref-field">
              <label htmlFor="ref-mass">{pick("单位长度质量 m (kg/m)", "Mass per length m (kg/m)")}</label>
              <input
                id="ref-mass"
                type="number"
                step="any"
                min="0"
                className="ar-input"
                placeholder="e.g. 8500"
                value={input.massPerLengthValue}
                onChange={(e) => updateField("massPerLengthValue", e.target.value)}
              />
            </div>
            <div className="ar-ref-field">
              <label htmlFor="ref-mass-src">{pick("m 数据来源（必填）", "m source (required)")}</label>
              <input
                id="ref-mass-src"
                type="text"
                className="ar-input"
                placeholder={pick("如：自重清单折算", "e.g., Dead-load takeoff")}
                value={input.massPerLengthSource}
                onChange={(e) => updateField("massPerLengthSource", e.target.value)}
              />
            </div>
          </div>
        </details>

        {/* Optional live-load deflection input */}
        <details className="ar-ref-details">
          <summary>{pick("可选：汽车活载挠度结果（严禁填入自重挠度）", "Optional: Vehicular live-load deflection (NOT self-weight)")}</summary>
          <div className="ar-ref-grid" style={{ marginTop: 10 }}>
            <div className="ar-ref-field">
              <label htmlFor="ref-ll-defl">{pick("活载最大竖向挠度 Δ_LL", "Live-load max vertical deflection Δ_LL")}</label>
              <div className="ar-ref-inline">
                <input
                  id="ref-ll-defl"
                  type="number"
                  step="any"
                  min="0"
                  className="ar-input"
                  data-testid="ref-ll-defl-input"
                  placeholder={pick("无活载结果请留空", "Leave blank if none")}
                  value={input.liveLoadDeflectionValue}
                  onChange={(e) => updateField("liveLoadDeflectionValue", e.target.value)}
                />
                <select
                  aria-label={pick("挠度单位", "Deflection unit")}
                  className="ar-select"
                  value={input.liveLoadDeflectionUnit}
                  onChange={(e) => updateField("liveLoadDeflectionUnit", e.target.value as DeflectionInputUnit)}
                >
                  <option value="mm">mm</option>
                  <option value="in">in</option>
                  <option value="m">m</option>
                </select>
              </div>
            </div>
            <div className="ar-ref-field">
              <label htmlFor="ref-ll-src">{pick("活载结果来源与工况", "Live-load source & case")}</label>
              <input
                id="ref-ll-src"
                type="text"
                className="ar-input"
                placeholder={pick("如：HL-93 设计车+IM=33%", "e.g., HL-93 truck + IM=33%")}
                value={input.liveLoadDeflectionSource}
                onChange={(e) => updateField("liveLoadDeflectionSource", e.target.value)}
              />
            </div>
          </div>
          {res?.selfWeight && (
            <p className="ar-ref-hint" style={{ marginTop: 8 }}>
              <Info size={13} style={{ verticalAlign: "middle", marginRight: 4 }} />
              {pick(
                "检测到当前结果包仅含自重（恒载）静力挠度，系统不会将其代入 AASHTO L/800 比较。",
                "The loaded archive only contains self-weight deflection; it will NOT be compared against AASHTO L/800.",
              )}
            </p>
          )}
        </details>
      </section>

      {/* Comparison cards / table */}
      <section className="ar-panel" aria-label={pick("经验值与规范对比结果", "Reference comparison results")}>
        <h3>
          <span>{pick("参考条目对比结果", "Reference benchmark results")}</span>
          <span style={{ fontSize: 12, fontWeight: 400, opacity: 0.72 }}>
            {pick("无 pass/fail 结论，仅供工程合理性核查", "No pass/fail verdict — plausibility check only")}
          </span>
        </h3>

        <div className="ar-ref-list">
          {evaluation.rows.map((row) => (
            <article key={row.entry.id} className="ar-ref-card" data-testid={`ref-row-${row.entry.id}`}>
              <header className="ar-ref-card-head">
                <div>
                  <h4>{en ? row.entry.titleEn : row.entry.titleZh}</h4>
                  <div className="ar-ref-badges">
                    {verifiedBadge(row)}
                    {applicabilityBadge(row)}
                  </div>
                </div>
                {row.ratio !== null && (
                  <div className="ar-ref-ratio">
                    <small>{pick("模型 / 参考", "Model / Ref")}</small>
                    <strong>{row.ratio.toFixed(3)}×</strong>
                  </div>
                )}
              </header>

              <div className="ar-ref-values">
                <div>
                  <small>{pick("参考值 / 区间", "Reference value / band")}</small>
                  <strong>{en ? row.referenceDisplayEn : row.referenceDisplayZh}</strong>
                </div>
                <div>
                  <small>{pick("本模型相应值", "Model value")}</small>
                  <strong>{en ? row.modelDisplayEn : row.modelDisplayZh}</strong>
                </div>
              </div>

              <p className="ar-ref-reason">{en ? row.reasonEn : row.reasonZh}</p>

              <dl className="ar-ref-citation">
                <div>
                  <dt>{pick("公式 / 阈值", "Formula / threshold")}</dt>
                  <dd><code>{row.entry.formula}</code></dd>
                </div>
                <div>
                  <dt>{pick("单位", "Units")}</dt>
                  <dd>{en ? row.entry.unitsNoteEn : row.entry.unitsNoteZh}</dd>
                </div>
                <div>
                  <dt>{pick("适用范围", "Scope")}</dt>
                  <dd>{en ? row.entry.scopeEn : row.entry.scopeZh}</dd>
                </div>
                <div>
                  <dt>{pick("出处", "Citation")}</dt>
                  <dd>
                    {en ? row.entry.citationEn : row.entry.citationZh} · {row.entry.sourceRef}
                    {row.entry.sourceUrl && (
                      <>
                        {" "}
                        <a href={row.entry.sourceUrl} target="_blank" rel="noreferrer" className="ar-ref-link">
                          {pick("参考链接", "Link")}
                          <ExternalLink size={11} />
                        </a>
                      </>
                    )}
                  </dd>
                </div>
              </dl>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
