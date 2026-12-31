import type { ComparisonResult, FeaResult, ModePair } from "./types";
import {
  convertForceBetweenUnits,
  convertLengthBetweenUnits,
  defaultMatchToleranceForUnits,
  getUnitSpec,
} from "./units";

/**
 * Match nodes between two FEA meshes by 3D coordinate using a spatial hash grid.
 * Returns pairs of [baseNodeIndex, compNodeIndex] within `tolerance` (model units, default 1 in).
 */
export function matchNodesByCoords(
  baseCoords: Float32Array,
  baseCount: number,
  compCoords: Float32Array,
  compCount: number,
  tolerance = 1.0,
): { baseIdx: Int32Array; compIdx: Int32Array } {
  const cellSize = Math.max(tolerance, 1e-6);
  const inv = 1 / cellSize;
  const grid = new Map<string, number[]>();

  const key = (cx: number, cy: number, cz: number) => `${cx},${cy},${cz}`;

  for (let i = 0; i < compCount; i++) {
    const x = compCoords[i * 3];
    const y = compCoords[i * 3 + 1];
    const z = compCoords[i * 3 + 2];
    const k = key(Math.floor(x * inv), Math.floor(y * inv), Math.floor(z * inv));
    let bucket = grid.get(k);
    if (!bucket) {
      bucket = [];
      grid.set(k, bucket);
    }
    bucket.push(i);
  }

  const tol2 = tolerance * tolerance;
  const matchedBase: number[] = [];
  const matchedComp: number[] = [];
  const usedComp = new Uint8Array(compCount);

  for (let i = 0; i < baseCount; i++) {
    const bx = baseCoords[i * 3];
    const by = baseCoords[i * 3 + 1];
    const bz = baseCoords[i * 3 + 2];
    const cx0 = Math.floor(bx * inv);
    const cy0 = Math.floor(by * inv);
    const cz0 = Math.floor(bz * inv);

    let bestJ = -1;
    let bestD2 = tol2;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(key(cx0 + dx, cy0 + dy, cz0 + dz));
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            const j = bucket[k];
            if (usedComp[j]) continue;
            const ddx = compCoords[j * 3] - bx;
            const ddy = compCoords[j * 3 + 1] - by;
            const ddz = compCoords[j * 3 + 2] - bz;
            const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
            if (d2 <= bestD2) {
              bestD2 = d2;
              bestJ = j;
            }
          }
        }
      }
    }

    if (bestJ >= 0) {
      usedComp[bestJ] = 1;
      matchedBase.push(i);
      matchedComp.push(bestJ);
    }
  }

  return {
    baseIdx: Int32Array.from(matchedBase),
    compIdx: Int32Array.from(matchedComp),
  };
}

/**
 * Compute Modal Assurance Criterion (MAC) between two translational mode shapes (U1-U3)
 * evaluated on the common matched nodes.
 */
export function computeMac(
  phiA: Float32Array,
  idxA: Int32Array,
  phiB: Float32Array,
  idxB: Int32Array,
): number {
  const n = idxA.length;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let k = 0; k < n; k++) {
    const aOff = idxA[k] * 3;
    const bOff = idxB[k] * 3;
    const ax = phiA[aOff];
    const ay = phiA[aOff + 1];
    const az = phiA[aOff + 2];
    const bx = phiB[bOff];
    const by = phiB[bOff + 1];
    const bz = phiB[bOff + 2];
    dot += ax * bx + ay * by + az * bz;
    normA += ax * ax + ay * ay + az * az;
    normB += bx * bx + by * by + bz * bz;
  }
  const denom = normA * normB;
  if (denom <= 1e-30) return 0;
  return (dot * dot) / denom;
}

