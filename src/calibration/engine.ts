import {
  compareModes,
  measurementSchema,
  modeLabels,
  simulationSchema,
  type Measurements,
  type Simulation,
} from "../projects/modalCalibration";
import { z } from "zod";

export type Advisor = "codex" | "claude" | "numeric";
export type Origin = "abaqus" | "example";
export type Language = "zh-CN" | "en";
export type Scope = { key: string; name: string; version?: number; fingerprint?: string };
export type Input = {
  sourceOfMeasurements?: "project" | "upload" | "connector";
  origin: Origin;
  source: string;
  deck: string;
  mapping: string;
  channels: string[];
  measured: Measurements;
  file: string;
  material: string;
  original: number;
  lower: number;
  upper: number;
  limit: number;
  advisor: Advisor;
  remoteAdvisor?: boolean;
  locale: Language;
};
export type Phase = "solve" | "advise" | "review" | "passed" | "stopped" | "paused" | "failed";
type Report = ReturnType<typeof compareModes>;
export type Round = {
  index: number;
  value: number;
  job: string;
  at: number;
  solution: Simulation;
  report: Report;
  score: number;
  passed: number;
  folder?: string;
  artifacts?: ("cae" | "inp")[];
  caeWarning?: boolean;
};
export type Proposal = {
  from: number;
  value: number;
  advisor: Advisor;
  reason: string;
  watch: string;
  at: number;
  decision?: "once" | "series" | "auto" | "rejected";
  decidedAt?: number;
};
export type Reason = "unmatched" | "limit" | "stalled" | "bounds" | "rejected" | "agent" | "cancelled" | "changed";
export type Cycle = {
  id: string;
  scope: Scope;
  input: Input;
  phase: Phase;
  started: number;
  rounds: Round[];
  proposals: Proposal[];
  automatic: boolean;
  pending?: { job: string; value: number; approval: "baseline" | "once" | "series" | "auto" };
  reason?: Reason;
  failure?: string;
  pausedFrom?: "solve" | "advise";
  stage?: string;
};
export const adviceSchema = z
  .object({
    choice: z.number().int().min(-1).max(2),
    reason: z.string().trim().min(1).max(600),
    watch: z.string().trim().min(1).max(400),
  })
  .strict();
export type Advice = z.infer<typeof adviceSchema>;
export type SolveResult = {
  job: string;
  solution: Simulation;
  folder?: string;
  artifacts?: ("cae" | "inp")[];
  caeWarning?: boolean;
};
export const newId = () => crypto.randomUUID().replaceAll("-", "");
const roundValue = (value: number) => Number(value.toPrecision(11));
export const bestRound = (s: Cycle) =>
  s.rounds.reduce<Round | undefined>(
    (best, r) =>
      !best || r.passed > best.passed || (r.passed === best.passed && r.score < best.score - 1e-8) ? r : best,
    undefined,
  );
