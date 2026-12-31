import type { Intake } from "../projects/intake";
import { centre, memberRotation, worldBox } from "./assemblyGeometry";
import { bearingContacts } from "./bearingContacts";
import { validShape, type ModelComponent, type ModelSession } from "./engine";

// The model information sheet: one row per component with where each value came
// from, plus a checklist of what can (and cannot) be checked from the data alone.
// Nothing here infers structural behaviour; geometric checks use a 10 mm tolerance.

export type SourceTag = "given" | "convention" | "estimated" | "missing";
export type SheetCell = { tag: SourceTag; ref?: string };
export type SheetRow = { id: string; name: string; kind: ModelComponent["kind"]; position: SheetCell; section: SheetCell; material: SheetCell; mass: SheetCell };
export type ChecklistItem = { key: "members" | "connections" | "supports" | "loadPath" | "consistency"; title: [string, string]; status: "complete" | "estimated" | "missing" | "na"; detail: [string, string]; componentIds: string[] };
export type ModelingStep = { key: "received" | "read" | "sheet" | "complete" | "build" | "check" | "review"; title: [string, string]; status: "done" | "current" | "todo" | "blocked"; note?: [string, string] };

export const sourceTagLabels: Record<SourceTag, [string, string]> = {
  given: ["资料给出", "Given"],
  convention: ["按约定", "Convention"],
  estimated: ["框架估算", "Estimated"],
  missing: ["缺失", "Missing"],
};

const TOL = 0.01;
const rank: Record<SourceTag, number> = { given: 0, convention: 1, estimated: 2, missing: 3 };
const worst = (...cells: SheetCell[]): SheetCell => cells.reduce((a, b) => (rank[b.tag] > rank[a.tag] ? b : a));
const cut = (text: string) => text.slice(0, 200);
const list = (ids: string[], max = 6) => ids.slice(0, max).join(", ") + (ids.length > max ? " …" : "");

type Part = Intake["parts"][number];
function defaultCell(part: Part | undefined): SheetCell {
  if (!part) return { tag: "estimated" };
  const source = part.source.trim();
  if (part.generated) return source ? { tag: "estimated", ref: cut(source) } : { tag: "estimated" };
  return source ? { tag: "given", ref: cut(source) } : { tag: "estimated" };
}

function row(c: ModelComponent, part: Part | undefined): SheetRow {
  const base = defaultCell(part);
  const tags = part?.tags ?? {};
  const position = tags.position ?? (c.y === undefined ? worst(base, { tag: "estimated", ref: "schematic elevation" }) : base);
  // A girder's section is a real input; other kinds are described by their outline.
  const section = tags.section ?? (c.kind === "girder" && !c.section ? { tag: "missing" as const } : base);
  const material = tags.material ?? base;
  const mass = tags.mass ?? (section.tag === "missing" ? { tag: "missing" as const } : worst(section, material));
  return { id: c.id, name: c.name, kind: c.kind, position, section, material, mass };
}

