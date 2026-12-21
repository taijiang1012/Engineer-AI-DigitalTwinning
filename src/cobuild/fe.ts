import { byKind, fingerprint, missingForAnalysis, type BridgeModel } from "./model";

// 2D linearized model of one cable plane of the suspension bridge:
//   cable  -> truss elements (axial + geometric stiffness from current tension)
//   hanger -> truss elements between cable and deck
//   girder -> Euler–Bernoulli frame elements along the deck
// Each plane carries half of the bridge, so the per-hanger loads from S1.04 apply directly.
// Units inside the solver: kip, in. Inputs and outputs are converted at the edges.

type Node = { x: number; y: number };
type Element =
  | { kind: "beam"; i: number; j: number; E: number; A: number; I: number }
  | { kind: "truss"; i: number; j: number; E: number; A: number; role: "cable" | "hanger" };

export type LoadCaseName = "DL" | "SIDL+LL" | "TL";

export type AnalysisResult = {
  loadCase: LoadCaseName;
  fingerprint: string;
  /** Cable segment tensions, west anchor to east anchor, kip. */
  cableTensionK: number[];
  /** Downward cable displacement at each hanger, in. */
  cableDisplacementIn: number[];
  /** Downward deck displacement at each hanger, in. */
  deckDisplacementIn: number[];
  hangerForceK: number[];
  maxGirderMomentKft: number;
  hangerX: number[];
  iterations: number;
  converged: boolean;
};

function solve(K: Float64Array, f: Float64Array, n: number): Float64Array | null {
  const a = Float64Array.from(K);
  const b = Float64Array.from(f);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r * n + col]) > Math.abs(a[pivot * n + col])) pivot = r;
    if (Math.abs(a[pivot * n + col]) < 1e-9) return null;
    if (pivot !== col) {
      for (let c = 0; c < n; c++) [a[col * n + c], a[pivot * n + c]] = [a[pivot * n + c], a[col * n + c]];
      [b[col], b[pivot]] = [b[pivot], b[col]];
    }
    for (let r = col + 1; r < n; r++) {
      const m = a[r * n + col] / a[col * n + col];
      if (m === 0) continue;
      for (let c = col; c < n; c++) a[r * n + c] -= m * a[col * n + c];
      b[r] -= m * b[col];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let c = r + 1; c < n; c++) s -= a[r * n + c] * x[c];
    x[r] = s / a[r * n + r];
  }
  return x;
}

function geometry(nodes: Node[], e: { i: number; j: number }) {
  const dx = nodes[e.j].x - nodes[e.i].x;
  const dy = nodes[e.j].y - nodes[e.i].y;
  const L = Math.hypot(dx, dy);
  return { L, c: dx / L, s: dy / L };
}

function elementStiffness(nodes: Node[], e: Element, tension: number) {
  const { L, c, s } = geometry(nodes, e);
  const k = new Float64Array(36);
  const add = (r: number, q: number, v: number) => { k[r * 6 + q] += v; };
  if (e.kind === "truss") {
    const ka = (e.E * e.A) / L;
    const kg = Math.max(tension, 0) / L; // compression is not given negative stiffness
    const m = [[c * c, c * s], [c * s, s * s]];
    const g = [[s * s, -c * s], [-c * s, c * c]];
    const map = [0, 1, 3, 4];
    for (let a = 0; a < 4; a++)
      for (let b = 0; b < 4; b++) {
        const sign = (a < 2) === (b < 2) ? 1 : -1;
        add(map[a], map[b], sign * (ka * m[a % 2][b % 2] + kg * g[a % 2][b % 2]));
      }
    return k;
  }
  const { E, A, I } = e;
  const local = [
    [E * A / L, 0, 0, -E * A / L, 0, 0],
    [0, 12 * E * I / L ** 3, 6 * E * I / L ** 2, 0, -12 * E * I / L ** 3, 6 * E * I / L ** 2],
    [0, 6 * E * I / L ** 2, 4 * E * I / L, 0, -6 * E * I / L ** 2, 2 * E * I / L],
    [-E * A / L, 0, 0, E * A / L, 0, 0],
    [0, -12 * E * I / L ** 3, -6 * E * I / L ** 2, 0, 12 * E * I / L ** 3, -6 * E * I / L ** 2],
    [0, 6 * E * I / L ** 2, 2 * E * I / L, 0, -6 * E * I / L ** 2, 4 * E * I / L],
  ];
  const T = [
    [c, s, 0, 0, 0, 0], [-s, c, 0, 0, 0, 0], [0, 0, 1, 0, 0, 0],
    [0, 0, 0, c, s, 0], [0, 0, 0, -s, c, 0], [0, 0, 0, 0, 0, 1],
  ];
  for (let r = 0; r < 6; r++)
    for (let q = 0; q < 6; q++) {
      let v = 0;
      for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) v += T[a][r] * local[a][b] * T[b][q];
      add(r, q, v);
    }
  return k;
}

