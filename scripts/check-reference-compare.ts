import assert from "node:assert/strict";
import {
  EMPTY_REFERENCE_INPUT,
  REFERENCE_CATALOG,
  calcAashtoDeflectionLimitMm,
  calcCantieni1983,
  calcEulerBernoulliSS,
  classifySetraVerticalBand,
  evaluateReferences,
  exportReferenceCsv,
  extractModelHints,
  spanToMeters,
  type ReferenceInput,
} from "../src/analysis/reference";
import { UNKNOWN_UNIT_INFO } from "../src/analysis/units";
import type { FeaResult, ModalMode } from "../src/analysis/types";

function makeMode(mode: number, freqHz: number, category: ModalMode["category"], isLocal = false, emRatioZ = 0.05): ModalMode {
  return {
    mode,
    freqHz,
    eigenvalue: (2 * Math.PI * freqHz) ** 2,
    genMass: 1,
    emX: 0,
    emY: 0,
    emZ: emRatioZ,
    emRx: 0,
    emRy: 0,
    emRz: 0,
    emRatioX: 0,
    emRatioY: category === "global-lateral" ? 0.5 : 0.01,
    emRatioZ,
    cumEmRatioX: 0,
    cumEmRatioY: 0,
    cumEmRatioZ: emRatioZ,
    dominantGroup: "deck",
    dominantSePct: 80,
    dominantKePct: 80,
    secondGroup: "girder",
    secondSePct: 15,
    category,
    dominantDirection: category === "global-vertical" ? "Z" : category === "global-lateral" ? "Y" : "X",
    isLocal,
    isLocalGirder: isLocal,
  };
}

function makeFakeResult(modes: ModalMode[], hasSelfWeight = true): FeaResult {
  return {
    schemaVersion: 1,
    units: { system: "m-kg-s (Pa)", length: "m", force: "N", mass: "kg", gravity: 9.80665, isUnknown: false },
    totalMass: 100000,
    mesh: {
      nodeCount: 2,
      nodeLabels: new Int32Array([1, 2]),
      nodeInstances: ["BRIDGE"],
      nodeInstanceIds: new Uint16Array([0, 0]),
      nodeCoords: new Float32Array([0, 0, 0, 30, 0, 0]),
      beamIndices: new Uint32Array([0, 1]),
      shellTriIndices: new Uint32Array(),
      shellEdgeIndices: new Uint32Array(),
      nBeams: 1,
      nShells: 0,
      nMass: 0,
      bounds: { min: [0, 0, 0], max: [30, 10, 5], size: [30, 10, 5], center: [15, 5, 2.5], diag: 32 },
    },
    modes,
    modeShapes: modes.map(() => new Float32Array(6)),
    selfWeight: hasSelfWeight
      ? {
          staCompleted: true,
          totalMass: 100000,
          elemMass: 100000,
          pointMass: 0,
          gravity: 9.80665,
          totalWeight: 980665,
          totalWeightLbf: 980665,
          reactionSumX: 0,
          reactionSumY: 0,
          reactionSumZ: 980665,
          rfZOverWeight: 1,
          diffPct: 0,
          passed: true,
          maxAbsU1: 0,
          maxAbsU2: 0,
          maxAbsU3: 0.015,
          maxU3Signed: -0.015,
          maxU3NodeLabel: 1,
          maxU3Instance: "BRIDGE",
          maxU3Coords: [15, 5, 0],
          maxU: 0.015,
        }
      : null,
    supportGroups: [],
    modelCheck: null,
    runSummary: null,
    isSynthetic: true,
  };
}

// 1. Default input must be empty (no hardcoded Fairmount values)
assert.equal(EMPTY_REFERENCE_INPUT.spanValue, "");
assert.equal(EMPTY_REFERENCE_INPUT.bridgeType, "");
assert.equal(EMPTY_REFERENCE_INPUT.bridgeUse, "");
assert.equal(EMPTY_REFERENCE_INPUT.eiValue, "");
assert.equal(EMPTY_REFERENCE_INPUT.massPerLengthValue, "");
assert.equal(EMPTY_REFERENCE_INPUT.liveLoadDeflectionValue, "");

// 2. Every catalog entry has verified status and sourceRef
for (const entry of REFERENCE_CATALOG) {
  assert.equal(entry.verificationStatus, "verified");
  assert.ok(entry.sourceRef.length > 5);
  assert.ok(entry.formula.length > 0);
}

