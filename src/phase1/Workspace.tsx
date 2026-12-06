import { siteName, useLanguage } from "../design/Language";
import "./map-chrome.css";
import { findProject } from "../projects/store";
import { chinese } from "../design/chinese";
import { HeaderControls } from "../design/Theme";
import suppliedDataset from "../../data/synthetic/bridges.json";
import { ReviewQueue } from "../phase2/ReviewQueue";
import React, {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import {
  NavLink,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Box,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Download,
  ExternalLink,
  FileText,
  Filter,
  FlaskConical,
  HelpCircle,
  Layers,
  List,
  LoaderCircle,
  Map as MapIcon,
  Menu,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  TriangleAlert,
  WifiOff,
  X,
} from "lucide-react";
import { api, config, setAccessToken } from "../api/client";
import {
  filterSchema,
  type Bridge,
  type BridgeFilter,
  type StatusFilter,
} from "../api/schema";
import { getMockScenario, setMockScenario, type Scenario } from "../api/mock";
import { StateCard, Term, Dialog, ViewBoundary, useNetwork } from "./shared";
import { ActivityView, TwinPreview, ModelMetadata } from "./views";
type MapProps = {
  bridges: Bridge[];
  selected: Bridge | undefined;
  onSelect: (b: Bridge) => void;
  region: string;
  forceState?: string | null;
  networkOffline?: boolean;
  onStateRetry?: () => void;
};
const BridgeMap = lazy(() => import("./MapView"));
const labels = {
  normal: "正常",
  inspection: "待检查",
  review: "待审核",
  unmodeled: "暂无模型",
};
const shapes = { normal: "●", inspection: "▲", review: "◆", unmodeled: "□" };
const date = (value: string | null, locale: string) =>
  value
    ? new Date(value + "T12:00:00").toLocaleDateString(locale, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "暂无记录";
function useDebounced(value: string) {
  const [d, setD] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setD(value), 200);
    return () => clearTimeout(t);
  }, [value]);
  return d;
}
export default function Workspace() {
  const { locale, localize, formatMessage, t } = useLanguage();
  const location = useLocation(),
    navigate = useNavigate(),
    queryClient = useQueryClient(),
    [params, setParams] = useSearchParams(),
    [search, setSearch] = useState(params.get("q") || ""),
    [scope, setScope] = useState("all"),
    [view, setView] = useState<"map" | "split" | "list">("map"),
    [selectedId, setSelectedId] = useState("SB-0001"),
    [sheet, setSheet] = useState(false),
    [menu, setMenu] = useState(false),
    [modal, setModal] = useState<
      "help" | "states" | "inspections" | "twin" | "export" | "planned" | null
    >(null),
    [planned, setPlanned] = useState(""),
    [scenario, setScenario] = useState<Scenario>(getMockScenario()),
    [token, setToken] = useState(""),
    [announcement, setAnnouncement] = useState("");
  const online = useNetwork(),
    query = useDebounced(search),
    isModels = location.pathname === "/models",
    isExplorer = ["/overview", "/models"].includes(location.pathname),
    parsedStatus = filterSchema.safeParse(params.get("status") || "all"),
    status: StatusFilter = isModels
      ? "ready"
      : parsedStatus.success
        ? parsedStatus.data
        : "all";
  const bbox =
    scope === "west"
      ? "-83.79,42.25,-83.73,42.34"
      : scope === "east"
        ? "-83.73,42.25,-83.63,42.34"
        : undefined;
  const filters = useMemo<BridgeFilter>(
    () => ({ q: query, status, bbox }),
    [query, status, bbox],
  );
  const inventory = useQuery({
    queryKey: ["bridges", filters, scenario],
    queryFn: ({ signal }) => api.bridges(filters, signal),
    placeholderData: keepPreviousData,
    retry: 1,
    networkMode: "always",
  });
  const selected = inventory.data?.items.find((b) => b.id === selectedId);
  const pendingSelected = inventory.data?.items[0];
  useEffect(() => {
    if (
      inventory.data &&
      !inventory.isPlaceholderData &&
      !inventory.data.items.some((b) => b.id === selectedId)
    )
      setSelectedId(pendingSelected?.id || "");
  }, [
    inventory.data,
    inventory.isPlaceholderData,
    pendingSelected?.id,
    selectedId,
  ]);
  useEffect(() => {
    if (isModels) setView("list");
  }, [isModels]);
  useEffect(() => {
    const q = params.get("q") || "";
    if (q !== search) setSearch(q);
  }, [location.search]);
  useEffect(() => {
    setMenu(false);
  }, [location.pathname]);
  useEffect(() => {
    if (!announcement) return;
    const t = setTimeout(() => setAnnouncement(""), 4000);
    return () => clearTimeout(t);
  }, [announcement]);
  const summary = inventory.data?.summary;
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (
        e.key === "/" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        isExplorer &&
        !modal &&
        !(
          e.target instanceof HTMLElement &&
          e.target.closest("input,textarea,select")
        )
      ) {
        e.preventDefault();
        document.querySelector<HTMLInputElement>(".p-search input")?.focus();
      }
      if (e.key === "Escape" && menu) setMenu(false);
    };
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, [isExplorer, modal, menu]);
  const changeStatus = (value: StatusFilter) => {
    const next = new URLSearchParams();
    if (value !== "all") next.set("status", value);
    setSearch("");
    if ((isModels && value !== "ready") || !isExplorer)
      navigate({ pathname: "/overview", search: next.toString() });
    else setParams(next, { replace: false });
  };
  const changeSearch = (value: string) => {
    setSearch(value);
    const next = new URLSearchParams(params);
    if (value) next.set("q", value);
    else next.delete("q");
    setParams(next, { replace: true });
  };
  const reset = () => {
    setScope("all");
    setSearch("");
    navigate("/overview");
  };
  const choose = (bridge: Bridge) => {
    setSelectedId(bridge.id);
    setSheet(true);
    setAnnouncement(formatMessage("已选中 {0}", localize(bridge.name)));
    document
      .getElementById("p-row-" + bridge.id)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const changeScenario = (value: Scenario) => {
    setScenario(value);
    setMockScenario(value);
    queryClient.cancelQueries();
    queryClient.removeQueries();
    setAnnouncement("模拟测试状态： " + value);
  };
  const plan = (feature: string) => {
    setPlanned(feature);
    setModal("planned");
  };
  const sheetPointer = useRef<{ y: number; pointer: number } | null>(null),
    suppressSheetClick = useRef(false);
  const dragStart = (e: React.PointerEvent<HTMLButtonElement>) => {
    suppressSheetClick.current = false;
    sheetPointer.current = { y: e.clientY, pointer: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const dragEnd = (e: React.PointerEvent<HTMLButtonElement>) => {
    const start = sheetPointer.current;
    if (start) {
      const distance = e.clientY - start.y;
      if (Math.abs(distance) > 25) {
        suppressSheetClick.current = true;
        setSheet(distance < 0);
        e.preventDefault();
      }
      sheetPointer.current = null;
    }
  };
  const inspectFromQueue = (id: string) => {
    setSelectedId(id);
    navigate("/overview");
    setSheet(true);
  };
  const retry = () => {
    if (scenario === "error" || scenario === "offline") {
      changeScenario("normal");
    } else void inventory.refetch();
  };
  return (
    <div className="p-app p-compact-chrome">
      <a
        href="#p-main"
        className="p-skip"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("p-main")?.focus();
        }}
      >
        {t("跳至桥梁浏览")}</a>
      <header className="p-header">
        <NavLink to="/" className="p-brand" aria-label={siteName}>
          <span>
            <BridgeIcon />
          </span>
          <span className="sb-brand-name">{siteName}</span>
        </NavLink>
        <nav className={menu ? "open" : ""} aria-label={t("工作区导航")}>
          {[
            { to: "/projects", label: "分析项目", icon: Layers },
            { to: "/overview", label: "桥梁地图", icon: MapIcon },
            { to: "/review", label: "审核队列", icon: ClipboardList },
          ].map((item) => (
            <NavLink
              to={item.to}
              key={item.to}
              className={({ isActive }) => (isActive ? "active" : "")}
            >
              {t(item.label)}
              {item.to === "/review" && (
                <span className="p-nav-count">
                  {summary?.awaitingReview ?? "—"}
                </span>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="p-header-tools">
          <HeaderControls />
          <details className="p-more-nav">
            <summary>
              {t("更多 ")}<ChevronDown size={14} />
            </summary>
            <div>
              <NavLink to="/models">{t("我的模型")}</NavLink>
              <NavLink to="/activity">{t("活动记录")}</NavLink>
              <button onClick={() => setModal("help")}>{t("帮助与连接设置")}</button>
              <button onClick={() => setModal("states")}>{t("界面状态测试")}</button>
            </div>
          </details>
          <button
            className="p-icon-button p-menu-button"
            aria-label={t("展开或收起导航")}
            aria-expanded={menu}
            onClick={() => setMenu((v) => !v)}
          >
            {menu ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </header>
      {(!online || scenario === "offline") && (
        <div className="p-offline-banner" role="status">
          <WifiOff size={17} />
          {scenario === "offline"
            ? t("离线测试中。重置测试状态即可重新连接。")
            : config.mock
              ? t("当前离线。仍可查看本地演示记录，底图和三维模型可能无法加载。")
              : t("当前离线。仍可查看已缓存的记录，重新连接后可加载新数据。")}
        </div>
      )}
      <main id="p-main" className="p-main" tabIndex={-1}>
        {isExplorer ? (
          <>
            <section className="p-explorer-toolbar">
              <div className="p-toolbar-title">
                <h1 className={isModels ? undefined : "p-sr-only"}>{isModels ? t("我的模型") : t("桥梁地图")}</h1>
                <div className="p-compact-counts">
                  <button
                    onClick={() => changeStatus("all")}
                    aria-pressed={status === "all"}
                  >
                    {(isModels ? inventory.data?.total : summary?.bridges) ?? "—"}{" "}
                    {isModels ? t("个模型") : t("座桥")}
                  </button>
                  {!isModels && (
                    <>
                      <span>·</span>
                      <button
                        onClick={() => changeStatus("ready")}
                        aria-pressed={status === "ready"}
                      >
                        {summary?.modelsReady ?? "—"} {t(" 个模型")}</button>
                    </>
                  )}
                </div>
                <span className="p-data-label">
                  {config.mock ? t("演示数据") : t("实时数据")}
                </span>
                {inventory.isFetching && !inventory.isPending && (
                  <LoaderCircle
                    className="spin"
                    size={15}
                    aria-label={t("正在更新结果")}
                  />
                )}
              </div>
              <div className="p-controls">
                <label className="p-sr-only" htmlFor="p-scope">
                  {t("地理范围")}</label>
                <div className="p-filter-select">
                <select
                  id="p-scope"
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                >
                  <option value="all">{t("安娜堡全域")}</option>
                  <option value="west">{t("安娜堡西部")}</option>
                  <option value="east">{t("安娜堡东部")}</option>
                </select>
                  <ChevronDown size={16} aria-hidden="true" />
                </div>
                <label className="p-sr-only" htmlFor="p-filter">
                  {t("桥梁状态")}</label>
                <div className="p-filter-select">
                <select
                  id="p-filter"
                  value={status}
                  onChange={(e) => changeStatus(e.target.value as StatusFilter)}
                >
                  <option value="all">{t("全部状态")}</option>
                  <option value="normal">{t("正常")}</option>
                  <option value="inspection">{t("待检查")}</option>
                  <option value="review">{t("待审核")}</option>
                  <option value="unmodeled">{t("暂无模型")}</option>
                  <option value="ready">{t("模型已就绪")}</option>
                  <option value="workflows">{t("AI 工作流")}</option>
                </select>
                  <ChevronDown size={16} aria-hidden="true" />
                </div>
                <div
                  className="p-view-toggle"
                  role="group"
                  aria-label={t("浏览视图")}
                >
                  {[
                    { value: "map", name: "地图", icon: MapIcon },
                    { value: "split", name: "地图与列表", icon: Layers },
                    { value: "list", name: "列表", icon: List },
                  ].map((item) => (
                    <button
                      key={item.value}
                      aria-pressed={view === item.value}
                      aria-label={t(item.name)}
                      title={t(item.name)}
                      onClick={() => setView(item.value as typeof view)}
                    >
                      <span>{item.value === "split" ? t("分栏") : t(item.name)}</span>
                    </button>
                  ))}
                </div>
              </div>
            </section>
            <div
              className={
                "p-workbench " +
                (view === "split" ? "split " : "") +
                (view === "list" ? "list-view " : "")
              }
            >
              <section className="p-explorer" aria-label={t("桥梁地图与列表")}>
                <div className="p-search">
                  <Search size={18} />
                  <input
                    aria-label={t("搜索桥梁")}
                    type="search"
                    value={search}
                    onChange={(e) => changeSearch(e.target.value)}
                    placeholder={t("搜索桥名、编号或河流…")}
                  />
                  {search && (
                    <button
                      aria-label={t("清除搜索")}
                      onClick={() => changeSearch("")}
                    >
                      <X size={15} />
                    </button>
                  )}
                  <kbd>/</kbd>
                </div>
                {inventory.isPending ? (
                  <InventorySkeleton />
                ) : inventory.isError && !inventory.data ? (
                  <StateCard
                    kind={
                      !online || scenario === "offline" ? "offline" : "error"
                    }
                    title={t("无法加载桥梁清单")}
                    description={localize(inventory.error.message)}
                    onRetry={retry}
                  />
                ) : inventory.data ? (
                  <>
                    <div className="p-explorer-content">
                      {view !== "map" && (
                        <div className="p-list" aria-label={t("桥梁列表")}>
                          <div className="p-list-head">
                            <span>{t("桥梁清单")}</span>
                            <span>{inventory.data.total}</span>
                          </div>
                          {inventory.data.items.length ? (
                            inventory.data.items.map((bridge) => (
                              <button
                                key={bridge.id}
                                id={"p-row-" + bridge.id}
                                className={
                                  "p-list-row " +
                                  (selectedId === bridge.id ? "selected" : "")
                                }
                                aria-pressed={selectedId === bridge.id}
                                onClick={() => choose(bridge)}
                              >
                                <span
                                  className={"p-status-shape " + bridge.status}
                                >
                                  {shapes[bridge.status]}
                                </span>
                                <span>
                                  <strong>{localize(bridge.name)}</strong>
                                  <small>
                                    {bridge.id} · {t(labels[bridge.status])}
                                  </small>
                                  {view === "list" && (
                                    <small>
                                      {localize(bridge.type)} · {bridge.length} {t(" m · 最近检查 ")}{t(date(bridge.inspection, locale))}
                                    </small>
                                  )}
                                </span>
                                {bridge.hasModel && <Box size={16} />}
                                <ChevronRight size={15} />
                              </button>
                            ))
                          ) : (
                            <StateCard
                              kind="empty"
                              title={t("没有符合条件的桥梁")}
                              description={t("请调整关键词、地理范围或状态筛选。")}
                              action={
                                <button className="p-btn" onClick={reset}>
                                  {t("重置筛选")}</button>
                              }
                            />
                          )}
                        </div>
                      )}
                      {view !== "list" && (
                        <div className="p-map-wrap">
                          <ViewBoundary label={t("地图")}>
                            <Suspense
                              fallback={<StateCard title={t("正在加载地图模块…")} />}
                            >
                              <BridgeMap
                                bridges={inventory.data.items}
                                selected={selected}
                                onSelect={choose}
                                region={scope}
                                forceState={
                                  scenario === "map-error" ? "error" : null
                                }
                                networkOffline={
                                  !online || scenario === "offline"
                                }
                                onStateRetry={() => {
                                  if (scenario === "map-error")
                                    changeScenario("normal");
                                }}
                              />
                            </Suspense>
                          </ViewBoundary>
                          {!inventory.data.items.length && (
                            <div className="p-map-empty">
                              <Search size={20} />
                              <strong>{t("没有符合条件的桥梁")}</strong>
                              <button className="p-text-button" onClick={reset}>
                                {t("重置筛选")}<ArrowRight size={14} />
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    {inventory.isError && inventory.data && (
                      <div className="p-stale-banner" role="alert">
                        <TriangleAlert size={15} />
                        {t("刷新失败，正在显示上次加载的清单")}<button onClick={retry}>{t("重试")}</button>
                      </div>
                    )}
                  </>
                ) : null}
              </section>
              <aside
                className={"p-details " + (sheet ? "expanded" : "")}
                aria-label={t("所选桥梁详情")}
              >
                <button
                  className="p-sheet-grip"
                  aria-label={sheet ? t("收起桥梁详情") : t("展开桥梁详情")}
                  aria-expanded={sheet}
                  onPointerDown={dragStart}
                  onPointerUp={dragEnd}
                  onPointerCancel={() => (sheetPointer.current = null)}
                  onClick={() => {
                    if (suppressSheetClick.current) {
                      suppressSheetClick.current = false;
                      return;
                    }
                    setSheet((s) => !s);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowUp") {
                      setSheet(true);
                      e.preventDefault();
                    }
                    if (e.key === "ArrowDown") {
                      setSheet(false);
                      e.preventDefault();
                    }
                  }}
                >
                  <span />
                  {localize(selected?.name || "桥梁详情")}
                  <ChevronDown size={16} />
                </button>
                {inventory.isPending ? (
                  <InventorySkeleton compact />
                ) : selected ? (
                  <>
                    <div className="p-details-scroll">
                      <div className="p-detail-eyebrow">
                        <span>{selected.id}</span>
                        <Badge bridge={selected} />
                      </div>
                      <h2>{localize(selected.name)}</h2>
                      <p className="p-river">
                        {localize(selected.river)}
                        <span>·</span>
                        {localize(selected.location)}
                      </p>
                      <dl className="p-key-indicators">
                        <Indicator
                          label={t("状况评分")}
                          value={
                            selected.condition === null
                              ? "尚未评估"
                              : `${selected.condition} / 9`
                          }
                          icon={<ShieldCheck size={15} />}
                          warning={
                            selected.condition !== null &&
                            selected.condition < 6
                          }
                        />
                        <Indicator
                          label={t("最近检查")}
                          value={date(selected.inspection, locale)}
                          icon={<Calendar size={15} />}
                        />
                        <Indicator
                          label={t("传感器状态")}
                          value={chinese(selected.sensor)}
                          icon={<Radio size={15} />}
                          warning={[
                            "Offline",
                            "Degraded",
                            "offline",
                            "partial",
                          ].includes(selected.sensor)}
                        />
                        <Indicator
                          label={t("未处理告警")}
                          value={
                            selected.alerts
                              ? `${selected.alerts} 项未处理`
                              : "无"
                          }
                          icon={
                            selected.alerts ? (
                              <TriangleAlert size={15} />
                            ) : (
                              <CheckCircle2 size={15} />
                            )
                          }
                          warning={selected.alerts > 0}
                        />
                      </dl>
                      {selected.alerts > 0 && (
                        <button
                          className="p-alert-link"
                          onClick={() => navigate("/review")}
                        >
                          <TriangleAlert size={16} />
                          {selected.alerts} {t(" 项未处理告警")}<span>
                            {t("审核队列 ")}<ArrowRight size={14} />
                          </span>
                        </button>
                      )}
                      <div className="p-preview-title">
                        <h3>{t("数字孪生")}</h3>
                        {selected.hasModel ? (
                          <Term
                            text={
                              selected.lod == null
                                ? "LOD 未评定"
                                : `LOD ${selected.lod}`
                            }
                            description={t("模型发展等级（LOD）描述构件几何和元数据的详细程度。本模型为示例，未经 LOD 300 认证。")}
                          />
                        ) : (
                          <span>{t("尚未创建")}</span>
                        )}
                      </div>
                      <div className="p-twin-box">
                        {findProject(selected.id) ? (
                          <div className="p-no-twin">
                            <strong>{t("用户参数模型")}</strong>
                            <p>
                              {t("该模型与分析报告保存在当前浏览器。请在分析工作台查看完整模型与结果。")}</p>
                            <button
                              className="p-btn primary"
                              onClick={() =>
                                navigate("/modeling/" + selected.id)
                              }
                            >
                              {t("打开模型与分析")}</button>
                          </div>
                        ) : (
                          <TwinPreview
                            key={selected.id}
                            bridge={selected}
                            offline={!online}
                          />
                        )}
                      </div>
                      {!selected.hasModel && (
                        <button
                          className="p-btn primary p-create"
                          onClick={() => navigate("/modeling/" + selected.id)}
                        >
                          {t("创建数字孪生")}<Plus size={16} />
                        </button>
                      )}
                      {config.mock && selected.id === "SB-0002" && (
                        <button
                          className="p-btn primary"
                          onClick={() => navigate("/modeling/SB-0002/live")}
                        >
                          {t("播放完整建模演示 · 66 条事件")}{" "}
                          <ChevronRight size={16} />
                        </button>
                      )}
                      {config.mock && selected.workflowIds.length > 0 && (
                        <details className="p-provenance">
                          <summary>{t("AI 工作流 · 合成数据")}</summary>
                          {suppliedDataset.ai_workflows
                            .filter((w) => w.bridge_id === selected.id)
                            .map((w) => (
                              <p key={w.id}>
                                <strong>{localize(w.name)}</strong>
                                <br />
                                {localize(w.status)} ·{" "}
                                {Math.round(w.progress * 100)}% · {w.model}
                              </p>
                            ))}
                        </details>
                      )}
                      <ModelMetadata bridge={selected} />
                      <div className="p-load-class">
                        <span>{t("荷载等级")}</span>
                        <strong>{localize(selected.load)}</strong>
                      </div>
                      <details className="p-provenance">
                        <summary>{t("数据来源与使用限制")}</summary>
                        <p>
                          {t("坐标：")}{" "}
                          <span>{localize(selected.source.coordinates)}</span>
                        </p>
                        <p>
                          {t("评分、检查记录和结构信息均为研究示例。百老汇桥的默认几何为示意模型。")}</p>
                      </details>
                    </div>
                    <div className="p-detail-actions">
                      <div>
                        <button
                          className="p-btn primary"
                          disabled={!selected.hasModel}
                          onClick={() =>
                            findProject(selected.id)
                              ? navigate("/modeling/" + selected.id)
                              : setModal("twin")
                          }
                        >
                          <Box size={16} />
                          {t("打开数字孪生")}<ArrowUpRight size={16} />
                        </button>
                        <button
                          className="p-btn analysis"
                          onClick={() => navigate("/modeling/" + selected.id)}
                        >
                          <Play size={15} />
                          {t("建模工作台")}</button>
                      </div>
                      <div>
                        <button
                          className="p-text-button"
                          onClick={() => setModal("inspections")}
                        >
                          <FileText size={15} />
                          {t("查看检查记录")}</button>
                        <button
                          className="p-text-button"
                          onClick={() => setModal("export")}
                        >
                          <Download size={15} />
                          {t("导出")}</button>
                      </div>
                    </div>
                  </>
                ) : (
                  <StateCard
                    kind="empty"
                    title={t("请选择桥梁")}
                    description={t("从地图标记或列表中选择一座桥梁。")}
                    action={
                      view === "map" ? (
                        <button
                          className="p-btn"
                          onClick={() => setView("split")}
                        >
                          <List size={16} />
                          {t("显示列表")}</button>
                      ) : undefined
                    }
                  />
                )}
              </aside>
            </div>
          </>
        ) : location.pathname === "/review" ? (
          <ReviewQueue onBridge={inspectFromQueue} />
        ) : (
          <ActivityView />
        )}
      </main>
      <footer className="p-footer">
        <span>
          <span className="p-footer-dot" />
          {config.mock
            ? t("示例桥梁为合成数据 · 用户项目需自行核对位置与分析范围")
            : t("研究数据接口已连接")}
          <span className="p-footer-separator">|</span>{t("三维模型与人工审核")}</span>
        <span>
          {!online
            ? t("离线")
            : inventory.isFetching
              ? t("正在更新数据…")
              : formatMessage("上次同步 {0}（美国东部时间）", new Date(
                  inventory.dataUpdatedAt || Date.now(),
                ).toLocaleTimeString("zh-CN", {
                  timeZone: "America/Detroit",
                  hour: "numeric",
                  minute: "2-digit",
                }))}
        </span>
      </footer>
      <span className="p-sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
      {modal && (
        <Dialog
          title={
            {
              help: "工作区帮助与连接",
              states: "测试界面状态",
              inspections: chinese(selected?.name || "") + " · 检查记录",
              twin: chinese(selected?.name || "数字孪生"),
              export: "导出桥梁数据",
              planned: planned,
            }[modal]
          }
          subtitle={
            modal === "states"
              ? t("开发工具 · 仅在本地模拟模式下可用")
              : modal === "twin"
                ? t("交互式 glTF 查看器 · 暂无求解结果")
                : undefined
          }
          wide={modal === "twin"}
          onClose={() => setModal(null)}
        >
          {modal === "help" && (
            <div className="p-dialog-body">
              <section className="p-callout">
                <strong>{t("模型与审核")}</strong>
                <p>
                  {t("可浏览桥梁、查看三维模型、提交人工审核决定，并在本浏览器中查看活动记录。")}</p>
              </section>
              <h3>{t("数据与结果")}</h3>
              <p>
                {t("桥梁属性和 AI 发现均为示例。实际有限元分析请使用本地 Abaqus。")}</p>
              <h3>{t("连接")}</h3>
              <dl className="p-settings">
                <div>
                  <dt>{t("接口地址")}</dt>
                  <dd>{config.baseUrl}</dd>
                </div>
                <div>
                  <dt>{t("模式")}</dt>
                  <dd>{config.mock ? t("本地模拟") : t("已验证身份的实时接口")}</dd>
                </div>
              </dl>
              {!config.mock && (
                <>
                  <label htmlFor="p-token">{t("访问令牌")}</label>
                  <input
                    id="p-token"
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder={t("输入机构签发的访问令牌")}
                  />
                  <button
                    className="p-btn"
                    onClick={() => {
                      setAccessToken(token);
                      setToken("");
                      void queryClient.invalidateQueries();
                      setAnnouncement("接口会话已更新。");
                    }}
                  >
                    {t("在当前浏览器会话中使用")}</button>
                  <p className="p-note">{t("令牌仅保存在当前浏览器会话中。")}</p>
                </>
              )}
              <p className="p-note">
                {t("按 Tab 键切换标记与控件，按 Esc 键关闭对话框。可拖动移动端详情面板，也可用 ↑／↓ 键展开或收起。")}</p>
              <button
                className="p-text-button"
                onClick={() => setModal("states")}
              >
                <Settings2 size={16} />
                {t("测试加载、空白、错误和离线状态")}</button>
            </div>
          )}
          {modal === "states" && (
            <div className="p-dialog-body">
              <p>{t("切换模拟接口状态，检查页面如何恢复。")}</p>
              <div className="p-scenario-grid">
                {(
                  [
                    {
                      id: "normal",
                      label: "正常",
                      detail: "返回八座桥梁",
                    },
                    {
                      id: "loading",
                      label: "加载中",
                      detail: "每次模拟响应延迟 4.5 秒",
                    },
                    {
                      id: "empty",
                      label: "空结果",
                      detail: "返回空结果",
                    },
                    {
                      id: "error",
                      label: "接口错误",
                      detail: "返回 HTTP 503",
                    },
                    {
                      id: "offline",
                      label: "离线",
                      detail: "拒绝接口请求并显示离线状态",
                    },
                    {
                      id: "map-error",
                      label: "地图不可用",
                      detail: "显示底图错误和重试按钮",
                    },
                    {
                      id: "twin-error",
                      label: "数字孪生不可用",
                      detail: "模拟模型元数据加载错误",
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    disabled={!config.mock}
                    className={scenario === item.id ? "selected" : ""}
                    onClick={() => {
                      changeScenario(item.id);
                      setModal(null);
                    }}
                  >
                    <strong>{t(item.label)}</strong>
                    <span>{t(item.detail)}</span>
                    {scenario === item.id && <Check size={17} />}
                  </button>
                ))}
              </div>
              {!config.mock && (
                <p className="p-note">{t("实时接口模式下无法模拟界面状态。")}</p>
              )}
              <button
                className="p-btn"
                onClick={() => {
                  changeScenario("normal");
                  setModal(null);
                }}
                disabled={!config.mock}
              >
                <RefreshCw size={16} />
                {t("重置模拟状态")}</button>
            </div>
          )}
          {modal === "twin" && selected && (
            <div className="p-large-twin">
              <TwinPreview bridge={selected} large offline={!online} />
              <div>
                <span>
                  {t("结构类型： ")}{localize(selected.type)} · v{selected.version}
                </span>
                <label>
                  <input type="checkbox" disabled />
                  {t("结果叠加层 ")}<span>{t("（暂无分析结果）")}</span>
                </label>
              </div>
              <p className="p-note">
                {t("可旋转、缩放、重置视角和查看剖面。点击模型中的构件，或使用下拉框选择构件。")}</p>
            </div>
          )}
          {modal === "inspections" && selected && (
            <div className="p-dialog-body">
              <span className="p-small-tag">{t("示例检查记录")}</span>
              {selected.inspectionRecords.length ? (
                selected.inspectionRecords.map((record, i) => (
                  <article className="p-inspection" key={i}>
                    <Calendar size={20} />
                    <div>
                      <strong>{localize(record.title)}</strong>
                      <p>
                        {t(date(record.date, locale))} · {localize(record.result)}
                      </p>
                      <p>{t("荷载等级： ")}{localize(selected.load)}</p>
                    </div>
                  </article>
                ))
              ) : (
                <StateCard
                  kind="empty"
                  title={t("暂无检查记录")}
                  description={t("当前数据源暂无该桥梁的检查记录。")}
                />
              )}
            </div>
          )}
          {modal === "planned" && (
            <div className="p-dialog-body">
              <section className="p-callout">
                <strong>
                  {planned === "运行分析" ? t("分析向导") : t("数字孪生生成暂不可用")}
                </strong>
                <p>
                  {planned === "运行分析"
                    ? t("求解请使用建模工作台的本地 Abaqus 流程。")
                    : t("数字孪生生成需要数据导入和重建服务。此演示可查看已有的 glTF 示例模型。")}
                </p>
              </section>
              <p>{t("当前没有提交作业，也没有生成工程结果。")}</p>
              <button className="p-btn" onClick={() => setModal(null)}>
                {t("返回桥梁详情")}</button>
            </div>
          )}
          {modal === "export" && (
            <div className="p-dialog-body">
              <p>
                {selected
                  ? localize(selected.name)
                  : formatMessage("{0} 座桥梁", inventory.data?.total)}{" "}
                {t("· 示例属性")}</p>
              <button
                className="p-export-option"
                onClick={() =>
                  exportData(
                    selected ? [selected] : inventory.data?.items || [],
                    "csv",
                  )
                }
              >
                <FileText size={23} />
                <span>
                  <strong>CSV</strong>{t("桥梁指标与模型元数据")}</span>
                <Download size={18} />
              </button>
              <button
                className="p-export-option"
                onClick={() =>
                  exportData(
                    selected ? [selected] : inventory.data?.items || [],
                    "geojson",
                  )
                }
              >
                <MapIcon size={23} />
                <span>
                  <strong>GeoJSON</strong>{t("供地理信息系统使用的坐标和桥梁属性")}</span>
                <Download size={18} />
              </button>
              <p className="p-note">{t("导出的工程数值均为示例。")}</p>
            </div>
          )}
        </Dialog>
      )}
    </div>
  );
}
function Indicator({
  label,
  value,
  icon,
  warning = false,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
  warning?: boolean;
}) {
  const { t } = useLanguage();
  return (
    <div className={"p-indicator " + (warning ? "warning" : "")}>
      <dt>
        {icon}
        {t(label)}
      </dt>
      <dd>{t(value)}</dd>
    </div>
  );
}
function Badge({ bridge }: { bridge: Bridge }) {
  const { t } = useLanguage();
  return (
    <span className={"p-badge " + bridge.status}>
      <i>{shapes[bridge.status]}</i>
      {t(labels[bridge.status])}
    </span>
  );
}
function InventorySkeleton({ compact = false }: { compact?: boolean }) {
  const { t } = useLanguage();
  return (
    <div
      className={"p-skeleton " + (compact ? "compact" : "")}
      role="status"
      aria-label={t("正在加载桥梁清单")}
    >
      <div />
      <div />
      <div />
      <div />
      <span>
        <LoaderCircle className="spin" size={17} />
        {t("正在加载桥梁数据…")}</span>
    </div>
  );
}
function BridgeIcon() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
    >
      <path d="M3 19V6m18 13V6M3 9c5 9 13 9 18 0M2 19h20M7 14v5m5-3v3m5-5v5" />
    </svg>
  );
}
function exportData(bridges: Bridge[], format: "csv" | "geojson") {
  let text: string;
  if (format === "geojson")
    text = JSON.stringify(
      {
        type: "FeatureCollection",
        features: bridges.map((b) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: b.coordinates },
          properties: {
            id: b.id,
            name: b.name,
            status: b.status,
            condition: b.condition,
            lastInspection: b.inspection,
            sensor: b.sensor,
            alerts: b.alerts,
            type: b.type,
            length: b.length,
            year: b.year,
            modelVersion: b.version,
            illustrative: true,
          },
        })),
      },
      null,
      2,
    );
  else {
    const cell = (value: unknown) => {
      const s = String(value ?? "");
      return (
        '"' +
        (/^[=+\-@\t\r]/.test(s) ? "'" : "") +
        s.replaceAll('"', '""') +
        '"'
      );
    };
    text =
      "\ufeff" +
      [
        [
          "ID",
          "Name",
          "Longitude",
          "Latitude",
          "Status",
          "Condition",
          "最近检查",
          "Sensors",
          "Alerts",
          "Structure",
          "长度（米）",
          "Year",
          "Version",
          "数据来源",
        ],
        ...bridges.map((b) => [
          b.id,
          b.name,
          ...b.coordinates,
          b.status,
          b.condition,
          b.inspection,
          b.sensor,
          b.alerts,
          b.type,
          b.length,
          b.year,
          b.version,
          "示例数据",
        ]),
      ]
        .map((row) => row.map(cell).join(","))
        .join("\r\n");
  }
  const url = URL.createObjectURL(
    new Blob([text], {
      type:
        format === "csv" ? "text/csv;charset=utf-8" : "application/geo+json",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "smartbridge." + (format === "csv" ? "csv" : "geojson");
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