/** Compute full MAC matrix [baseModeIdx][compModeIdx]. */
export function computeMacMatrix(
  base: FeaResult,
  comp: FeaResult,
  baseIdx: Int32Array,
  compIdx: Int32Array,
): number[][] {
  const nBase = base.modeShapes.length;
  const nComp = comp.modeShapes.length;
  const nNodes = baseIdx.length;

  // Precompute norms for speed (important when nBase=nComp=60, nNodes=60k).
  const baseNorm = new Float64Array(nBase);
  for (let i = 0; i < nBase; i++) {
    const phi = base.modeShapes[i];
    let s = 0;
    for (let k = 0; k < nNodes; k++) {
      const o = baseIdx[k] * 3;
      s += phi[o] * phi[o] + phi[o + 1] * phi[o + 1] + phi[o + 2] * phi[o + 2];
    }
    baseNorm[i] = s;
  }

  const compNorm = new Float64Array(nComp);
  for (let j = 0; j < nComp; j++) {
    const phi = comp.modeShapes[j];
    let s = 0;
    for (let k = 0; k < nNodes; k++) {
      const o = compIdx[k] * 3;
      s += phi[o] * phi[o] + phi[o + 1] * phi[o + 1] + phi[o + 2] * phi[o + 2];
    }
    compNorm[j] = s;
  }

  const matrix: number[][] = Array.from({ length: nBase }, () => new Array(nComp).fill(0));
  for (let i = 0; i < nBase; i++) {
    const phiA = base.modeShapes[i];
    const nA = baseNorm[i];
    if (nA <= 1e-30) continue;
    for (let j = 0; j < nComp; j++) {
      const nB = compNorm[j];
      if (nB <= 1e-30) continue;
      const phiB = comp.modeShapes[j];
      let dot = 0;
      for (let k = 0; k < nNodes; k++) {
        const aO = baseIdx[k] * 3;
        const bO = compIdx[k] * 3;
        dot +=
          phiA[aO] * phiB[bO] +
          phiA[aO + 1] * phiB[bO + 1] +
          phiA[aO + 2] * phiB[bO + 2];
      }
      matrix[i][j] = (dot * dot) / (nA * nB);
    }
  }
  return matrix;
}

/**
 * Compare two FEA result versions using coordinate node matching + MAC greedy pairing.
 */
