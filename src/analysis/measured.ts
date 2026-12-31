import type { FeaResult, MeshData, ModalMode } from "./types";
import { matchNodesByCoords } from "./mac";

/** Supported explicit length units and conversion factor to meters. */
export type LengthUnit = "in" | "ft" | "mm" | "cm" | "m";

export const LENGTH_UNIT_TO_M: Record<LengthUnit, number> = {
  m: 1,
  cm: 0.01,
  mm: 0.001,
  ft: 0.3048,
  in: 0.0254,
};

export type DofName = "U1" | "U2" | "U3";

export type ErrorComparator = "<" | "<=";
export type MacComparator = ">" | ">=";
export type ModeRole = "required" | "report";

export const FEW_SENSORS = 6;
export const PAIR_MAC_MIN = 0.8;
export const PAIR_MAC_FEW = 0.6;
export const PAIR_PART_MIN = 0.02;
export const PAIR_MAC_BAND = 0.15;
export const CLUSTER_BAND = 0.1;
export const COVER_FACTOR = 1.5;

export interface MeasuredSensorSample {
  name: string;
  value: number;
  x?: number;
  y?: number;
  z?: number;
  dof?: DofName | null;
  nodeLabel?: number;
  instance?: string;
  coordUnit?: LengthUnit;
}

export interface MeasuredModeEntry {
  label: string;
  type?: string;
  description?: string;
  frequencyHz: number;
  freqStdHz?: number;
  nRecords?: number;
  dampingRatio?: number;
  sensors: MeasuredSensorSample[];
}

export type MeasuredSourceFormat = "plugin-json" | "legacy-json" | "csv";

export interface MeasuredDataset {
  sourceFormat: MeasuredSourceFormat;
  fileName?: string;
  coordUnit?: LengthUnit;
  defaultDof?: DofName | null;
  notes?: string;
  modes: MeasuredModeEntry[];
}

export interface SensorMappingEntry {
  name: string;
  nodeLabel?: number;
  instance?: string;
  dof: DofName | null;
  x?: number;
  y?: number;
  z?: number;
  coordUnit?: LengthUnit;
}

export interface SensorMappingConfig {
  fileName?: string;
  assumption?: string;
  coordUnit?: LengthUnit;
  mapping: SensorMappingEntry[];
  deckPairs?: Array<[number, number]>;
}

export type SensorIssue =
  | "unmapped"
  | "out-of-tolerance"
  | "missing-direction"
  | "zero-shape"
  | "few-sensors";

export interface MappedSensor {
  name: string;
  dof: DofName | null;
  source: "node-label" | "coord" | "unmapped";
  nodeIndex: number | null;
  nodeLabel: number | null;
  instance: string | null;
  sensorCoordsModel: [number, number, number] | null;
  feCoordsModel: [number, number, number] | null;
  distance: number | null;
  issues: SensorIssue[];
}

export interface SensorMarker3D {
  name: string;
  position: [number, number, number];
  dof: DofName | null;
  status: "ok" | "warn" | "error";
  nodeLabel: number | null;
  distance: number | null;
}

export interface PairingPinHistoryEntry {
  versionId: string;
  versionLabel: string;
  feMode: number;
  decidedAt: string;
  reason?: string;
  replacedAt: string;
}

export interface PairingPin {
  label: string;
  versionId: string;
  versionLabel: string;
  feMode: number;
  decidedAt: string;
  reason?: string;
  needsReview?: boolean;
  history: PairingPinHistoryEntry[];
}

export interface VerificationPlan {
  errorTolPct: number;
  errorOp: ErrorComparator;
  macMin: number;
  macOp: MacComparator;
  coordTolerance: number;
  modeRoles: Record<string, ModeRole>;
  modeOverrides: Record<string, { errorTolPct?: number; macMin?: number }>;
  savedAt?: string;
}

export const DEFAULT_VERIFICATION_PLAN: VerificationPlan = {
  errorTolPct: 5.0,
  errorOp: "<=",
  macMin: 0.8,
  macOp: ">=",
  coordTolerance: 12,
  modeRoles: {},
  modeOverrides: {},
};

export interface CandidateInfo {
  feMode: number;
  freqHz: number;
  signedErrPct: number;
  absErrPct: number;
  mac: number | null;
  sensorParticipation: number;
  category: ModalMode["category"];
  isLocal: boolean;
}

export type PairStatus =
  | "pass"
  | "fail"
  | "unpaired"
  | "unverified-shape"
  | "invalid-vector";

export interface MeasuredPairResult {
  label: string;
  role: ModeRole;
  measuredType: string | null;
  fMeas: number;
  freqStdHz?: number;
  feMode: number | null;
  fCalc: number | null;
  signedErrPct: number | null;
  absErrPct: number | null;
  mac: number | null;
  tolPct: number;
  macMin: number;
  errorOp: ErrorComparator;
  macOp: MacComparator;
  errPass: boolean | null;
  macPass: boolean | null;
  status: PairStatus;
  shapeVerified: boolean;
  paired: boolean;
  ambiguous: boolean;
  flags: string[];
  candidates: CandidateInfo[];
  cluster: {
    modes: number[];
    fRange: [number, number];
  } | null;
  pinned?: {
    versionId: string;
    versionLabel: string;
    sourceFeMode: number;
    trackedFeMode: number | null;
    trackedMac: number | null;
    needsReview: boolean;
    reason?: string;
    historyCount: number;
  };
  sharedFeMode: boolean;
}

export interface CoverageSummary {
  feMax: number | null;
  measMax: number | null;
  need: number | null;
  factor: number;
  nExported: number;
  ok: boolean | null;
}

export type OverallMeasuredStatus =
  | "no-data"
  | "all-pass"
  | "pass-unverified-shape"
  | "fail"
  | "incomplete";

export interface MeasuredComparisonResult {
  overallStatus: OverallMeasuredStatus;
  coverage: CoverageSummary;
  mappedSensors: MappedSensor[];
  sensorMarkers: SensorMarker3D[];
  validChannelCount: number;
  fewSensors: boolean;
  /** [measuredIdx][feIdx] -> MAC or null if incomparable */
  macMatrix: Array<Array<number | null>>;
  pairs: MeasuredPairResult[];
  requiredLabels: string[];
  missingRequired: string[];
  sensorParticipation: Record<number, number>;
}

/** Parse an explicit length unit string; returns null if unrecognized. */
export function parseLengthUnit(raw: unknown): LengthUnit | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  if (s === "in" || s === "inch" || s === "inches") return "in";
  if (s === "ft" || s === "foot" || s === "feet") return "ft";
  if (s === "mm" || s === "millimeter" || s === "millimeters") return "mm";
  if (s === "cm" || s === "centimeter" || s === "centimeters") return "cm";
  if (s === "m" || s === "meter" || s === "meters") return "m";
  return null;
}

/** Convert a length value from one explicit unit to another. */
export function convertLength(value: number, from: LengthUnit, to: LengthUnit): number {
  if (from === to) return value;
  return (value * LENGTH_UNIT_TO_M[from]) / LENGTH_UNIT_TO_M[to];
}

