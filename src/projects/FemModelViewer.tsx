import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { unzipSync } from "fflate";
import { Box, Eye, EyeOff, Grid3X3, Maximize, Minimize, RotateCcw, Triangle, X } from "lucide-react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { useLanguage } from "../design/Language";
import { fem } from "../setup/connector";
import {
  buildInpGeometry, InpError, parseInp,
  type InpComponent, type InpGeometryPart, type InpModel, type InpWarning,
} from "./inpModel";
import "./femModelViewer.css";

interface Props {
  taskName: string;
  connectorKey: string;
  runId: string;
  modelSha256?: string | null;
  names?: Record<string, string>;
  units?: string;
}

const views = [
  ["3d", "三维", "3D"], ["elevation", "立面", "Elevation"],
  ["plan", "平面", "Plan"], ["end", "端面", "End"],
] as const;
type View = typeof views[number][0];
type Copy = (zh: string, en: string) => string;

// Work in deck coordinates. Project the longest horizontal axis onto the plane
// normal to gravity, and fit to the rendered skins (including eccentric sections).
function modelFrame(model: InpModel, parts: InpGeometryPart[]) {
  const up = new THREE.Vector3(...model.up);
  const span = model.bounds.max.map((v, i) => v - model.bounds.min[i]);
  const axes = [0, 1, 2].map(i => new THREE.Vector3().setComponent(i, 1).projectOnPlane(up));
  const along = axes.reduce((best, axis, i) =>
    axis.lengthSq() > 1e-8 && (best < 0 || span[i] * axis.length() > span[best] * axes[best].length()) ? i : best, -1);
  const x = axes[along].normalize();
  const y = up.clone().cross(x).normalize();
  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  for (const part of parts) {
    const p = part.positions.length ? part.positions : part.lines;
    for (let i = 0; i < p.length; i += 3) {
      point.fromArray(p, i);
      box.expandByPoint(point.set(point.dot(x), point.dot(y), point.dot(up)));
    }
  }
  const size = box.getSize(new THREE.Vector3());
  if (box.isEmpty() || !Number.isFinite(size.length()) || !size.length()) {
    throw new InpError("文件中没有可显示的单元。", "No displayable elements in this file.");
  }
  const center = box.getCenter(new THREE.Vector3()).applyMatrix4(new THREE.Matrix4().makeBasis(x, y, up));
  return { x, y, up, size, center };
}

function readDeck(bytes: Uint8Array, file: string, sha: string) {
  const expected = file.replace(/^model\//i, "");
  const archive = unzipSync(bytes, {
    filter: ({ name }) => /^model\/[^/]+\.inp$/i.test(name) && (!expected || name.slice(6) === expected),
  });
  const entries = Object.keys(archive);
  if (entries.length !== 1) {
    throw new InpError("模型包中找不到唯一对应的 INP 文件。", "Could not identify a single matching INP file in the package.");
  }
  const path = entries[0];
  const model = parseInp(new TextDecoder().decode(archive[path]));
  const { parts, warnings } = buildInpGeometry(model);
  return {
    model, parts, file: path.slice(6), sha, frame: modelFrame(model, parts),
    warnings: [...model.warnings, ...warnings],
  };
}
type Deck = ReturnType<typeof readDeck>;

export default function FemModelViewer(props: Props) {
  // Changing versions discards the old scene and selection immediately.
  return <ModelRequest key={JSON.stringify([props.taskName, props.runId, props.modelSha256])} {...props} />;
}

function ModelRequest({ taskName, runId, modelSha256, connectorKey, names, units }: Props) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const copy: Copy = (zh, enText) => en ? enText : zh;
  const [deck, setDeck] = useState<Deck>();
  const [error, setError] = useState<InpWarning>();
  const [attempt, setAttempt] = useState(0);
  const key = useRef(connectorKey);
  key.current = connectorKey;

  useEffect(() => {
    let active = true;
    async function load() {
      // Skip a mount that React immediately tears down in Strict Mode.
      await Promise.resolve();
      if (!active) return;
      const pkg = await fem.solvePackage(key.current, taskName, runId);
      if (!active) return;
      if ((runId && pkg.runId && pkg.runId !== runId) ||
          (modelSha256 && pkg.modelSha256 && pkg.modelSha256.toLowerCase() !== modelSha256.toLowerCase())) {
        throw new InpError("模型版本已变化，请刷新任务。", "The model version changed. Refresh the task.");
      }
      const buffer = await pkg.blob.arrayBuffer();
      if (active) setDeck(readDeck(new Uint8Array(buffer), pkg.modelFile, pkg.modelSha256));
    }
    load().catch(err => {
      if (active) setError(err instanceof InpError ? err : {
        zh: "无法读取模型包。请检查本地助手和模型文件。", en: "Could not load the model package. Check the local assistant and model file.",
      });
    });
    return () => { active = false; };
  }, [taskName, runId, modelSha256, attempt]);

  if (deck) return <ModelView deck={deck} names={names} units={units} copy={copy} />;
  return (
    <div className="fmv fmv-status" data-testid="fem-model-viewer" data-state={error ? "error" : "loading"}>
      {error ? <>
        <span role="alert">{copy(error.zh, error.en)}</span>
        <button type="button" onClick={() => { setError(undefined); setAttempt(n => n + 1); }}>
          <RotateCcw />{copy("重试", "Retry")}
        </button>
      </> : <span role="status">{copy("正在读取模型…", "Loading model…")}</span>}
    </div>
  );
}

