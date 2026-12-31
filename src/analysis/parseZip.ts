import { unzipSync } from "fflate";
import { decodeUtf8, forEachCsvLine, parseCsvHeaderIndex, parseCsvObjects } from "./csv";
import { classifyModes, type EnergyGroupEntry, type RawParticipationRow } from "./classify";
import {
  UNKNOWN_UNIT_INFO,
  getUnitSpec,
  inferLegacyUnitsFromSelfWeight,
  resolveUnitSystem,
  unitInfoFromSpec,
  type UnitInfo,
} from "./units";
import type {
  CheckStatus,
  FeaResult,
  MeshData,
  ModelCheckItem,
  ModelCheckSummary,
  SelfWeightCheck,
  SupportGroupSummary,
} from "./types";

const WANTED_BASENAMES = new Set([
  "manifest.json",
  "modal_frequencies.csv",
  "modal_participation.csv",
  "modal_nodes.csv",
  "modal_elements.csv",
  "modal_shapes.csv",
  "modal_energy.csv",
  "meta.json",
  "model_info.json",
  "static_u.csv",
  "static_rf.csv",
  "static_summary.json",
  "selfweight_check.json",
  "run_summary.json",
  "model_check.txt",
]);

function normalizePath(raw: string): string {
  const s = raw.replace(/\\/g, "/").replace(/^\.?\//, "");
  const idx = s.indexOf("results/");
  return idx >= 0 ? s.slice(idx + "results/".length) : s;
}

function shouldExtract(fileName: string): boolean {
  const norm = normalizePath(fileName);
  const parts = norm.split("/");
  const base = parts[parts.length - 1];
  if (!WANTED_BASENAMES.has(base)) return false;
  // Avoid huge duplicate modal_nodes/elements/model_info under selfweight/ if present.
  if (norm.startsWith("selfweight/") && (base === "modal_nodes.csv" || base === "modal_elements.csv" || base === "modal_frequencies.csv" || base === "modal_shapes.csv" || base === "model_info.json")) {
    return false;
  }
  return true;
}

export function parseModelCheckText(text: string): ModelCheckSummary {
  const lines = text.split(/\r?\n/);
  let overall: CheckStatus = "PASS";
  const header = lines[0] ?? "";
  if (/\bFAIL\b/i.test(header)) overall = "FAIL";
  else if (/\bWARN\b/i.test(header)) overall = "WARN";

  const items: ModelCheckItem[] = [];
  let current: ModelCheckItem | null = null;

  for (const raw of lines) {
    const m = raw.match(/^\[(PASS|WARN|FAIL)\]\s*(.+)$/);
    if (m) {
      if (current) items.push(current);
      const status = m[1] as CheckStatus;
      if (status === "FAIL") overall = "FAIL";
      else if (status === "WARN" && overall === "PASS") overall = "WARN";
      current = { status, title: m[2].trim(), details: [] };
      continue;
    }
    const trimmed = raw.trim();
    if (current && trimmed) {
      current.details.push(trimmed.replace(/^-\s*/, ""));
    }
  }
  if (current) items.push(current);

  return { overall, items, rawText: text };
}

interface RawSupportDef {
  ref: string;
  dofs?: number[];
  nodes: [string, number][];
}

function parseMesh(
  nodesCsv: string,
  elementsCsv: string,
): { mesh: MeshData; nodeIndexMap: Map<string, number> } {
  const nodeIndexMap = new Map<string, number>();
  const instanceMap = new Map<string, number>();
  const nodeInstances: string[] = [];

  const labels: number[] = [];
  const instIds: number[] = [];
  const coords: number[] = [];

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  let nh: Record<string, number> | null = null;
  forEachCsvLine(nodesCsv, (line, idx) => {
    if (idx === 0) {
      nh = parseCsvHeaderIndex(line);
      return;
    }
    if (!nh) return;
    const c = line.split(",");
    const inst = (c[nh.instance_name] ?? "").trim();
    const label = Number(c[nh.node_label]);
    const x = Number(c[nh.x]);
    const y = Number(c[nh.y]);
    const z = Number(c[nh.z]);
    if (!Number.isFinite(label) || !Number.isFinite(x)) return;

    let iid = instanceMap.get(inst);
    if (iid === undefined) {
      iid = nodeInstances.length;
      instanceMap.set(inst, iid);
      nodeInstances.push(inst);
    }

    const nodeIdx = labels.length;
    nodeIndexMap.set(`${inst}:${label}`, nodeIdx);
    labels.push(label);
    instIds.push(iid);
    coords.push(x, y, z);

    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  });

  if (labels.length === 0) {
    minX = minY = minZ = 0;
    maxX = maxY = maxZ = 1;
  }

  const beamIdx: number[] = [];
  const shellTriIdx: number[] = [];
  const shellEdgeIdx: number[] = [];
  const edgeSeen = new Set<number>();
  const nodeCount = labels.length;

  const pushEdge = (a: number, b: number) => {
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    // Fast unique key safe up to ~1M nodes using float64 integer range.
    const key = lo * 1_048_576 + hi;
    if (nodeCount < 1_048_576) {
      if (edgeSeen.has(key)) return;
      edgeSeen.add(key);
    }
    shellEdgeIdx.push(lo, hi);
  };

  let nBeams = 0;
  let nShells = 0;
  let nMass = 0;

  let eh: Record<string, number> | null = null;
  forEachCsvLine(elementsCsv, (line, idx) => {
    if (idx === 0) {
      eh = parseCsvHeaderIndex(line);
      return;
    }
    if (!eh) return;
    const c = line.split(",");
    const inst = (c[eh.instance_name] ?? "").trim();
    const type = (c[eh.element_type] ?? "").trim().toUpperCase();
    if (type.startsWith("MASS") || type === "ROTARYI") {
      nMass++;
      return;
    }
    const rawNodes = (c[eh.nodes] ?? "").trim().split(/\s+/);
    const nIdx: number[] = [];
    for (let k = 0; k < rawNodes.length; k++) {
      const ni = nodeIndexMap.get(`${inst}:${rawNodes[k]}`);
      if (ni !== undefined) nIdx.push(ni);
    }

    if (nIdx.length === 2 || type.startsWith("B") || type.startsWith("T") || type.startsWith("CONN")) {
      if (nIdx.length >= 2) {
        beamIdx.push(nIdx[0], nIdx[1]);
        nBeams++;
      }
    } else if (nIdx.length === 3) {
      shellTriIdx.push(nIdx[0], nIdx[1], nIdx[2]);
      pushEdge(nIdx[0], nIdx[1]);
      pushEdge(nIdx[1], nIdx[2]);
      pushEdge(nIdx[2], nIdx[0]);
      nShells++;
    } else if (nIdx.length >= 4) {
      shellTriIdx.push(nIdx[0], nIdx[1], nIdx[2]);
      shellTriIdx.push(nIdx[0], nIdx[2], nIdx[3]);
      pushEdge(nIdx[0], nIdx[1]);
      pushEdge(nIdx[1], nIdx[2]);
      pushEdge(nIdx[2], nIdx[3]);
      pushEdge(nIdx[3], nIdx[0]);
      nShells++;
    }
  });

  const sx = maxX - minX;
  const sy = maxY - minY;
  const sz = maxZ - minZ;

  return {
    nodeIndexMap,
    mesh: {
      nodeCount,
      nodeLabels: Int32Array.from(labels),
      nodeInstances,
      nodeInstanceIds: Uint16Array.from(instIds),
      nodeCoords: Float32Array.from(coords),
      beamIndices: Uint32Array.from(beamIdx),
      shellTriIndices: Uint32Array.from(shellTriIdx),
      shellEdgeIndices: Uint32Array.from(shellEdgeIdx),
      nBeams,
      nShells,
      nMass,
      bounds: {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        size: [sx, sy, sz],
        center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
        diag: Math.hypot(sx, sy, sz) || 1,
      },
    },
  };
}

function buildSupportGroups(
  rfCsv: string | undefined,
  supportsDef: RawSupportDef[] | undefined,
  nodeIndexMap: Map<string, number>,
  nodeCoords: Float32Array,
  units: UnitInfo,
): SupportGroupSummary[] {
  if (!rfCsv) return [];
  const rows = parseCsvObjects(rfCsv);
  if (rows.length === 0) return [];

  const nodeToRef = new Map<string, { ref: string; dofs: number[] }>();
  if (supportsDef) {
    for (const s of supportsDef) {
      for (const [inst, label] of s.nodes) {
        nodeToRef.set(`${inst}:${label}`, { ref: s.ref, dofs: s.dofs ?? [] });
      }
    }
  }

  type Acc = {
    ref: string;
    dofs: number[];
    nodeCount: number;
    xSum: number;
    rf1: number;
    rf2: number;
    rf3: number;
    south: number;
    center: number;
    north: number;
  };
  const groups = new Map<string, Acc>();
  let totalRf3 = 0;

  for (const r of rows) {
    const inst = r.instance_name ?? "";
    const label = Number(r.node_label);
    const rf1 = Number(r.RF1) || 0;
    const rf2 = Number(r.RF2) || 0;
    const rf3 = Number(r.RF3) || 0;
    totalRf3 += rf3;

    const ni = nodeIndexMap.get(`${inst}:${label}`);
    const x = ni !== undefined ? nodeCoords[ni * 3] : 0;
    const y = ni !== undefined ? nodeCoords[ni * 3 + 1] : 0;

    const assigned = nodeToRef.get(`${inst}:${label}`);
    const uSpec = getUnitSpec(units);
    const ref =
      assigned?.ref ??
      (uSpec
        ? `X=${Math.round(x * uSpec.coordToDisplay)}${uSpec.displayCoordUnit}`
        : `X=${Math.round(x)}`);
    const dofs = assigned?.dofs ?? [];

    let acc = groups.get(ref);
    if (!acc) {
      acc = { ref, dofs, nodeCount: 0, xSum: 0, rf1: 0, rf2: 0, rf3: 0, south: 0, center: 0, north: 0 };
      groups.set(ref, acc);
    }
    acc.nodeCount++;
    acc.xSum += x;
    acc.rf1 += rf1;
    acc.rf2 += rf2;
    acc.rf3 += rf3;
    if (y < -1) acc.south += rf3;
    else if (y > 1) acc.north += rf3;
    else acc.center += rf3;
  }

  const denom = totalRf3 || 1;
  return [...groups.values()]
    .map((a) => ({
      ref: a.ref,
      dofs: a.dofs,
      nodeCount: a.nodeCount,
      xCenter: a.nodeCount > 0 ? a.xSum / a.nodeCount : 0,
      sumRf1: a.rf1,
      sumRf2: a.rf2,
      sumRf3: a.rf3,
      southRf3: a.south,
      centerRf3: a.center,
      northRf3: a.north,
      pctOfTotal: (a.rf3 / denom) * 100,
    }))
    .sort((a, b) => a.xCenter - b.xCenter);
}

/**
 * Parse an extracted map of relative file paths -> UTF-8 byte arrays into a compact FeaResult.
 * Shared between browser zip upload and Node test scripts.
 */
export function parseResultFiles(files: Record<string, Uint8Array>): FeaResult {
  const byNorm = new Map<string, Uint8Array>();
  for (const [k, v] of Object.entries(files)) {
    byNorm.set(normalizePath(k), v);
  }
  const readText = (rel: string): string | undefined => {
    const bytes = byNorm.get(rel);
    return bytes ? decodeUtf8(bytes) : undefined;
  };
  const readJson = <T = any>(rel: string): T | undefined => {
    const t = readText(rel);
    if (!t) return undefined;
    return JSON.parse(t) as T;
  };

  const nodesCsv = readText("modal/modal_nodes.csv");
  const elementsCsv = readText("modal/modal_elements.csv");
  if (!nodesCsv || !elementsCsv) {
    throw new Error("缺少 modal/modal_nodes.csv 或 modal/modal_elements.csv");
  }

  const { mesh, nodeIndexMap } = parseMesh(nodesCsv, elementsCsv);

  const meta = readJson<any>("modal/meta.json");
  const modelInfo = readJson<any>("modal/model_info.json");
  const swJson = readJson<any>("selfweight/selfweight_check.json");
  const staticSumJson = readJson<any>("selfweight/static_summary.json");
  const runSumJson = readJson<any>("run_summary.json");
  let rawManifest: any = null;
  try {
    rawManifest = readJson<any>("manifest.json");
  } catch {
    rawManifest = null;
  }
  const manifest = rawManifest && typeof rawManifest === "object"
    ? {
        schema: typeof rawManifest.schema === "string" ? rawManifest.schema : undefined,
        task: typeof rawManifest.task === "string" ? rawManifest.task : undefined,
        run: typeof rawManifest.run === "string" ? rawManifest.run : undefined,
        model: typeof rawManifest.model === "string" ? rawManifest.model : undefined,
        modelVersion: typeof rawManifest.model_version === "string" ? rawManifest.model_version : undefined,
        modelSha256: typeof rawManifest.model_sha256 === "string" ? rawManifest.model_sha256 : undefined,
        source: typeof rawManifest.source === "string" ? rawManifest.source : undefined,
        generatedAt: typeof rawManifest.generated_at === "string" ? rawManifest.generated_at : undefined,
        solvedAt: typeof rawManifest.solved_at === "string" ? rawManifest.solved_at : undefined,
        units: typeof rawManifest.units === "string" ? rawManifest.units : undefined,
        gravity: typeof rawManifest.gravity === "number" && Number.isFinite(rawManifest.gravity) ? rawManifest.gravity : undefined,
        up: typeof rawManifest.up === "string" ? rawManifest.up : undefined,
      }
    : null;

  // Determine unit system: manifest first, then legacy Fairmount g_in_lbf_s≈386.089, otherwise unknown (never guess).
  const manifestSpec = resolveUnitSystem(rawManifest?.units);
  const resolvedSpec = manifestSpec ?? inferLegacyUnitsFromSelfWeight(swJson);
  const resolvedGravity =
    manifestSpec && typeof manifest?.gravity === "number" && manifest.gravity > 0
      ? manifest.gravity
      : typeof swJson?.gravity === "number" && swJson.gravity > 0
        ? swJson.gravity
        : typeof swJson?.weight_estimate?.gravity === "number" && swJson.weight_estimate.gravity > 0
          ? swJson.weight_estimate.gravity
          : undefined;
  const units: UnitInfo = resolvedSpec
    ? unitInfoFromSpec(resolvedSpec, resolvedGravity)
    : UNKNOWN_UNIT_INFO;

  const checkTxt = readText("model_check.txt");

  // Participation & frequencies
  const freqCsv = readText("modal/modal_frequencies.csv");
  const partCsv = readText("modal/modal_participation.csv");
  const energyCsv = readText("modal/modal_energy.csv");

  const participation: RawParticipationRow[] = [];
  if (partCsv) {
    const rows = parseCsvObjects(partCsv);
    for (const r of rows) {
      const mode = Number(r.mode_number);
      if (!Number.isFinite(mode)) continue;
      participation.push({
        mode,
        eigenvalue: Number(r.eigenvalue) || 0,
        freqHz: Number(r.freq_hz) || 0,
        genMass: Number(r.gen_mass) || 1,
        emX: Number(r.em_x) || 0,
        emY: Number(r.em_y) || 0,
        emZ: Number(r.em_z) || 0,
        emRx: Number(r.em_rx) || 0,
        emRy: Number(r.em_ry) || 0,
        emRz: Number(r.em_rz) || 0,
      });
    }
  } else if (freqCsv) {
    const rows = parseCsvObjects(freqCsv);
    for (const r of rows) {
      const mode = Number(r.mode_number);
      if (!Number.isFinite(mode)) continue;
      participation.push({
        mode,
        eigenvalue: 0,
        freqHz: Number(r.frequency_hz) || 0,
        genMass: 1,
        emX: 0, emY: 0, emZ: 0, emRx: 0, emRy: 0, emRz: 0,
      });
    }
  }

  // Energy by mode
  const energyByMode = new Map<number, EnergyGroupEntry[]>();
  if (energyCsv) {
    let eh: Record<string, number> | null = null;
    forEachCsvLine(energyCsv, (line, idx) => {
      if (idx === 0) {
        eh = parseCsvHeaderIndex(line);
        return;
      }
      if (!eh) return;
      const c = line.split(",");
      const mode = Number(c[eh.mode_number]);
      if (!Number.isFinite(mode)) return;
      const group = (c[eh.group] ?? "").trim();
      const strainEnergy = Number(c[eh.strain_energy]) || 0;
      const kineticEnergy = Number(c[eh.kinetic_energy]) || 0;
      let list = energyByMode.get(mode);
      if (!list) {
        list = [];
        energyByMode.set(mode, list);
      }
      list.push({ group, strainEnergy, kineticEnergy });
    });
  }

  const totalMass: number =
    swJson?.weight_estimate?.total_mass ||
    runSumJson?.steps?.find((s: any) => s.step === "modal")?.dat_summary?.effective_mass_sum?.X ||
    1;

  const modes = classifyModes(participation, energyByMode, totalMass);
  const modeIdxByNumber = new Map<number, number>();
  modes.forEach((m, idx) => modeIdxByNumber.set(m.mode, idx));

  // Mode shapes: one Float32Array(nodeCount * 3) per mode
  const modeShapes: Float32Array[] = modes.map(() => new Float32Array(mesh.nodeCount * 3));
  const shapesCsv = readText("modal/modal_shapes.csv");
  if (shapesCsv) {
    let sh: Record<string, number> | null = null;
    forEachCsvLine(shapesCsv, (line, idx) => {
      if (idx === 0) {
        sh = parseCsvHeaderIndex(line);
        return;
      }
      if (!sh) return;
      const c = line.split(",");
      const modeNum = Number(c[sh.mode_number]);
      const mIdx = modeIdxByNumber.get(modeNum);
      if (mIdx === undefined) return;
      const inst = (c[sh.instance_name] ?? "").trim();
      const label = (c[sh.node_label] ?? "").trim();
      const nIdx = nodeIndexMap.get(`${inst}:${label}`);
      if (nIdx === undefined) return;
      const arr = modeShapes[mIdx];
      arr[nIdx * 3] = Number(c[sh.U1]) || 0;
      arr[nIdx * 3 + 1] = Number(c[sh.U2]) || 0;
      arr[nIdx * 3 + 2] = Number(c[sh.U3]) || 0;
    });
  }

  // Static displacements
  let staticU: Float32Array | undefined;
  let maxU3Signed = 0;
  let maxU3NodeLabel = 0;
  let maxU3Instance = "";
  let maxU3Coords: [number, number, number] = [0, 0, 0];
  let maxAbsU1 = 0;
  let maxAbsU2 = 0;
  let maxAbsU3 = 0;
  let maxU = 0;

  const staticUCsv = readText("selfweight/static_u.csv");
  if (staticUCsv) {
    staticU = new Float32Array(mesh.nodeCount * 3);
    let uh: Record<string, number> | null = null;
    forEachCsvLine(staticUCsv, (line, idx) => {
      if (idx === 0) {
        uh = parseCsvHeaderIndex(line);
        return;
      }
      if (!uh) return;
      const c = line.split(",");
      const inst = (c[uh.instance_name] ?? "").trim();
      const labelStr = (c[uh.node_label] ?? "").trim();
      const nIdx = nodeIndexMap.get(`${inst}:${labelStr}`);
      if (nIdx === undefined) return;
      const u1 = Number(c[uh.U1]) || 0;
      const u2 = Number(c[uh.U2]) || 0;
      const u3 = Number(c[uh.U3]) || 0;
      staticU![nIdx * 3] = u1;
      staticU![nIdx * 3 + 1] = u2;
      staticU![nIdx * 3 + 2] = u3;
      const mag = Math.hypot(u1, u2, u3);
      if (Math.abs(u1) > maxAbsU1) maxAbsU1 = Math.abs(u1);
      if (Math.abs(u2) > maxAbsU2) maxAbsU2 = Math.abs(u2);
      if (Math.abs(u3) > maxAbsU3) {
        maxAbsU3 = Math.abs(u3);
        maxU3Signed = u3;
        maxU3NodeLabel = Number(labelStr);
        maxU3Instance = inst;
        maxU3Coords = [
          mesh.nodeCoords[nIdx * 3],
          mesh.nodeCoords[nIdx * 3 + 1],
          mesh.nodeCoords[nIdx * 3 + 2],
        ];
      }
      if (mag > maxU) maxU = mag;
    });
  }

  let selfWeight: SelfWeightCheck | null = null;
  if (swJson) {
    const we = swJson.weight_estimate ?? {};
    const ss = swJson.static_summary ?? staticSumJson ?? {};
    const reactionFallback = swJson.reaction_sum_z ?? swJson.reaction_sum_z_lbf ?? 0;
    const rSum = ss.reaction_sum ?? [0, 0, reactionFallback];
    const ratio = Number(swJson.rf_z_over_weight ?? 0);
    const diffPct = Number(swJson.diff_pct ?? (ratio - 1) * 100);
    const totalWeightVal = Number(swJson.total_weight ?? we.total_weight ?? we.total_weight_lbf ?? 0);
    const gravityVal = Number(swJson.gravity ?? we.gravity ?? we.g_in_lbf_s ?? units.gravity ?? 0);
    const reactionSumZVal = Number(swJson.reaction_sum_z ?? swJson.reaction_sum_z_lbf ?? rSum[2] ?? 0);
    selfWeight = {
      staCompleted: Boolean(swJson.sta_completed),
      totalMass: Number(we.total_mass ?? totalMass),
      elemMass: Number(we.elem_mass ?? 0),
      pointMass: Number(we.point_mass ?? 0),
      gravity: gravityVal,
      totalWeight: totalWeightVal,
      totalWeightLbf: totalWeightVal,
      reactionSumX: Number(rSum[0] ?? 0),
      reactionSumY: Number(rSum[1] ?? 0),
      reactionSumZ: reactionSumZVal,
      rfZOverWeight: ratio,
      diffPct,
      passed: Math.abs(diffPct) < 1.0 && Boolean(swJson.sta_completed),
      maxAbsU1: maxAbsU1 || Number(ss.max_abs_u?.[0] ?? 0),
      maxAbsU2: maxAbsU2 || Number(ss.max_abs_u?.[1] ?? 0),
      maxAbsU3: maxAbsU3 || Number(ss.max_abs_u?.[2] ?? 0),
      maxU3Signed: maxU3Signed || -Number(ss.max_abs_u?.[2] ?? 0),
      maxU3NodeLabel,
      maxU3Instance,
      maxU3Coords,
      maxU: maxU || Number(ss.max_u ?? 0),
      units: units.isUnknown ? undefined : String(units.system ?? ""),
    };
  }

  const supportGroups = buildSupportGroups(
    readText("selfweight/static_rf.csv"),
    modelInfo?.supports,
    nodeIndexMap,
    mesh.nodeCoords,
    units,
  );

  const modelCheck = checkTxt ? parseModelCheckText(checkTxt) : null;

  const runSummary = runSumJson
    ? {
        cpus: runSumJson.cpus,
        requestedModes: runSumJson.modes,
        steps: Array.isArray(runSumJson.steps)
          ? runSumJson.steps.map((s: any) => ({ step: String(s.step), status: String(s.status) }))
          : [],
      }
    : null;

  return {
    schemaVersion: 1,
    bridgeName: meta?.job ?? undefined,
    units,
    sourceVersion: meta?.version ?? manifest?.modelVersion ?? undefined,
    timestamp: runSumJson?.timestamp ?? manifest?.solvedAt ?? meta?.created ?? undefined,
    manifest,
    totalMass,
    mesh,
    modes,
    modeShapes,
    staticU,
    selfWeight,
    supportGroups,
    modelCheck,
    runSummary,
  };
}

/** Unzip and parse an Abaqus results-*.zip file in browser or Node. */
export function parseResultsZip(zipBytes: Uint8Array): FeaResult {
  const extracted = unzipSync(zipBytes, {
    filter: (file) => shouldExtract(file.name),
  });
  return parseResultFiles(extracted);
}
