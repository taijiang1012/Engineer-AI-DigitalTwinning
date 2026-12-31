import { z } from "zod";
import type { Bridge } from "../api/schema";
export const parameterSchema = z.object({
  length: z.number().min(0.05).max(500),
  // 10 mm minimum so slender rods (e.g. 1 1/2" hangers) keep their real diameter.
  width: z.number().min(0.01).max(50),
  height: z.number().min(0.05).max(60),
  offsetX: z.number().min(-10000).max(10000),
  offsetZ: z.number().min(-10000).max(10000),
  elasticModulus: z.number().min(100).max(300000),
  density: z.number().min(500).max(25000),
  poisson: z.number().min(0).max(0.49),
  material: z.enum(["C40 concrete", "C50 concrete", "Structural steel"]),
});
export type Parameters = z.infer<typeof parameterSchema>;
export type Field = Exclude<keyof Parameters, "material">;
export const fields: {
  key: Field;
  label: string;
  unit: string;
  step: number;
  min: number;
  max: number;
}[] = [
  { key: "length", label: "长度", unit: "m", step: 0.1, min: 0.05, max: 500 },
  { key: "width", label: "宽度", unit: "m", step: 0.1, min: 0.01, max: 50 },
  {
    key: "height",
    label: "高度 / 厚度",
    unit: "m",
    step: 0.05,
    min: 0.05,
    max: 60,
  },
  {
    key: "offsetX",
    label: "纵向偏移 X",
    unit: "mm",
    step: 10,
    min: -10000,
    max: 10000,
  },
  {
    key: "offsetZ",
    label: "横向偏移 Z",
    unit: "mm",
    step: 10,
    min: -10000,
    max: 10000,
  },
  {
    key: "elasticModulus",
    label: "弹性模量 E",
    unit: "MPa",
    step: 100,
    min: 100,
    max: 300000,
  },
  {
    key: "density",
    label: "密度 ρ",
    unit: "kg/m³",
    step: 10,
    min: 500,
    max: 25000,
  },
  {
    key: "poisson",
    label: "泊松比 ν",
    unit: "—",
    step: 0.01,
    min: 0,
    max: 0.49,
  },
];
// Simplified cross-sections in metres. Box girders have two equal webs; box and
// I sections need a bottom flange; T sections have none. Bearings are two steel
// plates around a core whose plan is 85% of the outline (schematic only).
const thickness = z.number().positive().finite();
export const sectionSchema = z.union([
  z.object({ type: z.enum(["box", "t", "i"]), web: thickness, top: thickness, bottom: thickness.optional() }).strict(),
  z.object({ type: z.literal("bearing"), plate: thickness }).strict(),
]);
export type Section = z.infer<typeof sectionSchema>;
const pathCoord = z.number().finite().min(-0.5).max(0.5);
export const pathSchema = z.array(z.tuple([pathCoord, pathCoord])).min(2).max(64);
// Unit direction of a straight beam or brace. Its length and cross-section remain local.
export const memberAxisSchema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()])
  .refine(v => Math.abs(Math.hypot(...v) - 1) < 1e-5, "Expected a unit direction");
