import { centre, memberRotation, sectionPieces, worldBox } from "./assemblyGeometry";
import type { ModelComponent } from "./engine";

// Geometric hint only: how far the nearest girder/deck underside sits above a
// bearing and the nearest pier/abutment top sits below it. Nothing here infers
// a boundary condition or a load path.
export type Contact = { id: string; gap: number };

type Box = { lo: [number, number, number]; hi: [number, number, number] };
type Pt2 = [number, number];
type Piece = { size: [number, number, number]; position: [number, number, number] };
const EPS = 1e-9;
const TIE = 1e-6;

function componentPieces(component: ModelComponent): Piece[] {
  const p = component.parameters;
  const pieces = sectionPieces(component, p);
  return pieces.length ? pieces : [{ size: [p.length, p.height, p.width], position: [0, 0, 0] }];
}

// World boxes for the section pieces, or the bounding box without a section.
function boxes(component: ModelComponent): Box[] {
  return componentPieces(component).map(({ size, position }) => worldBox(component, size, position));
}

// Plan (X–Z) overlap area; touching edges give zero.
function planOverlap(a: Box, b: Box): number {
  const dx = Math.min(a.hi[0], b.hi[0]) - Math.max(a.lo[0], b.lo[0]);
  const dz = Math.min(a.hi[2], b.hi[2]) - Math.max(a.lo[2], b.lo[2]);
  return dx > EPS && dz > EPS ? dx * dz : 0;
}

// Clip a 2D polygon against an axis-aligned rectangle [x0, x1] x [z0, z1] (Sutherland–Hodgman).
function clipRect(poly: Pt2[], x0: number, x1: number, z0: number, z1: number): Pt2[] {
  const clip = (pts: Pt2[], inside: (p: Pt2) => boolean, intersect: (a: Pt2, b: Pt2) => Pt2): Pt2[] => {
    const out: Pt2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const ia = inside(a), ib = inside(b);
      if (ia && ib) out.push(b);
      else if (ia && !ib) out.push(intersect(a, b));
      else if (!ia && ib) { out.push(intersect(a, b)); out.push(b); }
    }
    return out;
  };
  let out = poly;
  out = clip(out, p => p[0] >= x0, (a, b) => { const t = (x0 - a[0]) / (b[0] - a[0]); return [x0, a[1] + t * (b[1] - a[1])]; });
  out = clip(out, p => p[0] <= x1, (a, b) => { const t = (x1 - a[0]) / (b[0] - a[0]); return [x1, a[1] + t * (b[1] - a[1])]; });
  out = clip(out, p => p[1] >= z0, (a, b) => { const t = (z0 - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), z0]; });
  out = clip(out, p => p[1] <= z1, (a, b) => { const t = (z1 - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), z1]; });
  return out;
}

function polyArea(pts: Pt2[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) / 2;
}

// For a sloped non-vertical member, evaluate the exact underside/topside Y over the
// plan overlap between the piece's face and the bearing's horizontal face, rather than
// using the member's axis-aligned bounding box (whose low corner can sit far below a
// bearing at the high end of a sloped span).
function slopedFaceRange(
  component: ModelComponent,
  piece: Piece,
  face: Box,
  side: "bottom" | "top",
): { loY: number; hiY: number } | null {
  const [, yaw, pitch] = memberRotation(component.memberAxis);
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  if (cp <= EPS) return null;
  const origin = centre(component, component.parameters);
  const u: [number, number, number] = [cy * cp, sp, -sy * cp];
  const v: [number, number, number] = [-cy * sp, cp, sy * sp];
  const w: [number, number, number] = [sy, 0, cy];
  const { size, position: lp } = piece;
  const mid: [number, number, number] = [
    origin[0] + u[0] * lp[0] + v[0] * lp[1] + w[0] * lp[2],
    origin[1] + u[1] * lp[0] + v[1] * lp[1] + w[1] * lp[2],
    origin[2] + u[2] * lp[0] + v[2] * lp[1] + w[2] * lp[2],
  ];
  const hx = size[0] / 2, hy = size[1] / 2, hz = size[2] / 2;
  const t = side === "bottom" ? -hy : hy;
  const fc: [number, number, number] = [mid[0] + t * v[0], mid[1] + t * v[1], mid[2] + t * v[2]];
  const corners: Pt2[] = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([s, r]) => [
    fc[0] + s * u[0] + r * w[0],
    fc[2] + s * u[2] + r * w[2],
  ]);
  const clipped = clipRect(corners, face.lo[0], face.hi[0], face.lo[2], face.hi[2]);
  if (clipped.length < 3 || polyArea(clipped) <= EPS) return null;
  const ys = clipped.map(([x, z]) => fc[1] - (v[0] * (x - fc[0]) + v[2] * (z - fc[2])) / v[1]);
  const thicknessY = size[1] / cp;
  const loY = Math.min(...ys);
  const hiY = side === "bottom" ? Math.max(...ys) + thicknessY : Math.max(...ys);
  return { loY: side === "bottom" ? loY : loY - thicknessY, hiY };
}

const round = (x: number) => Math.round(x * 1e6) / 1e6 + 0;

function nearest(list: Contact[]): Contact[] {
  if (!list.length) return [];
  const best = Math.min(...list.map(c => Math.abs(c.gap)));
  return list.filter(c => Math.abs(c.gap) - best <= TIE).sort((a, b) => a.id.localeCompare(b.id));
}

export function bearingContacts(
  components: ModelComponent[],
  bearing: ModelComponent,
): { above: Contact[]; below: Contact[] } {
  if (bearing.kind !== "bearing" || bearing.y === undefined) return { above: [], below: [] };
  const own = boxes(bearing);
  const top = Math.max(...own.map(b => b.hi[1]));
  const bottom = Math.min(...own.map(b => b.lo[1]));
  // Contact faces: the plate (or outline) carrying the top/bottom surface.
  const topFaces = own.filter(b => b.hi[1] >= top - EPS);
  const bottomFaces = own.filter(b => b.lo[1] <= bottom + EPS);

  const above: Contact[] = [];
  const below: Contact[] = [];
  for (const other of components) {
    if (other.id === bearing.id) continue;
    const isAbove = other.kind === "girder" || other.kind === "deck";
    const isBelow = other.kind === "pier" || other.kind === "abutment";
    if (!isAbove && !isBelow) continue;
    const sloped = !!other.memberAxis && Math.abs(other.memberAxis[1]) > EPS && Math.hypot(other.memberAxis[0], other.memberAxis[2]) > EPS;
    const pieces = componentPieces(other);
    const faces = isAbove ? topFaces : bottomFaces;
    const hits: { loY: number; hiY: number }[] = [];
    for (const piece of pieces) {
      if (sloped) {
        for (const f of faces) {
          const r = slopedFaceRange(other, piece, f, isAbove ? "bottom" : "top");
          if (r) hits.push(r);
        }
      } else {
        const b = worldBox(other, piece.size, piece.position);
        if (faces.some(f => planOverlap(f, b) > 0)) hits.push({ loY: b.lo[1], hiY: b.hi[1] });
      }
    }
    if (isAbove) {
      if (!hits.length || Math.max(...hits.map(h => h.hiY)) <= top + EPS) continue;
      above.push({ id: other.id, gap: round(Math.min(...hits.map(h => h.loY)) - top) });
    } else {
      if (!hits.length || Math.min(...hits.map(h => h.loY)) >= bottom - EPS) continue;
      below.push({ id: other.id, gap: round(bottom - Math.max(...hits.map(h => h.hiY))) });
    }
  }
  return { above: nearest(above), below: nearest(below) };
}