function themeColors(host: HTMLElement, count: number) {
  const style = getComputedStyle(host);
  const color = (name: string) => new THREE.Color(style.getPropertyValue("--wb-" + name).trim());
  const tone = color("note").getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace);
  // Vary hue and lightness around the workbench's neutral blue-grey.
  const shifts = [0.035, -0.1, -0.45, 0.085, -0.21, -0.5, 0.16, -0.035];
  const parts = Array.from({ length: count }, (_, i) =>
    new THREE.Color().setHSL(tone.h + shifts[i % shifts.length], 0.21 + (i % 2) * 0.07,
      0.30 + tone.l * 0.32 + (i % 3) * 0.08, THREE.SRGBColorSpace));
  return { parts, highlight: color("gold"), ink: color("text"), marker: color("accent"), surface: color("panel") };
}
type Colors = ReturnType<typeof themeColors>;

function makeGeometry(positions: Float32Array, indices?: Uint32Array) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  if (indices) geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  return geometry;
}

function createScene(canvas: HTMLCanvasElement, compass: SVGSVGElement, deck: Deck,
  onPick: (index: number | null) => void, onOrbit: () => void) {
  let renderer: THREE.WebGLRenderer;
  try {
    const context = canvas.getContext("webgl2", { antialias: true, alpha: true });
    if (!context) return null;
    renderer = new THREE.WebGLRenderer({ canvas, context, antialias: true, alpha: true });
  } catch { return null; }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  const { x, y, up, center, size } = deck.frame;
  const diagonal = size.length();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001 * diagonal, 6 * diagonal);
  camera.up.copy(up);
  camera.position.copy(center).addScaledVector(y, -2 * diagonal);
  const controls = new OrbitControls(camera, canvas);
  controls.minZoom = 0.1;
  controls.maxZoom = 500;
  controls.zoomToCursor = true;
  const sky = new THREE.HemisphereLight(undefined, undefined, 1.45);
  sky.position.copy(up);
  sky.groundColor.multiplyScalar(0.68);
  const key = new THREE.DirectionalLight(undefined, 2.8);
  key.position.copy(up).addScaledVector(y, -0.43).addScaledVector(x, 0.7);
  const fill = new THREE.DirectionalLight(undefined, 1.25);
  fill.position.copy(y).sub(x);
  scene.add(sky, key, fill);

  const objects = deck.parts.map(({ positions, indices, edges, lines }, index) => {
    const body = lines.length
      ? new THREE.LineSegments(makeGeometry(lines), new THREE.LineBasicMaterial())
      : new THREE.Mesh(makeGeometry(positions, indices), new THREE.MeshStandardMaterial({
          side: THREE.DoubleSide, flatShading: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
        }));
    body.userData.index = index;
    const mesh = new THREE.LineSegments(makeGeometry(edges), new THREE.LineBasicMaterial({
      transparent: true, opacity: 0.68, depthWrite: false,
    }));
    scene.add(body, mesh);
    return { body, mesh };
  });
  const supports = new Float32Array(deck.model.supports.length * 3);
  deck.model.supports.forEach(({ node }, i) => supports.set(deck.model.nodes.get(node)!, i * 3));
  // A single screen-sized symbol per constrained node, independent of model units.
  const symbol = document.createElement("canvas");
  symbol.width = symbol.height = 64;
  const pen = symbol.getContext("2d")!;
  pen.lineWidth = 5;
  pen.lineJoin = "round";
  pen.moveTo(32, 6);
  pen.lineTo(59, 54);
  pen.lineTo(5, 54);
  pen.closePath();
  let markerTheme: Colors | undefined;
  const texture = new THREE.CanvasTexture(symbol);
  texture.colorSpace = THREE.SRGBColorSpace;
  const markers = new THREE.Points(makeGeometry(supports), new THREE.PointsMaterial({
    map: texture, size: 19, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true,
  }));
  markers.renderOrder = 2;
  scene.add(markers);

  let raf = 0;
  function draw() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      renderer.render(scene, camera);
      // Project the INP's global axes, including in non-Z-up models.
      const matrix = camera.matrixWorldInverse.elements;
      Array.from(compass.children).forEach((g, i) => {
        const dx = matrix[i * 4], dy = -matrix[i * 4 + 1];
        g.setAttribute("opacity", Math.hypot(dx, dy) < 0.15 ? "0" : "1");
        g.children[0].setAttribute("x2", String(22 * dx));
        g.children[0].setAttribute("y2", String(22 * dy));
        g.children[1].setAttribute("x", String(32 * dx));
        g.children[1].setAttribute("y", String(32 * dy));
      });
    });
  }
  controls.addEventListener("change", draw);

  // Keep zoom independent of the canvas aspect ratio when resizing or going fullscreen.
  let projectedWidth = 0, projectedHeight = 0;
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    const scale = Math.max(projectedWidth / (w * 0.9), projectedHeight / (h * 0.74), diagonal / 1e6);
    camera.right = w * scale / 2;
    camera.left = -camera.right;
    camera.top = h * scale / 2;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    draw();
  }

  function setView(view: View) {
    const direction = view === "end" ? x : view === "plan" ? up.clone().addScaledVector(y, -1e-6)
      : view === "elevation" ? y.clone().negate()
      : x.clone().multiplyScalar(0.72).sub(y).addScaledVector(up, 0.58);
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(direction.normalize(), 2 * diagonal);
    camera.zoom = 1;
    controls.update();
    const extent = (axis: THREE.Vector3) =>
      Math.abs(axis.dot(x)) * size.x + Math.abs(axis.dot(y)) * size.y + Math.abs(axis.dot(up)) * size.z;
    projectedWidth = extent(new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion));
    projectedHeight = extent(new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion));
    resize();
  }
  setView("3d");
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);

  let start: PointerEvent | null = null;
  const initialRotation = new THREE.Quaternion();
  function down(e: PointerEvent) {
    start = e.isPrimary && e.button === 0 ? e : null;
    initialRotation.copy(camera.quaternion);
  }
  function upPointer(e: PointerEvent) {
    const press = start;
    start = null;
    if (initialRotation.angleTo(camera.quaternion) > 0.001) onOrbit();
    if (!press || press.pointerId !== e.pointerId || Math.hypot(press.clientX - e.clientX, press.clientY - e.clientY) > 4) return;
    const rect = canvas.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.params.Line.threshold = 4 * (camera.right - camera.left) / (rect.width * camera.zoom);
    ray.setFromCamera(new THREE.Vector2(
      2 * (e.clientX - rect.left) / rect.width - 1,
      1 - 2 * (e.clientY - rect.top) / rect.height,
    ), camera);
    const [hit] = ray.intersectObjects(objects.map(o => o.body).filter(body => body.visible), false);
    onPick(hit?.object.userData.index ?? null);
  }
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointerup", upPointer);

  return {
    setView,
    update(colors: Colors, selected: number | null, hidden: Set<number>, edges: boolean, showSupports: boolean) {
      objects.forEach(({ body, mesh }, i) => {
        const faded = selected !== null && selected !== i;
        body.visible = !hidden.has(i);
        body.material.color.copy(i === selected ? colors.highlight : colors.parts[i]);
        body.material.transparent = faded;
        body.material.opacity = faded ? 0.16 : 1;
        body.material.depthWrite = !faded;
        mesh.visible = edges && body.visible && !faded;
        mesh.material.color.copy(colors.ink);
      });
      markers.visible = showSupports;
      if (markerTheme !== colors) {
        markerTheme = colors;
        pen.clearRect(0, 0, 64, 64);
        pen.fillStyle = colors.marker.getStyle();
        pen.strokeStyle = colors.surface.getStyle();
        pen.fill();
        pen.stroke();
        texture.needsUpdate = true;
      }
      draw();
    },
    dispose() {
      observer.disconnect();
      cancelAnimationFrame(raf);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointerup", upPointer);
      controls.removeEventListener("change", draw);
      controls.dispose();
      texture.dispose();
      scene.traverse(object => {
        if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments || object instanceof THREE.Points) {
          object.geometry.dispose();
          object.material.dispose();
        }
      });
      renderer.dispose();
    },
  };
}

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3, useGrouping: false }).format;
const sizeNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1, useGrouping: false }).format;