// ---- geometry -------------------------------------------------------------
type Vec = [number, number, number];
type Box = { lo: Vec; hi: Vec };
function box(c: ModelComponent): Box {
  const p = c.parameters;
  return worldBox(c, [p.length, p.height, p.width]);
}
const inside = (q: Vec, b: Box, tol = TOL) => [0, 1, 2].every(k => q[k] >= b.lo[k] - tol && q[k] <= b.hi[k] + tol);
/** Exact oriented-box containment when `c` has a `memberAxis`, so inclined ribs/chords don't bloat into wide AABBs. */
function insideComponent(q: Vec, c: ModelComponent, b: Box, tol = TOL): boolean {
  if (!c.memberAxis) return inside(q, b, tol);
  const o = centre(c, c.parameters);
  const [, yaw, pitch] = memberRotation(c.memberAxis);
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  // Inverse of R = [[cy*cp, -cy*sp, sy], [sp, cp, 0], [-sy*cp, sy*sp, cy]] is its transpose.
  const d = [q[0] - o[0], q[1] - o[1], q[2] - o[2]];
  const lx = cy * cp * d[0] + sp * d[1] - sy * cp * d[2];
  const ly = -cy * sp * d[0] + cp * d[1] + sy * sp * d[2];
  const lz = sy * d[0] + cy * d[2];
  const p = c.parameters;
  return Math.abs(lx) <= p.length / 2 + tol && Math.abs(ly) <= p.height / 2 + tol && Math.abs(lz) <= p.width / 2 + tol;
}
const touch = (a: Box, b: Box, tol = TOL) => [0, 1, 2].every(k => a.lo[k] <= b.hi[k] + tol && b.lo[k] <= a.hi[k] + tol);
/** World polyline of a cable (path, or the default sag parabola used by members()). */
export function cablePoints(c: ModelComponent): Vec[] {
  const p = c.parameters;
  const m = centre(c, p);
  if (c.memberAxis) {
    const h = p.length / 2;
    return [m.map((v, k) => v - h * c.memberAxis![k]) as Vec, m.map((v, k) => v + h * c.memberAxis![k]) as Vec];
  }
  const uv: [number, number][] = c.path ?? Array.from({ length: 25 }, (_, i) => {
    const u = i / 24 - 0.5;
    return [u, 4 * u * u - 0.5] as [number, number];
  });
  return uv.map(([u, v]) => [m[0] + u * p.length, m[1] + v * p.height, m[2]]);
}
/** Ends of a hanger: [bottom, top]. */
export function hangerEnds(c: ModelComponent): [Vec, Vec] {
  const p = c.parameters;
  const m = centre(c, p);
  if (c.memberAxis) {
    const h = p.length / 2;
    const a = m.map((v, k) => v - h * c.memberAxis![k]) as Vec;
    const b = m.map((v, k) => v + h * c.memberAxis![k]) as Vec;
    return a[1] <= b[1] ? [a, b] : [b, a];
  }
  return [[m[0], m[1] - p.height / 2, m[2]], [m[0], m[1] + p.height / 2, m[2]]];
}
/** Whether a segment a-b passes through (or ends in) a box grown by tol (slab clipping). */
function segmentHitsBox(a: Vec, b: Vec, box: Box, tol = TOL): boolean {
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 3; k++) {
    const d = b[k] - a[k], lo = box.lo[k] - tol, hi = box.hi[k] + tol;
    if (Math.abs(d) < 1e-12) { if (a[k] < lo || a[k] > hi) return false; continue; }
    let u = (lo - a[k]) / d, v = (hi - a[k]) / d;
    if (u > v) [u, v] = [v, u];
    t0 = Math.max(t0, u); t1 = Math.min(t1, v);
    if (t0 > t1) return false;
  }
  return true;
}
/** Centre lines of the line members a support can carry at its node: cable polylines, hangers, and straight members with an axis. */
function memberLines(components: ModelComponent[], except: string): Vec[][] {
  return components.filter(c => c.id !== except).flatMap(c => {
    if (c.kind === "cable") return [cablePoints(c)];
    if (c.kind === "hanger") return [hangerEnds(c)];
    if (c.memberAxis && c.kind !== "bearing") {
      const m = centre(c, c.parameters), h = c.parameters.length / 2;
      return [[m.map((v, k) => v - h * c.memberAxis![k]) as Vec, m.map((v, k) => v + h * c.memberAxis![k]) as Vec]];
    }
    return [];
  });
}

/** Shortest distance from a point to a polyline. */
export function distanceToPolyline(q: Vec, points: Vec[]): number {
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const d = [0, 1, 2].map(k => b[k] - a[k]);
    const len2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
    const t = len2 ? Math.max(0, Math.min(1, [0, 1, 2].reduce((s, k) => s + (q[k] - a[k]) * d[k], 0) / len2)) : 0;
    best = Math.min(best, Math.hypot(...[0, 1, 2].map(k => a[k] + t * d[k] - q[k])));
  }
  return best;
}
const isGround = (c: ModelComponent) => c.kind === "pier" || c.kind === "abutment";
/** Written into the position ref by femSheet for a bearing placed at a plugin support's built nodes with restrained dofs:
 * a boundary condition of the plugin's model, so it counts as ground (nothing needs to be below it). */
export const PLUGIN_SUPPORT: [string, string] = ["插件模型的支座边界条件", "boundary condition of the plugin's model"];
function boundaryIds(components: ModelComponent[], parts: Map<string, Part>): Set<string> {
  return new Set(components.filter(c => c.kind === "bearing" && PLUGIN_SUPPORT.some(m => (parts.get(c.id)?.tags?.position?.ref ?? "").includes(m))).map(c => c.id));
}

