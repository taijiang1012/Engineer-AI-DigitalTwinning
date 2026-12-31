import React, { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { useLanguage } from "../design/Language";
import { CATEGORY_LABELS_EN, CATEGORY_LABELS_ZH } from "./classify";
import { compareResults } from "./mac";
import { CumEmChart, FreqCategoryScatter, MacHeatmap } from "./charts";
import ModeViewer3D, { type SharedCameraState } from "./ModeViewer3D";
import type { StoredResultRecord } from "./types";
import {
  displayDeflectionUnitLabel,
  displayForceUnitLabel,
  formatDeflectionWithUnit,
  formatForceWithUnit,
} from "./units";

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

export default function CompareView({
  records,
  baseId,
  compId,
  onChangeBase,
  onChangeComp,
}: {
  records: StoredResultRecord[];
  baseId: string;
  compId: string;
  onChangeBase: (id: string) => void;
  onChangeComp: (id: string) => void;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const pick = (zh: string, e: string) => (en ? e : zh);
  const catLabels = en ? CATEGORY_LABELS_EN : CATEGORY_LABELS_ZH;

  const baseRec = records.find((r) => r.id === baseId) ?? records[0];
  const compRec = records.find((r) => r.id === compId) ?? records[1] ?? records[0];

  const [includeLocalInMac, setIncludeLocalInMac] = useState(false);
  const [selectedPairIdx, setSelectedPairIdx] = useState(0);
  const [dualPlaying, setDualPlaying] = useState(true);
  const [syncCamera, setSyncCamera] = useState(true);
  const [thirdId, setThirdId] = useState<string>("");
  const sharedPhaseRef = useRef(0);
  const sharedCameraRef = useRef<SharedCameraState | null>(null);

  // Drive synchronized phase for side-by-side 3D comparison viewers
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (dualPlaying) {
        sharedPhaseRef.current += dt * 2.2;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [dualPlaying]);

  const cmp = useMemo(() => {
    if (!baseRec || !compRec) return null;
    return compareResults(baseRec.result, compRec.result, baseRec.label, compRec.label);
  }, [baseRec, compRec]);

  const thirdRec = thirdId ? records.find((r) => r.id === thirdId) : undefined;
  const cmpThird = useMemo(() => {
    if (!baseRec || !thirdRec) return null;
    return compareResults(baseRec.result, thirdRec.result, baseRec.label, thirdRec.label);
  }, [baseRec, thirdRec]);

  if (records.length < 2) {
    return (
      <div className="ar-empty">
        <h3>{pick("需要至少两个结果版本才能对比", "Import at least two result versions to compare")}</h3>
        <p>
          {pick(
            "上传第二个 Abaqus results-*.zip 后，即可按节点坐标 + MAC 自动配对模态、查看频率变化、MAC 热图、累计有效质量叠加与双振型并排动画。",
            "Upload a second Abaqus results-*.zip to automatically pair modes by MAC, inspect frequency shifts, MAC heatmap, cumulative effective mass overlay, and synchronized side-by-side animations.",
          )}
        </p>
      </div>
    );
  }

  if (!cmp || !baseRec || !compRec) return null;

  const activePair = cmp.pairs[Math.min(selectedPairIdx, Math.max(0, cmp.pairs.length - 1))];
  const v1Vert = cmp.pairs.find((p) => p.category === "global-vertical");
  const s = cmp.summary;

  const baseUnits = baseRec.result.units;
  const tolUnitLabel = cmp.matchToleranceUnit || (en ? "unknown unit" : "单位未知");
  const forceUnitLabel = displayForceUnitLabel(baseUnits, en);
  const deflUnitLabel = displayDeflectionUnitLabel(baseUnits, en);
  const fmtWt = (v?: number) => (v === undefined ? "—" : formatForceWithUnit(v, baseUnits, 1, en));
  const fmtDefl = (v?: number) => (v === undefined ? "—" : formatDeflectionWithUnit(v, baseUnits, undefined, en));

  const autoSummaryZh = [
    v1Vert
      ? `整体竖弯 ${v1Vert.freqBase.toFixed(2)}→${v1Vert.freqComp.toFixed(2)} Hz（${v1Vert.deltaPct >= 0 ? "+" : ""}${v1Vert.deltaPct.toFixed(1)}%，MAC ${v1Vert.mac.toFixed(3)}）`
      : null,
    `局部外主梁扭转振型由 ${s.baseLocalGirderCount} 阶变为 ${s.compLocalGirderCount} 阶`,
    `Z 向累计有效质量 ${fmtPct(s.baseCumEmZ)}→${fmtPct(s.compCumEmZ)}`,
    `共同匹配节点 ${cmp.matchedNodeCount.toLocaleString()} 个（容差 ${cmp.matchTolerance.toFixed(cmp.matchTolerance < 1 ? 4 : 2)} ${tolUnitLabel}）`,
  ]
    .filter(Boolean)
    .join("；") + "。";

  const autoSummaryEn = [
    v1Vert
      ? `Global vertical bending ${v1Vert.freqBase.toFixed(2)}→${v1Vert.freqComp.toFixed(2)} Hz (${v1Vert.deltaPct >= 0 ? "+" : ""}${v1Vert.deltaPct.toFixed(1)}%, MAC ${v1Vert.mac.toFixed(3)})`
      : null,
    `Local girder torsion modes changed from ${s.baseLocalGirderCount} to ${s.compLocalGirderCount}`,
    `Cumulative Z effective mass ${fmtPct(s.baseCumEmZ)}→${fmtPct(s.compCumEmZ)}`,
    `${cmp.matchedNodeCount.toLocaleString()} matched nodes (tol ${cmp.matchTolerance.toFixed(cmp.matchTolerance < 1 ? 4 : 2)} ${tolUnitLabel})`,
  ]
    .filter(Boolean)
    .join("; ") + ".";

  const macRowIdx = includeLocalInMac
    ? baseRec.result.modes.map((_, i) => i)
    : cmp.baseGlobalIndices;
  const macColIdx = includeLocalInMac
    ? compRec.result.modes.map((_, i) => i)
    : cmp.compGlobalIndices;

  const baseActiveIdx = activePair
    ? baseRec.result.modes.findIndex((m) => m.mode === activePair.baseMode.mode)
    : 0;
  const compActiveIdx = activePair
    ? compRec.result.modes.findIndex((m) => m.mode === activePair.compMode.mode)
    : 0;
  const thirdPair = activePair && cmpThird
    ? cmpThird.pairs.find((p) => p.baseMode.mode === activePair.baseMode.mode)
    : undefined;
  const thirdActiveIdx = thirdPair && thirdRec
    ? thirdRec.result.modes.findIndex((m) => m.mode === thirdPair.compMode.mode)
    : -1;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Selectors */}
      <div className="ar-panel" style={{ padding: "12px 16px" }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 14 }}>
          <label className="ar-version-bar">
            <span>{pick("基准版本：", "Baseline:")}</span>
            <select className="ar-select" value={baseRec.id} onChange={(e) => onChangeBase(e.target.value)}>
              {records.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}{r.result.isSynthetic ? pick(" (合成测试数据)", " (synthetic)") : ""}
                </option>
              ))}
            </select>
          </label>
          <span style={{ opacity: 0.6 }}>vs</span>
          <label className="ar-version-bar">
            <span>{pick("对比版本：", "Comparison:")}</span>
            <select className="ar-select" value={compRec.id} onChange={(e) => onChangeComp(e.target.value)}>
              {records.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}{r.result.isSynthetic ? pick(" (合成测试数据)", " (synthetic)") : ""}
                </option>
              ))}
            </select>
          </label>
          {records.length >= 3 && (
            <>
              <span style={{ opacity: 0.6 }}>vs</span>
              <label className="ar-version-bar">
                <span>{pick("第三版本（可选）：", "3rd version (optional):")}</span>
                <select
                  className="ar-select"
                  data-testid="ar-compare-third-select"
                  value={thirdId}
                  onChange={(e) => setThirdId(e.target.value)}
                >
                  <option value="">{pick("不显示", "None")}</option>
                  {records.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}{r.result.isSynthetic ? pick(" (合成测试数据)", " (synthetic)") : ""}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {compRec.result.isSynthetic && (
            <span className="ar-badge syn">
              {pick("对比版本为合成派生测试数据（非真实计算）", "Comparison is synthetic test data")}
            </span>
          )}
        </div>
      </div>

      {/* Auto Summary Banner */}
      <div className="ar-summary-banner">
        <strong>{pick("自动对比摘要：", "Summary: ")}</strong>
        {en ? autoSummaryEn : autoSummaryZh}
        {cmp.unitsMismatch && (
          <div style={{ marginTop: 6, fontSize: 12.5, opacity: 0.9 }}>
            {pick(
              `提示：两版单位制不同（${baseRec.result.units.system ?? baseRec.result.units.length} vs ${compRec.result.units.system ?? compRec.result.units.length}），坐标、重量与挠度已按物理量换算至基准单位制后再比较。`,
              `Note: unit systems differ (${baseRec.result.units.system ?? baseRec.result.units.length} vs ${compRec.result.units.system ?? compRec.result.units.length}); coordinates, weight, and deflection were converted to the baseline unit system before comparison.`,
            )}
          </div>
        )}
        {cmp.unitsUnknown && (
          <div style={{ marginTop: 6, fontSize: 12.5, color: "#f59e0b" }}>
            {pick(
              "警告：至少一个结果版本单位未知，已禁用跨单位重量/挠度直接对比。",
              "Warning: at least one result has unknown units; direct weight/deflection comparison is disabled.",
            )}
          </div>
        )}
      </div>

      {/* Small KPI comparison table */}
      <div className="ar-panel">
        <h3>{pick("静力与整体指标对比", "Static & Global Summary")}</h3>
        <div className="ar-table-wrap">
          <table className="ar-table">
            <thead>
              <tr>
                <th>{pick("指标", "Metric")}</th>
                <th className="num">{baseRec.label}</th>
                <th className="num">{compRec.label}</th>
                <th className="num">{pick("变化", "Delta")}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{pick(`总重 (${forceUnitLabel})`, `Total weight (${forceUnitLabel})`)}</td>
                <td className="num">{fmtWt(s.baseWeight)}</td>
                <td className="num">{fmtWt(s.compWeight)}</td>
                <td className="num">
                  {!cmp.unitsUnknown && s.baseWeight && s.compWeight ? `${(((s.compWeight - s.baseWeight) / s.baseWeight) * 100).toFixed(2)}%` : "—"}
                </td>
              </tr>
              <tr>
                <td>{pick(`竖向反力合计 RF3 (${forceUnitLabel})`, `Reaction sum RF3 (${forceUnitLabel})`)}</td>
                <td className="num">{fmtWt(s.baseRf3)}</td>
                <td className="num">{fmtWt(s.compRf3)}</td>
                <td className="num">
                  {!cmp.unitsUnknown && s.baseRf3 && s.compRf3 ? `${(((s.compRf3 - s.baseRf3) / s.baseRf3) * 100).toFixed(2)}%` : "—"}
                </td>
              </tr>
              <tr>
                <td>{pick(`最大竖向挠度 U3 (${deflUnitLabel})`, `Max vertical deflection U3 (${deflUnitLabel})`)}</td>
                <td className="num">{fmtDefl(s.baseMaxU3)}</td>
                <td className="num">{fmtDefl(s.compMaxU3)}</td>
                <td className="num">
                  {!cmp.unitsUnknown && s.baseMaxU3 && s.compMaxU3 ? `${(((s.compMaxU3 - s.baseMaxU3) / Math.abs(s.baseMaxU3)) * 100).toFixed(2)}%` : "—"}
                </td>
              </tr>
              <tr>
                <td>{pick("局部外主梁扭转阶数", "Local girder torsion modes")}</td>
                <td className="num">{s.baseLocalGirderCount}</td>
                <td className="num">{s.compLocalGirderCount}</td>
                <td className="num">{s.compLocalGirderCount - s.baseLocalGirderCount}</td>
              </tr>
              <tr>
                <td>{pick("累计有效质量 X / Y / Z", "Cumulative EM X / Y / Z")}</td>
                <td className="num">{fmtPct(s.baseCumEmX)} / {fmtPct(s.baseCumEmY)} / {fmtPct(s.baseCumEmZ)}</td>
                <td className="num">{fmtPct(s.compCumEmX)} / {fmtPct(s.compCumEmY)} / {fmtPct(s.compCumEmZ)}</td>
                <td className="num">—</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Pairing table + MAC Heatmap */}
      <div className="ar-compare-charts">
        <div className="ar-panel">
          <h3>
            <span>{pick("频率配对表（按 MAC 自动配对）", "Frequency Pairing (MAC-matched)")}</span>
            <span className="ar-badge">{cmp.pairs.length} {pick("对", "pairs")}</span>
          </h3>
          <div className="ar-table-wrap" style={{ maxHeight: 340 }}>
            <table className="ar-table">
              <thead>
                <tr>
                  <th>{pick("基准", "Base")}</th>
                  <th className="num">f₁ (Hz)</th>
                  <th>{pick("对比", "Comp")}</th>
                  <th className="num">f₂ (Hz)</th>
                  <th className="num">Δf%</th>
                  <th className="num">MAC</th>
                  <th>{pick("类别", "Category")}</th>
                </tr>
              </thead>
              <tbody>
                {cmp.pairs.map((p, idx) => (
                  <tr
                    key={`${p.baseMode.mode}-${p.compMode.mode}`}
                    className={idx === selectedPairIdx ? "selected" : undefined}
                    onClick={() => setSelectedPairIdx(idx)}
                  >
                    <td>M{p.baseMode.mode}</td>
                    <td className="num">{p.freqBase.toFixed(4)}</td>
                    <td>M{p.compMode.mode}</td>
                    <td className="num">{p.freqComp.toFixed(4)}</td>
                    <td className={`num ${p.deltaPct > 0.05 ? "ar-delta-up" : p.deltaPct < -0.05 ? "ar-delta-down" : ""}`}>
                      {p.deltaPct >= 0 ? "+" : ""}{p.deltaPct.toFixed(2)}%
                    </td>
                    <td className="num">{p.mac.toFixed(3)}</td>
                    <td>
                      <span className={`ar-cat-pill ar-cat-${p.category}`}>{catLabels[p.category]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(cmp.unmatchedBase.length > 0 || cmp.unmatchedComp.length > 0) && (
            <p style={{ fontSize: 12.5, margin: "10px 0 0", opacity: 0.85 }}>
              {cmp.unmatchedBase.length > 0 && (
                <span>
                  {pick(
                    `未配对（仅在基准中出现，对比版本中消失）：${cmp.unmatchedBase.length} 阶（含局部振型 ${cmp.unmatchedBase.filter((m) => m.isLocal).length} 阶）。`,
                    `Unmatched in baseline (disappeared): ${cmp.unmatchedBase.length} (${cmp.unmatchedBase.filter((m) => m.isLocal).length} local). `,
                  )}
                </span>
              )}
              {cmp.unmatchedComp.length > 0 && (
                <span>
                  {pick(
                    `未配对（仅在对比中出现）：${cmp.unmatchedComp.length} 阶。`,
                    `Unmatched in comparison (new): ${cmp.unmatchedComp.length}.`,
                  )}
                </span>
              )}
            </p>
          )}
        </div>

        <div className="ar-panel">
          <h3>
            <span>{pick("MAC 矩阵热图", "MAC Matrix Heatmap")}</span>
            <label className="ar-toggle-label">
              <input
                type="checkbox"
                checked={includeLocalInMac}
                onChange={(e) => setIncludeLocalInMac(e.target.checked)}
              />
              {pick("包含局部振型", "Include local modes")}
            </label>
          </h3>
          <MacHeatmap
            matrix={cmp.macMatrix}
            baseModes={baseRec.result.modes}
            compModes={compRec.result.modes}
            baseIndices={macRowIdx}
            compIndices={macColIdx}
            locale={locale}
            onSelectPair={(bi, ci) => {
              const found = cmp.pairs.findIndex(
                (p) =>
                  p.baseMode.mode === baseRec.result.modes[bi].mode &&
                  p.compMode.mode === compRec.result.modes[ci].mode,
              );
              if (found >= 0) setSelectedPairIdx(found);
            }}
          />
        </div>
      </div>

      {/* Overlay charts */}
      <div className="ar-compare-charts">
        <div className="ar-panel">
          <h3>{pick("有效质量累计曲线叠加", "Cumulative Effective Mass Overlay")}</h3>
          <CumEmChart base={baseRec.result} comp={compRec.result} locale={locale} />
        </div>
        <div className="ar-panel">
          <h3>{pick("频率-类别散点对照", "Frequency by Category")}</h3>
          <FreqCategoryScatter base={baseRec.result} comp={compRec.result} locale={locale} />
        </div>
      </div>

      {/* Synchronized side-by-side 3D viewers */}
      {(activePair || thirdRec) && (
        <div className="ar-panel">
          <h3>
            <span>
              {activePair ? (
                <>
                  {pick(thirdRec ? "三版振型并排动画：" : "双版振型并排动画：", thirdRec ? "3-way Mode Animation: " : "Side-by-side Mode Animation: ")}
                  M{activePair.baseMode.mode} ({activePair.freqBase.toFixed(3)} Hz) ↔ M{activePair.compMode.mode} ({activePair.freqComp.toFixed(3)} Hz)
                </>
              ) : (
                pick("模型不可直接配对振型（无共同匹配节点或无有效 MAC 配对）", "Models are not directly mode-comparable (no matched nodes or valid MAC pairs)")
              )}
            </span>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                className="ar-btn"
                data-testid="ar-sync-camera-btn"
                onClick={() => setSyncCamera((v) => !v)}
              >
                {syncCamera ? pick("同步镜头：开", "Sync camera: On") : pick("同步镜头：关", "Sync camera: Off")}
              </button>
              <button type="button" className="ar-btn" onClick={() => setDualPlaying((p) => !p)}>
                {dualPlaying ? <Pause size={14} /> : <Play size={14} />}
                {dualPlaying ? pick("同步暂停", "Pause all") : pick("同步播放", "Play all")}
              </button>
            </div>
          </h3>
          {cmp.matchedNodeCount === 0 && (
            <p style={{ fontSize: 12.5, color: "#b45309", margin: "0 0 10px" }}>
              {pick("基准与对比版本之间没有足够的共同节点，MAC 与振型配对不可比。", "Insufficient matched nodes between baseline and comparison; MAC pairing is not comparable.")}
            </p>
          )}
          {thirdRec && cmpThird && (cmpThird.matchedNodeCount === 0 || !thirdPair) && (
            <p style={{ fontSize: 12.5, color: "#b45309", margin: "0 0 10px" }} data-testid="ar-third-uncomparable">
              {cmpThird.matchedNodeCount === 0
                ? pick(
                    `第三版本（${thirdRec.label}）与基准没有足够的共同节点，MAC 不可比。`,
                    `Third version (${thirdRec.label}) has insufficient matched nodes with baseline; MAC is not comparable.`,
                  )
                : pick(
                    `第三版本（${thirdRec.label}）未找到与当前基准模态对应的 MAC 配对，暂不显示该版本振型动画。`,
                    `No matching MAC pair found in third version (${thirdRec.label}) for the selected baseline mode.`,
                  )}
            </p>
          )}
          <div
            className="ar-dual-viewer"
            style={thirdRec ? { gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))" } : undefined}
          >
            <ModeViewer3D
              mesh={baseRec.result.mesh}
              displacement={activePair ? baseRec.result.modeShapes[baseActiveIdx] : undefined}
              title={`${baseRec.label}${activePair ? ` · M${activePair.baseMode.mode}` : ""}`}
              badge={activePair ? `${activePair.freqBase.toFixed(4)} Hz` : pick("未配对", "Unpaired")}
              height={320}
              playing={dualPlaying}
              onTogglePlay={() => setDualPlaying((p) => !p)}
              sharedPhaseRef={sharedPhaseRef}
              sharedCameraRef={sharedCameraRef}
              cameraSyncId="base"
              syncCamera={syncCamera}
            />
            <ModeViewer3D
              mesh={compRec.result.mesh}
              displacement={activePair ? compRec.result.modeShapes[compActiveIdx] : undefined}
              title={`${compRec.label}${activePair ? ` · M${activePair.compMode.mode}` : ""}`}
              badge={activePair ? `${activePair.freqComp.toFixed(4)} Hz · MAC ${activePair.mac.toFixed(3)}` : pick("不可比", "Not comparable")}
              height={320}
              playing={dualPlaying}
              onTogglePlay={() => setDualPlaying((p) => !p)}
              sharedPhaseRef={sharedPhaseRef}
              sharedCameraRef={sharedCameraRef}
              cameraSyncId="comp"
              syncCamera={syncCamera}
            />
            {thirdRec && (
              <ModeViewer3D
                mesh={thirdRec.result.mesh}
                displacement={thirdActiveIdx >= 0 ? thirdRec.result.modeShapes[thirdActiveIdx] : undefined}
                title={`${thirdRec.label}${thirdPair ? ` · M${thirdPair.compMode.mode}` : ""}`}
                badge={thirdPair ? `${thirdPair.freqComp.toFixed(4)} Hz · MAC ${thirdPair.mac.toFixed(3)}` : pick("不可比", "Not comparable")}
                height={320}
                playing={dualPlaying}
                onTogglePlay={() => setDualPlaying((p) => !p)}
                sharedPhaseRef={sharedPhaseRef}
                sharedCameraRef={sharedCameraRef}
                cameraSyncId="third"
                syncCamera={syncCamera}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