export function compareResults(
  base: FeaResult,
  comp: FeaResult,
  baseLabel: string,
  compLabel: string,
  options?: { tolerance?: number; minMac?: number },
): ComparisonResult {
  const baseSpec = getUnitSpec(base.units);
  const compSpec = getUnitSpec(comp.units);
  const unitsMismatch = Boolean(baseSpec && compSpec && baseSpec.id !== compSpec.id);
  const unitsUnknown = !baseSpec || !compSpec;

  const tolerance = options?.tolerance ?? defaultMatchToleranceForUnits(base.units);
  const minMac = options?.minMac ?? 0.5;
  const matchToleranceUnit = baseSpec ? baseSpec.length : (base.units?.length || "");

  // When comparing two known but different unit systems, convert comp node coordinates into base's length unit.
  let compCoordsForMatch = comp.mesh.nodeCoords;
  if (unitsMismatch && baseSpec && compSpec) {
    const scale = compSpec.lengthToM / baseSpec.lengthToM;
    compCoordsForMatch = new Float32Array(comp.mesh.nodeCoords.length);
    for (let i = 0; i < comp.mesh.nodeCoords.length; i++) {
      compCoordsForMatch[i] = comp.mesh.nodeCoords[i] * scale;
    }
  }

  const { baseIdx, compIdx } = matchNodesByCoords(
    base.mesh.nodeCoords,
    base.mesh.nodeCount,
    compCoordsForMatch,
    comp.mesh.nodeCount,
    tolerance,
  );

  const macMatrix = computeMacMatrix(base, comp, baseIdx, compIdx);

  // Greedy max-MAC bipartite matching (prefers global modes matching global modes first).
  type Candidate = { i: number; j: number; mac: number; score: number };
  const candidates: Candidate[] = [];
  for (let i = 0; i < base.modes.length; i++) {
    for (let j = 0; j < comp.modes.length; j++) {
      const mac = macMatrix[i][j];
      if (mac < minMac) continue;
      const sameGlobal = !base.modes[i].isLocal && !comp.modes[j].isLocal ? 0.05 : 0;
      const sameCat = base.modes[i].category === comp.modes[j].category ? 0.02 : 0;
      candidates.push({ i, j, mac, score: mac + sameGlobal + sameCat });
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  const usedBase = new Set<number>();
  const usedComp = new Set<number>();
  const pairs: ModePair[] = [];

  for (const c of candidates) {
    if (usedBase.has(c.i) || usedComp.has(c.j)) continue;
    usedBase.add(c.i);
    usedComp.add(c.j);
    const bm = base.modes[c.i];
    const cm = comp.modes[c.j];
    const deltaHz = cm.freqHz - bm.freqHz;
    const deltaPct = bm.freqHz > 0 ? (deltaHz / bm.freqHz) * 100 : 0;
    pairs.push({
      baseMode: bm,
      compMode: cm,
      freqBase: bm.freqHz,
      freqComp: cm.freqHz,
      deltaHz,
      deltaPct,
      mac: c.mac,
      category: bm.category,
    });
  }

  pairs.sort((a, b) => a.baseMode.freqHz - b.baseMode.freqHz);

  const unmatchedBase = base.modes.filter((_, i) => !usedBase.has(i));
  const unmatchedComp = comp.modes.filter((_, j) => !usedComp.has(j));

  const lastBase = base.modes[base.modes.length - 1];
  const lastComp = comp.modes[comp.modes.length - 1];

  const baseWeightRaw = base.selfWeight?.totalWeight ?? base.selfWeight?.totalWeightLbf;
  const compWeightRaw = comp.selfWeight?.totalWeight ?? comp.selfWeight?.totalWeightLbf;
  const baseRf3Raw = base.selfWeight?.reactionSumZ;
  const compRf3Raw = comp.selfWeight?.reactionSumZ;
  const baseMaxU3Raw = base.selfWeight?.maxU3Signed;
  const compMaxU3Raw = comp.selfWeight?.maxU3Signed;

  // Convert comparison values to base's unit system when both units are known and differ.
  // If either unit is unknown and we don't know they match, do not silently pretend they are comparable.
  const canCompareForces = !unitsUnknown;
  const convForce = (v?: number) =>
    v === undefined ? undefined : (unitsMismatch ? convertForceBetweenUnits(v, comp.units, base.units) ?? undefined : v);
  const convLen = (v?: number) =>
    v === undefined ? undefined : (unitsMismatch ? convertLengthBetweenUnits(v, comp.units, base.units) ?? undefined : v);

  return {
    baseLabel,
    compLabel,
    matchedNodeCount: baseIdx.length,
    baseNodeCount: base.mesh.nodeCount,
    compNodeCount: comp.mesh.nodeCount,
    matchTolerance: tolerance,
    matchToleranceUnit,
    unitsMismatch,
    unitsUnknown,
    pairs,
    unmatchedBase,
    unmatchedComp,
    macMatrix,
    baseGlobalIndices: base.modes.map((m, i) => (!m.isLocal ? i : -1)).filter((i) => i >= 0),
    compGlobalIndices: comp.modes.map((m, i) => (!m.isLocal ? i : -1)).filter((i) => i >= 0),
    summary: {
      baseLocalCount: base.modes.filter((m) => m.isLocal).length,
      compLocalCount: comp.modes.filter((m) => m.isLocal).length,
      baseLocalGirderCount: base.modes.filter((m) => m.isLocalGirder).length,
      compLocalGirderCount: comp.modes.filter((m) => m.isLocalGirder).length,
      baseCumEmX: lastBase?.cumEmRatioX ?? 0,
      baseCumEmY: lastBase?.cumEmRatioY ?? 0,
      baseCumEmZ: lastBase?.cumEmRatioZ ?? 0,
      compCumEmX: lastComp?.cumEmRatioX ?? 0,
      compCumEmY: lastComp?.cumEmRatioY ?? 0,
      compCumEmZ: lastComp?.cumEmRatioZ ?? 0,
      baseWeight: baseWeightRaw,
      compWeight: canCompareForces ? convForce(compWeightRaw) : undefined,
      baseRf3: baseRf3Raw,
      compRf3: canCompareForces ? convForce(compRf3Raw) : undefined,
      baseMaxU3: baseMaxU3Raw,
      compMaxU3: canCompareForces ? convLen(compMaxU3Raw) : undefined,
    },
  };
}