function axialForce(nodes: Node[], e: Element, u: Float64Array) {
  const { L, c, s } = geometry(nodes, e);
  const du = u[e.j * 3] - u[e.i * 3];
  const dv = u[e.j * 3 + 1] - u[e.i * 3 + 1];
  return (e.E * e.A / L) * (c * du + s * dv);
}

export function analyze(model: BridgeModel, loadCase: LoadCaseName): AnalysisResult {
  const missing = missingForAnalysis(model);
  if (missing.length) throw new Error("Model incomplete: " + missing.join(", "));
  const cable = byKind(model, "cable")[0].params;
  const hangers = byKind(model, "hanger").map((h) => h.params).sort((a, b) => a.x - b.x);
  const girder = byKind(model, "girder")[0].params;
  const supports = byKind(model, "support").map((s) => s.params);
  const loads = byKind(model, "loadCase")[0].params;
  const west = supports.find((s) => s.side === "west")!;
  const east = supports.find((s) => s.side === "east")!;
  const ft = 12;

  const nodes: Node[] = [];
  const deckNode: number[] = [];
  const cableNode: number[] = [];
  const westDeck = nodes.push({ x: west.x * ft, y: 0 }) - 1;
  for (const h of hangers) deckNode.push(nodes.push({ x: h.x * ft, y: 0 }) - 1);
  const eastDeck = nodes.push({ x: east.x * ft, y: 0 }) - 1;
  const westAnchor = nodes.push({ x: cable.anchorWestX * ft, y: cable.anchorWestY * ft }) - 1;
  for (const h of hangers) cableNode.push(nodes.push({ x: h.x * ft, y: h.cableY * ft }) - 1);
  const eastAnchor = nodes.push({ x: cable.anchorEastX * ft, y: cable.anchorEastY * ft }) - 1;

  const elements: Element[] = [];
  const deckChain = [westDeck, ...deckNode, eastDeck];
  for (let k = 0; k + 1 < deckChain.length; k++)
    elements.push({ kind: "beam", i: deckChain[k], j: deckChain[k + 1], E: girder.Eksi, A: girder.Ain2, I: girder.IxIn4 });
  const cableChain = [westAnchor, ...cableNode, eastAnchor];
  const cableElements: number[] = [];
  for (let k = 0; k + 1 < cableChain.length; k++)
    cableElements.push(elements.push({ kind: "truss", role: "cable", i: cableChain[k], j: cableChain[k + 1], E: cable.Eksi, A: cable.areaIn2 }) - 1);
  const hangerElements = hangers.map((h, k) =>
    elements.push({ kind: "truss", role: "hanger", i: cableNode[k], j: deckNode[k], E: h.Eksi, A: Math.PI * h.diameterIn ** 2 / 4 }) - 1);

  const n = nodes.length * 3;
  const fixed = new Set<number>();
  for (const a of [westAnchor, eastAnchor]) [0, 1, 2].forEach((d) => fixed.add(a * 3 + d));
  for (const c of cableNode) fixed.add(c * 3 + 2); // truss-only nodes have no rotational stiffness
  fixed.add(westDeck * 3 + 1);
  fixed.add(eastDeck * 3 + 1);
  if (west.type === "pin") fixed.add(westDeck * 3);
  if (east.type === "pin") fixed.add(eastDeck * 3);
  if (west.type === "roller" && east.type === "roller") fixed.add(westDeck * 3); // keep the deck from sliding as a mechanism

  const p = loadCase === "DL" ? loads.dlPerHangerK : loadCase === "SIDL+LL" ? loads.sidlLlPerHangerK : loads.dlPerHangerK + loads.sidlLlPerHangerK;
  const f = new Float64Array(n);
  for (const d of deckNode) f[d * 3 + 1] = -p;

  const tension = new Float64Array(elements.length);
  let u: Float64Array = new Float64Array(n);
  let iterations = 0;
  let converged = false;
  for (; iterations < 30 && !converged; iterations++) {
    const K = new Float64Array(n * n);
    elements.forEach((e, idx) => {
      const ke = elementStiffness(nodes, e, e.kind === "truss" && e.role === "cable" ? tension[idx] : 0);
      const dofs = [e.i * 3, e.i * 3 + 1, e.i * 3 + 2, e.j * 3, e.j * 3 + 1, e.j * 3 + 2];
      for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) K[dofs[a] * n + dofs[b]] += ke[a * 6 + b];
    });
    for (const d of fixed) {
      for (let c = 0; c < n; c++) { K[d * n + c] = 0; K[c * n + d] = 0; }
      K[d * n + d] = 1;
      f[d] = 0;
    }
    const next = solve(K, f, n);
    if (!next) throw new Error("Structure is unstable with the current supports");
    let change = 0;
    let scale = 1e-9;
    elements.forEach((e, idx) => {
      if (e.kind !== "truss") return;
      const t = axialForce(nodes, e, next);
      change = Math.max(change, Math.abs(t - tension[idx]));
      scale = Math.max(scale, Math.abs(t));
      tension[idx] = t;
    });
    u = next;
    converged = change / scale < 1e-6;
  }

  let maxMoment = 0;
  elements.forEach((e) => {
    if (e.kind !== "beam") return;
    const ke = elementStiffness(nodes, e, 0);
    const dofs = [e.i * 3, e.i * 3 + 1, e.i * 3 + 2, e.j * 3, e.j * 3 + 1, e.j * 3 + 2];
    for (const end of [2, 5]) {
      let m = 0;
      for (let b = 0; b < 6; b++) m += ke[end * 6 + b] * u[dofs[b]];
      maxMoment = Math.max(maxMoment, Math.abs(m) / 12);
    }
  });

  return {
    loadCase,
    fingerprint: fingerprint(model),
    cableTensionK: cableElements.map((idx) => tension[idx]),
    cableDisplacementIn: cableNode.map((c) => -u[c * 3 + 1]),
    deckDisplacementIn: deckNode.map((d) => -u[d * 3 + 1]),
    hangerForceK: hangerElements.map((idx) => tension[idx]),
    maxGirderMomentKft: maxMoment,
    hangerX: hangers.map((h) => h.x),
    iterations,
    converged,
  };
}

export type AnalysisRun = {
  model: BridgeModel;
  restoredFrom?: number;
  id: string;
  revision: number;
  time: string;
  label: string;
  results: Record<LoadCaseName, AnalysisResult>;
};

export function runAll(model: BridgeModel, label: string): AnalysisRun {
  return {
    model,
    id: "run-" + model.revision + "-" + fingerprint(model),
    revision: model.revision,
    time: new Date().toISOString(),
    label,
    results: { DL: analyze(model, "DL"), "SIDL+LL": analyze(model, "SIDL+LL"), TL: analyze(model, "TL") },
  };
}
