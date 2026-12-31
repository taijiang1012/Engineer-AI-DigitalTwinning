/**
 * Shared unit system definitions matching plugin tools/model_check.py UNITS.
 * Display rules:
 * - Imperial: kips / in (coords in ft)
 * - Metric:   kN / mm (coords in m)
 * - Unknown:  never guess — show raw value and mark "单位未知" / "Unknown units"
 */

export type UnitSystemId =
  | "in-lbf-s (psi)"
  | "m-kg-s (Pa)"
  | "mm-t-s (MPa)"
  | "m-t-s (kPa)"
  | "unknown";

export interface UnitSystemSpec {
  id: Exclude<UnitSystemId, "unknown">;
  family: "imperial" | "metric";
  length: string;
  force: string;
  mass: string;
  gravity: number;
  /** Factor to convert model length unit -> meters. */
  lengthToM: number;
  /** Factor to convert model force unit -> Newtons. */
  forceToN: number;
  /** Factor to convert model mass unit -> kg. */
  massToKg: number;
  /** Preferred display unit for forces (kips for imperial, kN for metric). */
  displayForceUnit: "kips" | "kN";
  /** Factor to convert model force unit -> displayForceUnit. */
  forceToDisplay: number;
  /** Preferred display unit for displacements (in for imperial, mm for metric). */
  displayDeflectionUnit: "in" | "mm";
  /** Factor to convert model length unit -> displayDeflectionUnit. */
  deflectionToDisplay: number;
  /** Preferred display unit for coordinates (ft for imperial, m for metric). */
  displayCoordUnit: "ft" | "m";
  /** Factor to convert model length unit -> displayCoordUnit. */
  coordToDisplay: number;
}

export interface UnitInfo {
  system?: UnitSystemId | string;
  length: string;
  force: string;
  mass: string;
  gravity?: number;
  isUnknown?: boolean;
}

export const UNIT_SYSTEMS: Record<Exclude<UnitSystemId, "unknown">, UnitSystemSpec> = {
  "in-lbf-s (psi)": {
    id: "in-lbf-s (psi)",
    family: "imperial",
    length: "in",
    force: "lbf",
    mass: "lbf·s²/in",
    gravity: 386.089,
    lengthToM: 0.0254,
    forceToN: 4.4482216152605,
    massToKg: 175.126835,
    displayForceUnit: "kips",
    forceToDisplay: 0.001, // lbf -> kips
    displayDeflectionUnit: "in",
    deflectionToDisplay: 1.0,
    displayCoordUnit: "ft",
    coordToDisplay: 1 / 12,
  },
  "m-kg-s (Pa)": {
    id: "m-kg-s (Pa)",
    family: "metric",
    length: "m",
    force: "N",
    mass: "kg",
    gravity: 9.80665,
    lengthToM: 1.0,
    forceToN: 1.0,
    massToKg: 1.0,
    displayForceUnit: "kN",
    forceToDisplay: 0.001, // N -> kN
    displayDeflectionUnit: "mm",
    deflectionToDisplay: 1000.0, // m -> mm
    displayCoordUnit: "m",
    coordToDisplay: 1.0,
  },
  "mm-t-s (MPa)": {
    id: "mm-t-s (MPa)",
    family: "metric",
    length: "mm",
    force: "N",
    mass: "t",
    gravity: 9806.65,
    lengthToM: 0.001,
    forceToN: 1.0,
    massToKg: 1000.0,
    displayForceUnit: "kN",
    forceToDisplay: 0.001, // N -> kN
    displayDeflectionUnit: "mm",
    deflectionToDisplay: 1.0,
    displayCoordUnit: "m",
    coordToDisplay: 0.001, // mm -> m
  },
  "m-t-s (kPa)": {
    id: "m-t-s (kPa)",
    family: "metric",
    length: "m",
    force: "kN",
    mass: "t",
    gravity: 9.80665,
    lengthToM: 1.0,
    forceToN: 1000.0,
    massToKg: 1000.0,
    displayForceUnit: "kN",
    forceToDisplay: 1.0,
    displayDeflectionUnit: "mm",
    deflectionToDisplay: 1000.0,
    displayCoordUnit: "m",
    coordToDisplay: 1.0,
  },
};

