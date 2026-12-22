import assert from "node:assert/strict";
import { fixture } from "./relay-fixture";
import { hostAdvisor, joinAdvisor, type Transport } from "../src/calibration/relay";
import { startCycle, exampleInput, decide, adviceContext, type Cycle } from "../src/calibration/engine";
import { advance } from "../src/calibration/runner";

const sys = fixture();
const host = new AbortController();
const sig = AbortSignal.timeout(12000);
let created!: (value: string) => void;
const code = new Promise<string>((r) => {
  created = r;
});
let calls = 0;
let waitForPause: (() => void) | undefined;
const listening = hostAdvisor(
  "codex",
  async (agent, numbers) => {
    assert.equal(agent, "codex");
    assert.equal(numbers.synthetic, true);
    assert.equal(numbers.rounds[0].modes.length, 6);
    calls++;
    if (calls === 3) throw Error("private path on host");
    if (calls === 4)
      await new Promise<void>((resolve) => {
        waitForPause = resolve;
      });
    return { choice: 0, reason: "synthetic choice", watch: "check modes" };
  },
  host.signal,
  (_, key) => {
    if (key) created(key);
  },
  sys,
).catch((e) => {
  if (!host.signal.aborted) throw e;
});
const token = await code;
const open = sys.messages[0];
assert.equal((await sys.handle(open, "https://elsewhere.invalid")).status, 403);
assert.equal((await sys.handle({ ...open, path: "/calibration/jobs" })).status, 400);
assert.equal((await sys.handle({ ...open, action: "poll", token: "a".repeat(22) })).status, 410);
const peer = await joinAdvisor(token, sig, sys);
assert.equal(peer.agent, "codex");
await assert.rejects(joinAdvisor(token, sig, sys), /relay/);
assert.equal(calls, 0);
const input = { ...exampleInput("en"), remoteAdvisor: true, advisor: "codex" as const };
const start = startCycle(input, { key: "fixture", name: "cross-device" });
const step = (s: Cycle, advisor = peer) =>
  advance(
    s,
    sig,
    () => {},
    async () => {
      throw Error("Unexpected solver-side AI call");
    },
    async () => {},
    advisor,
  );
const baseline = await step(start);
const numeric = adviceContext(baseline);
assert.equal(baseline.phase, "advise");
assert.equal(JSON.stringify(baseline).includes(token), false);
await assert.rejects(
  advance(baseline, sig, () => {}),
  /relay/,
);
await assert.rejects(step(baseline, { ...peer, agent: "claude" }), /relay/);
await assert.rejects(peer.ask({ ...numeric, prompt: "unexpected" } as typeof numeric, sig), /relay/);
assert.equal(calls, 0);
const pending = await step(baseline);
assert.equal(pending.phase, "review");
assert.equal(pending.pending, undefined);
assert.equal(calls, 1);
let cycle = decide(pending, "series");
for (let i = 0; i < 8 && cycle.phase !== "passed"; i++) cycle = await step(cycle);
assert.equal(cycle.phase, "passed");
assert.equal(calls, 2);
assert.equal(cycle.rounds.length, 3);
assert.equal(cycle.rounds[2].passed, 6);
const wire = JSON.stringify(sys.messages);
for (const raw of [
  token.split(".")[1],
  "rounds",
  "synthetic choice",
  "candidates",
  "sensor",
  "calibration/advice",
  "Bearer",
])
  assert.ok(!wire.includes(raw));
const firstAsk = sys.messages.find((m) => m.action === "ask")!;
assert.equal((await sys.handle({ ...firstAsk, action: "answer" })).status, 409);
await assert.rejects(peer.ask(numeric, sig), /advisor-failed/);
assert.ok(!JSON.stringify(sys.messages).includes("private path"));
const pause = new AbortController();
const waiting = peer.ask(numeric, pause.signal);
while (!waitForPause) {
  sig.throwIfAborted();
  await new Promise((r) => setTimeout(r, 5));
}
pause.abort();
await assert.rejects(waiting);
waitForPause();
for (let i = 0; i < 4; i++) assert.equal((await peer.ask(numeric, sig)).choice, 0);
await assert.rejects(peer.ask(numeric, sig), /relay/);
assert.equal(calls, 8);
assert.equal(sys.db.prepare("SELECT packet FROM advisor_sessions").get()!.packet, null);
sys.db.exec("UPDATE advisor_sessions SET expires = 0");
assert.equal((await sys.handle({ ...open, action: "poll" })).status, 410);
host.abort();
await listening;
peer.close();
assert.equal(sys.db.prepare("SELECT COUNT(*) AS n FROM advisor_sessions").get()!.n, 0);
const corrupt = fixture();
const controller = new AbortController();
let used = false;
let resolveCode!: (value: string) => void;
const receive = new Promise<string>((r) => {
  resolveCode = r;
});
const process = hostAdvisor(
  "claude",
  async () => {
    used = true;
  },
  controller.signal,
  (_, c) => {
    if (c) resolveCode(c);
  },
  corrupt,
).catch(() => null);
const tampered: Transport = (m, s) =>
  corrupt.send(
    m.action === "join" ? { ...m, packet: (m.packet.startsWith("b") ? "a" : "b") + m.packet.slice(1) } : m,
    s,
  );
await assert.rejects(joinAdvisor(await receive, sig, { send: tampered, interval: 5 }), /relay/);
controller.abort();
await process;
assert.equal(used, false);
console.log(
  "PASS: encrypted advisor pairing, strict data boundary, approval, two automatic trials, pause, stale response, quota, expiry, tamper rejection.",
);
