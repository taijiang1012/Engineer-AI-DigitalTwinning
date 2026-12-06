import { z } from "zod";

export const modeLabels = ["V1", "V2", "V3", "T1", "T2", "T3"] as const;
const frequency = z.number().positive();
const vector = z.array(z.number()).min(2).max(500);
const names = z.array(z.string().trim().min(1)).min(2).max(500)
  .refine((items) => new Set(items).size === items.length);
const measuredMode = z.object({
  label: z.enum(modeLabels),
  frequency_Hz: frequency,
  sensors: z.array(z.object({ name: z.string().trim().min(1), value: z.number() })).min(2).max(500),
});

export const measurementSchema = z.object({
  notes: z.string().optional(),
  modes: z.array(measuredMode).length(modeLabels.length),
}).superRefine(({ modes }, context) => {
  const issue = () => context.addIssue({ code: "custom", message: "Inconsistent measurement labels, channels, or mode shapes." });
  if (new Set(modes.map((m) => m.label)).size !== modeLabels.length) issue();
  const channelNames = new Set(modes[0]?.sensors.map((s) => s.name));
  for (const mode of modes) {
    if (mode.sensors.length !== channelNames.size
      || new Set(mode.sensors.map((s) => s.name)).size !== channelNames.size
      || mode.sensors.some((s) => !channelNames.has(s.name))
      || mode.sensors.every((s) => s.value === 0)) issue();
  }
});

export const simulatedModeSchema = z.object({
  mode: z.number().int().positive(),
  frequencyHz: frequency,
  values: vector,
  sensorParticipation: z.number().min(0).max(1.000001),
  deckSymmetry: z.number().min(0).max(1).nullable(),
});

export const simulationSchema = z.object({
  sensorNames: names,
  modes: z.array(simulatedModeSchema).min(1).max(10000),
}).superRefine(({ sensorNames, modes }, context) => {
  if (modes.some((m) => m.values.length !== sensorNames.length)
    || new Set(modes.map((m) => m.mode)).size !== modes.length)
    context.addIssue({ code: "custom", message: "Inconsistent solver mode IDs or channel count." });
});

export type Measurements = z.infer<typeof measurementSchema>;
export type Simulation = z.infer<typeof simulationSchema>;
type Label = (typeof modeLabels)[number];
type Match = {
  label: Label;
  mode: number;
  measuredHz: number;
  calculatedHz: number;
  relativeError: number;
  mac: number;
  passes: boolean;
  sensorParticipation: number;
  deckSymmetry: number;
};

function normalize(values: number[]) {
  const scale = Math.max(...values.map(Math.abs));
  if (!scale) return null;
  const scaled = values.map((value) => value / scale);
  const norm = Math.hypot(...scaled);
  return scaled.map((value) => value / norm);
}

export function compareModes(measured: Measurements, simulated: Simulation) {
  const map = new Map(simulated.sensorNames.map((name, index) => [name, index]));
  const targets = modeLabels.map((label) => {
    const mode = measured.modes.find((entry) => entry.label === label)!;
    const indices = mode.sensors.map((sensor) => map.get(sensor.name));
    return { mode, indices, direction: normalize(mode.sensors.map((sensor) => sensor.value))! };
  });
  if (targets.some((target) => target.indices.some((index) => index === undefined)))
    return { state: "mapping-mismatch" as const, matches: [] };
  if (simulated.modes.every((mode) => mode.deckSymmetry === null))
    return { state: "missing-deck-pairs" as const, matches: [] };

  type Assignment = { rows: Match[]; passed: number; cost: number };
  const states: Array<Assignment | undefined> = [];
  states[0] = { rows: [], passed: 0, cost: 0 };
  for (const candidate of simulated.modes) {
    const symmetry = candidate.deckSymmetry;
    if (symmetry === null || (symmetry < 0.8 && symmetry > 0.2) || candidate.sensorParticipation < 0.02) continue;
    const pairs = targets.map(({ mode, indices, direction }) => {
      if (mode.label.startsWith("V") !== (symmetry >= 0.8)) return undefined;
      const shape = normalize(indices.map((index) => candidate.values[index!]));
      if (!shape) return undefined;
      const dot = direction.reduce((sum, value, index) => sum + value * shape[index], 0);
      const mac = Math.min(1, dot * dot);
      const relativeError = (candidate.frequencyHz - mode.frequency_Hz) / mode.frequency_Hz;
      return { label: mode.label, measuredHz: mode.frequency_Hz, calculatedHz: candidate.frequencyHz,
        mode: candidate.mode, relativeError, mac, sensorParticipation: candidate.sensorParticipation,
        deckSymmetry: symmetry, passes: Math.abs(relativeError) < 0.05 && mac > 0.8 };
    });
    // Descending mask order lets each simulated mode enter an assignment only once.
    for (let mask = (1 << targets.length) - 1; mask >= 0; mask--) {
      const current = states[mask];
      if (!current) continue;
      pairs.forEach((row, index) => {
        if (!row || (mask & (1 << index))) return;
        const next = mask | (1 << index);
        const passed = Number(row.passes) + current.passed;
        const cost = 2 * (1 - row.mac) + Math.min(1e6, row.relativeError ** 2) + current.cost;
        const existing = states[next];
        if (!existing || passed > existing.passed || (passed === existing.passed && cost < existing.cost))
          states[next] = { rows: [...current.rows, row], passed, cost };
      });
    }
  }
  const best = states.reduce<Assignment>((best, candidate) => {
    if (!candidate) return best;
    return candidate.rows.length > best.rows.length
      || (candidate.rows.length === best.rows.length
        && (candidate.passed > best.passed || (candidate.passed === best.passed && candidate.cost < best.cost)))
      ? candidate : best;
  }, states[0]!);
  return { state: "compared" as const, matches: best.rows.sort((a, b) => modeLabels.indexOf(a.label) - modeLabels.indexOf(b.label)) };
}