/** Normalize direction/DOF text into U1/U2/U3; returns null if empty/missing. Throws on unrecognized non-empty value. */
export function parseDof(raw: unknown): DofName | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim().toUpperCase();
  if (!s) return null;
  if (s === "U1" || s === "UX" || s === "X" || s === "1" || s === "LONG" || s === "LONGITUDINAL") return "U1";
  if (s === "U2" || s === "UY" || s === "Y" || s === "2" || s === "TRANS" || s === "LATERAL") return "U2";
  if (s === "U3" || s === "UZ" || s === "Z" || s === "3" || s === "VERT" || s === "VERTICAL") return "U3";
  throw new Error(`Invalid DOF/direction "${raw}". Expected U1/U2/U3 (or X/Y/Z). / 无效方向 "${raw}"，请使用 U1/U2/U3（或 X/Y/Z）。`);
}

function dofIndex(dof: DofName): 0 | 1 | 2 {
  return dof === "U1" ? 0 : dof === "U2" ? 1 : 2;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function parseOptionalNum(raw: unknown, field: string): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n)) {
    throw new Error(`Field "${field}" must be a finite number, got "${String(raw)}". / 字段 "${field}" 必须是有限数值。`);
  }
  return n;
}

function requireCoordUnit(rawUnit: unknown, context: string): LengthUnit {
  const unit = parseLengthUnit(rawUnit);
  if (!unit) {
    throw new Error(
      `Coordinate unit is required for ${context}. Specify coord_unit as one of: in, ft, mm, cm, m. / ${context} 包含坐标，必须显式指定坐标单位 coord_unit（in/ft/mm/cm/m）。`,
    );
  }
  return unit;
}

/**
 * Parse a plugin or legacy website `measured.json` payload.
 * Fails loudly on ambiguous or malformed input — never guesses units or formats.
 */
export function parseMeasuredJson(
  text: string,
  options?: { fileName?: string; overrideCoordUnit?: LengthUnit },
): MeasuredDataset {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (err) {
    throw new Error(`Invalid JSON: ${err instanceof Error ? err.message : String(err)} / JSON 解析失败。`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("measured.json must be a JSON object with a \"modes\" array. / measured.json 必须是包含 modes 数组的 JSON 对象。");
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.modes) || obj.modes.length === 0) {
    throw new Error("measured.json must contain a non-empty \"modes\" array. / measured.json 必须包含非空 modes 数组。");
  }

  const rawUnit =
    options?.overrideCoordUnit ??
    obj.coord_unit ??
    obj.length_unit ??
    (obj.units && typeof obj.units === "object" ? (obj.units as Record<string, unknown>).length : undefined);
  const parsedRootUnit = rawUnit !== undefined && rawUnit !== null && rawUnit !== "" ? parseLengthUnit(rawUnit) : undefined;
  if (rawUnit !== undefined && rawUnit !== null && rawUnit !== "" && !parsedRootUnit) {
    throw new Error(`Unsupported coord_unit "${String(rawUnit)}". Use in, ft, mm, cm, or m. / 不支持的坐标单位 "${String(rawUnit)}"。`);
  }

  const defaultDof = obj.dof !== undefined ? parseDof(obj.dof) : null;
  let hasCoords = false;
  let isPluginShape = false;

  const modes: MeasuredModeEntry[] = obj.modes.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`modes[${idx}] must be an object. / modes[${idx}] 必须是对象。`);
    }
    const m = item as Record<string, unknown>;
    const label = typeof m.label === "string" ? m.label.trim() : "";
    if (!label) {
      throw new Error(`modes[${idx}].label is required. / modes[${idx}] 缺少模态标签 label。`);
    }
    const freqRaw = m.frequency_Hz;
    if (!isFiniteNum(freqRaw) || freqRaw <= 0) {
      throw new Error(`modes[${idx}] (${label}): frequency_Hz must be a positive number. / 频率 frequency_Hz 必须为正数。`);
    }
    const freqStdHz = parseOptionalNum(m.freq_std_Hz, `modes[${idx}].freq_std_Hz`);
    const nRecords = parseOptionalNum(m.n_records, `modes[${idx}].n_records`);
    const dampingRatio = parseOptionalNum(m.damping_ratio, `modes[${idx}].damping_ratio`);

    const sensors: MeasuredSensorSample[] = [];
    if (m.sensors !== undefined && m.sensors !== null) {
      if (!Array.isArray(m.sensors)) {
        throw new Error(`modes[${idx}].sensors must be an array. / sensors 必须是数组。`);
      }
      for (let si = 0; si < m.sensors.length; si++) {
        const s = m.sensors[si];
        if (!s || typeof s !== "object" || Array.isArray(s)) {
          throw new Error(`modes[${idx}].sensors[${si}] must be an object.`);
        }
        const sr = s as Record<string, unknown>;
        const sName = typeof sr.name === "string" ? sr.name.trim() : "";
        if (!sName) {
          throw new Error(`modes[${idx}].sensors[${si}].name is required. / 测点缺少标识 name。`);
        }
        if (!isFiniteNum(sr.value)) {
          throw new Error(`modes[${idx}].sensors[${si}] (${sName}).value must be a finite number. / 测点振型分量 value 必须是有限数值。`);
        }
        const hasX = sr.x !== undefined && sr.x !== null;
        const hasY = sr.y !== undefined && sr.y !== null;
        const hasZ = sr.z !== undefined && sr.z !== null;
        if (hasX || hasY || hasZ) {
          if (!isFiniteNum(sr.x) || !isFiniteNum(sr.y) || !isFiniteNum(sr.z)) {
            throw new Error(`Sensor "${sName}" has partial coordinates; provide x, y, and z together. / 测点 "${sName}" 坐标不完整，请同时提供 x/y/z。`);
          }
          hasCoords = true;
          isPluginShape = true;
        }
        const sDofRaw = sr.dof ?? obj.dof;
        const sDof = sDofRaw !== undefined ? parseDof(sDofRaw) : null;
        const sUnitRaw = sr.coord_unit ?? rawUnit;
        const sUnit = hasX
          ? requireCoordUnit(sUnitRaw, `sensor "${sName}" in modes[${idx}]`)
          : undefined;
        const nodeLabel = sr.node_label !== undefined && sr.node_label !== null
          ? Number(sr.node_label)
          : undefined;
        if (nodeLabel !== undefined && (!Number.isInteger(nodeLabel) || nodeLabel < 1)) {
          throw new Error(`Sensor "${sName}".node_label must be a positive integer. / node_label 必须是正整数。`);
        }
        if (sr.dof !== undefined) isPluginShape = true;

        sensors.push({
          name: sName,
          value: sr.value,
          x: hasX ? (sr.x as number) : undefined,
          y: hasY ? (sr.y as number) : undefined,
          z: hasZ ? (sr.z as number) : undefined,
          dof: sDof,
          nodeLabel,
          instance: typeof sr.instance === "string" ? sr.instance.trim() || undefined : undefined,
          coordUnit: sUnit,
        });
      }
    }

    return {
      label,
      type: typeof m.type === "string" ? m.type.trim() || undefined : undefined,
      description: typeof m.description === "string" ? m.description.trim() || undefined : undefined,
      frequencyHz: freqRaw,
      freqStdHz,
      nRecords,
      dampingRatio,
      sensors,
    };
  });

  if (hasCoords && !parsedRootUnit && modes.some((m) => m.sensors.some((s) => s.x !== undefined && !s.coordUnit))) {
    requireCoordUnit(undefined, "measured.json");
  }

  // Duplicate mode labels check
  const seenLabels = new Set<string>();
  for (const m of modes) {
    if (seenLabels.has(m.label)) {
      throw new Error(`Duplicate measured mode label "${m.label}". / 存在重复的实测模态标签 "${m.label}"。`);
    }
    seenLabels.add(m.label);
  }

  return {
    sourceFormat: isPluginShape ? "plugin-json" : "legacy-json",
    fileName: options?.fileName,
    coordUnit: parsedRootUnit ?? undefined,
    defaultDof,
    notes: typeof obj.notes === "string" ? obj.notes : undefined,
    modes,
  };
}

