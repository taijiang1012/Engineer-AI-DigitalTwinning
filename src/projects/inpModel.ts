// Flat inpgen decks only. Coordinates and dimensions stay in the input file's units.
export type Vec3 = [number, number, number];
export interface InpWarning { zh: string; en: string }
export class InpError extends Error {
  readonly zh: string;
  readonly en: string;
  constructor(zh: string, en: string) {
    super(en);
    this.name = "InpError";
    this.zh = zh;
    this.en = en;
  }
}

export interface InpComponent {
  id: string;
  kind: "beam" | "truss" | "shell" | "solid";
  elementType: string;
  material: string;
  sectionType: string;
  dims: number[];
  area: number | null;
  thickness: number | null;
  offset: number;
  n1: Vec3 | null;
  connectivity: number[][];
  nodeCount: number;
  length: number;
}

export interface InpModel {
  nodes: Map<number, Vec3>;
  components: InpComponent[];
  supports: { node: number; dofs: number[] }[];
  counts: { nodes: number; elements: number; masses: number };
  totalMass: number;
  bounds: { min: Vec3; max: Vec3 };
  up: Vec3;
  warnings: InpWarning[];
}

type SetItem = number | string | [first: number, last: number, step: number];
type Sets = Map<string, SetItem[]>;
type Section = Pick<InpComponent, "sectionType" | "dims" | "material" | "offset" | "n1"> & { elset: string };
interface ElementRecord {
  elset: string;
  type: string;
  ids: number[];
  section?: Section;
}

const nodeCounts: Record<string, number> = {
  T3D2: 2, S3: 3, S3R: 3, S4: 4, S4R: 4, C3D4: 4, C3D6: 6, C3D8: 8, C3D8R: 8, MASS: 1,
};
const beamDims: Record<string, number> = { I: 7, BOX: 6, RECT: 2, CIRC: 1, PIPE: 2, L: 4, T: 7, GENERAL: 5 };
const boundaryTypes: Record<string, number[]> = {
  ENCASTRE: [1, 2, 3, 4, 5, 6], PINNED: [1, 2, 3],
  XSYMM: [1, 5, 6], YSYMM: [2, 4, 6], ZSYMM: [3, 4, 5],
  XASYMM: [2, 3, 4], YASYMM: [1, 3, 5], ZASYMM: [1, 2, 6],
};

function scalar(value: string): number {
  const n = Number(value.replace(/[dD]/, "e"));
  if (!Number.isFinite(n)) throw new InpError(`数值无效（${value}）。`, `Invalid number (${value}).`);
  return n;
}

function label(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new InpError(`编号无效（${value}）。`, `Invalid label (${value}).`);
  return n;
}

function beamArea(type: string, d: number[]): number | null {
  if (type === "GENERAL") return d[0] ?? null;
  if (type === "T" && (d.length === 4 || d.length === 5)) {
    const [l, h, b, tf, tw] = d.length === 5 ? d : [d[1], d[1], d[0], d[2], d[3]];
    return beamArea("I", [l, h, 0, b, 0, tf, tw]);
  }
  if (type === "I" || type === "T") {
    const [, h, b1, b2, bottom, top, web] = d;
    const flange = (width: number, t: number) => (width >= web && t > 0) || (width === 0 && t === 0);
    if (!(web > 0 && top + bottom > 0 && h > top + bottom && flange(b1, bottom) && flange(b2, top))) return null;
    return b1 * bottom + b2 * top + (h - bottom - top) * web;
  }
  if (!d.length || d.some(value => value <= 0)) return null;
  const [a, b, t1, t2, t3, t4] = d;
  switch (type) {
    case "CIRC": return Math.PI * a * a;
    case "PIPE": return b <= a ? Math.PI * b * (2 * a - b) : null;
    case "RECT": return b > 0 ? a * b : null;
    case "BOX": return a > t1 + t3 && b > t2 + t4 ? a * b - (a - t1 - t3) * (b - t2 - t4) : null;
    case "L": return b > t1 && a > t2 ? a * t1 + (b - t1) * t2 : null;
    default: return null;
  }
}