function formatNote(note: InpWarning, names: Record<string, string> | undefined, copy: Copy) {
  const mZh = note.zh.match(/^(\S+) 以等面积圆杆示意。$/);
  if (mZh) {
    const id = mZh[1];
    const display = names?.[id];
    const label = display && display !== id ? `${display}（${id}）` : id;
    return copy(
      `${label}只有截面参数，按等面积圆杆示意。`,
      display && display !== id
        ? `${display} (${id}) only has section properties; shown as an equal-area rod.`
        : `${id} only has section properties; shown as an equal-area rod.`,
    );
  }
  return copy(note.zh, note.en);
}
function sectionText(part: InpComponent, unit: string, copy: Copy, detail = false) {
  const { kind, sectionType: type, dims, area, thickness } = part;
  if (kind === "shell") return thickness ? copy("板厚 ", "Thickness ") + number(thickness) + " " + unit : copy("壳", "Shell");
  if (kind === "solid") return copy("实体", "Solid");
  if (kind === "truss" || type === "GENERAL") {
    const name = kind === "truss" ? copy("桁架杆", "Truss") : type;
    return area ? `${name} · A = ${number(area)} ${unit}²` : name;
  }
  if (!type || !dims.length || !area) return type || copy("截面未知", "Unknown section");
  if (!detail) {
    const size = type === "I" || (type === "T" && dims.length > 4) ? "h = " + number(dims[1])
      : type === "CIRC" || type === "PIPE" ? "r = " + number(dims[0])
      : dims.slice(0, 2).map(number).join(" × ");
    return `${type} · ${size} ${unit}`;
  }
  const labels: Record<string, string[]> = {
    I: ["l", "h", "b₁", "b₂", "t₁", "t₂", "t₃"], BOX: ["a", "b", "t₁", "t₂", "t₃", "t₄"],
    RECT: ["a", "b"], CIRC: ["r"], PIPE: ["r", "t"], L: ["a", "b", "t₁", "t₂"],
    T: dims.length === 5 ? ["l", "h", "b", "tf", "tw"] : ["b", "h", "tf", "tw"],
  };
  const keys = type === "T" && dims.length === 7 ? labels.I : labels[type];
  return <>{type} ({unit})<br />{dims.map((v, i) => `${keys?.[i] || i + 1}=${number(v)}`).join(", ")}</>;
}

