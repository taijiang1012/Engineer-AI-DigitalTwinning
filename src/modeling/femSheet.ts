// Ziluo fem plugin's model sheet (work/model_sheet.json + work/model_sheet_resolved.json, read by the
// connector's GET /fem/tasks/sheet) -> a SmartBridge project, the same shape openUiucExample() builds.
//
// The plugin's sheet says WHAT each object is and WHERE each answer comes from; it does not carry
// coordinates (the plugin's own build script places the members). So positions here are a schematic
// layout along the governing span, sections and materials are the sheet's readings converted to m / MPa /
// kg·m⁻³, and every value keeps the plugin's source tag:
//   given -> 资料给出 (given), convention -> 按约定, estimated / assumed -> 框架估算, missing -> 缺失.
// A component kind we have no counterpart for is kept as a generic part and asked about, never dropped.
import { z } from "zod";
import type { ModelComponent, Parameters } from "./engine";
import { PLUGIN_SUPPORT, type SheetCell, type SourceTag } from "./modelSheet";
import type { Intake } from "../projects/intake";
import { createProject, findProject, projectConfirmations, readProjects, saveFemImport, type Project } from "../projects/store";
import { SCHEMATIC_POSITION } from "./partStatus";

type Kind = ModelComponent["kind"];
type Lang = "zh" | "en";
const r6 = (x: number) => Math.round(x * 1e6) / 1e6 + 0;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const cut = (text: string, n = 200) => (text.length > n ? text.slice(0, n - 1) + "…" : text);

// ---- input schemas (loose: the plugin's sheet grows between versions) ------------
const text = z.union([z.string(), z.number(), z.boolean()]).transform(String);
const cellSchema = z.object({
  status: z.string().optional(), value: z.unknown().optional(),
  where: text.optional(), rule: text.optional(), why: text.optional(), effect: text.optional(), handling: text.optional(),
  at: z.record(z.string(), z.array(z.number())).optional().catch(undefined),
}).passthrough();
type Cell = z.infer<typeof cellSchema>;
const cell = cellSchema.optional().catch(undefined);
const rowSchema = z.object({
  id: text, name: text.optional(), kind: text.optional(), count: z.number().int().positive().optional().catch(undefined),
  location: cell, section: cell, material: cell, mass: cell, dofs: cell,
  of: z.array(text).optional().catch(undefined),
  area: z.object({ value: z.number(), unit: z.string() }).partial().optional().catch(undefined),
}).passthrough();
type Row = z.infer<typeof rowSchema>;
const rows = z.array(z.unknown()).optional().catch(undefined).transform(list =>
  (list ?? []).flatMap(r => { const p = rowSchema.safeParse(r); return p.success ? [p.data] : []; }));
export const femSheetSchema = z.object({
  units: z.string().optional().catch(undefined),
  axes: z.object({ vertical: z.string().optional(), along: z.string().optional() }).partial().optional().catch(undefined),
  global: z.object({ dimensions: cell, weight: cell }).passthrough().optional().catch(undefined),
  materials: z.record(z.string(), z.object({
    class: text.optional(), status: z.string().optional(), where: text.optional(),
    fc_MPa: z.number().optional(), fck_MPa: z.number().optional(), E_GPa: z.number().optional(), density_kgm3: z.number().optional(),
  }).passthrough()).optional().catch(undefined),
  components: rows, supports: rows, nonstructural: rows,
}).passthrough();
export type FemSheet = z.infer<typeof femSheetSchema>;
const resolvedSchema = z.object({
  units: z.string().nullish(),
  materials: z.record(z.string(), z.object({
    class: z.string().nullish(), E_GPa: z.number().nullish(), density_kgm3: z.number().nullish(), nu: z.number().nullish(), basis: z.string().nullish(),
  }).passthrough()).nullish(),
  components: z.array(z.object({
    id: text, section: z.unknown().optional(), material: z.unknown().optional(),
    section_model: z.object({ A: z.number().optional() }).passthrough().optional(),
  }).passthrough()).nullish().catch(null),
  nonstructural: z.array(z.object({ id: text, name: z.string().nullish(), total_kN: z.number().nullish(), arithmetic: z.string().nullish() }).passthrough()).nullish().catch(null),
}).passthrough();
const ledgerSchema = z.object({ sheet_id: text.optional(), basis: text.optional(), source: text.optional() }).passthrough();

const point = z.array(z.number()).min(3);
const buildGeometry = z.object({
  points: z.array(point).optional(),
  // Shell grids as inpgen writes them (xs × ys at height z, with a thickness), corner-point shell panels, or strip edges.
  xs: z.array(z.number()).optional(), ys: z.array(z.number()).optional(), z: z.number().optional(), thickness: z.number().optional(),
  corners: z.array(point).optional(),
  edge_a: z.array(point).optional(), edge_b: z.array(point).optional(),
}).passthrough();
/** The `build` of GET /fem/tasks/sheet: <run>/model/initial.build.json (inpgen-build-v1), reduced by the connector. */
export const femBuildSchema = z.object({
  file: z.string().nullish(), title: z.string().nullish(), up: z.string().nullish(), units: z.string().nullish(),
  components: z.record(z.string(), z.object({
    element: z.string().nullish(), material: z.string().nullish(), n_elements: z.number().nullish(),
    geometry: z.array(z.unknown()).transform(list => list.flatMap(g => { const p = buildGeometry.safeParse(g); return p.success ? [p.data] : []; })),
  }).passthrough()).catch({}),
  supports: z.record(z.string(), z.object({
    condition: z.string().nullish(), dofs: z.unknown().optional(),
    nodes: z.array(z.array(z.number()).min(4)).catch([]),
  }).passthrough()).catch({}),
}).passthrough();
export type FemBuild = z.infer<typeof femBuildSchema>;

/** `params`: the run's model/params.json when the connector sends it (only col_long_side is read). */
export type FemSheetInput = { openQuestions?: unknown; runId: string | null; sheet: unknown; resolved?: unknown; components?: unknown[]; drawings?: string[]; build?: unknown; params?: unknown };
export type FemSheetOptions = { name?: string; id?: string; lang?: Lang; goal?: "model" | "calibrate" };

// ---- units -------------------------------------------------------------------------
/** Length unit of each plugin unit system, in metres (MODEL_UNITS of tools/sheet.py). */
const modelLength: Record<string, number> = { "in-lbf-s (psi)": 0.0254, "m-kg-s (Pa)": 1, "mm-t-s (MPa)": 0.001, "m-t-s (kPa)": 1 };
const plainLength: Record<string, number> = { in: 0.0254, inch: 0.0254, ft: 0.3048, m: 1, mm: 0.001, cm: 0.01 };
const FT = 0.3048, IN = 0.0254;
const AREA: Record<string, number> = { in2: IN * IN, mm2: 1e-6, m2: 1, ft2: FT * FT };