// Undirected contact graph: two members are linked when they touch within TOL.
// Cables link through their points (anchors inside a buttress, hanger tops on the
// cable); hangers through their two ends. Boxes are outlines, not section pieces.
function contacts(components: ModelComponent[]): Map<string, Set<string>> {
  const graph = new Map(components.map(c => [c.id, new Set<string>()]));
  const link = (a: string, b: string) => { graph.get(a)!.add(b); graph.get(b)!.add(a); };
  const solids = components.filter(c => c.kind !== "cable" && c.kind !== "hanger");
  const boxes = new Map(solids.map(c => [c.id, box(c)]));
  for (let i = 0; i < solids.length; i++)
    for (let j = i + 1; j < solids.length; j++)
      if (touch(boxes.get(solids[i].id)!, boxes.get(solids[j].id)!)) link(solids[i].id, solids[j].id);
  const cables = components.filter(c => c.kind === "cable").map(c => ({ c, points: cablePoints(c) }));
  for (const { c, points } of cables)
    for (const s of solids) if (points.some(q => inside(q, boxes.get(s.id)!))) link(c.id, s.id);
  for (const h of components.filter(c => c.kind === "hanger")) {
    const ends = hangerEnds(h);
    for (const s of solids) if (ends.some(q => inside(q, boxes.get(s.id)!))) link(h.id, s.id);
    for (const { c, points } of cables) if (ends.some(q => distanceToPolyline(q, points) <= TOL)) link(h.id, c.id);
  }
  return graph;
}

function checkConnections(components: ModelComponent[], boundary: Set<string> = new Set()): ChecklistItem {
  const title: [string, string] = ["连接", "Connections"];
  const cables = components.filter(c => c.kind === "cable");
  const hangers = components.filter(c => c.kind === "hanger");
  const girders = components.filter(c => c.kind === "girder");
  const bearings = components.filter(c => c.kind === "bearing");
  if (!hangers.length && !girders.length && !bearings.length && !cables.length)
    return { key: "connections", title, status: "na", detail: ["没有吊杆、主梁或支座，无需检查这类连接。", "No hangers, girders or bearings to check."], componentIds: [] };
  const bad: string[] = [];
  const lines: [string[], string[]] = [[], []];
  const polylines = cables.map(c => cablePoints(c));
  const boxes = new Map(components.map(c => [c.id, box(c)]));
  // Hanger tops must meet a cable point, or a truss chord, girder, or arch rib (oriented box for angled members).
  for (const h of hangers) {
    const top = hangerEnds(h)[1];
    const onCable = polylines.some(points => distanceToPolyline(top, points) <= TOL);
    const onMember = components.some(o => (o.kind === "truss" || o.kind === "girder" || o.kind === "arch") && insideComponent(top, o, boxes.get(o.id)!));
    if (!onCable && !onMember) bad.push(h.id);
  }
  if (hangers.length) {
    const n = hangers.filter(h => !bad.includes(h.id)).length;
    lines[0].push(`吊杆上端落在主缆上：${n}/${hangers.length}`);
    lines[1].push(`Hanger tops on a cable: ${n}/${hangers.length}`);
  }
  // Girder ends sit on a bearing or a buttress/pier, or the girder hangs from hangers
  // or frames into another girder.
  const badGirders: string[] = [];
  for (const g of girders) {
    const b = boxes.get(g.id)!;
    const y = b.lo[1];
    const zone = Math.max(1, 0.1 * g.parameters.length);
    // A bearing carries an end when its top meets the girder underside, its plan
    // overlaps the girder and its centre lies within the end zone.
    const onBearing = (x: number) => bearings.some(s => {
      const sb = boxes.get(s.id)!;
      return Math.abs(sb.hi[1] - y) <= TOL && touch({ lo: [b.lo[0], sb.lo[1], b.lo[2]], hi: [b.hi[0], sb.hi[1], b.hi[2]] }, sb, 0)
        && Math.abs((sb.lo[0] + sb.hi[0]) / 2 - x) <= zone;
    });
    // Or the end is built into a pier or buttress.
    const inSupport = (x: number) => components.some(s => isGround(s) && inside([x, y, (b.lo[2] + b.hi[2]) / 2], boxes.get(s.id)!));
    const ends = [b.lo[0], b.hi[0]];
    const onEnds = ends.every(x => onBearing(x) || inSupport(x));
    const hung = hangers.some(h => inside(hangerEnds(h)[0], b));
    const framed = components.some(o => o.id !== g.id && (o.kind === "girder" || o.kind === "arch") && touch(b, boxes.get(o.id)!));
    if (!onEnds && !hung && !framed) badGirders.push(g.id);
  }
  bad.push(...badGirders);
  if (girders.length) {
    const n = girders.length - badGirders.length;
    lines[0].push(`主梁两端落在支座或桥台上（或由吊杆吊起、与其他梁相连）：${n}/${girders.length}`);
    lines[1].push(`Girders whose ends sit on bearings or buttresses (or that hang from hangers or frame into another beam): ${n}/${girders.length}`);
  }
  // Bearings carry something above and sit on something below (or in a buttress pocket).
  const badBearings: string[] = [];
  for (const s of bearings) {
    const sb = boxes.get(s.id)!;
    const { above, below } = bearingContacts(components, s);
    // Or a cable / hanger / line member passes through or ends at the support's node (a guide roller, saddle or anchor seat).
    const aboveOk = above.some(c => Math.abs(c.gap) <= TOL)
      || memberLines(components, s.id).some(line => line.some((q, i) => i > 0 && segmentHitsBox(line[i - 1], q, sb)))
      || (boundary.has(s.id) && components.some(o => o.kind === "pier" && touch(sb, boxes.get(o.id)!)));
    const pocket = components.some(o => isGround(o) && [0, 1, 2].every(k => sb.lo[k] >= boxes.get(o.id)!.lo[k] - TOL && sb.hi[k] <= boxes.get(o.id)!.hi[k] + TOL));
    // A plugin support is the model's boundary: it needs the member it carries above, nothing below.
    const belowOk = below.some(c => Math.abs(c.gap) <= TOL) || pocket || boundary.has(s.id);
    if (!aboveOk || !belowOk) badBearings.push(s.id);
  }
  bad.push(...badBearings);
  if (bearings.length) {
    const n = bearings.length - badBearings.length;
    lines[0].push(`支座上下都有构件接触：${n}/${bearings.length}`);
    lines[1].push(`Bearings in contact above and below: ${n}/${bearings.length}`);
  }
  const noPath = cables.filter(c => !c.path).map(c => c.id);
  if (noPath.length) {
    lines[0].push(`没有给出线形的主缆按默认抛物线检查：${list(noPath)}`);
    lines[1].push(`Cables without a path are checked against the default parabola: ${list(noPath)}`);
  }
  if (bad.length) {
    lines[0].push(`未接上：${list(bad)}`);
    lines[1].push(`Not connected: ${list(bad)}`);
  }
  return {
    key: "connections", title,
    status: bad.length ? "missing" : noPath.length ? "estimated" : "complete",
    detail: [lines[0].join("；"), lines[1].join("; ")],
    componentIds: bad.length ? bad : noPath,
  };
}

