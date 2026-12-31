import { femPropName } from "./FemComponentPanel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLanguage } from "../design/Language";
import {
  fem,
  type FemBranchResponse,
  type FemConvergencePoint,
  type FemStagedGeometry,
  type FemVersionCompareResponse,
  type FemVersionItem,
  type FemVersionsResponse,
} from "../setup/connector";
import "./femVersions.css";

type TabId = "timeline" | "compare" | "convergence" | "geometry";
type KindFilter = "all" | "checkpoint" | "snapshot" | "round" | "change" | "current" | "solved" | "unsolved";

function shortSha(sha: string | null | undefined): string {
  if (!sha) return "—";
  return sha.slice(0, 10);
}

function fmtTime(iso: string | null | undefined, en: boolean): string {
  if (!iso) return en ? "No time recorded" : "没有时间记录";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(en ? "en-US" : "zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function makeIdemKey(prefix: string): string {
  const rand = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

function kindLabel(kind: FemVersionItem["kind"] | FemStagedGeometry["source"], en: boolean): string {
  switch (kind) {
    case "checkpoint":
      return en ? "Checkpoint" : "检查点";
    case "snapshot":
      return en ? "Site snapshot" : "站点快照";
    case "round":
      return en ? "Calibration round" : "校准轮次";
    case "change":
      return en ? "Local edit" : "局部修改";
    case "current":
      return en ? "Current model" : "当前模型";
    default:
      return kind;
  }
}

function checkItemLabel(id: string, en: boolean): string {
  const zhMap: Record<string, string> = {
    fit: "模态拟合",
    motion: "测点参与运动",
    state: "设计状态",
    check: "留出验证",
    supports: "支座反力",
    weight: "自重核对",
    modes: "提取频段",
    count: "参数数量与独立性",
    ranges: "参数物理范围",
  };
  const enMap: Record<string, string> = {
    fit: "Modal fit",
    motion: "Sensor motion",
    state: "Design state",
    check: "Hold-out check",
    supports: "Support reactions",
    weight: "Weight check",
    modes: "Mode range",
    count: "Parameter count",
    ranges: "Parameter ranges",
  };
  return (en ? enMap[id] : zhMap[id]) || id;
}

function checkStatusLabel(status: string | null | undefined, en: boolean): string {
  if (!status || status === "not_solved") return en ? "Not solved" : "未求解";
  if (status === "not_checked") return en ? "Not checked" : "未检查";
  if (status === "pass" || status === "ok") return en ? "Pass" : "通过";
  if (status === "fail") return en ? "Fail" : "未通过";
  if (status === "warn" || status === "warning") return en ? "Warning" : "警告";
  if (status === "pending" || status === "check_pending") return en ? "Pending hold-out" : "待揭示";
  return status;
}

function checkStatusBadgeClass(status: string | null | undefined): string {
  if (status === "pass" || status === "ok") return "is-ok";
  if (status === "fail") return "is-err";
  if (status === "warn" || status === "warning" || status === "pending" || status === "check_pending") return "is-warn";
  return "";
}

function ConvergenceChart({ points, en }: { points: FemConvergencePoint[]; en: boolean }) {
  const w = 720;
  const h = 230;
  const padL = 48;
  const padR = 48;
  const padT = 20;
  const padB = 42;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const errs = points.map((p) => p.maxAbsErrorPct).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const maxErr = errs.length ? Math.max(5, Math.ceil(Math.max(...errs) * 1.15)) : 10;

  const xOf = (idx: number) => (points.length <= 1 ? padL + plotW / 2 : padL + (idx / (points.length - 1)) * plotW);
  const yErr = (val: number) => padT + plotH - Math.min(1, Math.max(0, val / maxErr)) * plotH;
  const yMac = (val: number) => padT + plotH - Math.min(1, Math.max(0, val)) * plotH;

  // Build segmented paths that BREAK at unsolved rounds (never connect across gaps!)
  const buildSegments = (vals: (number | null)[], yFn: (v: number) => number) => {
    const segs: string[] = [];
    let cur: string[] = [];
    vals.forEach((v, i) => {
      if (typeof v === "number" && Number.isFinite(v)) {
        cur.push(`${cur.length === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yFn(v).toFixed(1)}`);
      } else if (cur.length > 0) {
        if (cur.length > 1) segs.push(cur.join(" "));
        cur = [];
      }
    });
    if (cur.length > 1) segs.push(cur.join(" "));
    return segs;
  };

  const errSegs = buildSegments(points.map((p) => p.maxAbsErrorPct), yErr);
  const macSegs = buildSegments(points.map((p) => p.minMac), yMac);

  return (
    <div className="fv-chart-wrap">
      <svg className="fv-chart-svg" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={en ? "Calibration convergence curve" : "校准收敛曲线"}>
        <rect x={padL} y={padT} width={plotW} height={plotH} fill="none" stroke="var(--line, #d8dee6)" />
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padT + plotH * (1 - t);
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="var(--line, #d8dee6)" strokeDasharray="3,4" strokeOpacity={0.65} />
              <text x={padL - 6} y={y + 4} textAnchor="end" fontSize="10.5" fill="#2563eb">
                {(maxErr * t).toFixed(1)}%
              </text>
              <text x={padL + plotW + 6} y={y + 4} textAnchor="start" fontSize="10.5" fill="#16a34a">
                {t.toFixed(2)}
              </text>
            </g>
          );
        })}

        {errSegs.map((d, i) => (
          <path key={`e-${i}`} d={d} fill="none" stroke="#2563eb" strokeWidth={2} />
        ))}
        {macSegs.map((d, i) => (
          <path key={`m-${i}`} d={d} fill="none" stroke="#16a34a" strokeWidth={2} strokeDasharray="5,3" />
        ))}

        {points.map((p, i) => {
          const x = xOf(i);
          return (
            <g key={p.roundId}>
              <text x={x} y={h - 14} textAnchor="middle" fontSize="10.5" fill="var(--ink-2, #526071)">
                {p.roundId}
              </text>
              {!p.solved || (p.maxAbsErrorPct === null && p.minMac === null) ? (
                <text x={x} y={padT + plotH / 2} textAnchor="middle" fontSize="10" fill="var(--ink-3, #8c9aab)">
                  {en ? "unsolved" : "未求解"}
                </text>
              ) : null}
              {typeof p.maxAbsErrorPct === "number" && (
                <circle cx={x} cy={yErr(p.maxAbsErrorPct)} r={4.2} fill="#2563eb">
                  <title>{`${p.roundId}: ${en ? "Max |error|" : "最大绝对误差"} ${p.maxAbsErrorPct.toFixed(2)}%`}</title>
                </circle>
              )}
              {typeof p.minMac === "number" && (
                <rect x={x - 3.5} y={yMac(p.minMac) - 3.5} width={7} height={7} fill="#16a34a">
                  <title>{`${p.roundId}: ${en ? "Min MAC" : "最小 MAC"} ${p.minMac.toFixed(3)}`}</title>
                </rect>
              )}
            </g>
          );
        })}

        <text x={padL} y={13} fontSize="11" fill="#2563eb">{en ? "Max |Freq Error| (%)" : "最大频率绝对误差 (%)"}</text>
        <text x={padL + plotW} y={13} textAnchor="end" fontSize="11" fill="#16a34a">{en ? "Min MAC" : "最小 MAC"}</text>
      </svg>
    </div>
  );
}

