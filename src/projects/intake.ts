import { z } from "zod";
import { worldBox } from "../modeling/assemblyGeometry";
import { componentSchema, fields, memberAxisSchema, parameterSchema, pathSchema, validShape, type ModelComponent, type Parameters } from "../modeling/engine";

export const kinds = {
  deck: ["D", "桥面", 1], pier: ["P", "桥墩", 2], abutment: ["AB", "桥台", 2],
  bearing: ["B", "支座", 3], girder: ["G", "主梁", 4], arch: ["A", "拱肋", 4], truss: ["T", "桁架", 4],
  // Suspension members hang from the anchorages before the deck is carried.
  cable: ["C", "主缆", 4], hanger: ["H", "吊杆", 5],
} as const;
type Kind = keyof typeof kinds;
export const materials = parameterSchema.shape.material.options;
export const columns = [
  { key: "x", label: "X", unit: "m", min: -5000, max: 5000 },
  { key: "y", label: "Y", unit: "m", min: -5000, max: 5000 },
  { key: "z", label: "Z", unit: "m", min: -5000, max: 5000 },
  ...fields.filter(f => f.key !== "offsetX" && f.key !== "offsetZ"),
  { key: "material", label: "材料", unit: "" },
  ...fields.filter(f => f.key === "offsetX" || f.key === "offsetZ"),
] as const;
export type Key = keyof Parameters | "x" | "y" | "z";
type Values = Record<Key, string>;
// Optional simplified cross-section, kept as text until checked. Thicknesses are
// never guessed: a chosen section with a missing or empty thickness blocks creation.
export const sectionTypes = ["box", "t", "i", "bearing"] as const;
export type SectionType = typeof sectionTypes[number];
export const sectionKeys = ["web", "top", "bottom", "plate"] as const;
export type SectionKey = typeof sectionKeys[number];
export type SectionText = { type: SectionType | ""; web: string; top: string; bottom: string; plate: string };
export type InvalidKey = Key | "section" | SectionKey | "path";
export const sectionLabels: Record<SectionType, [string, string]> = {
  box: ["箱梁", "Box girder"], t: ["T 梁", "T-girder"], i: ["工字梁", "I-girder"], bearing: ["支座钢板", "Bearing plates"],
};
export const sectionFieldLabels: Record<SectionKey, [string, string]> = {
  web: ["腹板厚", "Web thickness"], top: ["顶板厚", "Top flange"], bottom: ["底板厚", "Bottom flange"], plate: ["钢板厚", "Plate thickness"],
};
/** Section types offered for a component kind. */
export function sectionOptions(kind: string): SectionType[] {
  return kind === "girder" ? ["box", "t", "i"] : kind === "bearing" ? ["bearing"] : [];
}
/** Thicknesses a section type requires. */
export function sectionFields(type: SectionType | ""): SectionKey[] {
  return type === "bearing" ? ["plate"] : type === "t" ? ["web", "top"] : type ? ["web", "top", "bottom"] : [];
}
export const emptySection = (): SectionText => ({ type: "", web: "", top: "", bottom: "", plate: "" });
export type Row = {
  id: string; name: string; group: string; stage: number; kind: Kind; generated: boolean;
  values: Values; source: string; section: SectionText;
  /** Cable polyline (see engine componentSchema.path); only valid for cables. */
  path?: [number, number][];
  memberAxis?: ModelComponent["memberAxis"];
};
export type Draft = {
  structure: "concrete" | "girder" | "arch" | "truss" | "suspension";
  length?: number;
  rows: Row[];
};
// Where a value came from: 资料给出 / 按约定 / 框架估算 / 缺失. Same shape as
// modeling/modelSheet SheetCell; defined here so the intake schema can store it.
export const sourceTagSchema = z.enum(["given", "convention", "estimated", "missing"]);
export const sheetCellSchema = z.object({ tag: sourceTagSchema, ref: z.string().max(200).optional() });
export const intakeSchema = z.object({
  model: z.string().max(180).optional(),
  plan: z.string().max(40000).optional(),
  parts: z.array(z.object({
    id: z.string().max(80), source: z.string().max(500),
    generated: z.boolean(), edited: z.array(z.string().max(32)),
    tags: z.object({
      position: sheetCellSchema.optional(), section: sheetCellSchema.optional(),
      material: sheetCellSchema.optional(), mass: sheetCellSchema.optional(),
    }).optional(),
  })).max(500),
});
export type Intake = z.infer<typeof intakeSchema>;