function setItems(sets: Sets, name: string) {
  const key = name.toUpperCase();
  if (!sets.has(key)) sets.set(key, []);
  return sets.get(key)!;
}

// Resolve nested aliases on demand, after all implicit and explicit sets are known.
// Keep GENERATE ranges compact and never iterate a range larger than the deck.
function visitSet(sets: Sets, name: string, size: number, visit: (id: number) => void) {
  const pending = [name.toUpperCase()];
  const seen = new Set<string>();
  while (pending.length) {
    const key = pending.pop()!;
    if (seen.has(key)) continue;
    seen.add(key);
    const items = sets.get(key);
    if (!items) throw new InpError(`找不到集合 ${key}。`, `Set ${key} is missing.`);
    for (const item of items) {
      if (typeof item === "number") visit(item);
      else if (typeof item === "string") pending.push(item);
      else {
        const [first, last, step] = item;
        if (first > last || (last - first) / step >= size) {
          throw new InpError(`集合 ${key} 的范围无效。`, `Invalid GENERATE range in ${key}.`);
        }
        for (let i = first; i <= last; i += step) visit(i);
      }
    }
  }
}

function readBoundary(fields: string[]) {
  const [target, start, end] = fields;
  const named = boundaryTypes[start?.toUpperCase()];
  if (named) return { target, dofs: named };
  const lo = Number(start), hi = end ? Number(end) : lo;
  const dofs: number[] = [];
  if (Number.isInteger(lo) && Number.isInteger(hi) && lo >= 1 && hi <= 6) {
    for (let i = lo; i <= hi; i++) dofs.push(i);
  }
  return { target, dofs };
}

// B32 nodes are at natural coordinates -1, 0, +1. Evaluate the quadratic
// centerline and its derivative so the swept ends follow the local tangent.
function quadratic(a: Vec3, m: Vec3, b: Vec3, xi: number, derivative = false): Vec3 {
  const out: Vec3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const linear = (b[i] - a[i]) / 2;
    const square = (a[i] + b[i]) / 2 - m[i];
    out[i] = derivative ? linear + 2 * xi * square : m[i] + xi * (linear + xi * square);
  }
  return out;
}