function StagedGeometrySvg({
  stage,
  viewMode,
  en,
}: {
  stage: FemStagedGeometry;
  viewMode: "iso" | "elev";
  en: boolean;
}) {
  const diff = stage.diffFromPrevious;
  const addedSet = new Set(diff?.added ?? []);
  const modSet = new Set((diff?.modified ?? []).map((m) => m.id));

  const project = (pt: number[]) => {
    const x = pt[0] ?? 0;
    const y = pt[1] ?? 0;
    const z = pt[2] ?? 0;
    if (viewMode === "elev") {
      return stage.up === "y" ? [x, -y] : [x, -z];
    }
    if (stage.up === "y") {
      return [x * 0.86 - z * 0.5, -y + x * 0.16 + z * 0.28];
    }
    return [x * 0.86 - y * 0.5, -z + x * 0.16 + y * 0.28];
  };

  const rendered = useMemo(() => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const items: { cid: string; status: "added" | "modified" | "unchanged"; d: string }[] = [];

    for (const [cid, comp] of Object.entries(stage.components || {})) {
      const status: "added" | "modified" | "unchanged" = addedSet.has(cid)
        ? "added"
        : modSet.has(cid)
          ? "modified"
          : "unchanged";
      for (const poly of comp.polylines || []) {
        if (!poly.length) continue;
        const pts2: string[] = [];
        for (const p of poly) {
          const [px, py] = project(p);
          if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          pts2.push(`${px.toFixed(2)},${py.toFixed(2)}`);
        }
        if (pts2.length >= 2) {
          items.push({ cid, status, d: `M${pts2.join(" L")}` });
        }
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
      return { viewBox: "0 0 100 60", strokeW: 1, items: [] };
    }
    const spanX = Math.max(1e-3, maxX - minX);
    const spanY = Math.max(1e-3, maxY - minY);
    const pad = Math.max(spanX, spanY) * 0.08;
    const strokeW = Math.max(spanX, spanY) * 0.0055;
    return {
      viewBox: `${(minX - pad).toFixed(2)} ${(minY - pad).toFixed(2)} ${(spanX + pad * 2).toFixed(2)} ${(spanY + pad * 2).toFixed(2)}`,
      strokeW,
      items,
    };
  }, [stage, viewMode]);

  if (!rendered.items.length) {
    return (
      <div className="fv-empty">
        {en ? "No polyline coordinates recorded in this geometry snapshot." : "该阶段几何文件中没有可绘制的线段坐标。"}
      </div>
    );
  }

  return (
    <div className="fv-stage-svg-wrap">
      <svg
        className="fv-stage-svg"
        viewBox={rendered.viewBox}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={en ? "Staged geometry preview" : "分阶段几何预览"}
      >
        {rendered.items.map((it, i) => {
          const color =
            it.status === "added"
              ? "#16a34a"
              : it.status === "modified"
                ? "#d97706"
                : "#64748b";
          const sw = it.status === "unchanged" ? rendered.strokeW : rendered.strokeW * 1.6;
          return (
            <path
              key={`${it.cid}-${i}`}
              d={it.d}
              fill="none"
              stroke={color}
              strokeWidth={sw}
              strokeLinecap="round"
              strokeOpacity={it.status === "unchanged" ? 0.58 : 0.96}
            >
              <title>{it.cid}</title>
            </path>
          );
        })}
      </svg>
    </div>
  );
}