export const componentSchema = z.object({
  id: z.string(),
  name: z.string(),
  group: z.string(),
  kind: z.enum([
    "deck",
    "pier",
    "bearing",
    "arch",
    "girder",
    "truss",
    "abutment",
    "cable",
    "hanger",
  ]),
  stage: z.number().int(),
  x: z.number(),
  // Vertical centre in metres. Legacy templates use a kind-specific schematic elevation.
  y: z.number().optional(),
  z: z.number(),
  parameters: parameterSchema,
  section: sectionSchema.optional(),
  // Cable polyline in local units: point = [u * length, v * height, 0] around the
  // assembly centre. Only valid for kind "cable" (see validPath).
  path: pathSchema.optional(),
  memberAxis: memberAxisSchema.optional(),
  // Generated material values are examples until the user checks their source.
  materialConfirmed: z.boolean().optional(),
});
export type ModelComponent = z.infer<typeof componentSchema>;
// A path is only meaningful for a cable; a missing path is always valid.
export function validPath(kind: string, path: unknown): boolean {
  if (path === undefined) return true;
  return kind === "cable" && pathSchema.safeParse(path).success;
}
/** Section and path both suit the component kind. Cables and hangers never take a section. */
export function validKindShape(c: Pick<ModelComponent, "kind" | "section" | "path" | "memberAxis">): boolean {
  if ((c.kind === "cable" || c.kind === "hanger") && c.section !== undefined) return false;
  if (c.memberAxis && c.kind !== "girder" && c.kind !== "truss" && c.kind !== "deck" && c.kind !== "arch" && c.kind !== "hanger" && c.kind !== "cable" && c.kind !== "pier") return false;
  return validPath(c.kind, c.path);
}
/** validKindShape plus the section fitting inside the outline p. */
export function validShape(c: Pick<ModelComponent, "kind" | "section" | "path" | "memberAxis" | "parameters">, p: Parameters = c.parameters): boolean {
  return validKindShape(c) && validSection(c.kind, c.section, p);
}
// A missing section is always valid. Otherwise the section type must suit the
// component kind and every plate must leave room inside the outline.
export function validSection(kind: string, section: ModelComponent["section"], p: Parameters): boolean {
  if (section === undefined) return true;
  const parsed = sectionSchema.safeParse(section);
  if (!parsed.success) return false;
  const sec = parsed.data;
  const { height, width } = p;
  if (sec.type === "bearing") return kind === "bearing" && 2 * sec.plate < height;
  if (kind !== "girder") return false;
  if (sec.type === "t") return sec.bottom === undefined && sec.top < height && sec.web < width;
  if (sec.bottom === undefined || sec.top + sec.bottom >= height) return false;
  return sec.type === "box" ? 2 * sec.web < width : sec.web < width;
}
export const parameterChangeSchema = z.object({
  field: z.enum(["length", "width", "height", "offsetX", "offsetZ", "elasticModulus", "density", "poisson", "material"]),
  label: z.string(),
  before: z.union([z.number(), z.string()]),
  after: z.union([z.number(), z.string()]),
  unit: z.string(),
});
export type ParameterChange = z.infer<typeof parameterChangeSchema>;
export const historyItemSchema = z.object({
  id: z.string(),
  time: z.string(),
  title: z.string(),
  detail: z.string(),
  action: z.enum(["apply", "undo", "confirm_material"]).optional(),
  componentId: z.string().optional(),
  componentName: z.string().optional(),
  actor: z.enum(["human", "ai_confirmed"]).optional(),
  actorLabel: z.string().optional(),
  source: z.string().optional(),
  changes: z.array(parameterChangeSchema).optional(),
  revisionBefore: z.number().int().nonnegative().optional(),
  revisionAfter: z.number().int().nonnegative().optional(),
  materialConfirmedBefore: z.boolean().optional(),
  materialConfirmedAfter: z.boolean().optional(),
  undoOf: z.string().optional(),
});
export type HistoryItem = z.infer<typeof historyItemSchema>;
export const steps = [
  "数据检查",
  "桥面分段",
  "桥墩与桥台",
  "支座识别",
  "主承重结构",
  "参数核对",
  "模型装配",
];
export const sessionSchema = z.object({
  schema: z.literal(1),
  bridgeId: z.string(),
  status: z.enum(["idle", "running", "paused", "needs_review", "completed"]),
  stage: z.number().int().min(0).max(6),
  tick: z.number().int().min(0).max(5),
  checkpointConfirmed: z.boolean(),
  revision: z.number().int().nonnegative(),
  components: z.array(componentSchema).min(1),
  history: z.array(historyItemSchema),
  undo: z.array(
    z.object({
      componentId: z.string(),
      before: parameterSchema,
      after: parameterSchema,
      historyId: z.string().optional(),
      actor: z.enum(["human", "ai_confirmed"]).optional(),
      actorLabel: z.string().optional(),
      source: z.string().optional(),
      materialConfirmedBefore: z.boolean().optional(),
      materialConfirmedAfter: z.boolean().optional(),
    }),
  ),
  selected: z.string(),
});
export type ModelSession = z.infer<typeof sessionSchema>;
export type Event =
  | { type: "reset"; session: ModelSession }
  | { type: "start" | "pause" | "resume" | "tick" | "confirm" | "undo" }
  | { type: "select"; id: string }
  | { type: "apply" | "apply_input"; id: string; parameters: Parameters; source: string; actor?: "human" | "ai_confirmed" }
  | { type: "confirm_material"; id: string; parameters?: Parameters; source?: string };