/** Parse website legacy `sensor_mapping.json`. */
export function parseSensorMappingJson(
  text: string,
  options?: { fileName?: string; overrideCoordUnit?: LengthUnit },
): SensorMappingConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (err) {
    throw new Error(`Invalid sensor_mapping.json: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("sensor_mapping.json must be a JSON object with a \"mapping\" array. / sensor_mapping.json 必须包含 mapping 数组。");
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.mapping) || obj.mapping.length === 0) {
    throw new Error("sensor_mapping.json must contain a non-empty \"mapping\" array. / sensor_mapping.json 的 mapping 数组不能为空。");
  }

  const rawUnit =
    options?.overrideCoordUnit ??
    obj.coord_unit ??
    obj.length_unit ??
    (obj.units && typeof obj.units === "object" ? (obj.units as Record<string, unknown>).length : undefined);
  const rootUnit = rawUnit !== undefined && rawUnit !== null && rawUnit !== "" ? parseLengthUnit(rawUnit) : undefined;
  if (rawUnit !== undefined && rawUnit !== null && rawUnit !== "" && !rootUnit) {
    throw new Error(`Unsupported coord_unit "${String(rawUnit)}" in sensor_mapping.json.`);
  }

  const seen = new Set<string>();
  const mapping: SensorMappingEntry[] = obj.mapping.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`mapping[${idx}] must be an object.`);
    }
    const r = item as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name.trim() : "";
    if (!name) throw new Error(`mapping[${idx}].name is required.`);
    if (seen.has(name)) throw new Error(`Duplicate sensor name "${name}" in sensor_mapping.json.`);
    seen.add(name);

    const hasX = r.x !== undefined && r.x !== null;
    const hasY = r.y !== undefined && r.y !== null;
    const hasZ = r.z !== undefined && r.z !== null;
    if (hasX || hasY || hasZ) {
      if (!isFiniteNum(r.x) || !isFiniteNum(r.y) || !isFiniteNum(r.z)) {
        throw new Error(`mapping[${idx}] (${name}) has partial coordinates.`);
      }
    }
    const coordUnit = hasX
      ? requireCoordUnit(r.coord_unit ?? rawUnit, `sensor_mapping.json entry "${name}"`)
      : undefined;

    const nodeLabel = r.node_label !== undefined && r.node_label !== null ? Number(r.node_label) : undefined;
    if (nodeLabel !== undefined && (!Number.isInteger(nodeLabel) || nodeLabel < 1)) {
      throw new Error(`mapping[${idx}] (${name}).node_label must be a positive integer.`);
    }
    const dof = r.dof !== undefined ? parseDof(r.dof) : null;
    if (nodeLabel === undefined && !hasX) {
      throw new Error(`mapping[${idx}] (${name}) must specify node_label or (x, y, z). / 测点映射需提供 node_label 或坐标 (x,y,z)。`);
    }

    return {
      name,
      nodeLabel,
      instance: typeof r.instance === "string" ? r.instance.trim() || undefined : undefined,
      dof,
      x: hasX ? (r.x as number) : undefined,
      y: hasY ? (r.y as number) : undefined,
      z: hasZ ? (r.z as number) : undefined,
      coordUnit,
    };
  });

  const deckPairs = Array.isArray(obj.deck_pairs)
    ? (obj.deck_pairs.filter(
        (p): p is [number, number] =>
          Array.isArray(p) && p.length === 2 && Number.isInteger(p[0]) && Number.isInteger(p[1]),
      ))
    : undefined;

  return {
    fileName: options?.fileName,
    assumption: typeof obj.assumption === "string" ? obj.assumption : undefined,
    coordUnit: rootUnit ?? undefined,
    mapping,
    deckPairs,
  };
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch === "\"") {
        if (line[i + 1] === "\"") {
          cur += "\"";
          i++;
        } else {
          inQuote = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === "\"") {
      inQuote = true;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

const CSV_ALIASES: Record<string, string> = {
  label: "label",
  mode_label: "label",
  模态标签: "label",
  frequency_hz: "frequency_Hz",
  freq_hz: "frequency_Hz",
  frequency: "frequency_Hz",
  频率: "frequency_Hz",
  "频率(hz)": "frequency_Hz",
  type: "type",
  mode_type: "type",
  模态类型: "type",
  description: "description",
  说明: "description",
  freq_std_hz: "freq_std_Hz",
  std_hz: "freq_std_Hz",
  uncertainty_hz: "freq_std_Hz",
  不确定度: "freq_std_Hz",
  n_records: "n_records",
  damping_ratio: "damping_ratio",
  sensor: "sensor",
  name: "sensor",
  sensor_name: "sensor",
  测点: "sensor",
  测点标识: "sensor",
  node_label: "node_label",
  node: "node_label",
  节点号: "node_label",
  instance: "instance",
  实例: "instance",
  x: "x",
  y: "y",
  z: "z",
  dof: "dof",
  direction: "dof",
  方向: "dof",
  value: "value",
  shape: "value",
  振型分量: "value",
  coord_unit: "coord_unit",
  unit: "coord_unit",
  坐标单位: "coord_unit",
};

/** Parse measured modal CSV with explicit header mapping. */
export function parseMeasuredCsv(
  text: string,
  options?: { fileName?: string; overrideCoordUnit?: LengthUnit },
): MeasuredDataset {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  if (lines.length < 2) {
    throw new Error("CSV must have a header row and at least one data row. / CSV 至少需要表头和一行数据。");
  }
  const rawHeaders = splitCsvLine(lines[0]).map((h) => h.trim());
  const colMap = new Map<string, number>();
  rawHeaders.forEach((h, idx) => {
    const canon = CSV_ALIASES[h.toLowerCase()];
    if (canon) colMap.set(canon, idx);
  });

  if (!colMap.has("label") || !colMap.has("frequency_Hz")) {
    throw new Error(
      `CSV headers must include label and frequency_Hz (found: ${rawHeaders.join(", ")}). / CSV 表头必须包含 label（模态标签）和 frequency_Hz（频率）。`,
    );
  }

  const get = (cells: string[], key: string): string => {
    const idx = colMap.get(key);
    return idx !== undefined ? (cells[idx] ?? "").trim() : "";
  };

  const modeMap = new Map<string, MeasuredModeEntry>();
  let detectedUnit: LengthUnit | undefined = options?.overrideCoordUnit;

  for (let li = 1; li < lines.length; li++) {
    const cells = splitCsvLine(lines[li]);
    const label = get(cells, "label");
    if (!label) {
      throw new Error(`CSV row ${li + 1}: missing label. / CSV 第 ${li + 1} 行缺少模态标签。`);
    }
    const freqNum = Number(get(cells, "frequency_Hz"));
    if (!Number.isFinite(freqNum) || freqNum <= 0) {
      throw new Error(`CSV row ${li + 1} (${label}): frequency_Hz must be positive. / 频率必须为正数。`);
    }

    let entry = modeMap.get(label);
    if (!entry) {
      entry = {
        label,
        type: get(cells, "type") || undefined,
        description: get(cells, "description") || undefined,
        frequencyHz: freqNum,
        freqStdHz: parseOptionalNum(get(cells, "freq_std_Hz"), "freq_std_Hz"),
        nRecords: parseOptionalNum(get(cells, "n_records"), "n_records"),
        dampingRatio: parseOptionalNum(get(cells, "damping_ratio"), "damping_ratio"),
        sensors: [],
      };
      modeMap.set(label, entry);
    }

    const sensorName = get(cells, "sensor");
    const valStr = get(cells, "value");
    if (sensorName || valStr) {
      if (!sensorName) {
        throw new Error(`CSV row ${li + 1} (${label}): sensor name is required when value is given. / 有振型分量时必须填写测点标识。`);
      }
      const val = Number(valStr);
      if (!Number.isFinite(val)) {
        throw new Error(`CSV row ${li + 1} (${label}/${sensorName}): invalid shape value "${valStr}".`);
      }
      const xs = get(cells, "x");
      const ys = get(cells, "y");
      const zs = get(cells, "z");
      const hasCoords = Boolean(xs || ys || zs);
      let x: number | undefined;
      let y: number | undefined;
      let z: number | undefined;
      let coordUnit: LengthUnit | undefined;
      if (hasCoords) {
        x = Number(xs);
        y = Number(ys);
        z = Number(zs);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          throw new Error(`CSV row ${li + 1} (${sensorName}): partial or invalid coordinates.`);
        }
        const rowUnitRaw = get(cells, "coord_unit") || options?.overrideCoordUnit;
        coordUnit = requireCoordUnit(rowUnitRaw, `CSV row ${li + 1} (${sensorName})`);
        detectedUnit = detectedUnit ?? coordUnit;
      }
      const nodeStr = get(cells, "node_label");
      const nodeLabel = nodeStr ? Number(nodeStr) : undefined;
      if (nodeLabel !== undefined && (!Number.isInteger(nodeLabel) || nodeLabel < 1)) {
        throw new Error(`CSV row ${li + 1} (${sensorName}): node_label must be a positive integer.`);
      }
      const dof = parseDof(get(cells, "dof"));
      entry.sensors.push({
        name: sensorName,
        value: val,
        x,
        y,
        z,
        dof,
        nodeLabel,
        instance: get(cells, "instance") || undefined,
        coordUnit,
      });
    }
  }

  return {
    sourceFormat: "csv",
    fileName: options?.fileName,
    coordUnit: detectedUnit,
    modes: Array.from(modeMap.values()),
  };
}

/** Auto-dispatch by extension / JSON vs CSV (still strictly rejects ambiguous schemas). */
export function parseMeasuredFile(
  fileName: string,
  text: string,
  options?: { overrideCoordUnit?: LengthUnit },
): MeasuredDataset {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".csv")) {
    return parseMeasuredCsv(text, { fileName, overrideCoordUnit: options?.overrideCoordUnit });
  }
  if (lower.endsWith(".json")) {
    return parseMeasuredJson(text, { fileName, overrideCoordUnit: options?.overrideCoordUnit });
  }
  throw new Error(`Unsupported file type "${fileName}". Please upload .json or .csv. / 不支持的文件类型 "${fileName}"，请上传 .json 或 .csv。`);
}

function modelLengthUnit(fea: FeaResult): LengthUnit {
  const parsed = parseLengthUnit(fea.units?.length);
  if (!parsed) {
    throw new Error(
      `模型结果缺少有效的长度单位（当前: ${JSON.stringify(fea.units?.length ?? "")}），拒绝默认按 in 换算实测坐标。 / FEA result is missing a valid length unit; refusing to default to 'in'.`,
    );
  }
  return parsed;
}

function findNodeByLabel(mesh: MeshData, nodeLabel: number, instance?: string): number {
  const instNorm = instance?.trim().toUpperCase();
  for (let i = 0; i < mesh.nodeCount; i++) {
    if (mesh.nodeLabels[i] !== nodeLabel) continue;
    if (!instNorm) return i;
    if ((mesh.nodeInstances[i] || "").trim().toUpperCase() === instNorm) return i;
  }
  return -1;
}

function findNearestNode(mesh: MeshData, x: number, y: number, z: number): { index: number; distance: number } {
  let best = -1;
  let bestD2 = Number.POSITIVE_INFINITY;
  for (let i = 0; i < mesh.nodeCount; i++) {
    const dx = mesh.nodeCoords[i * 3] - x;
    const dy = mesh.nodeCoords[i * 3 + 1] - y;
    const dz = mesh.nodeCoords[i * 3 + 2] - z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = i;
    }
  }
  return { index: best, distance: best >= 0 ? Math.sqrt(bestD2) : Number.POSITIVE_INFINITY };
}

/**
 * Map all unique sensors referenced by `dataset` onto `fea.mesh`.
 * Checks tolerance, missing direction, zero shapes, and few-sensor warnings.
 */
export function mapSensorsToMesh(
  dataset: MeasuredDataset,
  fea: FeaResult,
  mapping?: SensorMappingConfig | null,
  coordTolerance?: number,
): MappedSensor[] {
  const targetUnit = modelLengthUnit(fea);
  const tol = coordTolerance ?? convertLength(12, "in", targetUnit);
  const mapByName = new Map<string, SensorMappingEntry>();
  if (mapping) {
    for (const entry of mapping.mapping) mapByName.set(entry.name, entry);
  }

  // Collect unique sensors preserving first-seen order
  const uniqueNames: string[] = [];
  const sampleByName = new Map<string, MeasuredSensorSample>();
  const nonZeroMeasuredByName = new Set<string>();

  for (const mode of dataset.modes) {
    for (const s of mode.sensors) {
      if (!sampleByName.has(s.name)) {
        uniqueNames.push(s.name);
        sampleByName.set(s.name, s);
      }
      if (Math.abs(s.value) > 0) {
        nonZeroMeasuredByName.add(s.name);
      }
    }
  }

  const results: MappedSensor[] = uniqueNames.map((name) => {
    const s = sampleByName.get(name)!;
    const ext = mapByName.get(name);
    const dof = s.dof ?? ext?.dof ?? dataset.defaultDof ?? null;
    const nodeLabelReq = s.nodeLabel ?? ext?.nodeLabel;
    const instanceReq = s.instance ?? ext?.instance;

    const hasCoords = s.x !== undefined && s.y !== undefined && s.z !== undefined;
    const extHasCoords = ext && ext.x !== undefined && ext.y !== undefined && ext.z !== undefined;
    let sensorCoordsModel: [number, number, number] | null = null;
    if (hasCoords) {
      const unit = s.coordUnit ?? dataset.coordUnit;
      if (unit) {
        sensorCoordsModel = [
          convertLength(s.x!, unit, targetUnit),
          convertLength(s.y!, unit, targetUnit),
          convertLength(s.z!, unit, targetUnit),
        ];
      }
    } else if (extHasCoords) {
      const unit = ext!.coordUnit ?? mapping?.coordUnit;
      if (unit) {
        sensorCoordsModel = [
          convertLength(ext!.x!, unit, targetUnit),
          convertLength(ext!.y!, unit, targetUnit),
          convertLength(ext!.z!, unit, targetUnit),
        ];
      }
    }

    let source: MappedSensor["source"] = "unmapped";
    let nodeIndex: number | null = null;
    let nodeLabel: number | null = null;
    let instance: string | null = null;
    let feCoordsModel: [number, number, number] | null = null;
    let distance: number | null = null;
    const issues: SensorIssue[] = [];

    if (nodeLabelReq !== undefined) {
      const idx = findNodeByLabel(fea.mesh, nodeLabelReq, instanceReq);
      if (idx >= 0) {
        source = "node-label";
        nodeIndex = idx;
        nodeLabel = fea.mesh.nodeLabels[idx];
        instance = fea.mesh.nodeInstances[idx] || null;
        feCoordsModel = [
          fea.mesh.nodeCoords[idx * 3],
          fea.mesh.nodeCoords[idx * 3 + 1],
          fea.mesh.nodeCoords[idx * 3 + 2],
        ];
        if (sensorCoordsModel) {
          distance = Math.hypot(
            feCoordsModel[0] - sensorCoordsModel[0],
            feCoordsModel[1] - sensorCoordsModel[1],
            feCoordsModel[2] - sensorCoordsModel[2],
          );
        } else {
          distance = 0;
        }
      } else {
        issues.push("unmapped");
      }
    } else if (sensorCoordsModel) {
      const nearest = findNearestNode(fea.mesh, sensorCoordsModel[0], sensorCoordsModel[1], sensorCoordsModel[2]);
      if (nearest.index >= 0) {
        source = "coord";
        nodeIndex = nearest.index;
        nodeLabel = fea.mesh.nodeLabels[nearest.index];
        instance = fea.mesh.nodeInstances[nearest.index] || null;
        feCoordsModel = [
          fea.mesh.nodeCoords[nearest.index * 3],
          fea.mesh.nodeCoords[nearest.index * 3 + 1],
          fea.mesh.nodeCoords[nearest.index * 3 + 2],
        ];
        distance = nearest.distance;
      } else {
        issues.push("unmapped");
      }
    } else {
      issues.push("unmapped");
    }

    if (distance !== null && distance > tol) {
      issues.push("out-of-tolerance");
    }
    if (!dof) {
      issues.push("missing-direction");
    }
    if (!nonZeroMeasuredByName.has(name)) {
      issues.push("zero-shape");
    } else if (nodeIndex !== null && dof) {
      const dIdx = dofIndex(dof);
      let anyFe = false;
      for (let mi = 0; mi < fea.modeShapes.length; mi++) {
        const phi = fea.modeShapes[mi];
        if (phi && Math.abs(phi[nodeIndex * 3 + dIdx]) > 1e-18) {
          anyFe = true;
          break;
        }
      }
      if (!anyFe) issues.push("zero-shape");
    }

    return {
      name,
      dof,
      source,
      nodeIndex,
      nodeLabel,
      instance,
      sensorCoordsModel,
      feCoordsModel,
      distance,
      issues,
    };
  });

  const validCount = results.filter(
    (s) => s.nodeIndex !== null && s.dof !== null && !s.issues.includes("zero-shape"),
  ).length;
  if (results.length > 0 && validCount < FEW_SENSORS) {
    for (const r of results) {
      if (!r.issues.includes("few-sensors")) r.issues.push("few-sensors");
    }
  }

  return results;
}

/**
 * Compute Hermitian MAC = |phi^H psi|^2 / [(phi^H phi)(psi^H psi)].
 * Returns null if either vector is empty, mismatched, non-finite, or zero norm.
 */
export function computeMeasuredMac(phi: number[], psi: number[]): number | null {
  if (phi.length === 0 || phi.length !== psi.length) return null;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < phi.length; i++) {
    const a = phi[i];
    const b = psi[i];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  const denom = normA * normB;
  if (!Number.isFinite(denom) || denom <= 1e-30) return null;
  const val = (dot * dot) / denom;
  return Math.min(1, Math.max(0, val));
}

/** Infer normalized type label from measured entry. */
export function inferMeasuredType(m: MeasuredModeEntry): string | null {
  const txt = `${m.type ?? ""} ${m.description ?? ""} ${m.label}`.toLowerCase();
  if (txt.includes("tors") || txt.includes("扭")) return "torsion";
  if (txt.includes("vert") || txt.includes("bend") || txt.includes("竖")) return "vertical";
  if (txt.includes("lat") || txt.includes("trans") || txt.includes("sway") || txt.includes("横")) return "lateral";
  if (txt.includes("long") || txt.includes("纵")) return "longitudinal";
  const prefix = m.label.trim().toUpperCase().slice(0, 1);
  if (prefix === "V") return "vertical";
  if (prefix === "T") return "torsion";
  if (prefix === "L") return "lateral";
  return null;
}

function feCategoryToSimpleType(cat: ModalMode["category"]): string {
  switch (cat) {
    case "global-vertical":
      return "vertical";
    case "global-torsion":
      return "torsion";
    case "global-lateral":
      return "lateral";
    case "global-longitudinal":
      return "longitudinal";
    default:
      return "local";
  }
}

export function evaluateErrorPass(absErrPct: number, tolPct: number, op: ErrorComparator): boolean {
  return op === "<" ? absErrPct < tolPct : absErrPct <= tolPct;
}

export function evaluateMacPass(mac: number, macMin: number, op: MacComparator): boolean {
  return op === ">" ? mac > macMin : mac >= macMin;
}

export function computeCoverage(feFreqs: number[], measFreqs: number[], factor = COVER_FACTOR): CoverageSummary {
  const validFe = feFreqs.filter((f) => Number.isFinite(f) && f > 0);
  const validMeas = measFreqs.filter((f) => Number.isFinite(f) && f > 0);
  if (validFe.length === 0 || validMeas.length === 0) {
    return {
      feMax: validFe.length > 0 ? Math.max(...validFe) : null,
      measMax: validMeas.length > 0 ? Math.max(...validMeas) : null,
      need: null,
      factor,
      nExported: validFe.length,
      ok: null,
    };
  }
  const feMax = Math.max(...validFe);
  const measMax = Math.max(...validMeas);
  const need = factor * measMax;
  return {
    feMax,
    measMax,
    need,
    factor,
    nExported: validFe.length,
    ok: feMax >= need,
  };
}

/**
 * Track a pinned FE mode from its original result version to a target result version
 * by computing whole-model MAC across coordinate-matched nodes (never by mode number).
 */
export function trackPinnedMode(
  refResult: FeaResult,
  refFeMode: number,
  targetResult: FeaResult,
  tolerance?: number,
): { mode: number | null; mac: number | null } {
  const refIdx = refResult.modes.findIndex((m) => m.mode === refFeMode);
  if (refIdx < 0) return { mode: null, mac: null };
  const refPhi = refResult.modeShapes[refIdx];
  if (!refPhi) return { mode: null, mac: null };

  const refUnit = parseLengthUnit(refResult.units?.length);
  const targetUnit = parseLengthUnit(targetResult.units?.length);
  const tol = tolerance ?? (refUnit ? convertLength(1.0, "in", refUnit) : 1.0);
  let targetCoords = targetResult.mesh.nodeCoords;
  if (refUnit && targetUnit && refUnit !== targetUnit) {
    const scale = convertLength(1.0, targetUnit, refUnit);
    targetCoords = new Float32Array(targetResult.mesh.nodeCoords.length);
    for (let i = 0; i < targetResult.mesh.nodeCoords.length; i++) {
      targetCoords[i] = targetResult.mesh.nodeCoords[i] * scale;
    }
  }

  const { baseIdx, compIdx } = matchNodesByCoords(
    refResult.mesh.nodeCoords,
    refResult.mesh.nodeCount,
    targetCoords,
    targetResult.mesh.nodeCount,
    tol,
  );
  if (baseIdx.length === 0) return { mode: null, mac: null };

  const n = baseIdx.length;
  let refNorm = 0;
  for (let k = 0; k < n; k++) {
    const o = baseIdx[k] * 3;
    refNorm += refPhi[o] ** 2 + refPhi[o + 1] ** 2 + refPhi[o + 2] ** 2;
  }
  if (refNorm <= 1e-30) return { mode: null, mac: null };

  let bestMode: number | null = null;
  let bestMac = -1;

  for (let j = 0; j < targetResult.modes.length; j++) {
    const tPhi = targetResult.modeShapes[j];
    if (!tPhi) continue;
    let dot = 0;
    let tNorm = 0;
    for (let k = 0; k < n; k++) {
      const ro = baseIdx[k] * 3;
      const to = compIdx[k] * 3;
      dot += refPhi[ro] * tPhi[to] + refPhi[ro + 1] * tPhi[to + 1] + refPhi[ro + 2] * tPhi[to + 2];
      tNorm += tPhi[to] ** 2 + tPhi[to + 1] ** 2 + tPhi[to + 2] ** 2;
    }
    const denom = refNorm * tNorm;
    if (denom <= 1e-30) continue;
    const mc = Math.min(1, (dot * dot) / denom);
    if (mc > bestMac) {
      bestMac = mc;
      bestMode = targetResult.modes[j].mode;
    }
  }
  return { mode: bestMode, mac: bestMac >= 0 ? bestMac : null };
}

/** Update or create a pairing pin while preserving full decision history. */
export function setPairingPin(
  pins: Record<string, PairingPin>,
  label: string,
  versionId: string,
  versionLabel: string,
  feMode: number,
  reason?: string,
  nowIso = new Date().toISOString(),
): Record<string, PairingPin> {
  const existing = pins[label];
  const history = existing
    ? [
        ...existing.history,
        {
          versionId: existing.versionId,
          versionLabel: existing.versionLabel,
          feMode: existing.feMode,
          decidedAt: existing.decidedAt,
          reason: existing.reason,
          replacedAt: nowIso,
        },
      ]
    : [];
  return {
    ...pins,
    [label]: {
      label,
      versionId,
      versionLabel,
      feMode,
      decidedAt: nowIso,
      reason: reason?.trim() || undefined,
      needsReview: false,
      history,
    },
  };
}

export function compareMeasuredToFea(params: {
  dataset: MeasuredDataset | null;
  fea: FeaResult;
  versionId: string;
  mapping?: SensorMappingConfig | null;
  plan?: VerificationPlan;
  pins?: Record<string, PairingPin>;
  pinRefResults?: Record<string, FeaResult>;
}): MeasuredComparisonResult {
  const { dataset, fea, versionId, mapping, pins = {}, pinRefResults = {} } = params;
  const plan = params.plan ?? DEFAULT_VERIFICATION_PLAN;
  const effectiveCoordTol =
    params.plan !== undefined
      ? plan.coordTolerance
      : convertLength(DEFAULT_VERIFICATION_PLAN.coordTolerance, "in", modelLengthUnit(fea));

  if (!dataset || dataset.modes.length === 0) {
    return {
      overallStatus: "no-data",
      coverage: computeCoverage(
        fea.modes.map((m) => m.freqHz),
        [],
      ),
      mappedSensors: [],
      sensorMarkers: [],
      validChannelCount: 0,
      fewSensors: false,
      macMatrix: [],
      pairs: [],
      requiredLabels: [],
      missingRequired: [],
      sensorParticipation: {},
    };
  }

  const mappedSensors = mapSensorsToMesh(dataset, fea, mapping, effectiveCoordTol);
  const sensorByName = new Map<string, MappedSensor>(mappedSensors.map((s) => [s.name, s]));
  const usableSensors = mappedSensors.filter((s) => s.nodeIndex !== null && s.dof !== null);
  const validChannelCount = usableSensors.filter((s) => !s.issues.includes("zero-shape")).length;
  const fewSensors = usableSensors.length > 0 && validChannelCount < FEW_SENSORS;

  const sensorMarkers: SensorMarker3D[] = mappedSensors
    .filter((s) => s.feCoordsModel !== null || s.sensorCoordsModel !== null)
    .map((s) => {
      const pos = s.feCoordsModel ?? s.sensorCoordsModel!;
      const hasError = s.issues.includes("unmapped") || s.issues.includes("missing-direction") || s.issues.includes("out-of-tolerance");
      const hasWarn = s.issues.includes("zero-shape") || s.issues.includes("few-sensors");
      return {
        name: s.name,
        position: pos,
        dof: s.dof,
        status: hasError ? "error" : hasWarn ? "warn" : "ok",
        nodeLabel: s.nodeLabel,
        distance: s.distance,
      };
    });

  // Compute sensor participation for each FE mode
  const sensorParticipation: Record<number, number> = {};
  for (let fi = 0; fi < fea.modes.length; fi++) {
    const m = fea.modes[fi];
    const phi = fea.modeShapes[fi];
    if (!phi || usableSensors.length === 0) {
      sensorParticipation[m.mode] = 0;
      continue;
    }
    let maxMag = 0;
    for (let ni = 0; ni < fea.mesh.nodeCount; ni++) {
      const o = ni * 3;
      const mag = Math.hypot(phi[o], phi[o + 1], phi[o + 2]);
      if (mag > maxMag) maxMag = mag;
    }
    if (maxMag <= 1e-30) {
      sensorParticipation[m.mode] = 0;
      continue;
    }
    let sqSum = 0;
    for (const s of usableSensors) {
      const d = dofIndex(s.dof!);
      const val = phi[s.nodeIndex! * 3 + d];
      sqSum += val * val;
    }
    sensorParticipation[m.mode] = Math.sqrt(sqSum / usableSensors.length) / maxMag;
  }

  const macMatrix: Array<Array<number | null>> = [];
  const usedFeModeCounts = new Map<number, number>();
  const pairs: MeasuredPairResult[] = [];

  for (const mm of dataset.modes) {
    const role: ModeRole = plan.modeRoles[mm.label] ?? "required";
    const ov = plan.modeOverrides[mm.label];
    const tolPct = ov?.errorTolPct ?? plan.errorTolPct;
    const macMin = ov?.macMin ?? plan.macMin;
    const mtype = inferMeasuredType(mm);
    const shapeVerified = mm.sensors.length > 0;

    // Align common usable channels (same mapped sensor & valid direction)
    const common: Array<{ measVal: number; nodeIndex: number; dIdx: 0 | 1 | 2 }> = [];
    for (const s of mm.sensors) {
      const mapped = sensorByName.get(s.name);
      if (!mapped || mapped.nodeIndex === null || !mapped.dof) continue;
      common.push({
        measVal: s.value,
        nodeIndex: mapped.nodeIndex,
        dIdx: dofIndex(mapped.dof),
      });
    }

    const mVec = common.map((c) => c.measVal);
    const row: Array<number | null> = [];
    for (let fi = 0; fi < fea.modes.length; fi++) {
      if (!shapeVerified || common.length === 0) {
        row.push(null);
        continue;
      }
      const phi = fea.modeShapes[fi];
      if (!phi) {
        row.push(null);
        continue;
      }
      const feVec = common.map((c) => phi[c.nodeIndex * 3 + c.dIdx]);
      row.push(computeMeasuredMac(mVec, feVec));
    }
    macMatrix.push(row);

    const flags: string[] = [];
    if (!shapeVerified) flags.push("shape-unverified");
    if (shapeVerified && common.length > 0 && common.length < FEW_SENSORS) flags.push("few-sensors");
    if (shapeVerified && common.length === 0) flags.push("invalid-vector");

    // Check if measured vector itself is zero
    const measNorm2 = mVec.reduce((acc, v) => acc + v * v, 0);
    const invalidMeasuredVector = shapeVerified && (common.length === 0 || measNorm2 <= 1e-30);
    if (invalidMeasuredVector && !flags.includes("invalid-vector")) {
      flags.push("invalid-vector");
    }

    const macLimitForCand = shapeVerified && common.length < FEW_SENSORS ? PAIR_MAC_FEW : PAIR_MAC_MIN;
    const winIndices = fea.modes
      .map((m, i) => ({ m, i }))
      .filter(({ m }) => m.freqHz >= 0.5 * mm.frequencyHz && m.freqHz <= 2.0 * mm.frequencyHz)
      .map(({ i }) => i);

    let candidateIndices: number[] = [];
    if (shapeVerified && !invalidMeasuredVector) {
      candidateIndices = winIndices.filter((fi) => {
        const mc = row[fi];
        if (mc === null || mc < macLimitForCand) return false;
        const part = sensorParticipation[fea.modes[fi].mode] ?? 0;
        if (part < PAIR_PART_MIN) return false;
        if (mtype) {
          const ft = feCategoryToSimpleType(fea.modes[fi].category);
          if (ft !== mtype && ft === "local") return false;
        }
        return true;
      });
      if (candidateIndices.length > 0) {
        if (common.length < FEW_SENSORS) {
          const strong = candidateIndices.filter((fi) => (row[fi] ?? 0) >= PAIR_MAC_MIN);
          if (strong.length > 0) candidateIndices = strong;
        }
        const bestMac = Math.max(...candidateIndices.map((fi) => row[fi] ?? 0));
        candidateIndices = candidateIndices.filter((fi) => (row[fi] ?? 0) >= bestMac - PAIR_MAC_BAND);
      }
    }

    // Sort candidates by frequency proximity
    candidateIndices.sort(
      (a, b) =>
        Math.abs(Math.log(fea.modes[a].freqHz / mm.frequencyHz)) -
        Math.abs(Math.log(fea.modes[b].freqHz / mm.frequencyHz)),
    );

    const buildCand = (fi: number): CandidateInfo => {
      const m = fea.modes[fi];
      const signed = ((m.freqHz - mm.frequencyHz) / mm.frequencyHz) * 100;
      return {
        feMode: m.mode,
        freqHz: m.freqHz,
        signedErrPct: signed,
        absErrPct: Math.abs(signed),
        mac: row[fi],
        sensorParticipation: sensorParticipation[m.mode] ?? 0,
        category: m.category,
        isLocal: m.isLocal,
      };
    };

    let chosenIdx: number | null = candidateIndices.length > 0 ? candidateIndices[0] : null;
    let paired = chosenIdx !== null;
    let pinnedInfo: MeasuredPairResult["pinned"] | undefined;

    const pin = pins[mm.label];
    if (pin) {
      if (pin.versionId === versionId) {
        const pi = fea.modes.findIndex((m) => m.mode === pin.feMode);
        if (pi >= 0) {
          chosenIdx = pi;
          paired = true;
          pinnedInfo = {
            versionId: pin.versionId,
            versionLabel: pin.versionLabel,
            sourceFeMode: pin.feMode,
            trackedFeMode: pin.feMode,
            trackedMac: 1,
            needsReview: Boolean(pin.needsReview),
            reason: pin.reason,
            historyCount: pin.history.length,
          };
          flags.push("pinned");
          if (pin.needsReview) flags.push("pin-needs-review");
        }
      } else {
        const refFea = pinRefResults[pin.versionId];
        if (refFea) {
          const tracked = trackPinnedMode(refFea, pin.feMode, fea, effectiveCoordTol);
          const pi = tracked.mode !== null ? fea.modes.findIndex((m) => m.mode === tracked.mode) : -1;
          if (pi >= 0) {
            chosenIdx = pi;
            paired = true;
          }
          pinnedInfo = {
            versionId: pin.versionId,
            versionLabel: pin.versionLabel,
            sourceFeMode: pin.feMode,
            trackedFeMode: tracked.mode,
            trackedMac: tracked.mac,
            needsReview: true,
            reason: pin.reason,
            historyCount: pin.history.length,
          };
          flags.push("pinned", "pin-needs-review");
        } else {
          pinnedInfo = {
            versionId: pin.versionId,
            versionLabel: pin.versionLabel,
            sourceFeMode: pin.feMode,
            trackedFeMode: null,
            trackedMac: null,
            needsReview: true,
            reason: pin.reason,
            historyCount: pin.history.length,
          };
          flags.push("pin-needs-review");
        }
      }
    }

    // Frequency-only fallback (never claims shape verified)
    if (!shapeVerified && chosenIdx === null && winIndices.length > 0) {
      const sameType = mtype
        ? winIndices.filter((fi) => feCategoryToSimpleType(fea.modes[fi].category) === mtype)
        : winIndices;
      const pool = sameType.length > 0 ? sameType : winIndices;
      pool.sort(
        (a, b) =>
          Math.abs(Math.log(fea.modes[a].freqHz / mm.frequencyHz)) -
          Math.abs(Math.log(fea.modes[b].freqHz / mm.frequencyHz)),
      );
      chosenIdx = pool[0] ?? null;
      paired = chosenIdx !== null;
    }

    // Detect close-frequency cluster & ambiguity
    let cluster: MeasuredPairResult["cluster"] = null;
    let ambiguous = false;
    if (chosenIdx !== null && !pinnedInfo && candidateIndices.length > 1) {
      const fChosen = fea.modes[chosenIdx].freqHz;
      const near = candidateIndices.filter((fi) => Math.abs(fea.modes[fi].freqHz / fChosen - 1) <= CLUSTER_BAND);
      if (near.length > 1) {
        const freqs = near.map((fi) => fea.modes[fi].freqHz);
        cluster = {
          modes: near.map((fi) => fea.modes[fi].mode).sort((a, b) => a - b),
          fRange: [Math.min(...freqs), Math.max(...freqs)],
        };
        ambiguous = true;
        flags.push("cluster");
      }
      const runnerErr = Math.abs(((fea.modes[candidateIndices[1]].freqHz - mm.frequencyHz) / mm.frequencyHz) * 100);
      const chosenErr = Math.abs(((fChosen - mm.frequencyHz) / mm.frequencyHz) * 100);
      if (Math.abs(runnerErr - chosenErr) <= 5.0 || common.length < FEW_SENSORS) {
        ambiguous = true;
        if (!flags.includes("ambiguous")) flags.push("ambiguous");
      }
    }

    if (chosenIdx !== null) {
      const fm = fea.modes[chosenIdx];
      usedFeModeCounts.set(fm.mode, (usedFeModeCounts.get(fm.mode) ?? 0) + 1);
      if (fm.isLocal || (sensorParticipation[fm.mode] ?? 0) < 0.05) {
        flags.push("local-mode");
      }
    }

    const chosenMode = chosenIdx !== null ? fea.modes[chosenIdx] : null;
    const fCalc = chosenMode ? chosenMode.freqHz : null;
    const signedErrPct = fCalc !== null ? ((fCalc - mm.frequencyHz) / mm.frequencyHz) * 100 : null;
    const absErrPct = signedErrPct !== null ? Math.abs(signedErrPct) : null;
    const macVal = chosenIdx !== null ? row[chosenIdx] : null;

    // Evaluation uses UNROUNDED values strictly
    const errPass = absErrPct !== null ? evaluateErrorPass(absErrPct, tolPct, plan.errorOp) : null;
    const macPass = macVal !== null ? evaluateMacPass(macVal, macMin, plan.macOp) : null;

    let status: PairStatus;
    if (!shapeVerified) {
      status = "unverified-shape";
    } else if (invalidMeasuredVector) {
      status = "invalid-vector";
    } else if (!paired || chosenMode === null) {
      status = "unpaired";
    } else if (macVal === null) {
      status = "invalid-vector";
    } else if (errPass && macPass) {
      status = "pass";
    } else {
      status = "fail";
    }

    const topCandidates = candidateIndices.slice(0, 6).map(buildCand);
    pairs.push({
      label: mm.label,
      role,
      measuredType: mtype,
      fMeas: mm.frequencyHz,
      freqStdHz: mm.freqStdHz,
      feMode: chosenMode?.mode ?? null,
      fCalc,
      signedErrPct,
      absErrPct,
      mac: macVal,
      tolPct,
      macMin,
      errorOp: plan.errorOp,
      macOp: plan.macOp,
      errPass,
      macPass,
      status,
      shapeVerified,
      paired,
      ambiguous,
      flags,
      candidates: topCandidates,
      cluster,
      pinned: pinnedInfo,
      sharedFeMode: false,
    });
  }

  for (const p of pairs) {
    if (p.feMode !== null && (usedFeModeCounts.get(p.feMode) ?? 0) > 1) {
      p.sharedFeMode = true;
      if (!p.flags.includes("shared-fe-mode")) p.flags.push("shared-fe-mode");
    }
  }

  const requiredLabels = pairs.filter((p) => p.role === "required").map((p) => p.label);
  const missingRequired = pairs
    .filter((p) => p.role === "required" && (!p.paired || p.status === "unpaired" || p.status === "invalid-vector"))
    .map((p) => p.label);

  const reqPairs = pairs.filter((p) => p.role === "required");
  let overallStatus: OverallMeasuredStatus;
  if (reqPairs.length === 0) {
    overallStatus = "incomplete";
  } else if (missingRequired.length > 0) {
    overallStatus = "incomplete";
  } else if (reqPairs.some((p) => p.status === "fail")) {
    overallStatus = "fail";
  } else if (reqPairs.some((p) => p.status === "unverified-shape")) {
    overallStatus = reqPairs.every((p) => p.errPass === true) ? "pass-unverified-shape" : "fail";
  } else if (reqPairs.every((p) => p.status === "pass")) {
    overallStatus = "all-pass";
  } else {
    overallStatus = "incomplete";
  }

  return {
    overallStatus,
    coverage: computeCoverage(
      fea.modes.map((m) => m.freqHz),
      dataset.modes.map((m) => m.frequencyHz),
    ),
    mappedSensors,
    sensorMarkers,
    validChannelCount,
    fewSensors,
    macMatrix,
    pairs,
    requiredLabels,
    missingRequired,
    sensorParticipation,
  };
}

/** Generate a blank bilingual JSON template (plugin format) for user download. */
export function makeMeasuredTemplateJson(locale: "zh" | "en"): string {
  const sample = {
    dof: "U3",
    coord_unit: "in",
    notes:
      locale === "zh"
        ? "实测模态模板（插件格式）。coord_unit 必须显式指定（in/ft/mm/cm/m）。请替换为真实实测数据后再导入。"
        : "Measured modal template (plugin format). coord_unit must be explicit (in/ft/mm/cm/m). Replace placeholders with field data before importing.",
    modes: [
      {
        label: "V1",
        type: "vertical",
        description: locale === "zh" ? "一阶竖弯（请替换为实测说明）" : "1st vertical bending (replace)",
        frequency_Hz: 0,
        freq_std_Hz: 0,
        n_records: 1,
        sensors: [
          { name: "S1", x: 0, y: 0, z: 0, dof: "U3", value: 0 },
        ],
      },
    ],
  };
  return JSON.stringify(sample, null, 2);
}

/** Generate a blank bilingual CSV template for user download. */
export function makeMeasuredTemplateCsv(locale: "zh" | "en"): string {
  if (locale === "zh") {
    return [
      "# 实测模态 CSV 模板：coord_unit 必须显式指定（in/ft/mm/cm/m）。若仅比频率可留空 sensor/value。",
      "模态标签,模态类型,频率,不确定度,测点标识,节点号,x,y,z,方向,振型分量,坐标单位",
      "V1,vertical,,,S1,,0,0,0,U3,,in",
    ].join("\n");
  }
  return [
    "# Measured modal CSV template: coord_unit must be explicit (in/ft/mm/cm/m). Leave sensor/value empty for frequency-only.",
    "label,type,frequency_Hz,freq_std_Hz,sensor,node_label,x,y,z,dof,value,coord_unit",
    "V1,vertical,,,S1,,0,0,0,U3,,in",
  ].join("\n");
}

/** Generate a blank legacy sensor_mapping.json template for user download. */
export function makeSensorMappingTemplateJson(locale: "zh" | "en"): string {
  const sample = {
    coord_unit: "in",
    assumption:
      locale === "zh"
        ? "旧版网站 sensor_mapping.json 模板。请填写测点对应的 node_label（或 x/y/z 坐标）及方向 dof（U1/U2/U3）。"
        : "Legacy sensor_mapping.json template. Fill node_label (or x/y/z coordinates) and dof (U1/U2/U3) for each sensor.",
    mapping: [
      { name: "E1V", node_label: 1, dof: "U3", instance: "" },
    ],
    deck_pairs: [],
  };
  return JSON.stringify(sample, null, 2);
}
