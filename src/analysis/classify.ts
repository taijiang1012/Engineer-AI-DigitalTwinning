import type { ModalMode, ModeCategory, ModeDirection } from "./types";

export interface RawParticipationRow {
  mode: number;
  eigenvalue: number;
  freqHz: number;
  genMass: number;
  emX: number;
  emY: number;
  emZ: number;
  emRx: number;
  emRy: number;
  emRz: number;
}

export interface EnergyGroupEntry {
  group: string;
  strainEnergy: number;
  kineticEnergy: number;
}

function isPierGroup(group: string): boolean {
  const g = group.toUpperCase();
  return g === "M12" || g === "M13" || g.includes("PIER") || g.includes("PYLON");
}

function isPointMassGroup(group: string): boolean {
  return /^N\d+_M\d+/i.test(group);
}

/**
 * Classify modes based on effective mass ratios and strain energy distribution,
 * matching the engineering rules documented in REPORT.md without hardcoding mode numbers.
 */
export function classifyModes(
  participation: RawParticipationRow[],
  energyByMode: Map<number, EnergyGroupEntry[]>,
  totalMass: number,
): ModalMode[] {
  const sorted = [...participation].sort((a, b) => a.mode - b.mode);
  const safeMass = totalMass > 0 ? totalMass : 1;

  let cumX = 0;
  let cumY = 0;
  let cumZ = 0;

  return sorted.map((p) => {
    const emRatioX = p.emX / safeMass;
    const emRatioY = p.emY / safeMass;
    const emRatioZ = p.emZ / safeMass;
    const emTotal = emRatioX + emRatioY + emRatioZ;

    cumX += emRatioX;
    cumY += emRatioY;
    cumZ += emRatioZ;

    const rawEnergy = energyByMode.get(p.mode) ?? [];
    // Compute total strain energy and kinetic energy across structural groups.
    const structural = rawEnergy.filter((e) => !isPointMassGroup(e.group));
    const entries = structural.length > 0 ? structural : rawEnergy;
    const totalSe = entries.reduce((s, e) => s + Math.max(0, e.strainEnergy), 0) || 1;
    const totalKe = rawEnergy.reduce((s, e) => s + Math.max(0, e.kineticEnergy), 0) || 1;

    const bySe = [...entries].sort((a, b) => b.strainEnergy - a.strainEnergy);
    const dom = bySe[0];
    const sec = bySe[1];
    const dominantGroup = dom?.group ?? "—";
    const dominantSePct = dom ? (Math.max(0, dom.strainEnergy) / totalSe) * 100 : 0;
    const dominantKePct = dom ? (Math.max(0, dom.kineticEnergy) / totalKe) * 100 : 0;
    const secondGroup = sec?.group ?? "—";
    const secondSePct = sec ? (Math.max(0, sec.strainEnergy) / totalSe) * 100 : 0;

    let category: ModeCategory;
    let dominantDirection: ModeDirection;
    let isLocal = false;
    let isLocalGirder = false;

    const concentrated = dominantSePct >= 85;
    const domPier = isPierGroup(dominantGroup);
    const hasSignificantRotX = p.emRx > 1e5 && p.emRx > p.emRy * 10;
    const hasSignificantRotZ = p.emRz > 1e5 && p.emRz > p.emRy * 5;

    if (emRatioX >= 0.30) {
      // Major global longitudinal drift (e.g., M1 = 49.9% X)
      category = "global-longitudinal";
      dominantDirection = "X";
    } else if (concentrated && domPier && emRatioX < 0.25 && emRatioY < 0.05 && emRatioZ < 0.05) {
      // Local pier / pylon mode (e.g., M10, M27, M39, M40, M41)
      category = "local-pier";
      isLocal = true;
      if (emRatioX >= 0.05) dominantDirection = "X";
      else if (emRatioY >= 0.0005 || (p.emRy < p.emRz && p.emRx > p.emRy)) dominantDirection = "Y";
      else if (p.emRz > p.emRx && p.emRz > p.emRy) dominantDirection = "RZ";
      else dominantDirection = "Y";
    } else if (concentrated && !domPier && emTotal < 0.05) {
      // Local girder torsion / member mode (e.g., M2–M9, M11–M26, ..., M38 coupled, M59–M60)
      category = "local";
      isLocal = true;
      isLocalGirder = true;
      dominantDirection = emRatioY >= 0.005 ? "Y" : "UR1";
    } else if (emRatioZ >= 0.02 && emRatioZ >= emRatioY && emRatioZ >= emRatioX) {
      // Global vertical bending (e.g., M29, M58)
      category = "global-vertical";
      dominantDirection = "Z";
    } else if (emRatioY >= 0.20) {
      // Global lateral bending (e.g., M36 = 25.3% Y)
      category = "global-lateral";
      dominantDirection = "Y";
    } else if (hasSignificantRotX || hasSignificantRotZ || (emRatioY >= 0.05 && dominantSePct < 60)) {
      // Global torsion or coupled torsion-lateral (e.g., M28, M56, M57)
      category = "global-torsion";
      dominantDirection = emRatioY >= 0.05 ? "RZ/Y" : "RZ/Z";
    } else if (emRatioX >= 0.05 && emRatioX >= emRatioY && emRatioX >= emRatioZ) {
      category = "global-longitudinal";
      dominantDirection = "X";
    } else if (emRatioY >= 0.01) {
      category = "global-lateral";
      dominantDirection = "Y";
    } else {
      category = "local";
      isLocal = true;
      isLocalGirder = !domPier;
      dominantDirection = "UR1";
    }

    return {
      mode: p.mode,
      freqHz: p.freqHz,
      eigenvalue: p.eigenvalue,
      genMass: p.genMass,
      emX: p.emX,
      emY: p.emY,
      emZ: p.emZ,
      emRx: p.emRx,
      emRy: p.emRy,
      emRz: p.emRz,
      emRatioX,
      emRatioY,
      emRatioZ,
      cumEmRatioX: cumX,
      cumEmRatioY: cumY,
      cumEmRatioZ: cumZ,
      dominantGroup,
      dominantSePct,
      dominantKePct,
      secondGroup,
      secondSePct,
      category,
      dominantDirection,
      isLocal,
      isLocalGirder,
    };
  });
}

export const CATEGORY_LABELS_ZH: Record<ModeCategory, string> = {
  "global-longitudinal": "整体纵向",
  "global-vertical": "整体竖弯",
  "global-lateral": "整体横弯",
  "global-torsion": "整体扭转",
  "local-pier": "局部-桥墩",
  local: "局部振型",
};

export const CATEGORY_LABELS_EN: Record<ModeCategory, string> = {
  "global-longitudinal": "Global Longitudinal",
  "global-vertical": "Global Vertical",
  "global-lateral": "Global Lateral",
  "global-torsion": "Global Torsion",
  "local-pier": "Local Pier",
  local: "Local Mode",
};
