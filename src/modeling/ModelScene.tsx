import { centre, memberRotation, members, sectionPieces } from "./assemblyGeometry";
import { useLanguage } from "../design/Language";
import { useTheme } from "../design/Theme";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Box3, Group, Matrix4, PerspectiveCamera, Quaternion, Ray, Vector3 } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { StateCard, ViewBoundary } from "../phase1/shared";
import type { ModelComponent, ModelSession, Parameters } from "./engine";
import type { PartTone } from "./partStatus";
import {
  estimateLabelSize,
  fitPerspectiveCameraToBounds,
  getPresetViewDirection,
  isAnchorOccluded,
  layoutSceneLabels,
  shrinkBoxForOcclusion,
  type LabelCandidate,
  type LabelRect,
  type OccluderBox,
  type ViewPreset,
} from "./sceneLabels";
import "./modelScene.css";

export type ModelFocusRequest = { componentId: string; token: number };

const MODEL_SCALE = 0.2;
const noRaycast = () => null;
const MIN_PICK_RADIUS = 0.045;
const MIN_OUTLINE_RADIUS = 0.008;
const MIN_GHOST_RADIUS = 0.007;

const GROUP_LABEL_THRESHOLD = 20;
const TARGETED_PENDING_LIMIT = 6;
const COLORED_PENDING_LIMIT = 12;
const GROUP_MAX_VISIBLE = 14;

// Status colours ([light canvas, dark canvas]): red = the checks found a problem with the part,
// amber = an open question names it. Selection is yellow/gold to match the workbench accent.
const TONES: Record<PartTone, { fill: [string, string]; outline: [string, string]; emissive: string }> = {
  problem: { fill: ["#d14343", "#ee6262"], outline: ["#9f1f1f", "#ff6f6f"], emissive: "#5c1010" },
  question: { fill: ["#d99a2b", "#efb44a"], outline: ["#9a6408", "#ffd88a"], emissive: "#59472b" },
};

// Low-saturation member colours by structural kind, leaving yellow for selection,
// red for problems, and amber for open questions.
const KIND_ORDER: ReadonlyArray<ModelComponent["kind"]> = [
  "arch",
  "truss",
  "cable",
  "hanger",
  "girder",
  "deck",
  "pier",
  "abutment",
  "bearing",
];

const KIND_COLORS: Record<ModelComponent["kind"], { light: string; dark: string; label: string }> = {
  arch:     { light: "#436f94", dark: "#6c9bc2", label: "拱肋" },
  truss:    { light: "#3f7871", dark: "#6ca39c", label: "桁架" },
  cable:    { light: "#3c7a8a", dark: "#7cb5c2", label: "缆索" },
  hanger:   { light: "#4c7559", dark: "#82a88e", label: "吊杆" },
  girder:   { light: "#5f6d7f", dark: "#8c98a8", label: "梁" },
  deck:     { light: "#85827b", dark: "#9e9c96", label: "桥面" },
  pier:     { light: "#7d6e65", dark: "#9a8b82", label: "桥墩" },
  abutment: { light: "#665a53", dark: "#80736c", label: "桥台" },
  bearing:  { light: "#7d546e", dark: "#a37b94", label: "支座" },
};

function kindColor(kind: ModelComponent["kind"], dark: boolean) {
  const entry = KIND_COLORS[kind];
  return dark ? entry.dark : entry.light;
}

/** Collapse indexed member IDs (e.g. "M2-13" -> "M2", "S5-3" -> "S5") for dense views. */
function getLabelGroupKey(id: string): string {
  const m = /^([A-Za-z]+[0-9]*)[-_]\d+$/.exec(id);
  return m ? m[1] : id;
}

type LabelEntry = {
  key: string;
  displayText: string;
  baseText: string;
  count?: number;
  selectId: string;
  memberIds: string[];
  isGroup: boolean;
  title: string;
  selected: boolean;
  hovered: boolean;
  focused: boolean;
  preview: boolean;
  pendingStyled: boolean;
  pendingDot: boolean;
  /** Red rather than amber: the part (or a group member) has a problem. */
  problem: boolean;
};

type SceneBoundsInfo = {
  center: [number, number, number];
  minY: number;
  sizeXZ: number;
};

function expandBoundsWithoutHelpers(target: Box3, root: Group): Box3 {
  root.updateWorldMatrix(true, true);
  const childBox = new Box3();
  root.traverse((obj) => {
    if (obj.userData?.pickHelper) return;
    if ("isMesh" in obj && obj.isMesh && "geometry" in obj) {
      const mesh = obj as {
        geometry: { boundingBox: Box3 | null; computeBoundingBox: () => void };
        matrixWorld: Matrix4;
      };
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) {
        childBox.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
        if (!childBox.isEmpty()) target.union(childBox);
      }
    }
  });
  return target;
}

function computeSceneBoundsInfo(
  componentGroups: Map<string, Group>,
): { bounds: Box3; info: SceneBoundsInfo } | null {
  const bounds = new Box3();
  componentGroups.forEach((group) => {
    expandBoundsWithoutHelpers(bounds, group);
  });
  if (bounds.isEmpty()) return null;
  const center = bounds.getCenter(new Vector3());
  const size = bounds.getSize(new Vector3());
  return {
    bounds,
    info: {
      center: [center.x, center.y, center.z],
      minY: bounds.min.y,
      sizeXZ: Math.max(size.x, size.z),
    },
  };
}

function getLabelAnchor(component: ModelComponent, box: Box3): Vector3 {
  const center = box.getCenter(new Vector3());
  if (component.kind === "pier" || component.kind === "abutment") {
    const sizeY = box.max.y - box.min.y;
    return new Vector3(center.x, box.min.y + sizeY * 0.45, center.z);
  }
  if (component.kind === "bearing") {
    return center;
  }
  return new Vector3(center.x, box.max.y, center.z);
}