const numberCell = z.union([z.number(), z.string().max(64)]).nullish();
const sectionDraft = z.object({
  type: z.string().trim().max(40).nullish(),
  web: numberCell, top: numberCell, bottom: numberCell, plate: numberCell,
}).nullish();
function sectionType(value: string): SectionType | "" | undefined {
  const text = value.trim().toLowerCase().replace(/[\s_\-形型截面]/g, "");
  if (!text || text === "none" || text === "无") return "";
  if (["box", "箱", "箱梁", "boxgirder"].includes(text)) return "box";
  if (["t", "t梁", "tgirder", "tbeam"].includes(text)) return "t";
  if (["i", "工", "工字", "工字梁", "工字钢", "igirder", "ibeam"].includes(text)) return "i";
  if (["bearing", "支座", "支座钢板", "plate", "plates"].includes(text)) return "bearing";
  return undefined;
}
const componentDraft = z.object({
  id: z.string().trim().max(80).regex(/^[^\u0000-\u001f]*$/).optional(), name: z.string().trim().max(180).optional(),
  group: z.string().trim().max(180).optional(), kind: componentSchema.shape.kind,
  stage: z.number().int().min(0).max(6).optional(), source: z.string().trim().max(500).optional(),
  x: numberCell, y: numberCell, z: numberCell,
  parameters: z.object({
    length: numberCell, width: numberCell, height: numberCell, offsetX: numberCell, offsetZ: numberCell,
    elasticModulus: numberCell, density: numberCell, poisson: numberCell, material: z.string().max(80).nullish(),
  }).optional(),
  section: sectionDraft,
  memberAxis: memberAxisSchema.nullish(),
  path: z.array(z.tuple([z.number(), z.number()])).max(64).nullish(),
});
const inputSchema = z.object({
  structure: z.enum(["concrete", "girder", "arch", "truss", "suspension"]).optional(),
  length: z.number().positive().max(1000).optional(),
  components: z.array(componentDraft).min(1).max(500),
});

function material(value: string) {
  if (/^C40(\s*混凝土| concrete)?$/i.test(value)) return "C40 concrete";
  if (/^C50(\s*混凝土| concrete)?$/i.test(value)) return "C50 concrete";
  if (/^(结构钢|钢材|钢|steel|structural steel)$/i.test(value)) return "Structural steel";
  return value;
}

// Reserve every supplied ID first. A generated ID must never displace a later drawing ID.
export function prepareDraft(input: unknown, en = false): Draft {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    const path = parsed.error.issues[0].path;
    const location = typeof path[1] === "number" ? ` #${path[1] + 1} · ${path.slice(2).join(".")}` : "";
    throw Error((en ? "Invalid component data. Check types, units, and the count (1–500)." : "构件数据无效，请核对类型、单位和数量（1–500）。") + location);
  }
  const { components, length, structure } = parsed.data;
  const ids = new Set<string>();
  for (const c of components) {
    if (!c.id) continue;
    if (ids.has(c.id)) throw Error((en ? "Duplicate ID · " : "构件编号重复 · ") + c.id);
    ids.add(c.id);
  }
  const rows = components.map(c => {
    const [prefix, label, stage] = kinds[c.kind];
    let id = c.id;
    if (!id) {
      let i = 1;
      while (ids.has(prefix + i)) i++;
      id = prefix + i;
      ids.add(id);
    }
    const raw = { offsetX: 0, offsetZ: 0, ...c.parameters, x: c.x, y: c.y, z: c.z };
    const values = Object.fromEntries(columns.map(({ key }) => [key, String(raw[key] ?? "").trim()])) as Values;
    values.material = material(values.material);
    const section = emptySection();
    if (c.section) {
      const type = sectionType(c.section.type ?? "");
      if (type === undefined) throw Error((en ? "Unsupported section type · " : "不支持的截面类型 · ") + id + " · " + c.section.type);
      section.type = type;
      // Keep every supplied thickness, even unused ones, so the reviewer sees and resolves them.
      for (const key of sectionKeys) section[key] = String(c.section[key] ?? "").trim();
    }
    // Keep a supplied path as given; validateRow rejects it on a non-cable.
    const path = c.path ? c.path.map(([u, v]) => [u, v] as [number, number]) : undefined;
    return {
      id, generated: !c.id, name: c.name || (en ? c.kind : label), group: c.group || label,
      kind: c.kind, stage: c.stage ?? stage, values, source: c.source ?? "", section, ...(c.memberAxis ? { memberAxis: c.memberAxis } : {}), ...(path ? { path } : {}),
    };
  });
  return { structure: structure ?? (rows.some(c => c.kind === "cable") ? "suspension" : rows.some(c => c.kind === "arch") ? "arch" : rows.some(c => c.kind === "truss") ? "truss" : "girder"), length, rows };
}