/** "1 1/2", "1-1/2", "3/4", "4.125" -> number. */
function mixed(s: string): number {
  const t = s.trim();
  const m = /^(\d+(?:\.\d+)?)(?:[\s-]+(\d+)\/(\d+))?$|^(\d+)\/(\d+)$/.exec(t);
  if (!m) return NaN;
  if (m[4]) return Number(m[4]) / Number(m[5]);
  return Number(m[1]) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
}
const NUM = String.raw`(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)`;
const UNICODE_FRAC: Record<string, string> = { "¼": "1/4", "½": "1/2", "¾": "3/4", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8" };
const expandFractions = (s: string) => s.replace(/(\d)?([¼½¾⅛⅜⅝⅞])/g, (_, d, f) => (d ? `${d} ` : "") + UNICODE_FRAC[f]);
const formatInches = (inches: number): string => {
  const whole = Math.floor(inches + 1e-6);
  const rem = inches - whole;
  const fracs: [number, string][] = [[0, ""], [0.125, "⅛"], [0.25, "¼"], [0.375, "⅜"], [0.5, "½"], [0.625, "⅝"], [0.75, "¾"], [0.875, "⅞"]];
  const hit = fracs.find(([v]) => Math.abs(rem - v) < 0.02);
  if (hit) return `${whole || !hit[1] ? whole : ""}${hit[1]}`;
  return String(Math.round(inches * 100) / 100);
};
/** Every length written in a text, in metres, in reading order: 147'-4", 1 1/2", 20 ft, 6.5 m, 300 mm. */
export function lengthsIn(raw: string): number[] {
  const value = expandFractions(raw);
  const out: { at: number; m: number }[] = [];
  const taken: [number, number][] = [];
  const free = (a: number, b: number) => !taken.some(([x, y]) => a < y && x < b);
  const scan = (re: RegExp, f: (m: RegExpExecArray) => number) => {
    for (const m of value.matchAll(re)) {
      const a = m.index!, b = a + m[0].length;
      const v = f(m as RegExpExecArray);
      if (free(a, b) && Number.isFinite(v) && v > 0) { taken.push([a, b]); out.push({ at: a, m: v }); }
    }
  };
  scan(new RegExp(String.raw`(\d+(?:\.\d+)?)\s*['’]\s*-?\s*${NUM}?\s*(?:"|”|in\b)?`, "g"), m => Number(m[1]) * FT + (m[2] ? mixed(m[2]) * IN : 0));
  scan(new RegExp(String.raw`${NUM}\s*(?:"|”|in\.?(?![a-z])|inch(?:es)?)`, "gi"), m => mixed(m[1]) * IN);
  scan(new RegExp(String.raw`(\d+(?:\.\d+)?)\s*(?:ft|feet|foot)\b`, "gi"), m => Number(m[1]) * FT);
  scan(/(\d+(?:\.\d+)?)\s*mm\b/gi, m => Number(m[1]) / 1000);
  scan(/(\d+(?:\.\d+)?)\s*(?:m|米)(?![a-z²2])/gi, m => Number(m[1]));
  return out.sort((a, b) => a.at - b.at).map(o => o.m);
}

// ---- sections (outline in metres) --------------------------------------------------
// AISC rolled shapes the plugin's sheets name most (d, bf, tf, tw in inches). Others get an outline from the
// nominal depth only, tagged estimated.
const W_SHAPES: Record<string, { d: number; bf: number; tf: number; tw: number }> = {
  W24x76: { d: 23.9, bf: 8.99, tf: 0.68, tw: 0.44 }, W18x35: { d: 17.7, bf: 6.0, tf: 0.425, tw: 0.3 },
  W12x26: { d: 12.2, bf: 6.49, tf: 0.38, tw: 0.23 }, W21x44: { d: 20.7, bf: 6.5, tf: 0.45, tw: 0.35 },
  W14x22: { d: 13.7, bf: 5.0, tf: 0.335, tw: 0.23 }, W16x26: { d: 15.7, bf: 5.5, tf: 0.345, tw: 0.25 },
  W10x12: { d: 9.87, bf: 3.96, tf: 0.21, tw: 0.19 }, W8x10: { d: 7.89, bf: 3.94, tf: 0.205, tw: 0.17 },
  W27x84: { d: 26.7, bf: 10.0, tf: 0.64, tw: 0.46 }, W30x99: { d: 29.7, bf: 10.5, tf: 0.67, tw: 0.52 },
  W36x150: { d: 35.9, bf: 12.0, tf: 0.94, tw: 0.625 }, W18x50: { d: 18.0, bf: 7.5, tf: 0.57, tw: 0.355 },
  W16x36: { d: 15.9, bf: 6.99, tf: 0.43, tw: 0.295 }, W8x18: { d: 8.14, bf: 5.25, tf: 0.33, tw: 0.23 },
  W10x22: { d: 10.17, bf: 5.75, tf: 0.36, tw: 0.24 },
};
const S_SHAPES: Record<string, { d: number; bf: number; tf: number; tw: number }> = {
  "S7x17.5": { d: 7.0, bf: 3.66, tf: 0.392, tw: 0.367 },
};
const C_SHAPES: Record<string, { d: number; bf: number; tf: number; tw: number }> = {
  "C7x9.8": { d: 7.0, bf: 2.09, tf: 0.366, tw: 0.21 },
  "C8x11.5": { d: 8.0, bf: 2.26, tf: 0.39, tw: 0.22 },
  "C10x20": { d: 10.0, bf: 2.74, tf: 0.436, tw: 0.379 },
};
const ROLLED_TABLES: Record<string, Record<string, { d: number; bf: number; tf: number; tw: number }>> = {
  W: W_SHAPES, S: S_SHAPES, C: C_SHAPES,
};
type Outline = { height?: number; width?: number; diameter?: number; thickness?: number; ishape?: { web: number; top: number }; exact: boolean; note: string };
export function readSection(value: string, kind: Kind, unitScale = IN): Outline {
  const v = expandFractions(value).replace(/×/g, "x");
  const FRAC_NUM = String.raw`(?:\d+[\s-]+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)`;
  // Built-up double channel: "2C10x20 + 盖板 14x3/8", "2C8x11.5 + cover plate 10x1/4", or laced "2C8x11.5 ... 相距 8\"".
  const twoC = /\b2\s*C\s?(\d{1,2})\s*x\s*(\d+(?:\.\d+)?)/i.exec(v);
  if (twoC) {
    const key = `C${twoC[1]}x${twoC[2]}`;
    const c = C_SHAPES[key] ?? { d: Number(twoC[1]), bf: 0.3 * Number(twoC[1]), tf: 0, tw: 0 };
    const cov = new RegExp(String.raw`(?:盖板|cover(?:\s*plate)?)\s*(${FRAC_NUM})\s*x\s*(${FRAC_NUM})`, "i").exec(v);
    const gap = new RegExp(String.raw`(?:相距|spaced|spacing|apart)\s*(${FRAC_NUM})\s*("|”|in\.?)?`, "i").exec(v);
    if (cov) {
      const wp = mixed(cov[1]), tp = mixed(cov[2]);
      const hIn = c.d + tp, wIn = wp;
      return { height: hIn * IN, width: wIn * IN, exact: !!C_SHAPES[key], note: `2${key} + cover plate ${cov[1]}x${cov[2]} in: ${r6(wIn * IN)} × ${r6(hIn * IN)} m` };
    }
    if (gap) {
      const h0 = mixed(gap[1]);
      const hIn = c.d, wIn = h0 + c.bf;
      return { height: hIn * IN, width: wIn * IN, exact: !!C_SHAPES[key], note: `2${key} laced @ ${gap[1]} in: ${r6(wIn * IN)} × ${r6(hIn * IN)} m` };
    }
    const hIn = c.d, wIn = 2 * c.bf;
    return { height: hIn * IN, width: wIn * IN, exact: false, note: `2${key}: ${r6(wIn * IN)} × ${r6(hIn * IN)} m (envelope)` };
  }
  // Single rolled shape: W, S, C, MC, WT.
  const rolled = /\b(WT|MC|W|S|C)\s?(\d{1,2})\s*x\s*(\d+(?:\.\d+)?)/i.exec(v);
  if (rolled) {
    const prefix = rolled[1].toUpperCase();
    const key = `${prefix}${rolled[2]}x${rolled[3]}`;
    const s = ROLLED_TABLES[prefix]?.[key];
    if (s) {
      const ishape = (prefix === "W" || prefix === "S") ? { web: s.tw * IN, top: s.tf * IN } : undefined;
      return { height: s.d * IN, width: s.bf * IN, ...(ishape ? { ishape } : {}), exact: true, note: `${key}: d ${s.d}, bf ${s.bf}, tf ${s.tf}, tw ${s.tw} in (AISC)` };
    }
    const d = Number(rolled[2]) * IN;
    return { height: d, width: (prefix === "C" || prefix === "MC" ? 0.3 : 0.4) * d, exact: false, note: `${key}: nominal depth ${rolled[2]} in; flange width estimated` };
  }
  // Built-up plate girder: "腹板 60x3/8，4-L5x3½x½；盖板 12x7/16" or "web 60x3/8".
  const web = new RegExp(String.raw`(?:腹板|web)\s*(\d+(?:\.\d+)?)\s*x\s*(${FRAC_NUM})\s*(mm|cm|m(?![a-z])|"|”|in\.?)?`, "i").exec(v);
  if (web && kind === "girder") {
    const u = (web[3] ?? "").toLowerCase();
    const s = u === "mm" ? 0.001 : u === "cm" ? 0.01 : u === "m" ? 1 : u ? IN : unitScale;
    const webDepth = Number(web[1]) * s;
    const webThick = mixed(web[2]) * s;
    if (webDepth > 0 && webThick > 0 && webDepth <= 5) {
      const cov = new RegExp(String.raw`(?:盖板|cover(?:\s*plate)?)\s*(${FRAC_NUM})\s*(mm|cm|m(?![a-z])|"|”|in\.?)?(?:\s*(?:x\s*(${FRAC_NUM})|宽|wide))?`, "i").exec(v);
      const ang = new RegExp(String.raw`(?:4\s*-?\s*)?\bL\s*(${FRAC_NUM})\s*x\s*(${FRAC_NUM})\s*x\s*(${FRAC_NUM})`, "i").exec(v);
      const cs = cov?.[2] ? (/mm/i.test(cov[2]) ? 0.001 : /cm/i.test(cov[2]) ? 0.01 : /^m$/i.test(cov[2]) ? 1 : IN) : s;
      const covW = cov ? mixed(cov[1]) * cs : 0;
      const covT = cov?.[3] ? mixed(cov[3]) * cs : 0;
      const angLeg = ang ? Math.max(mixed(ang[1]), mixed(ang[2])) * s : 0;
      const angT = ang ? mixed(ang[3]) * s : 0;
      const width = covW > 0 ? covW : angLeg > 0 ? 2 * angLeg + webThick : Math.max(0.3, 0.25 * webDepth);
      const tf = angT + covT;
      const height = webDepth + (angT > 0 ? 2 * angT : 0);
      return {
        height, width,
        ...(tf > 0 && tf * 2 < height && webThick < width ? { ishape: { web: webThick, top: tf } } : {}),
        exact: true,
        note: `plate girder web ${r6(webDepth * 1000)} × ${r6(webThick * 1000)} mm, width ${r6(width * 1000)} mm, height ${r6(height * 1000)} mm`,
      };
    }
  }
  // Double angle: "2L5x3-1/2x3/8", "2L3x3x5/16 缀条组合，两角钢形心横桥向相距 6\"".
  const twoAngle = new RegExp(String.raw`\b2\s*L\s*(${FRAC_NUM})\s*x\s*(${FRAC_NUM})\s*x\s*(${FRAC_NUM})`, "i").exec(v);
  if (twoAngle) {
    const leg1 = mixed(twoAngle[1]), leg2 = mixed(twoAngle[2]);
    const gap = new RegExp(String.raw`(?:相距|spaced|spacing|apart)\s*(${FRAC_NUM})\s*("|”|in\.?)?`, "i").exec(v);
    if (gap) {
      const h0 = mixed(gap[1]);
      return { height: leg1 * IN, width: (h0 + leg2) * IN, exact: false, note: `2L${twoAngle[1]}x${twoAngle[2]}x${twoAngle[3]} laced @ ${gap[1]} in: envelope` };
    }
    return { height: leg1 * IN, width: 2 * leg2 * IN, exact: false, note: `2L${twoAngle[1]}x${twoAngle[2]}x${twoAngle[3]} back-to-back envelope` };
  }
  const angle = new RegExp(String.raw`\bL\s*(${FRAC_NUM})\s*x\s*(${FRAC_NUM})\s*x`, "i").exec(v);
  if (angle) return { height: mixed(angle[1]) * IN, width: mixed(angle[2]) * IN, exact: false, note: "Angle legs used as the section envelope" };
  const hss = /\bHSS\s?(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)/i.exec(v);
  if (hss) return { height: Number(hss[1]) * IN, width: Number(hss[2]) * IN, exact: true, note: `HSS ${hss[1]} x ${hss[2]} in outline` };
  // Metric strand/wire symbols (φ, Φ, ø, Ø, ⌀, D) default to mm when no unit is written;
  // word labels (dia., diameter, 直径) fall back to the sheet's unitScale.
  const wordDia = new RegExp(String.raw`(?:dia\.?|diameter|直径)\s*${NUM}\s*("|”|in\b|mm)?|${NUM}\s*("|”|in\.?|mm)\s*(?:dia|diameter|[ØøφΦ⌀]|直径)`, "i").exec(v);
  const symDia = new RegExp(String.raw`(?:[ØøφΦ⌀]|(?<![A-Za-z])D(?=\d))\s*${NUM}\s*("|”|in\b|mm)?`).exec(v);
  const dia = wordDia ?? symDia;
  if (dia) {
    const isMetricSym = !wordDia;
    const n = mixed(dia[1] ?? dia[3]), unit = dia[2] ?? dia[4] ?? "";
    const d = /mm/i.test(unit) ? n / 1000 : /"|”|in/i.test(unit) ? n * IN : isMetricSym ? n / 1000 : n * unitScale;
    if (d > 0) return { diameter: d, exact: true, note: `diameter ${r6(d * 1000)} mm` };
  }
  const labelled = labelledOutline(v);
  const lens = lengthsIn(kind === "deck" ? v.split(/[;；(（]/)[0] : v);
  if (labelled && kind !== "deck" && !/thick|厚|slab|topping/i.test(v)) return labelled;
  if ((kind === "deck" || /thick|厚|slab|topping|板/i.test(v)) && lens.length && lens.length <= 3 && lens.every(x => x <= 0.8)) {
    const t = lens.reduce((a, b) => a + b, 0);
    return { thickness: t, exact: true, note: `thickness ${r6(t * 1000)} mm` };
  }
  if (lens.length >= 2 && lens[0] <= 5 && lens[1] <= 5) return { height: lens[0], width: lens[1], exact: true, note: `outline ${r6(lens[0])} x ${r6(lens[1])} m` };
  return { exact: false, note: "outline not read from the section text; schematic size" };
}

/** "宽 400 × 高 800 mm", "b = 400 mm, h = 800 mm", "400 mm wide x 800 mm deep": both labels, one shared unit allowed. */
const WIDTH = String.raw`顶宽|宽度?|梁宽|截面宽|width|\bbw?(?=\s*[=:：])`, HEIGHT = String.raw`高度?|梁高|截面高|height|depth|\bh(?=\s*[=:：])`;
const UNIT = String.raw`mm|cm|m(?![a-z])|in\.?(?![a-z])|"|”|ft\b`;
function labelledOutline(v: string): Outline | undefined {
  const found: { dim: "width" | "height"; n: number; unit?: string; end: number }[] = [];
  for (const [dim, label] of [["width", WIDTH], ["height", HEIGHT]] as const) {
    const before = new RegExp(String.raw`(?:${label})\s*(?:约|approx\.?)?\s*[=:：]?\s*(\d+(?:\.\d+)?)\s*(${UNIT})?`, "i").exec(v);
    const after = new RegExp(String.raw`(\d+(?:\.\d+)?)\s*(${UNIT})?\s*(?:${dim === "width" ? "wide|width" : "deep|high|depth|height"})\b`, "i").exec(v);
    const m = before ?? after;
    if (m) found.push({ dim, n: Number(m[1]), unit: m[2], end: m.index + m[0].length });
  }
  if (found.length !== 2 || !found.every(f => f.n > 0)) return undefined;
  // A number without its own unit takes the next unit written after it (宽 400 × 高 800 mm), else mm for large numbers.
  const unitOf = (f: (typeof found)[number]) => f.unit ?? new RegExp(String.raw`\d\s*(${UNIT})`, "i").exec(v.slice(f.end))?.[1] ?? (f.n > 20 ? "mm" : "m");
  const metres = (f: (typeof found)[number]) => { const u = unitOf(f).toLowerCase(); return lengthsIn(`${f.n} ${u === "in" || u === "in." ? '"' : u}`)[0] ?? NaN; };
  const width = metres(found.find(f => f.dim === "width")!), height = metres(found.find(f => f.dim === "height")!);
  if (!(width > 0 && height > 0 && width <= 50 && height <= 50)) return undefined;
  return { height, width, exact: true, note: `outline width ${r6(width * 1000)} × height ${r6(height * 1000)} mm (labelled in the section text)` };
}

// ---- kinds -------------------------------------------------------------------------
const nameIs = (name: string, re: RegExp) => re.test(name);
/** Plugin kind (+ name) -> our kind; null when nothing fits (kept as a generic part and asked). */
export function mapKind(kind: string | undefined, name = ""): Kind | null {
  const k = (kind ?? "").toLowerCase().trim();
  const n = name.toLowerCase();
  // A member kind (beam, girder ...) is what it is even when its name says where it sits ("end floorbeam at the abutment").
  const member = /^(beam|girder|stringer|floor_beam|brace|truss|rod|tie|hanger|suspender|cable|stay|strand|arch)$/.test(k);
  if (!member && nameIs(n, /bearing|支座/)) return "bearing";
  if (!member && nameIs(n, /abutment|buttress|anchor(age)? block|桥台|锚固墩|锚碇/)) return "abutment";
  if (nameIs(n, /tower|pylon|桥塔|主塔/) && k !== "cable") return "pier";
  switch (k) {
    case "beam": case "girder": case "stringer": case "floor_beam":
      return nameIs(n, /arch|拱/) ? "arch" : nameIs(n, /truss|桁|上弦|top\s*chord|端斜柱|end\s*post/) ? "truss" : "girder";
    case "column": case "pier": case "tower": case "pylon": return "pier";
    case "rod": case "tie": case "hanger": case "suspender": return "hanger";
    case "cable": case "stay": case "strand": return "cable";
    case "brace": case "truss": return "truss";
    case "slab": case "plate": case "deck": return "deck";
    case "wall": return nameIs(n, /abut|buttress|wing|桥台|翼墙|锚/) ? "abutment" : "pier";
    case "arch": return "arch";
    case "bearing": return "bearing";
    case "abutment": return "abutment";
    default:
      if (nameIs(n, /girder|beam|梁/)) return "girder";
      if (nameIs(n, /deck|slab|桥面|楼板/)) return "deck";
      if (nameIs(n, /hanger|suspender|吊杆/)) return "hanger";
      if (nameIs(n, /cable|主缆|拉索/)) return "cable";
      return null;
  }
}
const STAGE: Record<Kind, number> = { abutment: 1, pier: 1, bearing: 2, cable: 3, arch: 3, hanger: 4, girder: 5, truss: 5, deck: 6 };
const GROUP: Record<Kind, [string, string]> = {
  abutment: ["桥台 / 锚固墩", "Abutments"], pier: ["桥墩 / 塔", "Piers / towers"], bearing: ["支座", "Bearings"], cable: ["主缆", "Cables"],
  arch: ["拱肋", "Arch ribs"], hanger: ["吊杆", "Hangers"], girder: ["梁", "Beams"], truss: ["桁架", "Truss members"], deck: ["桥面板", "Deck"],
};

// ---- cells -------------------------------------------------------------------------
/** Plugin status -> our tag. "na" is settled by the object itself (a convention). */
export function tagOf(status: string | undefined): SourceTag {
  switch ((status ?? "").toLowerCase()) {
    case "given": case "drawing": case "description": return "given";
    case "convention": case "derived": case "na": return "convention";
    case "estimated": case "estimate": case "assumed": case "assumption": return "estimated";
    default: return "missing";
  }
}
const show = (v: unknown) => v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v);
function refOf(c: Cell | undefined, extra?: string) {
  if (!c) return extra;
  const st = (c.status ?? "").toLowerCase();
  const basis = st === "given" ? c.where : st === "convention" ? (c.rule ? "rule " + c.rule : c.where) : st === "na" ? (c.why ? "n/a: " + c.why : "n/a")
    : st === "missing" ? [c.effect, c.handling].filter(Boolean).join("; ") : c.why ?? c.where;
  const parts = [show(c.value), basis, extra].map(s => (s ?? "").trim()).filter(Boolean);
  return parts.length ? cut(parts.join(" — ")) : undefined;
}
function toCell(c: Cell | undefined, fallback: SourceTag, extra?: string): SheetCell {
  const tag = c ? tagOf(c.status) : fallback;
  const ref = refOf(c, extra) ?? (c ? undefined : extra);
  return ref ? { tag, ref } : { tag };
}
const rank: Record<SourceTag, number> = { given: 0, convention: 1, estimated: 2, missing: 3 };
const worse = (a: SheetCell, b: SheetCell): SheetCell => (rank[b.tag] > rank[a.tag] ? b : a);
const atLeast = (c: SheetCell, tag: SourceTag, note: string): SheetCell =>
  rank[c.tag] >= rank[tag] ? { tag: c.tag, ref: cut([c.ref, note].filter(Boolean).join(" · ")) } : { tag, ref: cut([c.ref, note].filter(Boolean).join(" · ")) };

// ---- materials ---------------------------------------------------------------------
type Mat = Pick<Parameters, "material" | "elasticModulus" | "density" | "poisson">;
function material(name: string, sheet: FemSheet, resolved: z.infer<typeof resolvedSchema> | undefined): { mat: Mat; note: string; exact: boolean } {
  const r = resolved?.materials?.[name];
  const s = sheet.materials?.[name];
  const cls = String(r?.class ?? s?.class ?? "").toLowerCase();
  const concrete = cls.includes("concrete") || /concrete|混凝土|\bC\d{2}\b/i.test(name);
  const elastomer = cls.includes("elastomer");
  const fc = Number(s?.fc_MPa ?? s?.fck_MPa ?? 0);
  const E = r?.E_GPa ?? s?.E_GPa, rho = r?.density_kgm3 ?? s?.density_kgm3, nu = r?.nu;
  const exact = E !== undefined && E !== null && rho !== undefined && rho !== null;
  const Emp = E ? E * 1000 : concrete ? 30000 : 200000;
  const dens = rho ?? (concrete ? 2400 : elastomer ? 1100 : 7850);
  const mat: Mat = {
    material: concrete ? (fc >= 45 ? "C50 concrete" : "C40 concrete") : "Structural steel",
    elasticModulus: r6(clamp(Emp, 100, 300000)), density: r6(clamp(dens, 500, 25000)),
    poisson: r6(clamp(nu ?? (concrete ? 0.2 : elastomer ? 0.45 : 0.3), 0, 0.49)),
  };
  const clamped = mat.elasticModulus !== r6(Emp) || mat.density !== r6(dens);
  const note = [
    exact ? `E ${r6(Emp)} MPa, ρ ${r6(dens)} kg/m³` : `material "${name}" not resolved by the plugin; ${concrete ? "concrete" : "steel"} placeholder`,
    r?.basis ?? "", clamped ? "outside this platform's range, clamped" : "",
  ].filter(Boolean).join("; ");
  return { mat, note, exact: exact && !clamped };
}

// ---- layout ------------------------------------------------------------------------
function readGlobal(sheet: FemSheet) {
  const dims = sheet.global?.dimensions;
  const textValue = show(dims?.value) + " " + (dims?.where ?? "");
  let span: number | undefined, width: number | undefined;
  // Elevations (T/slab 132'-9 1/2", roof 145'-3 1/2", El. …) are not plan dimensions.
  const segs = show(dims?.value).split(/[;,；，\n]|\band\b/).filter(seg => !/T\/|\bel\.|elev|roof|top of|标高|顶面/i.test(seg));
  let first: number | undefined;
  for (const seg of segs) {
    const lens = lengthsIn(seg);
    if (!lens.length) continue;
    first ??= lens[0];
    if (width === undefined && /wid|wide|宽/i.test(seg)) width = lens[0];
    else if (span === undefined && /span|length|long|跨|长/i.test(seg)) span = lens[0];
  }
  span ??= first;
  return { span, width, cell: dims, text: textValue.trim() };
}
function spread(n: number, lo: number, hi: number): number[] {
  if (n <= 1) return [(lo + hi) / 2];
  return Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));
}
/** n points strictly inside (lo, hi), evenly spaced. */
const interior = (n: number, lo: number, hi: number) => Array.from({ length: n }, (_, i) => lo + ((hi - lo) * (i + 1)) / (n + 1));
const MAX_PER_ROW = 200;
const LINK_TEXT: Record<BuildLink, [string, string]> = { id: ["同名", "same id"], model_ref: ["按 model_ref", "by model_ref"], name: ["按名称", "by name"], single: ["唯一构件", "only member"] };
/** Support nodes of one plane closer than this (m) are one guide pipe / sleeve; farther apart, separate supports. */
const SLEEVE_GAP = 3;
type Place = { x: number; y?: number; z: number; size: [number, number, number]; line?: boolean; memberAxis?: ModelComponent["memberAxis"]; path?: [number, number][] };

