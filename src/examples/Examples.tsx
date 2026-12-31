import React, { lazy, Suspense, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, Box, Info, Play, X } from "lucide-react";
import WorkbenchHeader from "../design/WorkbenchHeader";
import { siteName, useLanguage } from "../design/Language";
import type { ModelSession } from "../modeling/engine";
import { openUiucExample, uiucExample } from "./uiuc";
import "../modeling/style.css";
import "./examples.css";

const Scene = lazy(() => import("../modeling/ModelScene"));

export default function Examples() {
  const { locale, t, localize } = useLanguage();
  const navigate = useNavigate();
  const en = locale === "en";
  const pick = (pair: [string, string]) => (en ? pair[1] : pair[0]);

  const [selectedId, setSelectedId] = useState("");

  const previewSession = useMemo<ModelSession>(
    () => ({
      schema: 1,
      bridgeId: uiucExample.id,
      status: "completed",
      stage: 6,
      tick: 5,
      checkpointConfirmed: true,
      revision: 0,
      components: uiucExample.input.components,
      history: [],
      undo: [],
      selected: selectedId || uiucExample.input.components[0]?.id || "",
    }),
    [selectedId],
  );

  const selectedPart = useMemo(
    () => uiucExample.input.components.find((c) => c.id === selectedId) ?? null,
    [selectedId],
  );

  function openModel() {
    const project = openUiucExample();
    navigate(`/modeling/${project.id}?view=model`);
  }

  function openAssembly() {
    const project = openUiucExample();
    navigate(`/modeling/${project.id}/assembly`);
  }

  return (
    <div className="ex-page" lang={locale}>
      <a
        className="p-skip"
        href="#examples-main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("examples-main")?.focus();
        }}
      >
        {en ? "Skip to main content" : "跳至主内容"}
      </a>
      <WorkbenchHeader />

      <main className="wb-container ex-main" id="examples-main" tabIndex={-1}>
        <header className="ex-intro">
          <h1>{en ? "Examples" : "建模实例"}</h1>
          <p>
            {en
              ? "Inspect ready-made bridge examples before opening them in the modeling workspace."
              : "查看已整理的桥梁实例，可随时打开到工作台核对信息表或观看建模过程。"}
          </p>
        </header>

        <article className="ex-featured" aria-labelledby="ex-uiuc-title">
          <div className="ex-viewer-col">
            <div
              className="ex-scene"
              role="region"
              aria-label={
                en
                  ? "Read-only 3D preview of UIUC suspension bridge"
                  : "UIUC 悬索桥只读三维预览"
              }
            >
              <Suspense
                fallback={
                  <div className="ex-scene-fallback">
                    <p>{t("正在加载模型预览…")}</p>
                  </div>
                }
              >
                <Scene
                  session={previewSession}
                  suppressSelection={!selectedId}
                  length={uiucExample.input.length}
                  autoFit
                  mutedCanvas={false}
                  showCloud={false}
                  onSelect={setSelectedId}
                />
              </Suspense>
            </div>
            <div className="ex-viewer-bar">
              {selectedPart ? (
                <div className="ex-selected-chip">
                  <span>
                    <code>{selectedPart.id}</code>
                    {localize(selectedPart.name)}
                  </span>
                  <button
                    type="button"
                    className="ex-clear-btn"
                    onClick={() => setSelectedId("")}
                    aria-label={en ? "Clear selection" : "取消选中"}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <span className="ex-viewer-hint">
                  {en
                    ? "Read-only 3D preview · Drag to orbit, click any member to inspect"
                    : "只读三维预览 · 可拖拽旋转、点击构件高亮查看"}
                </span>
              )}
              <span className="ex-viewer-meta">
                {uiucExample.input.components.length}{" "}
                {en ? "components" : "个构件"} ·{" "}
                {uiucExample.input.length.toFixed(1)} m
              </span>
            </div>
          </div>

          <div className="ex-detail-col">
            <div>
              <span className="ex-kicker">
                {en ? "Teaching model · 41 components" : "教学简模 · 41 个构件"}
              </span>
              <h2 id="ex-uiuc-title">{pick(uiucExample.name)}</h2>
              <p className="ex-summary">{pick(uiucExample.summary)}</p>
            </div>

            <dl className="ex-facts" aria-label={en ? "Drawing facts" : "图纸关键信息"}>
              {uiucExample.facts.map((fact) => (
                <div key={`${fact.sheet}-${fact.label[1]}`} className="ex-fact-row">
                  <dt>{pick(fact.label)}</dt>
                  <dd>
                    <strong>{fact.value}</strong>
                    <span className="ex-sheet">{fact.sheet}</span>
                  </dd>
                </div>
              ))}
            </dl>

            <div className="ex-note" role="note">
              <Info size={16} aria-hidden="true" />
              <p>
                {en
                  ? "This teaching model extends from grid C to B.14. The floor framing spans 25.40 m between B.12 and B.1 on S2.07. The example simplifies the floor beams, supports and anchorages and omits the roof framing. Do not use it for whole-bridge modal calibration."
                  : "教学模型按 C 至 B.14 轴线布置。S2.07 图中楼面梁系从 B.12 到 B.1，跨度 25.40 m。示例简化了楼面梁、支座和锚固，省略了屋盖框架，不能用于整桥模态校准。"}
              </p>
            </div>

            <div className="ex-actions">
              <button
                type="button"
                className="ex-btn ex-btn-primary"
                onClick={openModel}
              >
                {en ? "Open example" : "打开实例"}
                <ArrowRight size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="ex-btn ex-btn-secondary"
                onClick={openAssembly}
              >
                <Play size={15} aria-hidden="true" />
                {en ? "Watch modeling process" : "观看建模过程"}
              </button>
            </div>
          </div>
        </article>

        <section className="ex-secondary-card" aria-labelledby="ex-sample-title">
          <div className="ex-secondary-copy">
            <span className="ex-secondary-icon" aria-hidden="true">
              <Box size={18} />
            </span>
            <div>
              <h2 id="ex-sample-title">
                {en ? "Nine-component bridge sample" : "九构件桥梁示例"}
              </h2>
              <p>
                {en
                  ? "Lightweight built-in sample with deck, girders, piers, bearings, and abutments to quickly try the intake and review flow."
                  : "内置的轻量九构件示例（桥面、主梁、桥墩、支座与桥台），适合快速体验导入与核对流程。"}
              </p>
            </div>
          </div>
          <Link to="/projects?sample=9" className="ex-btn ex-btn-secondary">
            {en ? "Try 9-part sample" : "打开九构件示例"}
            <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </section>
      </main>

      <footer className="wb-container ex-footer">
        <span>{siteName}</span>
        <span>
          {en ? "Local browser storage · Prototype" : "本地浏览器存储 · 原型"}
        </span>
      </footer>
    </div>
  );
}
