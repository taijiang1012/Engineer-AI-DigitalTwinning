import React, { useEffect, useMemo, useRef } from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Group, PerspectiveCamera, Quaternion, Vector3 } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { byKind, type BridgeModel, type Component } from "./model";

// 3D view of the model as the agent builds it. World units are feet: x along the bridge
// (west negative), y up from the top of the deck, z across. Each component grows in when
// it is added, flashes when it changes, and can be clicked to select it.

const HALF = 10; // the two cable planes sit on the edge girders, 20 ft apart
type V3 = [number, number, number];

const palette = (dark: boolean) => ({
  steel: dark ? "#9fb3c8" : "#5b6b7c",
  cable: dark ? "#f2c556" : "#b7791f",
  hanger: dark ? "#e2e8f0" : "#334155",
  concrete: dark ? "#bac5ce" : "#b8c2cc",
  enclosure: dark ? "#7dd3fc" : "#0e7490",
  support: dark ? "#f87171" : "#b91c1c",
  load: dark ? "#c084fc" : "#7e22ce",
  selected: "#22d3ee",
  review: "#f97316",
  ground: dark ? "#171b1e" : "#eef2f6",
});

function Controls({ fitKey }: { fitKey: number }) {
  const { camera, gl, invalidate, size } = useThree();
  const controls = useMemo(() => new OrbitControls(camera, gl.domElement), [camera, gl]);
  useEffect(() => {
    controls.enableDamping = true;
    const change = () => invalidate();
    controls.addEventListener("change", change);
    return () => { controls.removeEventListener("change", change); controls.dispose(); };
  }, [controls, invalidate]);
  // Frame the whole bridge (about 110 ft between buttresses) for the current viewport shape.
  const aspect = size.width / Math.max(size.height, 1);
  useEffect(() => {
    if (!(camera instanceof PerspectiveCamera) || !aspect) return;
    const vertical = (camera.fov * Math.PI) / 180;
    const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * aspect);
    const distance = Math.max(62 / Math.tan(horizontal / 2), 29 / Math.tan(vertical / 2)) * 1.22;
    controls.target.set(-4, 4, 0);
    camera.position.copy(controls.target).add(new Vector3(-0.42, 0.38, 0.82).normalize().multiplyScalar(distance));
    camera.updateProjectionMatrix();
    controls.update();
    invalidate();
  }, [fitKey, aspect, camera, controls, invalidate]);
  useFrame(() => controls.update());
  return null;
}

/** Grows a component in from zero when it first appears and pulses it when its revision changes. */
function Animated({ id, stamp, children, onSelect }: { id: string; stamp: string; children: React.ReactNode; onSelect: (id: string) => void }) {
  const ref = useRef<Group>(null);
  const born = useRef(performance.now());
  const changed = useRef({ stamp, at: 0 });
  if (changed.current.stamp !== stamp) changed.current = { stamp, at: performance.now() };
  useFrame(({ invalidate }) => {
    const g = ref.current;
    if (!g) return;
    const now = performance.now();
    const grow = Math.min(1, (now - born.current) / 450);
    const pulse = changed.current.at ? Math.max(0, 1 - (now - changed.current.at) / 600) : 0;
    const bump = 1 + 0.08 * Math.sin(pulse * Math.PI);
    // Parts rise up from the deck level as they are placed.
    g.scale.set(bump, Math.max(1 - Math.pow(1 - grow, 3), 0.001) * bump, bump);
    if (grow < 1 || pulse > 0) invalidate();
  });
  return (
    <group ref={ref} onClick={(e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); onSelect(id); }}
      onPointerOver={(e) => { e.stopPropagation(); document.body.style.cursor = "pointer"; }}
      onPointerOut={() => { document.body.style.cursor = ""; }}>
      {children}
    </group>
  );
}