/** How a sheet row found its build components: same id, the row's model_ref (elset names), a normalized name
 * match (G-07 ~ G07), or the only member row with the only build component. */
export type BuildLink = "id" | "model_ref" | "name" | "single";
const normId = (s: string) => s.normalize("NFKC").toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Elset names a row points at: model_ref.sections / elsets / elset / components (strings or lists). */
function modelRefs(row: Row): string[] {
  const ref = (row as { model_ref?: unknown }).model_ref;
  if (!ref || typeof ref !== "object") return typeof ref === "string" ? [ref] : [];
  return ["sections", "elsets", "elset", "components", "component"].flatMap(k => {
    const v = (ref as Record<string, unknown>)[k];
    return (Array.isArray(v) ? v : [v]).filter((x): x is string | number => typeof x === "string" || typeof x === "number").map(String);
  });
}
const refMatches = (pattern: string, value: string) =>
  pattern.endsWith("*") ? value.startsWith(pattern.slice(0, -1)) : value === pattern;
/** Sheet member rows -> build component keys (see BuildLink); rows without a link are absent. */
export function linkBuild(rows: Row[], build: FemBuild): Map<string, { keys: string[]; link: BuildLink }> {
  const keys = Object.keys(build.components);
  const elset = (k: string) => String((build.components[k] as { elset?: unknown }).elset ?? k);
  const label = (k: string) => (build.components[k] as { name?: unknown }).name;
  const out = new Map<string, { keys: string[]; link: BuildLink }>();
  const claimed = new Set<string>();
  const set = (row: Row, hit: string[], link: BuildLink) => { out.set(row.id, { keys: hit, link }); hit.forEach(k => claimed.add(k)); };
  // Prefer model_ref when it lists multiple keys (e.g. ["M1", "M1_COV*"]) so cover-plate segments stay attached.
  for (const row of rows) {
    const refs = modelRefs(row);
    const hit = refs.length ? keys.filter(k => refs.some(pat => refMatches(pat, k) || refMatches(pat, elset(k)))) : [];
    if (hit.length > 1 || (hit.length === 1 && !build.components[row.id])) set(row, hit, "model_ref");
  }
  for (const row of rows) if (!out.has(row.id) && build.components[row.id]) set(row, [row.id], "id");
  for (const row of rows) {
    if (out.has(row.id)) continue;
    const refs = modelRefs(row);
    const hit = refs.length ? keys.filter(k => refs.some(pat => refMatches(pat, k) || refMatches(pat, elset(k)))) : [];
    if (hit.length) set(row, hit, "model_ref");
  }
  for (const row of rows) {
    if (out.has(row.id)) continue;
    const name = row.name ?? "";
    const tokens = new Set([row.id, name, ...name.split(/[\s,;:，；：、()（）\[\]【】/]+/)].map(normId).filter(t => t.length >= 2));
    const hit = keys.filter(k => !claimed.has(k) && (tokens.has(normId(k)) || tokens.has(normId(elset(k)))
      || (typeof label(k) === "string" && normId(label(k) as string).length >= 2 && normId(label(k) as string) === normId(name))));
    if (hit.length) set(row, hit, "name");
  }
  if (rows.length === 1 && keys.length === 1 && !out.size) set(rows[0], keys, "single");
  return out;
}
type V3 = [number, number, number];
type Geometry = z.infer<typeof buildGeometry>;
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crossV = (a: number[], b: number[]): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: number[]) => { const n = Math.hypot(a[0], a[1], a[2]); return n > 0 ? a.map(v => v / n) as V3 : undefined; };
/** The build's own section (inpgen section_data, Abaqus *BEAM SECTION dims) on a straight non-vertical member:
 * local 1 = n1 (Abaqus default (0, 0, -1)), local 2 = t × n1; the dim along the local axis nearer the build's up is the height. */
