import { Box3, PerspectiveCamera, Ray, Vector3 } from "three";

export interface LabelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface LabelCandidate {
  id: string;
  anchorX: number;
  anchorY: number;
  distance: number;
  width: number;
  height: number;
  order: number;
  selected: boolean;
  hovered: boolean;
  focused: boolean;
  preview: boolean;
  pending: boolean;
  occluded: boolean;
}

export interface PlacedLabel {
  id: string;
  visible: boolean;
  anchorX: number;
  anchorY: number;
  x: number;
  y: number;
  width: number;
  height: number;
  lineX: number;
  lineY: number;
  displaced: boolean;
  selected: boolean;
  hovered: boolean;
  focused: boolean;
  preview: boolean;
  pending: boolean;
  occluded: boolean;
  zIndex: number;
}

export type ViewPreset = "default" | "elevation" | "plan" | "perspective";

export interface LayoutOptions {
  width: number;
  height: number;
  blockedRects?: LabelRect[];
  /** Soft region (e.g. projected model silhouette) labels prefer to stay outside of. */
  avoidRect?: LabelRect;
  maxVisible?: number;
  gap?: number;
  edgePadding?: number;
}

export interface LayoutResult {
  labels: PlacedLabel[];
  hiddenCount: number;
}

const DEFAULT_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [0, -18],
  [0, -34],
  [26, -18],
  [-26, -18],
  [0, 20],
  [36, 0],
  [-36, 0],
  [28, -38],
  [-28, -38],
  [30, 24],
  [-30, 24],
  [0, -54],
  [54, -22],
  [-54, -22],
  [0, 40],
  [52, 22],
  [-52, 22],
  [68, 0],
  [-68, 0],
  [46, -50],
  [-46, -50],
  [0, -76],
  [82, -32],
  [-82, -32],
];

function isPriority(c: LabelCandidate): boolean {
  return c.hovered || c.selected || c.focused || c.preview;
}

function priorityRank(c: LabelCandidate): number {
  if (c.hovered) return 6;
  if (c.selected) return 5;
  if (c.focused) return 4;
  if (c.preview) return 3;
  if (c.pending) return 2;
  return c.occluded ? 0 : 1;
}

function rectsOverlap(a: LabelRect, b: LabelRect, gap: number): boolean {
  return (
    a.left - gap < b.right &&
    a.right + gap > b.left &&
    a.top - gap < b.bottom &&
    a.bottom + gap > b.top
  );
}

function overlapArea(a: LabelRect, b: LabelRect, gap: number): number {
  const x = Math.min(a.right + gap, b.right) - Math.max(a.left - gap, b.left);
  const y = Math.min(a.bottom + gap, b.bottom) - Math.max(a.top - gap, b.top);
  return x > 0 && y > 0 ? x * y : 0;
}

function insideBounds(rect: LabelRect, width: number, height: number, pad: number): boolean {
  return (
    rect.left >= pad &&
    rect.right <= width - pad &&
    rect.top >= pad &&
    rect.bottom <= height - pad
  );
}

function makeRect(cx: number, cy: number, w: number, h: number): LabelRect {
  return {
    left: cx - w / 2,
    top: cy - h / 2,
    right: cx + w / 2,
    bottom: cy + h / 2,
  };
}

function clampCenter(
  cx: number,
  cy: number,
  w: number,
  h: number,
  width: number,
  height: number,
  pad: number,
): [number, number] {
  const minX = Math.min(width / 2, pad + w / 2);
  const maxX = Math.max(width / 2, width - pad - w / 2);
  const minY = Math.min(height / 2, pad + h / 2);
  const maxY = Math.max(height / 2, height - pad - h / 2);
  return [Math.max(minX, Math.min(maxX, cx)), Math.max(minY, Math.min(maxY, cy))];
}

function nearestPointOnRect(ax: number, ay: number, rect: LabelRect): [number, number] {
  return [
    Math.max(rect.left, Math.min(rect.right, ax)),
    Math.max(rect.top, Math.min(rect.bottom, ay)),
  ];
}