function ModelControls({
  reset,
  zoom,
  rotation,
  viewPreset,
  presetToken,
  focus,
  session,
  componentGroups,
  autoFit,
  showIds,
  boundsKey,
  onBoundsChange,
}: {
  reset: number;
  zoom: number;
  rotation: number;
  viewPreset: ViewPreset;
  presetToken: number;
  focus?: ModelFocusRequest;
  session: ModelSession;
  componentGroups: React.RefObject<Map<string, Group>>;
  autoFit?: boolean;
  showIds?: boolean;
  boundsKey: string;
  onBoundsChange: (info: SceneBoundsInfo | null) => void;
}) {
  const { camera, gl, invalidate, size } = useThree();
  const controls = useMemo(
    () => new OrbitControls(camera, gl.domElement),
    [camera, gl],
  );
  const handledFocus = useRef<ModelFocusRequest | null>(null);
  // Fit once per viewport, assembly stage, reset, or preset click. Selection and preview preserve orbit/zoom.
  const fitKey = autoFit
    ? JSON.stringify([session.bridgeId, session.stage, reset, viewPreset, presetToken, size.width, size.height])
    : JSON.stringify([session.bridgeId, reset, viewPreset, presetToken]);
  const fittedRef = useRef("");

  useEffect(() => {
    controls.enableDamping = true;
    controls.minDistance = 0.25;
    const change = () => invalidate();
    controls.addEventListener("change", change);
    return () => {
      controls.removeEventListener("change", change);
      controls.dispose();
    };
  }, [controls, invalidate]);

  useEffect(() => {
    if (!autoFit) {
      onBoundsChange(null);
      return;
    }
    const measured = computeSceneBoundsInfo(componentGroups.current);
    onBoundsChange(measured?.info ?? null);
  }, [autoFit, boundsKey, componentGroups, onBoundsChange]);

  useEffect(() => {
    if (fittedRef.current === fitKey) return;

    const shouldFitBounds = autoFit || presetToken > 0 || reset > 0;
    if (shouldFitBounds && camera instanceof PerspectiveCamera && componentGroups.current.size) {
      const measured = computeSceneBoundsInfo(componentGroups.current);
      if (measured) {
        const direction = getPresetViewDirection(measured.bounds, viewPreset);
        const fit = fitPerspectiveCameraToBounds(
          camera,
          measured.bounds,
          direction,
          showIds ? 1.18 : 1.08,
        );
        camera.near = Math.max(0.02, Math.min(0.1, fit.radius * 0.005));
        camera.far = Math.max(500, fit.distance + fit.radius * 4);
        camera.updateProjectionMatrix();
        controls.maxDistance = Math.max(500, fit.distance * 6);
        camera.position.copy(fit.position);
        controls.target.copy(fit.target);
        controls.update();
        onBoundsChange(measured.info);
        fittedRef.current = fitKey;
        invalidate();
        return;
      }
    }

    if (autoFit && !componentGroups.current.size) {
      return;
    }

    camera.position.set(24, 14, 28);
    controls.target.set(0, 3, 0);
    controls.update();
    fittedRef.current = fitKey;
    invalidate();
  }, [
    fitKey,
    camera,
    controls,
    invalidate,
    autoFit,
    showIds,
    viewPreset,
    presetToken,
    reset,
    componentGroups,
    session.bridgeId,
    boundsKey,
    onBoundsChange,
  ]);

  useEffect(() => {
    if (!zoom) return;
    const offset = camera.position.clone().sub(controls.target);
    offset.multiplyScalar(zoom > 0 ? 0.8 : 1.25);
    const dist = offset.length();
    if (camera instanceof PerspectiveCamera && dist * 2 > camera.far) {
      camera.far = Math.max(camera.far, dist * 4);
      camera.updateProjectionMatrix();
      controls.maxDistance = Math.max(controls.maxDistance, dist * 3);
    }
    camera.position.copy(controls.target).add(offset);
    controls.update();
    invalidate();
  }, [zoom, camera, controls, invalidate]);

  useEffect(() => {
    if (!rotation) return;
    const offset = camera.position.clone().sub(controls.target);
    offset.applyAxisAngle(new Vector3(0, 1, 0), Math.PI / 9);
    camera.position.copy(controls.target).add(offset);
    controls.update();
    invalidate();
  }, [rotation, camera, controls, invalidate]);

  useEffect(() => {
    if (
      !focus ||
      (handledFocus.current?.componentId === focus.componentId &&
        handledFocus.current.token === focus.token)
    ) {
      return;
    }
    handledFocus.current = { ...focus };
    const component = session.components.find(
      (part) => part.id === focus.componentId && part.stage <= session.stage,
    );
    const group = componentGroups.current.get(focus.componentId);
    if (session.status === "idle" || !component || !group) return;

    // Measure the rendered part so offsets, vertical centers, and parameter previews stay aligned.
    const bounds = expandBoundsWithoutHelpers(new Box3(), group);
    if (bounds.isEmpty() || !(camera instanceof PerspectiveCamera)) return;
    const direction = camera.position.clone().sub(controls.target);
    if (direction.lengthSq() === 0) direction.set(1, 0.6, 1.2);
    const fit = fitPerspectiveCameraToBounds(
      camera,
      bounds,
      direction,
      showIds ? 1.32 : 1.18,
    );
    const distance = Math.max(fit.distance, 2);
    const finalPos = fit.target.clone().addScaledVector(direction.normalize(), distance);

    // A one-time, immediate move also respects reduced-motion preferences.
    controls.target.copy(fit.target);
    camera.position.copy(finalPos);
    camera.near = Math.max(0.05, Math.min(0.1, fit.radius * 0.05));
    camera.far = Math.max(camera.far, distance + fit.radius * 4);
    camera.updateProjectionMatrix();
    controls.maxDistance = Math.max(controls.maxDistance, distance * 6);
    controls.update();
    invalidate();
  }, [focus, session, componentGroups, camera, controls, invalidate, showIds]);

  useFrame(() => controls.update());
  return null;
}

