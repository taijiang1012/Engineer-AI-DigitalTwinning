import type { FeaResult, ModalMode } from "./types";
import { getUnitSpec, isUnitsUnknown } from "./units";

export type BridgeSpanUnit = "m" | "ft" | "in" | "mm";
export type BridgeType = "" | "girder" | "box-girder" | "truss" | "arch" | "cable-stayed" | "suspension" | "other";
export type BridgeUse = "" | "highway" | "pedestrian" | "highway-pedestrian" | "railway" | "other";
export type BridgeMaterial = "" | "prestressed-concrete" | "reinforced-concrete" | "steel" | "composite" | "timber" | "other";
export type SupportCondition = "" | "simply-supported" | "continuous" | "cantilever" | "fixed" | "other";
export type DeflectionInputUnit = "mm" | "in" | "m";

export type ReferenceEntryId =
  | "cantieni-1983"
  | "euler-bernoulli-ss"
  | "en1990-a2432"
  | "setra-2006"
  | "aashto-l800";

export type ApplicabilityStatus = "applicable" | "out_of_range" | "insufficient_info";
export type VerificationStatus = "verified" | "unverified";
export type ModePickSource = "user" | "suggested" | "none";

export interface ReferenceInput {
  spanValue: string;
  spanUnit: BridgeSpanUnit;
  spanConfirmedFromModel?: boolean;
  bridgeType: BridgeType;
  bridgeUse: BridgeUse;
  material: BridgeMaterial;
  support: SupportCondition;
  /** Bending stiffness EI in N·m² (optional, required for Euler-Bernoulli). */
  eiValue: string;
  /** Source description for EI (required when eiValue is used). */
  eiSource: string;
  /** Mass per unit length m in kg/m (optional, required for Euler-Bernoulli). */
  massPerLengthValue: string;
  /** Source description for m (required when massPerLengthValue is used). */
  massPerLengthSource: string;
  /** User-pinned mode number for primary vertical bending mode (empty = auto suggest). */
  pinnedVerticalMode: string;
  /** User-pinned mode number for primary lateral/horizontal mode (empty = auto suggest). */
  pinnedLateralMode: string;
  /** Optional vehicular live-load max vertical deflection (NEVER self-weight!). */
  liveLoadDeflectionValue: string;
  liveLoadDeflectionUnit: DeflectionInputUnit;
  liveLoadDeflectionSource: string;
}

export const EMPTY_REFERENCE_INPUT: ReferenceInput = {
  spanValue: "",
  spanUnit: "m",
  spanConfirmedFromModel: false,
  bridgeType: "",
  bridgeUse: "",
  material: "",
  support: "",
  eiValue: "",
  eiSource: "",
  massPerLengthValue: "",
  massPerLengthSource: "",
  pinnedVerticalMode: "",
  pinnedLateralMode: "",
  liveLoadDeflectionValue: "",
  liveLoadDeflectionUnit: "mm",
  liveLoadDeflectionSource: "",
};

export interface ReferenceCatalogEntry {
  id: ReferenceEntryId;
  titleZh: string;
  titleEn: string;
  formula: string;
  citationZh: string;
  citationEn: string;
  verificationStatus: VerificationStatus;
  sourceRef: string;
  sourceUrl?: string;
  unitsNoteZh: string;
  unitsNoteEn: string;
  scopeZh: string;
  scopeEn: string;
}