export function estimateLabelSize(
  id: string,
  emphasized: boolean,
  hasMarkerDot: boolean,
): { width: number; height: number } {
  const text = id.length > 14 ? id.slice(0, 14) : id;
  const charWidth = emphasized ? 7.8 : 7.1;
  const paddingX = emphasized ? 21 : 18;
  const dotExtra = hasMarkerDot ? 11 : 0;
  return {
    width: Math.max(emphasized ? 34 : 28, Math.ceil([...text].reduce((w, ch) => w + (ch.charCodeAt(0) > 127 ? 13 : charWidth), 0) + paddingX + dotExtra)),
    height: emphasized ? 24 : 21,
  };
}

export function layoutSceneLabels(
  candidates: LabelCandidate[],
  options: LayoutOptions,
): LayoutResult {
  const { width, height, blockedRects = [], avoidRect, gap = 5, edgePadding = 8 } = options;
  if (width <= 0 || height <= 0 || candidates.length === 0) {
    return { labels: [], hiddenCount: candidates.length };
  }

  const maxVisible =
    options.maxVisible ?? Math.max(12, Math.min(32, Math.floor((width * height) / 13500)));

  const sorted = [...candidates].sort((a, b) => {
    const rankDiff = priorityRank(b) - priorityRank(a);
    if (rankDiff !== 0) return rankDiff;
    const distDiff = a.distance - b.distance;
    if (Math.abs(distDiff) > 0.05) return distDiff;
    return a.order - b.order;
  });

  const placedRects: LabelRect[] = [];
  const results = new Map<string, PlacedLabel>();
  let visibleCount = 0;
  let hiddenCount = 0;

  for (const c of sorted) {
    const important = isPriority(c);
    const inViewport =
      c.anchorX >= -18 &&
      c.anchorX <= width + 18 &&
      c.anchorY >= -18 &&
      c.anchorY <= height + 18;

    const shouldSkip =
      !inViewport ||
      (!important && visibleCount >= maxVisible) ||
      (!important && c.occluded && candidates.length > 16);

    if (shouldSkip) {
      hiddenCount += 1;
      results.set(c.id, {
        id: c.id,
        visible: false,
        anchorX: c.anchorX,
        anchorY: c.anchorY,
        x: c.anchorX,
        y: c.anchorY,
        width: c.width,
        height: c.height,
        lineX: c.anchorX,
        lineY: c.anchorY,
        displaced: false,
        selected: c.selected,
        hovered: c.hovered,
        focused: c.focused,
        preview: c.preview,
        pending: c.pending,
        occluded: c.occluded,
        zIndex: 1,
      });
      continue;
    }

    let chosenCx = c.anchorX;
    let chosenCy = c.anchorY - 18;
    let chosenRect: LabelRect | null = null;
    let bestFallback: { cx: number; cy: number; rect: LabelRect; penalty: number } | null = null;

    // Slight horizontal nudge hint for components near the screen edges.
    const preferRight = c.anchorX < width * 0.25;
    const preferLeft = c.anchorX > width * 0.75;
    // Build candidate offsets; when avoiding the model silhouette, add vertical
    // escape offsets right above/below avoidRect so slender bridges stay clear.
    let offsets: ReadonlyArray<readonly [number, number]> = DEFAULT_OFFSETS;
    if (avoidRect) {
      const aboveOffsetY = Math.min(-24, Math.round(avoidRect.top - c.anchorY - gap - c.height / 2 - 4));
      const belowOffsetY = Math.max(24, Math.round(avoidRect.bottom - c.anchorY + gap + c.height / 2 + 4));
      const escapes: Array<readonly [number, number]> = [
        [0, aboveOffsetY],
        [0, belowOffsetY],
        [28, aboveOffsetY],
        [-28, aboveOffsetY],
        [28, belowOffsetY],
        [-28, belowOffsetY],
      ];
      offsets = [...escapes, ...DEFAULT_OFFSETS];
    }
    if (preferRight || preferLeft) {
      offsets = [...offsets].sort((a, b) => {
        const scoreA = (preferRight ? a[0] : -a[0]) * 0.15 - Math.hypot(a[0], a[1]) * (avoidRect ? 0.2 : 1);
        const scoreB = (preferRight ? b[0] : -b[0]) * 0.15 - Math.hypot(b[0], b[1]) * (avoidRect ? 0.2 : 1);
        return scoreB - scoreA;
      });
    }

    for (let i = 0; i < offsets.length; i++) {
      const [ox, oy] = offsets[i];
      const [cx, cy] = important
        ? clampCenter(c.anchorX + ox, c.anchorY + oy, c.width, c.height, width, height, edgePadding)
        : [c.anchorX + ox, c.anchorY + oy];
      const rect = makeRect(cx, cy, c.width, c.height);

      if (!insideBounds(rect, width, height, edgePadding)) continue;

      let blocked = false;
      let penalty = i * 2 + (c.occluded ? 20 : 0);

      for (const b of blockedRects) {
        if (rectsOverlap(rect, b, 2)) {
          blocked = true;
          penalty += overlapArea(rect, b, 2) * 3;
        }
      }
      if (avoidRect && rectsOverlap(rect, avoidRect, gap)) {
        blocked = true;
        penalty += overlapArea(rect, avoidRect, gap) * 1.5;
      }
      for (const p of placedRects) {
        if (rectsOverlap(rect, p, gap)) {
          blocked = true;
          penalty += overlapArea(rect, p, gap);
        }
      }

      if (!blocked) {
        chosenCx = cx;
        chosenCy = cy;
        chosenRect = rect;
        break;
      }

      if (important && (!bestFallback || penalty < bestFallback.penalty)) {
        bestFallback = { cx, cy, rect, penalty };
      }
    }

    if (!chosenRect && important) {
      if (bestFallback) {
        chosenCx = bestFallback.cx;
        chosenCy = bestFallback.cy;
        chosenRect = bestFallback.rect;
      } else {
        const [cx, cy] = clampCenter(
          c.anchorX,
          c.anchorY - 18,
          c.width,
          c.height,
          width,
          height,
          edgePadding,
        );
        chosenCx = cx;
        chosenCy = cy;
        chosenRect = makeRect(cx, cy, c.width, c.height);
      }
    }

    if (!chosenRect) {
      hiddenCount += 1;
      results.set(c.id, {
        id: c.id,
        visible: false,
        anchorX: c.anchorX,
        anchorY: c.anchorY,
        x: c.anchorX,
        y: c.anchorY,
        width: c.width,
        height: c.height,
        lineX: c.anchorX,
        lineY: c.anchorY,
        displaced: false,
        selected: c.selected,
        hovered: c.hovered,
        focused: c.focused,
        preview: c.preview,
        pending: c.pending,
        occluded: c.occluded,
        zIndex: 1,
      });
      continue;
    }

    placedRects.push(chosenRect);
    visibleCount += 1;
    const [lineX, lineY] = nearestPointOnRect(c.anchorX, c.anchorY, chosenRect);
    const displaced = Math.hypot(lineX - c.anchorX, lineY - c.anchorY) > 6;
    const zIndex = c.hovered
      ? 40
      : c.selected
        ? 35
        : c.focused
          ? 30
          : c.preview
            ? 25
            : c.pending
              ? 22
              : c.occluded
                ? 8
                : 15;

    results.set(c.id, {
      id: c.id,
      visible: true,
      anchorX: c.anchorX,
      anchorY: c.anchorY,
      x: chosenCx,
      y: chosenCy,
      width: c.width,
      height: c.height,
      lineX,
      lineY,
      displaced,
      selected: c.selected,
      hovered: c.hovered,
      focused: c.focused,
      preview: c.preview,
      pending: c.pending,
      occluded: c.occluded,
      zIndex,
    });
  }

  return {
    labels: candidates.map((c) => results.get(c.id)!),
    hiddenCount,
  };
}