function Bar({
  a,
  b,
  r,
  color,
  ghost,
  dimmed = false,
  focused = false,
  hovered = false,
  tone,
  dark = false,
  selected = false,
  metalness = 0,
  roughness = 0.65,
  pickRadius,
  joint = false,
}: {
  a: [number, number, number];
  b: [number, number, number];
  r: number;
  color: string;
  ghost: boolean;
  dimmed?: boolean;
  focused?: boolean;
  hovered?: boolean;
  tone?: PartTone;
  dark?: boolean;
  selected?: boolean;
  metalness?: number;
  roughness?: number;
  pickRadius?: number;
  joint?: boolean;
}) {
  const { mid, q, length } = useMemo(() => {
    const start = new Vector3(...a),
      end = new Vector3(...b),
      d = end.clone().sub(start),
      len = d.length();
    return {
      mid: start.clone().add(end).multiplyScalar(0.5),
      q:
        len > 1e-6
          ? new Quaternion().setFromUnitVectors(
              new Vector3(0, 1, 0),
              d.divideScalar(len),
            )
          : new Quaternion(),
      length: Math.max(len, 1e-4),
    };
  }, [...a, ...b]);

  const pending = !!tone;
  const showOutline = !ghost && (focused || hovered || selected || pending);
  const outlineColor = tone
    ? TONES[tone].outline[dark ? 1 : 0]
    : focused
      ? (dark ? "#ffe073" : "#8f6200")
      : (dark ? "#f5d76e" : "#a87600");
  const outlineR = Math.max(r * 1.04, MIN_OUTLINE_RADIUS);
  const ghostR = Math.max(r * 1.02, MIN_GHOST_RADIUS);
  const hasPickHelper = !ghost && pickRadius !== undefined && pickRadius > r;

  return (
    <group>
      <mesh position={mid} quaternion={q} raycast={ghost ? noRaycast : undefined}>
        <cylinderGeometry args={[r, r, length, 8]} />
        <meshStandardMaterial
          color={color}
          metalness={metalness}
          roughness={roughness}
          emissive={
            focused
              ? "#7a5900"
              : hovered
                ? "#594300"
                : pending && !selected
                  ? TONES[tone!].emissive
                  : "#000000"
          }
          emissiveIntensity={focused ? 0.35 : hovered ? 0.24 : pending && !selected ? 0.14 : 0}
          key={ghost || dimmed ? "translucent" : "solid"}
          transparent={ghost || dimmed}
          opacity={ghost ? 0.18 : dimmed ? (hovered ? 0.42 : 0.14) : 1}
          depthWrite={!ghost && !dimmed}
        />
        {ghost && (
          <mesh raycast={noRaycast} renderOrder={2}>
            <cylinderGeometry args={[ghostR, ghostR, length, 8]} />
            <meshBasicMaterial
              color="#ee577a"
              depthTest={false}
              wireframe
              transparent
              opacity={0.88}
              depthWrite={false}
            />
          </mesh>
        )}
        {showOutline && (
          <mesh raycast={noRaycast} renderOrder={focused || selected ? 5 : 3}>
            <cylinderGeometry args={[outlineR, outlineR, length, 8]} />
            <meshBasicMaterial
              color={outlineColor}
              wireframe
              transparent={dimmed || (pending && !selected && !focused)}
              opacity={
                dimmed && !hovered
                  ? 0.14
                  : pending && !selected && !focused
                    ? 0.65
                    : 1
              }
              depthTest={!(focused || (pending && selected))}
              depthWrite={false}
            />
          </mesh>
        )}
      </mesh>
      {joint && !ghost && (
        <>
          <mesh position={a} raycast={noRaycast}>
            <sphereGeometry args={[r, 8, 6]} />
            <meshStandardMaterial
              color={color}
              metalness={metalness}
              roughness={roughness}
              transparent={dimmed}
              opacity={dimmed ? (hovered ? 0.42 : 0.14) : 1}
              depthWrite={!dimmed}
            />
          </mesh>
          <mesh position={b} raycast={noRaycast}>
            <sphereGeometry args={[r, 8, 6]} />
            <meshStandardMaterial
              color={color}
              metalness={metalness}
              roughness={roughness}
              transparent={dimmed}
              opacity={dimmed ? (hovered ? 0.42 : 0.14) : 1}
              depthWrite={!dimmed}
            />
          </mesh>
        </>
      )}
      {hasPickHelper && (
        <mesh
          position={mid}
          quaternion={q}
          userData={{ pickHelper: true }}
        >
          <cylinderGeometry args={[pickRadius, pickRadius, length, 8]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
        </mesh>
      )}
    </group>
  );
}

function Part({
  component,
  parameters,
  selected,
  ghost = false,
  dimmed = false,
  focused = false,
  hovered = false,
  tone,
  dark = false,
  onSelect,
  onHover,
}: {
  component: ModelComponent;
  parameters: Parameters;
  selected: boolean;
  ghost?: boolean;
  dimmed?: boolean;
  focused?: boolean;
  hovered?: boolean;
  tone?: PartTone;
  dark?: boolean;
  onSelect: (id: string) => void;
  onHover?: (id: string | null) => void;
}) {
  const p = parameters;
  const c = component;
  const scale = MODEL_SCALE;
  const [x, yCenter, z] = centre(c, p).map(v => v * scale);
  const isCable = c.kind === "cable";
  const isHanger = c.kind === "hanger";
  const pending = !!tone;

  const color = ghost
    ? "#a7bbd0"
    : selected
      ? (dark ? "#f0c239" : "#d99b00")
      : hovered
        ? (dark ? "#f5d76e" : "#e3b329")
        : tone
          ? TONES[tone].fill[dark ? 1 : 0]
          : kindColor(c.kind, dark);

  const geometry = () => {
    const bars = members(c.kind, p, c.path, c.memberAxis);
    if (bars.length) return bars.map(({ a, b, radius }, i) => {
      const barR = radius * scale;
      return (
        <Bar
          key={i}
          a={[a[0] * scale, a[1] * scale, a[2] * scale]}
          b={[b[0] * scale, b[1] * scale, b[2] * scale]}
          r={barR}
          color={color}
          ghost={ghost}
          dimmed={dimmed}
          focused={focused}
          hovered={hovered}
          tone={tone}
          dark={dark}
          selected={selected}
          metalness={isCable ? 0.55 : isHanger ? 0.5 : p.material === "Structural steel" ? 0.3 : 0}
          roughness={isCable ? 0.38 : isHanger ? 0.35 : 0.65}
          pickRadius={isCable || isHanger || barR < 0.03 ? Math.max(barR, MIN_PICK_RADIUS) : undefined}
          joint={isCable}
        />
      );
    });

    const showOutline = !ghost && (selected || hovered || pending);
    const outlineColor = tone
      ? TONES[tone].outline[dark ? 1 : 0]
      : selected
        ? (dark ? "#ffe073" : "#8f6200")
        : (dark ? "#f5d76e" : "#a87600");
    const emissive = focused
      ? "#7a5900"
      : hovered
        ? "#594300"
        : pending && !selected
          ? TONES[tone!].emissive
          : "#000000";
    const emissiveIntensity = focused ? 0.35 : hovered ? 0.24 : pending && !selected ? 0.14 : 0;
    const outlineOpacity =
      dimmed && !hovered
        ? 0.14
        : pending && !selected && !focused
          ? 0.7
          : 1;
    const pieces = sectionPieces(c, p);

    if (pieces.length) {
      const pad = (dim: number, factor: number) =>
        dim * scale + Math.max(dim * scale * factor, 0.0008);
      return pieces.map((piece, i) => {
        const isCore = piece.role === "core";
        const pieceColor = ghost
          ? "#a7bbd0"
          : isCore
            ? selected
              ? (dark ? "#b58b18" : "#9c7300")
              : hovered
                ? (dark ? "#8c7222" : "#7d6418")
                : "#44505c"
            : color;
        const [sx, sy, sz] = piece.size;
        const [px, py, pz] = piece.position;
        return (
          <mesh
            key={`${piece.role}-${i}`}
            position={[px * scale, py * scale, pz * scale]}
            raycast={ghost ? noRaycast : undefined}
          >
            <boxGeometry args={[sx * scale, sy * scale, sz * scale]} />
            <meshStandardMaterial
              color={pieceColor}
              emissive={emissive}
              emissiveIntensity={emissiveIntensity}
              roughness={isCore ? 0.9 : 0.65}
              metalness={isCore ? 0.05 : p.material === "Structural steel" ? 0.3 : 0}
              key={ghost || dimmed ? "translucent" : "solid"}
              transparent={ghost || dimmed}
              opacity={ghost ? 0.18 : dimmed ? (hovered ? 0.42 : 0.14) : 1}
              depthWrite={!ghost && !dimmed}
            />
            {ghost && (
              <mesh raycast={noRaycast} renderOrder={2}>
                <boxGeometry
                  args={[pad(sx, 0.004), pad(sy, 0.004), pad(sz, 0.004)]}
                />
                <meshBasicMaterial
                  color="#ee577a"
                  depthTest={false}
                  wireframe
                  transparent
                  opacity={0.88}
                  depthWrite={false}
                />
              </mesh>
            )}
            {showOutline && (
              <mesh raycast={noRaycast} renderOrder={focused || selected ? 5 : 3}>
                <boxGeometry
                  args={[pad(sx, 0.006), pad(sy, 0.006), pad(sz, 0.006)]}
                />
                <meshBasicMaterial
                  color={outlineColor}
                  wireframe
                  transparent={dimmed || (pending && !selected && !focused)}
                  opacity={outlineOpacity}
                  depthTest={!(focused || (pending && selected))}
                  depthWrite={false}
                />
              </mesh>
            )}
          </mesh>
        );
      });
    }

    return (
      <mesh raycast={ghost ? noRaycast : undefined}>
        <boxGeometry
          args={[p.length * scale, p.height * scale, p.width * scale]}
        />
        <meshStandardMaterial
          color={color}
          emissive={emissive}
          emissiveIntensity={emissiveIntensity}
          roughness={0.65}
          metalness={p.material === "Structural steel" ? 0.3 : 0}
          key={ghost || dimmed ? "translucent" : "solid"}
          transparent={ghost || dimmed}
          opacity={ghost ? 0.18 : dimmed ? (hovered ? 0.42 : 0.14) : 1}
          depthWrite={!ghost && !dimmed}
        />
        {ghost && (
          <mesh raycast={noRaycast} renderOrder={2}>
            <boxGeometry
              args={[
                p.length * scale * 1.004,
                p.height * scale * 1.004,
                p.width * scale * 1.004,
              ]}
            />
            <meshBasicMaterial
              color="#ee577a"
              depthTest={false}
              wireframe
              transparent
              opacity={0.88}
              depthWrite={false}
            />
          </mesh>
        )}
        {showOutline && (
          <mesh raycast={noRaycast} renderOrder={focused || selected ? 5 : 3}>
            <boxGeometry
              args={[
                p.length * scale * 1.006,
                p.height * scale * 1.006,
                p.width * scale * 1.006,
              ]}
            />
            <meshBasicMaterial
              color={outlineColor}
              wireframe
              transparent={dimmed || (pending && !selected && !focused)}
              opacity={outlineOpacity}
              depthTest={!(focused || (pending && selected))}
              depthWrite={false}
            />
          </mesh>
        )}
      </mesh>
    );
  };

  return (
    <group
      position={[x, yCenter, z]}
      rotation={memberRotation(c.memberAxis)}
      onClick={(e) => {
        if (ghost || e.delta > 5) return;
        e.stopPropagation();
        onSelect(c.id);
      }}
      onPointerOver={(e) => {
        if (ghost || !onHover) return;
        e.stopPropagation();
        onHover(c.id);
      }}
      onPointerOut={(e) => {
        if (ghost || !onHover) return;
        e.stopPropagation();
        onHover(null);
      }}
    >
      {geometry()}
    </group>
  );
}

type LabelDomRefs = {
  buttons: Map<string, HTMLButtonElement>;
  lines: Map<string, SVGLineElement>;
  dots: Map<string, SVGCircleElement>;
  overflow: HTMLDivElement | null;
};

function LabelProjector({
  entries,
  entriesKey,
  totalComponents,
  groupedMode,
  showIds,
  components,
  componentGroups,
  boundsKey,
  domRefs,
  containerRef,
  overflowText,
}: {
  entries: LabelEntry[];
  entriesKey: string;
  totalComponents: number;
  groupedMode: boolean;
  showIds: boolean;
  components: ModelComponent[];
  componentGroups: React.RefObject<Map<string, Group>>;
  boundsKey: string;
  domRefs: React.RefObject<LabelDomRefs>;
  containerRef: React.RefObject<HTMLDivElement | null>;
  overflowText: (shown: number, total: number, grouped: boolean) => string;
}) {
  const { camera, size, invalidate } = useThree();
  const cacheRef = useRef<{
    key: string;
    anchors: Map<string, Vector3>;
    occluders: OccluderBox[];
    modelBounds: Box3 | null;
  }>({ key: "", anchors: new Map(), occluders: [], modelBounds: null });
  const lastStateKeyRef = useRef("");
  const forceDirtyRef = useRef(true);

  const scratchProj = useMemo(() => new Vector3(), []);
  const scratchRay = useMemo(() => new Ray(), []);
  const scratchDir = useMemo(() => new Vector3(), []);
  const scratchHit = useMemo(() => new Vector3(), []);

  useEffect(() => {
    forceDirtyRef.current = true;
    invalidate();
  }, [
    boundsKey,
    entriesKey,
    showIds,
    size.width,
    size.height,
    invalidate,
  ]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      forceDirtyRef.current = true;
      invalidate();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef, invalidate]);

  useFrame(() => {
    const width = size.width;
    const height = size.height;
    if (width <= 0 || height <= 0) return;

    const geomCacheKey = `${boundsKey}||${entriesKey}`;
    // Recompute cached world-space anchors and occluder boxes only when geometry or label entries change.
    if (cacheRef.current.key !== geomCacheKey) {
      const compBoxes = new Map<string, Box3>();
      const compById = new Map<string, ModelComponent>();
      const occluders: OccluderBox[] = [];
      const modelBounds = new Box3();
      for (const comp of components) {
        compById.set(comp.id, comp);
        const group = componentGroups.current.get(comp.id);
        if (!group) continue;
        const box = expandBoundsWithoutHelpers(new Box3(), group);
        if (box.isEmpty()) continue;
        compBoxes.set(comp.id, box);
        modelBounds.union(box);
        occluders.push({ id: comp.id, box: shrinkBoxForOcclusion(box, 0.08) });
      }
      const anchors = new Map<string, Vector3>();
      for (const entry of entries) {
        if (entry.isGroup) {
          const union = new Box3();
          let firstKind: ModelComponent["kind"] = "girder";
          for (let i = 0; i < entry.memberIds.length; i++) {
            const id = entry.memberIds[i];
            const b = compBoxes.get(id);
            if (b) union.union(b);
            if (i === 0) firstKind = compById.get(id)?.kind ?? "girder";
          }
          if (!union.isEmpty()) {
            const c = union.getCenter(new Vector3());
            if (firstKind === "pier" || firstKind === "abutment") {
              anchors.set(entry.key, new Vector3(c.x, union.min.y + (union.max.y - union.min.y) * 0.45, c.z));
            } else if (firstKind === "bearing") {
              anchors.set(entry.key, c);
            } else {
              anchors.set(entry.key, new Vector3(c.x, union.max.y, c.z));
            }
          }
        } else {
          const id = entry.memberIds[0];
          const comp = compById.get(id);
          const box = compBoxes.get(id);
          if (comp && box) anchors.set(entry.key, getLabelAnchor(comp, box));
        }
      }
      cacheRef.current = {
        key: geomCacheKey,
        anchors,
        occluders,
        modelBounds: modelBounds.isEmpty() ? null : modelBounds,
      };
      forceDirtyRef.current = true;
    }

    const cm = camera.matrixWorld.elements;
    const pm = camera.projectionMatrix.elements;
    const stateKey = [
      cm[0].toFixed(3),
      cm[4].toFixed(3),
      cm[8].toFixed(3),
      cm[12].toFixed(2),
      cm[13].toFixed(2),
      cm[14].toFixed(2),
      pm[0].toFixed(3),
      pm[5].toFixed(3),
      width,
      height,
      geomCacheKey,
      showIds ? "1" : "0",
    ].join("|");

    if (!forceDirtyRef.current && stateKey === lastStateKeyRef.current) return;
    forceDirtyRef.current = false;
    lastStateKeyRef.current = stateKey;

    const { anchors, occluders, modelBounds } = cacheRef.current;
    const candidates: LabelCandidate[] = [];
    const entryByKey = new Map<string, LabelEntry>();
    let hasFocused = false;
    for (const entry of entries) {
      entryByKey.set(entry.key, entry);
      if (entry.focused) hasFocused = true;
    }

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const anchor = anchors.get(entry.key);
      if (!anchor) continue;
      scratchProj.copy(anchor).project(camera);
      if (scratchProj.z < -1 || scratchProj.z > 1) {
        const refs = domRefs.current;
        const btn = refs.buttons.get(entry.key);
        const line = refs.lines.get(entry.key);
        const dot = refs.dots.get(entry.key);
        if (btn) {
          btn.dataset.hidden = "true";
          btn.setAttribute("aria-hidden", "true");
          btn.tabIndex = -1;
        }
        if (line) line.style.display = "none";
        if (dot) dot.style.display = "none";
        continue;
      }

      const anchorX = (scratchProj.x * 0.5 + 0.5) * width;
      const anchorY = (-scratchProj.y * 0.5 + 0.5) * height;
      const distance = anchor.distanceTo(camera.position);
      const emphasized = entry.selected || entry.hovered || entry.focused;
      const occluded =
        !entry.isGroup &&
        !hasFocused &&
        isAnchorOccluded(
          entry.selectId,
          anchor,
          camera.position,
          occluders,
          scratchRay,
          scratchDir,
          scratchHit,
        );
      const markerCount = (entry.pendingDot ? 1 : 0) + (entry.preview ? 1 : 0);
      const est = estimateLabelSize(entry.displayText, emphasized, markerCount > 0);
      const widthBonus = (markerCount > 1 ? 10 : 0) + (entry.isGroup ? 4 : 0);

      candidates.push({
        id: entry.key,
        anchorX,
        anchorY,
        distance,
        width: est.width + widthBonus,
        height: emphasized ? 22 : 19,
        order: i,
        selected: entry.selected,
        hovered: entry.hovered,
        focused: entry.focused,
        preview: entry.preview,
        pending: entry.pendingStyled,
        occluded,
      });
    }

    // Project the model bounds to screen space so labels try to sit outside a slender bridge silhouette.
    let avoidRect: LabelRect | undefined;
    if (modelBounds) {
      let minSX = Infinity;
      let maxSX = -Infinity;
      let minSY = Infinity;
      let maxSY = -Infinity;
      for (const x of [modelBounds.min.x, modelBounds.max.x]) {
        for (const y of [modelBounds.min.y, modelBounds.max.y]) {
          for (const z of [modelBounds.min.z, modelBounds.max.z]) {
            scratchProj.set(x, y, z).project(camera);
            if (scratchProj.z < -1 || scratchProj.z > 1) continue;
            const sx = (scratchProj.x * 0.5 + 0.5) * width;
            const sy = (-scratchProj.y * 0.5 + 0.5) * height;
            if (sx < minSX) minSX = sx;
            if (sx > maxSX) maxSX = sx;
            if (sy < minSY) minSY = sy;
            if (sy > maxSY) maxSY = sy;
          }
        }
      }
      if (minSX < maxSX && minSY < maxSY && maxSY - minSY < height * 0.62) {
        avoidRect = { left: minSX, top: minSY, right: maxSX, bottom: maxSY };
      }
    }

    const blockedRects: LabelRect[] = [
      { left: 0, top: 0, right: Math.min(width, 320), bottom: 50 },
      { left: Math.max(0, width - 110), top: 0, right: width, bottom: 180 },
      { left: Math.max(0, width - 96), top: Math.max(0, height - 42), right: width, bottom: height },
    ];

    const result = layoutSceneLabels(candidates, {
      width,
      height,
      blockedRects,
      avoidRect,
      maxVisible: groupedMode ? GROUP_MAX_VISIBLE : undefined,
      gap: 6,
    });

    const refs = domRefs.current;
    let visibleCount = 0;
    for (const placed of result.labels) {
      const entry = entryByKey.get(placed.id);
      const btn = refs.buttons.get(placed.id);
      const line = refs.lines.get(placed.id);
      const dot = refs.dots.get(placed.id);
      if (placed.visible) visibleCount += 1;
      if (btn) {
        if (!placed.visible) {
          btn.dataset.hidden = "true";
          btn.setAttribute("aria-hidden", "true");
          btn.tabIndex = -1;
        } else {
          delete btn.dataset.hidden;
          btn.removeAttribute("aria-hidden");
          btn.tabIndex = 0;
          btn.dataset.occluded = placed.occluded ? "true" : "false";
          btn.style.transform = `translate3d(${Math.round(placed.x - placed.width / 2)}px, ${Math.round(placed.y - placed.height / 2)}px, 0)`;
          btn.style.maxWidth = placed.width + "px";
          btn.style.zIndex = String(placed.zIndex);
        }
      }
      if (line) {
        if (placed.visible && placed.displaced) {
          line.style.display = "";
          line.dataset.occluded = placed.occluded ? "true" : "false";
          line.setAttribute("x1", placed.anchorX.toFixed(1));
          line.setAttribute("y1", placed.anchorY.toFixed(1));
          line.setAttribute("x2", placed.lineX.toFixed(1));
          line.setAttribute("y2", placed.lineY.toFixed(1));
        } else {
          line.style.display = "none";
        }
      }
      if (dot) {
        if (
          placed.visible &&
          (placed.displaced ||
            entry?.selected ||
            entry?.hovered ||
            entry?.focused ||
            entry?.preview)
        ) {
          dot.style.display = "";
          dot.dataset.occluded = placed.occluded ? "true" : "false";
          dot.setAttribute("cx", placed.anchorX.toFixed(1));
          dot.setAttribute("cy", placed.anchorY.toFixed(1));
          dot.setAttribute(
            "r",
            entry?.selected || entry?.hovered || entry?.focused ? "3.4" : "2.4",
          );
        } else {
          dot.style.display = "none";
        }
      }
    }

    if (refs.overflow) {
      const behindCount = entries.length - candidates.length;
      const totalHidden = result.hiddenCount + Math.max(0, behindCount);
      if (showIds && (groupedMode || totalHidden > 0)) {
        refs.overflow.style.display = "";
        refs.overflow.textContent = overflowText(visibleCount, totalComponents, groupedMode);
      } else {
        refs.overflow.style.display = "none";
      }
    }
  });

  return null;
}