const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
function checkSection(row: Row, invalid: InvalidKey[]) {
  const section = row.section ?? emptySection();
  if (!section.type) {
    if (sectionKeys.some(k => section[k]?.trim())) invalid.push("section");
    return undefined;
  }
  if (!sectionOptions(row.kind).includes(section.type)) { invalid.push("section"); return undefined; }
  const needed = sectionFields(section.type);
  const numbers: Partial<Record<SectionKey, number>> = {};
  for (const key of sectionKeys) {
    const text = (section[key] ?? "").trim();
    if (!needed.includes(key)) { if (text) invalid.push(key); continue; }
    const value = Number(text);
    if (!decimal.test(text) || !Number.isFinite(value) || value <= 0 || value > 50) invalid.push(key);
    else numbers[key] = value;
  }
  if (section.type === "bearing") return { type: "bearing" as const, plate: numbers.plate! };
  return { type: section.type, web: numbers.web!, top: numbers.top!, ...(section.type === "t" ? {} : { bottom: numbers.bottom! }) };
}

export function validateRow(row: Row) {
  const { id, name, kind, group, stage, values } = row;
  const invalid: InvalidKey[] = [];
  const numbers: Partial<Record<Key, number>> = {};
  for (const column of columns) {
    const key = column.key;
    if (key === "material") {
      if (!parameterSchema.shape.material.safeParse(values[key]).success) invalid.push(key);
      continue;
    }
    const text = values[key].trim();
    const value = Number(text);
    if (!decimal.test(text) || !Number.isFinite(value)
        || ("min" in column && (value < column.min || value > column.max))) invalid.push(key);
    else numbers[key] = value;
  }
  const section = checkSection(row, invalid);
  // Cables and hangers never take a section; only a cable takes a path.
  if ((kind === "cable" || kind === "hanger") && row.section?.type && !invalid.includes("section")) invalid.push("section");
  if (row.path !== undefined && (kind !== "cable" || !pathSchema.safeParse(row.path).success)) invalid.push("path");
  if (invalid.length) return { invalid };
  const { x, y, z, ...params } = numbers;
  const parameters = parameterSchema.parse({ ...params, material: values.material });
  // Thicknesses must fit inside the outline (e.g. top + bottom < height).
  const path = row.path;
  if (!validShape({ kind, section, path, parameters, memberAxis: row.memberAxis })) return { invalid: ["section"] as InvalidKey[] };
  const component = componentSchema.parse({
    id, name, group, kind, stage, x, y, z, parameters, memberAxis: row.memberAxis, ...(section ? { section } : {}), ...(path ? { path } : {}), materialConfirmed: false,
  });
  return { component, invalid };
}

