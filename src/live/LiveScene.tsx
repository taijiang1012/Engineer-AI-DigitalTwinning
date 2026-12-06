import { useLanguage } from "../design/Language";
import React, { useEffect, useMemo, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Controls } from "../phase2/TwinViewer";
import { StateCard, ViewBoundary } from "../phase1/shared";
import type { ProgressEvent } from "./protocol";
import { IncrementalScene } from "./sceneGraph";
function SceneObjects({
  events,
  cursor,
  selected,
  onSelect,
  layers,
}: {
  events: ProgressEvent[];
  cursor: number;
  selected: string;
  onSelect: (id: string) => void;
  layers: Record<string, boolean>;
}) {
  const graph = useMemo(() => new IncrementalScene(), []),
    { invalidate } = useThree();
  const last = events[cursor - 1];
  useEffect(() => {
    graph.sync(events, cursor);
    graph.view(selected, layers);
    invalidate();
  }, [last, cursor, selected, layers, graph, invalidate]);
  useFrame(() => {
    if (graph.animate(performance.now())) invalidate();
  });
  useEffect(() => () => graph.dispose(), [graph]);
  return (
    <primitive
      object={graph.root}
      dispose={null}
      onClick={(e: any) => {
        e.stopPropagation();
        if (e.object.userData.partId) onSelect(e.object.userData.partId);
      }}
    />
  );
}
export default function LiveScene(props: {
  events: ProgressEvent[];
  cursor: number;
  selected: string;
  onSelect: (id: string) => void;
  layers: Record<string, boolean>;
}) {
  const { t } = useLanguage();
  const [reset, setReset] = useState(0),
    [zoom, setZoom] = useState(0),
    [rotation, setRotation] = useState(0);
  return (
    <div className="live-scene">
      <div className="live-camera">
        <button onClick={() => setRotation((v) => v + 1)} aria-label={t("旋转模型")}>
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
        <button onClick={() => setReset((v) => v + 1)}>{t("重置视角")}</button>
      </div>
      <ViewBoundary label={t("事件驱动 3D 场景")}>
        <Canvas
          frameloop="demand"
          camera={{ position: [24, 14, 28], fov: 30, near: 0.1, far: 500 }}
          dpr={[1, 1.5]}
          fallback={
            <StateCard
              kind="error"
              title={t("WebGL 不可用")}
              description={t("时间线、日志和回放控制仍可使用。")}
            />
          }
        >
          <color attach="background" args={["#edf2f6"]} />
          <ambientLight intensity={1.4} />
          <directionalLight position={[12, 22, 16]} intensity={2.3} />
          <gridHelper args={[70, 45, "#bdcbd8", "#dae3eb"]} />
          <SceneObjects {...props} />
          <Controls reset={reset} zoom={zoom} rotation={rotation} compact={props.events.some(e=>e.synthetic)} />
        </Canvas>
      </ViewBoundary>
      <span className="live-scene-caption">
        {t("合成演示几何 · 增量对象更新 · 变形放大仅用于观察")}</span>
    </div>
  );
}
