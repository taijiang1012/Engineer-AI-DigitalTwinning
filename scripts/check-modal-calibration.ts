import assert from "node:assert/strict";
import { compareModes, measurementSchema, modeLabels, simulationSchema } from "../src/projects/modalCalibration";

const sensorNames = ["E1V", "W1V", "E2V", "W2V"];
const vectors = [[1, 1, 1, 1], [1, 1, -1, -1], [1, 1, 3, 3], [1, -1, 1, -1], [1, -1, -1, 1], [1, -1, 3, -3]];
const calculated = vectors.map((values, index) => ({
  mode: index + 1,
  frequencyHz: 10 + index,
  values,
  sensorParticipation: 0.2,
  deckSymmetry: index < 3 ? 1 : 0,
}));
const measuredSource = {
  modes: modeLabels.map((label, index) => ({
    label, frequency_Hz: calculated[index].frequencyHz,
    sensors: [...sensorNames].reverse().map((name) => ({ name, value: -12 * vectors[index][sensorNames.indexOf(name)] })),
  })),
};
const measured = measurementSchema.parse(measuredSource);
const solved = simulationSchema.parse({ sensorNames, modes: [...calculated, {
  ...calculated[0], mode: 99, frequencyHz: 10, sensorParticipation: 0.001,
}] });
const compare = compareModes(measured, solved);
assert.equal(compare.state, "compared");
assert.deepEqual(compare.matches.map((row) => row.mode), [1, 2, 3, 4, 5, 6]);
assert.ok(compare.matches.every((row) => row.passes && row.mac > 0.9999));
const typeMissing = compareModes(measured, { ...solved, modes: solved.modes.filter((mode) => mode.deckSymmetry === 1) });
assert.equal(typeMissing.matches.length, 3);
assert.equal(compareModes(measured, { ...solved, sensorNames: ["A", "B", "C", "D"] }).state, "mapping-mismatch");
assert.equal(compareModes(measured, { ...solved, modes: solved.modes.map((mode) => ({ ...mode, deckSymmetry: null })) }).state, "missing-deck-pairs");
const unacceptableFrequency = compareModes(measured, { ...solved, modes: [
  { ...calculated[0], frequencyHz: 10.5 },
] });
assert.equal(unacceptableFrequency.matches.find((row) => row.label === "V1")?.passes, false);
assert.equal(measurementSchema.safeParse({ modes: measuredSource.modes.slice(1) }).success, false);
console.log("PASS: six unique pairings, name-based reorder, sign/scale-invariant MAC, strict frequency limit, low-motion/type screening, and invalid data handling.");
