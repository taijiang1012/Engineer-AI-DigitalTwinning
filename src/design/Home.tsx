import LocalAssistant from "../projects/LocalAssistant";
import { siteName, useLanguage } from "./Language";
import React, { lazy, Suspense, useMemo } from "react";
import { Link } from "react-router-dom";
import {
  Layers,
  FileUp,
  FlaskConical,
  SlidersHorizontal,
  Map,
  CheckCircle2,
} from "lucide-react";
import { HeaderControls } from "./Theme";
import { initialSession } from "../modeling/engine";
import "../modeling/style.css";
import "./home.css";
import "./analysis-home.css";
const Scene = lazy(() => import("../modeling/ModelScene"));
export default function Home() {
  const { locale, t } = useLanguage();
  const session = useMemo(
    () => ({
      ...initialSession({ id: "preview", length: 90, model: "concrete" }),
      stage: 6,
      tick: 5,
      status: "completed" as const,
    }),
    [],
  );
  return (
    <div className="sb-home fa-home" lang={locale}>
      <a
        className="p-skip"
        href="#home-main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("home-main")?.focus();
        }}
      >
        {t("跳至平台介绍")}</a>
      <header className="sb-home-header">
        <Link to="/" className="sb-wordmark">
          <Layers size={27} />
          <span className="sb-brand-name">{siteName}</span>
        </Link>
        <div className="sb-research-label">
          {t("结构分析与工程决策")}<small>{t("人机协作工程工作台")}</small>
        </div>
        <nav>
          <Link to="/projects">{t("工程任务")}</Link>
          <Link to="/overview" className="fa-map-link">
            <Map size={16} />
            {t("可选地图")}</Link>
          <HeaderControls />
        </nav>
      </header>
      <main id="home-main" tabIndex={-1}>
        <section className="fa-hero">
          <div>
            <p className="sb-eyebrow">
              {t("有限元分析 · 人工参与")}
            </p>
            <h1>
              {t("核对模型。")}<br />
              {t("审阅结果。")}<br />
              <span>{t("追溯每次修改。")}</span>
            </h1>
            <p className="fa-intro">
              {t("从构件参数开始，记录资料来源与建模假设。核对后运行分析， 查看模型与结果的对应关系，再比较每次修改。")}</p>
            <div className="sb-hero-actions">
              <Link to="/projects" className="sb-action primary">
                <FileUp size={18} />
                {t("进入工程任务")}</Link>
              <Link to="/projects" className="sb-action">
                <FlaskConical size={18} />
                {t("体验任务工作台")}</Link>
            </div>
            <p className="fa-scope">
              {t("支持浏览器矩形等效梁分析，以及本地 Abaqus 三维求解与结果报告导入。")}</p>
          </div>
          <div className="fa-preview">
            <div className="fa-preview-top">
              <span>
                <CheckCircle2 size={17} />
                {t("完成后的模型视图")}</span>
              <small>{t("示意参数模型")}</small>
            </div>
            <div className="fa-scene">
              <Suspense fallback={<p>{t("正在加载模型预览…")}</p>}>
                <Scene
                  session={session}
                  length={90}
                  showCloud={false}
                  onSelect={() => {}}
                />
              </Suspense>
            </div>
            <div className="fa-preview-bottom">
              <strong>{t("从构件进入核对与分析")}</strong>
              <span>{t("让模型、参数依据与下一步任务显示在同一工作台")}</span>
            </div>
          </div>
        </section>
        <LocalAssistant/>
        <section className="fa-workflow">
          <article>
            <FileUp size={25} />
            <h2>{t("导入并核对数据")}</h2>
            <p>
              {t("导入构件参数 JSON，查看模型与资料来源。 记录关键假设，核对后确认本轮模型。")}</p>
          </article>
          <article>
            <FlaskConical size={25} />
            <h2>{t("计算并审阅结果")}</h2>
            <p>
              {t("设置荷载与边界条件，运行等效梁分析，或导出到本地 Abaqus。 结果始终对应具体的模型版本。")}</p>
          </article>
          <article>
            <SlidersHorizontal size={25} />
            <h2>{t("修改与前后对比")}</h2>
            <p>
              {t("选中构件修改参数，保留修改记录。 模型变化后重新计算，再对照同一工况下的新旧结果。")}</p>
          </article>
        </section>
        <section className="fa-map-choice">
          <div>
            <Map size={24} />
            <h2>{t("地图，由你决定何时使用。")}</h2>
            <p>
              {t("你可以从地图选择已有桥梁，也可以独立完成项目。模型与分析完成后，再选择是否添加到地图。")}</p>
          </div>
          <Link to="/overview" className="sb-action">
            {t("打开可选地图")}</Link>
        </section>
        <section className="sb-home-scope">
          <strong>{t("当前原型的分析范围")}</strong>
          <p>
            {t("矩形等效梁使用线弹性、小变形与一维弯曲假设，不代表整桥三维或安全评定。PDF、照片与点云解析尚未接入。地图收录与项目默认保存在本浏览器。")}</p>
          <Link to="/projects">{t("进入工程任务")}</Link>
        </section>
      </main>
      <footer className="sb-home-footer">
        <span>{siteName} · {locale === "en" ? "Finite Element Analysis and Human–AI Collaboration" : "有限元分析与人机协作"}</span>
        <span>{t("依据 · 核对 · 分析 · 比较")}</span>
      </footer>
    </div>
  );
}