// 3. Hand-checked Cantieni (1983): L = 30 m => f = 95.4 * 30^(-0.933)
const expectedC30 = 95.4 * Math.pow(30, -0.933);
assert.ok(Math.abs(calcCantieni1983(30) - expectedC30) < 1e-12);
assert.ok(Math.abs(expectedC30 - 3.9986) < 0.01, `Expected ~3.999 Hz for L=30m, got ${expectedC30}`);

// 4. Unit conversions: 30 m === 30000 mm === 30/0.3048 ft === 30/0.0254 in
assert.ok(Math.abs(spanToMeters(30000, "mm") - 30) < 1e-10);
assert.ok(Math.abs(spanToMeters(30 / 0.3048, "ft") - 30) < 1e-10);
assert.ok(Math.abs(spanToMeters(30 / 0.0254, "in") - 30) < 1e-10);
assert.ok(Math.abs(calcCantieni1983(spanToMeters(100, "ft")) - calcCantieni1983(30.48)) < 1e-12);

// 5. Hand-checked Euler-Bernoulli uniform simply-supported beam:
//    L = 20 m, EI = 1.6e10 N·m², m = 10000 kg/m => sqrt(EI/m) = sqrt(1.6e6) = 1264.911064...
//    f1 = pi / (2 * 400) * sqrt(1.6e6) = 4.96729413... Hz
const expectedEB = (Math.PI / (2 * 20 * 20)) * Math.sqrt(1.6e10 / 10000);
assert.ok(Math.abs(calcEulerBernoulliSS(20, 1.6e10, 10000) - expectedEB) < 1e-12);
assert.ok(Math.abs(expectedEB - 4.9673) < 1e-3);

// 6. Sétra (2006) all 4 bands
assert.equal(classifySetraVerticalBand(1.9).level, 1); // max risk 1.7-2.1
assert.equal(classifySetraVerticalBand(1.3).level, 2); // medium 1.0-1.7
assert.equal(classifySetraVerticalBand(2.4).level, 2); // medium 2.1-2.6
assert.equal(classifySetraVerticalBand(3.8).level, 3); // low 2.6-5.0
assert.equal(classifySetraVerticalBand(0.8).level, 4); // negligible <1.0
assert.equal(classifySetraVerticalBand(5.5).level, 4); // negligible >5.0

// 7. AASHTO LRFD L/800 and L/1000
assert.ok(Math.abs(calcAashtoDeflectionLimitMm(40, false).limitMm - 50) < 1e-9);
assert.equal(calcAashtoDeflectionLimitMm(40, false).divisor, 800);
assert.ok(Math.abs(calcAashtoDeflectionLimitMm(40, true).limitMm - 40) < 1e-9);
assert.equal(calcAashtoDeflectionLimitMm(40, true).divisor, 1000);

// 8. Missing inputs => nothing computed (insufficient_info)
const resultV1 = makeFakeResult([
  makeMode(1, 2.2, "local", true, 0.01),
  makeMode(2, 3.6, "global-vertical", false, 0.45),
  makeMode(3, 1.9, "global-lateral", false, 0.01),
], true);

const emptyEval = evaluateReferences(EMPTY_REFERENCE_INPUT, resultV1);
assert.equal(emptyEval.spanMeters, null);
const emptyCantieni = emptyEval.rows.find((r) => r.entry.id === "cantieni-1983")!;
assert.equal(emptyCantieni.referenceValue, null);
assert.equal(emptyCantieni.applicability, "insufficient_info");
const emptyEB = emptyEval.rows.find((r) => r.entry.id === "euler-bernoulli-ss")!;
assert.equal(emptyEB.referenceValue, null);
assert.equal(emptyEB.applicability, "insufficient_info");

// 9. Self-weight only => AASHTO L/800 MUST be notApplicable = true
const highwayInput: ReferenceInput = {
  ...EMPTY_REFERENCE_INPUT,
  spanValue: "30",
  spanUnit: "m",
  bridgeType: "girder",
  bridgeUse: "highway",
  material: "prestressed-concrete",
  support: "simply-supported",
};
const hwEval = evaluateReferences(highwayInput, resultV1);
const hwCantieni = hwEval.rows.find((r) => r.entry.id === "cantieni-1983")!;
assert.equal(hwCantieni.applicability, "applicable");
assert.equal(hwCantieni.modelMode, 2); // skipped local M1, suggested global-vertical M2
assert.equal(hwCantieni.modelModeSource, "suggested");
assert.ok(Math.abs(hwCantieni.ratio! - 3.6 / expectedC30) < 1e-9);

const hwAashto = hwEval.rows.find((r) => r.entry.id === "aashto-l800")!;
assert.equal(hwAashto.notApplicable, true);
assert.equal(hwAashto.modelValue, null);
assert.ok(hwAashto.reasonZh.includes("自重"));