function Rod({ a, b, r, color, emphasis }: { a: V3; b: V3; r: number; color: string; emphasis?: string }) {
  const { mid, q, length } = useMemo(() => {
    const s = new Vector3(...a), e = new Vector3(...b), d = e.clone().sub(s);
    return { mid: s.add(e).multiplyScalar(0.5), q: new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), d.clone().normalize()), length: d.length() };
  }, [a.join(), b.join()]);
  return (
    <mesh position={mid} quaternion={q}>
      <cylinderGeometry args={[r, r, length, 10]} />
      <meshStandardMaterial color={emphasis ?? color} emissive={emphasis ?? "#000"} emissiveIntensity={emphasis ? 0.45 : 0} />
    </mesh>
  );
}

function Block({ center, size, color, emphasis, opacity = 1 }: { center: V3; size: V3; color: string; emphasis?: string; opacity?: number }) {
  return (
    <mesh position={center}>
      <boxGeometry args={size} />
      <meshStandardMaterial color={emphasis ?? color} emissive={emphasis ?? "#000"} emissiveIntensity={emphasis ? 0.35 : 0} transparent={opacity < 1} opacity={opacity} />
    </mesh>
  );
}

function cablePoints(model: BridgeModel, dy: number[] = []): [number, number][] {
  const cable = byKind(model, "cable")[0];
  if (!cable) return [];
  const p = cable.params;
  const hangers = byKind(model, "hanger").map((h) => h.params).sort((a, b) => a.x - b.x);
  return [[p.anchorWestX, p.anchorWestY], ...hangers.map((h, i) => [h.x, h.cableY - (dy[i] ?? 0)] as [number, number]), [p.anchorEastX, p.anchorEastY]];
}

function Part({ c, model, colors, emphasis }: { c: Component; model: BridgeModel; colors: ReturnType<typeof palette>; emphasis?: string }) {
  const p = c.params as Record<string, number & string>;
  const girder = byKind(model, "girder")[0]?.params;
  const x0 = girder?.xStart ?? -51.6, x1 = girder?.xEnd ?? 43.7;
  switch (c.kind) {
    case "buttress":
      return <Block center={[p.x, p.heightFt / 2 - 8, 0]} size={[p.widthFt, p.heightFt, 2 * HALF + 6]} color={colors.concrete} emphasis={emphasis} />;
    case "cable": {
      const pts = cablePoints(model);
      const r = Math.max(0.18, (p.diameterIn / 12) * 0.6);
      return <>{[-HALF, HALF].flatMap((z) => pts.slice(1).map((pt, i) => <Rod key={z + ":" + i} a={[pts[i][0], pts[i][1], z]} b={[pt[0], pt[1], z]} r={r} color={colors.cable} emphasis={emphasis} />))}</>;
    }
    case "hanger": {
      const r = Math.max(0.08, (p.diameterIn / 12) * 0.9);
      return <>{[-HALF, HALF].map((z) => <Rod key={z} a={[p.x, 0, z]} b={[p.x, p.cableY, z]} r={r} color={colors.hanger} emphasis={emphasis} />)}</>;
    }
    case "girder":
      return <>{[-HALF, HALF].map((z) => <Block key={z} center={[(p.xStart + p.xEnd) / 2, -1, z]} size={[p.xEnd - p.xStart, 2, 0.75]} color={colors.steel} emphasis={emphasis} />)}</>;
    case "floorBeam": {
      const xs = byKind(model, "hanger").map((h) => h.params.x);
      const at = xs.length ? xs : Array.from({ length: p.count }, (_, i) => x0 + (i + 0.5) * ((x1 - x0) / p.count));
      return <>{at.map((x) => <Block key={x} center={[x, -0.9, 0]} size={[0.5, 1.5, 2 * HALF]} color={colors.steel} emphasis={emphasis} />)}</>;
    }
    case "deck":
      return <Block center={[(x0 + x1) / 2, -0.2, 0]} size={[x1 - x0, 0.45, p.widthFt]} color={colors.concrete} emphasis={emphasis} opacity={0.92} />;
    case "column": {
      const xs = byKind(model, "hanger").map((h) => h.params.x);
      return <>{xs.flatMap((x) => [-HALF + 0.8, HALF - 0.8].map((z) => <Rod key={x + ":" + z} a={[x, 0, z]} b={[x, p.heightFt, z]} r={0.3} color={colors.enclosure} emphasis={emphasis} />))}</>;
    }
    case "roofBeam": {
      const xs = byKind(model, "hanger").map((h) => h.params.x);
      return <>
        {xs.map((x) => <Block key={x} center={[x, p.heightFt, 0]} size={[0.4, 0.9, 2 * HALF - 1.6]} color={colors.enclosure} emphasis={emphasis} />)}
        <Block center={[(x0 + x1) / 2, p.heightFt + 0.5, 0]} size={[x1 - x0, 0.15, 2 * HALF - 1.6]} color={colors.enclosure} opacity={0.18} />
      </>;
    }
    case "support":
      return <>{[-HALF, HALF].map((z) => (
        <mesh key={z} position={[p.x, -3, z]} rotation={p.type === "roller" ? [Math.PI / 2, 0, 0] : [0, 0, 0]}>
          {p.type === "roller" ? <cylinderGeometry args={[0.9, 0.9, 1.2, 16]} /> : <coneGeometry args={[1.1, 2, 4]} />}
          <meshStandardMaterial color={emphasis ?? colors.support} emissive={emphasis ?? "#000"} emissiveIntensity={emphasis ? 0.4 : 0} />
        </mesh>))}</>;
    case "loadCase": {
      const xs = byKind(model, "hanger").map((h) => h.params.x);
      return <>{xs.flatMap((x) => [-HALF, HALF].map((z) => (
        <group key={x + ":" + z} position={[x, 4.5, z + (z < 0 ? -2 : 2)]}>
          <Rod a={[0, 0, 0]} b={[0, 2.5, 0]} r={0.08} color={colors.load} emphasis={emphasis} />
          <mesh position={[0, -0.4, 0]} rotation={[Math.PI, 0, 0]}><coneGeometry args={[0.35, 0.8, 10]} /><meshStandardMaterial color={emphasis ?? colors.load} /></mesh>
        </group>)))}</>;
    }
  }
}