const UNIT_ALIAS_MAP: Record<string, Exclude<UnitSystemId, "unknown">> = {
  "in-lbf-s (psi)": "in-lbf-s (psi)",
  "in-lbf-s": "in-lbf-s (psi)",
  "in-lbf-s(psi)": "in-lbf-s (psi)",
  "m-kg-s (pa)": "m-kg-s (Pa)",
  "m-kg-s": "m-kg-s (Pa)",
  "m-kg-s(pa)": "m-kg-s (Pa)",
  "m-n-s": "m-kg-s (Pa)",
  "mm-t-s (mpa)": "mm-t-s (MPa)",
  "mm-t-s": "mm-t-s (MPa)",
  "mm-t-s(mpa)": "mm-t-s (MPa)",
  "m-t-s (kpa)": "m-t-s (kPa)",
  "m-t-s": "m-t-s (kPa)",
  "m-t-s(kpa)": "m-t-s (kPa)",
  "m-kn-s": "m-t-s (kPa)",
};

export const UNKNOWN_UNIT_INFO: UnitInfo = {
  system: "unknown",
  length: "",
  force: "",
  mass: "",
  isUnknown: true,
};

export function resolveUnitSystem(raw: unknown): UnitSystemSpec | null {
  if (raw == null) return null;
  let str = "";
  if (typeof raw === "string") {
    str = raw;
  } else if (typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    str = String(o.system ?? o.name ?? "");
  }
  const key = str.trim().toLowerCase().replace(/_/g, "-").replace(/\s+/g, " ");
  if (!key) return null;
  const id = UNIT_ALIAS_MAP[key];
  return id ? UNIT_SYSTEMS[id] : null;
}

export function unitInfoFromSpec(spec: UnitSystemSpec, gravityOverride?: number): UnitInfo {
  return {
    system: spec.id,
    length: spec.length,
    force: spec.force,
    mass: spec.mass,
    gravity: gravityOverride ?? spec.gravity,
    isUnknown: false,
  };
}

export function getUnitSpec(units?: UnitInfo | null): UnitSystemSpec | null {
  if (!units || units.isUnknown) return null;
  if (units.system) {
    const bySys = resolveUnitSystem(units.system);
    if (bySys) return bySys;
  }
  const len = (units.length || "").trim().toLowerCase();
  const force = (units.force || "").trim().toLowerCase();
  if (len === "in" && force === "lbf") return UNIT_SYSTEMS["in-lbf-s (psi)"];
  if (len === "m" && force === "n") return UNIT_SYSTEMS["m-kg-s (Pa)"];
  if (len === "mm" && force === "n") return UNIT_SYSTEMS["mm-t-s (MPa)"];
  if (len === "m" && force === "kn") return UNIT_SYSTEMS["m-t-s (kPa)"];
  return null;
}

/** Infer unit system from legacy Fairmount-style selfweight_check.json (only g≈386.089). */
export function inferLegacyUnitsFromSelfWeight(swJson: any): UnitSystemSpec | null {
  if (!swJson || typeof swJson !== "object") return null;
  const fromField = resolveUnitSystem(swJson.units ?? swJson.weight_estimate?.units);
  if (fromField) return fromField;
  const gLegacy = swJson.weight_estimate?.g_in_lbf_s;
  if (typeof gLegacy === "number" && Number.isFinite(gLegacy) && Math.abs(gLegacy - 386.089) / 386.089 < 0.01) {
    return UNIT_SYSTEMS["in-lbf-s (psi)"];
  }
  return null;
}

export function isUnitsUnknown(units?: UnitInfo | null): boolean {
  return !units || Boolean(units.isUnknown) || !getUnitSpec(units);
}

