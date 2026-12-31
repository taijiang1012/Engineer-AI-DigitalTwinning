import type { Intake } from "../projects/intake";
import { pendingTargets } from "../task/target";
import type { ModelComponent, ModelSession } from "./engine";
import { modelSheet, type ChecklistItem } from "./modelSheet";

// Status colour of each part in the 3D view and the component list. Precedence
// (selection is applied by the views on top): problem (red) > question (amber) > normal.
// "Material not confirmed by a human" is deliberately not a status here: every freshly
// imported part has it, so it would colour the whole model and hide real findings.

export type PartTone = "problem" | "question";
export type ProblemReason = { kind: "check" | "schematic" | "input"; text: [string, string] };

/** Written into the position source ref by femSheet when the plugin's build did not place a part. */
export const SCHEMATIC_POSITION: [string, string] = ["示意位置：插件信息表只用文字描述位置", "schematic placement: the plugin's sheet gives positions in words"];

/** Model-check items whose "missing" status means the listed parts fail a geometric check. */
const FAILING: ChecklistItem["key"][] = ["connections", "loadPath", "consistency"];

// What the connections check requires of each kind (see modelSheet checkConnections).
const CONNECTION: Partial<Record<ModelComponent["kind"], [string, string]>> = {
  bearing: ["连接未通过：支座上下没有都与构件接触", "Connections: bearing not in contact both above and below"],
  hanger: ["连接未通过：吊杆上端没有落在主缆上", "Connections: hanger top not on a cable"],
  girder: ["连接未通过：主梁端部没有落在支座或桥台上", "Connections: girder ends not on a bearing or buttress"],
};
function checkText(item: ChecklistItem, kind: ModelComponent["kind"] | undefined): [string, string] {
  if (item.key === "connections" && kind && CONNECTION[kind]) return CONNECTION[kind]!;
  if (item.key === "loadPath") return ["传力路径未通过：没有经相接构件连到桥墩或桥台", "Load path: does not reach a pier or abutment through touching members"];
  return [`${item.title[0]}未通过`, `${item.title[1]} check failed`];
}

export type PartStatusInput = {
  session: Pick<ModelSession, "components" | "undo">;
  intake?: Intake;
  /** Unanswered review questions (answered ones must already be filtered out). */
  openQuestions?: readonly string[];
  /** assessModel results; only per-part errors (invalid id, parameters, coordinates) count. */
  checks?: readonly { status: string; componentId?: string; title: string }[];
  /** A precomputed modelSheet checklist, to avoid computing the contact graph twice. */
  checklist?: readonly ChecklistItem[];
};

export type PartStatusResult = {
  /** Every flagged part with its tone; parts not in the map are normal. */
  tones: Map<string, PartTone>;
  /** Why each red part is red. */
  reasons: Map<string, ProblemReason[]>;
  problems: number;
  questions: number;
};

export function partStatus(input: PartStatusInput): PartStatusResult {
  const { session, intake } = input;
  const ids = new Set(session.components.map(c => c.id));
  const reasons = new Map<string, ProblemReason[]>();
  const add = (id: string | undefined, reason: ProblemReason) => {
    if (!id || !ids.has(id)) return;
    const list = reasons.get(id) ?? [];
    if (!list.some(r => r.text[1] === reason.text[1])) list.push(reason);
    reasons.set(id, list);
  };

  // 1. Geometric model checks that fail on named parts (not connected, no load path, sheet mismatch).
  const checklist = input.checklist ?? modelSheet(session as ModelSession, intake).checklist;
  const kinds = new Map(session.components.map(c => [c.id, c.kind]));
  for (const item of checklist)
    if (FAILING.includes(item.key) && item.status === "missing")
      for (const id of item.componentIds) add(id, { kind: "check", text: checkText(item, kinds.get(id)) });

  // 2. Position not taken from the plugin's built geometry (schematic fallback).
  for (const part of intake?.parts ?? []) {
    const ref = part.tags?.position?.ref ?? "";
    if (SCHEMATIC_POSITION.some(marker => ref.includes(marker)))
      add(part.id, { kind: "schematic", text: ["位置为示意，未取自插件几何", "Schematic position, not from the plugin geometry"] });
  }

  // 3. Per-part input errors from the parameter check.
  for (const check of input.checks ?? [])
    if (check.status === "error") add(check.componentId, { kind: "input", text: [check.title, check.title] });

  const tones = new Map<string, PartTone>();
  for (const id of reasons.keys()) tones.set(id, "problem");
  let questions = 0;
  for (const id of pendingTargets(session.components, [...(input.openQuestions ?? [])]))
    if (!tones.has(id)) { tones.set(id, "question"); questions++; }
  return { tones, reasons, problems: reasons.size, questions };
}