export function parseInp(text: string): InpModel {
  const nodes = new Map<number, Vec3>();
  const elements = new Map<number, ElementRecord>();
  const nsets: Sets = new Map(), elsets: Sets = new Map();
  const derivedSets: { items: SetItem[]; elset: string }[] = [];
  const sections: Section[] = [];
  const boundaries: ReturnType<typeof readBoundary>[] = [];
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const warnings: InpWarning[] = [];
  let up: Vec3 = [0, 0, 1];

  // Each keyword selects a data reader. Only join lines when required fields
  // are still missing, since the generator also uses trailing optional commas.
  let width = 0;
  function reader(header: string): ((fields: string[]) => void) | undefined {
    width = 0;
    const [raw, ...options] = header.slice(1).split(/\s*,\s*/);
    const kw = raw.trim().toUpperCase().replace(/\s+/g, " ");
    const opts: Record<string, string> = {};
    for (const option of options) {
      const [key, value = ""] = option.split(/\s*=\s*/);
      opts[key.toUpperCase()] = value.replace(/^"|"$/g, "");
    }
    const { ELSET: elset = "", NSET: nset = "" } = opts;
    if (["PART", "INSTANCE", "ASSEMBLY", "INCLUDE", "SYSTEM"].includes(kw) ||
        (kw === "NODE" && opts.SYSTEM && opts.SYSTEM.toUpperCase() !== "R")) {
      throw new InpError(`暂不支持 *${kw}。请使用展开后的直角坐标模型。`, `Unsupported *${kw}. Use a flat deck in Cartesian coordinates.`);
    }
    if (kw === "NODE") {
      const items = nset ? setItems(nsets, nset) : null;
      width = 4;
      return fields => {
        const id = label(fields[0]);
        if (nodes.has(id)) throw new InpError(`节点 ${id} 重复。`, `Duplicate node ${id}.`);
        const xyz: Vec3 = [scalar(fields[1] || "0"), scalar(fields[2] || "0"), scalar(fields[3] || "0")];
        nodes.set(id, xyz);
        items?.push(id);
        for (let i = 0; i < 3; i++) {
          min[i] = Math.min(min[i], xyz[i]);
          max[i] = Math.max(max[i], xyz[i]);
        }
      };
    }
    if (kw === "ELEMENT") {
      const type = (opts.TYPE || "").toUpperCase();
      const arity = /^B3[123](?:H|OS|OSH)?$/.test(type) ? (type.startsWith("B32") ? 3 : 2) : nodeCounts[type];
      const items = elset ? setItems(elsets, elset) : null;
      if (!arity) {
        warnings.push({ zh: `未显示单元类型 ${type}。`, en: `Skipped unsupported element type ${type}.` });
        return;
      }
      width = arity + 1;
      return fields => {
        const id = label(fields[0]);
        if (elements.has(id)) throw new InpError(`单元 ${id} 重复。`, `Duplicate element ${id}.`);
        if (fields.length !== arity + 1) throw new InpError(`单元 ${id} 的节点数不符。`, `Invalid node count for ${type} element ${id}.`);
        elements.set(id, { elset, type, ids: fields.slice(1).map(label) });
        items?.push(id);
      };
    }
    if (kw === "NSET" || kw === "ELSET") {
      const items = kw === "NSET" ? setItems(nsets, nset) : setItems(elsets, elset);
      if (kw === "NSET" && elset) derivedSets.push({ items, elset });
      if ("GENERATE" in opts) width = 3;
      return fields => {
        if ("GENERATE" in opts) items.push([label(fields[0]), label(fields[1]), label(fields[2] || "1")]);
        else for (const f of fields) if (f) items.push(/^\d+$/.test(f) ? label(f) : f.toUpperCase());
      };
    }
    if (kw === "BOUNDARY") {
      return fields => { boundaries.push(readBoundary(fields)); };
    }
    if (kw === "DLOAD") {
      width = 6;
      return fields => {
        if (fields[1]?.toUpperCase() !== "GRAV") return;
        const [g, x = 0, y = 0, z = 0] = fields.slice(2, 6).map(scalar);
        const norm = Math.hypot(x, y, z);
        if (norm && g) up = [x, y, z].map(v => -Math.sign(g) * v / norm || 0) as Vec3;
      };
    }
    if (["BEAM SECTION", "BEAM GENERAL SECTION", "SHELL SECTION", "SOLID SECTION", "MASS"].includes(kw)) {
      const beam = kw.startsWith("BEAM");
      const sectionType = beam ? (opts.SECTION || (kw === "BEAM GENERAL SECTION" ? "GENERAL" : "")).toUpperCase() : kw.split(" ")[0];
      const offset = opts.OFFSET?.toUpperCase() || "0";
      const section: Section = {
        sectionType, elset, material: opts.MATERIAL || "", dims: [], n1: null,
        offset: offset === "SPOS" ? 0.5 : offset === "SNEG" ? -0.5 : scalar(offset),
      };
      sections.push(section);
      width = beamDims[sectionType] || 1;
      let row = 0;
      return fields => {
        if (row === 0) {
          section.dims = (beam ? fields : fields.slice(0, 1)).map(scalar);
          width = beam ? 3 : 0;
        } else if (beam && row === 1 && fields.length >= 3) {
          section.n1 = fields.slice(0, 3).map(scalar) as Vec3;
          width = 0;
        }
        row++;
      };
    }
  }

  let read: ReturnType<typeof reader>, pending = "";
  function record(line: string, mayContinue: boolean) {
    if (line.startsWith("*")) {
      if (mayContinue && line.endsWith(",")) pending = line;
      else read = reader(line);
    } else if (read) {
      const fields = line.split(/\s*,\s*/);
      if (!fields.at(-1)) {
        fields.pop();
        if (mayContinue && fields.length < width) { pending = line; return; }
      }
      read(fields.map(f => f.startsWith('"') ? f.slice(1, -1) : f));
    }
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("**")) continue;
    const prefix = pending;
    pending = "";
    // A keyword always starts a new record, even after optional empty fields.
    if (prefix && (line.startsWith("*") || (prefix.startsWith("*") && /^[,\d.+-]/.test(line)))) {
      record(prefix, false);
      record(line, true);
    } else record(prefix + line, true);
  }
  if (pending) record(pending, false);
  if (!nodes.size) throw new InpError("输入文件中没有节点。", "No nodes in the input file.");

  for (const { items, elset } of derivedSets) {
    visitSet(elsets, elset, elements.size, id => {
      const el = elements.get(id);
      if (el) items.push(...el.ids);
    });
  }
  for (const section of sections) {
    if (!elsets.has(section.elset.toUpperCase())) {
      warnings.push({ zh: `找不到截面对应的集合 ${section.elset}。`, en: `Missing section set ${section.elset}.` });
      continue;
    }
    visitSet(elsets, section.elset, elements.size, id => {
      const el = elements.get(id);
      if (el && (el.type === "MASS") === (section.sectionType === "MASS")) el.section = section;
    });
  }

  const groups = new Map<string, InpComponent>();
  const counts = { nodes: nodes.size, elements: 0, masses: 0 };
  let totalMass = 0, missingMass = 0;
  for (const [eid, el] of elements) {
    const { type, section, ids } = el;
    if (type === "MASS") {
      counts.masses++;
      if (section?.dims.length) totalMass += section.dims[0];
      else missingMass++;
      continue;
    }
    const id = el.elset || section?.elset;
    if (!id) throw new InpError(`单元 ${eid} 缺少集合名。`, `Element ${eid} has no ELSET.`);
    const key = id.toUpperCase();
    let part = groups.get(key);
    if (!part) {
      const kind = type.startsWith("B") ? "beam" : type === "T3D2" ? "truss" : type.startsWith("S") ? "shell" : "solid";
      const { material = "", sectionType = "", dims = [], n1 = null, offset = 0 } = section ?? {};
      const area = kind === "truss" ? dims[0] : kind === "beam" ? beamArea(sectionType, dims) : null;
      part = {
        id, kind, elementType: type, material, sectionType, dims, n1, offset,
        area: area && Number.isFinite(area) && area > 0 ? area : null,
        thickness: kind === "shell" && dims[0] > 0 ? dims[0] : null,
        connectivity: [], nodeCount: 0, length: 0,
      };
      groups.set(key, part);
      if ((kind === "beam" || kind === "truss") && (!part.area || sectionType === "GENERAL")) {
        warnings.push(part.area
          ? { zh: `${id} 以等面积圆杆示意。`, en: `${id} uses a schematic equal-area rod.` }
          : { zh: `${id} 截面不明，以细杆示意。`, en: `${id} has an unknown section. A schematic thin rod is shown.` });
      }
      if (kind === "shell" && !part.thickness) {
        warnings.push({ zh: `${id} 缺少厚度，仅显示参考面。`, en: `${id} has no thickness. Showing the reference surface.` });
      }
    } else if (part.elementType !== type || (section ? part.dims !== section.dims : !!part.sectionType)) {
      throw new InpError(`${id} 包含多种单元或截面，无法准确显示。`, `${id} mixes element types or sections and cannot be displayed accurately.`);
    }
    part.connectivity.push(ids);
    counts.elements++;
  }
  if (missingMass) warnings.push({ zh: `${missingMass} 个质量单元未给出质量。`, en: `Missing mass values for ${missingMass} elements.` });
  for (const part of groups.values()) {
    const unique = new Set<number>();
    const line = part.kind === "beam" || part.kind === "truss";
    for (const ids of part.connectivity) {
      let prev: Vec3 | undefined;
      for (const id of ids) {
        unique.add(id);
        const p = nodes.get(id);
        if (!p) throw new InpError(`${part.id} 引用了缺失的节点 ${id}。`, `${part.id} refers to missing node ${id}.`);
        if (line && ids.length === 2 && prev) part.length += Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]);
        prev = p;
      }
      if (line && ids.length === 3) {
        // Integrate arc length over the quadratic element by Gauss quadrature.
        const [a, m, b] = ids.map(id => nodes.get(id)!);
        const speed = (xi: number) => Math.hypot(...quadratic(a, m, b, xi, true));
        const g = Math.sqrt(3 / 5) / 4;
        for (let xi = -0.75; xi < 1; xi += 0.5) {
          part.length += (5 * speed(xi - g) + 8 * speed(xi) + 5 * speed(xi + g)) / 36;
        }
      }
    }
    part.nodeCount = unique.size;
  }

  const restraints = new Map<number, Set<number>>();
  for (const { target, dofs } of boundaries) {
    if (!dofs.length) {
      warnings.push({ zh: `未识别 ${target} 的约束。`, en: `Unrecognized constraint on ${target}.` });
      continue;
    }
    const apply = (id: number) => {
      if (!nodes.has(id)) throw new InpError(`找不到支座节点 ${id}。`, `Missing support node ${id}.`);
      if (!restraints.has(id)) restraints.set(id, new Set());
      for (const dof of dofs) restraints.get(id)!.add(dof);
    };
    if (/^\d+$/.test(target)) apply(label(target));
    else visitSet(nsets, target, nodes.size, apply);
  }
  const supports = Array.from(restraints, ([node, dofs]) => ({ node, dofs: [...dofs].sort() }));
  return { nodes, components: [...groups.values()], supports, counts, totalMass, bounds: { min, max }, up, warnings };
}

