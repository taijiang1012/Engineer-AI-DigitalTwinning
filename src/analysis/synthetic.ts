import type { FeaResult } from "./types";

/**
 * Derive a synthetic v2 result from a real v1 result ONLY for unit tests / fixtures / screenshots.
 * Removes local outer-girder torsion modes, scales global frequencies by `freqScale`,
 * adds deterministic small noise to mode shapes, and slightly reduces max static deflection.
 */
export function makeSyntheticV2(
  v1: FeaResult,
  options?: { freqScale?: number; dropLocalGirder?: boolean; deflectionScale?: number },
): FeaResult {
  const freqScale = options?.freqScale ?? 1.02;
  const dropLocalGirder = options?.dropLocalGirder ?? true;
  const deflectionScale = options?.deflectionScale ?? 0.94;

  const keptIndices: number[] = [];
  v1.modes.forEach((m, i) => {
    if (dropLocalGirder && m.isLocalGirder) return;
    keptIndices.push(i);
  });

  let cumX = 0;
  let cumY = 0;
  let cumZ = 0;

  const modes = keptIndices.map((origIdx, newIdx) => {
    const m = v1.modes[origIdx];
    cumX += m.emRatioX;
    cumY += m.emRatioY;
    cumZ += m.emRatioZ;
    return {
      ...m,
      mode: newIdx + 1,
      freqHz: Number((m.freqHz * freqScale).toFixed(4)),
      eigenvalue: m.eigenvalue * freqScale * freqScale,
      cumEmRatioX: cumX,
      cumEmRatioY: cumY,
      cumEmRatioZ: cumZ,
    };
  });

  // Deterministic pseudo-random slight perturbation so MAC is high (~0.98-0.999) but not trivially 1.0
  const modeShapes = keptIndices.map((origIdx, newIdx) => {
    const src = v1.modeShapes[origIdx];
    const dst = new Float32Array(src.length);
    let maxAbs = 0;
    for (let k = 0; k < src.length; k++) {
      const a = Math.abs(src[k]);
      if (a > maxAbs) maxAbs = a;
    }
    const eps = maxAbs * 0.015;
    for (let k = 0; k < src.length; k++) {
      if (src[k] === 0) {
        dst[k] = 0;
        continue;
      }
      const wave = Math.sin((k + 1) * 0.37 + (newIdx + 1) * 1.13);
      dst[k] = src[k] + eps * wave;
    }
    return dst;
  });

  const staticU = v1.staticU
    ? Float32Array.from(v1.staticU, (v) => v * deflectionScale)
    : undefined;

  const selfWeight = v1.selfWeight
    ? {
        ...v1.selfWeight,
        totalWeightLbf: v1.selfWeight.totalWeightLbf * 1.018,
        reactionSumZ: v1.selfWeight.reactionSumZ * 1.018,
        maxAbsU1: v1.selfWeight.maxAbsU1 * deflectionScale,
        maxAbsU2: v1.selfWeight.maxAbsU2 * deflectionScale,
        maxAbsU3: v1.selfWeight.maxAbsU3 * deflectionScale,
        maxU3Signed: v1.selfWeight.maxU3Signed * deflectionScale,
        maxU: v1.selfWeight.maxU * deflectionScale,
      }
    : null;

  const supportGroups = v1.supportGroups.map((g) => ({
    ...g,
    sumRf3: g.sumRf3 * 1.018,
    southRf3: g.southRf3 * 1.018,
    northRf3: g.northRf3 * 1.018,
    centerRf3: g.centerRf3 * 1.018,
  }));

  return {
    ...v1,
    modes,
    modeShapes,
    staticU,
    selfWeight,
    supportGroups,
    isSynthetic: true,
    sourceVersion: `${v1.sourceVersion ?? "v1"} (synthetic v2)`,
  };
}