export function buildOutline(comp: FemBuild["components"][string], up: number, scale: number): Outline | undefined {
  const data = (comp as { section_data?: unknown }).section_data as { kind?: unknown; dims?: unknown } | undefined;
  const kind = String(data?.kind ?? (comp as { section_type?: unknown }).section_type ?? "").toUpperCase();
  const dims = Array.isArray(data?.dims) ? (data!.dims as unknown[]).map(Number) : [];
  if (!dims.length || !dims.every(d => Number.isFinite(d) && d > 0)) return undefined;
  const pts = comp.geometry.find(g => (g.points ?? []).length >= 2)?.points;
  const t = pts ? unit(pts[pts.length - 1].map((v, i) => v - pts[0][i])) : undefined;
  const upV = [0, 1, 2].map(i => (i === up ? 1 : 0));
  if (!t || Math.abs(dot(t, upV)) > 0.99) return undefined;
  const rawN1 = (comp as { n1?: unknown }).n1;
  const n1raw = Array.isArray(rawN1) && Array.isArray(rawN1[0]) ? rawN1[0] : rawN1;
  const n1 = Array.isArray(n1raw) && n1raw.length >= 3 && n1raw.every(v => Number.isFinite(Number(v))) ? n1raw.map(Number) : [0, 0, -1];
  const n2 = unit(crossV(t, n1));
  if (!n2) return undefined;
  const twoUp = Math.abs(dot(n2, upV)) >= Math.abs(dot(n1, upV));
  const m = (x: number) => r6(x * scale);
  const tag = `build section ${kind} [${dims.map(r6).join(", ")}]`;
  if ((kind === "RECT" || kind === "BOX") && dims.length >= 2) {
    const [a, b] = dims;
    const [height, width] = twoUp ? [b, a] : [a, b];
    return { height: m(height), width: m(width), exact: true, note: `${tag}: width ${m(width)} × height ${m(height)} m (local ${twoUp ? 2 : 1} vertical from n1)` };
  }
  if ((kind === "CIRC" || kind === "PIPE") && dims.length >= 1) return { diameter: m(2 * dims[0]), exact: true, note: `${tag}: diameter ${m(2 * dims[0])} m` };
  if (kind === "I" && dims.length >= 6 && twoUp) {
    const [, h, b1, b2, t1, t2, t3] = dims;
    return { height: m(h), width: m(Math.max(b1, b2)), ...(t3 ? { ishape: { web: m(t3), top: m(Math.max(t1, t2)) } } : {}), exact: true, note: `${tag}: height ${m(h)} m, flange ${m(Math.max(b1, b2))} m` };
  }
  return undefined;
}

/** The plugin writes a member as one polyline per finite element (a 30 in girder piece, a 14 in beam piece). Joins
 * the pieces that meet end to end at a node shared by exactly two pieces into one polyline each, so a physical member
 * is one part. A node shared by three or more pieces, a gap, or a bend (a point more than `tol` m off the straight
 * line of the run) ends the run, so real grade breaks and steps stay separate parts. Points are in metres. */
export function chainPolylines(lines: V3[][], tol = 1e-5): V3[][] {
  const key = (p: number[]) => p.map(v => Math.round(v * 1e5)).join(",");
  const at = new Map<string, number[]>();
  lines.forEach((l, i) => { for (const e of new Set([key(l[0]), key(l[l.length - 1])])) at.set(e, [...(at.get(e) ?? []), i]); });
  const used = new Set<number>();
  const out: V3[][] = [];
  const offLine = (p: V3, a: V3, b: V3) => {
    const d = b.map((v, i) => v - a[i]), n = Math.hypot(d[0], d[1], d[2]);
    const r = p.map((v, i) => v - a[i]);
    if (!n) return Math.hypot(r[0], r[1], r[2]);
    const t = (r[0] * d[0] + r[1] * d[1] + r[2] * d[2]) / n;
    return Math.hypot(r[0] - (t * d[0]) / n, r[1] - (t * d[1]) / n, r[2] - (t * d[2]) / n);
  };
  const joint = (p: V3, self: number) => { const here = at.get(key(p)) ?? []; return here.length === 2 ? here.find(i => i !== self && !used.has(i)) : undefined; };
  const walk = (first: number, reverse: boolean) => {
    used.add(first);
    let chain = reverse ? [...lines[first]].reverse() : [...lines[first]];
    for (;;) {
      const tail = chain[chain.length - 1];
      const next = joint(tail, -1);
      if (next === undefined) break;
      const l = lines[next];
      const piece = key(l[0]) === key(tail) ? l : [...l].reverse();
      const candidate = [...chain, ...piece.slice(1)];
      if (candidate.some(p => offLine(p, candidate[0], candidate[candidate.length - 1]) > tol)) break;
      used.add(next);
      chain = candidate;
    }
    out.push(chain);
  };
  // Runs start at a free end (a node of one piece, or of three or more); what is left starts at a bend, walking away from its used side.
  lines.forEach((l, i) => { if (!used.has(i) && (at.get(key(l[0]))?.length !== 2 || at.get(key(l[l.length - 1]))?.length !== 2)) walk(i, at.get(key(l[0]))?.length === 2); });
  lines.forEach((l, i) => { if (!used.has(i)) walk(i, joint(l[l.length - 1], i) === undefined && joint(l[0], i) !== undefined); });
  return out;
}

function simplifyPolyline(pts: V3[], tol = 0.25): V3[] {
  if (pts.length <= 2) return pts;
  const start = pts[0], end = pts[pts.length - 1];
  const d = end.map((v, i) => v - start[i]) as V3;
  const len = Math.hypot(...d);
  let maxDist = -1, split = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const r = pts[i].map((v, k) => v - start[k]) as V3;
    const dist = len > 0
      ? Math.hypot(...r.map((v, k) => v - ((r[0] * d[0] + r[1] * d[1] + r[2] * d[2]) / (len * len)) * d[k]))
      : Math.hypot(...r);
    if (dist > maxDist) { maxDist = dist; split = i; }
  }
  if (maxDist <= tol || split < 0) return [start, end];
  const left = simplifyPolyline(pts.slice(0, split + 1), tol);
  const right = simplifyPolyline(pts.slice(split), tol);
  return [...left.slice(0, -1), ...right];
}

export type FemSheetResult = {
  input: { structure: "arch" | "girder" | "concrete" | "truss" | "suspension"; length: number; components: ModelComponent[] };
  intake: Intake; reviewItems: string[];
  /** Plugin rows by our kind (for the report and tests). */
  mapping: { id: string; pluginKind: string; kind: Kind | "generic"; count: number; build?: string[]; link?: BuildLink }[];
};

