import React, { lazy, Suspense, useMemo } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { siteName, useLanguage } from "./Language";
import WorkbenchHeader from "./WorkbenchHeader";
import { initialSession } from "../modeling/engine";
import { isSetupReady } from "../setup/runner";
import "../modeling/style.css";

const Scene = lazy(() => import("../modeling/ModelScene"));

export default function Home() {
  const { locale, t } = useLanguage();
  const en = locale === "en";
  const setupReady = isSetupReady();
  const session = useMemo(
    () => ({
      ...initialSession({ id: "preview", length: 90, model: "arch" }),
      stage: 6,
      tick: 5,
      status: "completed" as const,
    }),
    [],
  );
  const [selected, setSelected] = React.useState("");

  const steps = en
    ? [
        { num: "01", label: "Upload sources" },
        { num: "02", label: "AI builds sheet & draft model" },
        { num: "03", label: "You review and confirm" },
      ]
    : [
        { num: "01", label: "上传资料" },
        { num: "02", label: "AI 整理信息表并建初模" },
        { num: "03", label: "你核对确认" },
      ];

  return (
    <div className="hm-page" lang={locale}>
      <a
        className="p-skip"
        href="#home-main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("home-main")?.focus();
        }}
      >
        {en ? "Skip to main content" : "跳至主内容"}
      </a>
      <WorkbenchHeader />
      <main className="wb-container hm-main" id="home-main" tabIndex={-1}>
        <section className="hm-hero" aria-labelledby="home-title">
          <div className="hm-copy">
            <h1 id="home-title">
              {en ? "Build a bridge model with AI" : "与 AI 一起构建桥梁模型"}
            </h1>
            <p className="hm-lead">
              {en
                ? "Turn drawings and notes into a reviewable 3D bridge model with every value traced to its source."
                : "将图纸与说明整理为可核对的三维桥梁模型，每项数值标注来源。"}
            </p>
            <div className="hm-actions">
              <Link
                to={setupReady ? "/projects" : "/setup?from=%2Fprojects%3Fnew%3D1"}
                className="hm-btn hm-btn-primary"
              >
                {setupReady
                  ? (en ? "Start modeling" : "开始建模")
                  : (en ? "Set up and start modeling" : "一键配置并开始建模")}
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
              <Link to="/examples" className="hm-btn hm-btn-secondary">
                {en ? "View examples" : "查看实例"}
              </Link>
            </div>
          </div>

          <div
            className="hm-stage"
            role="region"
            aria-label={en ? "Interactive 3D bridge preview" : "交互式三维桥梁预览"}
          >
            <Suspense
              fallback={
                <div className="hm-scene-fallback">
                  <p>{t("正在加载模型预览…")}</p>
                </div>
              }
            >
              <Scene
                session={{ ...session, selected: selected || session.selected }}
                suppressSelection={!selected}
                length={90}
                autoFit
                mutedCanvas={false}
                showCloud={false}
                onSelect={setSelected}
              />
            </Suspense>
          </div>
        </section>

        <ol className="hm-steps" aria-label={en ? "Workflow" : "建模流程"}>
          {steps.map((step, i) => (
            <li key={step.num}>
              <span className="hm-step-num" aria-hidden="true">
                {step.num}
              </span>
              <span>{step.label}</span>
              {i < steps.length - 1 && (
                <ArrowRight className="hm-step-arrow" size={14} aria-hidden="true" />
              )}
            </li>
          ))}
        </ol>
      </main>
      <footer className="wb-container hm-footer">
        <span>{siteName}</span>
        <span>
          {en ? "Local browser storage · Prototype" : "本地浏览器存储 · 原型"}
        </span>
      </footer>
    </div>
  );
}