function checkSupports(components: ModelComponent[], tags: Map<string, Part>): ChecklistItem {
  const title: [string, string] = ["支承", "Supports"];
  const bearings = components.filter(c => c.kind === "bearing");
  const ground = components.filter(isGround);
  if (!bearings.length && !ground.length)
    return { key: "supports", title, status: "missing", detail: ["没有支座、桥墩或桥台：模型没有落地的地方。", "No bearings, piers or abutments: the model has nothing to stand on."], componentIds: [] };
  // The component data has no restraint field: say what convention is assumed.
  const zh = [
    bearings.length ? `支座 ${bearings.length} 个：资料数据里没有约束条件字段，按约定只约束竖向，水平方向是否固定待工程师确认` : "",
    ground.length ? `桥墩 / 桥台 ${ground.length} 个：按约定底部固结` : "",
  ].filter(Boolean);
  const en = [
    bearings.length ? `${bearings.length} bearing(s): the data has no restraint field; by convention they restrain vertical movement only, horizontal fixity is for the engineer to confirm` : "",
    ground.length ? `${ground.length} pier(s) / abutment(s): fixed at the base by convention` : "",
  ].filter(Boolean);
  const ids = [...bearings, ...ground].map(c => c.id);
  const note = ids.map(id => tags.get(id)?.tags?.position?.ref).find(ref => ref && /support|支座|expansion|伸缩/i.test(ref));
  if (note) { zh.push(`资料说明：${note}`); en.push(`Sheet note: ${note}`); }
  return { key: "supports", title, status: "estimated", detail: [zh.join("；"), en.join("; ")], componentIds: ids };
}