/** Pure conversion; femSheetToProject also saves the project. */
export function femSheetToInput(data: FemSheetInput, opts: FemSheetOptions = {}): FemSheetResult {
  const zh = (opts.lang ?? "zh") === "zh";
  const say = (a: string, b: string) => (zh ? a : b);
  const parsed = femSheetSchema.safeParse(data.sheet);
  if (!parsed.success || !data.sheet || typeof data.sheet !== "object") throw new Error(say("插件的模型信息表格式不对，无法导入。", "The plugin's model sheet has an unexpected shape and cannot be imported."));
  const sheet = parsed.data;
  const resolvedParse = resolvedSchema.safeParse(data.resolved);
  const resolved = resolvedParse.success ? resolvedParse.data : undefined;
  const ledger = new Map((data.components ?? []).flatMap(c => {
    const p = ledgerSchema.safeParse(c);
    return p.success && p.data.sheet_id ? [[p.data.sheet_id, p.data] as const] : [];
  }));
  const units = String(resolved?.units ?? sheet.units ?? "");
  const L = modelLength[units];
  const axes = { vertical: (sheet.axes?.vertical ?? "Z").toLowerCase(), along: (sheet.axes?.along ?? "X").toLowerCase() };
  const transverse = ["x", "y", "z"].find(a => a !== axes.vertical && a !== axes.along) ?? "y";

  // ---- the plugin's built model (initial.build.json), when the connector sends it --------------
  const buildParse = data.build ? femBuildSchema.safeParse(data.build) : undefined;
  const build = buildParse?.success && Object.keys(buildParse.data.components).length ? buildParse.data : undefined;
  const LB = build ? plainLength[String(build.units ?? "").trim().toLowerCase()] ?? modelLength[String(build.units ?? "")] ?? L : undefined;
  const links = build ? linkBuild(sheet.components, build) : new Map<string, { keys: string[]; link: BuildLink }>();
  const rowOfKey = new Map([...links].flatMap(([id, l]) => l.keys.map(k => [k, sheet.components.find(r => r.id === id)!] as const)));
  let upIndex = 2;
  let toOurs: ((p: number[]) => V3) | undefined;
  let buildSpan: number | undefined;
  if (build && LB) {
    const ax: Record<string, number> = { x: 0, y: 1, z: 2 };
    const up = ax[String(build.up ?? axes.vertical).toLowerCase()] ?? 2;
    upIndex = up;
    const along = ax[axes.along] !== up ? ax[axes.along] ?? 0 : [0, 1, 2].find(i => i !== up)!;
    const across = [0, 1, 2].find(i => i !== up && i !== along)!;
    // The span: the along-range of the girders and deck (else of every member but the cables).
    const kindOf = new Map([...rowOfKey].map(([k, r]) => [k, mapKind(r.kind, r.name ?? "")]));
    const alongOf = (ids: string[]) => ids.flatMap(id => build.components[id]?.geometry ?? []).flatMap(g => [...(g.points ?? []).map(p => p[along]), ...(along === 0 ? g.xs ?? [] : along === 1 ? g.ys ?? [] : [])]);
    let xs = alongOf(Object.keys(build.components).filter(id => ["girder", "deck"].includes(kindOf.get(id) ?? "")));
    if (!xs.length) xs = alongOf(Object.keys(build.components).filter(id => kindOf.get(id) !== "cable"));
    if (xs.length) {
      const lo = Math.min(...xs), hi = Math.max(...xs), mid = (lo + hi) / 2;
      buildSpan = (hi - lo) * LB;
      // Ours: x along the span from midspan, y up (0 = the plugin's model origin), z across.
      toOurs = p => [(p[along] - mid) * LB, p[up] * LB, p[across] * LB];
    }
  }
  // A build whose slab shell is offset from its node plane draws the beams on their top-of-steel line (shared
  // nodes, no MPCs): those beams hang below their line. A build without offsets draws them on their centroid.
  const topOfSteel = !!build && Object.entries(build.components).some(([id, comp]) => mapKind(rowOfKey.get(id)?.kind, "") === "deck"
    && comp.geometry.some(g => g.xs?.length && g.z !== undefined && Number(g.offset ?? 0) !== 0
      && Object.entries(build.components).some(([other, c]) => mapKind(rowOfKey.get(other)?.kind, "") === "girder"
        && c.geometry.some(h => (h.points ?? []).length >= 2 && h.points!.every(p => Math.abs(p[2] - g.z!) < 1e-6)))));
  // Which way a column's long side faces: params.col_long_side, the section's orient, or its text.
  const paramsLong = (() => { const v = (data.params as { col_long_side?: unknown } | null | undefined)?.col_long_side; return typeof v === "string" ? v.toLowerCase() : undefined; })();
  function longAcross(row: Row): boolean | undefined {
    const side = (letter: string) => letter === transverse ? true : letter === axes.along ? false : undefined;
    if (paramsLong) { const v = side(paramsLong); if (v !== undefined) return v; }
    const orient = (row.section as { orient?: { dim?: unknown; along?: unknown } } | undefined)?.orient;
    if (orient && typeof orient.along === "string") {
      const v = side(orient.along.toLowerCase());
      if (v !== undefined) return orient.dim === "b" ? !v : v;
    }
    const t = show(row.section?.value);
    const m = /(?:long(?:er)?\s+side|\d+(?:\.\d+)?\s*(?:in\.?|"|”)\s*side|长边)[^;；,，.]*?(across|transverse|横桥|along|longitudinal|顺桥)/i.exec(t);
    return m ? /across|transverse|横桥/i.test(m[1]) : undefined;
  }

  // A text outline's height is vertical unless the section's orient puts it across (dim h along the transverse axis).
  function orientOutline(o: Outline, row: Row, kind: Kind): Outline {
    const orient = (row.section as { orient?: { dim?: unknown; along?: unknown } } | undefined)?.orient;
    if (kind === "pier" || o.height === undefined || o.width === undefined || !orient || typeof orient.along !== "string") return o;
    const along = orient.along.toLowerCase(), dim = String(orient.dim ?? "").toLowerCase();
    const swap = (dim === "h" && along === transverse) || ((dim === "b" || dim === "w") && along === axes.vertical);
    return swap ? { ...o, height: o.width, width: o.height, note: o.note + "; orient " + dim + " along " + along.toUpperCase() } : o;
  }
  const g = readGlobal(sheet);
  const spanCell = toCell(g.cell, "missing");
  const S = r6(clamp(buildSpan ?? g.span ?? 30, 1, 500));
  const transverseAt = L ? [...sheet.components, ...sheet.supports].flatMap(r => r.location?.at?.[transverse] ?? []).map(v => Math.abs(v) * L) : [];
  const W = r6(clamp(g.width ?? (transverseAt.length ? 2 * Math.max(...transverseAt) : clamp(S / 10, 2, 30)), 0.5, 50));
  // The baseline is model/initial.build.json. A variant_* record (e.g. variant_slide, the sliding-end alternative
  // of a Stop A question) comes only from an older connector that took the newest file: its geometry is the
  // baseline's, its support conditions are not, so it is used for positions and named as a question.
  const buildFile = cut(build?.file?.trim() || "initial.build.json", 80);
  const variantBuild = !!build && /^variant_/i.test(buildFile);
  const spanNote = buildSpan ? say(`跨度 ${S} m 取自插件生成的模型（${buildFile}）`, `span ${S} m from the plugin's built model (${buildFile})`) : g.span ? say(`跨度 ${S} m 读自总体尺寸`, `span ${S} m from the global dimensions`) : say("总体尺寸未读出跨度，按 30 m 示意", "no span read from the global dimensions; 30 m schematic");
  const schematic = say(...SCHEMATIC_POSITION);
  const fromModel = say(`位置取自插件生成的模型 ${buildFile}`, `position from the plugin's built model (${buildFile})`);

  const components: ModelComponent[] = [];
  const parts: Intake["parts"] = [];
  const questions = z.array(z.object({
    id: z.string().regex(/^Q[0-9]{1,12}$/), text: z.string().min(1).max(900),
    related: z.array(z.string().max(80)).max(200).optional().catch(undefined),
  })).max(1100).parse(data.openQuestions ?? []);
  const review: string[] = [];
  /** Our part ids of each plugin row, to link the Stop A questions to the parts they ask about. */
  const partsOf = new Map<string, string[]>();
  const mapping: FemSheetResult["mapping"] = [];
  /** Build rows with more members than MAX_PER_ROW: the rest are not imported, and said so. */
  const truncated: { id: string; kept: number; total: number }[] = [];
  /** Build geometry entries of a row in a form that is not read (shell panels by corners): the row is placed schematically. */
  const unplaced: { id: string; n: number }[] = [];
  const used = new Set<string>();
  const uid = (id: string) => { let u = id.slice(0, 80), i = 2; while (used.has(u)) u = `${id.slice(0, 76)}-${i++}`; used.add(u); return u; };
  const resolvedRow = new Map((resolved?.components ?? []).map(r => [r.id, r]));

  // Members placed from the build: their node line, the depth from that line to their underside (to seat
  // bearings) and whether they stand vertical (a column end is not a seat).
  const lines: { points: V3[]; under: number; vertical: boolean }[] = [];
  const bbox = (pts: V3[]) => {
    const lo = [0, 1, 2].map(k => Math.min(...pts.map(p => p[k]))) as V3, hi = [0, 1, 2].map(k => Math.max(...pts.map(p => p[k]))) as V3;
    return { lo, hi, c: [0, 1, 2].map(k => (lo[k] + hi[k]) / 2) as V3, d: [0, 1, 2].map(k => hi[k] - lo[k]) as V3 };
  };
  function placeFromBuild(row: Row, kind: Kind, support: boolean, outline: Outline, hasBuildSection = false): Place[] | undefined {
    if (!build || !toOurs || !LB) return undefined;
    const to = toOurs;
    const out: Place[] = [];
    if (support) {
      // S1, S1R / S1B (a second set) and S6_1 … S6_4 (one support per node) all belong to row S1 / S6.
      const base = row.id.replace(/[^A-Za-z0-9]/g, "");
      const own = Object.entries(build.supports).filter(([id]) => id === row.id || new RegExp(`^${base}(?:[A-Za-z]|[_-]\\d+)$`).test(id));
      for (const [, sup] of own) {
        const nodes = sup.nodes.map(n => to(n.slice(1)));
        const byPlane = new Map<number, V3[]>();
        for (const q of nodes) { const k = Math.round(q[2] * 1000); byPlane.set(k, [...(byPlane.get(k) ?? []), q]); }
        // In each plane, nodes a few metres apart at most form one cluster (the rollers of a guide pipe);
        // nodes farther apart (cable anchors at both ends) are separate supports.
        const clusters = [...byPlane.values()].flatMap(group => {
          const sorted = [...group].sort((a, b) => a[0] - b[0]);
          const list: V3[][] = [];
          sorted.forEach((q, i) => {
            const prev = sorted[i - 1];
            if (prev && Math.hypot(q[0] - prev[0], q[1] - prev[1], q[2] - prev[2]) <= SLEEVE_GAP) list[list.length - 1].push(q);
            else list.push([q]);
          });
          return list;
        });
        for (const group of clusters) {
          const b = bbox(group);
          if (group.length > 1 && b.d[0] > 1e-3) {
            // Nodes along a line (a guide pipe or sleeve): one part along them.
            out.push({ x: b.c[0], y: b.c[1], z: b.c[2], size: [Math.max(b.d[0], 0.2), Math.max(b.d[1], 0.2), 0.3] });
            continue;
          }
          for (const q of group) {
            if (kind === "abutment") { out.push({ x: q[0], y: q[1] + 0.3 - 1.5, z: q[2], size: [1.2, 3, 1.2] }); continue; }
            // A pad under the member that ends at this node: its top at the member's underside. A beam is the
            // seat when one meets here (a column end shares the node); otherwise, if a sloped beam directly
            // above this node slightly penetrates it (e.g. a shared tie offset vs. deeper flange angles), seat
            // the pad flush at that beam's underside; otherwise the pad sits at the node.
            const touching = lines.filter(l => l.points.some(p => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-3));
            const seatMembers = touching.filter(l => !l.vertical);
            const effectiveUnder = (l: (typeof lines)[number]) => {
              if (l.points.length < 2) return l.under;
              const a = l.points[0], b = l.points[l.points.length - 1];
              const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
              const len = Math.hypot(dx, dy, dz);
              return len > 1e-6 && Math.abs(dy) > 1e-3 ? l.under * (Math.hypot(dx, dz) / len) : l.under;
            };
            let top = q[1] - (seatMembers.length ? Math.max(...seatMembers.map(effectiveUnder)) : 0);
            if (!seatMembers.length) {
              for (const l of lines) {
                if (l.vertical || l.points.length < 2) continue;
                const a = l.points[0], b = l.points[l.points.length - 1];
                const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
                const len2 = dx * dx + dz * dz;
                if (len2 < 1e-6) continue;
                const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[2] - a[2]) * dz) / len2));
                const px = a[0] + t * dx, py = a[1] + t * dy, pz = a[2] + t * dz;
                if (Math.hypot(px - q[0], pz - q[2]) > 1e-2) continue;
                const cosPitch = Math.hypot(dx, dz) / Math.hypot(dx, dy, dz);
                const underside = py - l.under * cosPitch;
                if (q[1] > underside && q[1] - underside <= 0.05) top = Math.min(top, underside);
              }
            }
            out.push({ x: q[0], y: top - 0.05, z: q[2], size: [0.4, 0.1, 0.4] });
          }
        }
      }
      // When a pier bearing is modeled as an equation/tie to a pier top instead of an entry in build.supports,
      // locate its exact seat(s) from the referenced member (`row.of`) endpoints resting on that pier's top.
      if (!own.length && kind === "bearing" && row.of?.length) {
        const refPierMatch = /(\d+)\s*(?:号|#|th|st|nd|rd)?\s*(?:桥?墩|pier)|pier\s*(\d+)/i.exec(row.name ?? "");
        const refPierNum = refPierMatch ? Number(refPierMatch[1] ?? refPierMatch[2]) : undefined;
        const sideSign = /以西|west|left|西侧/i.test(String(row.location?.value ?? "") + " " + (row.name ?? "")) ? -1
          : /以东|east|right|东侧/i.test(String(row.location?.value ?? "") + " " + (row.name ?? "")) ? 1 : 0;
        const pierNodes: { x: number; y: number; z: number; hx: number; hz: number; num?: number }[] = [];
        for (const prow of sheet.components) {
          if (mapKind(prow.kind, prow.name ?? "") !== "pier") continue;
          if (!/桥?墩|pier/i.test(prow.name ?? "")) continue;
          const plink = links.get(prow.id);
          if (!plink) continue;
          const nums = [...(prow.name ?? "").matchAll(/(\d+)/g)].map(m => Number(m[1]));
          const pOut = orientOutline(readSection(show(prow.section?.value).trim(), "pier", L ?? IN), prow, "pier");
          const across = longAcross(prow);
          const hx = ((across ? pOut.width : pOut.height) ?? 1.5) / 2;
          const hz = ((across ? pOut.height : pOut.width) ?? 4.8) / 2;
          const cols: V3[][] = [];
          for (const pk of plink.keys) {
            const pcomp = build.components[pk];
            if (!pcomp) continue;
            const bOut = buildOutline(pcomp, upIndex, LB);
            const colPts = pcomp.geometry.flatMap(g => (g.points ?? []).map(p => to(p)));
            if (!colPts.length) continue;
            // Cluster by plan x to separate piers stored in one build component.
            for (const pt of colPts) {
              const g = cols.find(c => Math.abs(c[0][0] - pt[0]) < 1e-2 && Math.abs(c[0][2] - pt[2]) < 1e-2);
              if (g) g.push(pt); else cols.push([pt]);
            }
            void bOut;
          }
          cols.sort((a, b) => a[0][0] - b[0][0]);
          cols.forEach((pts, idx) => {
            const topY = Math.max(...pts.map(p => p[1]));
            pierNodes.push({ x: pts[0][0], y: topY, z: pts[0][2], hx, hz, num: nums[idx] });
          });
        }
        const targetPiers = refPierNum !== undefined ? pierNodes.filter(p => p.num === refPierNum) : pierNodes;
        const seen = new Set<string>();
        for (const ofId of row.of) {
          const mlink = links.get(ofId);
          if (!mlink) continue;
          const rawPts = mlink.keys.flatMap(k => (build.components[k]?.geometry ?? []).flatMap(g => (g.points ?? []).map(p => to(p))));
          const chains = chainPolylines(mlink.keys.flatMap(k => (build.components[k]?.geometry ?? []).flatMap(g => (g.points ?? []).length >= 2 ? [g.points!.map(p => to(p))] : [])), 1e-3);
          const endPts = chains.length ? chains.flatMap(c => [c[0], c[c.length - 1]]) : rawPts;
          for (const pier of targetPiers) {
            for (const q of endPts) {
              const dx = q[0] - pier.x, dz = q[2] - pier.z;
              if (Math.abs(dx) > pier.hx + 1e-3 || Math.abs(dz) > pier.hz + 1e-3) continue;
              if (Math.abs(q[1] - pier.y) > 0.5) continue;
              if (sideSign !== 0 && Math.sign(dx) !== sideSign) continue;
              const key = `${Math.round(q[0] * 1000)},${Math.round(q[1] * 1000)},${Math.round(q[2] * 1000)}`;
              if (seen.has(key)) continue;
              seen.add(key);
              const touching = lines.filter(l => l.points.some(p => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-3));
              const seatMembers = touching.filter(l => !l.vertical);
              const top = q[1] - (seatMembers.length ? Math.max(...seatMembers.map(l => l.under)) : 0);
              out.push({ x: q[0], y: top - 0.05, z: q[2], size: [0.4, 0.1, 0.4] });
            }
          }
        }
      }
      return out.length ? out.slice(0, MAX_PER_ROW) : undefined;
    }
    // Per build component (one section each, so a member that changes section stays several parts). A beam or
    // brace comes as one polyline per finite element: those that meet end to end are one physical member.
    const chained = kind === "girder" || kind === "truss";
    const shellCornerEntries: { pts: V3[]; thickness?: number }[] = [];
    const geometry = (links.get(row.id)?.keys ?? []).flatMap(k => {
      const all = build.components[k]?.geometry ?? [];
      const cornerEntries = all.filter(g => (g.corners?.length ?? 0) >= 3);
      for (const g of cornerEntries) {
        const pts = g.corners!.map(c => to(c));
        const t = typeof g.thickness === "number" && Number.isFinite(g.thickness) && g.thickness > 0 ? g.thickness * LB : undefined;
        shellCornerEntries.push({ pts, thickness: t });
      }
      const raw = all.filter(g => (g.points ?? []).length >= 2 || (g.xs?.length && g.ys?.length && g.z !== undefined) || ((g.edge_a?.length ?? 0) >= 2 && (g.edge_b?.length ?? 0) >= 2));
      if (all.length > raw.length + cornerEntries.length) unplaced.push({ id: row.id, n: all.length - raw.length - cornerEntries.length });
      const list = chained ? chainPolylines(raw.flatMap(g => (g.points ?? []).length >= 2 ? [g.points!.map(p => to(p))] : []), 1e-3) : [];
      const keyOutline = chained || kind === "pier" || kind === "arch" ? buildOutline(build.components[k], upIndex, LB) : undefined;
      return chained ? [...list.map(points => ({ g: { points } as Geometry, pts: points, outline: keyOutline ?? outline })),
        ...raw.filter(g => (g.points ?? []).length < 2).map(g => ({ g, pts: undefined, outline }))] : raw.map(g => ({ g, pts: undefined, outline: keyOutline ?? outline }));
    });
    if (shellCornerEntries.length && !geometry.length) {
      const allPts = shellCornerEntries.flatMap(e => e.pts);
      const b = bbox(allPts);
      const thick = shellCornerEntries.find(e => e.thickness !== undefined)?.thickness ?? outline.thickness ?? 0.2;
      if (kind === "deck") {
        // Fit longitudinal slope y(x) so sloped decks (e.g. 4% grade) sit flush on the girders end-to-end.
        const n = allPts.length;
        const meanX = allPts.reduce((s, p) => s + p[0], 0) / n;
        const meanY = allPts.reduce((s, p) => s + p[1], 0) / n;
        const varX = allPts.reduce((s, p) => s + (p[0] - meanX) ** 2, 0);
        const covXY = allPts.reduce((s, p) => s + (p[0] - meanX) * (p[1] - meanY), 0);
        const slope = varX > 1e-6 ? covXY / varX : 0;
        if (Math.abs(slope) > 1e-4) {
          const axis = unit([1, slope, 0])!;
          const len = Math.max(b.d[0] / axis[0], 0.05);
          out.push({ x: b.c[0], y: meanY, z: b.c[2], size: [len, thick, Math.max(b.d[2], 0.05)], memberAxis: axis });
        } else {
          out.push({ x: b.c[0], y: b.c[1], z: b.c[2], size: [Math.max(b.d[0], 0.05), thick, Math.max(b.d[2], 0.05)] });
        }
      } else {
        // Vertical wall shell (e.g. RC pier): replace the thin normal direction with shell thickness.
        const size: [number, number, number] = [
          b.d[0] < 1e-3 ? thick : Math.max(b.d[0], 0.05),
          b.d[1] < 1e-3 ? thick : Math.max(b.d[1], 0.05),
          b.d[2] < 1e-3 ? thick : Math.max(b.d[2], 0.05),
        ];
        out.push({ x: b.c[0], y: b.c[1], z: b.c[2], size });
      }
      return out;
    }
    if (!geometry.length) return undefined;
    if (geometry.length > MAX_PER_ROW) truncated.push({ id: row.id, kept: MAX_PER_ROW, total: geometry.length });
    // Group deck edge_a/edge_b strips together into one deck panel (e.g. composite slabs written strip by strip).
    const edgeStrips = kind === "deck" ? geometry.filter(({ g }) => (g.edge_a?.length ?? 0) >= 2 && (g.edge_b?.length ?? 0) >= 2) : [];
    if (edgeStrips.length && edgeStrips.length === geometry.length) {
      const allPts = edgeStrips.flatMap(({ g }) => [...(g.edge_a ?? []), ...(g.edge_b ?? [])].map(p => to(p)));
      const b = bbox(allPts);
      const thick = edgeStrips.find(({ g }) => typeof g.thickness === "number" && g.thickness > 0)?.g.thickness;
      const tM = thick !== undefined ? thick * LB : outline.thickness ?? 0.2;
      // Fit longitudinal slope y(x) if the deck sits on a grade/vertical curve.
      const meanX = allPts.reduce((s, p) => s + p[0], 0) / allPts.length;
      const meanY = allPts.reduce((s, p) => s + p[1], 0) / allPts.length;
      const varX = allPts.reduce((s, p) => s + (p[0] - meanX) ** 2, 0);
      const covXY = allPts.reduce((s, p) => s + (p[0] - meanX) * (p[1] - meanY), 0);
      const slope = varX > 1e-6 ? covXY / varX : 0;
      if (Math.abs(slope) > 1e-4) {
        const axis = unit([1, slope, 0])!;
        out.push({ x: b.c[0], y: meanY, z: b.c[2], size: [Math.max(b.d[0] / axis[0], 0.05), tM, Math.max(b.d[2], 0.05)], memberAxis: axis });
      } else {
        out.push({ x: b.c[0], y: b.c[1], z: b.c[2], size: [Math.max(b.d[0], 0.05), tM, Math.max(b.d[2], 0.05)] });
      }
      return out;
    }
    for (const { g, pts: chain, outline } of geometry.slice(0, MAX_PER_ROW)) {
      const dia = outline.diameter ? clamp(outline.diameter, 0.01, 50) : undefined;
      const hS = outline.height ?? dia ?? (kind === "truss" ? 0.1 : 0.3), wS = outline.width ?? dia ?? hS;
      if (g.xs?.length && g.ys?.length && g.z !== undefined) {
        // A shell grid: its mid-surface at z + offset (the plugin offsets the slab off the top-of-steel nodes), plan from xs × ys.
        const zMid = g.z + (Number.isFinite(Number(g.offset)) ? Number(g.offset) : 0);
        const corners = g.xs.flatMap(x => g.ys!.map(y => to([x, y, zMid])));
        const b = bbox(corners);
        out.push({ x: b.c[0], y: b.c[1], z: b.c[2], size: [b.d[0], g.thickness ? g.thickness * LB : outline.thickness ?? 0.2, b.d[2]] });
        continue;
      }
      if ((g.edge_a?.length ?? 0) >= 2 && (g.edge_b?.length ?? 0) >= 2) {
        const b = bbox([...(g.edge_a ?? []), ...(g.edge_b ?? [])].map(p => to(p)));
        out.push({ x: b.c[0], y: b.c[1], z: b.c[2], size: [Math.max(b.d[0], 0.05), g.thickness ? g.thickness * LB : outline.thickness ?? 0.2, Math.max(b.d[2], 0.05)] });
        continue;
      }
      const pts = chain ?? (g.points ?? []).map(p => to(p));
      if (pts.length < 2) continue;
      const b = bbox(pts);
      if (kind === "deck") { out.push({ x: b.c[0], y: b.c[1], z: b.c[2], size: [b.d[0], outline.thickness ?? 0.2, b.d[2]] }); continue; }
      if (kind === "cable") {
        const h = Math.max(b.d[1], 0.05), len = Math.max(b.d[0], 0.05);
        const path = pts.slice(0, 64).map(p => [r6((p[0] - b.c[0]) / len), r6((p[1] - b.c[1]) / h)] as [number, number]);
        out.push({ x: b.c[0], y: b.c[1], z: b.c[2], size: [len, h, dia ?? 0.1], path });
        continue;
      }
      if (kind === "girder" || kind === "truss" || kind === "arch" || kind === "hanger" || kind === "pier") {
        const start = pts[0], end = pts[pts.length - 1];
        const delta = end.map((v, i) => v - start[i]) as V3;
        const length = Math.hypot(...delta);
        if (length > 0) {
          const axis = delta.map(v => v / length) as V3;
          const straight = pts.every(p => {
            const rel = p.map((v, i) => v - start[i]);
            const along = rel.reduce((sum, v, i) => sum + v * axis[i], 0);
            return Math.hypot(...rel.map((v, i) => v - along * axis[i])) < 1e-3;
          });
          if (straight && !((kind === "hanger" || kind === "pier") && Math.abs(axis[1]) > 0.99)) {
            // A horizontal beam on its top-of-steel line hangs below it.
            let hang = topOfSteel && kind === "girder" && Math.abs(axis[1]) < 1e-6 ? hS / 2 : 0;
            // For a GENERAL / text-estimated girder whose centroid is not in section_data (e.g. an asymmetric
            // multi-cell PC box), align the box soffit with a referenced bearing node directly beneath the line.
            if (!hang && kind === "girder" && !hasBuildSection && Math.abs(axis[1]) < 0.99 && build) {
              const cosPitch = Math.hypot(axis[0], axis[2]);
              const halfVert = (hS / 2) * cosPitch;
              const fullVert = hS * cosPitch;
              const bearerRows = sheet.supports.filter(s => s.of?.includes(row.id) && !/anchor|锚/i.test(s.name ?? ""));
              let drop = 0;
              for (const s of bearerRows) {
                const sbase = s.id.replace(/[^A-Za-z0-9]/g, "");
                for (const [sid, sup] of Object.entries(build.supports)) {
                  if (sid !== s.id && !new RegExp(`^${sbase}(?:[A-Za-z]|[_-]\\d+)$`).test(sid)) continue;
                  for (const n of sup.nodes) {
                    const q = to(n.slice(1));
                    const dx = end[0] - start[0], dyL = end[1] - start[1], dz = end[2] - start[2];
                    const len2 = dx * dx + dz * dz;
                    if (len2 < 1e-6) continue;
                    const t = Math.max(0, Math.min(1, ((q[0] - start[0]) * dx + (q[2] - start[2]) * dz) / len2));
                    const px = start[0] + t * dx, py = start[1] + t * dyL, pz = start[2] + t * dz;
                    if (Math.hypot(px - q[0], pz - q[2]) > 1e-2) continue;
                    const dy = py - q[1];
                    if (dy > halfVert + 1e-3 && dy <= fullVert + 1e-3) drop = Math.max(drop, dy - halfVert);
                  }
                }
              }
              hang = drop;
            }
            const secH = kind === "hanger" ? (dia ?? 0.1) : hS;
            const secW = kind === "hanger" ? (dia ?? 0.1) : wS;
            out.push({ x: (start[0] + end[0]) / 2, y: (start[1] + end[1]) / 2 - hang, z: (start[2] + end[2]) / 2,
              size: [length, secH, secW], line: true, memberAxis: axis });
            if (kind !== "hanger") lines.push({ points: pts, under: secH / 2 + hang, vertical: Math.abs(axis[1]) > 0.99 });
            continue;
          }
          // Curved arch ribs and cambered girders: split into simplified straight chords so the 3D curve and orientation match the build.
          if (kind === "arch" || kind === "girder") {
            const chordPts = simplifyPolyline(pts, kind === "arch" ? 0.25 : 0.2);
            for (let i = 1; i < chordPts.length && out.length < MAX_PER_ROW; i++) {
              const a = chordPts[i - 1], c = chordPts[i];
              const cd = c.map((v, k) => v - a[k]) as V3;
              const clen = Math.hypot(...cd);
              if (clen < 1e-4) continue;
              const caxis = cd.map(v => v / clen) as V3;
              out.push({ x: (a[0] + c[0]) / 2, y: (a[1] + c[1]) / 2, z: (a[2] + c[2]) / 2,
                size: [clen, hS, wS], line: true, memberAxis: caxis });
              lines.push({ points: [a, c], under: hS / 2, vertical: Math.abs(caxis[1]) > 0.99 });
            }
            continue;
          }
        }
      }
      const [dx, dy, dz] = b.d;
      let size: [number, number, number];
      let line = false;
      const across = kind === "pier" && longAcross(row);
      const [hA, wA] = across ? [outline.width ?? wS, outline.height ?? hS] : [outline.height ?? hS, outline.width ?? wS];
      if (dy >= Math.max(dx, dz)) size = kind === "hanger" ? [0.05, dy, dia ?? 0.04] : [hA, dy, wA];
      else if (dx >= dz && dz < 1e-3) { size = [dx, hS, wS]; line = true; }
      else if (dx < 1e-3) size = [wS, hS, dz];
      else size = [Math.max(dx, wS), hS, Math.max(dz, wS)];
      out.push({ x: b.c[0], y: b.c[1], z: b.c[2], size, line });
      lines.push({ points: pts, under: size[1] / 2, vertical: dy >= Math.max(dx, dz) });
    }
    return out.length ? out : undefined;
  }

  const rowsIn: { row: Row; support: boolean }[] = [
    ...sheet.components.map(row => ({ row, support: false })),
    ...sheet.supports.map(row => ({ row, support: true })),
  ];
  for (const { row, support } of rowsIn) {
    const resolvedName = (resolvedRow.get(row.id) as { name?: unknown } | undefined)?.name;
    let name = (typeof resolvedName === "string" && resolvedName.trim() ? resolvedName : row.name ?? row.id).trim() || row.id;
    // A support row is a seat (bearing) or, for a cable anchorage, an anchor block. Its count: the members it
    // carries at that end (each referenced row counted up to 4 lines).
    const mapped = support ? (/anchor|锚/i.test(name) ? "abutment" : "bearing") : mapKind(row.kind, name);
    const kind: Kind = mapped ?? "girder";
    const ofCount = (row.of ?? []).reduce((n, id) => n + Math.min(4, sheet.components.find(r => r.id === id)?.count ?? 1), 0);
    const count = clamp(row.count ?? (support ? Math.max(1, ofCount) : 1), 1, MAX_PER_ROW);
    const end = /west|西|left|左|start|起/i.test(name) ? -1 : /east|东|right|右|end\b|终/i.test(name) ? 1 : 0;
    const rowLink = support ? undefined : links.get(row.id);
    mapping.push({ id: row.id, pluginKind: support ? "support" : row.kind ?? "", kind: mapped ?? "generic", count, ...(rowLink ? { build: rowLink.keys, link: rowLink.link } : {}) });
    const rawSecText = show(row.section?.value).trim();
    const resSecText = show(resolvedRow.get(row.id)?.section).trim();
    const sectionText = resSecText || rawSecText;
    const link = support ? undefined : links.get(row.id);
    const fromBuild = link && LB && kind !== "deck" && kind !== "pier" ? buildOutline(build!.components[link.keys[0]], upIndex, LB) : undefined;
    const outline = support ? { exact: false, note: say("支座未详细给出，示意垫块", "support not detailed; schematic pad") } as Outline
      : fromBuild ?? orientOutline(readSection(sectionText, kind, L ?? IN), row, kind);
    // Keep deck display name in sync when the resolved/answered section thickness changed (e.g. 4½" -> 4¼").
    if (kind === "deck" && outline.thickness && outline.thickness > 0.01 && outline.thickness < 0.9) {
      const targetIn = outline.thickness / IN;
      name = name.replace(/(\d+(?:\s+\d+\/\d+)?|\d+[¼½¾⅛⅜⅝⅞]|\d+\.\d+)\s*(?:"|”|in\.?)/i, (full, tok: string) => {
        const cur = mixed(expandFractions(tok));
        return Number.isFinite(cur) && Math.abs(cur - targetIn) > 0.05 ? `${formatInches(targetIn)}"` : full;
      });
    }
    // Cables & hangers: when the metallic area is given, derive the equivalent diameter from it
    // (strand/wire notations such as "91φ7" describe the individual wire rather than the bundle).
    const A = resolvedRow.get(row.id)?.section_model?.A;
    if (kind === "cable" || kind === "hanger") {
      const area = A && L ? A * L * L : row.area?.value && row.area.unit ? row.area.value * (AREA[row.area.unit.toLowerCase()] ?? NaN) : NaN;
      if (Number.isFinite(area) && area > 0) { outline.diameter = Math.sqrt((4 * area) / Math.PI); outline.exact = true; outline.note = say(`面积 ${r6(area * 1e6)} mm² 折算直径`, `diameter from area ${r6(area * 1e6)} mm²`); }
    }
    const matName = show(row.material?.value).trim();
    const m = support ? (kind === "abutment"
      ? { mat: { material: "C40 concrete" as const, elasticModulus: 32500, density: 2500, poisson: 0.2 }, note: say("锚固块未详细给出，混凝土占位", "anchor block not detailed; concrete placeholder"), exact: false }
      : { mat: { material: "Structural steel" as const, elasticModulus: 200000, density: 7850, poisson: 0.3 }, note: say("按约定钢支座", "steel pad by convention"), exact: true })
      : material(matName, sheet, resolved);

    // Tags.
    const lg = ledger.get(row.id);
    const built = toOurs ? placeFromBuild(row, kind, support, outline, Boolean(fromBuild)) : undefined;
    if (built) mapping[mapping.length - 1].count = built.length;
    let position = toCell(row.location, "missing");
    // The placement note goes last but must survive the 200-character cut (partStatus reads the schematic marker).
    const viaLink = built && rowLink && rowLink.link !== "id" ? say(`对应模型构件 ${rowLink.keys.join("、")}（${LINK_TEXT[rowLink.link][0]}）`, `build ${rowLink.keys.join(", ")} (${LINK_TEXT[rowLink.link][1]})`) : "";
    // A bearing at a plugin support's built nodes with restrained dofs is the model's boundary (ground for the checks).
    const restrained = support && kind === "bearing" && built && (row.dofs || (build && Object.entries(build.supports).some(([id, sup]) => (id === row.id || new RegExp(`^${row.id.replace(/[^A-Za-z0-9]/g, "")}(?:[A-Za-z]|[_-]\\d+)$`).test(id)) && Array.isArray(sup.dofs) && sup.dofs.length)));
    const placed = cut([built ? fromModel : schematic, viaLink, restrained ? say(...PLUGIN_SUPPORT) : "", support && row.dofs ? "dofs: " + refOf(row.dofs) : ""].filter(Boolean).join(" · "), 150);
    position = { tag: position.tag, ref: [position.ref && cut(position.ref, 197 - placed.length), placed].filter(Boolean).join(" · ") };
    let section = support ? { tag: "estimated" as const, ref: outline.note } : toCell(row.section, "missing", outline.note);
    if (!outline.exact && section.tag !== "missing") section = atLeast(section, "estimated", "");
    let mat = support ? { tag: m.exact ? "convention" as const : "estimated" as const, ref: m.note } : toCell(row.material, "missing", m.note);
    if (!m.exact && mat.tag !== "missing") mat = atLeast(mat, "estimated", "");
    const mass = row.mass ? toCell(row.mass, "convention") : worse(worse({ tag: "convention", ref: say("自重 = 截面 × 密度（约定）", "own weight = section × density (convention)") }, section), mat);
    const source = cut([...new Set([row.location?.where, row.section?.where, row.material?.where, lg?.basis].filter(Boolean) as string[])].join("; ") || (lg?.source ?? ""), 500);

    // Geometry (m).
    const dia = outline.diameter ? clamp(outline.diameter, 0.01, 50) : undefined;
    const transverseBeam = kind === "girder" && /floor|cross|transverse|diaphragm|横梁|楼面梁|横隔/i.test(name);
    const atZ = row.location?.at?.[transverse];
    const planes = atZ?.length && L ? atZ.map(v => v * L) : undefined;
    const place: Place[] = built ?? [];
    const twoPlanes = (n: number) => planes && planes.length >= 1 ? planes : n % 2 === 0 ? [-W / 2, W / 2] : [0];
    const lineOf = (i: number, n: number, list: number[]) => list[Math.floor((i * list.length) / n)] ?? 0;
    // Members repeated along the span in their lines (planes): hangers, outriggers, wall columns, braces.
    const alongInPlanes = (zs: number[], size: (x: number) => [number, number, number]) => {
      const per = Math.ceil(count / zs.length);
      const xs = interior(per, -S / 2, S / 2);
      for (let i = 0; i < count; i++) { const x = xs[i % per]; place.push({ x, z: zs[Math.floor(i / per)] ?? 0, size: size(x) }); }
    };
    const plan = planes ?? [];
    if (built) {
      // placed from the plugin's model
    } else if (support) {
      const zs = twoPlanes(count), per = Math.ceil(count / zs.length);
      const ends = end ? [end] : [-1, 1];
      for (let i = 0; i < count; i++) {
        const e = ends[i % ends.length];
        const x = kind === "abutment" ? e * (S / 2 + 1) : e * S / 2;
        place.push({ x, z: per > 1 && zs.length > 1 ? zs[i % zs.length] : lineOf(i, count, zs), size: kind === "abutment" ? [2, 4, 2] : [0.4, 0.1, 0.4] });
      }
    } else switch (kind) {
      case "deck":
        for (const z of spread(count, -W / 2 + W / (2 * count), W / 2 - W / (2 * count))) place.push({ x: 0, z, size: [S, outline.thickness ?? 0.25, W / count] });
        break;
      case "girder":
        if (plan.length && count === plan.length || !plan.length && count <= 2 && !transverseBeam) {
          // Longitudinal lines, one per plane.
          const zs = plan.length ? plan : spread(count, count > 1 ? -W / 2 : 0, count > 1 ? W / 2 : 0);
          for (const z of zs) place.push({ x: 0, z, size: [S, outline.height ?? 0.8, outline.width ?? 0.4], line: true });
        } else if (plan.length) {
          // More pieces than lines (outriggers): short pieces along the span in each line.
          alongInPlanes(plan, () => [outline.width ?? 0.3, outline.height ?? 0.5, 0.5]);
        } else {
          // Floor / roof beams across the width, along the span.
          for (const x of interior(count, -S / 2, S / 2)) place.push({ x, z: 0, size: [outline.width ?? 0.3, outline.height ?? 0.6, W] });
        }
        break;
      case "truss": {
        // Braces: one panel each along the span; a named truss: full-length lines.
        if (/truss|桁/i.test(name) && count <= 4) for (const z of spread(count, count > 1 ? -W / 2 : 0, count > 1 ? W / 2 : 0)) place.push({ x: 0, z, size: [S, outline.height ?? S / 10, 0.3] });
        else for (const x of interior(count, -S / 2, S / 2)) place.push({ x, z: 0, size: [S / count, Math.max(outline.height ?? 0.1, 0.05), W] });
        break;
      }
      case "arch":
        for (let i = 0; i < count; i++) place.push({ x: 0, z: lineOf(i, count, twoPlanes(count)), size: [S, S / 5, outline.width ?? 1] });
        break;
      case "cable": {
        const zs = twoPlanes(count);
        for (let i = 0; i < count; i++) place.push({ x: 0, z: lineOf(i, count, zs), size: [S, S / 10, dia ?? 0.1] });
        break;
      }
      case "hanger":
        alongInPlanes(twoPlanes(count), x => { const r = Math.abs(x) / (S / 2); return [0.05, clamp((S / 10) * (0.15 + 0.85 * r * r), 0.5, 60), dia ?? 0.04]; });
        break;
      case "pier": {
        const tower = /tower|pylon|塔/i.test(name);
        if (tower) {
          const zs = twoPlanes(count), per = Math.ceil(count / zs.length);
          const xs = per === 2 ? [-S / 2, S / 2] : interior(per, -S / 2, S / 2);
          for (let i = 0; i < count; i++) place.push({ x: xs[i % per], z: zs[Math.floor(i / per)] ?? 0, size: [outline.width ?? 2, S / 4, outline.height ?? 2] });
        } else if (plan.length) alongInPlanes(plan, () => [outline.width ?? 0.3, clamp(S / 8, 1, 60), outline.height ?? 0.3]);
        else for (const x of interior(count, -S / 2, S / 2)) place.push({ x, z: 0, size: [outline.width ?? 1.5, S / 8, outline.height ?? W] });
        break;
      }
      case "abutment":
        for (let i = 0; i < count; i++) place.push({ x: (end || (i % 2 ? 1 : -1)) * (S / 2 + 1), z: 0, size: [2, 4, W + 2] });
        break;
      case "bearing": {
        const zs = twoPlanes(count), per = Math.ceil(count / zs.length);
        const xs = per === 1 ? [-S / 2] : spread(per, -S / 2, S / 2);
        for (let i = 0; i < count; i++) place.push({ x: xs[i % per], z: zs[Math.floor(i / per)] ?? 0, size: [0.4, 0.1, 0.4] });
        break;
      }
    }
    if (!mapped && !support && !built) for (let i = place.length; i < count; i++) place.push({ x: 0, z: 0, size: [1, 1, 1] });
    const ids: string[] = [];
    place.forEach((p, i) => {
      const id = uid(place.length > 1 || count > 1 ? `${row.id}-${i + 1}` : row.id);
      ids.push(id);
      const size = [clamp(p.size[0], 0.05, 500), clamp(p.size[1], 0.05, 60), clamp(p.size[2], 0.01, 50)].map(r6) as [number, number, number];
      const c: ModelComponent = {
        id, name: cut(`${name} ${id}`, 180), group: cut(mapped ? GROUP[kind][zh ? 0 : 1] : say("未分类构件", "Unclassified parts"), 60), kind,
        stage: STAGE[kind], x: r6(p.x), ...(p.y !== undefined ? { y: r6(p.y) } : {}), z: r6(p.z), ...(p.path ? { path: p.path } : {}),
        ...(p.memberAxis ? { memberAxis: p.memberAxis } : {}),
        parameters: { length: size[0], height: size[1], width: size[2], offsetX: 0, offsetZ: 0, ...m.mat },
        materialConfirmed: false,
      };
      // An I outline on a straight member, when the AISC table gave its plates and they fit the outline.
      if (kind === "girder" && outline.ishape && p.line && outline.ishape.top * 2 < size[1] && outline.ishape.web < size[2])
        c.section = { type: "i", web: r6(outline.ishape.web), top: r6(outline.ishape.top), bottom: r6(outline.ishape.top) };
      components.push(c);
      parts.push({ id, source: source || cut(`fem ${data.runId ?? ""} ${row.id}`), generated: false, edited: [], tags: { position, section, material: mat, mass } });
    });

    partsOf.set(row.id, ids);
    const idList = ids.length > 6 ? `${ids.slice(0, 3).join("、")} … ${ids[ids.length - 1]}` : ids.join("、");
    const idListEn = ids.length > 6 ? `${ids.slice(0, 3).join(", ")} … ${ids[ids.length - 1]}` : ids.join(", ");
    if (!mapped && !support)
      review.push(say(
        `${idList}（${name}）在插件信息表中的类型是“${row.kind ?? "未注明"}”，本平台没有对应的构件类型，暂按一般构件以 1 m 方块示意放置。它是什么构件、应按哪类构件建模？`,
        `${idListEn} (${name}) has kind "${row.kind ?? "unspecified"}" on the plugin's sheet, which this platform has no counterpart for; it is placed as a generic 1 m block. What is it, and which kind should model it?`,
      ));
    for (const [label, c] of [[say("位置", "position"), row.location], [say("截面", "section"), row.section], [say("材料", "material"), row.material]] as const)
      if (c && tagOf(c.status) === "missing")
        review.push(say(
          `${idList} 的${label}在资料中缺失${c.effect ? "：" + c.effect : ""}${c.handling ? "；插件处理：" + c.handling : ""}。请给出依据或确认处理方式。`,
          `${idListEn}: ${label} missing from the sources${c.effect ? ": " + c.effect : ""}${c.handling ? "; plugin handling: " + c.handling : ""}. Give the basis or confirm the handling.`,
        ).slice(0, 1000));
  }
  if (!components.length) throw new Error(say("插件的模型信息表里还没有构件。", "The plugin's model sheet has no components yet."));
  // Stop A questions first, each naming the parts of its related rows (S1 -> S1-1 …) so the workspace highlights
  // them; assumptions (A*), masses (N*) and other non-part ids stay unlinked.
  review.unshift(...questions.map(q => {
    const head = q.id + " · " + q.text;
    const linked = [...new Set((q.related ?? []).flatMap(id => partsOf.get(id) ?? []))];
    let list = "";
    for (const id of linked) {
      const next = list ? list + say("、", ", ") + id : id;
      if (head.length + next.length + 12 > 1000) break;
      list = next;
    }
    return list ? head + say(`（相关构件：${list}）`, ` (parts: ${list})`) : head;
  }));
  for (const t of truncated)
    review.push(say(
      `${t.id}：插件模型里有 ${t.total} 个独立构件，本平台每行最多导入 ${t.kept} 个，其余 ${t.total - t.kept} 个未导入。请核对被省略的部分。`,
      `${t.id}: the plugin's model has ${t.total} separate members; this platform imports at most ${t.kept} per row, so ${t.total - t.kept} are not imported. Check the omitted part.`,
    ));
  for (const [id, n] of [...unplaced.reduce((m, u) => m.set(u.id, (m.get(u.id) ?? 0) + u.n), new Map<string, number>())]) {
    const kept = (partsOf.get(id) ?? []).length;
    review.push(say(
      `${id}：插件模型里有 ${n} 个壳面板（以角点给出）未读入，本平台暂不按角点放置；该行的位置按示意布置，共 ${kept} 个构件。请对照图纸核对。`,
      `${id}: ${n} shell panels given by corner points in the plugin's model are not read, so their placement is not taken from the model; the row's ${kept} part(s) use the schematic layout. Check against the drawings.`,
    ));
  }
  if (variantBuild)
    review.push(say(
      `本机助手送来的是插件的对比方案 ${buildFile}，不是基准模型 initial.build.json（旧版助手按最新文件挑选）。构件位置与基准相同，但支座条件属于对比方案。请更新本机助手后重新导入，或确认按基准 initial 的支座条件核对。`,
      `The local assistant sent the plugin's alternative ${buildFile}, not the baseline initial.build.json (an older assistant picks the newest file). Positions match the baseline, but the support conditions belong to the alternative. Update the local assistant and import again, or confirm the supports against the initial baseline.`,
    ));

  const kinds = new Set(components.map(c => c.kind));
  const structure = kinds.has("cable") ? "suspension" : kinds.has("arch") ? "arch" : kinds.has("truss") ? "truss"
    : components.every(c => c.parameters.material !== "Structural steel") ? "concrete" : "girder";
  const masses = (resolved?.nonstructural ?? []).map(n => `${n.id} ${n.name ?? ""}${n.total_kN ? ` ${r6(n.total_kN)} kN` : ""}`.trim());
  const sheetMasses = masses.length ? masses : sheet.nonstructural.map(n => `${n.id} ${n.name ?? ""}`.trim());
  const plan = [
    say(`Ziluo fem 插件（本机 Claude Code）读图得到的模型信息表，运行 ${data.runId ?? "—"}。`, `Model sheet read from the drawings by the Ziluo fem plugin (local Claude Code), run ${data.runId ?? "—"}.`),
    data.drawings?.length ? say(`图纸：${data.drawings.join("、")}。`, `Drawings: ${data.drawings.join(", ")}.`) : "",
    say(`单位制 ${units || "未注明"}，已换算为 m / MPa / kg·m⁻³。`, `Unit system ${units || "not stated"}, converted to m / MPa / kg·m⁻³.`),
    `${spanNote}${spanCell.ref ? ` (${spanCell.ref})` : ""}.`,
    build && toOurs
      ? say(`构件位置取自插件生成的模型（${build.file ?? "initial.build.json"}，${build.title ?? ""}）：x 沿跨度、原点在跨中，y 向上、0 为插件模型原点，z 横向；单位已换算为 m。截面、材料和来源标记取自信息表。`,
        `Positions come from the plugin's built model (${build.file ?? "initial.build.json"}${build.title ? ", " + build.title : ""}): x along the span from midspan, y up with 0 at the plugin model's origin, z across; converted to m. Sections, materials and source tags come from the sheet.`)
      : say("构件位置为示意布置（插件表只用文字给出位置，坐标由插件的建模脚本决定）；截面、材料和来源标记取自信息表。", "Positions are a schematic layout (the sheet gives positions in words; the plugin's build script sets coordinates); sections, materials and source tags come from the sheet."),
    ...[...links].filter(([, l]) => l.link !== "id").map(([id, l]) => say(`信息表 ${id} → 模型构件 ${l.keys.join("、")}（${LINK_TEXT[l.link][0]}）。`, `Sheet ${id} → build ${l.keys.join(", ")} (${LINK_TEXT[l.link][1]}).`)),
    sheetMasses.length ? say(`非结构质量（未作为构件导入）：${sheetMasses.join("；")}。`, `Non-structural masses (not imported as components): ${sheetMasses.join("; ")}.`) : "",
  ].filter(Boolean).join("\n");
  if (review.length > 1100) throw Error(say("待核对问题过多，请拆分模型。", "Too many review questions. Split the model."));
  return {
    input: { structure, length: S, components },
    intake: { model: cut(`Ziluo fem ${data.runId ?? ""}${data.drawings?.length ? " · " + data.drawings.join(", ") : ""}`, 180), plan: plan.slice(0, 40000), parts },
    reviewItems: review,
    mapping,
  };
}

