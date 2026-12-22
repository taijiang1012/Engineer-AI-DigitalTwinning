import RecentProjects from "../cobuild/RecentProjects";
import LocalAssistant from "../projects/LocalAssistant";
import { useLanguage } from "../design/Language";
import AbaqusConnector from "./AbaqusConnector";
import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { FileUp, Folder, FlaskConical } from "lucide-react";
import WorkbenchHeader from "../design/WorkbenchHeader";
import { createProject, readProjects, sampleProjectInput } from "./store";
import { sessionKey, sessionSchema } from "../modeling/engine";
import { modelFingerprint, reportFreshness, reportSchema } from "../modeling/analysis";
import { isDecisionCurrent, readTaskState } from "../task/workflow";
import "./projects.css";

const emptyReview: string[] = [];

function savedValue(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
}
function projectProgress(id: string) {
  try {
    const session = sessionSchema.parse(savedValue(sessionKey(id)));
    if (session.bridgeId !== id) return null;
    const parsedReport = reportSchema.safeParse(savedValue("smartbridge.analysis.v1." + id));
    const report = parsedReport.success ? parsedReport.data : null;
    const task = readTaskState(id);
    const fingerprint = modelFingerprint(session);
    const needsRecalculation = report && (reportFreshness(report, session).state !== "current" || report.modelFingerprint !== fingerprint || report.status !== "completed");
    const modelReviewed = isDecisionCurrent(task, session, "model");
    const hasResults = !!report?.analysis?.findings.length && report.status === "completed" && report.analysis.source !== "demonstration";
    const resultsReviewed = hasResults && isDecisionCurrent(task, session, "results", report);
    const state = needsRecalculation ? "stale" : !modelReviewed ? "review" : !hasResults ? "ready" : resultsReviewed ? "done" : "results";
    const labels = { stale: "需重算", review: "待核对", ready: "可分析", results: "结果待查阅", done: "本轮已查阅" };
    const actions = { stale: "模型或报告已变化，重新核对并计算", review: "核对参数与依据，确认本轮模型", ready: "设置分析条件，开始本轮计算", results: "查看结果与模型的对应关系", done: "继续修改方案，或导出本轮记录" };
    return { revision: session.revision, count: session.components.length, state, label: labels[state], next: actions[state] };
  } catch {
    return null;
  }
}
export default function Projects() {
  const { locale, formatMessage, t } = useLanguage();
  const navigate = useNavigate(),
    [name, setName] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const projects = readProjects();
  const add = (raw: unknown, source: string, live = false) => {
    try {
      const p = createProject(raw, name || "结构分析项目", source);
      navigate("/modeling/" + p.id + (live ? "/live" : ""));
    } catch (e) {
      setError(e instanceof Error && e.name==="ZodError" ? "参数文件不符合模板。请核对构件编号、坐标、尺寸与材料参数，或下载参数模板后填写。" : e instanceof Error && e.message.includes("0–6") ? "构件编号不能重复，请按参数模板填写构件信息。" : e instanceof Error ? e.message : "无法创建项目");
    }
  };
  const upload = async (file: File) => {
    setBusy(true);
    setError("");
    try {
      if (file.size > 5_000_000) throw new Error("参数文件请小于 5 MB。");
      if (!file.name.toLowerCase().endsWith(".json"))
        throw new Error(
          "目前支持构件参数 JSON。PDF、照片及点云需接入解析服务，不能直接生成可靠模型。",
        );
      add(JSON.parse(await file.text()), file.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : "文件读取失败");
    } finally {
      setBusy(false);
    }
  };
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(sampleProjectInput(), null, 2)], {
        type: "application/json",
      }),
    );
    a.download = "smartbridge-components-template.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <div className="pr-app">
      <WorkbenchHeader/>
      <main className="pr-main wb-container">
        <div className="pr-page-heading">
          <p className="pr-eyebrow">{t("工程工作台")}</p>
          <h1>{t("工程任务")}</h1>
          <p className="pr-intro">{t("从核对模型开始，让分析、修改与结果审阅都留有依据。")}</p>
        </div>
        <Link className="pr-secondary" to="/calibration">{locale==="en"?"AI calibration · Abaqus →":"AI 迭代校准 · Abaqus →"}</Link>
        <RecentProjects entry/>
        <div className="pr-start">
        <LocalAssistant/>
          <AbaqusConnector reviewItems={emptyReview} />
          <div className="pr-side">
          <section className="pr-start-card" aria-labelledby="pr-import-title">
            <div className="pr-card-heading"><FileUp size={22} /><h2 id="pr-import-title">{t("导入项目")}</h2></div>
            <p className="pr-card-description">{t("从已有构件参数建立任务，核对关键假设后开始分析。")}</p>
            <div className="pr-card-body">
              <label className="pr-name-label" htmlFor="pr-project-name">{t("项目名称 ")}<span>{t("选填")}</span></label>
              <input id="pr-project-name" className="pr-name-input" value={name} maxLength={100}
                onChange={(e) => setName(e.target.value)} placeholder={t("例如：三跨梁桥静载分析")} />

            </div>
            <div className="pr-card-actions">
              <label className={"pr-upload pr-dropzone" + (dragging ? " is-dragging" : "")}
                onDragOver={event => { event.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={event => {
                  event.preventDefault();
                  setDragging(false);
                  const file = event.dataTransfer.files[0];
                  if (file && !busy) void upload(file);
                }}>
                <FileUp size={23} /><strong>{busy ? t("正在读取文件…") : t("导入参数文件")}</strong>
                <span>{locale === "en" ? "Drop a file here or click to browse" : "拖入文件，或点击选择"}</span>
                <small>{t("构件参数 JSON · 最大 5 MB")}</small>
                <input type="file" aria-label={t("导入建模参数文件")} accept=".json,application/json" disabled={busy}
                  onChange={(e) => { const f=e.target.files?.[0]; e.target.value=""; if(f) void upload(f); }} />
              </label>
              <button onClick={download} className="pr-template">{t("下载参数模板")}</button>
            </div>
          </section>
          <section className="pr-start-card" aria-labelledby="pr-demo-title">
            <div className="pr-card-heading"><FlaskConical size={22} /><h2 id="pr-demo-title">{t("体验示例")}</h2></div>
            <p className="pr-card-description">{t("用混凝土梁桥参数体验核对、计算与方案比较。")}</p>
            <div className="pr-card-body pr-example-body">
              <div><strong>{t("混凝土梁桥")}</strong><span className="pr-synthetic">{t("合成示例")}</span></div>
              <p>{t("参数依据 · 人工确认 · 分析与重算")}</p>
            </div>
            <div className="pr-card-actions">
              <button className="pr-primary" onClick={() => add(sampleProjectInput(), "内置示例参数（需核对材料）", true)}>{locale === "en" ? "Open modeling walkthrough" : "打开建模过程演示"}</button>
              <Link className="pr-secondary" to="/comparison">{locale === "en" ? "Compare model versions" : "初版与校准版对比"}</Link>
              <button className="pr-secondary" onClick={() => add(sampleProjectInput(), "内置示例参数（需核对材料）")}>{t("体验任务工作台")}</button>
            </div>
          </section>
          </div>
        </div>
        <details className="pr-support">
          <summary>{t("支持的文件与分析范围")}</summary>
          <p>{t("支持 SmartBridge 模型与 job JSON。PDF、照片及点云解析尚未接入。浏览器可运行矩形等效梁分析；整桥三维分析需导出到本地 Abaqus，完成后导入报告。")}</p>
        </details>
        {error && (
          <p className="pr-error" role="alert">
            {t(error)}
          </p>
        )}
        <section className="pr-projects" aria-labelledby="pr-projects-title">
          <h2 id="pr-projects-title">
            <Folder size={20} />
            {t("我的任务 ")}<span>{projects.length}</span>
          </h2>
          {projects.length ? (
            <div className="pr-project-grid">
              {projects.map((p) => {
                const progress = projectProgress(p.id);
                return (
                  <Link to={"/modeling/" + p.id} key={p.id} className="pr-project-card">
                    <div className="pr-project-card-top">
                      <span className={"pr-state pr-state-" + (progress?.state || "review")}>{t(progress?.label ?? "") || t("待核对")}</span>
                      
                    </div>
                    <strong>{p.name === "结构分析项目" ? t(p.name) : p.name}</strong>
                    <span className="pr-project-source">{p.sourceName === "内置示例参数（需核对材料）" ? t(p.sourceName) : p.sourceName}</span>
                    <div className="pr-project-meta">
                      <span>{progress ? formatMessage("版本 R{0}", progress.revision) : t("版本待恢复")}</span>
                      <span>{progress ? formatMessage("{0} 个构件", progress.count) : t("模型待核对")}</span>
                    </div>
                    <p className="pr-next"><span>{t("下一步")}</span>{t(progress?.next ?? "") || t("打开任务，恢复并核对模型资料")}</p>
                    <small>{p.publication ? t("已添加本机地图") : t("保存在当前浏览器")}</small>
                  </Link>
                );
              })}
            </div>
          ) : (
            <div className="pr-empty"><p>{t("还没有工程任务")}</p><span>{t("导入参数或体验示例，开始第一轮模型核对与分析。")}</span></div>
          )}
        </section>
        <p className="pr-storage-note">{t("任务、模型与分析记录保存在当前浏览器。建议及时导出需要保留的模型与报告。")}</p>
      </main>
    </div>
  );
}