/** Default node coordinate matching tolerance equivalent to 1 in (25.4 mm / 0.0254 m). */
export function defaultMatchToleranceForUnits(units?: UnitInfo | null): number {
  const spec = getUnitSpec(units);
  if (!spec) return 1.0;
  return 0.0254 / spec.lengthToM;
}

/** Default sensor coordinate tolerance equivalent to 12 in (304.8 mm / 0.3048 m). */
export function defaultSensorToleranceForUnits(units?: UnitInfo | null): number {
  const spec = getUnitSpec(units);
  if (!spec) return 12.0;
  return (12 * 0.0254) / spec.lengthToM;
}

export function convertLengthBetweenUnits(value: number, from?: UnitInfo | null, to?: UnitInfo | null): number | null {
  const f = getUnitSpec(from);
  const t = getUnitSpec(to);
  if (!f || !t) return null;
  if (f.id === t.id) return value;
  return (value * f.lengthToM) / t.lengthToM;
}

export function convertForceBetweenUnits(value: number, from?: UnitInfo | null, to?: UnitInfo | null): number | null {
  const f = getUnitSpec(from);
  const t = getUnitSpec(to);
  if (!f || !t) return null;
  if (f.id === t.id) return value;
  return (value * f.forceToN) / t.forceToN;
}

export function displayForceUnitLabel(units?: UnitInfo | null, en = false): string {
  const spec = getUnitSpec(units);
  if (!spec) return en ? "unknown unit" : "单位未知";
  return spec.displayForceUnit;
}

export function displayDeflectionUnitLabel(units?: UnitInfo | null, en = false): string {
  const spec = getUnitSpec(units);
  if (!spec) return en ? "unknown unit" : "单位未知";
  return spec.displayDeflectionUnit;
}

export function displayCoordUnitLabel(units?: UnitInfo | null, en = false): string {
  const spec = getUnitSpec(units);
  if (!spec) return en ? "unknown unit" : "单位未知";
  return spec.displayCoordUnit;
}

export function formatForceDisplay(valueInModelUnits: number, units?: UnitInfo | null, digits = 1): string {
  const spec = getUnitSpec(units);
  if (!spec) return valueInModelUnits.toLocaleString(undefined, { maximumFractionDigits: digits });
  return (valueInModelUnits * spec.forceToDisplay).toFixed(digits);
}

export function formatForceWithUnit(valueInModelUnits: number, units?: UnitInfo | null, digits = 1, en = false): string {
  const spec = getUnitSpec(units);
  if (!spec) return `${valueInModelUnits.toFixed(digits)} (${en ? "unknown unit" : "单位未知"})`;
  return `${(valueInModelUnits * spec.forceToDisplay).toFixed(digits)} ${spec.displayForceUnit}`;
}

export function formatDeflectionWithUnit(valueInModelUnits: number, units?: UnitInfo | null, digits?: number, en = false): string {
  const spec = getUnitSpec(units);
  if (!spec) {
    const d = digits ?? 4;
    return `${valueInModelUnits.toFixed(d)} (${en ? "unknown unit" : "单位未知"})`;
  }
  const v = valueInModelUnits * spec.deflectionToDisplay;
  const d = digits ?? (spec.displayDeflectionUnit === "mm" ? 2 : 4);
  return `${v.toFixed(d)} ${spec.displayDeflectionUnit}`;
}

export function formatCoordWithUnit(valueInModelUnits: number, units?: UnitInfo | null, digits = 1, en = false): string {
  const spec = getUnitSpec(units);
  if (!spec) return `${valueInModelUnits.toFixed(digits)}`;
  const v = valueInModelUnits * spec.coordToDisplay;
  return `${v.toFixed(digits)} ${spec.displayCoordUnit}`;
}

export function formatLengthModelUnitLabel(units?: UnitInfo | null, en = false): string {
  const spec = getUnitSpec(units);
  if (!spec) return en ? "unknown unit" : "单位未知";
  return spec.length;
}