export function finishDraft(draft: Draft, rows: Row[], en = false) {
  const components: ModelComponent[] = [];
  const parts: Intake["parts"] = [];
  for (const [index, row] of rows.entries()) {
    const result = validateRow(row);
    if (!result.component || draft.rows[index]?.id !== row.id) throw Error((en ? "Check component " : "请核对构件 ") + row.id);
    components.push(result.component);
    const before = draft.rows[index];
    const edited: string[] = columns.map(c => c.key).filter(k => row.values[k] !== before.values[k]);
    if ((row.section?.type ?? "") !== (before.section?.type ?? "")) edited.push("section");
    for (const k of sectionKeys) if ((row.section?.[k] ?? "") !== (before.section?.[k] ?? "")) edited.push("section." + k);
    parts.push({ id: row.id, source: row.source, generated: row.generated, edited });
  }
  if (!components.length || components.length !== draft.rows.length) throw Error(en ? "Component list changed." : "构件列表已变化。");
  const ends = components.flatMap(c => {
    const p = c.parameters;
    const box = worldBox(c, [p.length, p.height, p.width]);
    return [box.lo[0], box.hi[0]];
  });
  const extent = Math.max(...ends) - Math.min(...ends);
  const length = draft.length ?? extent;
  if (!(extent > 0 && extent <= 1000)) throw Error(en ? "Check X coordinates and units. Supported extent is up to 1,000 m." : "请核对 X 坐标和单位，当前支持的纵向范围最大为 1000 m。");
  return { input: { structure: draft.structure, length, components }, parts };
}

const headers: Record<string, string[]> = {
  id: ["编号", "构件编号"], kind: ["类型", "构件类型"], name: ["名称", "构件名称"], source: ["来源", "依据"],
  x: ["中心X", "纵向X"], y: ["中心Y", "竖向Y"], z: ["中心Z", "横向Z"],
  length: ["长度", "长"], width: ["宽度", "宽"], height: ["高度", "厚度", "高"],
  offsetX: ["纵向偏移", "偏移X"], offsetZ: ["横向偏移", "偏移Z"],
  material: ["材料", "材质"], elasticModulus: ["弹性模量", "E"], density: ["密度"], poisson: ["泊松比"],
  section: ["截面", "截面类型", "sectiontype"],
  web: ["web_m", "腹板厚", "腹板厚m", "腹板厚度", "腹板厚度m"], top: ["top_m", "顶板厚", "顶板厚m", "顶板厚度", "顶板厚度m"],
  bottom: ["bottom_m", "底板厚", "底板厚m", "底板厚度", "底板厚度m"], plate: ["plate_m", "钢板厚", "钢板厚m", "钢板厚度", "钢板厚度m"],
};
function normalize(value: string) { return value.toLowerCase().replace(/[\s_()（）]/g, "").replaceAll("³", "3"); }
const headerMap = new Map<string, string>();
for (const [key, labels] of Object.entries(headers)) {
  const unit = columns.find(c => c.key === key)?.unit;
  for (const label of [key, ...labels]) {
    headerMap.set(normalize(label), key);
    if (unit && unit !== "—") headerMap.set(normalize(label + unit), key);
  }
}
export function fromTable(data: unknown[][], en = false): Draft {
  const [header, ...rows] = data;
  const keys = (header ?? []).map(cell => headerMap.get(normalize(String(cell ?? ""))));
  if (!keys.includes("kind") || keys.some(key => !key) || new Set(keys).size !== keys.length) {
    throw Error(en ? "Check the header against the template. A kind is required. Unknown or duplicate columns and other units are unsupported."
      : "请对照模板核对表头，需有构件类型，不支持未知列、重复列或其他单位。");
  }
  const components = rows.flatMap((cells, index) => {
    const entries = Array.from(cells, cell => String(cell ?? "").trim());
    if (!entries.some(Boolean)) return [];
    if (entries.slice(keys.length).some(Boolean)) throw Error(en ? "Extra values after the last column." : "存在超出表头的数值。");
    const record = Object.fromEntries(keys.map((key, i) => [key, entries[i] ?? ""]));
    const { id, name, source, x, y, z, kind: raw, section: type, web, top, bottom, plate, ...parameters } = record;
    const hasSection = [type, web, top, bottom, plate].some(Boolean);
    const kind = (Object.keys(kinds) as Kind[]).find(k => k === raw.toLowerCase() || kinds[k][1] === raw)
      ?? (raw === "桥面板" ? "deck" : raw === "拱" ? "arch" : undefined);
    if (!kind) throw Error((en ? "Unsupported component type on row " : "不支持的构件类型，行号 ") + (index + 2) + " · " + raw);
    for (const k of ["offsetX", "offsetZ"]) if (!parameters[k]) delete parameters[k];
    return [{ id, name, kind, source: source || (en ? "Row " : "第 ") + (index + 2) + (en ? "" : " 行"), x, y, z, parameters,
      ...(hasSection ? { section: { type: type ?? "", web, top, bottom, plate } } : {}) }];
  });
  return prepareDraft({ components }, en);
}
export async function readSchedule(file: File, en = false) {
  if (file.size > 5_000_000) throw Error(en ? "Use a schedule up to 5 MB." : "构件表请控制在 5 MB 以内。");
  const ext = file.name.toLowerCase().split(".").at(-1);
  if (ext === "json") return prepareDraft(JSON.parse(await file.text()), en);
  let data: unknown[][];
  try {
    if (ext === "xlsx") {
      const { readSheet } = await import("read-excel-file/browser");
      data = await readSheet(file, 1);
    } else {
      const { parse } = await import("csv-parse/browser/esm/sync");
      data = parse(await file.text(), { bom: true, delimiter: ext === "tsv" ? "\t" : ",", trim: true, skip_empty_lines: true });
    }
  } catch {
    throw Error(en ? "Could not read the schedule. Check the template and file encoding." : "无法读取构件表，请检查模板、列数与文件编码。");
  }
  return fromTable(data, en);
}

