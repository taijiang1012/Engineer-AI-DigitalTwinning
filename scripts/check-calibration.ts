import assert from "node:assert/strict";
import {
  startCycle,
  pause,
  resume,
  decide,
  solved,
  proposed,
  exampleSolution,
  exampleInput,
  numericAdvice,
  bestRound,
  stop,
  adviceContext,
  type Cycle,
} from "../src/calibration/engine";
import { advance, contextSchema, jobBody } from "../src/calibration/runner";

const connectorCase = {
  source: "a".repeat(64), deck: "case.inp", materials: { TEST: 1000 }, mapping: "",
  channels: ["Left", "Right"], pairs: 1, edgePairs: [[0, 1]], measured: null,
  nodes: [1, 2].map(node => ({ node, dof: "U3", instance: "" })),
};
const context = (overrides: Partial<typeof connectorCase>) => contextSchema.safeParse({
  abaqus: true, machine: "fixture", codex: false, claude: false, case: { ...connectorCase, ...overrides },
}).success;
assert.ok(context({}));
assert.ok(!context({ nodes: connectorCase.nodes.slice(1) }));
assert.ok(!context({ channels: ["L", "L"] }));
assert.ok(!context({ edgePairs: [[0, 0]] }));
assert.ok(!context({ edgePairs: [[0, 2]] }));
assert.ok(!context({ pairs: 2 }));

const scope = { key: "trial", name: "Test fixture", version: 2 };
const input = exampleInput("zh-CN");
const start = () => startCycle(structuredClone(input), scope);
const solve = (s: Cycle, k = s.pending!.value) => solved(s, { job: s.pending!.job, solution: exampleSolution(k) });
const first = solve(start());
assert.equal(first.phase, "advise");
assert.equal(first.rounds[0].passed, 0);
const waiting = proposed(first, numericAdvice(first));
assert.equal(waiting.phase, "review");
assert.equal(waiting.pending, undefined);
assert.equal(waiting.proposals[0].value, 1060);
assert.throws(() => decide(waiting, "auto"), /approval/);
assert.throws(() => proposed(first, { choice: 4, reason: "a", watch: "b" }));
assert.equal(proposed(first, { choice: -1, reason: "review", watch: "uncertain" }).reason, "agent");
assert.equal(decide(waiting, "rejected").reason, "rejected");
assert.equal(decide(waiting, "rejected").pending, undefined);
assert.throws(() => solve(stop(waiting, "cancelled")));
const once = decide(waiting, "once");
assert.throws(() => decide(once, "series"));
assert.equal(proposed(solve(once), numericAdvice(solve(once))).phase, "review");
const series = decide(waiting, "series");
const restored = resume(pause(JSON.parse(JSON.stringify(series))));
assert.equal(restored.pending?.job, series.pending?.job);
assert.equal(restored.automatic, false);
const r1 = solve(series);
const next = proposed(r1, numericAdvice(r1));
assert.equal(next.pending?.approval, "auto");
assert.equal(next.phase, "solve");
const passed = solve(next);
assert.equal(passed.rounds.length, 3);
assert.equal(passed.phase, "passed");
assert.equal(passed.rounds[2].passed, 6);
assert.equal(passed.pending, undefined);
assert.deepEqual(passed.rounds[0], first.rounds[0]);
assert.equal(bestRound(passed)?.index, 2);
assert.equal(solve(start(), 1190).phase, "passed");
assert.throws(() => startCycle({ ...input, lower: 700 }, scope));
assert.throws(() => startCycle({ ...input, limit: 9 }, scope));
assert.throws(() => startCycle({ ...input, channels: ["wrong"] }, scope));
assert.throws(() => solved(series, { job: "wrong", solution: exampleSolution(1000) }), /wrong-job/);
const mismatch = exampleSolution(1000);
mismatch.sensorNames.reverse();
assert.throws(() => solved(series, { job: series.pending!.job, solution: mismatch }), /mapping/);
const missing = exampleSolution(1000);
missing.modes = missing.modes.filter((m) => m.deckSymmetry === 1);
assert.equal(solved(series, { job: series.pending!.job, solution: missing }).reason, "unmatched");
let limited = solve(startCycle({ ...input, limit: 1 }, scope));
limited = solve(decide(proposed(limited, numericAdvice(limited)), "series"));
assert.equal(limited.reason, "limit");
let flat = series;
for (let i = 1; i <= 3; i++) {
  flat = solve(flat, 1000);
  if (i < 3) flat = proposed(flat, numericAdvice(flat));
}
assert.equal(flat.reason, "stalled");
assert.equal(bestRound(flat)?.index, 0);
const info = JSON.stringify(adviceContext(first));
assert.ok(!info.includes("sensor") && !info.includes("file") && !info.includes("trial"));
const ac = new AbortController();
const nosleep = async () => {};
let httpCalls = 0;
const fixture = await advance(
  start(),
  ac.signal,
  undefinedStage,
  async () => {
    httpCalls++;
    return {};
  },
  nosleep,
);
function undefinedStage() {}
assert.equal(fixture.phase, "advise");
assert.equal(httpCalls, 0);
await assert.rejects(jobBody(start()), /approval/);
const real = startCycle({ ...input, origin: "abaqus" }, scope);
const body = await jobBody(real);
await assert.rejects(
  advance(
    real,
    ac.signal,
    undefinedStage,
    async (path) =>
      path === "/calibration/jobs"
        ? { id: body.id }
        : {
            id: body.id,
            status: "completed",
            stage: "complete",
            events: ["solve"],
            result: { folder: "test", decision: { calibration: { ...body, value: 42 } }, ...exampleSolution(1000) },
          },
    nosleep,
  ),
  /wrong-job/,
);
ac.abort();
await assert.rejects(
  advance(
    real,
    ac.signal,
    undefinedStage,
    async () => {
      throw Error("should not run");
    },
    nosleep,
  ),
  { name: "AbortError" },
);
console.log(
  "PASS: bounded calibration, engineer decisions, fresh receipts, mode screening, pause/resume, best round, convergence and stop conditions.",
);
