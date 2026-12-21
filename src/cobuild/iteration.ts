import type { BridgeModel, Component } from "./model";
import { applyTool, type Session, type Status, type ToolUseBlock } from "./session";
import {
  compareModes,
  measurementSchema,
  simulationSchema,
  type Measurements,
  type Simulation,
} from "../projects/modalCalibration";

export type Copy = (zh: string, en: string) => string;
export type ModalFiles = {
  measured?: { name: string; data: Measurements };
  byVersion: Record<number, { name: string; data: Simulation }>;
};

// Keep unconfirmed data out of the project. Historical solver results belong
// only to the chosen snapshot, never to whichever version is current later.
export function prepareModalFile(s: Session, name: string, text: string, version?: number): ModalFiles {
  const files = s.modal ?? { byVersion: {} };
  const raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (version === undefined) {
    const data = measurementSchema.parse(raw);
    if (Object.values(files.byVersion).some((f) => compareModes(data, f.data).state !== "compared"))
      throw Error("channels");
    return { ...files, measured: { name, data } };
  }
  const run = s.runs[version - 1];
  if (
    !run ||
    (raw?.fingerprint !== undefined && raw.fingerprint !== run.results.TL.fingerprint) ||
    (raw?.revision !== undefined && raw.revision !== run.revision)
  )
    throw Error("revision");
  const data = simulationSchema.parse(raw);
  if (
    data.modes.every((m) => m.deckSymmetry === null) ||
    (files.measured && compareModes(files.measured.data, data).state !== "compared")
  )
    throw Error("channels");
  return { ...files, byVersion: { ...files.byVersion, [version]: { name, data } } };
}
export type Proposal = {
  source: "agent" | "manual" | "restore" | "undo";
  revision: number;
  blocks: ToolUseBlock[];
  amended?: ToolUseBlock[];
  previous: Status;
  scope?: string;
  restoreIndex?: number;
  error?: string;
};
export type Difference = {
  id: string;
  label: string;
  key: string;
  before?: number | string;
  after?: number | string;
};

export function differences(a: BridgeModel, b: BridgeModel) {
  const rows: Difference[] = [];
  const left = new Map(a.components.map((c) => [c.id, c]));
  const right = new Map(b.components.map((c) => [c.id, c]));
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const old = left.get(id),
      next = right.get(id);
    for (const key of new Set([...Object.keys(old?.params ?? {}), ...Object.keys(next?.params ?? {})])) {
      const before = old?.params[key],
        after = next?.params[key];
      if (before !== after) rows.push({ id, label: (next ?? old)!.label, key, before, after });
    }
  }
  return rows;
}

// These are the actual solver inputs in fe.ts. Presentation-only edits must not
// be described as changes to the structural stiffness or the applied loads.
const solved: Partial<Record<Component["kind"], string[]>> = {
  cable: ["areaIn2", "Eksi", "anchorWestX", "anchorWestY", "anchorEastX", "anchorEastY"],
  hanger: ["x", "cableY", "diameterIn", "Eksi"],
  girder: ["Ain2", "IxIn4", "Eksi"],
  loadCase: ["dlPerHangerK", "sidlLlPerHangerK"],
  support: ["side", "x", "type"],
};
export const solverUses = (c: Component | undefined, key: string) => !!c && !!solved[c.kind]?.includes(key);

export function checkGeometry(model: BridgeModel) {
  const hangers = model.components.filter((c) => c.kind === "hanger").map((c) => Number(c.params.x));
  if (new Set(hangers).size !== hangers.length) throw Error("Duplicate hanger position");
  for (const c of model.components) {
    const p = c.params;
    if (
      c.kind === "cable" &&
      !(
        Number(p.anchorWestX) < Math.min(...hangers, Number(p.anchorEastX)) &&
        Number(p.anchorEastX) > Math.max(...hangers)
      )
    )
      throw Error("Check the anchors and hanger positions");
    if (c.kind === "girder" && !(p.xStart < p.xEnd)) throw Error("Check girder end positions");
    if (
      c.kind === "support" &&
      (p.side === "west" ? Number(p.x) >= Math.min(...hangers) : Number(p.x) <= Math.max(...hangers))
    )
      throw Error("Check deck support positions");
  }
}

// Preview uses exactly the same validation and tool semantics as commit. Nothing
// is published to subscribers, the transcript or storage until the batch passes.
export function simulate(s: Session, proposal: Proposal) {
  if (proposal.revision !== s.model.revision) throw Error("Stale proposal");
  let next: Session = { ...s, proposal: undefined, status: proposal.previous };
  const results = [];
  if (proposal.source === "restore" || proposal.source === "undo") {
    const snapshot = proposal.source === "undo" ? s.undoDraft : s.runs[proposal.restoreIndex!]?.model;
    if (!snapshot) throw Error("Missing snapshot");
    next = { ...next, model: { components: snapshot.components, revision: s.model.revision + 1 } };
  } else {
    const ids = new Set();
    for (const block of proposal.blocks) {
      if (ids.has(block.input.id)) throw Error("Group all changes to the same component in one update");
      ids.add(block.input.id);
      if (
        !["update_component", "remove_component", "add_component"].includes(block.name) ||
        (proposal.scope && block.input.id !== proposal.scope)
      )
        throw Error("Outside selected component");
      const out = applyTool(next, block);
      if (out.result.is_error) throw Error(out.result.content);
      next = out.session;
      results.push(out.result);
    }
  }
  checkGeometry(next.model);
  return { next, results, changes: differences(s.model, next.model) };
}