const hwEn1990 = hwEval.rows.find((r) => r.entry.id === "en1990-a2432")!;
assert.equal(hwEn1990.notApplicable, true);
const hwSetra = hwEval.rows.find((r) => r.entry.id === "setra-2006")!;
assert.equal(hwSetra.notApplicable, true);

// 10. Out-of-range span (L = 5 m and L = 150 m)
for (const badSpan of ["5", "150"]) {
  const outEval = evaluateReferences({ ...highwayInput, spanValue: badSpan }, resultV1);
  const row = outEval.rows.find((r) => r.entry.id === "cantieni-1983")!;
  assert.equal(row.applicability, "out_of_range", `Span ${badSpan} m should be out_of_range`);
}

// 11. User-pinned mode overrides suggested mode
const pinnedEval = evaluateReferences({ ...highwayInput, pinnedVerticalMode: "1" }, resultV1);
const pinnedCantieni = pinnedEval.rows.find((r) => r.entry.id === "cantieni-1983")!;
assert.equal(pinnedCantieni.modelMode, 1);
assert.equal(pinnedCantieni.modelModeSource, "user");
assert.ok(Math.abs(pinnedCantieni.modelValue! - 2.2) < 1e-9);

// 12. Euler-Bernoulli requires sources (without source => not computed)
const ebNoSrc = evaluateReferences({
  ...highwayInput,
  spanValue: "20",
  eiValue: "1.6e10",
  massPerLengthValue: "10000",
}, resultV1);
assert.equal(ebNoSrc.rows.find((r) => r.entry.id === "euler-bernoulli-ss")!.referenceValue, null);

const ebWithSrc = evaluateReferences({
  ...highwayInput,
  spanValue: "20",
  eiValue: "1.6e10",
  eiSource: "Section calc p.4",
  massPerLengthValue: "10000",
  massPerLengthSource: "Weight sheet",
}, resultV1);
const ebRow = ebWithSrc.rows.find((r) => r.entry.id === "euler-bernoulli-ss")!;
assert.equal(ebRow.applicability, "applicable");
assert.ok(Math.abs(ebRow.referenceValue! - expectedEB) < 1e-12);

// 13. Pedestrian bridge triggers EN 1990 & Sétra; live-load deflection enables AASHTO L/1000
const pedEval = evaluateReferences({
  ...highwayInput,
  bridgeUse: "highway-pedestrian",
  spanValue: "40",
  liveLoadDeflectionValue: "20",
  liveLoadDeflectionUnit: "mm",
  liveLoadDeflectionSource: "HL-93 + IM=33%",
}, resultV1);
assert.equal(pedEval.rows.find((r) => r.entry.id === "en1990-a2432")!.applicability, "applicable");
assert.equal(pedEval.rows.find((r) => r.entry.id === "setra-2006")!.applicability, "applicable");
const pedAashto = pedEval.rows.find((r) => r.entry.id === "aashto-l800")!;
assert.equal(pedAashto.notApplicable, false);
assert.equal(pedAashto.applicability, "applicable");
assert.ok(Math.abs(pedAashto.ratio! - 20 / 40) < 1e-9);

// 14. Result version switching recomputes with new frequency
const resultV2 = makeFakeResult([
  makeMode(1, 2.2, "local", true, 0.01),
  makeMode(2, 4.1, "global-vertical", false, 0.45),
], true);
const v2Eval = evaluateReferences(highwayInput, resultV2);
const v2Cantieni = v2Eval.rows.find((r) => r.entry.id === "cantieni-1983")!;
assert.ok(Math.abs(v2Cantieni.ratio! - 4.1 / expectedC30) < 1e-9);

// 15. Unknown units produce no suggested span
const unknownRes = { ...resultV1, units: UNKNOWN_UNIT_INFO };
assert.equal(extractModelHints(unknownRes).suggestedSpanValue, null);

// 16. CSV export contains version, formula, disclaimer, and no pass/fail verdict words
const csv = exportReferenceCsv(hwEval, "v1 (test)", false);
assert.ok(csv.includes("cantieni-1983"));
assert.ok(csv.includes("v1 (test)"));
assert.ok(csv.includes("不能作为验收依据"));
assert.ok(csv.includes("不适用"));
assert.ok(!/\b(PASS|FAIL)\b/.test(csv));

console.log("PASS check-reference-compare: formulas, unit conversion, out-of-range, missing input, self-weight L/800 guard, version binding, CSV export");