const base: Parameters = {
  length: 1,
  width: 1,
  height: 1,
  offsetX: 0,
  offsetZ: 0,
  elasticModulus: 32500,
  density: 2500,
  poisson: 0.2,
  material: "C40 concrete",
};
export function initialSession(
  bridge: Pick<Bridge, "id" | "length" | "model">,
): ModelSession {
  const components: ModelComponent[] = [];
  const add = (
    id: string,
    name: string,
    group: string,
    kind: ModelComponent["kind"],
    stage: number,
    x: number,
    z: number,
    params: Partial<Parameters>,
  ) =>
    components.push({
      id,
      name,
      group,
      kind,
      stage,
      x,
      z,
      materialConfirmed: false,
      parameters: {
        ...base,
        ...params,
        length: Number((params.length ?? base.length).toFixed(3)),
      },
    });
  const span = bridge.length / 3;
  for (let i = 0; i < 3; i++)
    add(
      "D" + (i + 1),
      "桥面段 D" + (i + 1),
      "桥面系统",
      "deck",
      1,
      (i - 1) * span,
      0,
      { length: Number(span.toFixed(3)), width: 12, height: 1.2 },
    );
  for (const [i, x] of [-bridge.length / 6, bridge.length / 6].entries()) {
    add("P" + (i + 1), "桥墩 P" + (i + 1), "下部结构", "pier", 2, x, 0, {
      length: 3,
      width: 2.4,
      height: 18,
    });
    for (const [j, z] of [-3.7, 3.7].entries())
      add(
        "B" + (i * 2 + j + 1),
        "支座 B" + (i * 2 + j + 1),
        "支座与连接",
        "bearing",
        3,
        x,
        z,
        {
          length: 1.2,
          width: 1.2,
          height: 0.6,
          elasticModulus: 200000,
          density: 7850,
          poisson: 0.3,
          material: "Structural steel",
        },
      );
  }
  for (const [i, x] of [-bridge.length / 2, bridge.length / 2].entries())
    add("AB" + (i + 1), "桥台 AB" + (i + 1), "下部结构", "abutment", 2, x, 0, {
      length: 4,
      width: 14,
      height: 20,
    });
  for (const [i, z] of [-3.7, 3.7].entries()) {
    const kind =
      bridge.model === "arch"
        ? "arch"
        : bridge.model === "truss"
          ? "truss"
          : "girder";
    add(
      "G" + (i + 1),
      (kind === "arch" ? "拱肋" : kind === "truss" ? "桁架" : "主梁") +
        " G" +
        (i + 1),
      "主承重结构",
      kind,
      4,
      0,
      z,
      {
        length: bridge.length * 0.92,
        width: 1,
        height: kind === "arch" ? 16 : kind === "truss" ? 9 : 2,
        material:
          bridge.model === "concrete" || bridge.model === "arch"
            ? "C40 concrete"
            : "Structural steel",
        elasticModulus:
          bridge.model === "arch" || bridge.model === "concrete"
            ? 32500
            : 200000,
        density:
          bridge.model === "arch" || bridge.model === "concrete" ? 2500 : 7850,
        poisson:
          bridge.model === "arch" || bridge.model === "concrete" ? 0.2 : 0.3,
      },
    );
  }
  return {
    schema: 1,
    bridgeId: bridge.id,
    status: "idle",
    stage: 0,
    tick: 0,
    checkpointConfirmed: false,
    revision: 0,
    components,
    history: [],
    undo: [],
    selected: "D1",
  };
}
const log = (s: ModelSession, title: string, detail: string, metadata: Partial<HistoryItem> = {}): ModelSession => ({
  ...s,
  history: [
    { id: crypto.randomUUID(), time: new Date().toISOString(), title, detail, ...metadata },
    ...s.history,
  ].slice(0, 100),
});
const materialFields: (keyof Parameters)[] = ["material", "elasticModulus", "density", "poisson"];
export function parameterChanges(before: Parameters, after: Parameters): ParameterChange[] {
  return changes(before, after).map((field) => {
    const definition = fields.find((item) => item.key === field);
    return { field, label: definition?.label ?? "材料", before: before[field], after: after[field], unit: definition?.unit ?? "—" };
  });
}
/** Only recorded entries have known attribution. Do not infer actors for legacy saves. */
export function latestUndoTarget(s: ModelSession) {
  const entry = s.undo.at(-1);
  if (!entry) return null;
  const component = s.components.find((item) => item.id === entry.componentId);
  if (!component) return null;
  const diffs = parameterChanges(entry.before, entry.after);
  return {
    componentId: entry.componentId,
    componentName: component.name,
    historyId: entry.historyId,
    changes: diffs,
    actor: entry.actor,
    actorLabel: entry.actorLabel ?? "历史修改（操作者未记录）",
    source: entry.source ?? "来源未记录",
    confirmationOnly: diffs.length === 0,
    materialConfirmedBefore: entry.materialConfirmedBefore,
    materialConfirmedAfter: entry.materialConfirmedAfter,
  };
}
export function transition(s: ModelSession, e: Event): ModelSession {
  if (e.type === "reset") return e.session.components.every(validKindShape) ? e.session : s;
  if (e.type === "select")
    return s.components.some((c) => c.id === e.id)
      ? { ...s, selected: e.id }
      : s;
  if (e.type === "start" && s.status === "idle")
    return log(
      { ...s, status: "running" },
      "开始模拟建模",
      "按阶段装配示意构件；未连接重建服务。",
    );
  if (e.type === "pause" && s.status === "running")
    return log(
      { ...s, status: "paused" },
      "用户暂停",
      "当前阶段与已生成构件保持不变。",
    );
  if (e.type === "resume" && s.status === "paused")
    return log({ ...s, status: "running" }, "继续建模", steps[s.stage]);
  if (e.type === "confirm" && s.status === "needs_review")
    return log(
      { ...s, status: "paused", checkpointConfirmed: true },
      "人工确认支座位置",
      "用户已核对示例支座位置；可以继续。",
    );
  if (e.type === "tick" && s.status === "running") {
    if (s.tick < 4) return { ...s, tick: s.tick + 1 };
    if (s.stage === 6)
      return log(
        { ...s, status: "completed", tick: 5 },
        "示意模型已完成",
        "仅完成几何装配与输入范围检查；未执行物理求解。",
      );
    const next = { ...s, stage: s.stage + 1, tick: 0 };
    if (next.stage === 3 && !s.checkpointConfirmed && s.components.some(c=>c.id==="B2"))
      return log(
        { ...next, status: "needs_review", selected: "B2" },
        "需要人工介入 · 支座 B2",
        "请按资料核对支座位置，或修正偏移量后确认。",
      );
    return log(next, "阶段完成", steps[s.stage] + " → " + steps[next.stage]);
  }
  if (e.type === "confirm_material" && s.status !== "running") {
    const component = s.components.find((item) => item.id === e.id);
    if (!component) return s;
    const parsed = parameterSchema.safeParse(e.parameters ?? component.parameters);
    if (!parsed.success || !validShape(component, parsed.data)) return s;
    const diffs = parameterChanges(component.parameters, parsed.data);
    if (!diffs.length && component.materialConfirmed) return s;
    const id = crypto.randomUUID();
    const nextRevision = s.revision + (diffs.length ? 1 : 0);
    const source = e.source ?? "人工核对材料及材料参数";
    const beforeConfirmed = component.materialConfirmed === true;
    return log({
      ...s,
      revision: nextRevision,
      components: s.components.map((item) => item.id === e.id ? { ...item, parameters: parsed.data, materialConfirmed: true } : item),
      undo: [...s.undo, { componentId: component.id, before: component.parameters, after: parsed.data, historyId: id, actor: "human" as const, actorLabel: "你（手动操作）", source, materialConfirmedBefore: beforeConfirmed, materialConfirmedAfter: true }].slice(-30),
    }, "材料信息已确认 · " + component.id,
    diffs.length ? "用户核对并保存材料信息；参数已改变，需要重新计算。" : "用户核对了当前材料、弹性模量、密度和泊松比；计算参数未改变。",
    { id, action: "confirm_material", componentId: component.id, componentName: component.name, actor: "human", actorLabel: "你（手动操作）", source, changes: diffs, revisionBefore: s.revision, revisionAfter: nextRevision, materialConfirmedBefore: beforeConfirmed, materialConfirmedAfter: true });
  }
  if (
    (e.type === "apply" || e.type === "apply_input") &&
    s.status !== "running" && (e.type === "apply_input" || s.status !== "idle")
  ) {
    const c = s.components.find((c) => c.id === e.id);
    const parsed = parameterSchema.safeParse(e.parameters);
    if (
      !c ||
      !parsed.success ||
      !validShape(c, parsed.data) ||
      (e.type === "apply" && c.stage > s.stage) ||
      !changes(c.parameters, parsed.data).length
    )
      return s;
    const id = crypto.randomUUID();
    const localInstruction = /本地.*(?:指令|演示)|指令解析/.test(e.source);
    const actor = e.actor ?? (e.type === "apply_input" || e.source === "人工参数编辑" || localInstruction ? "human" : "ai_confirmed");
    const actorLabel = localInstruction ? "本地指令解析 · 由你确认" : actor === "human" ? "你（手动操作）" : e.source + " 建议 · 由你确认";
    const beforeConfirmed = c.materialConfirmed === true;
    const afterConfirmed = changes(c.parameters, parsed.data).some((field) => materialFields.includes(field)) ? false : beforeConfirmed;
    return log(
      {
        ...s,
        revision: s.revision + 1,
        components: s.components.map((c) =>
          c.id === e.id ? { ...c, parameters: parsed.data, materialConfirmed: afterConfirmed } : c,
        ),
        undo: [
          ...s.undo,
          { componentId: c.id, before: c.parameters, after: parsed.data, historyId: id, actor, actorLabel, source: e.source, materialConfirmedBefore: beforeConfirmed, materialConfirmedAfter: afterConfirmed },
        ].slice(-30),
      },
      "修正已应用 · " + c.id,
      e.source + " · v" + (s.revision + 1) + " · 未进行结构校核",
      { id, action: "apply", componentId: c.id, componentName: c.name, actor, actorLabel, source: e.source, changes: parameterChanges(c.parameters, parsed.data), revisionBefore: s.revision, revisionAfter: s.revision + 1, materialConfirmedBefore: beforeConfirmed, materialConfirmedAfter: afterConfirmed },
    );
  }
  if (e.type === "undo" && s.status !== "running" && s.undo.length) {
    const last = s.undo.at(-1)!;
    const component = s.components.find((item) => item.id === last.componentId);
    if (!component) return s;
    const diffs = parameterChanges(component.parameters, last.before);
    // Old undo records have no confirmation metadata. Material edits cannot
    // restore a claim of confirmation whose previous state was never recorded.
    const restoredConfirmation = last.materialConfirmedBefore ?? (diffs.some((item) => materialFields.includes(item.field)) ? false : component.materialConfirmed === true);
    const nextRevision = s.revision + (diffs.length ? 1 : 0);
    return log(
      {
        ...s,
        revision: nextRevision,
        components: s.components.map((c) =>
          c.id === last.componentId ? { ...c, parameters: last.before, materialConfirmed: restoredConfirmation } : c,
        ),
        undo: s.undo.slice(0, -1),
      },
      "撤销修正 · " + last.componentId,
      diffs.length ? "已恢复上一个参数版本；需要重新计算。" : "已撤销材料确认；计算参数未改变。",
      { action: "undo", componentId: component.id, componentName: component.name, actor: "human", actorLabel: "你（手动操作）", source: "撤销修改", changes: diffs, revisionBefore: s.revision, revisionAfter: nextRevision, materialConfirmedBefore: component.materialConfirmed === true, materialConfirmedAfter: restoredConfirmation, undoOf: last.historyId },
    );
  }
  return s;
}
export function progress(s: ModelSession) {
  return s.status === "completed"
    ? 100
    : Math.floor(((s.stage * 5 + s.tick) / 35) * 100);
}
// Deliberately bounded local interpreter. No provider or engineering agent is called.
export function interpretPrompt(
  text: string,
  current: Parameters,
): { parameters?: Parameters; message: string } {
  const next = { ...current };
  let changes = 0;
  const aliases: Record<Field, string> = {
    length: "长度|length",
    width: "宽度|width",
    height: "高度|厚度|height|depth|thickness",
    offsetX: "纵向偏移(?:\\s*X)?|偏移\\s*X|offset\\s*X",
    offsetZ: "横向偏移(?:\\s*Z)?|偏移\\s*Z|offset\\s*Z",
    elasticModulus: "弹性模量(?:\\s*E)?|modulus|\\bE\\b",
    density: "密度|density",
    poisson: "泊松比|poisson",
  };
  const matches: { start: number; end: number }[] = [];
  for (const f of fields) {
    const re = new RegExp(
      "(?:" +
        aliases[f.key] +
        ")\\s*(?:改为|改成|设为|设置为|调整为|设置成|为|to|=|:|：)?\\s*(-?\\d+(?:\\.\\d+)?)\\s*(GPa|MPa|kg/m[³3]|kg／m³|mm|cm|m|毫米|厘米|米|吉帕|兆帕|千克每立方米)?",
      "gi",
    );
    const found = [...text.matchAll(re)];
    if (found.length > 1)
      return {
        message: "同一个参数出现多次。请每次只为一个参数指定一个目标值。",
      };
    const m = found[0];
    if (!m) continue;
    let value = Number(m[1]);
    const units: Record<string, string> = {
      毫米: "mm", 厘米: "cm", 米: "m", 吉帕: "gpa", 兆帕: "mpa", 千克每立方米: "kg/m³",
    };
    const unit = units[m[2]] ?? (m[2] || "").toLowerCase();
    if (["length", "width", "height"].includes(f.key)) {
      if (unit && !["m", "mm", "cm"].includes(unit))
        return { message: f.label + "需要长度单位 m、cm 或 mm。" };
      if (unit === "mm") value /= 1000;
      if (unit === "cm") value /= 100;
    } else if (["offsetX", "offsetZ"].includes(f.key)) {
      if (unit && !["m", "mm", "cm"].includes(unit))
        return { message: "偏移量需要 m、cm 或 mm。" };
      if (unit === "m") value *= 1000;
      if (unit === "cm") value *= 10;
    } else if (f.key === "elasticModulus") {
      if (unit && !["gpa", "mpa"].includes(unit))
        return { message: "弹性模量需要 MPa 或 GPa。" };
      if (unit === "gpa") value *= 1000;
    } else if (f.key === "poisson" && unit)
      return { message: "泊松比没有单位。" };
    else if (
      f.key === "density" &&
      unit &&
      !["kg/m³", "kg/m3", "kg／m³"].includes(unit)
    )
      return { message: "密度需要 kg/m³。" };
    next[f.key] = value;
    changes++;
    matches.push({ start: m.index!, end: m.index! + m[0].length });
  }
  const material = text.match(
    /(?:材料|material)\s*(?:改为|设为|为|to|=|:|：)?\s*(C40|C50|钢材|钢|steel)/i,
  );
  if (material) {
    next.material = /C40/i.test(material[1])
      ? "C40 concrete"
      : /C50/i.test(material[1])
        ? "C50 concrete"
        : "Structural steel";
    changes++;
    matches.push({
      start: material.index!,
      end: material.index! + material[0].length,
    });
  }
  if (!changes)
    return {
      message:
        "演示解析器只支持明确的参数与数值，例如「宽度改为 2.8 m，弹性模量改为 32 GPa」。对齐点云、补全几何等请求需要真实建模服务。",
    };
  // Reject unhandled numerical instructions rather than silently applying a partial request.
  const rest = text
    .split("")
    .map((c, i) => (matches.some((m) => i >= m.start && i < m.end) ? " " : c))
    .join("");
  const unhandled = rest
    .replace(/\b(?:please|and|then|set|change|the|to)\b/gi, "")
    .replace(
      /请|将|把|并且|同时|以及|并|和|帮我|这个构件|该构件|的|一下|[、，。；：,;.!！\s]/g,
      "",
    );
  if (unhandled.length)
    return {
      message:
        "这条指令包含未支持的操作。请拆成明确的参数修改，其他操作需要真实建模服务；本次没有生成修改。",
    };
  const parsed = parameterSchema.safeParse(next);
  if (!parsed.success)
    return {
      message:
        "参数超出允许的演示输入范围：" +
        parsed.error.issues.map((i) => String(i.path[0])).join("、") +
        "。未修改模型。",
    };
  if (
    !Object.keys(current).some(
      (k) =>
        current[k as keyof Parameters] !== parsed.data[k as keyof Parameters],
    )
  )
    return { message: "指定值与当前值相同，无需修改。" };
  return {
    parameters: parsed.data,
    message:
      "已解析目标值，等待你确认预览。仅检查输入范围，未验证材料匹配或结构安全。",
  };
}
export function changes(a: Parameters, b: Parameters) {
  return (Object.keys(a) as (keyof Parameters)[]).filter((k) => a[k] !== b[k]);
}
export function sessionKey(id: string) {
  return "smartbridge.modeling.v1." + id;
}
export function restoreSession(
  raw: string | null,
  bridge: Pick<Bridge, "id" | "length" | "model">,
  inputs?: ModelComponent[],
): ModelSession {
  const expected = initialSession(bridge);
  if (inputs?.length) {
    expected.components = inputs;
    expected.selected = inputs[0].id;
    expected.checkpointConfirmed = !inputs.some(c => c.id === "B2");
  }
  if (raw) {
    try {
      const parsed = sessionSchema.parse(JSON.parse(raw));
      if (
        parsed.bridgeId === bridge.id &&
        parsed.components.length === expected.components.length &&
        expected.components.every((c) =>
          parsed.components.some((p) => p.id === c.id && p.kind === c.kind),
        ) &&
        parsed.components.some((c) => c.id === parsed.selected) &&
        parsed.components.every(validKindShape)
      )
        return {
          ...parsed,
          status: parsed.status === "running" ? "paused" : parsed.status,
        };
    } catch {}
  }
  return expected;
}
