export type ModeCategory =
  | "global-longitudinal"
  | "global-vertical"
  | "global-lateral"
  | "global-torsion"
  | "local-pier"
  | "local";

export type ModeDirection = "X" | "Y" | "Z" | "RZ/Y" | "RZ/Z" | "UR1" | "RZ" | "mixed";

export interface ModalMode {
  mode: number;
  freqHz: number;
  eigenvalue: number;
  genMass: number;
  emX: number;
  emY: number;
  emZ: number;
  emRx: number;
  emRy: number;
  emRz: number;
  emRatioX: number;
  emRatioY: number;
  emRatioZ: number;
  cumEmRatioX: number;
  cumEmRatioY: number;
  cumEmRatioZ: number;
  dominantGroup: string;
  dominantSePct: number;
  dominantKePct: number;
  secondGroup: string;
  secondSePct: number;
  category: ModeCategory;
  dominantDirection: ModeDirection;
  isLocal: boolean;
  isLocalGirder: boolean;
}

export interface SupportGroupSummary {
  ref: string;
  dofs: number[];
  nodeCount: number;
  xCenter: number;
  sumRf1: number;
  sumRf2: number;
  sumRf3: number;
  southRf3: number;
  centerRf3: number;
  northRf3: number;
  pctOfTotal: number;
}

export interface SelfWeightCheck {
  staCompleted: boolean;
  totalMass: number;
  elemMass: number;
  pointMass: number;
  gravity: number;
  /** Neutral total weight in model force units. */
  totalWeight: number;
  /** Legacy alias kept for backward compatibility (value is in model force units). */
  totalWeightLbf: number;
  reactionSumX: number;
  reactionSumY: number;
  reactionSumZ: number;
  rfZOverWeight: number;
  diffPct: number;
  passed: boolean;
  maxAbsU1: number;
  maxAbsU2: number;
  maxAbsU3: number;
  maxU3Signed: number;
  maxU3NodeLabel: number;
  maxU3Instance: string;
  maxU3Coords: [number, number, number];
  maxU: number;
  units?: string;
}

export type CheckStatus = "PASS" | "WARN" | "FAIL";

export interface ModelCheckItem {
  status: CheckStatus;
  title: string;
  details: string[];
}

export interface ModelCheckSummary {
  overall: CheckStatus;
  items: ModelCheckItem[];
  rawText: string;
}

export interface MeshData {
  nodeCount: number;
  nodeLabels: Int32Array;
  nodeInstances: string[];
  nodeInstanceIds: Uint16Array;
  /** Interleaved [x0, y0, z0, x1, y1, z1, ...] in model units. */
  nodeCoords: Float32Array;
  /** Pairs of node indices for line/beam elements (B31, etc.). */
  beamIndices: Uint32Array;
  /** Triples of node indices for shell triangles (S4R split into 2 tris). */
  shellTriIndices: Uint32Array;
  /** Pairs of node indices for shell boundary/edge outlines. */
  shellEdgeIndices: Uint32Array;
  /** Counts of original elements by category. */
  nBeams: number;
  nShells: number;
  nMass: number;
  bounds: {
    min: [number, number, number];
    max: [number, number, number];
    size: [number, number, number];
    center: [number, number, number];
    diag: number;
  };
}

export interface ResultManifestMeta {
  schema?: string;
  task?: string;
  run?: string;
  model?: string;
  modelVersion?: string;
  modelSha256?: string;
  source?: string;
  generatedAt?: string;
  solvedAt?: string;
  units?: string;
  gravity?: number;
  up?: string;
}

export interface FeaResult {
  schemaVersion: 1;
  bridgeName?: string;
  units: {
    system?: string;
    length: string;
    force: string;
    mass: string;
    gravity?: number;
    isUnknown?: boolean;
  };
  sourceVersion?: string;
  timestamp?: string;
  manifest?: ResultManifestMeta | null;
  totalMass: number;
  mesh: MeshData;
  modes: ModalMode[];
  /** One Float32Array(nodeCount * 3) per mode, aligned with modes[] index. */
  modeShapes: Float32Array[];
  /** Optional static self-weight displacement Float32Array(nodeCount * 3). */
  staticU?: Float32Array;
  selfWeight: SelfWeightCheck | null;
  supportGroups: SupportGroupSummary[];
  modelCheck: ModelCheckSummary | null;
  runSummary: {
    cpus?: number;
    requestedModes?: number;
    steps: { step: string; status: string }[];
  } | null;
  /** True only for synthetic fixtures/demos; never spoof real results. */
  isSynthetic?: boolean;
}

export interface StoredResultRecord {
  id: string;
  bridgeId: string;
  label: string;
  fileName: string;
  importedAt: string;
  sizeBytes?: number;
  storage?: "task" | "local";
  taskVersion?: string;
  modelFile?: string | null;
  modelSha256?: string | null;
  bindingStatus?: "bound" | "unbound";
  modelMatches?: boolean | null;
  source?: string;
  rawZip?: Uint8Array;
  result: FeaResult;
}

export interface ModePair {
  baseMode: ModalMode;
  compMode: ModalMode;
  freqBase: number;
  freqComp: number;
  deltaHz: number;
  deltaPct: number;
  mac: number;
  category: ModeCategory;
}

export interface ComparisonResult {
  baseLabel: string;
  compLabel: string;
  matchedNodeCount: number;
  baseNodeCount: number;
  compNodeCount: number;
  matchTolerance: number;
  matchToleranceUnit: string;
  unitsMismatch: boolean;
  unitsUnknown: boolean;
  pairs: ModePair[];
  unmatchedBase: ModalMode[];
  unmatchedComp: ModalMode[];
  /** Matrix [baseIdx][compIdx] for all modes in base & comp. */
  macMatrix: number[][];
  baseGlobalIndices: number[];
  compGlobalIndices: number[];
  summary: {
    baseLocalCount: number;
    compLocalCount: number;
    baseLocalGirderCount: number;
    compLocalGirderCount: number;
    baseCumEmX: number;
    baseCumEmY: number;
    baseCumEmZ: number;
    compCumEmX: number;
    compCumEmY: number;
    compCumEmZ: number;
    baseWeight?: number;
    compWeight?: number;
    baseRf3?: number;
    compRf3?: number;
    baseMaxU3?: number;
    compMaxU3?: number;
  };
}
