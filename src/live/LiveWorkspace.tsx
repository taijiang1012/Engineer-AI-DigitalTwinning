import { useLanguage } from "../design/Language";
import { chinese, replayChinese } from "../design/chinese";
import { HeaderControls } from "../design/Theme";
import { syntheticRun, sourceAt } from "./synthetic";
import React, { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  Box,
  Check,
  ChevronRight,
  Download,
  Layers,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Settings2,
  SkipBack,
  SkipForward,
  Square,
  Terminal,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { api } from "../api/client";
import type { Bridge } from "../api/schema";
import { Dialog, StateCard } from "../phase1/shared";
import { liveConfig } from "./api";
import { useLiveJob } from "./useLiveJob";
import { project, steps, stepLabels } from "./protocol";
import "./style.css";
const Scene = lazy(() => import("./LiveScene"));
const labels = {
  running: "后台运行中",
  done: "任务已完成",
  failed: "任务失败",
  cancelled: "任务已取消",
};
const connectionLabels = {
  connecting: "正在连接",
  connected: "SSE 已连接",
  reconnecting: "断线重连中",
  closed: "事件已归档",
  error: "连接异常",
};
const layerNames = {
  "geometry.part": "几何构件",
  "mesh.chunk": "网格分块",
  "boundary.condition": "边界条件",
  "load.applied": "荷载标记",
};
const duration = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`;
};
export default function LiveWorkspace() {
  const { localize, t } = useLanguage();
  const { id = "SB-0001" } = useParams();
  const query = useQuery({
    queryKey: ["bridge", id],
    queryFn: ({ signal }) => api.bridge(id, signal),
    networkMode: "always",
  });
  return query.isPending ? (
    <StateCard title={t("正在加载实时工作台…")} />
  ) : query.isError ? (
    <StateCard
      kind="error"
      title={t("桥梁数据未能加载")}
      description={localize(query.error.message)}
      onRetry={() => void query.refetch()}
      action={<Link to="/overview">{t("返回地图")}</Link>}
    />
  ) : (
    <Studio bridge={query.data} key={id} />
  );
}
function Studio({ bridge }: { bridge: Bridge }) {
  const { locale, localize, formatMessage, replay, t } = useLanguage();
  const live = useLiveJob(bridge),
    { job, cursor, playing } = live;
  const [focusMode, setFocusMode] = useState(false),
    [selected, setSelected] = useState(""),
    [showConnection, setShowConnection] = useState(false),
    [token, setToken] = useState(""),
    [mobile, setMobile] = useState("scene");
  const [layers, setLayers] = useState<Record<string, boolean>>({
    "geometry.part": true,
    "mesh.chunk": true,
    "boundary.condition": true,
    "load.applied": true,
  });
  useEffect(() => {
    const media = matchMedia("(max-width: 1100px)");
    const reset = () => {
      if (media.matches) setFocusMode(false);
    };
    media.addEventListener("change", reset);
    return () => media.removeEventListener("change", reset);
  }, []);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (job?.status !== "running") return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [job?.status]);
  const shown = job?.events[cursor - 1],
    all = job?.events || [],
    snapshot = useMemo(() => project(all, cursor), [all, cursor]);
  const imported = all.length
    ? all.some((e) => e.synthetic)
    : bridge.id === "SB-0002";
  const material = sourceAt(all, cursor, "material_assigned")?.payload.material;
  const mesh = sourceAt(all, cursor, "mesh_chunk")?.payload.cumulative;
  const solver = sourceAt(all, cursor, "increment_completed")?.payload;
  const summary = sourceAt(all, cursor, "ai_summary")?.payload;
  const result = all
    .slice(0, cursor)
    .filter(
      (e) =>
        e.original?.type === "result_ready" &&
        (e.original.payload as any)?.field === "displacement_y",
    )
    .at(-1)?.original as any;
  const stress = all
    .slice(0, cursor)
    .filter(
      (e) =>
        e.original?.type === "result_ready" &&
        (e.original.payload as any)?.field === "von_mises",
    )
    .at(-1)?.original as any;
  const currentStep = shown ? steps.indexOf(shown.step) : -1,
    atEnd = cursor === all.length,
    displayTerminal = !!job && atEnd && job.status !== "running";
  const partIds = [
    ...new Set(
      [...snapshot.objects.values()]
        .filter((e) => e.type === "geometry.part")
        .map((e) => e.payload.partId),
    ),
  ];
  const elapsed = job
    ? (job.status === "running"
        ? clock
        : Date.parse(all.at(-1)?.timestamp || job.createdAt)) -
      Date.parse(job.createdAt)
    : 0;
  const currentElapsed =
    job && shown
      ? (shown.t_ms ?? Date.parse(shown.timestamp) - Date.parse(job.createdAt))
      : 0;
  const logs = (job?.status === "running" ? all : all.slice(0, cursor))
    .slice(-15)
    .reverse();
  const download = () => {
    if (!job) return;
    const blob = new Blob([JSON.stringify(job, null, 2)], {
      type: "application/json",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = job.id + "-events.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <div
      className={"l-app sb-studio " + (focusMode ? "sb-focus-mode" : "")}
      lang={locale}
    >
      <a
        className="p-skip"
        href="#live-main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("live-main")?.focus();
        }}
      >
        {t("跳至实时建模视图")}</a>
      <header className="l-header">
        <Link className="l-back" to="/overview" aria-label={t("返回桥梁地图")}>
          <ArrowLeft size={18} />
        </Link>
        <Link to="/" className="l-brand">
          <span>
            <Layers size={22} />
          </span>
          smartbridge.
        </Link>
        <div className="l-project">
          <strong>{localize(bridge.name)}</strong>
          <span>{t("实时建模 / 事件流工作台")}</span>
        </div>
        <div className="l-header-tools">
          <Link to="/" className="l-edit">
            {t("平台首页")}</Link>
          <HeaderControls />
          <button
            className="l-btn sb-focus-button"
            aria-pressed={focusMode}
            onClick={() => setFocusMode((v) => !v)}
          >
            {focusMode ? t("退出专注") : t("专注视图")}
          </button>
          <span className="l-mode">
            {liveConfig.mock ? t("浏览器模拟 SSE") : t("外部 SSE 服务")}
          </span>
          <Link
            className="l-edit"
            to={"/modeling/" + bridge.id}
            title={t("独立参数工作副本；不会改写事件记录")}
          >
            <Settings2 size={15} />
            {t("组件参数编辑")}</Link>
          <button
            className="l-icon"
            onClick={() => setShowConnection(true)}
            aria-label={t("事件服务连接设置")}
          >
            <Settings2 size={18} />
          </button>
        </div>
      </header>
      <div className="l-data-notice">
        <strong>{t("合成演示数据")}</strong>
        <span>
          {imported
            ? t("3 × 30 m · 66 条事件 · 30.9 秒 · 变形放大 100×")
            : t("示意几何与模拟事件")}
        </span>
        {bridge.id !== "SB-0002" ? (
          <Link to="/modeling/SB-0002/live">{t("打开导入的完整回放 →")}</Link>
        ) : liveConfig.mock && job?.status !== "running" ? (
          <button onClick={live.loadSupplied}>{t("播放导入的 66 条事件")}</button>
        ) : null}
      </div>
      <section className="l-runbar">
        <div className={"l-job-status " + (job?.status || "idle")}>
          <i />
          <strong>{job ? labels[job.status] : t("准备开始")}</strong>
          <span>{shown ? stepLabels[shown.step] : t("等待事件")}</span>
        </div>
        <div
          className="l-progress"
          role="progressbar"
          aria-label={t("当前播放进度")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round((shown?.progress || 0) * 100)}
        >
          <span style={{ width: (shown?.progress || 0) * 100 + "%" }} />
        </div>
        <strong className="l-progress-value">
          {Math.round((shown?.progress || 0) * 100)}%
        </strong>
        <div className="l-job-actions">
          {job?.status === "running" ? (
            <button
              className="l-btn cancel"
              disabled={live.busy}
              onClick={() => void live.cancel()}
            >
              <Square size={14} />
              {t("取消后台任务")}</button>
          ) : (
            <>
              <button
                className="l-btn"
                disabled={live.busy}
                onClick={() => void live.start(true)}
              >
                {t("失败场景")}</button>
              <button
                className="l-btn primary"
                disabled={live.busy}
                onClick={() => void live.start()}
              >
                <Play size={15} />
                {job ? t("新建演示任务") : t("开始实时建模")}
              </button>
            </>
          )}
        </div>
      </section>
      {(live.error || live.connectionNote) && (
        <div
          className={
            "l-alert " + (live.connection === "reconnecting" ? "reconnect" : "")
          }
          role="status"
        >
          {live.error || live.connectionNote}
          {live.connection === "error" && (
            <button onClick={live.reconnect}>{t("重试连接")}</button>
          )}
        </div>
      )}
      <nav className="sb-studio-chapters" aria-label={t("建模章节")}>
        {[
          { label: "几何与材料", step: "geometry", time: "00:00" },
          { label: "网格与分析", step: "mesh", time: "00:07" },
          { label: "结果与复核", step: "results", time: "00:29" },
        ].map((c, i) => {
          const target =
            i === 0 ? 0 : all.findIndex((e) => e.step === c.step) + 1;
          const active =
            i === 0
              ? currentStep < 2
              : i === 1
                ? currentStep >= 2 && currentStep < 6
                : currentStep >= 6;
          return (
            <button
              key={c.step}
              disabled={!all.length || (i > 0 && !target)}
              aria-current={active ? "step" : undefined}
              onClick={() => live.seek(target)}
            >
              <b>0{i + 1}</b>
              <span>{t(c.label)}</span>
              <time>{imported ? c.time : ""}</time>
            </button>
          );
        })}
        <span className="sb-chapter-hint">{t("点击章节，定位到已收到的事件")}</span>
      </nav>
      <div className="l-mobile-tabs">
        {[
          ["objects", "场景对象"],
          ["scene", "实时视图"],
          ["timeline", "步骤与日志"],
        ].map(([key, label]) => (
          <button
            key={key}
            aria-pressed={mobile === key}
            onClick={() => setMobile(key)}
          >
            {t(label)}
          </button>
        ))}
      </div>
      <main
        className={"l-layout mobile-" + mobile}
        id="live-main"
        tabIndex={-1}
      >
        <aside className="l-objects">
          <div className="l-panel-heading">
            <span>{t("场景浏览")}</span>
            <h2>{t("事件驱动场景")}</h2>
          </div>
          <div className="l-layer-list">
            {Object.entries(layerNames).map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={layers[key]}
                  onChange={(e) =>
                    setLayers((v) => ({ ...v, [key]: e.target.checked }))
                  }
                />
                <span>{t(label)}</span>
                <b>
                  {
                    [...snapshot.objects.values()].filter((v) => v.type === key)
                      .length
                  }
                </b>
              </label>
            ))}
          </div>
          <div className="l-object-title">
            <Box size={15} />
            <strong>{t("已生成构件")}</strong>
            <span>{partIds.length}</span>
          </div>
          <div className="l-object-list">
            {partIds.length ? (
              partIds.map((id) => (
                <button
                  key={id}
                  className={selected === id ? "selected" : ""}
                  aria-pressed={selected === id}
                  onClick={() => setSelected(id)}
                >
                  <Box size={14} />
                  {replay(id)}
                  <i />
                </button>
              ))
            ) : (
              <div className="l-empty-small">
                {t("尚无几何事件。开始任务后，构件会逐个出现。")}</div>
            )}
          </div>
          {imported && (
            <div className="l-source-metrics">
              <h3>{t("当前数据")}</h3>
              <dl>
                <dt>{t("单位 / 坐标")}</dt>
                <dd>{t("m · X 桥长 / Y 向上 / Z 横向")}</dd>
                <dt>{t("材料")}</dt>
                <dd>
                  {material
                    ? `E ${material.E_mpa.toLocaleString()} MPa · ν ${material.poisson} · ρ ${material.density_kg_m3} kg/m³`
                    : t("尚未指派")}
                </dd>
                <dt>{t("网格累计")}</dt>
                <dd>
                  {mesh
                    ? formatMessage("{0} 单元 / {1} 节点", mesh.elements.toLocaleString(), mesh.nodes.toLocaleString())
                    : t("等待网格")}
                </dd>
                <dt>{t("当前增量")}</dt>
                <dd>
                  {solver
                    ? formatMessage("{0}/20 · {1} 次迭代 · {2} MPa", solver.increment, solver.iterations, solver.max_stress_mpa)
                    : t("尚未求解")}
                </dd>
                {result && (
                  <>
                    <dt>{t("竖向位移范围")}</dt>
                    <dd>
                      {result.payload.min}—{result.payload.max} mm
                    </dd>
                  </>
                )}
                {stress && (
                  <>
                    <dt>{t("最大应力")}</dt>
                    <dd>{stress.payload.max} {t(" MPa（仅峰值，无空间场）")}</dd>
                  </>
                )}
              </dl>
            </div>
          )}
          <div className="l-object-foot">
            {t("对象按 ID 增量更新")}<br />
            {t("回退会移除尚未出现的对象")}</div>
        </aside>
        <section className="l-main">
          <div className="l-viewport">
            <div className="l-viewport-heading">
              <div>
                <span>{t("实时建模可视化")}</span>
                <h1>
                  {shown ? stepLabels[shown.step] : t("从第一条事件开始")}
                  <small>{localize(bridge.type)}</small>
                </h1>
              </div>
              <span className={"l-stream-state " + live.connection}>
                {live.connection === "connected" ? (
                  <Radio size={14} />
                ) : live.connection === "reconnecting" ? (
                  <WifiOff size={14} />
                ) : (
                  <Check size={14} />
                )}{" "}
                {job ? connectionLabels[live.connection] : t("尚未连接")}
              </span>
            </div>
            <div className="l-canvas-wrap">
              <Suspense fallback={<StateCard title={t("正在加载增量 3D 场景…")} />}>
                <Scene
                  events={all}
                  cursor={cursor}
                  selected={selected}
                  onSelect={setSelected}
                  layers={layers}
                />
              </Suspense>
              {!job && (
                <div className="l-start">
                  <span>
                    <Radio size={27} />
                  </span>
                  <h2>{t("让每一步建模都可见")}</h2>
                  <p>
                    {t("几何 → 材料 → 网格 → 约束 → 荷载 → 求解增量 → 结果。随时暂停播放、逐事件检查或重放。")}</p>
                  <button
                    className="l-btn primary"
                    disabled={live.busy}
                    onClick={() => void live.start()}
                  >
                    <Play size={16} />
                    {t("开始实时建模")}</button>
                  <small>{t("模拟事件源 · 无需真实求解器")}</small>
                </div>
              )}
              {job && !playing && cursor < all.length && (
                <div className="l-paused">
                  {t("播放已暂停 · ")}{all.length - cursor} {t(" 条事件待播放")}{job.status === "running" ? t(" · 后台仍在运行") : ""}
                </div>
              )}
              {snapshot.increment && (
                <div className="l-increment">
                  <span>{t("模拟求解器")}</span>
                  <strong>
                    {t("增量 ")}{snapshot.increment.payload.increment} /{" "}
                    {snapshot.increment.payload.total}
                  </strong>
                  <small>
                    {t("位移 ")}{snapshot.increment.payload.displacementMm.toFixed(2)}{" "}
                    {t("mm · 残差")}{" "}
                    {snapshot.increment.payload.residual.toExponential(2)}
                  </small>
                </div>
              )}
              {displayTerminal && job?.status !== "done" && (
                <div className={"l-terminal " + job?.status}>
                  {job?.status === "failed"
                    ? t("任务失败：保留最后有效场景，可逐步回放。")
                    : t("任务已取消：保留已接收的全部事件。")}
                </div>
              )}
            </div>
            <div className="l-view-foot">
              <span>
                {t("已播放 #")}{cursor} {t(" / 已接收 ")}{all.length}
              </span>
              <span>{snapshot.objects.size} {t(" 个场景对象")}</span>
              <span>{selected ? formatMessage("选中 {0}", selected) : t("点击构件查看 ID")}</span>
            </div>
          </div>
          {snapshot.result && (
            <div className="l-result-label">
              <span>
                <i />
                {t("构件位移示意 |Uy| ·")}{" "}
                {result ? `0—${Math.abs(result.payload.min)}` : "0—3.2"} mm
              </span>
              <strong>
                {imported
                  ? localize(syntheticRun.meta.note)
                  : t("模拟结果 · 不可作为有限元结果")}
              </strong>
            </div>
          )}
          {summary && (
            <details className="l-ai-summary">
              <summary>{t("AI 摘要 · ")}{summary.model} {t(" · 合成")}</summary>
              <p>{replay(summary.text)}</p>
              <p>{localize(summary.disclaimer)}</p>
            </details>
          )}
          <section className="l-player" aria-label={t("事件回放控制")}>
            <div className="l-player-top">
              <span>
                <Radio size={15} />
                <strong>
                  {job?.status === "running"
                    ? t("实时事件 / 缓冲回放")
                    : t("事件记录回放")}
                </strong>
              </span>
              <label>
                {t("速度")}{" "}
                <select
                  aria-label={t("回放速度")}
                  value={live.speed}
                  onChange={(e) => live.setSpeed(Number(e.target.value))}
                >
                  <option value={1}>1x</option>
                  <option value={2}>2x</option>
                  <option value={4}>4x</option>
                </select>
              </label>
            </div>
            <div className="l-play-controls">
              <button
                className="l-icon"
                aria-label={t("后退一个事件")}
                disabled={!cursor}
                onClick={() => live.seek(cursor - 1)}
              >
                <SkipBack size={18} />
              </button>
              <button
                className="l-btn primary"
                disabled={
                  !job || (!playing && atEnd && job.status !== "running")
                }
                onClick={() => live.setPlaying(!playing)}
              >
                {playing ? <Pause size={16} /> : <Play size={16} />}{" "}
                {playing ? t("暂停播放") : t("继续播放")}
              </button>
              <button
                className="l-icon"
                aria-label={t("前进一个事件")}
                disabled={!job || cursor >= all.length}
                onClick={() => live.seek(cursor + 1)}
              >
                <SkipForward size={18} />
              </button>
              <span className="l-player-divider" />
              <button
                className="l-btn"
                disabled={!all.length}
                onClick={live.replay}
              >
                <RotateCcw size={15} />
                {t("从头回放")}</button>
              <button
                className="l-btn live"
                disabled={!job || cursor === all.length}
                onClick={() => {
                  live.seek(all.length);
                  live.setPlaying(job?.status === "running");
                }}
              >
                <Radio size={14} />
                {t("跳至最新")}</button>
            </div>
            <label className="l-scrub">
              {t("事件位置")}{" "}
              <input
                type="range"
                aria-label={t("事件播放位置")}
                min={0}
                max={Math.max(1, all.length)}
                value={cursor}
                disabled={!all.length}
                onChange={(e) => live.seek(Number(e.target.value))}
              />
              <output>
                {cursor} / {all.length}
              </output>
            </label>
            <p>
              {t("暂停仅影响播放；后台事件继续接收和保存。取消任务会停止后台任务。")}</p>
          </section>
        </section>
        <aside className="l-timeline-panel">
          <div className="l-panel-heading">
            <span>{t("作业监控")}</span>
            <h2>{t("步骤与实时日志")}</h2>
            <button
              className="l-monitor-link"
              onClick={() =>
                document
                  .getElementById("live-event-log")
                  ?.scrollIntoView({ block: "nearest", behavior: "smooth" })
              }
            >
              {t("查看实时日志 ↓")}</button>
          </div>
          <div className="l-time-metrics">
            <div>
              <span>{t("任务用时")}</span>
              <strong>{duration(elapsed)}</strong>
            </div>
            <div>
              <span>{t("已播放时间")}</span>
              <strong>{duration(currentElapsed)}</strong>
            </div>
          </div>
          <ol className="l-step-list">
            {steps.map((step, index) => {
              const done =
                  (displayTerminal && job?.status === "done") ||
                  index < currentStep,
                active = index === currentStep && !done,
                state = done
                  ? "done"
                  : active
                    ? displayTerminal && job?.status !== "done"
                      ? job?.status
                      : "running"
                    : "pending";
              return (
                <li key={step} className={state}>
                  <span>
                    {done ? (
                      <Check size={13} />
                    ) : (
                      String(index + 1).padStart(2, "0")
                    )}
                  </span>
                  <strong>{stepLabels[step]}</strong>
                  <small>
                    {state === "done"
                      ? t("已完成")
                      : state === "failed"
                        ? t("失败")
                        : state === "cancelled"
                          ? t("已取消")
                          : state === "running"
                            ? t("进行中")
                            : t("待开始")}
                  </small>
                </li>
              );
            })}
          </ol>
          <div className="l-log-title" id="live-event-log">
            <Terminal size={15} />
            <strong>
              {job?.status === "running" ? t("实时事件日志") : t("回放事件日志")}
            </strong>
            <span>{job?.status === "running" ? t("接收端") : t("播放位置")}</span>
          </div>
          <div
            className="l-log"
            role="log"
            aria-label={t("实时建模日志")}
            aria-live="off"
          >
            {logs.length ? (
              logs.map((e) => (
                <article key={e.sequence}>
                  <span>
                    #{String(e.sequence).padStart(3, "0")}{" "}
                    <time>
                      {new Date(e.timestamp).toLocaleTimeString(locale, {
                        hour12: false,
                      })}
                    </time>
                  </span>
                  <p>{replay(e.message)}</p>
                  <small>{localize(e.type)}</small>
                </article>
              ))
            ) : (
              <p className="l-empty-small">{t("等待第一条事件…")}</p>
            )}
          </div>
          <div className="l-archive">
            {imported && (
              <a
                className="l-source-download"
                href="/data/modeling_events.json"
                download
              >
                {t("下载原始事件 JSON（66 条） ↗")}</a>
            )}
            <label>
              {t("任务记录")}<select
                aria-label={t("选择已保存任务")}
                value={job?.id || ""}
                onChange={(e) => live.select(e.target.value)}
              >
                {!job && <option value="">{t("尚无记录")}</option>}
                {live.archives.map((j) => (
                  <option key={j.id} value={j.id}>
                    {new Date(j.createdAt).toLocaleTimeString(locale)} ·{" "}
                    {labels[j.status]} · {j.events.length} {t(" 条")}</option>
                ))}
              </select>
            </label>
            <div>
              <button className="l-btn" disabled={!job} onClick={download}>
                <Download size={14} />
                {t("导出事件")}</button>
              <button
                className="l-btn"
                disabled={
                  live.connection !== "connected" || job?.status !== "running"
                }
                onClick={live.disconnect}
              >
                <WifiOff size={14} />
                {t("断线测试")}</button>
            </div>
          </div>
        </aside>
      </main>
      <footer className="l-footer">
        <span>
          <i />
          {liveConfig.mock ? t("浏览器事件存档") : t("SSE / 服务端事件日志")} {t(" · 按序号续传 · 事件时间戳回放")}</span>
        <span>{job ? job.id : t("当前没有运行中的作业")}</span>
      </footer>
      {showConnection && (
        <Dialog
          title={t("事件服务连接")}
          subtitle={
            liveConfig.mock
              ? t("当前使用浏览器内模拟 SSE 源。")
              : t("当前使用独立后端 SSE 服务。")
          }
          onClose={() => setShowConnection(false)}
        >
          <div className="l-settings">
            <p>API：{liveConfig.baseUrl}</p>
            <p>
              {t("模拟模式下，任务计划与收到的事件保存在本浏览器。真实服务模式通过请求头发送 Bearer token，不放入 URL。")}</p>
            {!liveConfig.mock && (
              <>
                <label>
                  {t("运行时访问令牌")}<input
                    aria-label={t("事件服务访问令牌")}
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                  />
                </label>
                <button
                  className="l-btn primary"
                  onClick={() => {
                    sessionStorage.setItem(
                      "smartbridge.access-token",
                      token.trim(),
                    );
                    setToken("");
                    live.reconnect();
                    setShowConnection(false);
                  }}
                >
                  {t("保存并重新连接")}</button>
              </>
            )}
            <small>{t("此版本仅包含 stub 求解器；结果没有工程验证效力。")}</small>
          </div>
        </Dialog>
      )}
    </div>
  );
}