export const REFERENCE_CATALOG: readonly ReferenceCatalogEntry[] = [
  {
    id: "cantieni-1983",
    titleZh: "公路梁桥一阶竖向频率经验式（Cantieni 1983）",
    titleEn: "Highway bridge 1st vertical frequency (Cantieni 1983)",
    formula: "f = 95.4 · L^(-0.933)",
    citationZh: "Reto Cantieni (1983)，EMPA Report No. 211（瑞士联邦材料测试与研究所）",
    citationEn: "Reto Cantieni (1983), EMPA Report No. 211 (Swiss Federal Lab for Materials Testing)",
    verificationStatus: "verified",
    sourceRef: "EMPA Report No. 211 (1983); coefficients and range checked in later literature citing it, original report not consulted / 系数与范围按引用文献核对，未查到原报告",
    sourceUrl: "https://cdn.intechopen.com/pdfs/12116/InTech-Vehicle_bridge_dynamic_interaction_using_finite_element_modelling.pdf",
    unitsNoteZh: "L：主跨跨径（m）；f：一阶竖弯频率（Hz）",
    unitsNoteEn: "L: main span length (m); f: 1st vertical bending frequency (Hz)",
    scopeZh: "公路梁桥，10 m ≤ L ≤ 110 m（样本为 224 座混凝土桥，其中 205 座为预应力混凝土；钢桥/组合桥仅供参考）。",
    scopeEn: "Highway girder bridges, 10 m ≤ L ≤ 110 m (dataset of 224 concrete bridges, 205 prestressed; steel/composite for rough reference only).",
  },
  {
    id: "euler-bernoulli-ss",
    titleZh: "均匀简支梁解析解（Euler-Bernoulli）",
    titleEn: "Uniform simply-supported beam analytical solution (Euler-Bernoulli)",
    formula: "f₁ = π / (2 · L²) · √(EI / m)",
    citationZh: "结构动力学标准解析解（如 Chopra《Dynamics of Structures》/ Clough & Penzien）",
    citationEn: "Standard structural dynamics solution (e.g., Chopra / Clough & Penzien)",
    verificationStatus: "verified",
    sourceRef: "Chopra, Dynamics of Structures, Ch. 17 (uniform beam free vibration)",
    unitsNoteZh: "L：跨径（m）；EI：抗弯刚度（N·m²）；m：单位长度质量（kg/m）；f₁：Hz",
    unitsNoteEn: "L: span (m); EI: flexural rigidity (N·m²); m: mass per unit length (kg/m); f₁: Hz",
    scopeZh: "等截面、均匀质量、忽略剪切变形与转动惯量的理想简支梁；需用户输入 EI、m 并注明来源。",
    scopeEn: "Prismatic, uniform-mass, ideal simply-supported beam neglecting shear & rotary inertia; requires user EI, m and sources.",
  },
  {
    id: "en1990-a2432",
    titleZh: "人行桥舒适度频率触发阈值（EN 1990 A2.4.3.2）",
    titleEn: "Pedestrian comfort frequency thresholds (EN 1990 A2.4.3.2)",
    formula: "竖向 f > 5.0 Hz；水平/扭转 f > 2.5 Hz",
    citationZh: "EN 1990:2002+A1:2005 Annex A2，条款 A2.4.3.2",
    citationEn: "EN 1990:2002+A1:2005 Annex A2, Clause A2.4.3.2",
    verificationStatus: "verified",
    sourceRef: "EN 1990:2002+A1:2005, Annex A2, §A2.4.3.2 (Comfort criteria for footbridges)",
    unitsNoteZh: "固有频率 f（Hz）；低于或等于阈值时需做动力加速度验算（竖向 ≤ 0.7 m/s²，水平常规 ≤ 0.2 m/s²）",
    unitsNoteEn: "Natural frequency f (Hz); at/below threshold requires dynamic acceleration check (vertical ≤ 0.7 m/s², horizontal normal ≤ 0.2 m/s²).",
    scopeZh: "仅适用于人行桥或含人行交通的桥梁。",
    scopeEn: "Applicable only to footbridges or bridges carrying pedestrian traffic.",
  },
  {
    id: "setra-2006",
    titleZh: "人行桥竖向共振风险频段（Sétra 2006）",
    titleEn: "Footbridge vertical resonance risk bands (Sétra 2006)",
    formula: "最大风险 1.7–2.1 Hz；中等 1.0–1.7 / 2.1–2.6 Hz；低 2.6–5.0 Hz；可忽略 <1.0 或 >5.0 Hz",
    citationZh: "Sétra (2006)，Technical Guide: Assessment of vibrational behaviour of footbridges under pedestrian loading",
    citationEn: "Sétra (2006), Technical Guide: Assessment of vibrational behaviour of footbridges under pedestrian loading",
    verificationStatus: "verified",
    sourceRef: "Sétra Technical Guide (Oct 2006), Section 2.3, Table 2.3 (vertical frequency ranges)",
    unitsNoteZh: "一阶竖弯频率 f（Hz）",
    unitsNoteEn: "First vertical bending frequency f (Hz)",
    scopeZh: "仅适用于人行桥或含人行交通的桥梁（给出共振风险等级，不替代动力响应计算）。",
    scopeEn: "Applicable only to footbridges or bridges with pedestrian traffic (risk band only; does not replace dynamic analysis).",
  },
  {
    id: "aashto-l800",
    titleZh: "汽车活载挠度可选限值（AASHTO LRFD L/800）",
    titleEn: "Optional vehicular live-load deflection limit (AASHTO LRFD L/800)",
    formula: "Δ_LL ≤ L / 800（含人行交通可取 L / 1000）",
    citationZh: "AASHTO LRFD Bridge Design Specifications，条款 2.5.2.6.2（荷载见 3.6.1.3.2）",
    citationEn: "AASHTO LRFD Bridge Design Specifications, Article 2.5.2.6.2 (loading per 3.6.1.3.2)",
    verificationStatus: "verified",
    sourceRef: "AASHTO LRFD Bridge Design Specifications, §2.5.2.6.2 & §3.6.1.3.2",
    unitsNoteZh: "L 与 Δ_LL 统一换算为 mm；Δ_LL 仅限活载挠度（含冲击系数 IM）",
    unitsNoteEn: "L and Δ_LL converted to mm; Δ_LL must be live-load deflection only (including dynamic load allowance IM).",
    scopeZh: "仅适用于公路汽车活载挠度校核；规范中为可选条款。自重（恒载）挠度不能与此限值比较。",
    scopeEn: "Vehicular live-load deflection only (optional criterion). Self-weight (dead-load) deflection CANNOT be compared against L/800.",
  },
] as const;

export const SPAN_UNIT_TO_M: Record<BridgeSpanUnit, number> = {
  m: 1,
  ft: 0.3048,
  in: 0.0254,
  mm: 0.001,
};

export const DEFLECTION_UNIT_TO_MM: Record<DeflectionInputUnit, number> = {
  mm: 1,
  in: 25.4,
  m: 1000,
};

export function spanToMeters(value: number, unit: BridgeSpanUnit): number {
  return value * SPAN_UNIT_TO_M[unit];
}

