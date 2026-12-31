import { LocalAbaqusState, LocalSolveButton, useLocalAbaqus } from "../projects/FemLocalAbaqus";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  BarChart3,
  BookOpen,
  Download,
  GitCompare,
  Layers,
  Save,
  Trash2,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { useLanguage } from "../design/Language";
import { fem, storedKey, type FemResultsList, type FemResultVersion } from "../setup/connector";
import { CATEGORY_LABELS_EN, CATEGORY_LABELS_ZH } from "./classify";
import { parseResultsZip } from "./parseZip";
import {
  UNKNOWN_UNIT_INFO,
  formatCoordWithUnit,
  formatDeflectionWithUnit,
  formatForceWithUnit,
} from "./units";
import { deleteResult, listResults, saveResult } from "./store";
import { SupportReactionChart } from "./charts";
import CompareView from "./CompareView";
import MeasuredCompareView from "./MeasuredCompareView";
import ReferenceCompareView from "./ReferenceCompareView";
import ModeViewer3D from "./ModeViewer3D";
import type { StoredResultRecord } from "./types";
import "./results.css";

type ResultTab = "overview" | "modal" | "compare" | "measured" | "code";

export default function ResultsWorkspace({
  bridgeId,
  taskName,
  onResultCountChange,
  children,
}: {
  bridgeId: string;
  taskName?: string;
  onResultCountChange?: (count: number) => void;
  children?: React.ReactNode;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const pick = (zh: string, e: string) => (en ? e : zh);
  const catLabels = en ? CATEGORY_LABELS_EN : CATEGORY_LABELS_ZH;

  const fileInputRef = useRef<HTMLInputElement>(null);
  const taskUploadRef = useRef<HTMLInputElement>(null);
  const [localRecords, setLocalRecords] = useState<StoredResultRecord[]>([]);
  const [taskRecords, setTaskRecords] = useState<StoredResultRecord[]>([]);
  const [taskMeta, setTaskMeta] = useState<FemResultsList | null>(null);
  const [taskStatus, setTaskStatus] = useState<"idle" | "loading" | "ready" | "unpaired" | "offline">("idle");
  const [downloadingPkg, setDownloadingPkg] = useState(false);
  const [uploadingTask, setUploadingTask] = useState(false);
  const [promotingId, setPromotingId] = useState("");
  const [pendingUnbound, setPendingUnbound] = useState<{ file: File; label: string } | null>(null);
  const [solveMessage, setSolveMessage] = useState("");
  const [solveError, setSolveError] = useState("");
  const [loadingVersionId, setLoadingVersionId] = useState("");

  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const [versionName, setVersionName] = useState("");

  const [tab, setTab] = useState<ResultTab>("overview");
  const [activeId, setActiveId] = useState("");
  const [baseId, setBaseId] = useState("");
  const [compId, setCompId] = useState("");

  const [hideLocal, setHideLocal] = useState(true);
  const [selectedMode, setSelectedMode] = useState<number>(1);
  const [viewerSource, setViewerSource] = useState<"modal" | "static">("modal");

  // Prioritize task directory versions over local IndexedDB records.
  const records = useMemo(() => {
    const taskVersions = taskMeta?.versions ?? [];
    const loadedByVersion = new Map(taskRecords.map((r) => [r.taskVersion ?? r.id, r]));
    const mergedTask: StoredResultRecord[] = taskVersions.map((v: FemResultVersion) => {
      const existing = loadedByVersion.get(v.version);
      if (existing) {
        return {
          ...existing,
          bindingStatus: v.bindingStatus,
          modelMatches: v.modelMatches,
          modelFile: v.modelFile,
          modelSha256: v.modelSha256,
          source: v.source,
        };
      }
      return {
        id: `task:${v.version}`,
        bridgeId,
        label: v.label || v.version,
        fileName: `${v.version}.zip`,
        importedAt: v.uploadedAt,
        sizeBytes: v.sizeBytes,
        storage: "task" as const,
        taskVersion: v.version,
        modelFile: v.modelFile,
        modelSha256: v.modelSha256,
        bindingStatus: v.bindingStatus,
        modelMatches: v.modelMatches,
        source: v.source,
        result: {
          schemaVersion: 1,
          units: UNKNOWN_UNIT_INFO,
          totalMass: 1,
          mesh: {
            nodeCount: 0, nodeLabels: new Int32Array(), nodeInstances: [], nodeInstanceIds: new Uint16Array(),
            nodeCoords: new Float32Array(), beamIndices: new Uint32Array(), shellTriIndices: new Uint32Array(),
            shellEdgeIndices: new Uint32Array(), nBeams: 0, nShells: 0, nMass: 0,
            bounds: { min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1], center: [0.5, 0.5, 0.5], diag: 1 },
          },
          modes: [], modeShapes: [], selfWeight: null, supportGroups: [], modelCheck: null, runSummary: null,
        },
      };
    });
    return [...mergedTask, ...localRecords.map((r) => ({ ...r, storage: r.storage ?? "local" as const }))];
  }, [taskMeta, taskRecords, localRecords, bridgeId]);

  const refreshTaskResults = async (selectVersion?: string) => {
    if (!taskName) {
      setTaskStatus("idle");
      setTaskMeta(null);
      return;
    }
    const key = storedKey();
    if (!key) {
      setTaskStatus("unpaired");
      setTaskMeta(null);
      return;
    }
    setTaskStatus("loading");
    try {
      const data = await fem.results(key, taskName);
      setTaskMeta(data);
      setTaskStatus("ready");
      if (selectVersion) {
        setActiveId(`task:${selectVersion}`);
      } else if (data.versions.length > 0) {
        const latest = data.versions[data.versions.length - 1];
        setActiveId((prev) => prev || `task:${latest.version}`);
      }
    } catch {
      setTaskStatus("offline");
      setTaskMeta(null);
    }
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listResults(bridgeId)
      .then((rows) => {
        if (cancelled) return;
        setLocalRecords(rows);
        if (rows.length > 0) {
          setActiveId((prev) => prev || rows[rows.length - 1].id);
          setBaseId((prev) => prev || rows[0].id);
          setCompId((prev) => prev || (rows[1]?.id ?? rows[0].id));
        }
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bridgeId]);

  useEffect(() => {
    void refreshTaskResults();
  }, [taskName]);
  const local = useLocalAbaqus(storedKey(), taskName ?? "", undefined, () => void refreshTaskResults());

  useEffect(() => {
    onResultCountChange?.(records.length);
  }, [records.length, onResultCountChange]);

  const activeRec = records.find((r) => r.id === activeId) ?? records[records.length - 1];
  const isActivePlaceholder = Boolean(activeRec?.storage === "task" && activeRec.taskVersion && !taskRecords.some((r) => r.taskVersion === activeRec.taskVersion));

  // Auto-load zip bytes from connector when selecting a task-directory version not yet parsed in memory.
  useEffect(() => {
    if (!activeRec || !isActivePlaceholder || !activeRec.taskVersion || !taskName) return;
    const key = storedKey();
    if (!key) return;
    const ver = activeRec.taskVersion;
    let cancelled = false;
    setLoadingVersionId(ver);
    fem.resultZip(key, taskName, ver)
      .then(async (blob) => {
        const buf = new Uint8Array(await blob.arrayBuffer());
        const parsed = parseResultsZip(buf);
        if (cancelled) return;
        const loaded: StoredResultRecord = {
          ...activeRec,
          storage: "task",
          taskVersion: ver,
          result: parsed,
        };
        setTaskRecords((prev) => [...prev.filter((x) => x.taskVersion !== ver), loaded]);
        const firstVert = parsed.modes.find((m) => m.category === "global-vertical");
        setSelectedMode(firstVert?.mode ?? parsed.modes[0]?.mode ?? 1);
      })
      .catch((e) => {
        if (!cancelled) setError(pick("读取任务结果失败：", "Failed to load task result: ") + String(e));
      })
      .finally(() => {
        if (!cancelled) setLoadingVersionId("");
      });
    return () => {
      cancelled = true;
    };
  }, [activeRec?.id, isActivePlaceholder, taskName]);

  const res = isActivePlaceholder ? undefined : activeRec?.result;

  // Keep selectedMode valid when switching versions
  useEffect(() => {
    if (!res || res.modes.length === 0) return;
    const exists = res.modes.some((m) => m.mode === selectedMode);
    if (!exists) {
      const firstVert = res.modes.find((m) => m.category === "global-vertical");
      setSelectedMode(firstVert?.mode ?? res.modes[0].mode);
    }
  }, [res, selectedMode]);

  const handleDownloadSolvePackage = async () => {
    if (!taskName) return;
    const key = storedKey();
    if (!key) {
      setSolveError(pick("请先配对本机连接器后再下载求解包。", "Pair the local connector before downloading the solve package."));
      return;
    }
    setSolveError("");
    setSolveMessage("");
    setDownloadingPkg(true);
    try {
      const pkg = await fem.solvePackage(key, taskName);
      const url = URL.createObjectURL(pkg.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = pkg.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setSolveMessage(
        pick(
          `已下载求解包 ${pkg.filename}（模型 ${pkg.modelFile || "initial.inp"} · SHA-256 ${pkg.modelSha256.slice(0, 8) || "—"}）。`,
          `Downloaded ${pkg.filename} (model ${pkg.modelFile || "initial.inp"} · SHA-256 ${pkg.modelSha256.slice(0, 8) || "—"}).`,
        ),
      );
      if (pkg.modelSha256 && taskMeta && !taskMeta.currentModelSha256) {
        setTaskMeta({ ...taskMeta, currentModel: pkg.modelFile, currentModelSha256: pkg.modelSha256 });
      }
    } catch (e) {
      setSolveError(pick("下载求解包失败：", "Download failed: ") + (e instanceof Error ? e.message : String(e)));
    } finally {
      setDownloadingPkg(false);
    }
  };

  const handleTaskUpload = async (file: File | undefined, allowUnbound = false, forcedLabel?: string) => {
    if (!file || !taskName) return;
    const key = storedKey();
    if (!key) {
      setSolveError(pick("请先配对本机连接器后再上传结果。", "Pair the local connector before uploading results."));
      return;
    }
    setSolveError("");
    setSolveMessage("");
    setError("");
    setPendingUnbound(null);
    setUploadingTask(true);
    const label = (forcedLabel ?? versionName.trim()) || file.name.replace(/\.zip$/i, "");
    try {
      const resp = await fem.uploadResults(key, taskName, file, {
        label,
        source: allowUnbound ? "offline-unbound" : "CAEN 手工",
        unbound: allowUnbound,
      });
      const buf = new Uint8Array(await file.arrayBuffer());
      const parsed = parseResultsZip(buf);
      const loaded: StoredResultRecord = {
        id: `task:${resp.record.version}`,
        bridgeId,
        label: resp.record.label,
        fileName: file.name,
        importedAt: resp.record.uploadedAt,
        sizeBytes: file.size,
        storage: "task",
        taskVersion: resp.record.version,
        modelFile: resp.record.modelFile,
        modelSha256: resp.record.modelSha256,
        bindingStatus: resp.record.bindingStatus,
        modelMatches: resp.record.modelMatches,
        source: resp.record.source,
        result: parsed,
      };
      setTaskRecords((prev) => [...prev.filter((x) => x.taskVersion !== resp.record.version), loaded]);
      await refreshTaskResults(resp.record.version);
      setActiveId(loaded.id);
      setBaseId((prev) => prev || loaded.id);
      setCompId((prev) => (prev && prev !== loaded.id ? loaded.id : prev));
      setVersionName("");
      if (taskUploadRef.current) taskUploadRef.current.value = "";
      const firstVert = parsed.modes.find((m) => m.category === "global-vertical");
      setSelectedMode(firstVert?.mode ?? parsed.modes[0]?.mode ?? 1);
      setSolveMessage(
        pick(
          `结果已保存为「${resp.record.label}」（${parsed.modes.length} 阶模态）。`,
          `Saved results as "${resp.record.label}" (${parsed.modes.length} modes).`,
        ),
      );
    } catch (e: unknown) {
      const code = (e as { code?: string })?.code;
      const msg = e instanceof Error ? e.message : String(e);
      if (code === "missing_manifest") {
        setPendingUnbound({ file, label });
        setSolveError(
          pick(
            "该结果包不包含 manifest.json（无法自动校验模型版本）。如需导入，可点击下方按钮作为「未绑定（离线结果）」保存。",
            "This archive has no manifest.json and cannot be version-checked automatically. You can save it explicitly as an unbound offline result below.",
          ),
        );
      } else {
        setSolveError(pick("上传被拒绝：", "Upload rejected: ") + msg);
      }
    } finally {
      setUploadingTask(false);
    }
  };

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    setImporting(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const parsed = parseResultsZip(buf);
      const nextNum = localRecords.length + 1;
      const defaultLabel = nextNum === 1 ? "离线 v1" : `离线 v${nextNum} ${file.name.replace(/\.zip$/i, "")}`;
      const label = versionName.trim() || defaultLabel;
      const rec: StoredResultRecord = {
        id: `${bridgeId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        bridgeId,
        label,
        fileName: file.name,
        importedAt: new Date().toISOString(),
        sizeBytes: file.size,
        storage: "local",
        bindingStatus: parsed.manifest?.modelSha256 ? "bound" : "unbound",
        modelFile: parsed.manifest?.model ?? null,
        modelSha256: parsed.manifest?.modelSha256 ?? null,
        rawZip: buf,
        result: parsed,
      };
      await saveResult(rec);
      const updated = [...localRecords, rec];
      setLocalRecords(updated);
      setActiveId(rec.id);
      if (records.length === 0) {
        setBaseId(rec.id);
      } else {
        setBaseId((prev) => prev || records[0].id);
        setCompId(rec.id);
      }
      setVersionName("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      const firstVert = parsed.modes.find((m) => m.category === "global-vertical");
      setSelectedMode(firstVert?.mode ?? parsed.modes[0]?.mode ?? 1);
    } catch (e) {
      setError(
        pick("解析失败：", "Parse failed: ") +
          (e instanceof Error ? e.message : String(e)),
      );
    } finally {
      setImporting(false);
    }
  };

  const handlePromoteLocal = async (rec: StoredResultRecord) => {
    if (!taskName || !rec.rawZip) return;
    const key = storedKey();
    if (!key) {
      setSolveError(pick("请先配对本机连接器后再保存到任务目录。", "Pair the local connector first."));
      return;
    }
    setPromotingId(rec.id);
    setSolveError("");
    setSolveMessage("");
    try {
      const zipCopy = new Uint8Array(rec.rawZip.byteLength);
      zipCopy.set(rec.rawZip);
      const blob = new Blob([zipCopy], { type: "application/zip" });
      const hasManifest = Boolean(rec.result.manifest?.modelSha256);
      const resp = await fem.uploadResults(key, taskName, blob, {
        label: rec.label,
        source: hasManifest ? "CAEN 手工" : "offline-unbound",
        unbound: !hasManifest,
      });
      await deleteResult(rec.id);
      setLocalRecords((prev) => prev.filter((x) => x.id !== rec.id));
      setTaskRecords((prev) => [
        ...prev.filter((x) => x.taskVersion !== resp.record.version),
        {
          ...rec,
          id: `task:${resp.record.version}`,
          storage: "task",
          taskVersion: resp.record.version,
          bindingStatus: resp.record.bindingStatus,
          modelMatches: resp.record.modelMatches,
          source: resp.record.source,
        },
      ]);
      await refreshTaskResults(resp.record.version);
      setSolveMessage(pick(`已将「${rec.label}」保存到任务目录。`, `Saved "${rec.label}" to the task directory.`));
    } catch (e) {
      setSolveError(pick("保存到任务目录失败：", "Failed to save to task directory: ") + (e instanceof Error ? e.message : String(e)));
    } finally {
      setPromotingId("");
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteResult(id);
      const updated = localRecords.filter((r) => r.id !== id);
      setLocalRecords(updated);
      if (activeId === id) setActiveId(updated[updated.length - 1]?.id ?? "");
      if (baseId === id) setBaseId(updated[0]?.id ?? "");
      if (compId === id) setCompId(updated[1]?.id ?? updated[0]?.id ?? "");
    } catch (e) {
      setError(String(e));
    }
  };

  const hiddenLocalCount = useMemo(
    () => (res ? res.modes.filter((m) => m.isLocalGirder).length : 0),
    [res],
  );
  const hiddenAllLocalCount = useMemo(
    () => (res ? res.modes.filter((m) => m.isLocal).length : 0),
    [res],
  );
  const visibleModes = useMemo(() => {
    if (!res) return [];
    return hideLocal ? res.modes.filter((m) => !m.isLocal) : res.modes;
  }, [res, hideLocal]);

  const activeModeIdx = res ? Math.max(0, res.modes.findIndex((m) => m.mode === selectedMode)) : 0;
  const activeMode = res?.modes[activeModeIdx];

  const sw = res?.selfWeight;
  const abaqusAvailable = Boolean(taskMeta?.abaqusAvailable);
  const canUseTask = Boolean(taskName && taskStatus === "ready");
  const modelShaShort = taskMeta?.currentModelSha256 ? taskMeta.currentModelSha256.slice(0, 8) : "";

  const bindingBadge = (r: StoredResultRecord) => {
    if (r.bindingStatus === "unbound") {
      return <span className="ar-badge">{pick("未绑定（离线结果）", "Unbound offline")}</span>;
    }
    if (r.modelMatches === true) {
      return <span className="ar-badge pass">{pick("与当前模型一致", "Matches current model")}</span>;
    }
    if (r.modelMatches === false) {
      return <span className="ar-badge warn">{pick("模型已改，结果过期", "Model changed (stale)")}</span>;
    }
    return null;
  };

  return (
    <div className="ar-root" data-testid="results-workspace">
      {/* Solve workflow card */}
      <section className="ar-solve-card" data-testid="solve-card" aria-label={pick("求解与回传", "Solve & Upload")}>
        <header className="ar-solve-header">
          <div>
            <h3>{pick("求解", "Solve")}</h3>
            <p className="ar-solve-sub">
              {canUseTask && taskMeta?.currentModel
                ? pick(
                    `当前模型：${taskMeta.currentModel}${modelShaShort ? ` · SHA-256 ${modelShaShort}` : ""}`,
                    `Current model: ${taskMeta.currentModel}${modelShaShort ? ` · SHA-256 ${modelShaShort}` : ""}`,
                  )
                : pick(
                    "导出求解包并在装有 Abaqus 的电脑上运行，完成后上传 results-*.zip 自动绑定版本。",
                    "Export a solve package, run it on a computer with Abaqus, then upload results-*.zip to bind it to this run.",
                  )}
            </p>
          </div>
          {!abaqusAvailable && (
            <span className="ar-solve-no-abq" data-testid="no-abaqus-notice">
              <TriangleAlert size={14} />
              {pick("本机无法求解，需要在装有 Abaqus 的电脑上运行求解包", "Cannot solve on this computer — run the solve package on a machine with Abaqus")}
            </span>
          )}
        </header>

        <div className="ar-solve-steps">
          <div className="ar-solve-step">
            <strong>① {pick("下载求解包", "Download solve package")}</strong>
            <small>
              {canUseTask && taskMeta?.currentModel
                ? `${taskMeta.currentModel}${modelShaShort ? ` (${modelShaShort})` : ""}`
                : taskStatus === "unpaired"
                  ? pick("请先配对本机连接器", "Pair the local connector first")
                  : taskName
                    ? pick("本机连接器未就绪", "Local connector unavailable")
                    : pick("当前任务未关联本地目录", "No local task folder linked")}
            </small>
            <button
              type="button"
              className="ar-btn primary"
              data-testid="download-solve-package"
              disabled={!canUseTask || downloadingPkg}
              onClick={() => void handleDownloadSolvePackage()}
            >
              <Download size={14} />
              {downloadingPkg ? pick("打包中…", "Packaging…") : pick("下载求解包 (.zip)", "Download solve package")}
            </button>
          </div>

          <div className="ar-solve-step">
            <strong>② {pick("在装有 Abaqus 的电脑上运行", "Run with Abaqus")}</strong>
            <small>{pick("解压到本地纯英文路径后双击 RUN-SOLVE.bat", "Extract to a local ASCII path and run RUN-SOLVE.bat")}</small>
            <details className="ar-solve-details">
              <summary>{pick("展开 CAEN 操作说明", "CAEN instructions")}</summary>
              <ol>
                <li>{pick("右键求解包 zip → 全部解压缩到 C:\\temp\\smartbridge-solve\\", "Extract the zip to C:\\temp\\smartbridge-solve\\")}</li>
                <li>{pick("双击 RUN-SOLVE.bat（自动调用 abaqus python）", "Double-click RUN-SOLVE.bat (calls abaqus python)")}</li>
                <li>
                  {pick("命令行备用：", "CLI fallback: ")}
                  <code>abaqus python run_solve.py --root . --abaqus abaqus --abaqus-python</code>
                </li>
              </ol>
            </details>
          </div>

          <div className="ar-solve-step">
            <strong>③ {pick("上传结果 zip", "Upload results zip")}</strong>
            <small>{pick("自动校验任务号、运行号与模型 SHA-256", "Validates task, run, and model SHA-256")}</small>
            <input
              ref={taskUploadRef}
              type="file"
              accept=".zip"
              style={{ display: "none" }}
              data-testid="upload-task-results-input"
              aria-label={pick("上传求解结果 zip 到任务目录", "Upload results zip to task folder")}
              onChange={(e) => void handleTaskUpload(e.target.files?.[0])}
            />
            <button
              type="button"
              className="ar-btn"
              data-testid="upload-task-results"
              disabled={!canUseTask || uploadingTask}
              onClick={() => taskUploadRef.current?.click()}
            >
              <Upload size={14} />
              {uploadingTask ? pick("上传校验中…", "Uploading…") : pick("上传结果 zip", "Upload results zip")}
            </button>
          </div>
        </div>

        {local.available && canUseTask && (
          <div className="ar-solve-local" data-testid="solve-local">
            <LocalSolveButton className="ar-btn primary" local={local} kind="model" disabled={!taskMeta?.currentModel} />
            <small>{pick("这台电脑有 Abaqus：点一次就会求解、检查自重并导入结果，不用上面三步。", "This computer has Abaqus: one click solves, checks the self-weight and imports the results, without the three steps above.")}</small>
            <LocalAbaqusState local={local} />
          </div>
        )}
        {solveMessage && <div className="ar-solve-msg">{solveMessage}</div>}
        {solveError && (
          <div className="ar-error" role="alert">
            <span>{solveError}</span>
            {pendingUnbound && (
              <button
                type="button"
                className="ar-btn"
                style={{ marginLeft: 10 }}
                onClick={() => void handleTaskUpload(pendingUnbound.file, true, pendingUnbound.label)}
              >
                {pick("作为未绑定的离线结果保存", "Save as unbound offline result")}
              </button>
            )}
          </div>
        )}
      </section>

      {/* Version management & offline import bar */}
      <div className="ar-topbar">
        <div className="ar-version-bar">
          <label htmlFor="ar-active-version">{pick("计算结果版本", "Result version")}</label>
          {records.length > 0 ? (
            <>
              <select
                id="ar-active-version"
                className="ar-select"
                value={activeRec?.id ?? ""}
                onChange={(e) => setActiveId(e.target.value)}
              >
                {records.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.storage === "task" ? `[${pick("任务", "Task")}] ` : `[${pick("离线", "Offline")}] `}
                    {r.label}
                    {r.result.modes.length > 0 ? ` (${r.result.modes.length} ${pick("阶", "modes")})` : ""}
                  </option>
                ))}
              </select>
              {activeRec && bindingBadge(activeRec)}
              {activeRec?.storage === "local" && canUseTask && activeRec.rawZip && (
                <button
                  type="button"
                  className="ar-btn"
                  disabled={promotingId === activeRec.id}
                  onClick={() => void handlePromoteLocal(activeRec)}
                >
                  <Save size={14} />
                  {promotingId === activeRec.id ? pick("保存中…", "Saving…") : pick("保存到任务目录", "Save to task")}
                </button>
              )}
              {activeRec?.storage !== "task" && activeRec && (
                <button
                  type="button"
                  className="ar-btn danger"
                  title={pick("删除当前离线版本", "Delete this offline version")}
                  onClick={() => void handleDelete(activeRec.id)}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </>
          ) : (
            <span style={{ fontSize: 13, opacity: 0.7 }}>
              {loading || taskStatus === "loading" ? pick("读取中…", "Loading…") : pick("尚未导入结果", "No results imported yet")}
            </span>
          )}
        </div>

        <div className="ar-version-bar">
          <input
            type="text"
            className="ar-input"
            aria-label={pick("新版本名称", "Version label")}
            placeholder={pick("版本名称，如 v2 补人行道板", "Version name, e.g. v2 sidewalk deck")}
            value={versionName}
            onChange={(e) => setVersionName(e.target.value)}
            style={{ width: 210 }}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip"
            style={{ display: "none" }}
            aria-label={pick("上传 Abaqus results zip", "Upload Abaqus results zip")}
            onChange={(e) => void handleUpload(e.target.files?.[0])}
          />
          <button
            type="button"
            className="ar-btn"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={14} />
            {importing
              ? pick("解析中…", "Parsing…")
              : pick("离线导入 (.zip)", "Offline import (.zip)")}
          </button>
        </div>
      </div>

      {error && (
        <div className="ar-error" role="alert">
          {error}
        </div>
      )}
      {loadingVersionId && (
        <div className="ar-solve-msg">
          {pick(`正在从任务目录加载 ${loadingVersionId}…`, `Loading ${loadingVersionId} from task directory…`)}
        </div>
      )}

      {/* Sub-navigation tabs */}
      <nav className="ar-tabs" role="tablist" aria-label={pick("分析结果页签", "Result sections")}>
        {([
          ["overview", BarChart3, pick("结果概览", "Overview"), false],
          ["modal", Activity, pick("模态与振型", "Modal & Shapes"), false],
          ["compare", GitCompare, pick("前后对比", "Compare"), false],
          ["measured", Layers, pick("与实测对比", "vs. Measured"), false],
          ["code", BookOpen, pick("与经验值/规范对比", "vs. Empirical / Code"), false],
        ] as const).map(([key, Icon, label, isStub]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={isStub ? "stub" : undefined}
            onClick={() => setTab(key)}
          >
            <Icon size={15} />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {/* Main content */}
      {tab === "measured" ? (
        <MeasuredCompareView
          bridgeId={bridgeId}
          records={records}
          activeRecord={activeRec}
        />
      ) : tab === "code" ? (
        <ReferenceCompareView
          bridgeId={bridgeId}
          activeRecord={activeRec}
        />
      ) : tab === "compare" ? (
        <CompareView
          records={records}
          baseId={baseId}
          compId={compId}
          onChangeBase={setBaseId}
          onChangeComp={setCompId}
        />
      ) : !res ? (
        <div className="ar-empty">
          <Upload size={32} opacity={0.6} />
          <h3>{pick("导入 Abaqus 计算结果压缩包", "Import an Abaqus Results Zip")}</h3>
          <p>
            {pick(
              "支持 CAEN / abaqus_job.py 生成的 results-*.zip（浏览器端直接解压，无需上传服务器，自动跳过 .odb 和缓存文件并保存到 IndexedDB）。导入后可查看自重校核、支座反力对称性、模态分类表、三维振型动画和多版本前后对比。",
              "Upload a results-*.zip from CAEN / abaqus_job.py. Parsed directly in the browser (skipping .odb and cache files) and saved to IndexedDB for self-weight checks, support symmetry charts, modal classification, 3D mode animation, and multi-version comparison.",
            )}
          </p>
          <button type="button" className="ar-btn primary" onClick={() => fileInputRef.current?.click()}>
            <Upload size={15} />
            {pick("选择 results-*.zip", "Choose results-*.zip")}
          </button>
        </div>
      ) : tab === "overview" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {/* KPI Grid */}
          <div className="ar-kpi-grid">
            <div className="ar-kpi">
              <small>{pick("自重校核（总反力 / 总重）", "Self-weight check (RF3 / Weight)")}</small>
              <strong>
                {sw ? sw.rfZOverWeight.toFixed(6) : "—"}{" "}
                {sw && (
                  <span className={`ar-badge ${sw.passed ? "pass" : "fail"}`}>
                    {sw.passed ? pick("通过", "PASS") : pick("不通过", "FAIL")}
                  </span>
                )}
              </strong>
              <span>
                {sw
                  ? `${formatForceWithUnit(sw.reactionSumZ, res.units, 1, en)} / ${formatForceWithUnit(sw.totalWeight ?? sw.totalWeightLbf, res.units, 1, en)} (${sw.diffPct.toExponential(1)}%)`
                  : pick("无自重数据", "No self-weight data")}
              </span>
            </div>

            <div className="ar-kpi">
              <small>{pick("最大竖向挠度 (U3)", "Max vertical deflection (U3)")}</small>
              <strong>{sw ? formatDeflectionWithUnit(sw.maxU3Signed, res.units, undefined, en) : "—"}</strong>
              <span>
                {sw
                  ? pick(
                      `节点 ${sw.maxU3NodeLabel} · X=${formatCoordWithUnit(sw.maxU3Coords[0], res.units, 1, en)}, Y=${formatCoordWithUnit(sw.maxU3Coords[1], res.units, 1, en)}`,
                      `Node ${sw.maxU3NodeLabel} · X=${formatCoordWithUnit(sw.maxU3Coords[0], res.units, 1, en)}, Y=${formatCoordWithUnit(sw.maxU3Coords[1], res.units, 1, en)}`,
                    )
                  : "—"}
              </span>
            </div>

            <div className="ar-kpi">
              <small>{pick("模态总数 / 局部振型", "Modes / Local modes")}</small>
              <strong>
                {res.modes.length} / {hiddenAllLocalCount}
              </strong>
              <span>
                {pick(
                  `其中外主梁局部扭转 ${hiddenLocalCount} 阶 · 第 1 阶 ${res.modes[0]?.freqHz.toFixed(4) ?? "—"} Hz`,
                  `${hiddenLocalCount} local girder torsion · M1 ${res.modes[0]?.freqHz.toFixed(4) ?? "—"} Hz`,
                )}
              </span>
            </div>

            <div className="ar-kpi">
              <small>{pick("网格规模", "Mesh size")}</small>
              <strong>{res.mesh.nodeCount.toLocaleString()} {pick("节点", "nodes")}</strong>
              <span>
                {pick(
                  `梁 ${res.mesh.nBeams.toLocaleString()} · 壳 ${res.mesh.nShells.toLocaleString()} · 点质量 ${res.mesh.nMass.toLocaleString()}`,
                  `Beams ${res.mesh.nBeams.toLocaleString()} · Shells ${res.mesh.nShells.toLocaleString()} · Mass ${res.mesh.nMass.toLocaleString()}`,
                )}
              </span>
            </div>
          </div>

          <div className="ar-overview-grid">
            {/* Support reactions chart */}
            <div className="ar-panel">
              <h3>
                <span>{pick("支座反力分组柱状图（左右对称性）", "Support Reactions (Symmetry Check)")}</span>
                <span className="ar-badge">{res.supportGroups.length} {pick("组", "groups")}</span>
              </h3>
              <SupportReactionChart groups={res.supportGroups} units={res.units} locale={locale} />
            </div>

            {/* Model check summary */}
            <div className="ar-panel">
              <h3>
                <span>{pick("模型检查摘要", "Model Check Summary")}</span>
                {res.modelCheck && (
                  <span className={`ar-badge ${res.modelCheck.overall.toLowerCase()}`}>
                    {res.modelCheck.overall}
                  </span>
                )}
              </h3>
              {res.modelCheck ? (
                <div className="ar-check-list">
                  {res.modelCheck.items.map((item, idx) => (
                    <div key={idx} className="ar-check-item">
                      <header>
                        <span className={`ar-badge ${item.status.toLowerCase()}`}>{item.status}</span>
                        <span>{item.title}</span>
                      </header>
                      {item.details.length > 0 && (
                        <ul>
                          {item.details.slice(0, 6).map((d, di) => (
                            <li key={di}>{d}</li>
                          ))}
                          {item.details.length > 6 && (
                            <li>{pick(`…其余 ${item.details.length - 6} 条`, `…and ${item.details.length - 6} more`)}</li>
                          )}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p style={{ fontSize: 13, opacity: 0.7 }}>{pick("结果包中无 model_check.txt。", "No model_check.txt found.")}</p>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* Modal & 3D Mode Shape Viewer tab */
        <div className="ar-modal-grid">
          <div className="ar-panel">
            <h3>
              <span>{pick("模态列表", "Modal Table")}</span>
              <label className="ar-toggle-label">
                <input
                  type="checkbox"
                  checked={hideLocal}
                  onChange={(e) => setHideLocal(e.target.checked)}
                />
                {pick("隐藏局部振型", "Hide local modes")}
                {hideLocal && (
                  <span className="ar-badge">
                    {pick(`已隐藏 ${hiddenAllLocalCount} 阶`, `${hiddenAllLocalCount} hidden`)}
                  </span>
                )}
              </label>
            </h3>
            <div className="ar-table-wrap">
              <table className="ar-table">
                <thead>
                  <tr>
                    <th>{pick("阶次", "Mode")}</th>
                    <th className="num">f (Hz)</th>
                    <th>{pick("类别", "Category")}</th>
                    <th>{pick("主向", "Dir")}</th>
                    <th className="num">X%</th>
                    <th className="num">Y%</th>
                    <th className="num">Z%</th>
                    <th className="num">{pick("累计Z%", "Cum Z%")}</th>
                    <th>{pick("主导构件", "Dom. Group")}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleModes.map((m) => (
                    <tr
                      key={m.mode}
                      className={m.mode === selectedMode && viewerSource === "modal" ? "selected" : undefined}
                      onClick={() => {
                        setViewerSource("modal");
                        setSelectedMode(m.mode);
                      }}
                    >
                      <td><strong>M{m.mode}</strong></td>
                      <td className="num">{m.freqHz.toFixed(4)}</td>
                      <td>
                        <span className={`ar-cat-pill ar-cat-${m.category}`}>
                          {catLabels[m.category]}
                        </span>
                      </td>
                      <td>{m.dominantDirection}</td>
                      <td className="num">{(m.emRatioX * 100).toFixed(1)}</td>
                      <td className="num">{(m.emRatioY * 100).toFixed(1)}</td>
                      <td className="num">{(m.emRatioZ * 100).toFixed(1)}</td>
                      <td className="num">{(m.cumEmRatioZ * 100).toFixed(1)}</td>
                      <td>
                        <code>{m.dominantGroup}</code> ({m.dominantSePct.toFixed(0)}%)
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <button
                type="button"
                className={"ar-btn" + (viewerSource === "modal" ? " primary" : "")}
                onClick={() => setViewerSource("modal")}
              >
                {pick("模态振型", "Mode shape")}
              </button>
              <button
                type="button"
                className={"ar-btn" + (viewerSource === "static" ? " primary" : "")}
                disabled={!res.staticU}
                onClick={() => setViewerSource("static")}
              >
                {pick("静力自重挠度", "Static deflection")}
              </button>
            </div>
            <ModeViewer3D
              mesh={res.mesh}
              displacement={viewerSource === "static" ? res.staticU : res.modeShapes[activeModeIdx]}
              isStatic={viewerSource === "static"}
              title={
                viewerSource === "static"
                  ? pick("自重静力挠度变形", "Self-weight Static Deflection")
                  : activeMode
                    ? `M${activeMode.mode} · ${catLabels[activeMode.category]}`
                    : pick("三维振型", "3D Mode Shape")
              }
              badge={
                viewerSource === "static"
                  ? sw ? formatDeflectionWithUnit(sw.maxU3Signed, res.units, undefined, en) : undefined
                  : activeMode ? `${activeMode.freqHz.toFixed(4)} Hz` : undefined
              }
              units={res.units}
              height={380}
            />
          </div>
        </div>
      )}

      {/* Existing single-beam browser FEA preserved inside a collapsible secondary section */}
      {children && (
        <details className="ar-collapse-beam">
          <summary>
            <span>{pick("简化单梁估算（浏览器内线弹性静力）", "Simplified Single-Beam Estimate (Browser FEA)")}</span>
          </summary>
          <div className="ar-collapse-body">{children}</div>
        </details>
      )}
    </div>
  );
}