/** Converts the plugin's sheet and saves it as a project (a reimport creates a separate project so edits and decisions survive). */
/** JSON with object keys sorted, so the same content always reads the same. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(v => stableJson(v === undefined ? null : v)).join(",") + "]";
  if (value && typeof value === "object")
    return "{" + Object.keys(value).sort().flatMap(k => {
      const v = (value as Record<string, unknown>)[k];
      return v === undefined ? [] : [JSON.stringify(k) + ":" + stableJson(v)];
    }).join(",") + "}";
  return JSON.stringify(value ?? null);
}
/** The plugin result an import is made from: the run id plus a hash of the sheet, its resolution, ledger and the reduced
 * build (not the open questions or the run's live state, which change while the result stays the same). */
export function femSheetFingerprint(data: FemSheetInput & { paramsFile?: unknown }): string {
  const text = stableJson({ sheet: data.sheet, resolved: data.resolved, components: data.components, drawings: data.drawings,
    build: data.build, params: data.params, paramsFile: data.paramsFile });
  // cyrb53: a 53-bit string hash (not a security measure; it only tells two results apart).
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (data.runId ?? "") + ":" + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

export function femSheetToProject(data: FemSheetInput, opts: FemSheetOptions = {}): Project {
  const r = femSheetToInput(data, opts);
  const rawTaskId = /^sb-fem-[0-9a-f]{12}$/;
  const cleanName = (v?: string | null) => {
    const s = v?.trim();
    return s && !rawTaskId.test(s) ? s : undefined;
  };
  const buildTitle = data.build && typeof data.build === "object" && "title" in data.build && typeof (data.build as { title?: unknown }).title === "string"
    ? (data.build as { title: string }).title
    : undefined;
  const name = cleanName(opts.name) || cleanName(buildTitle) || ((opts.lang ?? "zh") === "zh" ? "本机读图模型" : "Model read on this computer");
  // The latest project imported from this task (the first import or a later reimport).
  const previous = opts.id && findProject(opts.id)
    ? readProjects().filter((p) => p.id === opts.id || p.origin === opts.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)?.id
    : undefined;
  // A reimport is a separate project; checks confirmed on the previous import stay confirmed while their values are unchanged.
  const project = createProject(r.input, name.slice(0, 100), r.intake.model ?? "Ziluo fem", r.reviewItems, r.intake, undefined, {
    ...(opts.id && !previous ? { id: opts.id } : {}), ...(opts.goal ? { goal: opts.goal } : {}),
    ...(previous ? { origin: opts.id, carry: { from: previous, confirmations: projectConfirmations(previous) } } : {}),
  });
  // The start page opens this project again (instead of importing a copy) while the plugin result is unchanged.
  if (opts.id) saveFemImport(opts.id, { projectId: project.id, fingerprint: femSheetFingerprint(data), importedAt: project.createdAt });
  return project;
}