export default function CoBuildScene({ model, selected, onSelect, dark, deformed, fitKey }: {
  model: BridgeModel;
  selected?: string;
  onSelect: (id: string | undefined) => void;
  dark: boolean;
  /** Downward cable displacement at each hanger, in inches, already scaled for display. */
  deformed?: number[];
  fitKey: number;
}) {
  const colors = palette(dark);
  const deformedPts = deformed ? cablePoints(model, deformed.map((d) => d / 12)) : [];
  return (
    <Canvas frameloop="demand" camera={{ fov: 40, near: 0.5, far: 2000 }} onPointerMissed={() => onSelect(undefined)} dpr={[1, 2]}>
      <color attach="background" args={[colors.ground]} />
      <hemisphereLight args={["#ffffff", dark ? "#aab5c0" : "#cbd5e1", 1.25]} />
      <directionalLight position={[40, 80, 60]} intensity={1.4} />
      <Controls fitKey={fitKey} />
      <gridHelper args={[200, 40, dark ? "#334155" : "#cbd5e1", dark ? "#2b3238" : "#e2e8f0"]} position={[0, -9, 0]} />
      {model.components.map((c) => {
        const review = c.confidence < 0.7 && c.status === "proposed";
        const emphasis = c.id === selected ? colors.selected : review ? colors.review : undefined;
        return (
          <Animated key={c.id} id={c.id} stamp={JSON.stringify(c.params) + c.status} onSelect={onSelect}>
            <Part c={c} model={model} colors={colors} emphasis={emphasis} />
          </Animated>
        );
      })}
      {deformedPts.length > 1 && [-HALF, HALF].flatMap((z) => deformedPts.slice(1).map((pt, i) => (
        <Rod key={"d" + z + i} a={[deformedPts[i][0], deformedPts[i][1], z]} b={[pt[0], pt[1], z]} r={0.12} color="#ef4444" emphasis="#ef4444" />
      )))}
    </Canvas>
  );
}