export function deflectionToMm(value: number, unit: DeflectionInputUnit): number {
  return value * DEFLECTION_UNIT_TO_MM[unit];
}

export function parsePositiveNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

export function parsePositiveInt(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

/** Pure formula: Cantieni (1983) f = 95.4 * L^-0.933, L in meters, returns Hz. */
export function calcCantieni1983(spanMeters: number): number {
  return 95.4 * Math.pow(spanMeters, -0.933);
}

/** Pure formula: Euler-Bernoulli simply-supported beam f1 = pi/(2*L^2) * sqrt(EI/m). */
export function calcEulerBernoulliSS(spanMeters: number, eiNm2: number, massKgPerM: number): number {
  return (Math.PI / (2 * spanMeters * spanMeters)) * Math.sqrt(eiNm2 / massKgPerM);
}

/** Pure formula: AASHTO LRFD optional vehicular live-load deflection limit L/800 (or L/1000 with pedestrians). */
export function calcAashtoDeflectionLimitMm(spanMeters: number, hasPedestrian: boolean): { limitMm: number; divisor: number } {
  const divisor = hasPedestrian ? 1000 : 800;
  return { limitMm: (spanMeters * 1000) / divisor, divisor };
}

export interface SetraBandResult {
  level: 1 | 2 | 3 | 4;
  labelZh: string;
  labelEn: string;
  rangeText: string;
}

export function classifySetraVerticalBand(freqHz: number): SetraBandResult {
  if (freqHz >= 1.7 && freqHz <= 2.1) {
    return { level: 1, labelZh: "范围 1：最大共振风险", labelEn: "Range 1: Maximum resonance risk", rangeText: "1.7–2.1 Hz" };
  }
  if ((freqHz >= 1.0 && freqHz < 1.7) || (freqHz > 2.1 && freqHz <= 2.6)) {
    return { level: 2, labelZh: "范围 2：中等共振风险", labelEn: "Range 2: Medium resonance risk", rangeText: "1.0–1.7 / 2.1–2.6 Hz" };
  }
  if (freqHz > 2.6 && freqHz <= 5.0) {
    return { level: 3, labelZh: "范围 3：低共振风险", labelEn: "Range 3: Low resonance risk", rangeText: "2.6–5.0 Hz" };
  }
  return { level: 4, labelZh: "范围 4：共振风险可忽略", labelEn: "Range 4: Negligible resonance risk", rangeText: "<1.0 或 >5.0 Hz" };
}

export interface ModelHints {
  suggestedSpanValue: number | null;
  suggestedSpanUnit: BridgeSpanUnit | null;
  suggestedSpanMeters: number | null;
  suggestedVerticalMode: ModalMode | null;
  suggestedLateralMode: ModalMode | null;
  hasSelfWeightOnly: boolean;
  unitsKnown: boolean;
}

/** Below this effective-mass share in the direction no mode is suggested; the engineer picks one. */
const MIN_SUGGEST_RATIO = 0.05;

export function extractModelHints(result?: FeaResult | null): ModelHints {
  if (!result) {
    return {
      suggestedSpanValue: null,
      suggestedSpanUnit: null,
      suggestedSpanMeters: null,
      suggestedVerticalMode: null,
      suggestedLateralMode: null,
      hasSelfWeightOnly: false,
      unitsKnown: false,
    };
  }

  const spec = getUnitSpec(result.units);
  const unitsKnown = !isUnitsUnknown(result.units) && spec !== null;

  let suggestedSpanValue: number | null = null;
  let suggestedSpanUnit: BridgeSpanUnit | null = null;
  let suggestedSpanMeters: number | null = null;

  const sizeX = result.mesh?.bounds?.size?.[0];
  if (unitsKnown && spec && typeof sizeX === "number" && Number.isFinite(sizeX) && sizeX > 0) {
    const m = sizeX * spec.lengthToM;
    suggestedSpanMeters = m;
    if (spec.length === "in" || spec.length === "ft" || spec.length === "mm" || spec.length === "m") {
      suggestedSpanValue = Number(sizeX.toFixed(3));
      suggestedSpanUnit = spec.length as BridgeSpanUnit;
    } else {
      suggestedSpanValue = Number(m.toFixed(3));
      suggestedSpanUnit = "m";
    }
  }

  const nonLocal = result.modes.filter((m) => !m.isLocal);
  const vertCandidates = nonLocal.filter((m) => m.category === "global-vertical");
  const suggestedVerticalMode =
    vertCandidates.length > 0
      ? vertCandidates[0]
      : [...nonLocal].filter((m) => m.emRatioZ >= MIN_SUGGEST_RATIO).sort((a, b) => b.emRatioZ - a.emRatioZ)[0] ?? null;

  const latCandidates = nonLocal.filter((m) => m.category === "global-lateral");
  const suggestedLateralMode =
    latCandidates.length > 0
      ? latCandidates[0]
      : [...nonLocal].filter((m) => m.emRatioY >= MIN_SUGGEST_RATIO).sort((a, b) => b.emRatioY - a.emRatioY)[0] ?? null;

  return {
    suggestedSpanValue,
    suggestedSpanUnit,
    suggestedSpanMeters,
    suggestedVerticalMode,
    suggestedLateralMode,
    hasSelfWeightOnly: Boolean(result.selfWeight),
    unitsKnown,
  };
}

export interface ReferenceEvalRow {
  entry: ReferenceCatalogEntry;
  referenceValue: number | null;
  referenceUnit: string;
  referenceDisplayZh: string;
  referenceDisplayEn: string;
  modelMode: number | null;
  modelModeSource: ModePickSource;
  modelValue: number | null;
  modelUnit: string;
  modelDisplayZh: string;
  modelDisplayEn: string;
  /** modelValue / referenceValue when both are positive finite scalars. */
  ratio: number | null;
  applicability: ApplicabilityStatus;
  /** Explicitly true when the check does not apply (e.g., L/800 with only self-weight results). */
  notApplicable: boolean;
  reasonZh: string;
  reasonEn: string;
}

export interface ReferenceEvaluation {
  spanMeters: number | null;
  verticalMode: ModalMode | null;
  verticalModeSource: ModePickSource;
  lateralMode: ModalMode | null;
  lateralModeSource: ModePickSource;
  rows: ReferenceEvalRow[];
}

function pickMode(
  result: FeaResult | null | undefined,
  pinnedRaw: string,
  suggested: ModalMode | null,
): { mode: ModalMode | null; source: ModePickSource } {
  if (!result || result.modes.length === 0) return { mode: null, source: "none" };
  const pinnedNum = parsePositiveInt(pinnedRaw);
  if (pinnedNum !== null) {
    const found = result.modes.find((m) => m.mode === pinnedNum);
    if (found) return { mode: found, source: "user" };
    return { mode: null, source: "none" };
  }
  if (suggested) return { mode: suggested, source: "suggested" };
  return { mode: null, source: "none" };
}

function fmtHz(val: number): string {
  return `${val.toFixed(4)} Hz`;
}

export function evaluateReferences(
  input: ReferenceInput,
  result?: FeaResult | null,
): ReferenceEvaluation {
  const hints = extractModelHints(result);
  const spanNum = parsePositiveNumber(input.spanValue);
  const spanMeters = spanNum !== null ? spanToMeters(spanNum, input.spanUnit) : null;

  const vertPick = pickMode(result, input.pinnedVerticalMode, hints.suggestedVerticalMode);
  const latPick = pickMode(result, input.pinnedLateralMode, hints.suggestedLateralMode);

  const vertFreq = vertPick.mode?.freqHz ?? null;
  const latFreq = latPick.mode?.freqHz ?? null;

  const vertModelDisplay = (en: boolean) => {
    if (!vertPick.mode) {
      return result ? (en ? "No mode selected" : "未选定模态") : en ? "No result loaded" : "未加载计算结果";
    }
    const tag =
      vertPick.source === "user"
        ? en
          ? "user"
          : "用户指定"
        : en
          ? "suggested, pending confirm"
          : "建议，待确认";
    return `M${vertPick.mode.mode}: ${fmtHz(vertPick.mode.freqHz)} (${tag})`;
  };

  const latModelDisplay = (en: boolean) => {
    if (!latPick.mode) {
      return result ? (en ? "No mode selected" : "未选定模态") : en ? "No result loaded" : "未加载计算结果";
    }
    const tag =
      latPick.source === "user"
        ? en
          ? "user"
          : "用户指定"
        : en
          ? "suggested, pending confirm"
          : "建议，待确认";
    return `M${latPick.mode.mode}: ${fmtHz(latPick.mode.freqHz)} (${tag})`;
  };

  const rows: ReferenceEvalRow[] = [];

  // 1. Cantieni (1983)
  {
    const entry = REFERENCE_CATALOG[0];
    if (spanMeters === null) {
      rows.push({
        entry,
        referenceValue: null,
        referenceUnit: "Hz",
        referenceDisplayZh: "—",
        referenceDisplayEn: "—",
        modelMode: vertPick.mode?.mode ?? null,
        modelModeSource: vertPick.source,
        modelValue: vertFreq,
        modelUnit: "Hz",
        modelDisplayZh: vertModelDisplay(false),
        modelDisplayEn: vertModelDisplay(true),
        ratio: null,
        applicability: "insufficient_info",
        notApplicable: false,
        reasonZh: "尚未输入跨径 L，未计算经验值。仅作合理性参考，不能作为验收依据。",
        reasonEn: "Span L not entered yet; empirical value not computed. Plausibility reference only — not acceptance criteria.",
      });
    } else {
      const fRef = calcCantieni1983(spanMeters);
      const ratio = vertFreq !== null && fRef > 0 ? vertFreq / fRef : null;
      const inSpanRange = spanMeters >= 10 && spanMeters <= 110;
      const isHighway = input.bridgeUse === "highway" || input.bridgeUse === "highway-pedestrian";
      const isGirder = input.bridgeType === "girder" || input.bridgeType === "box-girder";

      let applicability: ApplicabilityStatus = "applicable";
      const reasonsZh: string[] = [];
      const reasonsEn: string[] = [];

      if (!inSpanRange) {
        applicability = "out_of_range";
        reasonsZh.push(`跨径 L = ${spanMeters.toFixed(2)} m 超出常用回归范围 10–110 m。`);
        reasonsEn.push(`Span L = ${spanMeters.toFixed(2)} m is outside the 10–110 m regression range.`);
      }
      if (input.bridgeUse && !isHighway) {
        applicability = "out_of_range";
        reasonsZh.push("用途非公路桥，该经验式基于公路梁桥实测回归。");
        reasonsEn.push("Bridge use is not highway; this formula is regressed from highway bridges.");
      }
      if (input.bridgeType && !isGirder) {
        applicability = "out_of_range";
        reasonsZh.push("桥型非梁桥/箱梁桥，适用性有限。");
        reasonsEn.push("Bridge type is not girder/box-girder; applicability is limited.");
      }
      if (!input.bridgeUse || !input.bridgeType) {
        if (applicability === "applicable") {
          applicability = "insufficient_info";
          reasonsZh.push("已按输入跨径计算；桥型或用途未填，还不能判断是否适用。");
          reasonsEn.push("Computed from the entered span; applicability cannot be judged until bridge type and use are filled in.");
        }
      } else if (applicability === "applicable") {
        if (input.material === "steel" || input.material === "composite") {
          reasonsZh.push("跨径与桥型在范围内；原始样本以预应力混凝土桥为主，钢/组合桥仅作量级参考。");
          reasonsEn.push("Span and type are in range; original dataset is mainly prestressed concrete, so treat as order-of-magnitude for steel/composite.");
        } else {
          reasonsZh.push("跨径、桥型与用途在适用范围内。经验公式仅作合理性参考，不能作为验收依据。");
          reasonsEn.push("Span, type, and use are within range. Empirical formula is for plausibility reference only, not acceptance criteria.");
        }
      }

      if (vertPick.mode && vertPick.source === "suggested") {
        reasonsZh.push(`本模型当前采用建议竖弯模态 M${vertPick.mode.mode}（待确认）。`);
        reasonsEn.push(`Currently using suggested vertical mode M${vertPick.mode.mode} (pending confirmation).`);
      }

      rows.push({
        entry,
        referenceValue: fRef,
        referenceUnit: "Hz",
        referenceDisplayZh: fmtHz(fRef),
        referenceDisplayEn: fmtHz(fRef),
        modelMode: vertPick.mode?.mode ?? null,
        modelModeSource: vertPick.source,
        modelValue: vertFreq,
        modelUnit: "Hz",
        modelDisplayZh: vertModelDisplay(false),
        modelDisplayEn: vertModelDisplay(true),
        ratio,
        applicability,
        notApplicable: false,
        reasonZh: reasonsZh.join(" "),
        reasonEn: reasonsEn.join(" "),
      });
    }
  }

  // 2. Euler-Bernoulli simply-supported beam analytical solution
  {
    const entry = REFERENCE_CATALOG[1];
    const ei = parsePositiveNumber(input.eiValue);
    const massPerM = parsePositiveNumber(input.massPerLengthValue);
    const hasEiSrc = input.eiSource.trim().length > 0;
    const hasMassSrc = input.massPerLengthSource.trim().length > 0;
    const missing: string[] = [];
    const missingEn: string[] = [];
    if (spanMeters === null) { missing.push("跨径 L"); missingEn.push("span L"); }
    if (ei === null) { missing.push("抗弯刚度 EI"); missingEn.push("flexural rigidity EI"); }
    if (!hasEiSrc) { missing.push("EI 来源"); missingEn.push("EI source"); }
    if (massPerM === null) { missing.push("单位长度质量 m"); missingEn.push("mass per length m"); }
    if (!hasMassSrc) { missing.push("m 来源"); missingEn.push("m source"); }

    if (missing.length > 0) {
      rows.push({
        entry,
        referenceValue: null,
        referenceUnit: "Hz",
        referenceDisplayZh: "—",
        referenceDisplayEn: "—",
        modelMode: vertPick.mode?.mode ?? null,
        modelModeSource: vertPick.source,
        modelValue: vertFreq,
        modelUnit: "Hz",
        modelDisplayZh: vertModelDisplay(false),
        modelDisplayEn: vertModelDisplay(true),
        ratio: null,
        applicability: "insufficient_info",
        notApplicable: false,
        reasonZh: `信息不足，未计算。请补全：${missing.join("、")}。`,
        reasonEn: `Insufficient input; not computed. Missing: ${missingEn.join(", ")}.`,
      });
    } else {
      const fAna = calcEulerBernoulliSS(spanMeters!, ei!, massPerM!);
      const ratio = vertFreq !== null && fAna > 0 ? vertFreq / fAna : null;
      const isSS = input.support === "simply-supported";
      const applicability: ApplicabilityStatus =
        input.support && !isSS ? "out_of_range" : isSS ? "applicable" : "insufficient_info";
      const reasonZh =
        input.support && !isSS
          ? "当前支承形式非简支，理想简支梁解析解仅作下限/量级参考。"
          : isSS
            ? `已按用户输入 EI（来源：${input.eiSource.trim()}）与 m（来源：${input.massPerLengthSource.trim()}）计算。`
            : "已计算，但尚未确认支承形式是否为简支。";
      const reasonEn =
        input.support && !isSS
          ? "Support is not simply-supported; analytical SS solution is for order-of-magnitude reference only."
          : isSS
            ? `Computed from user EI (source: ${input.eiSource.trim()}) and m (source: ${input.massPerLengthSource.trim()}).`
            : "Computed, but support condition is not yet specified as simply-supported.";

      rows.push({
        entry,
        referenceValue: fAna,
        referenceUnit: "Hz",
        referenceDisplayZh: fmtHz(fAna),
        referenceDisplayEn: fmtHz(fAna),
        modelMode: vertPick.mode?.mode ?? null,
        modelModeSource: vertPick.source,
        modelValue: vertFreq,
        modelUnit: "Hz",
        modelDisplayZh: vertModelDisplay(false),
        modelDisplayEn: vertModelDisplay(true),
        ratio,
        applicability,
        notApplicable: false,
        reasonZh,
        reasonEn,
      });
    }
  }

  const hasPedestrian = input.bridgeUse === "pedestrian" || input.bridgeUse === "highway-pedestrian";

  // 3. EN 1990 A2.4.3.2
  {
    const entry = REFERENCE_CATALOG[2];
    if (!input.bridgeUse) {
      rows.push({
        entry,
        referenceValue: null,
        referenceUnit: "Hz",
        referenceDisplayZh: "竖向 > 5.0 Hz / 水平 > 2.5 Hz",
        referenceDisplayEn: "Vertical > 5.0 Hz / Horizontal > 2.5 Hz",
        modelMode: vertPick.mode?.mode ?? null,
        modelModeSource: vertPick.source,
        modelValue: vertFreq,
        modelUnit: "Hz",
        modelDisplayZh: vertModelDisplay(false),
        modelDisplayEn: vertModelDisplay(true),
        ratio: null,
        applicability: "insufficient_info",
        notApplicable: false,
        reasonZh: "尚未选择桥梁用途，无法判断是否适用人行舒适度触发阈值。",
        reasonEn: "Bridge use not selected; cannot determine whether pedestrian comfort thresholds apply.",
      });
    } else if (!hasPedestrian) {
      rows.push({
        entry,
        referenceValue: 5.0,
        referenceUnit: "Hz",
        referenceDisplayZh: "竖向 > 5.0 Hz / 水平 > 2.5 Hz",
        referenceDisplayEn: "Vertical > 5.0 Hz / Horizontal > 2.5 Hz",
        modelMode: vertPick.mode?.mode ?? null,
        modelModeSource: vertPick.source,
        modelValue: vertFreq,
        modelUnit: "Hz",
        modelDisplayZh: vertModelDisplay(false),
        modelDisplayEn: vertModelDisplay(true),
        ratio: null,
        applicability: "out_of_range",
        notApplicable: true,
        reasonZh: "不适用：当前用途不含人行交通（EN 1990 A2.4.3.2 仅针对人行桥）。",
        reasonEn: "Not applicable: selected use does not include pedestrian traffic (EN 1990 A2.4.3.2 applies to footbridges).",
      });
    } else {
      const ratio = vertFreq !== null ? vertFreq / 5.0 : null;
      const vertNoteZh =
        vertFreq === null
          ? "未选定竖向模态。"
          : vertFreq > 5.0
            ? "竖向频率高于 5.0 Hz 触发阈值（参考意义下通常不触发详细动力舒适度验算）。"
            : "竖向频率 ≤ 5.0 Hz，按条款需进一步进行动力加速度验算（仅作提示，不作验收结论）。";
      const vertNoteEn =
        vertFreq === null
          ? "No vertical mode selected."
          : vertFreq > 5.0
            ? "Vertical frequency exceeds the 5.0 Hz trigger threshold."
            : "Vertical frequency ≤ 5.0 Hz; clause triggers a detailed dynamic acceleration check (note only, not acceptance).";
      const latNoteZh = latFreq !== null ? `水平参考模态 ${latModelDisplay(false)}（阈值 2.5 Hz）。` : "";
      const latNoteEn = latFreq !== null ? `Horizontal reference ${latModelDisplay(true)} (threshold 2.5 Hz).` : "";

      rows.push({
        entry,
        referenceValue: 5.0,
        referenceUnit: "Hz",
        referenceDisplayZh: "竖向 > 5.0 Hz / 水平 > 2.5 Hz",
        referenceDisplayEn: "Vertical > 5.0 Hz / Horizontal > 2.5 Hz",
        modelMode: vertPick.mode?.mode ?? null,
        modelModeSource: vertPick.source,
        modelValue: vertFreq,
        modelUnit: "Hz",
        modelDisplayZh: vertModelDisplay(false),
        modelDisplayEn: vertModelDisplay(true),
        ratio,
        applicability: "applicable",
        notApplicable: false,
        reasonZh: `${vertNoteZh} ${latNoteZh}`.trim(),
        reasonEn: `${vertNoteEn} ${latNoteEn}`.trim(),
      });
    }
  }

  // 4. Sétra 2006
  {
    const entry = REFERENCE_CATALOG[3];
    if (!input.bridgeUse) {
      rows.push({
        entry,
        referenceValue: null,
        referenceUnit: "Hz",
        referenceDisplayZh: "1.7–2.1 Hz（最大风险）等 4 档",
        referenceDisplayEn: "1.7–2.1 Hz (max risk) across 4 bands",
        modelMode: vertPick.mode?.mode ?? null,
        modelModeSource: vertPick.source,
        modelValue: vertFreq,
        modelUnit: "Hz",
        modelDisplayZh: vertModelDisplay(false),
        modelDisplayEn: vertModelDisplay(true),
        ratio: null,
        applicability: "insufficient_info",
        notApplicable: false,
        reasonZh: "尚未选择桥梁用途，无法判断是否适用 Sétra 人行桥频段。",
        reasonEn: "Bridge use not selected; cannot determine whether Sétra footbridge bands apply.",
      });
    } else if (!hasPedestrian) {
      rows.push({
        entry,
        referenceValue: null,
        referenceUnit: "Hz",
        referenceDisplayZh: "1.7–2.1 Hz（最大风险）等 4 档",
        referenceDisplayEn: "1.7–2.1 Hz (max risk) across 4 bands",
        modelMode: vertPick.mode?.mode ?? null,
        modelModeSource: vertPick.source,
        modelValue: vertFreq,
        modelUnit: "Hz",
        modelDisplayZh: vertModelDisplay(false),
        modelDisplayEn: vertModelDisplay(true),
        ratio: null,
        applicability: "out_of_range",
        notApplicable: true,
        reasonZh: "不适用：当前用途不含人行交通（Sétra 2006 仅适用于人行桥）。",
        reasonEn: "Not applicable: selected use does not include pedestrian traffic (Sétra 2006 applies to footbridges).",
      });
    } else if (vertFreq === null) {
      rows.push({
        entry,
        referenceValue: null,
        referenceUnit: "Hz",
        referenceDisplayZh: "1.7–2.1 Hz（最大风险）等 4 档",
        referenceDisplayEn: "1.7–2.1 Hz (max risk) across 4 bands",
        modelMode: null,
        modelModeSource: "none",
        modelValue: null,
        modelUnit: "Hz",
        modelDisplayZh: vertModelDisplay(false),
        modelDisplayEn: vertModelDisplay(true),
        ratio: null,
        applicability: "insufficient_info",
        notApplicable: false,
        reasonZh: "尚未选定竖向模态频率，无法划分风险频段。",
        reasonEn: "No vertical mode frequency selected; cannot classify risk band.",
      });
    } else {
      const band = classifySetraVerticalBand(vertFreq);
      rows.push({
        entry,
        referenceValue: null,
        referenceUnit: "Hz",
        referenceDisplayZh: `${band.labelZh}（${band.rangeText}）`,
        referenceDisplayEn: `${band.labelEn} (${band.rangeText})`,
        modelMode: vertPick.mode?.mode ?? null,
        modelModeSource: vertPick.source,
        modelValue: vertFreq,
        modelUnit: "Hz",
        modelDisplayZh: vertModelDisplay(false),
        modelDisplayEn: vertModelDisplay(true),
        ratio: null,
        applicability: "applicable",
        notApplicable: false,
        reasonZh: `按竖向频率 ${fmtHz(vertFreq)} 落入 ${band.labelZh}；仅作风险分级提示，不能替代动力分析或验收依据。`,
        reasonEn: `Vertical frequency ${fmtHz(vertFreq)} falls in ${band.labelEn}; risk band note only, not acceptance criteria.`,
      });
    }
  }

  // 5. AASHTO LRFD L/800 (strictly live-load deflection only!)
  {
    const entry = REFERENCE_CATALOG[4];
    const llDeflRaw = parsePositiveNumber(input.liveLoadDeflectionValue);
    const hasLlDefl = llDeflRaw !== null;
    const llDeflMm = hasLlDefl ? deflectionToMm(llDeflRaw!, input.liveLoadDeflectionUnit) : null;
    const llSrc = input.liveLoadDeflectionSource.trim();

    if (spanMeters === null) {
      rows.push({
        entry,
        referenceValue: null,
        referenceUnit: "mm",
        referenceDisplayZh: "—",
        referenceDisplayEn: "—",
        modelMode: null,
        modelModeSource: "none",
        modelValue: llDeflMm,
        modelUnit: "mm",
        modelDisplayZh: hasLlDefl ? `${llDeflMm!.toFixed(2)} mm` : "无活载挠度结果",
        modelDisplayEn: hasLlDefl ? `${llDeflMm!.toFixed(2)} mm` : "No live-load result",
        ratio: null,
        applicability: "insufficient_info",
        notApplicable: !hasLlDefl,
        reasonZh: hasLlDefl
          ? "尚未输入跨径 L，无法计算 L/800 活载挠度参考值。"
          : "信息不足且无活载挠度结果：AASHTO L/800 仅能与活载挠度比较，自重挠度不能比较。",
        reasonEn: hasLlDefl
          ? "Span L not entered; cannot compute L/800 reference limit."
          : "Insufficient info and no live-load deflection: AASHTO L/800 applies only to live-load deflection, never self-weight.",
      });
    } else {
      const { limitMm, divisor } = calcAashtoDeflectionLimitMm(spanMeters, hasPedestrian);
      if (!hasLlDefl) {
        const selfWeightNoteZh = hints.hasSelfWeightOnly
          ? "当前导入结果仅含自重（恒载）静力挠度，自重挠度不能与 AASHTO 活载挠度限值比较，因此显示不适用。"
          : "未提供汽车活载挠度结果；自重挠度不能与 AASHTO 活载挠度限值比较，因此显示不适用。";
        const selfWeightNoteEn = hints.hasSelfWeightOnly
          ? "The loaded result only contains self-weight (dead-load) deflection, which cannot be compared against the AASHTO live-load limit — marked not applicable."
          : "No vehicular live-load deflection provided; self-weight deflection cannot be compared against the AASHTO live-load limit — marked not applicable.";

        rows.push({
          entry,
          referenceValue: limitMm,
          referenceUnit: "mm",
          referenceDisplayZh: `L/${divisor} = ${limitMm.toFixed(2)} mm`,
          referenceDisplayEn: `L/${divisor} = ${limitMm.toFixed(2)} mm`,
          modelMode: null,
          modelModeSource: "none",
          modelValue: null,
          modelUnit: "mm",
          modelDisplayZh: "不适用（无活载结果）",
          modelDisplayEn: "Not applicable (no live-load result)",
          ratio: null,
          applicability: "insufficient_info",
          notApplicable: true,
          reasonZh: selfWeightNoteZh,
          reasonEn: selfWeightNoteEn,
        });
      } else {
        const ratio = llDeflMm! / limitMm;
        const missingSrc = !llSrc;
        rows.push({
          entry,
          referenceValue: limitMm,
          referenceUnit: "mm",
          referenceDisplayZh: `L/${divisor} = ${limitMm.toFixed(2)} mm`,
          referenceDisplayEn: `L/${divisor} = ${limitMm.toFixed(2)} mm`,
          modelMode: null,
          modelModeSource: "none",
          modelValue: llDeflMm,
          modelUnit: "mm",
          modelDisplayZh: `${llDeflMm!.toFixed(2)} mm（用户填入活载挠度）`,
          modelDisplayEn: `${llDeflMm!.toFixed(2)} mm (user live-load deflection)`,
          ratio,
          applicability: missingSrc ? "insufficient_info" : "applicable",
          notApplicable: false,
          reasonZh: missingSrc
            ? "已计算比值，但请补充活载挠度来源（例如 HL-93 工况名称与是否含冲击系数 IM）。仅作参考，不作验收结论。"
            : `已按活载挠度来源「${llSrc}」与 L/${divisor} 计算比值（规范可选条款，仅作合理性参考，不作验收结论）。`,
          reasonEn: missingSrc
            ? "Ratio computed, but please record the live-load deflection source (e.g., HL-93 case & whether IM is included). Reference only."
            : `Ratio computed against L/${divisor} using live-load source "${llSrc}" (optional criterion, reference only — not acceptance).`,
        });
      }
    }
  }

  return {
    spanMeters,
    verticalMode: vertPick.mode,
    verticalModeSource: vertPick.source,
    lateralMode: latPick.mode,
    lateralModeSource: latPick.source,
    rows,
  };
}

function csvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportReferenceCsv(
  evaluation: ReferenceEvaluation,
  resultLabel: string,
  en = false,
): string {
  const header = en
    ? [
        "Result Version",
        "Reference ID",
        "Title",
        "Formula",
        "Citation",
        "Verification Status",
        "Source Ref / URL",
        "Reference Value / Band",
        "Model Value",
        "Model Mode Source",
        "Ratio (Model/Ref)",
        "Applicability",
        "Not Applicable",
        "Notes / Reason",
        "Disclaimer",
      ]
    : [
        "结果版本",
        "参考编号",
        "条目",
        "公式",
        "出处",
        "核实状态",
        "链接/页码/条款",
        "参考值或区间",
        "本模型相应值",
        "模态来源",
        "比值 (模型/参考)",
        "适用性判断",
        "不适用",
        "原因与说明",
        "声明",
      ];

  const appLabel = (r: ReferenceEvalRow) => {
    if (r.notApplicable) return en ? "Not applicable" : "不适用";
    if (r.applicability === "applicable") return en ? "Applicable" : "适用";
    if (r.applicability === "out_of_range") return en ? "Out of range" : "超出适用范围";
    return en ? "Insufficient info" : "信息不足";
  };

  const disclaimer = en
    ? "For plausibility reference only; cannot be used as acceptance criteria."
    : "仅作合理性参考，不能作为验收依据。";

  const lines = [header.map(csvCell).join(",")];
  for (const r of evaluation.rows) {
    lines.push(
      [
        resultLabel,
        r.entry.id,
        en ? r.entry.titleEn : r.entry.titleZh,
        r.entry.formula,
        en ? r.entry.citationEn : r.entry.citationZh,
        r.entry.verificationStatus === "verified" ? (en ? "Verified" : "已核实") : en ? "Unverified" : "未核实",
        r.entry.sourceUrl || r.entry.sourceRef,
        en ? r.referenceDisplayEn : r.referenceDisplayZh,
        en ? r.modelDisplayEn : r.modelDisplayZh,
        r.modelModeSource,
        r.ratio !== null ? r.ratio.toFixed(4) : "",
        appLabel(r),
        r.notApplicable ? (en ? "Yes" : "是") : en ? "No" : "否",
        en ? r.reasonEn : r.reasonZh,
        disclaimer,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\n");
}