export interface OccluderBox {
  id: string;
  box: Box3;
}

/**
 * Checks whether the sightline from cameraPos to targetPos passes through
 * another component's bounding box before reaching the target.
 */
export function isAnchorOccluded(
  targetId: string,
  targetPos: Vector3,
  cameraPos: Vector3,
  occluders: OccluderBox[],
  scratchRay: Ray,
  scratchDir: Vector3,
  scratchHit: Vector3,
): boolean {
  scratchDir.subVectors(targetPos, cameraPos);
  const dist = scratchDir.length();
  if (dist < 1e-4) return false;
  scratchDir.divideScalar(dist);
  scratchRay.set(cameraPos, scratchDir);
  const maxT = dist - Math.max(0.08, dist * 0.015);

  for (let i = 0; i < occluders.length; i++) {
    const occ = occluders[i];
    if (occ.id === targetId) continue;
    const hit = scratchRay.intersectBox(occ.box, scratchHit);
    if (!hit) continue;
    const t = hit.distanceTo(cameraPos);
    if (t > 0.02 && t < maxT) {
      return true;
    }
  }
  return false;
}

export function shrinkBoxForOcclusion(source: Box3, factor = 0.08): Box3 {
  const size = source.getSize(new Vector3());
  const out = source.clone();
  out.min.x += size.x * factor;
  out.max.x -= size.x * factor;
  out.min.y += size.y * factor;
  out.max.y -= size.y * factor;
  out.min.z += size.z * factor;
  out.max.z -= size.z * factor;
  return out;
}

