import type { ModelSession } from "./engine";
import {
  modelFingerprint,
  reportSchema,
  type AnalysisReport,
} from "./analysis";
export {
  beamCaseSchema,
  beamResultSchema,
  type BeamCase,
  type BeamResult,
} from "./beamResultSchema";
import { ambiguousGirderSpan, beamCaseSchema, type BeamCase } from "./beamResultSchema";
export { ambiguousGirderSpan } from "./beamResultSchema";

export function solveBeam(input: {
  length: number;
  width: number;
  height: number;
  E: number;
  load: number;
  support: BeamCase["support"];
  elements: number;
}) {
  const {
    length: L,
    width: b,
    height: h,
    E,
    load,
    support,
    elements: n,
  } = input;
  if (
    ![L, b, h, E, load, n].every(Number.isFinite) ||
    L <= 0 ||
    b <= 0 ||
    h <= 0 ||
    E <= 0 ||
    load <= 0 ||
    !Number.isInteger(n) ||
    n < 4 ||
    n > 40 ||
    !["pinned", "fixed", "cantilever"].includes(support)
  )
    throw new Error("梁分析参数无效。");
  const I = (b * h ** 3) / 12,
    EI = E * 1e6 * I,
    l = L / n,
    q = -load * 1000,
    N = 2 * (n + 1);
  const K = Array.from({ length: N }, () => Array(N).fill(0) as number[]),
    F = Array(N).fill(0) as number[];
  const local = [
    [12, 6 * l, -12, 6 * l],
    [6 * l, 4 * l * l, -6 * l, 2 * l * l],
    [-12, -6 * l, 12, -6 * l],
    [6 * l, 2 * l * l, -6 * l, 4 * l * l],
  ].map((row) => row.map((v) => (v * EI) / l ** 3));
  for (let e = 0; e < n; e++) {
    const ids = [e * 2, e * 2 + 1, e * 2 + 2, e * 2 + 3],
      f = [(q * l) / 2, (q * l * l) / 12, (q * l) / 2, (-q * l * l) / 12];
    for (let i = 0; i < 4; i++) {
      F[ids[i]] += f[i];
      for (let j = 0; j < 4; j++) K[ids[i]][ids[j]] += local[i][j];
    }
  }
  const fixed =
    support === "pinned"
      ? [0, N - 2]
      : support === "cantilever"
        ? [0, 1]
        : [0, 1, N - 2, N - 1];
  const free = Array.from({ length: N }, (_, i) => i).filter(
    (i) => !fixed.includes(i),
  );
  const A = free.map((i) => [...free.map((j) => K[i][j]), F[i]]),
    m = free.length;
  for (let i = 0; i < m; i++) {
    let pivot = i;
    for (let j = i + 1; j < m; j++)
      if (Math.abs(A[j][i]) > Math.abs(A[pivot][i])) pivot = j;
    if (Math.abs(A[pivot][i]) < 1e-15)
      throw new Error("刚度矩阵奇异，请检查支承与材料。");
    [A[i], A[pivot]] = [A[pivot], A[i]];
    for (let j = i + 1; j < m; j++) {
      const factor = A[j][i] / A[i][i];
      for (let k = i; k <= m; k++) A[j][k] -= factor * A[i][k];
    }
  }
  const d = Array(N).fill(0) as number[];
  for (let i = m - 1; i >= 0; i--) {
    let x = A[i][m];
    for (let j = i + 1; j < m; j++) x -= A[i][j] * d[free[j]];
    d[free[i]] = x / A[i][i];
  }
  const residuals = K.map(
    (row, i) => row.reduce((s, k, j) => s + k * d[j], 0) - F[i],
  );
  const residual =
    Math.max(...free.map((i) => Math.abs(residuals[i]))) /
    Math.max(1, ...F.map(Math.abs));
  if (!Number.isFinite(residual) || residual > 1e-5)
    throw new Error("求解残差过大，请核对输入尺度。");
  const stations: number[] = [],
    displacementMm: number[] = [];
  let stressMPa = 0;
  for (let e = 0; e < n; e++) {
    const u = d.slice(e * 2, e * 2 + 4);
    for (let j = 0; j <= 8; j++) {
      if (e && j === 0) continue;
      const t = j / 8;
      const H = [
        1 - 3 * t * t + 2 * t ** 3,
        l * (t - 2 * t * t + t ** 3),
        3 * t * t - 2 * t ** 3,
        l * (-t * t + t ** 3),
      ];
      stations.push(e * l + t * l);
      displacementMm.push(H.reduce((s, v, i) => s + v * u[i], 0) * 1000);
      const curvature = [
        (-6 + 12 * t) / l ** 2,
        (-4 + 6 * t) / l,
        (6 - 12 * t) / l ** 2,
        (-2 + 6 * t) / l,
      ].reduce((s, v, i) => s + v * u[i], 0);
      stressMPa = Math.max(
        stressMPa,
        Math.abs((E * 1e6 * curvature * h) / 2) / 1e6,
      );
    }
  }
  return {
    length: L,
    width: b,
    height: h,
    E,
    I,
    stations,
    displacementMm,
    stressMPa,
    reactionsKN: [residuals[0] / 1000, residuals[N - 2] / 1000],
    residual,
  };
}
export function beamReport(
  session: ModelSession,
  options: BeamCase,
): AnalysisReport {
  const config = beamCaseSchema.parse(options),
    part = session.components.find((c) => c.id === config.componentId);
  if (!part || !["girder", "deck"].includes(part.kind))
    throw new Error("请选择矩形等效梁可用的主梁或桥面构件。");
  if (session.status !== "completed") throw new Error("请先完成模型装配。");
  if (ambiguousGirderSpan(part))
    throw new Error("无法确认构件具有沿 X 轴的纵向跨度。请核对梁轴向或使用 Abaqus 分析。");
  if (!part.materialConfirmed)
    throw new Error("请先在构件参数中确认材料来源。");
  const p = part.parameters;
  const result = solveBeam({
    length: p.length,
    width: p.width,
    height: p.height,
    E: p.elasticModulus,
    ...config,
  });
  return reportSchema.parse({
    schema: "smartbridge-abaqus-result-v1",
    bridgeId: session.bridgeId,
    revision: session.revision,
    modelFingerprint: modelFingerprint(session),
    status: "completed",
    message:
      "浏览器 Euler–Bernoulli 矩形等效梁线弹性静力有限元分析；不代表整桥三维、连接或非线性分析。",
    odb: null,
    analysis: {
      source: "browser-beam-fe",
      generatedAt: new Date().toISOString(),
      beam: { ...result, case: config },
      findings: [
        {
          id: ("beam-" + part.id).slice(0, 80),
          componentId: part.id,
          title: part.name + " · 最大竖向位移",
          metric: "displacement",
          actual: Math.max(...result.displacementMm.map(Math.abs)),
          limit: null,
          unit: "mm",
          context: {
            step: "LinearStatic",
            frame: 1,
            loadCase: JSON.stringify({
              load: config.load,
              support: config.support,
              elements: config.elements,
            }),
            field: "U",
          },
          detail:
            "矩形截面 I=b·h³/12；荷载为输入的总均布线荷载，未自动叠加自重；需人工确认等效梁假设。",
        },
      ],
    },
  });
}