export default function FemVersions({
  taskName,
  connectorKey,
  runId: propRunId,
  offline = false,
  onChanged,
  onContinueFromRound,
}: {
  taskName: string;
  connectorKey: string;
  runId: string;
  offline?: boolean;
  onChanged?: () => void;
  onContinueFromRound?: (roundId: string) => void;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const pick = (zh: string, e: string) => (en ? e : zh);

  const [tab, setTab] = useState<TabId>("timeline");
  const [viewingRun, setViewingRun] = useState<string>(propRunId);
  const [data, setData] = useState<FemVersionsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [searchText, setSearchText] = useState("");

  // Branch UI state
  const [branchTarget, setBranchTarget] = useState<FemVersionItem | null>(null);
  const [branchLabel, setBranchLabel] = useState("");
  const [branchBusy, setBranchBusy] = useState(false);
  const [branchResult, setBranchResult] = useState<FemBranchResponse | null>(null);
  const [branchError, setBranchError] = useState<string | null>(null);
  const branchIdemRef = useRef<string>("");

  // Switch active run UI state
  const [switchConfirmRun, setSwitchConfirmRun] = useState<string | null>(null);
  const [switchBusy, setSwitchBusy] = useState(false);
  const [switchNotice, setSwitchNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Compare UI state
  const [cmpA, setCmpA] = useState<string>("");
  const [cmpB, setCmpB] = useState<string>("");
  const [cmpData, setCmpData] = useState<FemVersionCompareResponse | null>(null);
  const [cmpLoading, setCmpLoading] = useState(false);
  const [cmpError, setCmpError] = useState<string | null>(null);

  // Staged geometry UI state
  const [stageIdx, setStageIdx] = useState(0);
  const [geoViewMode, setGeoViewMode] = useState<"iso" | "elev">("iso");

  // Sequence refs to discard late responses when switching runs or versions
  const listSeqRef = useRef(0);
  const cmpSeqRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setViewingRun(propRunId);
  }, [propRunId]);

  const loadVersions = useCallback(async (targetRun: string, isReconnect = false) => {
    if (!taskName || !connectorKey) return;
    const seq = ++listSeqRef.current;
    if (isReconnect) setReconnecting(true);
    else setLoading(true);
    setError(null);
    try {
      const resp = await fem.versions(connectorKey, taskName, targetRun);
      if (seq !== listSeqRef.current) return;
      setData(resp);
      setReconnecting(false);
      // Pre-select A/B if not yet chosen
      setCmpA((prev) => {
        if (prev && (resp.items.some((i) => i.id === prev) || prev.startsWith("run:"))) return prev;
        return resp.items[0]?.id ?? "";
      });
      setCmpB((prev) => {
        if (prev && (resp.items.some((i) => i.id === prev) || prev.startsWith("run:"))) return prev;
        return resp.items[resp.items.length - 1]?.id ?? resp.items[0]?.id ?? "";
      });
      setStageIdx((prev) => Math.min(prev, Math.max(0, resp.stagedGeometries.length - 1)));
    } catch (cause) {
      if (seq !== listSeqRef.current) return;
      const msg = cause instanceof Error ? cause.message : String(cause);
      setError(msg);
      setReconnecting(true);
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = window.setTimeout(() => {
        void loadVersions(targetRun, true);
      }, 4000);
    } finally {
      if (seq === listSeqRef.current) setLoading(false);
    }
  }, [taskName, connectorKey]);

  useEffect(() => {
    void loadVersions(viewingRun, false);
    return () => {
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
    };
  }, [viewingRun, loadVersions]);

  const runCompare = useCallback(async (a: string, b: string) => {
    if (!taskName || !connectorKey || !a || !b) return;
    const seq = ++cmpSeqRef.current;
    setCmpLoading(true);
    setCmpError(null);
    try {
      const resp = await fem.compareVersions(connectorKey, taskName, a, b, viewingRun);
      if (seq !== cmpSeqRef.current) return;
      setCmpData(resp);
    } catch (cause) {
      if (seq !== cmpSeqRef.current) return;
      setCmpError(cause instanceof Error ? cause.message : String(cause));
      setCmpData(null);
    } finally {
      if (seq === cmpSeqRef.current) setCmpLoading(false);
    }
  }, [taskName, connectorKey, viewingRun]);

  useEffect(() => {
    if (tab === "compare" && cmpA && cmpB) {
      void runCompare(cmpA, cmpB);
    }
  }, [tab, cmpA, cmpB, runCompare]);

  const actionsDisabled = offline || reconnecting || loading;

  const filteredItems = useMemo(() => {
    const items = data?.items ?? [];
    const q = searchText.trim().toLowerCase();
    return items.filter((it) => {
      if (kindFilter === "solved" && !it.solved) return false;
      if (kindFilter === "unsolved" && it.solved) return false;
      if (kindFilter !== "all" && kindFilter !== "solved" && kindFilter !== "unsolved" && it.kind !== kindFilter) return false;
      if (q) {
        const hay = `${it.id} ${it.label} ${it.note ?? ""} ${it.modelSha256 ?? ""} ${it.resultVersion ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, kindFilter, searchText]);

  const compareOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [];
    for (const it of data?.items ?? []) {
      opts.push({
        value: it.id,
        label: `${it.id} · ${kindLabel(it.kind, en)} · ${it.label} (${it.solved ? pick("已求解", "solved") : pick("未求解", "unsolved")})`,
      });
    }
    for (const r of data?.runs ?? []) {
      if (r.runId === data?.run) continue;
      opts.push({
        value: `run:${r.runId}`,
        label: `${pick("其他运行", "Run")} · ${r.runId}${r.label ? ` (${r.label})` : ""}`,
      });
    }
    return opts;
  }, [data, en]);

  const handleOpenBranch = (item: FemVersionItem) => {
    setBranchTarget(item);
    setBranchLabel("");
    setBranchError(null);
    setBranchResult(null);
    branchIdemRef.current = makeIdemKey(`br-${item.id}`);
  };

  const handleConfirmBranch = async () => {
    if (!branchTarget || branchBusy || actionsDisabled || data?.isRunning) return;
    setBranchBusy(true);
    setBranchError(null);
    try {
      const idem = branchIdemRef.current || makeIdemKey(`br-${branchTarget.id}`);
      branchIdemRef.current = idem;
      const res = await fem.branchFromCheckpoint(connectorKey, {
        task: taskName,
        run: viewingRun,
        checkpoint: branchTarget.id,
        label: branchLabel.trim() || undefined,
        idempotencyKey: idem,
      });
      setBranchResult(res);
      setBranchTarget(null);
      await loadVersions(viewingRun, false);
      onChanged?.();
    } catch (cause) {
      setBranchError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBranchBusy(false);
    }
  };

  const handleConfirmSwitchRun = async (targetRunId: string) => {
    if (switchBusy || actionsDisabled || data?.isRunning) return;
    setSwitchBusy(true);
    setSwitchNotice(null);
    try {
      await fem.switchActiveRun(connectorKey, {
        task: taskName,
        run: targetRunId,
        confirmed: true,
      });
      setSwitchConfirmRun(null);
      setSwitchNotice({
        ok: true,
        text: pick(
          `已将 ${targetRunId} 设为插件的当前运行。`,
          `Set ${targetRunId} as the active run in the plugin.`,
        ),
      });
      setViewingRun(targetRunId);
      await loadVersions(targetRunId, false);
      onChanged?.();
    } catch (cause) {
      setSwitchNotice({
        ok: false,
        text: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setSwitchBusy(false);
    }
  };

  const activeStage = data?.stagedGeometries[Math.min(stageIdx, Math.max(0, (data?.stagedGeometries.length ?? 1) - 1))];

  return (
    <section className="fv-panel" aria-label={pick("版本、检查点与分支", "Versions, checkpoints, and branches")}>
      <div className="fv-header">
        <div className="fv-title-group">
          <h3 className="fv-title">{pick("版本、检查点、分支与对比", "Versions, Checkpoints, Branches & Compare")}</h3>
          <p className="fv-subtitle">
            {pick(
              "查看检查点、快照与校准轮次；切换历史运行仅改变网页视图，不会修改插件当前运行。",
              "Inspect checkpoints, snapshots, and calibration rounds. Viewing a historical run only changes what the website displays.",
            )}
          </p>
        </div>
        <button
          type="button"
          className="fv-btn"
          disabled={loading}
          onClick={() => void loadVersions(viewingRun, false)}
        >
          {loading ? pick("读取中…", "Refreshing…") : pick("重新读取真实状态", "Reload real state")}
        </button>
      </div>

      {(offline || reconnecting) && (
        <div className="fv-banner is-warn" role="status">
          <span>
            {pick(
              "连接已断开，正在自动重连并重新读取真实状态。重连期间已禁用创建分支和切换运行按钮，防止重复提交。",
              "Disconnected. Reconnecting automatically and reloading real state. Branch and switch actions are disabled during reconnection to prevent duplicate submissions.",
            )}
          </span>
          <button type="button" className="fv-btn is-small" onClick={() => void loadVersions(viewingRun, true)}>
            {pick("立即重试连接", "Retry now")}
          </button>
        </div>
      )}

      {error && !reconnecting && (
        <div className="fv-banner is-err" role="alert">
          <span>{error}</span>
        </div>
      )}

      {data?.isRunning && (
        <div className="fv-banner is-warn" role="status">
          <span>
            {en
              ? data.runningReasonEn || "This run is currently active. Branching and switching active run are disabled until it stops or pauses."
              : data.runningReasonZh || "当前运行正在执行中，暂不允许开分支或切换当前运行。"}
          </span>
        </div>
      )}

      {branchResult && (
        <div className={`fv-banner ${branchResult.originalUnchanged ? "is-ok" : "is-err"}`} role="status">
          <span>
            {branchResult.duplicate
              ? pick(
                  `已拦截重复提交：该请求已创建分支 ${branchResult.newRunId ?? ""}，未重复执行。`,
                  `Duplicate request ignored: branch ${branchResult.newRunId ?? ""} was already created.`,
                )
              : pick(
                  `已从检查点 ${branchResult.fromCheckpoint} 创建新运行 ${branchResult.newRunId ?? ""}（未设为当前运行）。原运行文件校验：${branchResult.originalUnchanged ? "完全一致，未被修改" : "发现差异，请检查"}（核对 ${branchResult.integrityCheck.beforeCount} 个文件）。`,
                  `Created new run ${branchResult.newRunId ?? ""} from ${branchResult.fromCheckpoint} (not activated). Original run integrity: ${branchResult.originalUnchanged ? "unchanged" : "modified"} (${branchResult.integrityCheck.beforeCount} files checked).`,
                )}
          </span>
        </div>
      )}

      {switchNotice && (
        <div className={`fv-banner ${switchNotice.ok ? "is-ok" : "is-err"}`} role="status">
          <span>{switchNotice.text}</span>
        </div>
      )}

      {/* Runs Switcher */}
      {data && data.runs.length > 0 && (
        <div className="fv-runs-bar">
          <strong style={{ fontSize: 12.5 }}>
            {pick("运行列表（当前查看：", "Runs (viewing: ")}
            <span className="fv-mono">{data.run}</span>
            {data.isActiveRun ? pick("，插件当前运行）", ", active)") : pick("，历史视图）", ", historical view)")}
          </strong>
          <div className="fv-runs-list">
            {data.runs.map((r) => {
              const isViewing = r.runId === data.run;
              return (
                <div key={r.runId} className={`fv-run-chip ${isViewing ? "is-viewing" : ""}`}>
                  <span className="fv-mono">{r.runId}</span>
                  {r.label && <span>· {r.label}</span>}
                  {r.active && <span className="fv-badge is-ok">{pick("插件当前运行", "Active")}</span>}
                  {r.fromCheckpoint && (
                    <span className="fv-badge is-accent">
                      {pick(`来自 ${r.parentRun ?? ""} / ${r.fromCheckpoint}`, `From ${r.parentRun ?? ""} / ${r.fromCheckpoint}`)}
                    </span>
                  )}
                  {!isViewing && (
                    <button
                      type="button"
                      className="fv-btn is-small"
                      disabled={actionsDisabled}
                      onClick={() => {
                        setViewingRun(r.runId);
                        setBranchResult(null);
                        setSwitchConfirmRun(null);
                      }}
                    >
                      {pick("仅查看此运行", "View only")}
                    </button>
                  )}
                  {!r.active && (
                    <button
                      type="button"
                      className="fv-btn is-small"
                      disabled={actionsDisabled || data.isRunning || r.isRunning}
                      title={
                        data.isRunning || r.isRunning
                          ? pick("运行中禁止切换当前运行", "Cannot switch while a run is active")
                          : pick("修改插件的当前活动运行", "Change the plugin's active run")
                      }
                      onClick={() => setSwitchConfirmRun(r.runId)}
                    >
                      {pick("设为当前运行", "Set as active run")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {switchConfirmRun && (
            <div className="fv-confirm-box" role="alertdialog" aria-label={pick("确认切换当前运行", "Confirm active run switch")}>
              <span>
                {pick(
                  `确认把插件的当前运行切换为 ${switchConfirmRun}？这会更新工作区的当前运行指针。`,
                  `Confirm setting ${switchConfirmRun} as the plugin's active run?`,
                )}
              </span>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="fv-btn is-primary is-small"
                  disabled={switchBusy || actionsDisabled || data.isRunning}
                  onClick={() => void handleConfirmSwitchRun(switchConfirmRun)}
                >
                  {switchBusy ? pick("切换中…", "Switching…") : pick("确认切换", "Confirm switch")}
                </button>
                <button type="button" className="fv-btn is-small" onClick={() => setSwitchConfirmRun(null)}>
                  {pick("取消", "Cancel")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tabs */}
      <div className="fv-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "timeline"} className={`fv-tab ${tab === "timeline" ? "is-active" : ""}`} onClick={() => setTab("timeline")}>
          {pick("版本时间线", "Timeline")} ({data?.items.length ?? 0})
        </button>
        <button type="button" role="tab" aria-selected={tab === "compare"} className={`fv-tab ${tab === "compare" ? "is-active" : ""}`} onClick={() => setTab("compare")}>
          {pick("任意两版对比", "Compare Two Versions")}
        </button>
        <button type="button" role="tab" aria-selected={tab === "convergence"} className={`fv-tab ${tab === "convergence" ? "is-active" : ""}`} onClick={() => setTab("convergence")}>
          {pick("校准收敛曲线", "Convergence")} ({data?.convergence.length ?? 0})
        </button>
        <button type="button" role="tab" aria-selected={tab === "geometry"} className={`fv-tab ${tab === "geometry" ? "is-active" : ""}`} onClick={() => setTab("geometry")}>
          {pick("分阶段几何", "Staged Geometry")} ({data?.stagedGeometries.length ?? 0})
        </button>
      </div>

      {/* Timeline Tab */}
      {tab === "timeline" && (
        <div>
          <div className="fv-filters">
            {(["all", "checkpoint", "snapshot", "round", "change", "current", "solved", "unsolved"] as KindFilter[]).map((f) => {
              const lbl =
                f === "all" ? pick("全部", "All")
                  : f === "checkpoint" ? pick("检查点", "Checkpoints")
                    : f === "snapshot" ? pick("站点快照", "Snapshots")
                      : f === "round" ? pick("校准轮次", "Rounds")
                        : f === "change" ? pick("局部修改", "Local edits")
                        : f === "current" ? pick("当前模型", "Current")
                          : f === "solved" ? pick("已求解", "Solved")
                            : pick("未求解", "Unsolved");
              return (
                <button
                  key={f}
                  type="button"
                  className={`fv-btn is-small ${kindFilter === f ? "is-primary" : ""}`}
                  onClick={() => setKindFilter(f)}
                >
                  {lbl}
                </button>
              );
            })}
            <input
              type="search"
              className="fv-input"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={pick("按编号、说明或模型摘要筛选…", "Filter by ID, label, or SHA…")}
            />
          </div>

          {filteredItems.length === 0 ? (
            <div className="fv-empty">
              {loading
                ? pick("正在读取版本记录…", "Loading version records…")
                : pick("没有符合条件的版本记录。", "No version records match the current filter.")}
            </div>
          ) : (
            <div className="fv-table-wrap">
              <table className="fv-table">
                <thead>
                  <tr>
                    <th>{pick("编号与类型", "ID & Type")}</th>
                    <th>{pick("说明", "Label")}</th>
                    <th>{pick("时间", "Time")}</th>
                    <th>{pick("模型摘要", "Model SHA")}</th>
                    <th>{pick("求解与结果", "Solved / Result")}</th>
                    <th>{pick("操作", "Actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.map((it) => (
                    <tr key={`${it.kind}-${it.id}`}>
                      <td>
                        <div className="fv-mono" style={{ fontWeight: 600 }}>{it.id}</div>
                        <span className={`fv-badge ${it.kind === "checkpoint" ? "is-accent" : ""}`}>
                          {kindLabel(it.kind, en)}
                        </span>
                      </td>
                      <td>
                        <div>{it.label}</div>
                        {it.note && <div className="fv-note">{it.note}</div>}
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>{fmtTime(it.created, en)}</td>
                      <td className="fv-mono" title={it.modelSha256 ?? ""}>{shortSha(it.modelSha256)}</td>
                      <td>
                        {it.solved ? (
                          <span className="fv-badge is-ok">
                            {pick(`已求解 · ${it.resultVersion ?? ""}`, `Solved · ${it.resultVersion ?? ""}`)}
                          </span>
                        ) : (
                          <span className="fv-badge">{pick("未求解", "Not solved")}</span>
                        )}
                      </td>
                      <td>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                          <button
                            type="button"
                            className="fv-btn is-small"
                            onClick={() => {
                              setCmpA(it.id);
                              setTab("compare");
                            }}
                          >
                            {pick("设为对比 A", "Set A")}
                          </button>
                          <button
                            type="button"
                            className="fv-btn is-small"
                            onClick={() => {
                              setCmpB(it.id);
                              setTab("compare");
                            }}
                          >
                            {pick("设为对比 B", "Set B")}
                          </button>
                          {it.kind === "checkpoint" && (
                            <button
                              type="button"
                              className="fv-btn is-small is-primary"
                              disabled={actionsDisabled || Boolean(data?.isRunning)}
                              title={
                                data?.isRunning
                                  ? pick("任务正在运行时无法开分支", "Cannot branch while running")
                                  : pick("从该检查点创建独立的新运行，原运行文件不会改变", "Create a new independent run from this checkpoint without modifying the original")
                              }
                              onClick={() => handleOpenBranch(it)}
                            >
                              {pick("开新运行分支", "Branch new run")}
                            </button>
                          )}
                          {it.kind === "round" && (
                            <button
                              type="button"
                              className="fv-btn is-small"
                              disabled={actionsDisabled}
                              title={pick("校准轮次不是检查点；点击后会以该轮为父版本继续提出新提案", "Calibration rounds are not checkpoints; continue by proposing a new change with this round as parent")}
                              onClick={() => onContinueFromRound?.(it.id)}
                            >
                              {pick("从此轮继续提案", "Continue proposal")}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {branchTarget && (
            <div className="fv-branch-box">
              <strong style={{ fontSize: 13 }}>
                {pick(
                  `从检查点 ${branchTarget.id} 创建新运行分支（不改变原运行）`,
                  `Create a new run branch from checkpoint ${branchTarget.id} (original run unchanged)`,
                )}
              </strong>
              <p className="fv-note" style={{ margin: 0 }}>
                {pick(
                  "将调用插件的分支工具并加上“不立即切换当前运行”选项；调用前后会核对原运行模型、结果、台账和检查点全部文件的清单与摘要。",
                  "Calls the plugin branch tool without activating it. Original model, results, ledger, and checkpoint file digests are verified before and after.",
                )}
              </p>
              <div className="fv-branch-row">
                <input
                  type="text"
                  className="fv-input"
                  value={branchLabel}
                  onChange={(e) => setBranchLabel(e.target.value)}
                  maxLength={64}
                  placeholder={pick("分支标签（可选，例如 alt-bearing）", "Branch label (optional, e.g. alt-bearing)")}
                />
                <button
                  type="button"
                  className="fv-btn is-primary"
                  disabled={branchBusy || actionsDisabled || Boolean(data?.isRunning)}
                  onClick={() => void handleConfirmBranch()}
                >
                  {branchBusy ? pick("正在创建分支…", "Creating branch…") : pick("确认创建分支", "Confirm branch")}
                </button>
                <button type="button" className="fv-btn" onClick={() => setBranchTarget(null)}>
                  {pick("取消", "Cancel")}
                </button>
              </div>
              {branchError && <div className="fv-banner is-err" role="alert" style={{ margin: 0 }}>{branchError}</div>}
            </div>
          )}
        </div>
      )}

      {/* Compare Tab */}
      {tab === "compare" && (
        <div>
          <div className="fv-compare-bar">
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
              <span>{pick("版本 A：", "Version A:")}</span>
              <select className="fv-select" value={cmpA} onChange={(e) => setCmpA(e.target.value)}>
                {compareOptions.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5 }}>
              <span>{pick("版本 B：", "Version B:")}</span>
              <select className="fv-select" value={cmpB} onChange={(e) => setCmpB(e.target.value)}>
                {compareOptions.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="fv-btn is-primary"
              disabled={actionsDisabled || cmpLoading || !cmpA || !cmpB}
              onClick={() => void runCompare(cmpA, cmpB)}
            >
              {cmpLoading ? pick("对比中…", "Comparing…") : pick("开始对比", "Compare")}
            </button>
          </div>

          {cmpError && <div className="fv-banner is-err" role="alert">{cmpError}</div>}

          {!cmpData && !cmpLoading && (
            <div className="fv-empty">
              {pick("请选择任意两个版本进行对比。", "Select any two versions to compare.")}
            </div>
          )}

          {cmpData && (
            <div>
              {/* Verification plan status */}
              <div className="fv-banner">
                <span>
                  {pick("验证计划：", "Verification plan: ")}
                  {cmpData.verificationPlan.same === true
                    ? pick("两侧使用同一份验证计划。", "Same verification plan on both sides.")
                    : cmpData.verificationPlan.same === false
                      ? pick("两侧验证计划不同，对比结论仅供参考。", "Verification plans differ between sides.")
                      : pick("两侧都没有冻结的验证计划。", "No frozen verification plan recorded.")}
                </span>
                <span className="fv-mono">
                  A: {shortSha(cmpData.a.modelSha256)} · B: {shortSha(cmpData.b.modelSha256)}
                </span>
              </div>

              {/* Modal comparison */}
              <div className="fv-compare-section">
                <h4>
                  <span>{pick("模态频率与振型对比", "Modal Frequencies & MAC")}</span>
                  {cmpData.modal.alignmentMethod === "measured_label" && (
                    <span className="fv-badge is-ok">{pick("按实测标签对齐", "Aligned by measured label")}</span>
                  )}
                  {cmpData.modal.alignmentMethod === "mac_tracking" && (
                    <span className="fv-badge is-warn">{pick("没有共同的实测数据和验证计划，按振型相似度对齐", "No shared measured data and plan; aligned by mode shape")}</span>
                  )}
                  {(!cmpData.modal.solvedA || !cmpData.modal.solvedB) && (
                    <span className="fv-badge is-warn">{pick("未求解", "Not solved")}</span>
                  )}
                </h4>
                {!cmpData.modal.solvedA || !cmpData.modal.solvedB ? (
                  <div className="fv-empty">
                    {!cmpData.modal.solvedA && !cmpData.modal.solvedB
                      ? pick("版本 A 与版本 B 均未求解，不显示频率或振型，也不用其他版本结果替代。", "Neither version A nor B is solved. No results are substituted.")
                      : !cmpData.modal.solvedA
                        ? pick("版本 A 未求解，无法对比模态结果，也不用其他版本结果替代。", "Version A is not solved. Cannot compare modal results.")
                        : pick("版本 B 未求解，无法对比模态结果，也不用其他版本结果替代。", "Version B is not solved. Cannot compare modal results.")}
                  </div>
                ) : (
                  <>
                    <div className="fv-table-wrap">
                      <table className="fv-table">
                        <thead>
                          <tr>
                            <th>{pick("标签 / 配对", "Label / Pair")}</th>
                            <th>{pick("实测 (Hz)", "Measured (Hz)")}</th>
                            <th>{pick("A 频率 (Hz)", "A Freq (Hz)")}</th>
                            <th>{cmpData.modal.alignmentMethod === "mac_tracking" ? pick("B 比 A 的频率变化", "Change, B vs A") : pick("A 误差 / MAC", "A Error / MAC")}</th>
                            <th>{pick("B 频率 (Hz)", "B Freq (Hz)")}</th>
                            <th>{cmpData.modal.alignmentMethod === "mac_tracking" ? pick("两版振型的 MAC", "MAC between versions") : pick("B 误差 / MAC", "B Error / MAC")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {cmpData.modal.rows.map((r, i) => (
                            <tr key={`${r.label}-${i}`}>
                              <td>{r.label}{r.role === "holdout" ? pick("（留出，待揭示）", " (hold-out, not revealed)") : ""}</td>
                              <td>{typeof r.measuredHz === "number" ? r.measuredHz.toFixed(3) : "—"}</td>
                              <td>{typeof r.freqA === "number" ? `${r.freqA.toFixed(3)} (M${r.modeA ?? "?"})` : "—"}</td>
                              <td>
                                {cmpData.modal.alignmentMethod === "mac_tracking"
                                  ? (typeof r.deltaPct === "number" ? `${r.deltaPct >= 0 ? "+" : ""}${r.deltaPct.toFixed(2)}%` : "—")
                                  : `${typeof r.errorPctA === "number" ? `${r.errorPctA.toFixed(2)}%` : "—"} / ${typeof r.macA === "number" ? r.macA.toFixed(3) : "—"}`}
                              </td>
                              <td>{typeof r.freqB === "number" ? `${r.freqB.toFixed(3)} (M${r.modeB ?? "?"})` : "—"}</td>
                              <td>
                                {cmpData.modal.alignmentMethod === "mac_tracking"
                                  ? (typeof r.mac === "number" ? r.mac.toFixed(3) : "—")
                                  : `${typeof r.errorPctB === "number" ? `${r.errorPctB.toFixed(2)}%` : "—"} / ${typeof r.macB === "number" ? r.macB.toFixed(3) : "—"}`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {(cmpData.modal.unmatchedA.length > 0 || cmpData.modal.unmatchedB.length > 0) && (
                      <p className="fv-note">
                        {pick("未匹配项：", "Unmatched: ")}
                        {([["A", cmpData.modal.unmatchedA], ["B", cmpData.modal.unmatchedB]] as const).map(([side, list]) => (
                          <span key={side}>
                            {side}（{list.length}）{list.slice(0, 12).map((u) => u.label ?? u.mode).join(pick("、", ", "))}
                            {list.length > 12 ? "…" : ""}{" "}
                          </span>
                        ))}
                      </p>
                    )}
                    <p className="fv-note">
                      {pick(
                        "若在其他视图中播放振型动画且幅值做了归一化，归一化仅用于显示比例，不改变原始振型数据与 MAC 计算。",
                        "If mode animations are normalized elsewhere, the display scale is for visualization only and does not alter raw mode vectors or MAC values.",
                      )}
                    </p>
                  </>
                )}
              </div>

              {((cmpData.localEditsA?.length || 0) + (cmpData.localEditsB?.length || 0)) > 0 && (
                <div className="fv-compare-section">
                  <h4>{pick("构件局部修改", "Local component edits")}</h4>
                  <p className="fv-note">
                    {pick("这些修改只写在模型文件里，下面的参数表和构件表看不到。", "These edits exist only in the model file; the parameter and component tables below do not show them.")}
                  </p>
                  {([["A", cmpData.localEditsA], ["B", cmpData.localEditsB]] as const).map(([side, edits]) =>
                    (edits || []).map((e) => (
                      <div key={`${side}-${e.id}`}>
                        {pick(`版本 ${side}`, `Version ${side}`)} · {e.componentIds.join(", ")} · {femPropName(e.property, en)} {Number(e.before.toPrecision(6))} → {Number(e.after.toPrecision(6))} {e.unit} ({pick(`${e.elements} 个单元`, `${e.elements} elements`)})
                      </div>
                    )),
                  )}
                </div>
              )}

              {/* Parameter diff */}
              <div className="fv-compare-section">
                <h4>{pick("参数变化", "Parameter Changes")}</h4>
                {!cmpData.paramsAvailable ? (
                  <div className="fv-empty">{pick("至少一侧没有参数快照，无法比较参数。", "Parameters missing on at least one side.")}</div>
                ) : !cmpData.paramDiff || cmpData.paramDiff.length === 0 ? (
                  <div className="fv-empty">{pick("两版参数没有差异。", "No parameter differences.")}</div>
                ) : (
                  <div className="fv-table-wrap">
                    <table className="fv-table">
                      <thead>
                        <tr>
                          <th>{pick("参数", "Parameter")}</th>
                          <th>{pick("版本 A", "Version A")}</th>
                          <th>{pick("版本 B", "Version B")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cmpData.paramDiff.map((p, i) => (
                          <tr key={`${p.path}-${i}`}>
                            <td className="fv-mono">{p.path}</td>
                            <td className="fv-mono">{p.before === undefined ? "—" : JSON.stringify(p.before)}</td>
                            <td className="fv-mono">{p.after === undefined ? "—" : JSON.stringify(p.after)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Component diff */}
              <div className="fv-compare-section">
                <h4>{pick("按构件编号的几何与截面差异", "Component Geometry & Section Diff")}</h4>
                {!cmpData.componentDiffAvailable || !cmpData.componentDiff ? (
                  <div className="fv-empty">{pick("至少一侧没有构件几何记录（.build.json），无法按构件比对。", "Geometry build record missing on at least one side.")}</div>
                ) : cmpData.componentDiff.added.length === 0 &&
                  cmpData.componentDiff.removed.length === 0 &&
                  cmpData.componentDiff.modified.length === 0 ? (
                  <div className="fv-empty">
                    {pick(
                      `两版构件几何与截面没有差异（共 ${cmpData.componentDiff.unchangedCount} 个构件一致）。`,
                      `No component differences (${cmpData.componentDiff.unchangedCount} components unchanged).`,
                    )}
                  </div>
                ) : (
                  <div className="fv-table-wrap">
                    <table className="fv-table">
                      <thead>
                        <tr>
                          <th>{pick("构件编号", "Component ID")}</th>
                          <th>{pick("变化类型", "Change")}</th>
                          <th>{pick("变化字段", "Changed Fields")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cmpData.componentDiff.added.map((id) => (
                          <tr key={`add-${id}`}>
                            <td className="fv-mono">{id}</td>
                            <td><span className="fv-badge is-ok">{pick("新增", "Added")}</span></td>
                            <td>—</td>
                          </tr>
                        ))}
                        {cmpData.componentDiff.removed.map((id) => (
                          <tr key={`rem-${id}`}>
                            <td className="fv-mono">{id}</td>
                            <td><span className="fv-badge is-err">{pick("删除", "Removed")}</span></td>
                            <td>—</td>
                          </tr>
                        ))}
                        {cmpData.componentDiff.modified.map((m) => (
                          <tr key={`mod-${m.id}`}>
                            <td className="fv-mono">{m.id}</td>
                            <td><span className="fv-badge is-warn">{pick("修改", "Modified")}</span></td>
                            <td className="fv-mono">{m.changedFields.join(", ")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* INP diff */}
              <div className="fv-compare-section">
                <h4>{pick("输入文件差异摘要", "INP Input Diff Summary")}</h4>
                {!cmpData.inpAvailable || !cmpData.inpDiff ? (
                  <div className="fv-empty">{pick("至少一侧缺少输入文件，无法比较。", "INP file missing on at least one side.")}</div>
                ) : (
                  <div className="fv-banner">
                    <span>
                      {typeof (cmpData.inpDiff as { totalChanges?: number }).totalChanges === "number"
                        ? (cmpData.inpDiff as { totalChanges: number }).totalChanges === 0
                          ? pick("两版输入文件没有差异。", "No differences in input files.")
                          : pick(
                              `共发现 ${(cmpData.inpDiff as { totalChanges: number }).totalChanges} 处输入文件差异。`,
                              `Found ${(cmpData.inpDiff as { totalChanges: number }).totalChanges} input file difference(s).`,
                            )
                        : pick("已完成输入文件差异比对。", "Input file diff completed.")}
                    </span>
                  </div>
                )}
              </div>

              {/* Nine checks diff */}
              <div className="fv-compare-section">
                <h4>{pick("九项可信度检查差别", "Nine-Check Comparison")}</h4>
                <div className="fv-table-wrap">
                  <table className="fv-table">
                    <thead>
                      <tr>
                        <th>{pick("检查项", "Check")}</th>
                        <th>{pick("版本 A", "Version A")}</th>
                        <th>{pick("版本 B", "Version B")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cmpData.nineChecks.map((c) => (
                        <tr key={c.id}>
                          <td>{checkItemLabel(c.id, en)}</td>
                          <td><span className={`fv-badge ${checkStatusBadgeClass(c.statusA)}`}>{checkStatusLabel(c.statusA, en)}</span></td>
                          <td><span className={`fv-badge ${checkStatusBadgeClass(c.statusB)}`}>{checkStatusLabel(c.statusB, en)}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Convergence Tab */}
      {tab === "convergence" && (
        <div>
          {!data || data.convergence.length === 0 ? (
            <div className="fv-empty">
              {pick("当前运行尚未产生校准轮次，暂无收敛曲线。", "No calibration rounds recorded yet for this run.")}
            </div>
          ) : (
            <>
              <ConvergenceChart points={data.convergence} en={en} />
              <p className="fv-note">
                {pick(
                  "未求解的校准轮次在图中留空且不连线；校准轮次不是检查点，从最佳轮次继续会以该轮为父版本提出新方案。",
                  "Unsolved calibration rounds are left blank with broken lines. Rounds are not checkpoints; continuing from the best round proposes a new change with it as parent.",
                )}
              </p>
              {data.bestRound && (
                <div className="fv-banner is-ok" style={{ marginTop: 10 }}>
                  <span>
                    {pick(
                      `当前最佳已求解轮次：${data.bestRound.roundId}（最大绝对误差 ${data.bestRound.maxAbsErrorPct?.toFixed(2) ?? "—"}%，最小 MAC ${data.bestRound.minMac?.toFixed(3) ?? "—"}）。`,
                      `Best solved round: ${data.bestRound.roundId} (max |error| ${data.bestRound.maxAbsErrorPct?.toFixed(2) ?? "—"}%, min MAC ${data.bestRound.minMac?.toFixed(3) ?? "—"}).`,
                    )}
                  </span>
                  <button
                    type="button"
                    className="fv-btn is-primary is-small"
                    disabled={actionsDisabled}
                    onClick={() => onContinueFromRound?.(data.bestRound!.roundId)}
                  >
                    {pick("从最佳轮次继续提出方案", "Continue from best round")}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Staged Geometry Tab */}
      {tab === "geometry" && (
        <div>
          {!data || data.stagedGeometries.length === 0 ? (
            <div className="fv-empty">
              {pick("没有可用的阶段几何记录。", "No staged geometry records available.")}
            </div>
          ) : (
            <>
              {data.singleStageOnly && (
                <div className="fv-banner is-warn" role="status">
                  <span>{pick("只有一个阶段的几何记录，不做假动画。", "Only one stage geometry record available. No synthetic animation is played.")}</span>
                </div>
              )}

              <div className="fv-stage-controls">
                {data.stagedGeometries.map((sg, i) => (
                  <button
                    key={`${sg.source}-${sg.id}-${i}`}
                    type="button"
                    className={`fv-btn is-small ${i === stageIdx ? "is-primary" : ""}`}
                    onClick={() => setStageIdx(i)}
                  >
                    {`${i + 1}. ${sg.id} (${kindLabel(sg.source, en)})`}
                  </button>
                ))}
                <span style={{ flex: 1 }} />
                <button
                  type="button"
                  className="fv-btn is-small"
                  onClick={() => setGeoViewMode((m) => (m === "iso" ? "elev" : "iso"))}
                >
                  {geoViewMode === "iso" ? pick("切换为立面", "Switch to elevation") : pick("切换为斜轴测", "Switch to isometric")}
                </button>
              </div>

              {activeStage && (
                <>
                  <div className="fv-banner">
                    <span>
                      <strong>{activeStage.id}</strong> · {kindLabel(activeStage.source, en)} · {activeStage.label} · {fmtTime(activeStage.created, en)} · {pick(`共 ${activeStage.componentCount} 个构件`, `${activeStage.componentCount} components`)}
                    </span>
                    <span className="fv-mono">{shortSha(activeStage.sha256)}</span>
                  </div>

                  <StagedGeometrySvg stage={activeStage} viewMode={geoViewMode} en={en} />

                  <div className="fv-legend">
                    <span className="fv-legend-item"><span className="fv-dot" style={{ background: "#16a34a" }} />{pick("相对上一步新增", "Added")}</span>
                    <span className="fv-legend-item"><span className="fv-dot" style={{ background: "#d97706" }} />{pick("相对上一步修改", "Modified")}</span>
                    <span className="fv-legend-item"><span className="fv-dot" style={{ background: "#dc2626" }} />{pick("相对上一步删除", "Removed")}</span>
                    <span className="fv-legend-item"><span className="fv-dot" style={{ background: "#64748b" }} />{pick("未变化", "Unchanged")}</span>
                  </div>

                  {activeStage.diffFromPrevious && (
                    <p className="fv-note">
                      {pick(
                        `相对上一步：新增 ${activeStage.diffFromPrevious.added.length}，修改 ${activeStage.diffFromPrevious.modified.length}，删除 ${activeStage.diffFromPrevious.removed.length}，未变化 ${activeStage.diffFromPrevious.unchangedCount}。`,
                        `Vs previous step: ${activeStage.diffFromPrevious.added.length} added, ${activeStage.diffFromPrevious.modified.length} modified, ${activeStage.diffFromPrevious.removed.length} removed, ${activeStage.diffFromPrevious.unchangedCount} unchanged.`,
                      )}
                      {activeStage.diffFromPrevious.removed.length > 0 && (
                        <span>{` · ${pick("删除构件：", "Removed: ")}${activeStage.diffFromPrevious.removed.join(", ")}`}</span>
                      )}
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