/**
 * Choose a clear camera direction based on model aspect ratio and view preset.
 * Elongated bridges default to a slightly elevated side elevation so the span
 * reads horizontally across the viewport.
 */
export function getPresetViewDirection(bounds: Box3, preset: ViewPreset): Vector3 {
  const size = bounds.getSize(new Vector3());
  const alongZ = size.z > size.x * 1.5;
  const horizSpan = Math.max(size.x, size.z, 0.1);
  const horizDepth = Math.max(Math.min(size.x, size.z), 0.1);
  const vert = Math.max(size.y, 0.1);
  const aspect = horizSpan / Math.max(horizDepth, vert);

  const orient = (longBias: number, elev: number, side: number) =>
    alongZ ? new Vector3(side, elev, longBias) : new Vector3(longBias, elev, side);

  if (preset === "elevation") return orient(0, 0.04, 1);
  if (preset === "plan") return alongZ ? new Vector3(0.02, 1, 0) : new Vector3(0, 1, 0.02);
  if (preset === "perspective") return orient(0.68, 0.42, 1);

  // Smart default: elongated bridges get a gentle side-elevation view.
  if (aspect >= 4.0) return orient(0.08, 0.22, 1);
  if (aspect >= 2.8) return orient(0.32, 0.3, 1);
  return orient(0.8, 0.48, 1.2);
}

/**
 * Aspect-aware bounding-box fit so elongated or off-origin models fill the
 * viewport cleanly without clipping or drifting away from the camera frustum.
 */
export function fitPerspectiveCameraToBounds(
  camera: PerspectiveCamera,
  bounds: Box3,
  direction: Vector3,
  padding = 1.12,
): { position: Vector3; target: Vector3; distance: number; radius: number } {
  const center = bounds.getCenter(new Vector3());
  const size = bounds.getSize(new Vector3());
  const radius = Math.max(size.length() / 2, 0.5);
  const dir = direction.clone();
  if (dir.lengthSq() < 1e-6) dir.set(1, 0.65, 1.1);
  dir.normalize();

  const worldUp = new Vector3(0, 1, 0);
  if (Math.abs(dir.dot(worldUp)) > 0.99) worldUp.set(0, 0, 1);
  const right = new Vector3().crossVectors(worldUp, dir).normalize();
  const up = new Vector3().crossVectors(dir, right).normalize();

  const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0.05 ? camera.aspect : 16 / 9;
  const vFov = (camera.fov * Math.PI) / 180;
  const tanV = Math.tan(vFov / 2);
  const tanH = tanV * aspect;

  let required = 0.5;
  const corners = [
    new Vector3(bounds.min.x, bounds.min.y, bounds.min.z),
    new Vector3(bounds.min.x, bounds.min.y, bounds.max.z),
    new Vector3(bounds.min.x, bounds.max.y, bounds.min.z),
    new Vector3(bounds.min.x, bounds.max.y, bounds.max.z),
    new Vector3(bounds.max.x, bounds.min.y, bounds.min.z),
    new Vector3(bounds.max.x, bounds.min.y, bounds.max.z),
    new Vector3(bounds.max.x, bounds.max.y, bounds.min.z),
    new Vector3(bounds.max.x, bounds.max.y, bounds.max.z),
  ];
  const rel = new Vector3();
  for (const corner of corners) {
    rel.subVectors(corner, center);
    const px = Math.abs(rel.dot(right));
    const py = Math.abs(rel.dot(up));
    const pz = rel.dot(dir);
    required = Math.max(required, pz + px / tanH, pz + py / tanV);
  }

  const distance = Math.max(required * padding, 1.5);
  const position = center.clone().addScaledVector(dir, distance);
  return { position, target: center, distance, radius };
}