function Refresh({ value }: { value: unknown }) {
  const { invalidate } = useThree();
  useEffect(() => invalidate(), [value, invalidate]);
  return null;
}

function SampleCloud({ length }: { length: number }) {
  const points = useMemo(() => {
    const v = [];
    for (let i = 0; i < 700; i++) {
      const x = (((i * 73) % 701) / 700 - 0.5) * length * MODEL_SCALE,
        z = (((i * 29) % 101) / 100 - 0.5) * 2.4,
        y = 4.2 + Math.sin(i) * 0.035;
      v.push(x, y, z);
    }
    return new Float32Array(v);
  }, [length]);
  return (
    <points>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[points, 3]} />
      </bufferGeometry>
      <pointsMaterial color="#6b9ab6" size={0.035} transparent opacity={0.55} />
    </points>
  );
}

export default function ModelScene({
  session,
  preview,
  onSelect,
  length,
  showCloud,
  suppressSelection = false,
  focus,
  autoFit = false,
  mutedCanvas = false,
  showIds = false,
  partTones,
}: {
  mutedCanvas?: boolean;
  session: ModelSession;
  preview?: { id: string; parameters: Parameters };
  onSelect: (id: string) => void;
  length: number;
  showCloud: boolean;
  suppressSelection?: boolean;
  focus?: ModelFocusRequest;
  autoFit?: boolean;
  showIds?: boolean;
  /** Status per part (problem = red, question = amber); parts not listed are normal. */
  partTones?: ReadonlyMap<string, PartTone>;
}) {
  const { locale, t } = useLanguage();
  // Match the canvas to the page theme so the viewer is not a bright block in dark mode.
  const { dark } = useTheme();
  const muted = mutedCanvas || dark;
  const [reset, setReset] = useState(0);
  const [zoom, setZoom] = useState(0);
  const [rotation, setRotation] = useState(0);
  const [viewPreset, setViewPreset] = useState<ViewPreset>("default");
  const [presetToken, setPresetToken] = useState(0);
  const [legendOpen, setLegendOpen] = useState(() => window.innerWidth >= 640);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [clearedFocusKey, setClearedFocusKey] = useState<string | null>(null);
  const [sceneBounds, setSceneBounds] = useState<SceneBoundsInfo | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const componentGroups = useRef(new Map<string, Group>());
  const labelDomRefs = useRef<LabelDomRefs>({
    buttons: new Map(),
    lines: new Map(),
    dots: new Map(),
    overflow: null,
  });

  const visibleComponents = useMemo(
    () => session.components.filter((c) => c.stage <= session.stage),
    [session.components, session.stage],
  );

  const presentKinds = useMemo(() => {
    const present = new Set(visibleComponents.map((c) => c.kind));
    return KIND_ORDER.filter((k) => present.has(k));
  }, [visibleComponents]);

  const activeHoveredId =
    hoveredId && visibleComponents.some((c) => c.id === hoveredId) ? hoveredId : null;

  const focusKey = focus ? `${focus.componentId}:${focus.token}` : null;
  const focusedId =
    !suppressSelection &&
    focusKey !== null &&
    focusKey !== clearedFocusKey &&
    session.status !== "idle" &&
    focus?.componentId === session.selected &&
    visibleComponents.some((part) => part.id === session.selected)
      ? session.selected
      : undefined;

  const selectedId = !suppressSelection ? session.selected : undefined;

  const boundsKey = useMemo(() => {
    const compsKey = visibleComponents
      .map((c) => {
        const y = c.y;
        const sec = c.section
          ? c.section.type === "bearing"
            ? `bearing:${c.section.plate}`
            : `${c.section.type}:${c.section.web},${c.section.top},${c.section.bottom ?? ""}`
          : "";
        const pathKey = c.path ? c.path.map((pt) => `${pt[0]},${pt[1]}`).join(";") : "";
        return `${c.kind}:${c.id}@${c.x},${y ?? ""},${c.z}:${c.parameters.length},${c.parameters.width},${c.parameters.height},${c.parameters.offsetX},${c.parameters.offsetZ}#${sec}~${pathKey}~${c.memberAxis ?? ""}`;
      })
      .join(";");
    const previewKey = preview
      ? `${preview.id}:${preview.parameters.length}:${preview.parameters.width}:${preview.parameters.height}:${preview.parameters.offsetX}:${preview.parameters.offsetZ}`
      : "";
    return `${session.bridgeId}:${session.revision}:${session.stage}:${compsKey}|${previewKey}`;
  }, [session.bridgeId, session.revision, session.stage, visibleComponents, preview]);

  const handleBoundsChange = useCallback((info: SceneBoundsInfo | null) => {
    setSceneBounds((prev) => {
      if (!info && !prev) return prev;
      if (!info || !prev) return info;
      const same =
        Math.abs(prev.center[0] - info.center[0]) < 0.05 &&
        Math.abs(prev.center[2] - info.center[2]) < 0.05 &&
        Math.abs(prev.minY - info.minY) < 0.05 &&
        Math.abs(prev.sizeXZ - info.sizeXZ) < 0.5;
      return same ? prev : info;
    });
  }, []);

  const handleReset = useCallback(() => {
    setViewPreset("default");
    setReset((v) => v + 1);
    setClearedFocusKey(focusKey);
  }, [focusKey]);

  const handlePreset = useCallback((preset: Exclude<ViewPreset, "default">) => {
    setViewPreset(preset);
    setPresetToken((v) => v + 1);
    setClearedFocusKey(focusKey);
  }, [focusKey]);

  const handleHover = useCallback((id: string | null) => {
    setHoveredId(id);
  }, []);

  const hoverHandlers = useMemo(() => {
    const map = new Map<string, (id: string | null) => void>();
    for (const c of visibleComponents) {
      map.set(c.id, (next: string | null) => {
        if (next === null) setHoveredId((prev) => (prev === c.id ? null : prev));
        else setHoveredId(next);
      });
    }
    return map;
  }, [visibleComponents]);

  const { labelEntries, groupedMode } = useMemo<{
    labelEntries: LabelEntry[];
    groupedMode: boolean;
  }>(() => {
    const pendingCount = partTones?.size ?? 0;
    const isTargetedPending = pendingCount > 0 && pendingCount <= TARGETED_PENDING_LIMIT;
    const isBulkPending = pendingCount > COLORED_PENDING_LIMIT;

    const makeSingleEntry = (c: ModelComponent): LabelEntry => {
      const isSelected = selectedId === c.id;
      const isFocused = focusedId === c.id;
      const isHovered = activeHoveredId === c.id;
      const isPreview = preview?.id === c.id;
      const tone = partTones?.get(c.id);
      const isPending = !!tone;
      const emphasized = isSelected || isFocused || isHovered || isPreview;
      const pendingDot = isPending && (emphasized || !isBulkPending);
      const pendingStyled = isPending && !isBulkPending;
      const statusSuffix = [
        tone === "problem" ? (locale === "en" ? "problem found" : "有问题") : tone ? (locale === "en" ? "open question" : "待回答") : "",
        isPreview ? (locale === "en" ? "preview" : "预览改动") : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        key: c.id,
        displayText: c.id,
        baseText: c.id,
        selectId: c.id,
        memberIds: [c.id],
        isGroup: false,
        title: `${t(c.name)} (${c.id})${statusSuffix ? " · " + statusSuffix : ""}`,
        selected: isSelected,
        hovered: isHovered,
        focused: isFocused,
        preview: isPreview,
        pendingStyled,
        pendingDot,
        problem: tone === "problem",
      };
    };

    const isPriorityComp = (c: ModelComponent) =>
      c.id === selectedId ||
      c.id === activeHoveredId ||
      c.id === focusedId ||
      c.id === preview?.id;

    // Default clean mode (Treellis pattern): only show active/focus labels (and small targeted pending sets).
    if (!showIds) {
      const entries: LabelEntry[] = [];
      for (const c of visibleComponents) {
        if (isPriorityComp(c) || (isTargetedPending && partTones?.has(c.id))) {
          entries.push(makeSingleEntry(c));
        }
      }
      return { labelEntries: entries, groupedMode: false };
    }

    // Full ID toggle ON with compact model: show individual labels cleanly.
    if (visibleComponents.length <= GROUP_LABEL_THRESHOLD) {
      return {
        labelEntries: visibleComponents.map(makeSingleEntry),
        groupedMode: false,
      };
    }

    // Full ID toggle ON with dense model (e.g. 155-part UIUC bridge): collapse into group labels,
    // while always keeping selected/hovered/focused/preview parts at full ID resolution.
    const groups = new Map<string, ModelComponent[]>();
    for (const c of visibleComponents) {
      const gk = getLabelGroupKey(c.id);
      const list = groups.get(gk);
      if (list) list.push(c);
      else groups.set(gk, [c]);
    }

    const entries: LabelEntry[] = [];
    let anyGrouped = false;
    for (const c of visibleComponents) {
      if (isPriorityComp(c)) entries.push(makeSingleEntry(c));
    }

    for (const [gk, members] of groups) {
      const nonPriority = members.filter((m) => !isPriorityComp(m));
      if (nonPriority.length === 0) continue;
      if (members.length === 1 || nonPriority.length === 1) {
        entries.push(makeSingleEntry(nonPriority[0]));
        continue;
      }
      anyGrouped = true;
      const representative = nonPriority[Math.floor(nonPriority.length / 2)];
      const pendingMemberCount = nonPriority.filter((m) => partTones?.has(m.id)).length;
      const problemMemberCount = nonPriority.filter((m) => partTones?.get(m.id) === "problem").length;
      const displayText = `${gk} ×${members.length}`;
      const pendingStyled = pendingMemberCount > 0 && !isBulkPending;
      const statusSuffix =
        pendingMemberCount > 0 && !isBulkPending
          ? locale === "en"
            ? [problemMemberCount ? `${problemMemberCount} with problems` : "", pendingMemberCount - problemMemberCount ? `${pendingMemberCount - problemMemberCount} with open questions` : ""].filter(Boolean).join(", ")
            : [problemMemberCount ? `${problemMemberCount} 个有问题` : "", pendingMemberCount - problemMemberCount ? `${pendingMemberCount - problemMemberCount} 个待回答` : ""].filter(Boolean).join("，")
          : "";
      const title =
        locale === "en"
          ? `${gk} group · ${members.length} parts${statusSuffix ? " · " + statusSuffix : ""}`
          : `${gk} 组 · ${members.length} 个构件${statusSuffix ? " · " + statusSuffix : ""}`;
      entries.push({
        key: `group:${gk}`,
        displayText,
        baseText: gk,
        count: members.length,
        selectId: representative.id,
        memberIds: members.map((m) => m.id),
        isGroup: true,
        title,
        selected: false,
        hovered: false,
        focused: false,
        preview: false,
        pendingStyled,
        pendingDot: pendingStyled,
        problem: pendingStyled && problemMemberCount > 0,
      });
    }

    return { labelEntries: entries, groupedMode: anyGrouped };
  }, [
    visibleComponents,
    selectedId,
    activeHoveredId,
    focusedId,
    preview?.id,
    partTones,
    showIds,
    locale,
    t,
  ]);

  const entriesKey = useMemo(
    () =>
      labelEntries
        .map(
          (e) =>
            `${e.key}:${e.displayText}:${e.selected ? 1 : 0}${e.hovered ? 1 : 0}${e.focused ? 1 : 0}${e.preview ? 1 : 0}${e.pendingStyled ? 1 : 0}${e.pendingDot ? 1 : 0}${e.problem ? 1 : 0}`,
        )
        .join(";"),
    [labelEntries],
  );

  // Forward wheel events from label pills to the canvas so OrbitControls still zooms smoothly.
  const handleLabelWheel = useCallback((e: React.WheelEvent<HTMLButtonElement>) => {
    const canvas = containerRef.current?.querySelector("canvas");
    if (!canvas) return;
    canvas.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaZ: e.deltaZ,
        deltaMode: e.deltaMode,
        clientX: e.clientX,
        clientY: e.clientY,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.style.cursor = activeHoveredId ? "pointer" : "";
    return () => {
      el.style.cursor = "";
    };
  }, [activeHoveredId]);

  const gridSize =
    autoFit && sceneBounds
      ? Math.max(12, Math.ceil((sceneBounds.sizeXZ * 1.8) / 4) * 4)
      : Math.max(12, Math.ceil((length * MODEL_SCALE * 1.8) / 4) * 4);
  const gridDivisions = Math.max(20, Math.min(50, Math.round(gridSize * 2)));
  const gridPosition: [number, number, number] =
    autoFit && sceneBounds
      ? [sceneBounds.center[0], sceneBounds.minY, sceneBounds.center[2]]
      : [0, 0, 0];

  const overflowText = useCallback(
    (shown: number, total: number, grouped: boolean) =>
      grouped
        ? locale === "en"
          ? `${shown} labels · ${total} parts`
          : `${shown} 组标签 · ${total} 构件`
        : locale === "en"
          ? `${shown}/${total} IDs`
          : `${shown}/${total} 编号`,
    [locale],
  );

  return (
    <div ref={containerRef} className={"m-scene " + (muted ? "is-dark" : "is-light")}>
      <div className="m-scene-stage">
        <div className="m-scene-tools" role="toolbar" aria-label={t("视角控制")}>
          <button
            type="button"
            className={viewPreset === "elevation" ? "is-active" : undefined}
            aria-pressed={viewPreset === "elevation"}
            onClick={() => handlePreset("elevation")}
            aria-label={t("立面视图")}
          >
            {t("立面")}
          </button>
          <button
            type="button"
            className={viewPreset === "plan" ? "is-active" : undefined}
            aria-pressed={viewPreset === "plan"}
            onClick={() => handlePreset("plan")}
            aria-label={t("平面视图")}
          >
            {t("平面")}
          </button>
          <button
            type="button"
            className={viewPreset === "perspective" ? "is-active" : undefined}
            aria-pressed={viewPreset === "perspective"}
            onClick={() => handlePreset("perspective")}
            aria-label={t("透视视图")}
          >
            {t("透视")}
          </button>
          <span className="m-scene-tools-sep" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setRotation((v) => v + 1)}
            aria-label={t("旋转模型 20 度")}
          >
            ↻
          </button>
          <button
            type="button"
            onClick={() => setZoom((v) => Math.abs(v) + 1)}
            aria-label={t("放大模型")}
          >
            ＋
          </button>
          <button
            type="button"
            onClick={() => setZoom((v) => -Math.abs(v) - 1)}
            aria-label={t("缩小模型")}
          >
            −
          </button>
          <button type="button" onClick={handleReset} aria-label={t("重置视角")}>
            {t("重置")}
          </button>
        </div>
        {presentKinds.length > 0 && (
          <div className={"m-scene-legend" + (legendOpen ? " is-open" : "")} aria-label={t("构件图例")}>
            <button
              type="button"
              className="m-scene-legend-toggle"
              aria-expanded={legendOpen}
              aria-label={legendOpen ? t("收起图例") : t("展开图例")}
              onClick={() => setLegendOpen((v) => !v)}
            >
              <span>{t("图例")}</span>
              <span aria-hidden="true">{legendOpen ? "−" : "+"}</span>
            </button>
            {legendOpen && (
              <ul>
                {presentKinds.map((kind) => (
                  <li key={kind}>
                    <i style={{ background: kindColor(kind, muted) }} aria-hidden="true" />
                    <span>{t(KIND_COLORS[kind].label)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <ViewBoundary label={t("建模视图")}>
        <Canvas
          frameloop="demand"
          camera={{
            position: [24, 14, 28],
            fov: mutedCanvas ? 23 : 30,
            near: 0.1,
            far: 500,
          }}
          dpr={[1, 1.5]}
          fallback={
            <StateCard
              kind="error"
              title={t("WebGL 不可用")}
              description={t("仍可使用组件树和参数表。请开启浏览器硬件加速。")}
            />
          }
        >
          <color
            attach="background"
            args={[mutedCanvas ? "#252b30" : muted ? "#344252" : "#edf2f6"]}
          />
          <ambientLight intensity={1.4} />
          <directionalLight position={[12, 22, 12]} intensity={2.2} />
          <directionalLight position={[-10, 6, -12]} intensity={0.8} />
          <gridHelper
            position={gridPosition}
            args={[
              gridSize,
              gridDivisions,
              mutedCanvas ? "#565e64" : muted ? "#627385" : "#becbd7",
              mutedCanvas ? "#353e44" : muted ? "#485969" : "#dce4eb",
            ]}
          />
          {showCloud && <SampleCloud length={length} />}
          <group>
            {visibleComponents.map((c) => {
              const isSelected = selectedId === c.id;
              const isFocused = focusedId === c.id;
              const isHovered = activeHoveredId === c.id;
              return (
                <React.Fragment key={c.id}>
                  <group
                    ref={(group) => {
                      if (group) componentGroups.current.set(c.id, group);
                      else componentGroups.current.delete(c.id);
                    }}
                  >
                    <Part
                      component={c}
                      parameters={
                        preview?.id === c.id ? preview.parameters : c.parameters
                      }
                      selected={isSelected}
                      dimmed={!!focusedId && focusedId !== c.id}
                      focused={isFocused}
                      hovered={isHovered}
                      tone={partTones?.get(c.id)}
                      dark={muted}
                      onSelect={onSelect}
                      onHover={!suppressSelection ? hoverHandlers.get(c.id) ?? handleHover : undefined}
                    />
                  </group>
                  {preview?.id === c.id && (
                    <Part
                      component={c}
                      parameters={c.parameters}
                      selected={false}
                      ghost
                      onSelect={onSelect}
                    />
                  )}
                </React.Fragment>
              );
            })}
          </group>
          <ModelControls
            reset={reset}
            zoom={zoom}
            rotation={rotation}
            viewPreset={viewPreset}
            presetToken={presetToken}
            focus={focus}
            session={session}
            componentGroups={componentGroups}
            autoFit={autoFit}
            showIds={showIds}
            boundsKey={boundsKey}
            onBoundsChange={handleBoundsChange}
          />
          {labelEntries.length > 0 && (
            <LabelProjector
              entries={labelEntries}
              entriesKey={entriesKey}
              totalComponents={visibleComponents.length}
              groupedMode={groupedMode}
              showIds={showIds}
              components={visibleComponents}
              componentGroups={componentGroups}
              boundsKey={boundsKey}
              domRefs={labelDomRefs}
              containerRef={containerRef}
              overflowText={overflowText}
            />
          )}
          <Refresh
            value={[
              session,
              preview,
              showCloud,
              focusedId,
              activeHoveredId,
              partTones,
              showIds,
              entriesKey,
              muted,
              sceneBounds,
            ]}
          />
        </Canvas>
      </ViewBoundary>
      {labelEntries.length > 0 && (
        <>
          <div className="m-id-overlay" aria-label={t("构件编号")}>
            <svg className="m-id-leaders" aria-hidden="true">
              {labelEntries.map((entry) => {
                const cls = [
                  entry.isGroup ? "is-group" : "",
                  entry.selected ? "is-selected" : "",
                  entry.focused ? "is-focused" : "",
                  entry.hovered ? "is-hovered" : "",
                  entry.pendingStyled ? "is-pending" : "",
                  entry.pendingDot ? "has-pending-dot" : "",
                  entry.problem ? "is-problem" : "",
                  entry.preview ? "is-preview" : "",
                ]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <React.Fragment key={entry.key}>
                    <line
                      ref={(el) => {
                        if (el) labelDomRefs.current.lines.set(entry.key, el);
                        else labelDomRefs.current.lines.delete(entry.key);
                      }}
                      className={"m-id-line " + cls}
                      style={{ display: "none" }}
                    />
                    <circle
                      ref={(el) => {
                        if (el) labelDomRefs.current.dots.set(entry.key, el);
                        else labelDomRefs.current.dots.delete(entry.key);
                      }}
                      className={"m-id-dot " + cls}
                      r={2.4}
                      style={{ display: "none" }}
                    />
                  </React.Fragment>
                );
              })}
            </svg>
            {labelEntries.map((entry) => {
              const cls = [
                "m-id-label",
                entry.isGroup ? "is-group" : "",
                entry.selected ? "is-selected" : "",
                entry.focused ? "is-focused" : "",
                entry.hovered ? "is-hovered" : "",
                entry.pendingStyled ? "is-pending" : "",
                entry.pendingDot ? "has-pending-dot" : "",
                entry.problem ? "is-problem" : "",
                entry.preview ? "is-preview" : "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <button
                  key={entry.key}
                  type="button"
                  ref={(el) => {
                    if (el) labelDomRefs.current.buttons.set(entry.key, el);
                    else labelDomRefs.current.buttons.delete(entry.key);
                  }}
                  className={cls}
                  data-hidden="true"
                  tabIndex={-1}
                  aria-hidden="true"
                  aria-pressed={entry.selected}
                  aria-label={entry.title}
                  title={entry.title}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(entry.selectId);
                  }}
                  onPointerEnter={() => {
                    if (!entry.isGroup) setHoveredId(entry.selectId);
                  }}
                  onPointerLeave={() => {
                    if (!entry.isGroup)
                      setHoveredId((prev) => (prev === entry.selectId ? null : prev));
                  }}
                  onFocus={() => {
                    if (!entry.isGroup) setHoveredId(entry.selectId);
                  }}
                  onBlur={() => {
                    if (!entry.isGroup)
                      setHoveredId((prev) => (prev === entry.selectId ? null : prev));
                  }}
                  onWheel={handleLabelWheel}
                >
                  <span>
                    {entry.baseText}
                    {entry.count !== undefined && (
                      <small className="m-id-count">×{entry.count}</small>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          <div
            ref={(el) => {
              labelDomRefs.current.overflow = el;
            }}
            className="m-id-overflow"
            style={{ display: "none" }}
          />
        </>
      )}
      <div className="m-axis" aria-label={t("模型坐标：X 纵向，Y 竖向，Z 横向")}>
        <span>X</span>
        <span>Y</span>
        <span>Z</span>
      </div>
      </div>
      <div className="m-scene-foot">
        <div className="m-scene-note">
          {preview ? (locale === "en" ? "Pink outline · before" : "粉色轮廓 · 修改前") : <>
          {t("示意几何 · ")}
          {showCloud ? t("合成参考点 · ") : ""}
          {t("非实测重建 / 非物理求解")}</>}
        </div>
      </div>
    </div>
  );
}
