import { useId } from "react";
import { useLanguage } from "../design/Language";
import { sectionPieces } from "../modeling/assemblyGeometry";
import type { ModelComponent, Parameters, Section } from "../modeling/engine";
import { formatLength } from "./format";

function fmtM(value: number): string {
  return `${formatLength(value, "m")} m`;
}

function fmtNum(value: number): string {
  return formatLength(value, "m");
}

function sectionMeta(section: Section, en: boolean) {
  switch (section.type) {
    case "box":
      return { name: en ? "Box section" : "箱形截面", code: "BOX" };
    case "t":
      return { name: en ? "T-section" : "T形截面", code: "T" };
    case "i":
      return { name: en ? "I-section" : "工字形截面", code: "I" };
    case "bearing":
      return { name: en ? "Bearing section" : "支座截面", code: "BRG" };
  }
}

type Leader = {
  id: string;
  x1: number;
  y1: number;
  slotY: number;
  label: string;
};

/**
 * True-scale 2D Z–Y cross-section mini-diagram for components with an explicit
 * parametric section. Uses a uniform px/m scale inside a fixed SVG viewBox so
 * geometry stays proportional while strokes and labels stay sharp.
 */
export default function SectionDiagram({
  component,
  parameters,
}: {
  component: ModelComponent;
  parameters?: Parameters;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const rawId = useId();
  const patternPrefix = `tm-sec-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const p = parameters ?? component.parameters;
  const sec = component.section;
  const pieces = sec ? sectionPieces(component, p) : [];
  if (!sec || !pieces.length) return null;

  const { width: W, height: H } = p;
  const meta = sectionMeta(sec, en);

  // Uniform pixel scale inside a fixed drawing frame.
  const vw = 316;
  const vh = 154;
  const plotLeft = 64;
  const plotRight = 216;
  const plotTop = 34;
  const plotBottom = 122;
  const plotW = plotRight - plotLeft;
  const plotH = plotBottom - plotTop;
  const scale = Math.min(plotW / W, plotH / H);
  const drawW = W * scale;
  const drawH = H * scale;
  const cx = (plotLeft + plotRight) / 2;
  const cy = (plotTop + plotBottom) / 2;
  const left = cx - drawW / 2;
  const right = cx + drawW / 2;
  const top = cy - drawH / 2;
  const bottom = cy + drawH / 2;

  const toRect = (piece: (typeof pieces)[number]) => {
    const pw = piece.size[2] * scale;
    const ph = piece.size[1] * scale;
    const px = cx + (piece.position[2] - piece.size[2] / 2) * scale;
    const py = cy - (piece.position[1] + piece.size[1] / 2) * scale;
    return { x: px, y: py, width: pw, height: ph, role: piece.role };
  };

  const rects = pieces.map(toRect);

  // Build non-overlapping leader callouts spaced into fixed right-hand slots.
  const leaders: Leader[] = [];
  const labelX = 232;
  const elbowBaseX = right + 8;

  if (sec.type === "bearing") {
    const topRect = rects.find((r) => r.role === "top");
    const coreRect = rects.find((r) => r.role === "core");
    const botRect = rects.find((r) => r.role === "bottom");
    if (topRect) {
      leaders.push({
        id: "top",
        x1: topRect.x + topRect.width,
        y1: topRect.y + topRect.height / 2,
        slotY: 44,
        label: fmtM(sec.plate),
      });
    }
    if (coreRect) {
      leaders.push({
        id: "core",
        x1: coreRect.x + coreRect.width,
        y1: coreRect.y + coreRect.height / 2,
        slotY: 78,
        label: fmtM(H - 2 * sec.plate),
      });
    }
    if (botRect) {
      leaders.push({
        id: "bottom",
        x1: botRect.x + botRect.width,
        y1: botRect.y + botRect.height / 2,
        slotY: 112,
        label: fmtM(sec.plate),
      });
    }
  } else {
    const topRect = rects.find((r) => r.role === "top");
    const webRects = rects.filter((r) => r.role === "web");
    const rightWeb = webRects.reduce<(typeof rects)[number] | undefined>(
      (best, cur) => (!best || cur.x + cur.width > best.x + best.width ? cur : best),
      undefined,
    );
    const botRect = rects.find((r) => r.role === "bottom");

    if (topRect) {
      leaders.push({
        id: "top",
        x1: topRect.x + topRect.width,
        y1: topRect.y + topRect.height / 2,
        slotY: 44,
        label: fmtM(sec.top),
      });
    }
    if (rightWeb) {
      leaders.push({
        id: "web",
        x1: rightWeb.x + rightWeb.width,
        y1: rightWeb.y + rightWeb.height / 2,
        slotY: sec.type === "t" ? 86 : 78,
        label: sec.type === "box" ? `2×${fmtNum(sec.web)} m` : fmtM(sec.web),
      });
    }
    if (botRect && sec.bottom !== undefined) {
      leaders.push({
        id: "bottom",
        x1: botRect.x + botRect.width,
        y1: botRect.y + botRect.height / 2,
        slotY: 112,
        label: fmtM(sec.bottom),
      });
    }
  }

  const dimTopY = top - 13;
  const dimLeftX = left - 12;

  const specs: { label: string; value: string; subtle?: boolean }[] =
    sec.type === "bearing"
      ? [
          {
            label: en ? "Envelope (W × H)" : "外形（宽 × 高）",
            value: `${fmtNum(W)} × ${fmtNum(H)} m`,
          },
          { label: en ? "Top plate" : "上钢板", value: fmtM(sec.plate) },
          { label: en ? "Bottom plate" : "下钢板", value: fmtM(sec.plate) },
          {
            label: en ? "Middle layer" : "中层",
            value: `${fmtM(H - 2 * sec.plate)} · 85%`,
          },
        ]
      : [
          {
            label: en ? "Envelope (W × H)" : "外形（宽 × 高）",
            value: `${fmtNum(W)} × ${fmtNum(H)} m`,
          },
          {
            label: en ? "Top flange" : sec.type === "t" ? "翼缘（顶板）" : "顶板",
            value: fmtM(sec.top),
          },
          {
            label:
              sec.type === "box"
                ? en
                  ? "Webs (×2 equal)"
                  : "腹板（双侧等厚）"
                : en
                  ? "Web"
                  : "腹板",
            value: fmtM(sec.web),
          },
          {
            label: en ? "Bottom flange" : "底板",
            value:
              sec.type === "t" || sec.bottom === undefined
                ? en
                  ? "None"
                  : "无"
                : fmtM(sec.bottom),
            subtle: sec.type === "t",
          },
        ];

  const ariaLabel = en
    ? `${meta.name}, true-scale Z–Y cross-section, ${fmtNum(W)} by ${fmtNum(H)} meters${
        sec.type === "bearing" ? ", middle layer schematic at 85% plan size" : ""
      }`
    : `${meta.name}，真实比例 Z–Y 横截面，宽 ${fmtNum(W)} 米、高 ${fmtNum(H)} 米${
        sec.type === "bearing" ? "，中层按外形 85% 示意" : ""
      }`;

  return (
    <figure className="tm-section-card" aria-label={ariaLabel}>
      <div className="tm-section-canvas">
        <svg
          className="tm-section-svg"
          viewBox={`0 0 ${vw} ${vh}`}
          role="img"
          aria-label={ariaLabel}
        >
          <defs>
            <pattern
              id={`${patternPrefix}-solid`}
              width="7"
              height="7"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="7"
                className="tm-sec-hatch"
                strokeWidth="1.1"
              />
            </pattern>
            <pattern
              id={`${patternPrefix}-core`}
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(-45)"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="6"
                className="tm-sec-core-hatch"
                strokeWidth="1"
              />
            </pattern>
            <pattern
              id={`${patternPrefix}-grid`}
              width="16"
              height="16"
              patternUnits="userSpaceOnUse"
            >
              <path
                d="M 16 0 L 0 0 0 16"
                fill="none"
                className="tm-sec-grid"
                strokeWidth="0.7"
              />
            </pattern>
          </defs>

          <rect
            x="0"
            y="0"
            width={vw}
            height={vh}
            className="tm-sec-paper"
          />
          <rect
            x="0"
            y="0"
            width={vw}
            height={vh}
            fill={`url(#${patternPrefix}-grid)`}
          />

          {/* Vertical centerline */}
          <line
            x1={cx}
            y1={top - 4}
            x2={cx}
            y2={bottom + 6}
            className="tm-sec-centerline"
            strokeDasharray="4 3"
          />

          {/* Outer bounding envelope dashed outline for bearings */}
          {sec.type === "bearing" && (
            <rect
              x={left}
              y={top}
              width={drawW}
              height={drawH}
              className="tm-sec-envelope"
              strokeDasharray="3 2.5"
            />
          )}

          {/* True-scale cross-section pieces */}
          {rects.map((r, i) => {
            const isCore = r.role === "core";
            return (
              <g key={`${r.role}-${i}`}>
                <rect
                  x={r.x}
                  y={r.y}
                  width={Math.max(r.width, 0.8)}
                  height={Math.max(r.height, 0.8)}
                  className={isCore ? "tm-sec-core" : "tm-sec-piece"}
                />
                <rect
                  x={r.x}
                  y={r.y}
                  width={Math.max(r.width, 0.8)}
                  height={Math.max(r.height, 0.8)}
                  fill={`url(#${patternPrefix}-${isCore ? "core" : "solid"})`}
                  className={isCore ? "tm-sec-core-stroke" : "tm-sec-piece-stroke"}
                />
              </g>
            );
          })}

          {/* Width dimension line (top) */}
          <g className="tm-sec-dim">
            <line x1={left} y1={top - 3} x2={left} y2={dimTopY - 4} />
            <line x1={right} y1={top - 3} x2={right} y2={dimTopY - 4} />
            <line x1={left} y1={dimTopY} x2={right} y2={dimTopY} />
            <line x1={left - 2.5} y1={dimTopY + 2.5} x2={left + 2.5} y2={dimTopY - 2.5} />
            <line x1={right - 2.5} y1={dimTopY + 2.5} x2={right + 2.5} y2={dimTopY - 2.5} />
            <text
              x={cx}
              y={dimTopY - 4.5}
              textAnchor="middle"
              className="tm-sec-dim-text"
            >
              {fmtM(W)}
            </text>
          </g>

          {/* Height dimension line (left) */}
          <g className="tm-sec-dim">
            <line x1={left - 3} y1={top} x2={dimLeftX - 4} y2={top} />
            <line x1={left - 3} y1={bottom} x2={dimLeftX - 4} y2={bottom} />
            <line x1={dimLeftX} y1={top} x2={dimLeftX} y2={bottom} />
            <line x1={dimLeftX - 2.5} y1={top + 2.5} x2={dimLeftX + 2.5} y2={top - 2.5} />
            <line x1={dimLeftX - 2.5} y1={bottom + 2.5} x2={dimLeftX + 2.5} y2={bottom - 2.5} />
            <text
              x={dimLeftX - 6}
              y={cy + 3.5}
              textAnchor="end"
              className="tm-sec-dim-text"
            >
              {fmtM(H)}
            </text>
          </g>

          {/* Thickness leader callouts (right) */}
          {leaders.map((leader) => {
            const path = `M ${leader.x1.toFixed(1)} ${leader.y1.toFixed(1)} L ${elbowBaseX.toFixed(1)} ${leader.slotY.toFixed(1)} L ${(labelX - 4).toFixed(1)} ${leader.slotY.toFixed(1)}`;
            return (
              <g key={leader.id}>
                <path d={path} fill="none" className="tm-sec-leader" />
                <circle
                  cx={leader.x1}
                  cy={leader.y1}
                  r="2.1"
                  className="tm-sec-leader-dot"
                />
                <text
                  x={labelX}
                  y={leader.slotY + 3.5}
                  className="tm-sec-leader-text"
                >
                  {leader.label}
                </text>
              </g>
            );
          })}

          {/* Plane & schematic footer labels */}
          <text x="10" y={vh - 9} className="tm-sec-plane">
            {en ? "Z–Y plane · true scale" : "Z–Y 截面 · 等比例"}
          </text>
          {sec.type === "bearing" && (
            <text
              x={vw - 10}
              y={vh - 9}
              textAnchor="end"
              className="tm-sec-plane is-schematic"
            >
              {en ? "core: 85% schematic" : "中层：85% 示意"}
            </text>
          )}
        </svg>
      </div>

      <figcaption className="tm-section-meta">
        <div className="tm-section-heading">
          <span className="tm-section-eyebrow">
            {en ? "Cross-section" : "横截面"}
          </span>
          <div className="tm-section-title-row">
            <strong>{meta.name}</strong>
            <span className="tm-section-code">{meta.code}</span>
          </div>
        </div>
        <dl className="tm-section-specs">
          {specs.map((item) => (
            <div key={item.label}>
              <dt>{item.label}</dt>
              <dd className={item.subtle ? "is-subtle" : undefined}>
                {item.value}
              </dd>
            </div>
          ))}
        </dl>
        {sec.type === "bearing" && (
          <p className="tm-section-note">
            {en
              ? "Middle layer plan is drawn at 85% of outer bounds (schematic)."
              : "中层平面尺寸按外形的 85% 绘制，仅作示意。"}
          </p>
        )}
      </figcaption>
    </figure>
  );
}
