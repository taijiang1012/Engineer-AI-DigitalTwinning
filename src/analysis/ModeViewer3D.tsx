import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Eye, EyeOff, Pause, Play, RotateCcw } from "lucide-react";
import { useLanguage } from "../design/Language";
import type { MeshData } from "./types";
import { formatDeflectionWithUnit, type UnitInfo } from "./units";
import type { SensorMarker3D } from "./measured";

type ViewPreset = "elevation" | "plan" | "perspective";

/** Map normalized displacement [0,1] -> RGB (blue -> cyan -> yellow -> red). */
function dispColor(t: number, out: [number, number, number]): void {
  const v = Math.max(0, Math.min(1, t));
  let r = 0;
  let g = 0;
  let b = 0;
  if (v < 0.33) {
    const k = v / 0.33;
    r = 0.1 + 0.0 * k;
    g = 0.35 + 0.55 * k;
    b = 0.92 - 0.02 * k;
  } else if (v < 0.67) {
    const k = (v - 0.33) / 0.34;
    r = 0.1 + 0.9 * k;
    g = 0.9 - 0.08 * k;
    b = 0.9 - 0.85 * k;
  } else {
    const k = (v - 0.67) / 0.33;
    r = 1.0 - 0.05 * k;
    g = 0.82 - 0.68 * k;
    b = 0.05 + 0.1 * k;
  }
  out[0] = r;
  out[1] = g;
  out[2] = b;
}

function getThemeColors() {
  const isDark =
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-theme") === "dark";
  return {
    bg: isDark ? 0x0b1524 : 0xf4f7fb,
    outline: isDark ? 0x4b607a : 0x94a3b8,
    gridMain: isDark ? 0x26384f : 0xcbd5e1,
    gridSub: isDark ? 0x162438 : 0xe2e8f0,
    isDark,
  };
}

export interface SharedCameraState {
  pos: [number, number, number];
  target: [number, number, number];
  version: number;
  source: string;
}

export interface ModeViewer3DProps {
  mesh: MeshData;
  /** Displacement array Float32Array(nodeCount * 3) in model units. */
  displacement?: Float32Array;
  /** Static deflection mode disables oscillating negative half-cycle. */
  isStatic?: boolean;
  /** Title overlay inside canvas header. */
  title?: string;
  /** Optional subtitle badge (e.g. frequency or MAC). */
  badge?: string;
  /** Compact height for side-by-side comparison. */
  height?: number;
  /** Optional controlled play state for synchronizing dual viewers. */
  playing?: boolean;
  onTogglePlay?: () => void;
  /** Shared animation clock ref (in seconds) for synchronized dual playback. */
  sharedPhaseRef?: React.MutableRefObject<number>;
  /** Shared camera ref for synchronized OrbitControls across side-by-side viewers. */
  sharedCameraRef?: React.MutableRefObject<SharedCameraState | null>;
  /** Unique viewer identifier used to avoid self-echoing camera updates. */
  cameraSyncId?: string;
  /** Whether camera synchronization is currently active. */
  syncCamera?: boolean;
  /** Optional 3D sensor markers overlaid on the mesh (e.g. from MeasuredCompareView). */
  sensors?: SensorMarker3D[];
  /** Optional unit metadata used to format static displacement legends. */
  units?: UnitInfo | null;
}