export function startCycle(input: Input, scope: Scope): Cycle {
  if (input.remoteAdvisor && input.advisor === "numeric") throw Error("relay");
  const { lower, upper, original, limit, channels } = input;
  const measured = measurementSchema.parse(input.measured);
  if (
    !input.source ||
    !input.material ||
    ![lower, upper, original].every(Number.isFinite) ||
    !(
      original > 0 &&
      lower >= original * 0.8 - 1e-9 &&
      lower < original &&
      upper > original &&
      upper <= original * 1.2 + 1e-9
    ) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 8
  )
    throw Error("bounds");
  if (
    new Set(channels).size !== channels.length ||
    measured.modes.some((m) => m.sensors.some((sensor) => !channels.includes(sensor.name)))
  )
    throw Error("mapping");
  return {
    id: newId(),
    scope,
    input: { ...input, measured },
    started: Date.now(),
    rounds: [],
    proposals: [],
    automatic: false,
    phase: "solve",
    pending: { job: newId(), value: original, approval: "baseline" },
    stage: "queued",
  };
}
export function stop(s: Cycle, reason: Reason): Cycle {
  return { ...s, phase: "stopped", automatic: false, reason, stage: undefined, pending: undefined };
}
// A pause never starts a new job. The same ID is reused to check a running
// solver on resume, including when the original POST response was lost.
export function pause(s: Cycle): Cycle {
  if (s.phase !== "solve" && s.phase !== "advise") return s;
  return { ...s, phase: "paused", pausedFrom: s.phase, automatic: false };
}
export function resume(s: Cycle): Cycle {
  if (s.phase !== "paused" || !s.pausedFrom) return s;
  return { ...s, phase: s.pausedFrom, pausedFrom: undefined, failure: undefined, automatic: false };
}
export function solved(s: Cycle, result: SolveResult): Cycle {
  if (s.phase !== "solve" || !s.pending || result.job !== s.pending.job) throw Error("wrong-job");
  const solution = simulationSchema.parse(result.solution);
  if (
    solution.sensorNames.length !== s.input.channels.length ||
    solution.sensorNames.some((n, i) => n !== s.input.channels[i])
  )
    throw Error("mapping");
  const report = compareModes(s.input.measured, solution);
  const passed = report.matches.filter((m) => m.passes).length;
  const score =
    report.matches.reduce((sum, m) => sum + (m.relativeError / 0.05) ** 2 + ((1 - m.mac) / 0.2) ** 2, 0) +
    100 * (6 - report.matches.length);
  if (!Number.isFinite(score)) throw Error("invalid-result");
  const row: Round = {
    ...result,
    solution,
    report,
    passed,
    score,
    index: s.rounds.length,
    at: Date.now(),
    value: s.pending.value,
  };
  const next: Cycle = { ...s, rounds: [...s.rounds, row], phase: "advise", pending: undefined, stage: undefined };
  if (report.state !== "compared" || report.matches.length !== modeLabels.length) return stop(next, "unmatched");
  if (passed === 6) return { ...next, phase: "passed", automatic: false };
  if (row.index >= s.input.limit) return stop(next, "limit");
  if (row.index - bestRound(next)!.index >= 3) return stop(next, "stalled");
  if (!candidates(next).length) return stop(next, "bounds");
  return next;
}

// A one-parameter, bounded local search. For the first step use sqrt(E)
// only as an initial sensitivity estimate. Replace it with the observed
// log-frequency slope when the matched mode family has a second solve.
export function candidates(s: Cycle): number[] {
  const base = bestRound(s);
  if (!base || base.report.matches.length !== 6 || base.passed === 6) return [];
  const { lower, upper, original } = s.input;
  const others = s.rounds
    .filter((r) => r !== base)
    .sort((a, b) => Math.abs(a.value - base.value) - Math.abs(b.value - base.value));
  let gx = 0,
    h = 0;
  for (const m of base.report.matches) {
    const other = others[0];
    const n = other?.report.matches.find((mm) => mm.label === m.label);
    const slope =
      n && Math.min(n.mac, m.mac) > 0.75
        ? Math.log(n.calculatedHz / m.calculatedHz) / Math.log(other.value / base.value)
        : 0.5;
    if (!Number.isFinite(slope) || Math.abs(slope) > 2) continue;
    const weight = m.mac * (m.passes ? 0.4 : 1);
    gx += weight * slope * Math.log(m.measuredHz / m.calculatedHz);
    h += weight * slope * slope;
  }
  const step = 0.06 / 2 ** Math.max(0, s.rounds.length - 1 - base.index);
  const sign = gx >= 0 ? 1 : -1;
  const target = h > 1e-7 ? Math.exp(gx / h) - 1 : step * sign;
  const choices = [
    Math.min(step, Math.max(-step, target)),
    step * sign,
    step * 0.5 * sign,
    -step * 0.5 * sign,
    -step * sign,
  ];
  const out: number[] = [];
  for (const delta of choices) {
    const v = roundValue(Math.max(lower, Math.min(upper, base.value * (1 + delta))));
    if (v < lower || v > upper || Math.abs(v / base.value - 1) > 0.060000001) continue;
    if ([...s.rounds.map((r) => r.value), ...out].some((x) => Math.abs(x - v) < original * 0.0002)) continue;
    out.push(v);
  }
  return out.slice(0, 3);
}
export function adviceContext(s: Cycle) {
  const { input } = s;
  const base = bestRound(s)!;
  return {
    language: input.locale,
    synthetic: input.origin === "example",
    base: base.index,
    candidates: candidates(s).map((v) => Number((v / input.original).toFixed(8))),
    rounds: s.rounds.map((r) => ({
      factor: Number((r.value / input.original).toFixed(8)),
      modes: r.report.matches.map((m) => [Number((m.relativeError * 100).toFixed(5)), Number(m.mac.toFixed(6))]),
    })),
  };
}
export function numericAdvice(s: Cycle): Advice {
  const best = bestRound(s)!;
  const weak = [...best.report.matches].sort((a, b) => Math.abs(b.relativeError) - Math.abs(a.relativeError))[0];
  const en = s.input.locale === "en";
  const observed = s.rounds.length > 1;
  const reason = en
    ? observed
      ? "Use the observed frequency response to test the next bounded change."
      : "Start with a stiffness sensitivity estimate and verify it in the next solve."
    : observed
      ? "根据已计算轮次的频率响应，在授权范围内试算下一步。"
      : "先按刚度敏感性估计试算方向，用下一次求解检验。";
  return {
    choice: 0,
    reason: weak.label + " " + (weak.relativeError * 100).toFixed(2) + "% · " + reason,
    watch: en ? "Recheck all six MACs and mode identities after solving." : "复算后需重新核对六阶 MAC 和模态配对。",
  };
}
export function proposed(s: Cycle, response: unknown): Cycle {
  if (s.phase !== "advise") throw Error("unexpected");
  const { choice, reason, watch } = adviceSchema.parse(response);
  const base = bestRound(s)!;
  if (choice === -1) return { ...stop(s, "agent"), failure: reason + " " + watch };
  const value = candidates(s)[choice];
  if (!value) throw Error("choice");
  const proposal: Proposal = { from: base.index, value, advisor: s.input.advisor, reason, watch, at: Date.now() };
  const next: Cycle = { ...s, phase: "review", proposals: [...s.proposals, proposal] };
  return s.automatic ? decide(next, "auto") : next;
}
export function decide(s: Cycle, choice: NonNullable<Proposal["decision"]>): Cycle {
  const p = s.proposals.at(-1);
  if (
    s.phase !== "review" ||
    !p ||
    p.decision ||
    s.pending ||
    s.rounds.length > s.input.limit ||
    p.from !== bestRound(s)?.index ||
    !candidates(s).includes(p.value) ||
    (choice === "auto" && !s.automatic)
  )
    throw Error("approval");
  const proposals = [...s.proposals.slice(0, -1), { ...p, decision: choice, decidedAt: Date.now() }];
  if (choice === "rejected") return stop({ ...s, proposals }, "rejected");
  return {
    ...s,
    proposals,
    automatic: choice !== "once",
    phase: "solve",
    stage: "queued",
    pending: { job: newId(), value: p.value, approval: choice },
  };
}