// Cross-check matching IDs only. Never replace file coordinates or silently drop/add a part.
export function compareDrafts(table: Draft, ai: Draft, en = false) {
  const byId = new Map(ai.rows.map(row => [row.id, row]));
  const issues: string[] = [];
  for (const row of table.rows) {
    const other = byId.get(row.id);
    if (row.generated) {
      // An auto-assigned table ID is not a drawing ID; an equal AI ID proves nothing.
      if (other) byId.delete(row.id);
      issues.push(row.id + (en ? " · Auto-numbered in the schedule; match it to the drawing manually" : " · 构件表中为自动编号，请人工核对与图纸的对应关系"));
      continue;
    }
    if (!other || other.generated) {
      issues.push(row.id + (en ? " · No explicit match in AI output" : " · AI 草稿没有明确对应的编号"));
      continue;
    }
    byId.delete(row.id);
    const differences = columns.filter(({ key }) => other.values[key] && other.values[key] !== row.values[key] &&
      (key === "material" || !row.values[key] || Number(other.values[key]) !== Number(row.values[key])));
    const a = row.section ?? emptySection(), b = other.section ?? emptySection();
    const sectionDiff = [
      other.memberAxis && JSON.stringify(other.memberAxis) !== JSON.stringify(row.memberAxis)
        ? (en ? "member direction differs" : "构件轴向不一致") : "",
      other.path && JSON.stringify(other.path) !== JSON.stringify(row.path)
        ? (en ? "cable path differs" : "主缆线形不一致") : "",
      b.type && b.type !== a.type ? "section=" + b.type : "",
      ...sectionKeys.filter(k => b[k] && (!a[k] || Number(a[k]) !== Number(b[k]))).map(k => "section." + k + "=" + b[k] + "m"),
    ].filter(Boolean);
    if (row.kind !== other.kind || differences.length || sectionDiff.length) {
      issues.push(row.id + (en ? " · Check AI values " : " · 请核对 AI 读数 ") +
        [row.kind !== other.kind ? other.kind : "", ...differences.map(({ key, unit }) => key + "=" + other.values[key] + unit), ...sectionDiff].filter(Boolean).join(", "));
    }
  }
  for (const id of byId.keys()) issues.push(id + (en ? " · Only in AI output. Check the schedule." : " · 仅在 AI 草稿中出现，请核对构件表。"));
  return issues;
}