function checkLoadPath(components: ModelComponent[], boundary: Set<string> = new Set()): ChecklistItem {
  const title: [string, string] = ["传力路径", "Load path"];
  const schematic = components.filter(c => c.y === undefined).map(c => c.id);
  if (schematic.length)
    return { key: "loadPath", title, status: "na", detail: [`${list(schematic)} 没有标高 y（示意位置），无法从数据判断构件是否相接。`, `${list(schematic)} have no elevation y (schematic placement), so contact cannot be checked from the data.`], componentIds: schematic };
  const ground = components.filter(c => isGround(c) || boundary.has(c.id)).map(c => c.id);
  if (!ground.length)
    return { key: "loadPath", title, status: "missing", detail: ["没有桥墩或桥台，荷载无处落地。", "No pier or abutment: loads have nowhere to go."], componentIds: components.map(c => c.id) };
  const graph = contacts(components);
  const reached = new Set(ground);
  const queue = [...ground];
  while (queue.length) for (const next of graph.get(queue.shift()!)!) if (!reached.has(next)) { reached.add(next); queue.push(next); }
  const lost = components.filter(c => !reached.has(c.id)).map(c => c.id);
  return lost.length
    ? { key: "loadPath", title, status: "missing", detail: [`${lost.length} 个构件没有通过相接的构件连到支承：${list(lost)}`, `${lost.length} component(s) do not reach a support through touching members: ${list(lost)}`], componentIds: lost }
    : { key: "loadPath", title, status: "complete", detail: [`全部 ${components.length} 个构件都通过相接的构件连到桥墩、桥台或插件支座边界（只检查几何相接，不代表受力验算）。`, `All ${components.length} components reach a pier, abutment or plugin support boundary through touching members (geometric contact only, not a structural check).`], componentIds: [] };
}

function checkConsistency(session: ModelSession, intake?: Intake): ChecklistItem {
  const title: [string, string] = ["一致性", "Consistency"];
  const invalid = session.components.filter(c => !validShape(c)).map(c => c.id);
  if (invalid.length)
    return { key: "consistency", title, status: "missing", detail: [`截面或线形与构件类型不符：${list(invalid)}`, `Section or path does not suit the kind: ${list(invalid)}`], componentIds: invalid };
  if (!intake)
    return { key: "consistency", title, status: "na", detail: ["这个项目没有信息表记录，无法比对模型与资料。", "This project has no information sheet record to compare the model with."], componentIds: [] };
  const ids = new Set(session.components.map(c => c.id));
  const parts = new Set(intake.parts.map(p => p.id));
  const extra = [...ids].filter(id => !parts.has(id));
  const absent = [...parts].filter(id => !ids.has(id));
  if (extra.length || absent.length)
    return {
      key: "consistency", title, status: "missing",
      detail: [
        [extra.length ? `模型中有、信息表中没有：${list(extra)}` : "", absent.length ? `信息表中有、模型中没有：${list(absent)}` : ""].filter(Boolean).join("；"),
        [extra.length ? `In the model but not the sheet: ${list(extra)}` : "", absent.length ? `In the sheet but not the model: ${list(absent)}` : ""].filter(Boolean).join("; "),
      ],
      componentIds: [...extra, ...absent],
    };
  const edited = [...new Set(session.undo.map(u => u.componentId))];
  if (edited.length)
    return { key: "consistency", title, status: "estimated", detail: [`${list(edited)} 在导入后被修改过，信息表上的来源标记需要重新核对。`, `${list(edited)} changed after import; re-check their source tags on the sheet.`], componentIds: edited };
  return { key: "consistency", title, status: "complete", detail: [`模型的 ${ids.size} 个构件与信息表逐一对应。`, `All ${ids.size} model components match the sheet one to one.`], componentIds: [] };
}

