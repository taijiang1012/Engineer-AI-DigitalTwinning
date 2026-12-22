// Invoked by check-calibration-connector.py against a temporary loopback connector.
import assert from "node:assert/strict";
import { exampleInput, startCycle, decide, adviceContext, proposed, type Cycle } from "../src/calibration/engine";
import { advance, jobBody, type Request } from "../src/calibration/runner";
const endpoint = process.env.P1_LOCAL_PORT!;
assert.match(endpoint, /^\d+$/);
const key = process.env.P1_TEST_KEY!;
const ac = new AbortController();
const request: Request = async (path, signal, body) => {
  const response = await fetch("http://127.0.0.1:" + endpoint + path, {
    method: body ? "POST" : "GET",
    signal,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw Error(response.status + " " + (await response.text()));
  if (path.endsWith("/inp") || path.endsWith("/cae")) return response.text();
  return response.json();
};
const ctx = (await request("/calibration/context", ac.signal)) as { case: { source: string } };
const realAI = process.env.P1_LIVE_CODEX === "1";
const test = exampleInput("zh-CN");
const s = startCycle(
  { ...test, material: "TEST", origin: "abaqus", source: ctx.case.source, advisor: realAI ? "codex" : "claude" },
  { key: "fixture", name: "synthetic" },
);
const send: Request = async (path, sig, b) => {
  if (path === "/calibration/advice" && b) {
    // Flag this independent fixture as synthetic even for an opt-in CLI test.
    const payload = structuredClone(b) as { context: { synthetic: boolean } };
    payload.context.synthetic = true;
    return request(path, sig, payload);
  }
  return request(path, sig, b);
};
const step = (s: Cycle) =>
  advance(
    s,
    ac.signal,
    () => {},
    send,
    async () => {
      await new Promise((r) => setTimeout(r, 25));
    },
  );
const posted = await jobBody(s);
await assert.rejects(request("/calibration/jobs", ac.signal, { ...posted, confirmed: false }), /400/);
await assert.rejects(request("/calibration/jobs", ac.signal, { ...posted, source: "f".repeat(64) }), /400/);
await assert.rejects(request("/calibration/jobs", ac.signal, { ...posted, value: 1050 }), /400/);
let cycle = await step(s);
assert.equal(cycle.phase, "advise");
assert.deepEqual(await request("/calibration/jobs", ac.signal, posted), { id: posted.id });
await assert.rejects(request("/calibration/jobs", ac.signal, { ...posted, id: "a".repeat(32) }), /409/);
await assert.rejects(
  request("/calibration/advice", ac.signal, {
    agent: "codex",
    context: { ...adviceContext(cycle), prompt: "invalid" },
  }),
  /400/,
);
cycle = await step(cycle);
console.log("Review", cycle.proposals[0]?.reason, cycle.failure ?? "");
assert.equal(cycle.phase, "review");
assert.equal(cycle.rounds.length, 1);
cycle = decide(cycle, "series");
const request1 = await jobBody(cycle);
await assert.rejects(request("/calibration/jobs", ac.signal, { ...request1, approval: "auto" }), /400/);
await assert.rejects(request("/calibration/jobs", ac.signal, { ...request1, value: 1100 }), /400/);
await assert.rejects(request("/calibration/jobs", ac.signal, { ...request1, measurementId: "a".repeat(64) }), /400/);
for (let iter = 0; iter < 15 && (cycle.phase === "advise" || cycle.phase === "solve"); iter++) {
  cycle = await step(cycle);
  console.log(cycle.phase, cycle.rounds.at(-1)?.value, cycle.rounds.at(-1)?.passed, cycle.failure ?? "");
}
assert.equal(cycle.phase, "passed");
assert.ok(cycle.rounds.length >= 3);
assert.ok(cycle.proposals.slice(1).every((p) => p.decision === "auto"));
for (const r of cycle.rounds) {
  assert.deepEqual(r.artifacts, ["inp", "cae"]);
  const deck = await request("/jobs/" + r.job + "/artifacts/inp", ac.signal);
  assert.ok(String(deck).includes("\n" + r.value + ", 0.3"));
}
console.log(
  "PASS: local HTTP → synthetic solver → advisor → approval → automatic trials → six matched modes → archived files. No actual Abaqus solve.",
);