// Explicit synthetic fixture, independent of any uploaded measurements or FE model.
// Four lumped masses on each of two coupled, fixed-end spring chains. For each
// spatial order the two edges move either together or in opposite directions.
export function exampleSolution(stiffness: number): Simulation {
  const sensorNames = Array.from({ length: 8 }, (_, j) => (j % 2 ? "W" : "E") + (1 + Math.floor(j / 2)) + "V");
  const modes = Array.from({ length: 8 }, (_, i) => {
    const k = (i % 4) + 1,
      twist = i >= 4;
    const values = sensorNames.map(
      (_, j) => Math.sin(((1 + Math.floor(j / 2)) * k * Math.PI) / 5) * (twist && j % 2 ? -1 : 1),
    );
    return {
      mode: i + 1,
      frequencyHz: Math.sqrt(stiffness * (4 * Math.sin((k * Math.PI) / 10) ** 2 + (twist ? 0.36 : 0))) / (2 * Math.PI),
      values,
      sensorParticipation: 0.6,
      deckSymmetry: twist ? 0 : 1,
    };
  })
    .sort((a, b) => a.frequencyHz - b.frequencyHz)
    .map((r, i) => ({ ...r, mode: i + 1 }));
  return { sensorNames, modes };
}
export function exampleInput(locale: Language): Input {
  const test = exampleSolution(1190);
  return {
    origin: "example",
    source: "coupled-chains-v1",
    deck: "2 × 4",
    material: "K",
    original: 1000,
    lower: 800,
    upper: 1200,
    limit: 5,
    mapping: "",
    advisor: "numeric",
    locale,
    channels: test.sensorNames,
    file: "synthetic",
    measured: {
      modes: modeLabels.map((label, i) => {
        const m = test.modes.filter((r) => r.deckSymmetry === (i < 3 ? 1 : 0))[i % 3];
        return {
          label,
          frequency_Hz: m.frequencyHz,
          sensors: test.sensorNames.map((name, j) => ({ name, value: m.values[j] })),
        };
      }),
    },
  };
}