/** An indexed surface and unindexed segment pairs, in the deck coordinate system. */
export interface InpGeometryPart {
  positions: Float32Array;
  indices: Uint32Array;
  edges: Float32Array;
  lines: Float32Array;
}

// Allocate the buffers once per elset. Avoid growing JS arrays of millions of numbers.
class SurfaceMesh {
  private readonly xyz: Float32Array;
  private readonly triangles: Uint32Array;
  private readonly segments: Float32Array;
  vertices = 0;
  private index = 0;
  private edgeIndex = 0;

  constructor(vertices: number, triangles: number, edges: number) {
    this.xyz = new Float32Array(vertices * 3);
    this.triangles = new Uint32Array(triangles * 3);
    this.segments = new Float32Array(edges * 6);
  }

  point(p: Vec3, n?: Vec3, d = 0, m?: Vec3, e = 0) {
    const i = this.vertices++ * 3;
    for (let k = 0; k < 3; k++) this.xyz[i + k] = p[k] + (n ? n[k] * d : 0) + (m ? m[k] * e : 0);
  }

  triangle(a: number, b: number, c: number) {
    this.triangles[this.index++] = a;
    this.triangles[this.index++] = b;
    this.triangles[this.index++] = c;
  }

  quad(a: number, b: number, c: number, d: number) {
    this.triangle(a, b, c);
    this.triangle(a, c, d);
  }