export function modelSheet(session: ModelSession, intake?: Intake): { rows: SheetRow[]; checklist: ChecklistItem[]; sources: { name: string; count: number }[] } {
  const parts = new Map(intake?.parts.map(p => [p.id, p]));
  const rows = session.components.map(c => row(c, parts.get(c.id)));

  const missing = rows.filter(r => [r.position, r.section, r.material, r.mass].some(c => c.tag === "missing")).map(r => r.id);
  const estimated = rows.filter(r => [r.position, r.section, r.material, r.mass].some(c => c.tag === "estimated")).map(r => r.id);
  const members: ChecklistItem = {
    key: "members", title: ["构件", "Members"],
    status: missing.length ? "missing" : estimated.length ? "estimated" : "complete",
    detail: missing.length
      ? [`${missing.length} 个构件缺少位置、截面、材料或质量：${list(missing)}`, `${missing.length} component(s) lack a position, section, material or mass: ${list(missing)}`]
      : estimated.length
        ? [`每个构件都有位置、截面、材料和质量；其中 ${estimated.length} 个含估算值：${list(estimated)}`, `Every component has a position, section, material and mass; ${estimated.length} include estimated values: ${list(estimated)}`]
        : [`全部 ${rows.length} 个构件的位置、截面、材料和质量都有来源。`, `All ${rows.length} components have a sourced position, section, material and mass.`],
    componentIds: missing.length ? missing : estimated,
  };
  const schematic = session.components.some(c => c.y === undefined);
  const boundary = boundaryIds(session.components, parts);
  const connections: ChecklistItem = schematic
    ? { key: "connections", title: ["连接", "Connections"], status: "na", detail: ["部分构件没有标高 y（示意位置），无法从数据检查连接。", "Some components have no elevation y (schematic placement), so connections cannot be checked from the data."], componentIds: session.components.filter(c => c.y === undefined).map(c => c.id) }
    : checkConnections(session.components, boundary);
  const checklist = [members, connections, checkSupports(session.components, parts), checkLoadPath(session.components, boundary), checkConsistency(session, intake)];

  const counts = new Map<string, number>();
  for (const c of session.components) {
    const part = parts.get(c.id);
    const name = part?.source.trim() || (part ? (part.generated ? "框架生成 / Generated" : "未记录来源 / No source") : "内置模板 / Built-in template");
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const sources = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { rows, checklist, sources };
}

export function modelingSteps(input: { session: ModelSession; intake?: Intake; openQuestions: number; reviewed: boolean }): ModelingStep[] {
  const { session, intake, openQuestions, reviewed } = input;
  const { rows, checklist } = modelSheet(session, intake);
  const item = (key: ChecklistItem["key"]) => checklist.find(c => c.key === key)!;
  type Raw = { status: "done" | "open" | "blocked"; note?: [string, string] };
  const missingRows = rows.filter(r => [r.position, r.section, r.material, r.mass].some(c => c.tag === "missing"));
  const failing = (["connections", "loadPath", "consistency"] as const).filter(k => item(k).status === "missing");
  const built = session.status === "completed";
  const raw: Record<ModelingStep["key"], Raw> = {
    received: { status: "done", note: [`${session.components.length} 个构件`, `${session.components.length} components`] },
    read: intake ? { status: "done" } : { status: "done", note: ["没有资料读取记录（内置模板或旧项目）", "No reading record (built-in template or older project)"] },
    sheet: { status: "done", note: [`${rows.length} 行`, `${rows.length} rows`] },
    complete: missingRows.length
      ? { status: "blocked", note: [`${missingRows.length} 个构件缺数据：${list(missingRows.map(r => r.id))}`, `${missingRows.length} component(s) missing data: ${list(missingRows.map(r => r.id))}`] }
      : { status: "done" },
    build: built ? { status: "done" } : { status: "open", note: session.status === "idle" ? undefined : [`进度 ${session.stage + 1}/7`, `Stage ${session.stage + 1}/7`] },
    check: !built ? { status: "open" } : failing.length
      ? { status: "blocked", note: [`未通过：${failing.map(k => item(k).title[0]).join("、")}`, `Not passed: ${failing.map(k => item(k).title[1]).join(", ")}`] }
      : { status: "done" },
    review: reviewed ? { status: "done" } : { status: "open", note: openQuestions ? [`${openQuestions} 个问题待回答`, `${openQuestions} open question(s)`] : undefined },
  };
  const titles: Record<ModelingStep["key"], [string, string]> = {
    received: ["收到资料", "Materials received"],
    read: ["读取", "Read"],
    sheet: ["整理成信息表", "Information sheet"],
    complete: ["检查是否齐全", "Completeness check"],
    build: ["建模", "Build"],
    check: ["模型检查", "Model check"],
    review: ["你审核", "Your review"],
  };
  // The first step that is not done is current (or blocked); everything after waits.
  let reachedOpen = false;
  return (Object.keys(titles) as ModelingStep["key"][]).map(key => {
    const r = raw[key];
    let status: ModelingStep["status"];
    if (reachedOpen) status = "todo";
    else if (r.status === "done") status = "done";
    else { status = r.status === "blocked" ? "blocked" : "current"; reachedOpen = true; }
    return { key, title: titles[key], status, ...(r.note && status !== "todo" ? { note: r.note } : {}) };
  });
}