function Details({ part, unit, copy, clear }: { part: InpComponent; unit: string; copy: Copy; clear: () => void }) {
  return (
    <div className="fmv-details" aria-live="polite">
      <div className="fmv-heading">
        <strong>{part.id}</strong>
        <button type="button" onClick={clear} aria-label={copy("取消选择", "Clear selection")}><X /></button>
      </div>
      <dl>
        <dt>{copy("单元类型", "Element type")}</dt><dd>{part.elementType}</dd>
        <dt>{copy("截面", "Section")}</dt><dd>{sectionText(part, unit, copy, true)}</dd>
        {part.kind === "shell" && part.thickness && <>
          <dt>{copy("偏移", "Offset")}</dt><dd>{number(part.offset)} × {copy("板厚", "thickness")}</dd>
        </>}
        <dt>{copy("材料", "Material")}</dt><dd>{part.material || copy("未指定", "Unspecified")}</dd>
        <dt>{copy("单元数", "Elements")}</dt><dd>{part.connectivity.length}</dd>
        <dt>{copy("节点数", "Nodes")}</dt><dd>{part.nodeCount}</dd>
        {(part.kind === "beam" || part.kind === "truss") && <>
          <dt>{copy("总长", "Total length")}</dt><dd>{number(part.length)} {unit}</dd>
        </>}
      </dl>
    </div>
  );
}

