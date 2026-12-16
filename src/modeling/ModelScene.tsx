import { useLanguage } from "../design/Language";
import { useTheme } from "../design/Theme";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Box3, Group, PerspectiveCamera, Vector3, Quaternion } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { StateCard, ViewBoundary } from "../phase1/shared";
import type { ModelComponent, ModelSession, Parameters } from "./engine";

export type ModelFocusRequest = { componentId: string; token: number };

function ModelControls({
  reset,
  zoom,
  rotation,
  focus,
  session,
  componentGroups,
  autoFit,
}: {
  reset: number;
  zoom: number;
  rotation: number;
  focus?: ModelFocusRequest;
  session: ModelSession;
  componentGroups: React.RefObject<Map<string, Group>>;
  autoFit?: boolean;
}) {
  const { camera, gl, invalidate } = useThree();
  const controls = useMemo(
    () => new OrbitControls(camera, gl.domElement),
    [camera, gl],
  );
  const handledFocus = useRef<ModelFocusRequest | null>(null);

  useEffect(() => {
    controls.enableDamping = true;
    const change = () => invalidate();
    controls.addEventListener("change", change);
    return () => {
      controls.removeEventListener("change", change);
      controls.dispose();
    };
  }, [controls, invalidate]);

  useEffect(() => {
    if (autoFit && camera instanceof PerspectiveCamera && componentGroups.current.size) {
      const bounds = new Box3();
      componentGroups.current.forEach((group) => { group.updateWorldMatrix(true, true); bounds.union(new Box3().setFromObject(group)); });
      if (!bounds.isEmpty()) {
        const center = bounds.getCenter(new Vector3());
        const radius = Math.max(bounds.getSize(new Vector3()).length() / 2, 1);
        const vertical = (camera.fov * Math.PI) / 180;
        const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * camera.aspect);
        const distance = radius / Math.sin(Math.min(vertical, horizontal) / 2) * 1.2;
        camera.position.copy(center).add(new Vector3(1, .65, 1.1).normalize().multiplyScalar(distance));
        controls.target.copy(center); controls.update(); invalidate(); return;
      }
    }
    camera.position.set(24, 14, 28);
    controls.target.set(0, 3, 0);
    controls.update();
    invalidate();
  }, [reset, camera, controls, invalidate, autoFit, componentGroups]);

  useEffect(() => {
    if (!zoom) return;
    camera.position
      .sub(controls.target)
      .multiplyScalar(zoom > 0 ? 0.8 : 1.25)
      .add(controls.target);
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

    // Measure the rendered part so offsets and parameter previews stay aligned.
    group.updateWorldMatrix(true, true);
    const bounds = new Box3().setFromObject(group);
    if (bounds.isEmpty() || !(camera instanceof PerspectiveCamera)) return;
    const center = bounds.getCenter(new Vector3());
    const radius = Math.max(bounds.getSize(new Vector3()).length() / 2, 0.25);
    const verticalFov = (camera.fov * Math.PI) / 180;
    const horizontalFov =
      2 * Math.atan(Math.tan(verticalFov / 2) * camera.aspect);
    const distance = Math.max(
      (radius / Math.sin(Math.min(verticalFov, horizontalFov) / 2)) * 1.15,
      2,
    );
    const direction = camera.position.clone().sub(controls.target);
    if (direction.lengthSq() === 0) direction.set(1, 0.6, 1.2);
    direction.normalize();

    // A one-time, immediate move also respects reduced-motion preferences.
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(direction, distance);
    camera.far = Math.max(camera.far, distance + radius * 2);
    camera.updateProjectionMatrix();
    controls.update();
    invalidate();
  }, [focus, session, componentGroups, camera, controls, invalidate]);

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
}: {
  a: [number, number, number];
  b: [number, number, number];
  r: number;
  color: string;
  ghost: boolean;
  dimmed?: boolean;
  focused?: boolean;
}) {
  const { mid, q, length } = useMemo(() => {
    const start = new Vector3(...a),
      end = new Vector3(...b),
      d = end.clone().sub(start);
    return {
      mid: start.clone().add(end).multiplyScalar(0.5),
      q: new Quaternion().setFromUnitVectors(
        new Vector3(0, 1, 0),
        d.clone().normalize(),
      ),
      length: d.length(),
    };
  }, [...a, ...b]);
  return (
    <mesh position={mid} quaternion={q}>
      <cylinderGeometry args={[r, r, length, 8]} />
      <meshStandardMaterial
        color={color}
        emissive={focused ? "#087b94" : "#000000"}
        emissiveIntensity={focused ? 0.35 : 0}
        transparent={ghost || dimmed}
        opacity={ghost ? 0.25 : dimmed ? 0.1 : 1}
        depthWrite={!ghost && !dimmed}
      />
      {focused && !ghost && (
        <mesh renderOrder={5}>
          <cylinderGeometry args={[r * 1.02, r * 1.02, length, 8]} />
          <meshBasicMaterial
            color="#006d85"
            wireframe
            depthTest={false}
            depthWrite={false}
          />
        </mesh>
      )}
    </mesh>
  );
}
function Part({
  component,
  parameters,
  selected,
  ghost = false,
  dimmed = false,
  focused = false,
  onSelect,
}: {
  component: ModelComponent;
  parameters: Parameters;
  selected: boolean;
  ghost?: boolean;
  dimmed?: boolean;
  focused?: boolean;
  onSelect: (id: string) => void;
}) {
  const p = parameters,
    c = component,
    scale = 0.2,
    x = (c.x + p.offsetX / 1000) * scale,
    z = (c.z + p.offsetZ / 1000) * scale;
  const color = ghost
    ? "#a7bbd0"
    : selected
      ? "#40b7cf"
      : p.material === "Structural steel"
        ? "#537795"
        : "#b0becd";
  const geometry = () => {
    if (c.kind === "arch") {
      const segments = [];
      for (let i = 0; i < 24; i++) {
        const ax = -p.length / 2 + (i * p.length) / 24,
          bx = ax + p.length / 24,
          ay = 1 + p.height * (1 - ((2 * ax) / p.length) ** 2),
          by = 1 + p.height * (1 - ((2 * bx) / p.length) ** 2);
        segments.push(
          <Bar
            key={i}
            a={[ax * scale, ay * scale, 0]}
            b={[bx * scale, by * scale, 0]}
            r={(p.width * scale) / 2}
            color={color}
            ghost={ghost}
            dimmed={dimmed}
            focused={focused}
          />,
        );
      }
      return segments;
    }
    if (c.kind === "truss") {
      return (
        <>
          <Bar
            a={[(-p.length * scale) / 2, 4, 0]}
            b={[(p.length * scale) / 2, 4, 0]}
            r={(p.width * scale) / 2}
            color={color}
            ghost={ghost}
            dimmed={dimmed}
            focused={focused}
          />
          <Bar
            a={[(-p.length * scale) / 2, 4 + p.height * scale, 0]}
            b={[(p.length * scale) / 2, 4 + p.height * scale, 0]}
            r={(p.width * scale) / 2}
            color={color}
            ghost={ghost}
            dimmed={dimmed}
            focused={focused}
          />
          {Array.from({ length: 10 }, (_, i) => (
            <Bar
              key={i}
              a={[
                (i / 10 - 0.5) * p.length * scale,
                4 + (i % 2) * p.height * scale,
                0,
              ]}
              b={[
                ((i + 1) / 10 - 0.5) * p.length * scale,
                4 + ((i + 1) % 2) * p.height * scale,
                0,
              ]}
              r={p.width * scale * 0.3}
              color={color}
              ghost={ghost}
              dimmed={dimmed}
              focused={focused}
            />
          ))}
        </>
      );
    }
    const y =
      c.kind === "deck"
        ? 4.2
        : c.kind === "bearing"
          ? 3.85
          : c.kind === "girder"
            ? 3.9 - (p.height * scale) / 2
            : (p.height * scale) / 2;
    return (
      <mesh position={[0, y, 0]}>
        <boxGeometry
          args={[p.length * scale, p.height * scale, p.width * scale]}
        />
        <meshStandardMaterial
          color={color}
          emissive={focused ? "#087b94" : "#000000"}
          emissiveIntensity={focused ? 0.35 : 0}
          roughness={0.65}
          metalness={p.material === "Structural steel" ? 0.3 : 0}
          transparent={ghost || dimmed}
          opacity={ghost ? 0.22 : dimmed ? 0.1 : 1}
          depthWrite={!ghost && !dimmed}
        />
        {selected && !ghost && (
          <mesh renderOrder={focused ? 5 : 0}>
            <boxGeometry
              args={[
                p.length * scale * 1.003,
                p.height * scale * 1.003,
                p.width * scale * 1.003,
              ]}
            />
            <meshBasicMaterial
              color="#065a77"
              wireframe
              depthTest={!focused}
              depthWrite={!focused}
            />
          </mesh>
        )}
      </mesh>
    );
  };
  return (
    <group
      position={[x, 0, z]}
      onClick={(e) => {
        if (!ghost) {
          e.stopPropagation();
          onSelect(c.id);
        }
      }}
    >
      {geometry()}
    </group>
  );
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
      const x = (((i * 73) % 701) / 700 - 0.5) * length * 0.2,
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
}) {
  const { t } = useLanguage();
  // Match the canvas to the page theme so the viewer is not a bright block in dark mode.
  const { dark } = useTheme();
  const muted = mutedCanvas || dark;
  const [reset, setReset] = useState(0),
    [zoom, setZoom] = useState(0),
    [rotation, setRotation] = useState(0);
  const componentGroups = useRef(new Map<string, Group>());
  const focusedId =
    !suppressSelection &&
    session.status !== "idle" &&
    focus?.componentId === session.selected &&
    session.components.some(
      (part) => part.id === session.selected && part.stage <= session.stage,
    )
      ? session.selected
      : undefined;
  return (
    <div className="m-scene">
      <div className="m-scene-tools">
        <button
          onClick={() => setRotation((v) => v + 1)}
          aria-label={t("旋转模型 20 度")}
        >
          ↻
        </button>
        <button
          onClick={() => setZoom((v) => Math.abs(v) + 1)}
          aria-label={t("放大模型")}
        >
          ＋
        </button>
        <button
          onClick={() => setZoom((v) => -Math.abs(v) - 1)}
          aria-label={t("缩小模型")}
        >
          −
        </button>
        <button onClick={() => setReset((v) => v + 1)} aria-label={t("重置视角")}>
          {t("重置")}</button>
      </div>
      <ViewBoundary label={t("建模视图")}>
        <Canvas
          frameloop="demand"
          camera={{ position: [24, 14, 28], fov: mutedCanvas ? 23 : 30, near: 0.1, far: 500 }}
          dpr={[1, 1.5]}
          fallback={
            <StateCard
              kind="error"
              title={t("WebGL 不可用")}
              description={t("仍可使用组件树和参数表。请开启浏览器硬件加速。")}
            />
          }
        >
          <color attach="background" args={[mutedCanvas ? "#252b30" : muted ? "#344252" : "#edf2f6"]} />
          <ambientLight intensity={1.4} />
          <directionalLight position={[12, 22, 12]} intensity={2.2} />
          <directionalLight position={[-10, 6, -12]} intensity={0.8} />
          <gridHelper args={[75, 50, mutedCanvas ? "#565e64" : muted ? "#627385" : "#becbd7", mutedCanvas ? "#353e44" : muted ? "#485969" : "#dce4eb"]} />
          {showCloud && <SampleCloud length={length} />}
          <group>
            {session.components
              .filter((c) => c.stage <= session.stage)
              .map((c) => (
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
                      selected={!suppressSelection && session.selected === c.id}
                      dimmed={!!focusedId && focusedId !== c.id}
                      focused={focusedId === c.id}
                      onSelect={onSelect}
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
              ))}
          </group>
          <ModelControls
            reset={reset}
            zoom={zoom}
            rotation={rotation}
            focus={focus}
            session={session}
            componentGroups={componentGroups}
            autoFit={autoFit}
          />
          <Refresh value={[session, preview, showCloud, focusedId]} />
        </Canvas>
      </ViewBoundary>
      <div className="m-axis" aria-label={t("模型坐标：X 纵向，Y 竖向，Z 横向")}>
        <span>X</span>
        <span>Y</span>
        <span>Z</span>
      </div>
      <div className="m-scene-note">
        {t("示意几何 · ")}{showCloud ? t("合成参考点 · ") : ""}{t("非实测重建 / 非物理求解")}</div>
    </div>
  );
}
