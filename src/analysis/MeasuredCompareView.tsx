import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  History,
  Pin,
  PinOff,
  Save,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { useLanguage } from "../design/Language";
import ModeViewer3D from "./ModeViewer3D";
import {
  DEFAULT_VERIFICATION_PLAN,
  compareMeasuredToFea,
  makeMeasuredTemplateCsv,
  makeMeasuredTemplateJson,
  makeSensorMappingTemplateJson,
  parseMeasuredFile,
  parseSensorMappingJson,
  setPairingPin,
  type ErrorComparator,
  type LengthUnit,
  type MacComparator,
  type MeasuredDataset,
  type ModeRole,
  type PairingPin,
  type SensorIssue,
  type SensorMappingConfig,
  type VerificationPlan,
} from "./measured";
import type { StoredResultRecord } from "./types";

function downloadText(fileName: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

function loadJsonStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function saveJsonStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

function macCellBg(val: number | null): string {
  if (val === null) return "rgba(148,163,184,0.16)";
  const v = Math.max(0, Math.min(1, val));
  if (v < 0.5) {
    const k = v / 0.5;
    return `rgb(${Math.round(30 - 10 * k)}, ${Math.round(50 + 90 * k)}, ${Math.round(80 + 90 * k)})`;
  }
  const k = (v - 0.5) / 0.5;
  return `rgb(${Math.round(20 + 235 * k)}, ${Math.round(140 + 63 * k)}, ${Math.round(170 - 165 * k)})`;
}

export default function MeasuredCompareView({
  bridgeId,
  records,
  activeRecord,
}: {
  bridgeId: string;
  records: StoredResultRecord[];
  activeRecord?: StoredResultRecord;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const pick = (zh: string, e: string) => (en ? e : zh);

  const planKey = `smartbridge-measured-plan-v1:${bridgeId}`;
  const pinsKey = `smartbridge-measured-pins-v1:${bridgeId}`;
  const dataKey = `smartbridge-measured-data-v1:${bridgeId}`;
  const mapKey = `smartbridge-measured-map-v1:${bridgeId}`;

  const [dataset, setDataset] = useState<MeasuredDataset | null>(() =>
    loadJsonStorage<MeasuredDataset | null>(dataKey, null),
  );
  const [sensorMapping, setSensorMapping] = useState<SensorMappingConfig | null>(() =>
    loadJsonStorage<SensorMappingConfig | null>(mapKey, null),
  );
  const [plan, setPlan] = useState<VerificationPlan>(() =>
    loadJsonStorage<VerificationPlan>(planKey, DEFAULT_VERIFICATION_PLAN),
  );
  const [pins, setPins] = useState<Record<string, PairingPin>>(() =>
    loadJsonStorage<Record<string, PairingPin>>(pinsKey, {}),
  );

  const [importError, setImportError] = useState("");
  const [planSavedNote, setPlanSavedNote] = useState("");
  const [overrideUnit, setOverrideUnit] = useState<"" | LengthUnit>("");
  const [selectedLabel, setSelectedLabel] = useState<string>("");
  const [pinReason, setPinReason] = useState("");
  const [showAllMacModes, setShowAllMacModes] = useState(false);

  const measInputRef = useRef<HTMLInputElement>(null);
  const mapInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDataset(loadJsonStorage<MeasuredDataset | null>(dataKey, null));
    setSensorMapping(loadJsonStorage<SensorMappingConfig | null>(mapKey, null));
    setPlan(loadJsonStorage<VerificationPlan>(planKey, DEFAULT_VERIFICATION_PLAN));
    setPins(loadJsonStorage<Record<string, PairingPin>>(pinsKey, {}));
  }, [dataKey, mapKey, planKey, pinsKey]);

  const pinRefResults = useMemo(() => {
    const out: Record<string, StoredResultRecord["result"]> = {};
    for (const r of records) out[r.id] = r.result;
    return out;
  }, [records]);

  const cmp = useMemo(() => {
    if (!activeRecord) return null;
    return compareMeasuredToFea({
      dataset,
      fea: activeRecord.result,
      versionId: activeRecord.id,
      mapping: sensorMapping,
      plan,
      pins,
      pinRefResults,
    });
  }, [activeRecord, dataset, sensorMapping, plan, pins, pinRefResults]);

  useEffect(() => {
    if (!dataset || dataset.modes.length === 0) {
      setSelectedLabel("");
      return;
    }
    if (!selectedLabel || !dataset.modes.some((m) => m.label === selectedLabel)) {
      setSelectedLabel(dataset.modes[0].label);
    }
  }, [dataset, selectedLabel]);

  const handleMeasuredUpload = async (file: File | undefined) => {
    if (!file) return;
    setImportError("");
    try {
      const text = await file.text();
      const parsed = parseMeasuredFile(file.name, text, {
        overrideCoordUnit: overrideUnit || undefined,
      });
      setDataset(parsed);
      saveJsonStorage(dataKey, parsed);
      setSelectedLabel(parsed.modes[0]?.label ?? "");
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    } finally {
      if (measInputRef.current) measInputRef.current.value = "";
    }
  };

  const handleMappingUpload = async (file: File | undefined) => {
    if (!file) return;
    setImportError("");
    try {
      const text = await file.text();
      const parsed = parseSensorMappingJson(text, {
        fileName: file.name,
        overrideCoordUnit: overrideUnit || undefined,
      });
      setSensorMapping(parsed);
      saveJsonStorage(mapKey, parsed);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mapInputRef.current) mapInputRef.current.value = "";
    }
  };

  const handleClearMeasured = () => {
    setDataset(null);
    saveJsonStorage(dataKey, null);
    setSelectedLabel("");
    setImportError("");
  };

  const handleSavePlan = () => {
    const next: VerificationPlan = { ...plan, savedAt: new Date().toISOString() };
    setPlan(next);
    saveJsonStorage(planKey, next);
    setPlanSavedNote(pick("判据已随计划保存。", "Criteria saved to verification plan."));
    setTimeout(() => setPlanSavedNote(""), 2500);
  };

  const handlePin = (label: string, feMode: number) => {
    if (!activeRecord) return;
    const next = setPairingPin(
      pins,
      label,
      activeRecord.id,
      activeRecord.label,
      feMode,
      pinReason,
    );
    setPins(next);
    saveJsonStorage(pinsKey, next);
    setPinReason("");
  };

  const handleUnpin = (label: string) => {
    const next = { ...pins };
    delete next[label];
    setPins(next);
    saveJsonStorage(pinsKey, next);
  };

  const toggleRole = (label: string) => {
    const cur: ModeRole = plan.modeRoles[label] ?? "required";
    const next: VerificationPlan = {
      ...plan,
      modeRoles: { ...plan.modeRoles, [label]: cur === "required" ? "report" : "required" },
    };
    setPlan(next);
    saveJsonStorage(planKey, next);
  };

  const issueLabel = (issue: SensorIssue): string => {
    switch (issue) {
      case "unmapped":
        return pick("未映射节点", "Unmapped");
      case "out-of-tolerance":
        return pick("超出容差", "Out of tolerance");
      case "missing-direction":
        return pick("缺方向", "Missing DOF");
      case "zero-shape":
        return pick("零振型", "Zero shape");
      case "few-sensors":
        return pick("测点太少", "Few sensors");
    }
  };

  const flagLabel = (flag: string): string => {
    switch (flag) {
      case "cluster":
        return pick("近频簇", "Cluster");
      case "ambiguous":
        return pick("歧义", "Ambiguous");
      case "local-mode":
        return pick("局部振型", "Local");
      case "few-sensors":
        return pick("测点太少", "Few sensors");
      case "shape-unverified":
        return pick("未验证振型", "Unverified shape");
      case "invalid-vector":
        return pick("不可比较", "Invalid vector");
      case "pinned":
        return pick("已固定", "Pinned");
      case "pin-needs-review":
        return pick("待复核", "Needs review");
      case "shared-fe-mode":
        return pick("共用阶次", "Shared FE mode");
      default:
        return flag;
    }
  };

  const statusBadge = (status: string) => {
    if (status === "pass" || status === "all-pass") {
      return <span className="ar-badge pass">{pick("达标", "PASS")}</span>;
    }
    if (status === "fail") {
      return <span className="ar-badge fail">{pick("未达标", "FAIL")}</span>;
    }
    if (status === "unverified-shape" || status === "pass-unverified-shape") {
      return <span className="ar-badge warn">{pick("未验证振型", "Shape unverified")}</span>;
    }
    if (status === "invalid-vector") {
      return <span className="ar-badge fail">{pick("不可比较", "N/A")}</span>;
    }
    return <span className="ar-badge warn">{pick("未配对/缺阶", "Incomplete")}</span>;
  };

  const fileInputs = (
    <>
      <input
        ref={measInputRef}
        type="file"
        accept=".json,.csv"
        style={{ display: "none" }}
        data-testid="measured-file-input"
        aria-label={pick("上传实测模态文件", "Upload measured modal file")}
        onChange={(e) => void handleMeasuredUpload(e.target.files?.[0])}
      />
      <input
        ref={mapInputRef}
        type="file"
        accept=".json"
        style={{ display: "none" }}
        data-testid="sensor-map-input"
        aria-label={pick("上传 sensor_mapping.json", "Upload sensor_mapping.json")}
        onChange={(e) => void handleMappingUpload(e.target.files?.[0])}
      />
    </>
  );

  // Requirement 7: when there is NO measured data, show ONLY import entry and instructions (zero fake numbers!).
  if (!dataset) {
    return (
      <div className="ar-empty ar-measured-empty" data-testid="measured-empty">
        {fileInputs}
        <Upload size={32} opacity={0.65} />
        <h3>{pick("导入实测模态数据", "Import Measured Modal Data")}</h3>
        <p>
          {pick(
            "支持插件格式 measured.json（含测点坐标/方向/振型）、网站旧版 measured.json（可搭配 sensor_mapping.json），以及 CSV 表格（含模态标签、频率、测点、方向、振型分量与显式坐标单位）。没有实测数据时不会显示任何示例数值。",
            "Supports plugin measured.json (coordinates/DOF/shape), legacy measured.json (with optional sensor_mapping.json), and CSV (mode label, frequency, sensor, DOF, shape value, explicit coordinate unit). No example values are shown before import.",
          )}
        </p>

        {importError && (
          <div className="ar-error" role="alert" style={{ maxWidth: 640, margin: "0 auto 14px", textAlign: "left" }}>
            {importError}
          </div>
        )}

        <div className="ar-measured-actions">
          <button
            type="button"
            className="ar-btn primary"
            data-testid="measured-upload-btn"
            onClick={() => measInputRef.current?.click()}
          >
            <Upload size={14} />
            {pick("导入实测 JSON / CSV", "Import JSON / CSV")}
          </button>
          <button
            type="button"
            className="ar-btn"
            onClick={() => mapInputRef.current?.click()}
          >
            <Upload size={14} />
            {pick("导入 sensor_mapping.json（可选）", "Import sensor_mapping.json (optional)")}
          </button>
        </div>

        <div className="ar-measured-templates">
          <span>{pick("下载空白模板：", "Download blank templates:")}</span>
          <button
            type="button"
            className="ar-btn"
            onClick={() => downloadText("measured_template.json", makeMeasuredTemplateJson(en ? "en" : "zh"), "application/json")}
          >
            <Download size={13} />
            measured.json
          </button>
          <button
            type="button"
            className="ar-btn"
            onClick={() => downloadText("measured_template.csv", makeMeasuredTemplateCsv(en ? "en" : "zh"), "text/csv;charset=utf-8")}
          >
            <Download size={13} />
            measured.csv
          </button>
          <button
            type="button"
            className="ar-btn"
            onClick={() => downloadText("sensor_mapping_template.json", makeSensorMappingTemplateJson(en ? "en" : "zh"), "application/json")}
          >
            <Download size={13} />
            sensor_mapping.json
          </button>
        </div>

        <div className="ar-measured-hint">
          {pick(
            "坐标单位必须显式指定（in / ft / mm / cm / m）。若文件未包含坐标单位，可在上方选择默认单位后重新导入；格式不明确时会直接报错说明，不会自动猜测。",
            "Coordinate units must be explicit (in / ft / mm / cm / m). Ambiguous or malformed files fail with an explicit error instead of guessing.",
          )}
        </div>
      </div>
    );
  }

  if (!activeRecord || !cmp) {
    return (
      <div className="ar-empty" data-testid="measured-no-fea">
        {fileInputs}
        <h3>{pick("已导入实测数据，请先导入有限元计算结果 (.zip)", "Measured data loaded — import an FEA result (.zip) first")}</h3>
        <p>
          {pick(
            `已加载 ${dataset.modes.length} 阶实测模态（来源格式：${dataset.sourceFormat}）。请使用右上角「导入计算结果 (.zip)」导入计算结果后进行配对与 MAC 对比。`,
            `Loaded ${dataset.modes.length} measured modes (${dataset.sourceFormat}). Import a results-*.zip above to compute sensor mapping, MAC, and errors.`,
          )}
        </p>
        <div className="ar-measured-actions">
          <button type="button" className="ar-btn" onClick={handleClearMeasured}>
            <Trash2 size={14} />
            {pick("清除实测数据", "Clear measured data")}
          </button>
        </div>
      </div>
    );
  }

  const selectedPair = cmp.pairs.find((p) => p.label === selectedLabel) ?? cmp.pairs[0];
  const activePin = selectedPair ? pins[selectedPair.label] : undefined;
  const selectedFeModeIdx = selectedPair?.feMode
    ? Math.max(0, activeRecord.result.modes.findIndex((m) => m.mode === selectedPair.feMode))
    : 0;
  const selectedFeMode = activeRecord.result.modes[selectedFeModeIdx];

  const macColIndices = showAllMacModes
    ? activeRecord.result.modes.map((_, i) => i)
    : activeRecord.result.modes
        .map((m, i) => ({ m, i }))
        .filter(({ m, i }) => {
          if (!m.isLocal) return true;
          return cmp.macMatrix.some((row) => (row[i] ?? 0) >= 0.5);
        })
        .map(({ i }) => i);

  const errOpLabel = plan.errorOp === "<" ? "<" : "≤";
  const macOpLabel = plan.macOp === ">" ? ">" : "≥";

  return (
    <div className="ar-measured-root" data-testid="measured-compare-view">
      {fileInputs}

      {/* Top toolbar */}
      <div className="ar-panel" style={{ padding: "12px 16px" }}>
        <div className="ar-measured-toolbar">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <span className="ar-badge">{dataset.sourceFormat}</span>
            <strong>{dataset.fileName || pick("已导入实测数据", "Measured data")}</strong>
            <span style={{ fontSize: 12.5, opacity: 0.78 }}>
              {dataset.modes.length} {pick("阶实测", "measured modes")} · {cmp.validChannelCount}{" "}
              {pick("个有效测点通道", "valid channels")}
              {sensorMapping ? ` · ${pick("已载入映射", "mapping loaded")}` : ""}
            </span>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <select
              className="ar-select"
              aria-label={pick("坐标单位覆盖", "Coordinate unit")}
              value={overrideUnit}
              onChange={(e) => setOverrideUnit(e.target.value as "" | LengthUnit)}
            >
              <option value="">{pick("使用文件内单位", "Use file unit")}</option>
              <option value="in">in</option>
              <option value="ft">ft</option>
              <option value="mm">mm</option>
              <option value="cm">cm</option>
              <option value="m">m</option>
            </select>
            <button type="button" className="ar-btn" onClick={() => measInputRef.current?.click()}>
              <Upload size={13} />
              {pick("更换实测", "Replace")}
            </button>
            <button type="button" className="ar-btn" onClick={() => mapInputRef.current?.click()}>
              <Upload size={13} />
              {pick("导入映射", "Load mapping")}
            </button>
            <button type="button" className="ar-btn danger" onClick={handleClearMeasured}>
              <Trash2 size={13} />
              {pick("清除", "Clear")}
            </button>
          </div>
        </div>
        {importError && (
          <div className="ar-error" role="alert" style={{ marginTop: 10 }}>
            {importError}
          </div>
        )}
      </div>

      {/* Overall status & 1.5x frequency coverage */}
      <div className="ar-kpi-grid">
        <div className="ar-kpi">
          <small>{pick("整体判定", "Overall Verdict")}</small>
          <strong style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 17 }}>
            {cmp.overallStatus === "all-pass" ? (
              <CheckCircle2 size={18} color="#22c55e" />
            ) : cmp.overallStatus === "fail" ? (
              <XCircle size={18} color="#ef4444" />
            ) : (
              <AlertTriangle size={18} color="#f59e0b" />
            )}
            {cmp.overallStatus === "all-pass"
              ? pick("必达模态全部达标", "All required passed")
              : cmp.overallStatus === "pass-unverified-shape"
                ? pick("频率达标（未验证振型）", "Freq pass (shape unverified)")
                : cmp.overallStatus === "fail"
                  ? pick("存在未达标模态", "Failed criteria")
                  : pick("必达模态未齐全", "Incomplete required modes")}
          </strong>
          <span>
            {cmp.missingRequired.length > 0
              ? pick(`缺失/未配对必达模态：${cmp.missingRequired.join(", ")}`, `Missing required: ${cmp.missingRequired.join(", ")}`)
              : pick(`必达模态数：${cmp.requiredLabels.length}`, `Required modes: ${cmp.requiredLabels.length}`)}
          </span>
        </div>

        <div className="ar-kpi">
          <small>{pick("频段覆盖（1.5× 最高实测频）", "Band coverage (1.5× max measured)")}</small>
          <strong style={{ fontSize: 17 }}>
            {cmp.coverage.feMax?.toFixed(2) ?? "—"} / {cmp.coverage.need?.toFixed(2) ?? "—"} Hz{" "}
            {cmp.coverage.ok !== null && (
              <span className={`ar-badge ${cmp.coverage.ok ? "pass" : "warn"}`}>
                {cmp.coverage.ok ? pick("已覆盖", "OK") : pick("不足", "SHORT")}
              </span>
            )}
          </strong>
          <span>
            {pick(
              `最高实测 ${cmp.coverage.measMax?.toFixed(3) ?? "—"} Hz · 已导出 ${cmp.coverage.nExported} 阶`,
              `Max measured ${cmp.coverage.measMax?.toFixed(3) ?? "—"} Hz · ${cmp.coverage.nExported} FE modes`,
            )}
          </span>
        </div>

        <div className="ar-kpi">
          <small>{pick("测点映射", "Sensor Mapping")}</small>
          <strong style={{ fontSize: 17 }}>
            {cmp.validChannelCount} / {cmp.mappedSensors.length}{" "}
            {cmp.fewSensors && <span className="ar-badge warn">{pick("测点太少", "Few")}</span>}
          </strong>
          <span>
            {pick(
              `容差 ${plan.coordTolerance} ${activeRecord.result.units.length || "单位未知"} · 当前版本 ${activeRecord.label}`,
              `Tol ${plan.coordTolerance} ${activeRecord.result.units.length || "unknown unit"} · ${activeRecord.label}`,
            )}
          </span>
        </div>
      </div>

      {/* Criteria / Verification Plan bar */}
      <div className="ar-panel" style={{ padding: "12px 16px" }}>
        <div className="ar-measured-plan">
          <label>
            <span>{pick("频率误差容许线", "Freq error limit")}</span>
            <select
              className="ar-select"
              data-testid="error-op-select"
              value={plan.errorOp}
              onChange={(e) => setPlan((p) => ({ ...p, errorOp: e.target.value as ErrorComparator }))}
            >
              <option value="<">&lt;</option>
              <option value="<=">≤</option>
            </select>
            <input
              type="number"
              className="ar-input"
              style={{ width: 68 }}
              step="0.5"
              min="0"
              value={plan.errorTolPct}
              onChange={(e) => setPlan((p) => ({ ...p, errorTolPct: Number(e.target.value) || 0 }))}
            />
            <span>%</span>
          </label>

          <label>
            <span>{pick("MAC 判据", "MAC limit")}</span>
            <select
              className="ar-select"
              data-testid="mac-op-select"
              value={plan.macOp}
              onChange={(e) => setPlan((p) => ({ ...p, macOp: e.target.value as MacComparator }))}
            >
              <option value=">">&gt;</option>
              <option value=">=">≥</option>
            </select>
            <input
              type="number"
              className="ar-input"
              style={{ width: 68 }}
              step="0.05"
              min="0"
              max="1"
              value={plan.macMin}
              onChange={(e) => setPlan((p) => ({ ...p, macMin: Number(e.target.value) || 0 }))}
            />
          </label>

          <label>
            <span>{pick("测点容差", "Coord tol")}</span>
            <input
              type="number"
              className="ar-input"
              style={{ width: 68 }}
              step="1"
              min="0"
              value={plan.coordTolerance}
              onChange={(e) => setPlan((p) => ({ ...p, coordTolerance: Math.max(0, Number(e.target.value) || 0) }))}
            />
            <span>{activeRecord.result.units.length || pick("单位未知", "unknown unit")}</span>
          </label>

          <button type="button" className="ar-btn primary" onClick={handleSavePlan}>
            <Save size={13} />
            {pick("保存判据", "Save plan")}
          </button>
          {planSavedNote && <span style={{ fontSize: 12, color: "#16a34a" }}>{planSavedNote}</span>}
          {!planSavedNote && plan.savedAt && (
            <span style={{ fontSize: 11.5, opacity: 0.65 }}>
              {pick("未四舍五入原值判定 · 已保存", "Unrounded check · Saved")}
            </span>
          )}
        </div>
      </div>

      {/* Mode-by-mode comparison table */}
      <div className="ar-panel">
        <h3>
          <span>{pick("逐阶对比表", "Mode-by-Mode Comparison")}</span>
          <span style={{ fontSize: 12, fontWeight: 400, opacity: 0.72 }}>
            {pick(
              "有符号误差 = (f_calc − f_meas) / f_meas；点击任意行查看候选、固定配对与三维振型",
              "Signed error = (f_calc − f_meas) / f_meas; click a row to inspect candidates, pin, and 3D shape",
            )}
          </span>
        </h3>
        <div className="ar-table-wrap">
          <table className="ar-table" data-testid="measured-pair-table">
            <thead>
              <tr>
                <th>{pick("实测标签", "Label")}</th>
                <th>{pick("角色", "Role")}</th>
                <th className="num">{pick("实测 f (Hz)", "f_meas (Hz)")}</th>
                <th>{pick("计算阶次", "FE Mode")}</th>
                <th className="num">{pick("计算 f (Hz)", "f_calc (Hz)")}</th>
                <th className="num">{pick("有符号误差", "Signed Err")}</th>
                <th className="num">{pick("绝对误差", "Abs Err")}</th>
                <th className="num">MAC</th>
                <th>{pick("容许线", "Criteria")}</th>
                <th>{pick("判定", "Status")}</th>
                <th>{pick("提示", "Flags")}</th>
              </tr>
            </thead>
            <tbody>
              {cmp.pairs.map((p) => (
                <tr
                  key={p.label}
                  className={p.label === selectedPair?.label ? "selected" : undefined}
                  onClick={() => setSelectedLabel(p.label)}
                >
                  <td><strong>{p.label}</strong></td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="ar-badge"
                      style={{ cursor: "pointer", border: "none" }}
                      title={pick("点击切换必达/只报告", "Click to toggle required/report")}
                      onClick={() => toggleRole(p.label)}
                    >
                      {p.role === "required" ? pick("必达", "Req") : pick("只报告", "Report")}
                    </button>
                  </td>
                  <td className="num">
                    {p.fMeas.toFixed(4)}
                    {p.freqStdHz ? <span style={{ opacity: 0.6 }}> ±{p.freqStdHz.toFixed(3)}</span> : null}
                  </td>
                  <td>{p.feMode !== null ? `M${p.feMode}` : "—"}</td>
                  <td className="num">{p.fCalc !== null ? p.fCalc.toFixed(4) : "—"}</td>
                  <td className="num">
                    {p.signedErrPct !== null
                      ? `${p.signedErrPct >= 0 ? "+" : ""}${p.signedErrPct.toFixed(3)}%`
                      : "—"}
                  </td>
                  <td className="num">
                    {p.absErrPct !== null ? `${p.absErrPct.toFixed(3)}%` : "—"}
                  </td>
                  <td className="num">
                    {p.mac !== null ? p.mac.toFixed(4) : pick("不可比较", "N/A")}
                  </td>
                  <td>
                    |e| {errOpLabel} {p.tolPct}%, MAC {macOpLabel} {p.macMin}
                  </td>
                  <td>{statusBadge(p.status)}</td>
                  <td>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                      {p.flags.map((f) => (
                        <span
                          key={f}
                          className={`ar-badge ${
                            f === "cluster" || f === "ambiguous" || f === "pin-needs-review" || f === "few-sensors"
                              ? "warn"
                              : f === "invalid-vector"
                                ? "fail"
                                : ""
                          }`}
                        >
                          {flagLabel(f)}
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Candidate inspection / Manual Pin + 3D Viewer with sensors */}
      <div className="ar-modal-grid">
        <div className="ar-panel">
          <h3>
            <span>
              {selectedPair
                ? pick(`${selectedPair.label} 候选模态与人工固定配对`, `Candidates & Manual Pin — ${selectedPair.label}`)
                : pick("候选模态", "Candidates")}
            </span>
          </h3>

          {selectedPair?.cluster && (
            <div className="ar-summary-banner" style={{ marginBottom: 12 }}>
              {pick(
                `检测到近频模态簇：M${selectedPair.cluster.modes.join(" / M")}（${selectedPair.cluster.fRange[0].toFixed(3)}–${selectedPair.cluster.fRange[1].toFixed(3)} Hz）。请确认目标阶次或人工固定配对。`,
                `Close-frequency cluster detected: M${selectedPair.cluster.modes.join(" / M")} (${selectedPair.cluster.fRange[0].toFixed(3)}–${selectedPair.cluster.fRange[1].toFixed(3)} Hz). Please review or pin manually.`,
              )}
            </div>
          )}

          {selectedPair?.pinned && (
            <div className="ar-check-item" style={{ marginBottom: 12 }}>
              <header style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Pin size={14} />
                  {pick(
                    `已固定到 ${selectedPair.pinned.versionLabel} 的 M${selectedPair.pinned.sourceFeMode}`,
                    `Pinned to M${selectedPair.pinned.sourceFeMode} of ${selectedPair.pinned.versionLabel}`,
                  )}
                  {selectedPair.pinned.needsReview && (
                    <span className="ar-badge warn">{pick("换版待复核", "Needs review")}</span>
                  )}
                </span>
                <button
                  type="button"
                  className="ar-btn"
                  onClick={() => handleUnpin(selectedPair.label)}
                >
                  <PinOff size={13} />
                  {pick("取消固定", "Unpin")}
                </button>
              </header>
              <div style={{ fontSize: 12, marginTop: 6, opacity: 0.85 }}>
                {selectedPair.pinned.trackedFeMode !== null
                  ? pick(
                      `当前版本跟踪为 M${selectedPair.pinned.trackedFeMode}（整模 MAC=${selectedPair.pinned.trackedMac?.toFixed(3) ?? "—"}）`,
                      `Tracked in current version as M${selectedPair.pinned.trackedFeMode} (whole-model MAC=${selectedPair.pinned.trackedMac?.toFixed(3) ?? "—"})`,
                    )
                  : pick("未能在当前版本跟踪到该振型，请人工重新确认。", "Could not track pinned mode in this version; please re-confirm.")}
                {selectedPair.pinned.reason ? ` · ${selectedPair.pinned.reason}` : ""}
              </div>
              {activePin && activePin.history.length > 0 && (
                <details style={{ marginTop: 8, fontSize: 12 }}>
                  <summary style={{ cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <History size={13} />
                    {pick(`历史决定 (${activePin.history.length})`, `History (${activePin.history.length})`)}
                  </summary>
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                    {activePin.history.map((h, i) => (
                      <li key={i}>
                        {h.versionLabel} M{h.feMode} ({h.decidedAt.slice(0, 10)})
                        {h.reason ? ` — ${h.reason}` : ""}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {selectedPair && (
            <>
              <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                <input
                  type="text"
                  className="ar-input"
                  style={{ flex: 1 }}
                  placeholder={pick("固定配对备注/理由（可选）", "Pin reason / note (optional)")}
                  value={pinReason}
                  onChange={(e) => setPinReason(e.target.value)}
                />
              </div>

              {selectedPair.candidates.length > 0 ? (
                <div className="ar-table-wrap">
                  <table className="ar-table">
                    <thead>
                      <tr>
                        <th>{pick("阶次", "Mode")}</th>
                        <th className="num">f (Hz)</th>
                        <th className="num">{pick("误差", "Err")}</th>
                        <th className="num">MAC</th>
                        <th className="num">{pick("测点参与", "Part.")}</th>
                        <th>{pick("操作", "Action")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedPair.candidates.map((c) => (
                        <tr key={c.feMode}>
                          <td><strong>M{c.feMode}</strong> {c.isLocal && <span className="ar-badge">{pick("局部", "local")}</span>}</td>
                          <td className="num">{c.freqHz.toFixed(4)}</td>
                          <td className="num">{`${c.signedErrPct >= 0 ? "+" : ""}${c.signedErrPct.toFixed(2)}%`}</td>
                          <td className="num">{c.mac !== null ? c.mac.toFixed(3) : "—"}</td>
                          <td className="num">{(c.sensorParticipation * 100).toFixed(1)}%</td>
                          <td>
                            <button
                              type="button"
                              className="ar-btn"
                              style={{ padding: "3px 8px", fontSize: 12 }}
                              onClick={() => handlePin(selectedPair.label, c.feMode)}
                            >
                              <Pin size={12} />
                              {pick("固定", "Pin")}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p style={{ fontSize: 13, opacity: 0.72 }}>
                  {selectedPair.shapeVerified
                    ? pick("当前没有满足 MAC 与测点参与度条件的候选模态。", "No candidate mode satisfies MAC and participation thresholds.")
                    : pick("该模态仅提供了频率、没有振型向量，未验证振型。", "Frequency-only entry: mode shape not verified.")}
                </p>
              )}
            </>
          )}
        </div>

        {/* 3D viewer with sensor markers */}
        <ModeViewer3D
          mesh={activeRecord.result.mesh}
          displacement={activeRecord.result.modeShapes[selectedFeModeIdx]}
          title={
            selectedFeMode
              ? pick(
                  `M${selectedFeMode.mode} 振型与测点叠加`,
                  `M${selectedFeMode.mode} with Sensor Markers`,
                )
              : pick("三维测点叠加", "3D Sensor Overlay")
          }
          badge={selectedFeMode ? `${selectedFeMode.freqHz.toFixed(4)} Hz` : undefined}
          height={360}
          sensors={cmp.sensorMarkers}
        />
      </div>

      {/* Measured vs FE MAC Matrix */}
      <div className="ar-panel">
        <h3>
          <span>{pick("实测 vs 计算 MAC 矩阵", "Measured vs. FE MAC Matrix")}</span>
          <label className="ar-toggle-label">
            <input
              type="checkbox"
              checked={showAllMacModes}
              onChange={(e) => setShowAllMacModes(e.target.checked)}
            />
            {pick("显示全部局部阶次", "Show all local modes")}
          </label>
        </h3>
        <div className="ar-table-wrap">
          <table className="ar-table ar-mac-table">
            <thead>
              <tr>
                <th>{pick("实测 \\ 计算", "Meas \\ FE")}</th>
                {macColIndices.map((fi) => {
                  const fm = activeRecord.result.modes[fi];
                  return (
                    <th key={fm.mode} className="num" title={`${fm.freqHz.toFixed(4)} Hz`}>
                      M{fm.mode}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {cmp.pairs.map((p, rIdx) => (
                <tr key={p.label}>
                  <td><strong>{p.label}</strong></td>
                  {macColIndices.map((fi) => {
                    const fm = activeRecord.result.modes[fi];
                    const val = cmp.macMatrix[rIdx]?.[fi] ?? null;
                    return (
                      <td
                        key={fm.mode}
                        className="ar-mac-cell"
                        style={{
                          background: macCellBg(val),
                          color: val !== null && val > 0.55 ? "#0f172a" : val === null ? "inherit" : "#e2e8f0",
                          fontWeight: val !== null && val >= plan.macMin ? 700 : 400,
                          cursor: "pointer",
                        }}
                        title={
                          val !== null
                            ? `${p.label} vs M${fm.mode} (${fm.freqHz.toFixed(4)} Hz): MAC=${val.toFixed(4)} (${pick("点击固定配对", "click to pin")})`
                            : pick("不可比较（向量无效或无共同测点）", "Incomparable (invalid vector or no common sensors)")
                        }
                        onClick={() => {
                          setSelectedLabel(p.label);
                          if (val !== null) handlePin(p.label, fm.mode);
                        }}
                      >
                        {val !== null ? val.toFixed(2) : "—"}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sensor Mapping Audit table */}
      <div className="ar-panel">
        <h3>
          <span>{pick("测点映射核查", "Sensor Mapping Audit")}</span>
          <span className="ar-badge">
            {cmp.mappedSensors.length} {pick("个测点", "sensors")}
          </span>
        </h3>
        {cmp.mappedSensors.length === 0 ? (
          <p style={{ fontSize: 13, opacity: 0.75 }}>
            {pick("当前实测文件仅包含频率，没有测点信息（未验证振型）。", "No sensor records in measured file (frequency-only; shape unverified).")}
          </p>
        ) : (
          <div className="ar-table-wrap">
            <table className="ar-table" data-testid="sensor-audit-table">
              <thead>
                <tr>
                  <th>{pick("测点", "Sensor")}</th>
                  <th>{pick("方向", "DOF")}</th>
                  <th>{pick("方式", "Method")}</th>
                  <th>{pick("对应节点", "FE Node")}</th>
                  <th className="num">{pick("距离", "Distance")}</th>
                  <th>{pick("状态与原因", "Status / Issues")}</th>
                </tr>
              </thead>
              <tbody>
                {cmp.mappedSensors.map((s) => (
                  <tr key={s.name}>
                    <td><strong>{s.name}</strong></td>
                    <td>{s.dof ?? "—"}</td>
                    <td>
                      {s.source === "node-label"
                        ? pick("节点号", "Node label")
                        : s.source === "coord"
                          ? pick("最近坐标", "Nearest coord")
                          : pick("未映射", "Unmapped")}
                    </td>
                    <td>
                      {s.nodeLabel !== null
                        ? `${s.instance ? `${s.instance}:` : ""}${s.nodeLabel}`
                        : "—"}
                    </td>
                    <td className="num">
                      {s.distance !== null ? `${s.distance.toFixed(3)} ${activeRecord.result.units.length || pick("单位未知", "unknown unit")}` : "—"}
                    </td>
                    <td>
                      {s.issues.length === 0 ? (
                        <span className="ar-badge pass">{pick("正常", "OK")}</span>
                      ) : (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                          {s.issues.map((iss) => (
                            <span
                              key={iss}
                              className={`ar-badge ${
                                iss === "unmapped" || iss === "out-of-tolerance" || iss === "missing-direction"
                                  ? "fail"
                                  : "warn"
                              }`}
                            >
                              {issueLabel(iss)}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
