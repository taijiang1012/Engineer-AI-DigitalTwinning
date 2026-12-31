import React from "react";
import { CATEGORY_LABELS_EN, CATEGORY_LABELS_ZH } from "./classify";
import type { FeaResult, ModeCategory, SupportGroupSummary } from "./types";
import { displayForceUnitLabel, formatForceDisplay, getUnitSpec, type UnitInfo } from "./units";

/** Grouped bar chart of vertical support reactions RF3 (South vs Center vs North) for symmetry check. */
export function SupportReactionChart({
  groups,
  units,
  locale,
}: {
  groups: SupportGroupSummary[];
  units?: UnitInfo | null;
  locale: string;
}) {
  const en = locale === "en";
  if (groups.length === 0) return null;
  const spec = getUnitSpec(units);
  const unitLabel = displayForceUnitLabel(units, en);
  const fmtVal = (v: number) => formatForceDisplay(v, units, spec ? 1 : 0);
  const shortUnit = spec ? (spec.displayForceUnit === "kips" ? "k" : " kN") : "";

  const width = 560;
  const height = 250;
  const pad = { top: 28, right: 16, bottom: 52, left: 58 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxVal = Math.max(
    1,
    ...groups.flatMap((g) => [Math.abs(g.southRf3), Math.abs(g.northRf3), Math.abs(g.centerRf3)]),
  );
  const groupW = plotW / groups.length;
  const barW = Math.min(26, groupW * 0.24);

  const yOf = (v: number) => pad.top + plotH - (Math.max(0, v) / maxVal) * plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="ar-svg-chart" role="img" aria-label={en ? "Support reactions by group" : "支座反力分组柱状图"}>
      {/* Legend */}
      <g fontSize="11">
        <rect x={pad.left} y={6} width={10} height={10} rx={2} fill="#38bdf8" />
        <text x={pad.left + 14} y={15}>{en ? "South (y<0)" : "南侧 (y<0)"}</text>
        <rect x={pad.left + 98} y={6} width={10} height={10} rx={2} fill="#ffcb05" />
        <text x={pad.left + 112} y={15}>{en ? "North (y>0)" : "北侧 (y>0)"}</text>
        <rect x={pad.left + 196} y={6} width={10} height={10} rx={2} fill="#94a3b8" />
        <text x={pad.left + 210} y={15}>{en ? "Center (y≈0)" : "中线 (y≈0)"}</text>
        <text x={width - pad.right} y={15} textAnchor="end" opacity={0.65}>{unitLabel}</text>
      </g>

      {/* Grid & Y ticks */}
      {ticks.map((t) => {
        const y = pad.top + plotH * (1 - t);
        return (
          <g key={t}>
            <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} stroke="currentColor" strokeOpacity={0.14} />
            <text x={pad.left - 8} y={y + 4} textAnchor="end" fontSize="10" opacity={0.7}>
              {fmtVal(maxVal * t)}
            </text>
          </g>
        );
      })}

      {/* Bars */}
      {groups.map((g, idx) => {
        const cx = pad.left + idx * groupW + groupW / 2;
        const bars = [
          { v: g.southRf3, x: cx - barW * 1.55, color: "#38bdf8" },
          { v: g.northRf3, x: cx - barW * 0.5, color: "#ffcb05" },
          { v: g.centerRf3, x: cx + barW * 0.55, color: "#94a3b8" },
        ];
        return (
          <g key={g.ref}>
            {bars.map((b, bi) => {
              const y = yOf(b.v);
              const h = Math.max(b.v > 0 ? 1.5 : 0, pad.top + plotH - y);
              return (
                <g key={bi}>
                  <rect x={b.x} y={y} width={barW} height={h} rx={2} fill={b.color}>
                    <title>{`${g.ref}: ${fmtVal(b.v)} ${unitLabel}`}</title>
                  </rect>
                </g>
              );
            })}
            <text x={cx} y={pad.top + plotH + 16} textAnchor="middle" fontSize="10.5" fontWeight={600}>
              {g.ref.replace("_BASE", "")}
            </text>
            <text x={cx} y={pad.top + plotH + 30} textAnchor="middle" fontSize="9.5" opacity={0.68}>
              {fmtVal(g.sumRf3)}{shortUnit} ({g.pctOfTotal.toFixed(1)}%)
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function macColor(mac: number): string {
  const v = Math.max(0, Math.min(1, mac));
  // Dark slate -> teal -> yellow
  if (v < 0.5) {
    const k = v / 0.5;
    const r = Math.round(25 + (20 - 25) * k);
    const g = Math.round(45 + (140 - 45) * k);
    const b = Math.round(75 + (170 - 75) * k);
    return `rgb(${r},${g},${b})`;
  }
  const k = (v - 0.5) / 0.5;
  const r = Math.round(20 + (255 - 20) * k);
  const g = Math.round(140 + (203 - 140) * k);
  const b = Math.round(170 + (5 - 170) * k);
  return `rgb(${r},${g},${b})`;
}

/** MAC matrix heatmap (interactive cell click). */
export function MacHeatmap({
  matrix,
  baseModes,
  compModes,
  baseIndices,
  compIndices,
  onSelectPair,
  locale,
}: {
  matrix: number[][];
  baseModes: FeaResult["modes"];
  compModes: FeaResult["modes"];
  baseIndices: number[];
  compIndices: number[];
  onSelectPair?: (baseIdx: number, compIdx: number) => void;
  locale: string;
}) {
  const en = locale === "en";
  if (baseIndices.length === 0 || compIndices.length === 0) {
    return <p style={{ fontSize: 13, opacity: 0.7 }}>{en ? "No modes to display." : "无可显示模态。"}</p>;
  }

  const rows = baseIndices.length;
  const cols = compIndices.length;
  const compact = rows > 16 || cols > 16;
  const cell = compact ? Math.max(6, Math.min(14, Math.floor(420 / Math.max(rows, cols)))) : Math.max(24, Math.min(44, Math.floor(380 / Math.max(rows, cols))));
  const padL = compact ? 38 : 58;
  const padT = compact ? 24 : 38;
  const w = padL + cols * cell + 20;
  const h = padT + rows * cell + 30;

  return (
    <div style={{ overflowX: "auto" }}>
      <svg viewBox={`0 0 ${w} ${h}`} className="ar-svg-chart" style={{ maxWidth: Math.max(w, 340) }} role="img" aria-label={en ? "MAC matrix heatmap" : "MAC 矩阵热图"}>
        {/* Column labels (Comparison) */}
        {compIndices.map((ci, cIdx) => {
          if (compact && cIdx % 5 !== 0) return null;
          const m = compModes[ci];
          return (
            <text
              key={ci}
              x={padL + cIdx * cell + cell / 2}
              y={padT - 6}
              textAnchor="middle"
              fontSize={compact ? 8 : 10}
              opacity={0.85}
            >
              M{m.mode}
            </text>
          );
        })}
        {/* Row labels (Baseline) */}
        {baseIndices.map((bi, rIdx) => {
          if (compact && rIdx % 5 !== 0) return null;
          const m = baseModes[bi];
          return (
            <text
              key={bi}
              x={padL - 6}
              y={padT + rIdx * cell + cell / 2 + 3.5}
              textAnchor="end"
              fontSize={compact ? 8 : 10}
              opacity={0.85}
            >
              M{m.mode}
            </text>
          );
        })}
        {/* Cells */}
        {baseIndices.map((bi, rIdx) =>
          compIndices.map((ci, cIdx) => {
            const val = matrix[bi]?.[ci] ?? 0;
            const bm = baseModes[bi];
            const cm = compModes[ci];
            return (
              <g
                key={`${bi}-${ci}`}
                style={{ cursor: onSelectPair ? "pointer" : "default" }}
                onClick={() => onSelectPair?.(bi, ci)}
              >
                <rect
                  x={padL + cIdx * cell + 0.5}
                  y={padT + rIdx * cell + 0.5}
                  width={Math.max(1, cell - 1)}
                  height={Math.max(1, cell - 1)}
                  rx={compact ? 0 : 3}
                  fill={macColor(val)}
                >
                  <title>{`Base M${bm.mode} (${bm.freqHz} Hz) vs Comp M${cm.mode} (${cm.freqHz} Hz) — MAC=${val.toFixed(3)}`}</title>
                </rect>
                {!compact && cell >= 28 && val >= 0.1 && (
                  <text
                    x={padL + cIdx * cell + cell / 2}
                    y={padT + rIdx * cell + cell / 2 + 3.5}
                    textAnchor="middle"
                    fontSize={9.5}
                    fontWeight={val > 0.7 ? 700 : 500}
                    fill={val > 0.55 ? "#0f172a" : "#e2e8f0"}
                    style={{ fill: val > 0.55 ? "#0f172a" : "#e2e8f0", pointerEvents: "none" }}
                  >
                    {val.toFixed(2)}
                  </text>
                )}
              </g>
            );
          }),
        )}
        <text x={padL + (cols * cell) / 2} y={h - 6} textAnchor="middle" fontSize="10" opacity={0.7}>
          {en ? "Comparison modes →" : "对比版本模态 →"}
        </text>
      </svg>
    </div>
  );
}

/** Cumulative effective mass ratio (%) overlay for Baseline (dashed) vs Comparison (solid). */
export function CumEmChart({
  base,
  comp,
  locale,
}: {
  base: FeaResult;
  comp: FeaResult;
  locale: string;
}) {
  const en = locale === "en";
  const width = 540;
  const height = 240;
  const pad = { top: 28, right: 20, bottom: 38, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxFreq = Math.max(
    1,
    ...base.modes.map((m) => m.freqHz),
    ...comp.modes.map((m) => m.freqHz),
  );
  const maxPct = Math.max(
    20,
    ...base.modes.map((m) => Math.max(m.cumEmRatioX, m.cumEmRatioY, m.cumEmRatioZ) * 100),
    ...comp.modes.map((m) => Math.max(m.cumEmRatioX, m.cumEmRatioY, m.cumEmRatioZ) * 100),
  );
  const yCap = Math.min(100, Math.ceil(maxPct / 10) * 10 + 10);

  const xOf = (f: number) => pad.left + (f / maxFreq) * plotW;
  const yOf = (pct: number) => pad.top + plotH - (pct / yCap) * plotH;

  const pathOf = (modes: FeaResult["modes"], key: "cumEmRatioX" | "cumEmRatioY" | "cumEmRatioZ") => {
    if (modes.length === 0) return "";
    let d = `M ${xOf(0).toFixed(1)} ${yOf(0).toFixed(1)}`;
    for (const m of modes) {
      d += ` L ${xOf(m.freqHz).toFixed(1)} ${yOf(m[key] * 100).toFixed(1)}`;
    }
    return d;
  };

  const series = [
    { key: "cumEmRatioX" as const, label: "X", color: "#38bdf8" },
    { key: "cumEmRatioY" as const, label: "Y", color: "#4ade80" },
    { key: "cumEmRatioZ" as const, label: "Z", color: "#ffcb05" },
  ];

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="ar-svg-chart" role="img" aria-label={en ? "Cumulative effective mass overlay" : "有效质量累计曲线叠加"}>
      <g fontSize="11">
        {series.map((s, i) => (
          <g key={s.key} transform={`translate(${pad.left + i * 56}, 6)`}>
            <line x1={0} x2={16} y1={6} y2={6} stroke={s.color} strokeWidth={2.5} />
            <text x={20} y={10}>{s.label}</text>
          </g>
        ))}
        <text x={width - pad.right} y={16} textAnchor="end" fontSize="10" opacity={0.7}>
          {en ? "Dashed: Base · Solid: Comp" : "虚线：基准 · 实线：对比"}
        </text>
      </g>
      {[0, 0.25, 0.5, 0.75, 1].map((t) => {
        const y = pad.top + plotH * (1 - t);
        return (
          <g key={t}>
            <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} stroke="currentColor" strokeOpacity={0.14} />
            <text x={pad.left - 8} y={y + 4} textAnchor="end" fontSize="10" opacity={0.7}>
              {(yCap * t).toFixed(0)}%
            </text>
          </g>
        );
      })}
      {series.map((s) => (
        <g key={s.key}>
          <path d={pathOf(base.modes, s.key)} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray="5 4" opacity={0.85} />
          <path d={pathOf(comp.modes, s.key)} fill="none" stroke={s.color} strokeWidth={2.4} />
        </g>
      ))}
      <text x={pad.left + plotW / 2} y={height - 8} textAnchor="middle" fontSize="10.5" opacity={0.75}>
        {en ? `Frequency (Hz, 0 – ${maxFreq.toFixed(2)})` : `频率 (Hz, 0 – ${maxFreq.toFixed(2)})`}
      </text>
    </svg>
  );
}

const CAT_ORDER: ModeCategory[] = [
  "global-longitudinal",
  "global-vertical",
  "global-lateral",
  "global-torsion",
  "local-pier",
  "local",
];

/** Frequency-by-category scatter plot comparing Baseline (hollow) vs Comparison (filled). */
export function FreqCategoryScatter({
  base,
  comp,
  locale,
}: {
  base: FeaResult;
  comp: FeaResult;
  locale: string;
}) {
  const en = locale === "en";
  const labels = en ? CATEGORY_LABELS_EN : CATEGORY_LABELS_ZH;
  const width = 540;
  const height = 240;
  const pad = { top: 28, right: 20, bottom: 38, left: 108 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const maxFreq = Math.max(
    1,
    ...base.modes.map((m) => m.freqHz),
    ...comp.modes.map((m) => m.freqHz),
  );
  const xOf = (f: number) => pad.left + (f / maxFreq) * plotW;
  const rowH = plotH / CAT_ORDER.length;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="ar-svg-chart" role="img" aria-label={en ? "Frequency by category comparison" : "频率-类别散点对照"}>
      <g fontSize="10.5">
        <circle cx={pad.left + 8} cy={12} r={4.5} fill="none" stroke="#38bdf8" strokeWidth={2} />
        <text x={pad.left + 18} y={16}>{en ? "Baseline" : "基准"}</text>
        <circle cx={pad.left + 82} cy={12} r={4.5} fill="#ffcb05" />
        <text x={pad.left + 92} y={16}>{en ? "Comparison" : "对比"}</text>
      </g>
      {CAT_ORDER.map((cat, idx) => {
        const y = pad.top + idx * rowH + rowH / 2;
        return (
          <g key={cat}>
            <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} stroke="currentColor" strokeOpacity={0.12} />
            <text x={pad.left - 8} y={y + 3.5} textAnchor="end" fontSize="10.5" opacity={0.85}>
              {labels[cat]}
            </text>
          </g>
        );
      })}
      {base.modes.map((m) => {
        const idx = CAT_ORDER.indexOf(m.category);
        if (idx < 0) return null;
        const y = pad.top + idx * rowH + rowH / 2 - 4;
        return (
          <circle key={`b-${m.mode}`} cx={xOf(m.freqHz)} cy={y} r={3.6} fill="none" stroke="#38bdf8" strokeWidth={1.6} opacity={0.9}>
            <title>{`Base M${m.mode}: ${m.freqHz} Hz`}</title>
          </circle>
        );
      })}
      {comp.modes.map((m) => {
        const idx = CAT_ORDER.indexOf(m.category);
        if (idx < 0) return null;
        const y = pad.top + idx * rowH + rowH / 2 + 4;
        return (
          <circle key={`c-${m.mode}`} cx={xOf(m.freqHz)} cy={y} r={3.6} fill="#ffcb05" opacity={0.95}>
            <title>{`Comp M${m.mode}: ${m.freqHz} Hz`}</title>
          </circle>
        );
      })}
      {[0, 0.25, 0.5, 0.75, 1].map((t) => {
        const f = maxFreq * t;
        return (
          <text key={t} x={xOf(f)} y={height - 10} textAnchor="middle" fontSize="10" opacity={0.7}>
            {f.toFixed(1)}
          </text>
        );
      })}
    </svg>
  );
}
