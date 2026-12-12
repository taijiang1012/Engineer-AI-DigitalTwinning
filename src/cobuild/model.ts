import { z } from "zod";

// A bridge model is a list of components. The agent builds it one tool call at a time,
// so the 3D view, the step list and the analysis all read from the same list.
// Units: ft for positions, in for section sizes, ksi for moduli, kip for loads.

export const componentKinds = [
  "buttress", "cable", "hanger", "girder", "floorBeam", "deck", "column", "roofBeam", "support", "loadCase",
] as const;
export type ComponentKind = (typeof componentKinds)[number];

const num = z.number().finite();
const sideSchema = z.enum(["west", "east"]);

/** Parameter schema per component kind. Strict: unknown keys are rejected. */
export const paramSchemas = {
  buttress: z.object({ x: num, side: sideSchema, widthFt: num.positive().max(20), heightFt: num.positive().max(80) }).strict(),
  cable: z.object({
    areaIn2: num.positive().max(60), diameterIn: num.positive().max(12), Eksi: num.positive().max(40000),
    anchorWestX: num, anchorWestY: num, anchorEastX: num, anchorEastY: num,
  }).strict(),
  hanger: z.object({ x: num, cableY: num.positive().max(60), diameterIn: num.positive().max(6), Eksi: num.positive().max(40000) }).strict(),
  girder: z.object({ section: z.string().min(1).max(40), Ain2: num.positive().max(500), IxIn4: num.positive().max(1e6), Eksi: num.positive().max(40000), xStart: num, xEnd: num }).strict(),
  floorBeam: z.object({ section: z.string().min(1).max(40), spacingFt: num.positive().max(40), count: z.number().int().positive().max(60) }).strict(),
  deck: z.object({ widthFt: num.positive().max(60), slabPsf: num.positive().max(200), concrete: z.enum(["lightweight", "normal"]) }).strict(),
  column: z.object({ section: z.string().min(1).max(40), heightFt: num.positive().max(40) }).strict(),
  roofBeam: z.object({ section: z.string().min(1).max(40), heightFt: num.positive().max(40) }).strict(),
  support: z.object({ x: num, side: sideSchema, type: z.enum(["pin", "roller"]) }).strict(),
  loadCase: z.object({ dlPerHangerK: num.nonnegative().max(200), sidlLlPerHangerK: num.nonnegative().max(500) }).strict(),
} satisfies Record<ComponentKind, z.ZodType>;

export type Params<K extends ComponentKind = ComponentKind> = z.infer<(typeof paramSchemas)[K]>;

export const sourceSchema = z.object({
  sheets: z.array(z.string().max(20)).max(8).default([]),
  note: z.string().max(400).default(""),
});

export type Component = {
  id: string;
  kind: ComponentKind;
  label: string;
  params: Record<string, number | string>;
  source: z.infer<typeof sourceSchema>;
  /** Agent's own confidence 0–1. Below 0.7 the UI flags the component for review. */
  confidence: number;
  status: "proposed" | "confirmed" | "edited";
  /** Monotonic order in which the agent created it; drives the build animation. */
  order: number;
};

export type BridgeModel = { components: Component[]; revision: number };

export const emptyModel = (): BridgeModel => ({ components: [], revision: 0 });

export function byKind<K extends ComponentKind>(model: BridgeModel, kind: K) {
  return model.components.filter((c) => c.kind === kind) as (Component & { params: Params<K> })[];
}

export function validateParams(kind: ComponentKind, params: unknown) {
  return paramSchemas[kind].safeParse(params);
}

/** Short, stable fingerprint of the parts of the model that affect analysis. */
export function fingerprint(model: BridgeModel) {
  const relevant = model.components
    .filter((c) => ["cable", "hanger", "girder", "support", "loadCase"].includes(c.kind))
    .map((c) => c.id + ":" + JSON.stringify(c.params))
    .sort()
    .join("|");
  let hash = 2166136261;
  for (let i = 0; i < relevant.length; i++) hash = Math.imul(hash ^ relevant.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}

/** Which modeling inputs are still missing before an analysis can run. */
export function missingForAnalysis(model: BridgeModel): string[] {
  const missing: string[] = [];
  if (byKind(model, "cable").length !== 1) missing.push("cable");
  if (byKind(model, "hanger").length < 2) missing.push("hangers");
  if (byKind(model, "girder").length < 1) missing.push("deck girder");
  const supports = byKind(model, "support");
  if (!supports.some((s) => s.params.side === "west") || !supports.some((s) => s.params.side === "east")) missing.push("deck supports");
  if (byKind(model, "loadCase").length !== 1) missing.push("hanger loads");
  return missing;
}