export default function ModeViewer3D({
  mesh,
  displacement,
  isStatic = false,
  title,
  badge,
  height = 420,
  playing: controlledPlaying,
  onTogglePlay,
  sharedPhaseRef,
  sharedCameraRef,
  cameraSyncId = "viewer",
  syncCamera = false,
  sensors,
  units,
}: ModeViewer3DProps) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const pick = (zh: string, e: string) => (en ? e : zh);
  const hostRef = useRef<HTMLDivElement>(null);

  const [localPlaying, setLocalPlaying] = useState(!isStatic);
  const playing = controlledPlaying ?? localPlaying;
  const togglePlay = onTogglePlay ?? (() => setLocalPlaying((p) => !p));
  const [showOutline, setShowOutline] = useState(true);
  const [scaleMult, setScaleMult] = useState(1.0);
  const [preset, setPreset] = useState<ViewPreset>("perspective");

  // Compute max displacement magnitude and auto scale once per displacement buffer.
  const { maxDisp, autoScale } = useMemo(() => {
    if (!displacement || displacement.length === 0) {
      return { maxDisp: 0, autoScale: 1 };
    }
    let m = 0;
    const n = mesh.nodeCount;
    for (let i = 0; i < n; i++) {
      const dx = displacement[i * 3];
      const dy = displacement[i * 3 + 1];
      const dz = displacement[i * 3 + 2];
      const mag = dx * dx + dy * dy + dz * dz;
      if (mag > m) m = mag;
    }
    const maxMag = Math.sqrt(m);
    const target = mesh.bounds.diag * (isStatic ? 0.05 : 0.08);
    const auto = maxMag > 1e-12 ? target / maxMag : 1;
    return { maxDisp: maxMag, autoScale: auto };
  }, [mesh.nodeCount, mesh.bounds.diag, displacement, isStatic]);

  // Keep live refs so the animation loop reads latest state without recreating the scene.
  const stateRef = useRef({
    playing,
    showOutline,
    scaleMult,
    autoScale,
    maxDisp,
    isStatic,
    displacement,
    syncCamera,
    cameraSyncId,
  });
  stateRef.current = {
    playing,
    showOutline,
    scaleMult,
    autoScale,
    maxDisp,
    isStatic,
    displacement,
    syncCamera,
    cameraSyncId,
  };

  const cameraApiRef = useRef<((p: ViewPreset) => void) | null>(null);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const theme = getThemeColors();
    const width = container.clientWidth || 640;
    const h = container.clientHeight || height;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(theme.bg);

    const cx = mesh.bounds.center[0];
    const cy = mesh.bounds.center[1];
    const cz = mesh.bounds.center[2];
    const diag = mesh.bounds.diag || 1000;

    // Abaqus (x, y, z) -> Three.js (x, z, -y) with center subtracted
    const mapPos = (x: number, y: number, z: number): [number, number, number] => [
      x - cx,
      z - cz,
      -(y - cy),
    ];

    const camera = new THREE.PerspectiveCamera(40, width / h, diag * 0.005, diag * 20);
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, h);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 0, 0);

    let applyingSharedCam = false;
    let lastCamVersion = sharedCameraRef?.current?.version ?? 0;

    const pushCamera = () => {
      if (!sharedCameraRef || applyingSharedCam || !stateRef.current.syncCamera) return;
      const nextVer = (sharedCameraRef.current?.version ?? 0) + 1;
      lastCamVersion = nextVer;
      sharedCameraRef.current = {
        pos: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
        version: nextVer,
        source: stateRef.current.cameraSyncId,
      };
    };

    const setCameraPreset = (p: ViewPreset) => {
      if (p === "elevation") {
        camera.position.set(0, diag * 0.04, diag * 1.15);
      } else if (p === "plan") {
        camera.position.set(0, diag * 1.15, diag * 0.02);
      } else {
        camera.position.set(diag * 0.62, diag * 0.38, diag * 0.85);
      }
      controls.target.set(0, 0, 0);
      controls.update();
      pushCamera();
    };
    cameraApiRef.current = setCameraPreset;
    setCameraPreset("perspective");
    controls.addEventListener("change", pushCamera);

    // Lights
    scene.add(new THREE.AmbientLight(0xffffff, 0.72));
    const dir = new THREE.DirectionalLight(0xffffff, 0.65);
    dir.position.set(diag, diag * 1.5, diag);
    scene.add(dir);

    // Subtle ground grid beneath lowest point
    const minYThree = mesh.bounds.min[2] - cz;
    const grid = new THREE.GridHelper(diag * 1.4, 24, theme.gridMain, theme.gridSub);
    grid.position.y = minYThree - diag * 0.02;
    scene.add(grid);

    // Base rest coordinates in Three.js space
    const n = mesh.nodeCount;
    const basePos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const [tx, ty, tz] = mapPos(
        mesh.nodeCoords[i * 3],
        mesh.nodeCoords[i * 3 + 1],
        mesh.nodeCoords[i * 3 + 2],
      );
      basePos[i * 3] = tx;
      basePos[i * 3 + 1] = ty;
      basePos[i * 3 + 2] = tz;
    }

    // Shared deformed position & color buffers (only 1 buffer pair for current mode!)
    const posAttr = new THREE.BufferAttribute(new Float32Array(basePos), 3);
    const colAttr = new THREE.BufferAttribute(new Float32Array(n * 3), 3);

    // Initialize neutral colors
    for (let i = 0; i < n; i++) {
      colAttr.array[i * 3] = 0.2;
      colAttr.array[i * 3 + 1] = 0.6;
      colAttr.array[i * 3 + 2] = 0.95;
    }

    // Beams (LineSegments)
    let beamLine: THREE.LineSegments | null = null;
    if (mesh.beamIndices.length > 0) {
      const beamGeo = new THREE.BufferGeometry();
      beamGeo.setAttribute("position", posAttr);
      beamGeo.setAttribute("color", colAttr);
      beamGeo.setIndex(new THREE.BufferAttribute(mesh.beamIndices, 1));
      const beamMat = new THREE.LineBasicMaterial({ vertexColors: true, linewidth: 2 });
      beamLine = new THREE.LineSegments(beamGeo, beamMat);
      scene.add(beamLine);
    }

    // Shells (Mesh + crisp edges)
    let shellMesh: THREE.Mesh | null = null;
    let shellEdges: THREE.LineSegments | null = null;
    if (mesh.shellTriIndices.length > 0) {
      const shellGeo = new THREE.BufferGeometry();
      shellGeo.setAttribute("position", posAttr);
      shellGeo.setAttribute("color", colAttr);
      shellGeo.setIndex(new THREE.BufferAttribute(mesh.shellTriIndices, 1));
      const shellMat = new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.72,
        depthWrite: true,
      });
      shellMesh = new THREE.Mesh(shellGeo, shellMat);
      scene.add(shellMesh);

      if (mesh.shellEdgeIndices.length > 0) {
        const edgeGeo = new THREE.BufferGeometry();
        edgeGeo.setAttribute("position", posAttr);
        edgeGeo.setIndex(new THREE.BufferAttribute(mesh.shellEdgeIndices, 1));
        const edgeMat = new THREE.LineBasicMaterial({
          color: theme.isDark ? 0x1e293b : 0x334155,
          transparent: true,
          opacity: 0.35,
        });
        shellEdges = new THREE.LineSegments(edgeGeo, edgeMat);
        scene.add(shellEdges);
      }
    }

    // Undeformed wireframe outline
    const outlineGroup = new THREE.Group();
    const outlineMat = new THREE.LineBasicMaterial({
      color: theme.outline,
      transparent: true,
      opacity: 0.28,
    });
    if (mesh.beamIndices.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(basePos, 3));
      g.setIndex(new THREE.BufferAttribute(mesh.beamIndices, 1));
      outlineGroup.add(new THREE.LineSegments(g, outlineMat));
    }
    if (mesh.shellEdgeIndices.length > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(basePos, 3));
      g.setIndex(new THREE.BufferAttribute(mesh.shellEdgeIndices, 1));
      outlineGroup.add(new THREE.LineSegments(g, outlineMat));
    }
    scene.add(outlineGroup);

    // Optional sensor markers overlay
    const sensorGroup = new THREE.Group();
    const sensorGeos: THREE.BufferGeometry[] = [];
    const sensorMats: THREE.Material[] = [];
    if (sensors && sensors.length > 0) {
      const markerRadius = Math.max(diag * 0.012, 0.5);
      const geo = new THREE.SphereGeometry(markerRadius, 14, 12);
      sensorGeos.push(geo);
      for (const s of sensors) {
        const color =
          s.status === "error"
            ? 0xef4444
            : s.status === "warn"
              ? 0xf59e0b
              : 0x22c55e;
        const mat = new THREE.MeshBasicMaterial({ color });
        sensorMats.push(mat);
        const dot = new THREE.Mesh(geo, mat);
        const [tx, ty, tz] = mapPos(s.position[0], s.position[1], s.position[2]);
        dot.position.set(tx, ty, tz);
        dot.userData = { sensorName: s.name };
        sensorGroup.add(dot);
      }
      scene.add(sensorGroup);
    }

    // Observe theme changes
    const observer = new MutationObserver(() => {
      const tc = getThemeColors();
      scene.background = new THREE.Color(tc.bg);
      outlineMat.color.setHex(tc.outline);
      if (shellEdges) {
        (shellEdges.material as THREE.LineBasicMaterial).color.setHex(
          tc.isDark ? 0x1e293b : 0x334155,
        );
      }
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    // Resize observer
    const ro = new ResizeObserver(() => {
      const w = container.clientWidth || 640;
      const nh = container.clientHeight || height;
      camera.aspect = w / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(w, nh);
    });
    ro.observe(container);

    // Animation loop
    let raf = 0;
    let lastTime = performance.now();
    let localPhase = 0;
    const rgb: [number, number, number] = [0, 0, 0];

    const animate = (now: number) => {
      raf = requestAnimationFrame(animate);
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;
      const st = stateRef.current;

      outlineGroup.visible = st.showOutline;

      if (st.playing && !st.isStatic) {
        if (sharedPhaseRef) {
          localPhase = sharedPhaseRef.current;
        } else {
          localPhase += dt * 2.2;
        }
      }

      const disp = st.displacement;
      const factor = st.isStatic
        ? st.autoScale * st.scaleMult
        : st.playing
          ? Math.sin(localPhase) * st.autoScale * st.scaleMult
          : Math.max(0.75, Math.abs(Math.sin(localPhase || Math.PI / 2))) * st.autoScale * st.scaleMult;

      const posArr = posAttr.array as Float32Array;
      const colArr = colAttr.array as Float32Array;
      const invMax = st.maxDisp > 1e-12 ? 1 / st.maxDisp : 0;

      if (disp && disp.length >= n * 3) {
        const ampRatio = st.isStatic ? 1 : Math.abs(factor / (st.autoScale * st.scaleMult || 1));
        for (let i = 0; i < n; i++) {
          const o = i * 3;
          const u1 = disp[o];
          const u2 = disp[o + 1];
          const u3 = disp[o + 2];
          // Map displacement (u1, u2, u3) -> Three.js (u1, u3, -u2)
          posArr[o] = basePos[o] + u1 * factor;
          posArr[o + 1] = basePos[o + 1] + u3 * factor;
          posArr[o + 2] = basePos[o + 2] - u2 * factor;

          const mag = Math.sqrt(u1 * u1 + u2 * u2 + u3 * u3) * invMax;
          // Keep full mode color distribution visible even near zero-crossing by blending
          const cVal = mag * (0.45 + 0.55 * ampRatio);
          dispColor(cVal, rgb);
          colArr[o] = rgb[0];
          colArr[o + 1] = rgb[1];
          colArr[o + 2] = rgb[2];
        }
      } else {
        posArr.set(basePos);
        for (let i = 0; i < n; i++) {
          const o = i * 3;
          colArr[o] = 0.28;
          colArr[o + 1] = 0.62;
          colArr[o + 2] = 0.92;
        }
      }

      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;

      if (st.syncCamera && sharedCameraRef?.current) {
        const sc = sharedCameraRef.current;
        if (sc.source !== st.cameraSyncId && sc.version !== lastCamVersion) {
          applyingSharedCam = true;
          camera.position.set(sc.pos[0], sc.pos[1], sc.pos[2]);
          controls.target.set(sc.target[0], sc.target[1], sc.target[2]);
          controls.update();
          lastCamVersion = sc.version;
          applyingSharedCam = false;
        }
      }
      controls.update();
      renderer.render(scene, camera);
    };

    raf = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(raf);
      controls.removeEventListener("change", pushCamera);
      ro.disconnect();
      observer.disconnect();
      controls.dispose();
      renderer.dispose();
      if (beamLine) {
        beamLine.geometry.dispose();
        (beamLine.material as THREE.Material).dispose();
      }
      if (shellMesh) {
        shellMesh.geometry.dispose();
        (shellMesh.material as THREE.Material).dispose();
      }
      if (shellEdges) {
        shellEdges.geometry.dispose();
        (shellEdges.material as THREE.Material).dispose();
      }
      outlineMat.dispose();
      for (const g of sensorGeos) g.dispose();
      for (const m of sensorMats) m.dispose();
    };
  }, [mesh, height, sharedPhaseRef, sensors]);

  const changePreset = (p: ViewPreset) => {
    setPreset(p);
    cameraApiRef.current?.(p);
  };

  return (
    <div className="ar-viewer">
      <div className="ar-viewer-head">
        <div className="ar-viewer-title">
          <strong>{title || pick("三维有限元振型", "3D FE Mode Shape")}</strong>
          {badge && <span className="ar-badge">{badge}</span>}
        </div>
        <div className="ar-viewer-presets" role="group" aria-label={pick("视角切换", "Camera views")}>
          {([
            ["elevation", "立面", "Elevation"],
            ["plan", "平面", "Plan"],
            ["perspective", "透视", "Perspective"],
          ] as const).map(([key, zh, en]) => (
            <button
              key={key}
              type="button"
              className={preset === key ? "active" : undefined}
              onClick={() => changePreset(key)}
            >
              {pick(zh, en)}
            </button>
          ))}
        </div>
      </div>

      <div className="ar-viewer-canvas" ref={hostRef} style={{ height }} />

      <div className="ar-viewer-bar">
        <div className="ar-viewer-controls">
          {!isStatic && (
            <button
              type="button"
              className="ar-icon-btn"
              onClick={togglePlay}
              title={playing ? pick("暂停动画", "Pause") : pick("播放动画", "Play")}
            >
              {playing ? <Pause size={14} /> : <Play size={14} />}
              <span>{playing ? pick("暂停", "Pause") : pick("播放", "Play")}</span>
            </button>
          )}
          <button
            type="button"
            className={"ar-icon-btn" + (showOutline ? " active" : "")}
            onClick={() => setShowOutline((v) => !v)}
            title={pick("变形前轮廓", "Undeformed outline")}
          >
            {showOutline ? <Eye size={14} /> : <EyeOff size={14} />}
            <span>{pick("原轮廓", "Outline")}</span>
          </button>
          <label className="ar-scale-control">
            <span>{pick("放大", "Scale")} {scaleMult.toFixed(1)}×</span>
            <input
              type="range"
              min={0.2}
              max={4}
              step={0.1}
              value={scaleMult}
              onChange={(e) => setScaleMult(Number(e.target.value))}
            />
          </label>
          <button
            type="button"
            className="ar-icon-btn"
            onClick={() => {
              setScaleMult(1.0);
              changePreset("perspective");
            }}
            title={pick("重置视角", "Reset view")}
          >
            <RotateCcw size={13} />
          </button>
        </div>
        <div className="ar-legend" aria-label={pick("位移幅值图例", "Displacement legend")}>
          <span>0</span>
          <div className="ar-legend-bar" />
          <span>
            {maxDisp > 0
              ? isStatic
                ? formatDeflectionWithUnit(maxDisp, units, undefined, en)
                : maxDisp.toFixed(maxDisp < 0.1 ? 4 : 3)
              : "—"}
          </span>
        </div>
      </div>
    </div>
  );
}