  edge(a: number, b: number) {
    for (let i = 0; i < 3; i++) {
      this.segments[this.edgeIndex + i] = this.xyz[a * 3 + i];
      this.segments[this.edgeIndex + i + 3] = this.xyz[b * 3 + i];
    }
    this.edgeIndex += 6;
  }

  finish(lines = new Float32Array()): InpGeometryPart {
    return {
      positions: this.xyz.subarray(0, this.vertices * 3),
      indices: this.triangles.subarray(0, this.index),
      edges: this.segments.subarray(0, this.edgeIndex),
      lines,
    };
  }
}

type UV = [number, number];
type Profile = { points: UV[]; cap: number[]; hole?: boolean; round?: boolean };

function disk(radius: number): UV[] {
  return Array.from({ length: 16 }, (_, i) => {
    const angle = i * Math.PI / 8;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
}

// Both loops run counterclockwise. Join corresponding edges, leaving the bore open.
function ring(outer: UV[], inner: UV[], round = false): Profile {
  const n = outer.length, cap: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    cap.push(i, j, j + n, i, j + n, i + n);
  }
  return { points: outer.concat(inner), cap, hole: true, round };
}

function flangeProfile([l, h, b1, b2, t1, t2, tw]: number[]): Profile {
  const lo = -l, hi = h - l, w = tw / 2, a = b1 / 2, b = b2 / 2;
  // Abaqus also represents tees as I-sections with a vanishing flange.
  const top = hi - t2, base = lo + t1;
  if (b1 === 0 || b2 === 0) {
    const points: UV[] = b1 === 0
      ? [[-w, lo], [w, lo], [w, top], [b, top], [b, hi], [-b, hi], [-b, top], [-w, top]]
      : [[w, hi], [-w, hi], [-w, base], [-a, base], [-a, lo], [a, lo], [a, base], [w, base]];
    return { points, cap: [0,1,2, 0,2,7, 2,3,4, 2,4,5, 2,5,7, 5,6,7] };
  }
  return {
    points: [
      [-a, lo], [a, lo], [a, base], [w, base], [w, top], [b, top],
      [b, hi], [-b, hi], [-b, top], [-w, top], [-w, base], [-a, base],
    ],
    cap: [0,1,3, 1,2,3, 0,3,10, 0,10,11, 3,4,9, 3,9,10, 4,5,6, 4,6,7, 4,7,9, 7,8,9],
  };
}

function beamProfile(c: InpComponent, thin: number, warnings: InpWarning[]): Profile {
  const [a, b, t1, t2, t3, t4] = c.dims;
  const x = a / 2, y = b / 2;
  if (c.area && c.area > 0) {
    switch (c.sectionType) {
      case "I": return flangeProfile(c.dims);
      case "T": {
        if (c.dims.length >= 7) return flangeProfile(c.dims);
        warnings.push({ zh: `${c.id} 按上翼缘 T 形截面示意。`, en: `${c.id} uses a schematic tee with an upper flange.` });
        const [l, h, width, flange, web] = c.dims.length === 5 ? c.dims : [b, b, a, t1, t2];
        return flangeProfile([l, h, 0, width, 0, flange, web]);
      }
      case "L": {
        const left = -t2 / 2, bottom = -t1 / 2;
        return {
          points: [[left, bottom], [left+a, bottom], [left+a, -bottom], [-left, -bottom], [-left, bottom+b], [left, bottom+b]],
          cap: [0,1,2, 0,2,3, 0,3,4, 0,4,5],
        };
      }
      case "RECT": return { points: [[-x,-y], [x,-y], [x,y], [-x,y]], cap: [0,1,2, 0,2,3] };
      case "BOX": return ring(
        [[-x,-y], [x,-y], [x,y], [-x,y]],
        [[-x+t3,-y+t4], [x-t1,-y+t4], [x-t1,y-t2], [-x+t3,y-t2]],
      );
      case "PIPE": if (b < a) return ring(disk(a), disk(a-b), true);
    }
  }
  const points = disk(c.area && c.area > 0 ? Math.sqrt(c.area / Math.PI) : thin);
  const cap: number[] = [];
  for (let i = 2; i < points.length; i++) cap.push(0, i-1, i);
  return { points, cap, round: true };
}

function delta(a: Vec3, b: Vec3): Vec3 {
  return [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
}

function normalTo(a: Vec3, b: Vec3): Vec3 | null {
  const x = a[1]*b[2] - a[2]*b[1], y = a[2]*b[0] - a[0]*b[2], z = a[0]*b[1] - a[1]*b[0];
  const length = Math.hypot(x, y, z);
  return length > 0 ? [x / length, y / length, z / length] : null;
}

function sweep(model: InpModel, c: InpComponent, profile: Profile | null, warnings: InpWarning[]): InpGeometryPart {
  const count = c.connectivity.length;
  const steps = c.connectivity[0].length === 3 ? (profile ? 6 : 2) : 1;
  const segments = count * steps;
  if (!profile) {
    const lines = new Float32Array(segments * 6);
    let k = 0;
    for (const conn of c.connectivity) {
      for (let i = 1; i < conn.length; i++) {
        lines.set(model.nodes.get(conn[i-1])!, k);
        lines.set(model.nodes.get(conn[i])!, k+3);
        k += 6;
      }
    }
    return new SurfaceMesh(0, 0, 0).finish(lines);
  }

  const { points, cap, hole, round } = profile;
  const n = points.length, loop = hole ? n / 2 : n;
  const mesh = new SurfaceMesh(
    n * (segments + count),
    2 * (n * segments + cap.length / 3 * count),
    2 * n * count + (round ? 4 : loop) * segments,
  );
  let skipped = 0, fallback = false;
  for (const conn of c.connectivity) {
    const [a, b, endNode] = conn.map(id => model.nodes.get(id)!);
    const start = mesh.vertices;
    for (let i = 0; i <= steps; i++) {
      const xi = 2 * i / steps - 1;
      const station = endNode ? quadratic(a, b, endNode, xi) : i === 0 ? a : b;
      const t = endNode ? quadratic(a, b, endNode, xi, true) : delta(b, a);
      let n2 = normalTo(t, c.n1 ?? [0, 0, -1]);
      if (!n2) {
        n2 = normalTo(t, [0, 1, 0]) ?? normalTo(t, [1, 0, 0]);
        if (!n2) break;
        if (!round) fallback = true;
      }
      const n1 = normalTo(n2, t)!;
      for (const [x, y] of points) mesh.point(station, n1, x, n2, y);
    }
    if (mesh.vertices - start < n * (steps + 1)) {
      mesh.vertices = start;
      skipped++;
      continue;
    }
    const end = mesh.vertices - n;
    for (let k = 0; k < cap.length; k += 3) {
      mesh.triangle(start + cap[k+2], start + cap[k+1], start + cap[k]);
      mesh.triangle(end + cap[k], end + cap[k+1], end + cap[k+2]);
    }
    for (let i = 0; i < n; i++) {
      const j = (i+1) % loop ? i+1 : i+1-loop;
      mesh.edge(start+i, start+j);
      mesh.edge(end+i, end+j);
      for (let k = start; k < end; k += n) {
        if (i < loop) mesh.quad(k+i, k+j, k+j+n, k+i+n);
        else mesh.quad(k+j, k+i, k+i+n, k+j+n);
        if (i < loop && (!round || i % 4 === 0)) mesh.edge(k+i, k+i+n);
      }
    }
  }
  if (fallback) warnings.push({ zh: `${c.id} 的截面方向与轴线平行，方向仅作示意。`, en: `${c.id} has a section axis parallel to its beam. Orientation is schematic.` });
  if (skipped) warnings.push({ zh: `${c.id} 已略过 ${skipped} 个零长度单元。`, en: `${c.id} skips ${skipped} zero-length elements.` });
  return mesh.finish();
}

// Local corner numbers in outward winding for positive-volume Abaqus elements.
const solidFaces: Record<number, number[][]> = {
  4: [[0,2,1], [0,1,3], [1,2,3], [2,0,3]],
  6: [[0,2,1], [3,4,5], [0,1,4,3], [1,2,5,4], [2,0,3,5]],
  8: [[0,3,2,1], [4,5,6,7], [0,1,5,4], [1,2,6,5], [2,3,7,6], [3,0,4,7]],
};

// One bit per solid face or shell edge. Match by node IDs across elsets, so
// internal faces are culled even at a material boundary. Discard the map before
// allocating triangle buffers.
function exposedSides(model: InpModel): Uint8Array {
  const exposed = new Uint8Array(model.counts.elements);
  const owners = new Map<string, number>();
  let element = 0;
  for (const c of model.components) {
    if (c.kind !== "shell" && c.kind !== "solid") {
      element += c.connectivity.length;
      continue;
    }
    for (const conn of c.connectivity) {
      const faces = c.kind === "solid" ? solidFaces[conn.length] : null;
      for (let i = 0; i < (faces?.length ?? conn.length); i++) {
        let key: string;
        if (faces) key = faces[i].map(j => conn[j]).sort().join(",");
        else {
          const a = conn[i], b = conn[(i + 1) % conn.length];
          key = a < b ? a + "," + b : b + "," + a;
        }
        const other = owners.get(key);
        if (other === undefined) {
          owners.set(key, element * 8 + i);
          exposed[element] |= 1 << i;
        } else {
          exposed[other >>> 3] &= ~(1 << (other & 7));
        }
      }
      element++;
    }
  }
  return exposed;
}

function solids(model: InpModel, c: InpComponent, sides: Uint8Array): InpGeometryPart {
  let size = 0;
  for (const bits of sides) {
    for (let mask = bits; mask; mask &= mask - 1) size++;
  }
  const mesh = new SurfaceMesh(4 * size, 2 * size, 4 * size);
  for (let i = 0; i < sides.length; i++) {
    if (!sides[i]) continue;
    const conn = c.connectivity[i], faces = solidFaces[conn.length];
    for (let j = 0; j < faces.length; j++) {
      if (!(sides[i] & (1 << j))) continue;
      const face = faces[j], first = mesh.vertices;
      for (const corner of face) mesh.point(model.nodes.get(conn[corner])!);
      mesh.triangle(first, first+1, first+2);
      if (face.length === 4) mesh.triangle(first, first+2, first+3);
      for (let k = 0; k < face.length; k++) mesh.edge(first+k, first+(k+1)%face.length);
    }
  }
  return mesh.finish();
}

function shells(model: InpModel, c: InpComponent, sides: Uint8Array, warnings: InpWarning[]): InpGeometryPart {
  const t = c.thickness ?? 0, layers = t ? 2 : 1, n = c.connectivity[0].length;
  const corners = n * sides.length;
  let free = 0, skipped = 0;
  if (t) for (const bits of sides) {
    for (let mask = bits; mask; mask &= mask - 1) free++;
  }
  const mesh = new SurfaceMesh(corners * layers, (n-2) * sides.length * layers + free*2, corners * layers + free*2);
  for (let i = 0; i < sides.length; i++) {
    const p = c.connectivity[i].map(id => model.nodes.get(id)!);
    // Crossing the diagonals gives the area-weighted shell normal for quads.
    const normal = normalTo(delta(p[2], p[0]), delta(p[3] ?? p[0], p[1]));
    if (!normal) { skipped++; continue; }
    const start = mesh.vertices;
    for (let layer = 0; layer < layers; layer++) {
      const distance = (0.5 - layer - c.offset) * t;
      for (const node of p) mesh.point(node, normal, distance);
      const first = start + layer*n;
      for (let j = 2; j < n; j++) {
        if (layer === 0) mesh.triangle(first, first+j-1, first+j);
        else mesh.triangle(first, first+j, first+j-1);
      }
      for (let j = 0; j < n; j++) mesh.edge(first+j, first+(j+1)%n);
    }
    if (t) for (let j = 0; j < n; j++) {
      if (!(sides[i] & (1 << j))) continue;
      const a = start+j, b = start+(j+1)%n;
      mesh.quad(a, a+n, b+n, b);
      mesh.edge(a, a+n);
      mesh.edge(b, b+n);
    }
  }
  if (skipped) warnings.push({ zh: `${c.id} 已略过 ${skipped} 个零面积单元。`, en: `${c.id} skips ${skipped} zero-area elements.` });
  return mesh.finish();
}

/** Parts retain component order, including solids with no exposed faces. */
export function buildInpGeometry(model: InpModel): { parts: InpGeometryPart[]; warnings: InpWarning[] } {
  const warnings: InpWarning[] = [];
  let lines = 0;
  for (const c of model.components) {
    if (c.kind === "beam" || c.kind === "truss") lines += c.connectivity.length;
  }
  const simple = lines > 40_000;
  if (simple) warnings.push({ zh: "杆件超过 4 万个，以轴线示意。", en: "More than 40,000 line elements. Showing centerlines." });
  const thin = Math.hypot(...delta(model.bounds.max, model.bounds.min)) * 0.0005;
  const sides = exposedSides(model);
  let offset = 0;
  const parts = model.components.map(c => {
    const mask = sides.subarray(offset, offset + c.connectivity.length);
    offset += c.connectivity.length;
    if (c.kind === "shell") return shells(model, c, mask, warnings);
    if (c.kind === "solid") return solids(model, c, mask);
    return sweep(model, c, simple ? null : beamProfile(c, thin, warnings), warnings);
  });
  return { parts, warnings };
}