function ModelView({ deck, names, units, copy }: Pick<Props, "names" | "units"> & { deck: Deck; copy: Copy }) {
  const { components, counts, supports } = deck.model;
  const [firstNote, ...moreNotes] = deck.warnings;
  const unit = units?.trim().match(/^(mm|cm|m|ft|in|km)\b/i)?.[1] || copy("模型单位", "model units");
  const [selected, select] = useState<number | null>(null);
  const [hidden, setHidden] = useState(new Set<number>());
  const [edges, setEdges] = useState(false);
  const [markers, setMarkers] = useState(false);
  const [view, setView] = useState<View | null>("3d");
  const [webGL, setWebGL] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [colors, setColors] = useState<Colors>();
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const compass = useRef<SVGSVGElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof createScene>>(null);

  useLayoutEffect(() => {
    const host = root.current!;
    const theme = () => setColors(themeColors(host, components.length));
    const observer = new MutationObserver(theme);
    theme();
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const onFullscreen = () => setFullscreen(document.fullscreenElement === host);
    document.addEventListener("fullscreenchange", onFullscreen);
    scene.current = createScene(canvas.current!, compass.current!, deck, select, () => setView(null));
    setWebGL(!!scene.current);
    return () => {
      observer.disconnect();
      document.removeEventListener("fullscreenchange", onFullscreen);
      scene.current?.dispose();
      scene.current = null;
    };
  }, [deck, components]);

  useLayoutEffect(() => {
    if (colors) scene.current?.update(colors, selected, hidden, edges, markers);
  }, [colors, selected, hidden, edges, markers]);

  useLayoutEffect(() => {
    if (selected === null || !list.current) return;
    // Scroll only the list, keeping the canvas in place on small screens.
    const parent = list.current;
    const row = parent.children[selected] as HTMLElement;
    if (row.offsetTop < parent.scrollTop) parent.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > parent.scrollTop + parent.clientHeight) {
      parent.scrollTop = row.offsetTop + row.offsetHeight - parent.clientHeight;
    }
  }, [selected]);

  function changeView(next: View) {
    scene.current?.setView(next);
    setView(next);
  }
  function toggleVisibility(index: number) {
    const next = new Set(hidden);
    if (!next.delete(index)) next.add(index);
    if (selected === index) select(null);
    setHidden(next);
  }
  async function toggleFullscreen() {
    setFullscreenError(false);
    try {
      if (fullscreen) await document.exitFullscreen();
      else await root.current!.requestFullscreen();
    } catch { setFullscreenError(true); }
  }

  const fullLabel = fullscreen ? copy("退出全屏", "Exit fullscreen") : copy("全屏", "Fullscreen");
  const resetLabel = copy("重置视角", "Reset view");
  const size = deck.frame.size.toArray().map(sizeNumber).join(" × ");
  return (
    <div className="fmv" ref={root} data-testid="fem-model-viewer" data-state="ready">
      <div className="fmv-toolbar">
        <div className="fmv-group" role="group" aria-label={copy("显示方式", "Display")}>
          <button type="button" aria-pressed={!edges} disabled={!webGL} onClick={() => setEdges(false)}>
            <Box />{copy("立体", "Solid")}
          </button>
          <button type="button" aria-pressed={edges} disabled={!webGL} onClick={() => setEdges(true)}>
            <Grid3X3 />{copy("网格", "Mesh")}
          </button>
        </div>
        <div className="fmv-group fmv-views" role="group" aria-label={copy("视角", "View")}>
          {views.map(([key, zh, en]) =>
            <button type="button" key={key} disabled={!webGL} aria-pressed={view === key}
              onClick={() => changeView(key)}>{copy(zh, en)}</button>)}
        </div>
        <div className="fmv-actions">
          <button type="button" aria-pressed={markers} disabled={!webGL || !supports.length}
            onClick={() => setMarkers(!markers)}><Triangle />{copy("支座", "Supports")}</button>
          <button type="button" disabled={!webGL} onClick={() => changeView("3d")} title={resetLabel} aria-label={resetLabel}>
            <RotateCcw /><span>{resetLabel}</span>
          </button>
          <button type="button" title={fullLabel} aria-label={fullLabel} aria-pressed={fullscreen} onClick={toggleFullscreen}>
            {fullscreen ? <Minimize /> : <Maximize />}<span>{fullLabel}</span>
          </button>
        </div>
      </div>
      {fullscreenError && <div className="fmv-note" role="alert">{copy("浏览器未允许全屏。", "The browser blocked fullscreen.")}</div>}
      <div className="fmv-body">
        <div className="fmv-stage">
          <canvas ref={canvas} aria-label={copy("有限元模型，可拖动旋转、缩放，用构件列表选择。", "FE model. Drag to orbit, pinch to zoom or use the component list to select.")} />
          <div className="fmv-meta">
            <span>{deck.file}</span> · {counts.nodes} {copy("个节点", "nodes")} · {counts.elements} {copy("个单元", "elements")}
            {counts.masses > 0 && <> · {counts.masses} {copy("个质量点", "point masses")}</>}
            {deck.sha && <> · SHA <span>{deck.sha.slice(0, 8)}</span></>}
          </div>
          <div className="fmv-size">{copy("长 × 宽 × 高", "L × W × H")}　{size} {unit}</div>
          <svg className="fmv-axes" viewBox="-40 -40 80 80" ref={compass} aria-hidden="true">
            {["X", "Y", "Z"].map(axis => <g key={axis}><line /><text>{axis}</text></g>)}
          </svg>
          {!webGL && <div className="fmv-unavailable" role="status">
            {copy("浏览器不支持 WebGL。可在列表中查看构件。", "WebGL is unavailable. Use the list to inspect components.")}
          </div>}
        </div>
        <div className="fmv-sidebar">
          <div className="fmv-heading"><strong>{copy("构件", "Components")}</strong><span>{components.length}</span></div>
          <div ref={list} className="fmv-list">
            {components.map((part, i) => {
              const visible = !hidden.has(i);
              const active = selected === i;
              const name = names?.[part.id] || part.id;
              const label = visible ? copy("隐藏", "Hide") : copy("显示", "Show");
              return (
                <div key={part.id} className="fmv-row" data-testid={`fmv-part-${part.id}`} data-selected={active}>
                  <button type="button" className="fmv-select" aria-pressed={active}
                    onClick={() => { if (!visible) toggleVisibility(i); select(active ? null : i); }}>
                    <i style={{ background: colors?.parts[i].getStyle() }} />
                    <span>
                      <strong>{name}</strong>{name !== part.id && <code>{part.id}</code>}
                      <small>{sectionText(part, unit, copy)} · {part.connectivity.length} {copy("个单元", part.connectivity.length === 1 ? "element" : "elements")}</small>
                    </span>
                  </button>
                  <button type="button" className="fmv-eye" aria-pressed={visible} title={label}
                    aria-label={`${label} ${name}`} onClick={() => toggleVisibility(i)}>
                    {visible ? <Eye /> : <EyeOff />}
                  </button>
                </div>
              );
            })}
          </div>
          {selected !== null && <Details part={components[selected]} unit={unit} copy={copy} clear={() => select(null)} />}
        </div>
      </div>
      {firstNote && (moreNotes.length ? <details className="fmv-note">
        <summary>{formatNote(firstNote, names, copy)} {copy("另有", "More notes")} ({moreNotes.length})</summary>
        <ul>{moreNotes.map((n, i) => <li key={i}>{formatNote(n, names, copy)}</li>)}</ul>
      </details> : <div className="fmv-note">{formatNote(firstNote, names, copy)}</div>)}
    </div>
  );
}
