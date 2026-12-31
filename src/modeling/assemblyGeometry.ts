import { validSection, type ModelComponent, type Parameters } from "./engine";

type Point = [number, number, number];
type Member = { a: Point; b: Point; radius: number };

// One coordinate convention for the WebGL view and metre-scale GLB export.
export function centre(component: ModelComponent, p: Parameters): Point {
  const y = component.y ?? (
    component.kind === "deck" ? 21 :
    component.kind === "bearing" ? 19.25 :
    component.kind === "girder" ? 19.5 - p.height / 2 :
    component.kind === "arch" ? 1 + p.height / 2 :
    component.kind === "truss" ? 20 + p.height / 2 : p.height / 2
  );
  return [component.x + p.offsetX / 1000, y, component.z + p.offsetZ / 1000];
}

// Rotate local X onto the member axis, keeping the web vertical for horizontal beams.
export function memberRotation(axis: ModelComponent["memberAxis"]): [number, number, number, "YZX"] {
  if (!axis) return [0, 0, 0, "YZX"];
  return [0, -Math.atan2(axis[2], axis[0]), Math.atan2(axis[1], Math.hypot(axis[0], axis[2])), "YZX"];
}

export function worldBox(component: ModelComponent, size: Point, local: Point = [0, 0, 0]): { lo: Point; hi: Point } {
  const origin = centre(component, component.parameters);
  const [, yaw, pitch] = memberRotation(component.memberAxis);
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const rows = [[cy * cp, -cy * sp, sy], [sp, cp, 0], [-sy * cp, sy * sp, cy]];
  const mid = rows.map((row, i) => origin[i] + row.reduce((sum, v, j) => sum + v * local[j], 0));
  const half = rows.map(row => row.reduce((sum, v, j) => sum + Math.abs(v) * size[j] / 2, 0));
  return { lo: mid.map((x, i) => x - half[i]) as Point, hi: mid.map((x, i) => x + half[i]) as Point };
}

// Local endpoints relative to the assembly centre. Arches and trusses are simplified.
// A cable follows its path (or a symmetric sag parabola without one); a hanger is
// one vertical bar over the full height. Both use width as the diameter.
export function members(kind: ModelComponent["kind"], p: Parameters, path?: ModelComponent["path"], axis?: ModelComponent["memberAxis"]): Member[] {
  if (axis) return []; // one straight member; render its cross-section or outline
  const { length, height, width } = p;
  const radius = width / 2;
  if (kind === "cable") {
    const points: Point[] = path && path.length >= 2
      ? path.map(([u, v]) => [u * length, v * height, 0])
      : Array.from({ length: 25 }, (_, i) => {
        const u = i / 24 - 0.5;
        return [u * length, (4 * u * u - 0.5) * height, 0];
      });
    return points.slice(1).map((b, i) => ({ a: points[i], b, radius }));
  }
  if (kind === "hanger") return [{ a: [0, -height / 2, 0], b: [0, height / 2, 0], radius }];
  if (kind === "arch") {
    const point = (i: number): Point => {
      const t = i / 24 - 0.5;
      return [length * t, height * (0.5 - 4 * t * t), 0];
    };
    return Array.from({ length: 24 }, (_, i) => ({ a: point(i), b: point(i + 1), radius }));
  }
  if (kind === "truss") {
    const point = (i: number): Point => [(i / 10 - 0.5) * length, (i % 2 - 0.5) * height, 0];
    const bars: Member[] = [-height / 2, height / 2].map(y => ({ a: [-length / 2, y, 0], b: [length / 2, y, 0], radius }));
    for (let i = 0; i < 10; i++) bars.push({ a: point(i), b: point(i + 1), radius: width * 0.3 });
    return bars;
  }
  return [];
}

export type SectionPiece = { size: Point; position: Point; role: "top" | "bottom" | "web" | "core" };

// Non-overlapping local boxes (X length, Y height, Z width) around the bounding-box
// centre. Returns [] without a section or when the section does not fit.
export function sectionPieces(component: ModelComponent, p: Parameters): SectionPiece[] {
  const sec = component.section;
  if (!sec || !validSection(component.kind, sec, p)) return [];
  const { length: L, height: H, width: W } = p;
  if (sec.type === "bearing") {
    const t = sec.plate;
    return [
      { role: "top", size: [L, t, W], position: [0, H / 2 - t / 2, 0] },
      { role: "core", size: [L * 0.85, H - 2 * t, W * 0.85], position: [0, 0, 0] },
      { role: "bottom", size: [L, t, W], position: [0, -H / 2 + t / 2, 0] },
    ];
  }
  const top = sec.top, bottom = sec.type === "t" ? 0 : sec.bottom!;
  const webHeight = H - top - bottom;
  const webY = (bottom - top) / 2;
  const pieces: SectionPiece[] = [{ role: "top", size: [L, top, W], position: [0, H / 2 - top / 2, 0] }];
  if (sec.type === "box") {
    for (const side of [-1, 1]) pieces.push({ role: "web", size: [L, webHeight, sec.web], position: [0, webY, side * (W / 2 - sec.web / 2)] });
  } else {
    pieces.push({ role: "web", size: [L, webHeight, sec.web], position: [0, webY, 0] });
  }
  if (bottom > 0) pieces.push({ role: "bottom", size: [L, bottom, W], position: [0, -H / 2 + bottom / 2, 0] });
  return pieces;
}
