import assert from "node:assert/strict";
import { CoBuildAgent } from "../src/cobuild/agent";
import { localClaudeTransport, renderTranscript, stepSchema, toMessage } from "../src/cobuild/localClaude";
import { buildAtLeast, ConnectorError, expectedBuild, type ConnectorClient, type ConnectorTools } from "../src/setup/connector";
import { SetupRunner } from "../src/setup/runner";

const instant = { pollMs: 1, waitLimitMs: 50, sleep: async () => {} };
const tools = (patch: Partial<ConnectorTools> = {}): ConnectorTools => ({ machine: "LAB-PC", python: "3.11", abaqus: true, claude: "ready", codex: "missing", build: expectedBuild, ...patch });

function fakeClient(over: Partial<ConnectorClient> & { infoSequence?: (string | null | undefined)[] } = {}) {
  const calls: string[] = [];
  let infoIndex = 0;
  const seq = over.infoSequence ?? [expectedBuild];
  const client: ConnectorClient = {
    async info() {
      const build = seq[Math.min(infoIndex++, seq.length - 1)];
      calls.push("info");
      return build === null ? null : { version: 1, build: build ?? undefined };
    },
    async tools(key) { calls.push("tools"); if (key !== "k") throw new ConnectorError("bad key", 403); return tools(); },
    async pair() { calls.push("pair"); return "k"; },
    async login(_key, agent) { calls.push("login:" + agent); },
    async selfTest(_key, agent) { calls.push("selftest:" + agent); return { agent, ok: true, seconds: 3.2, version: "2.1.0" }; },
    async abaqusTest() { calls.push("abaqus"); return { frequencies: [4.1, 16.3, 36.9], seconds: 41 }; },
    ...over,
  };
  return { client, calls };
}

assert.ok(buildAtLeast("2026.12.2", "2026.12.2"));
assert.ok(buildAtLeast("2026.12.10", "2026.12.2"));
assert.ok(!buildAtLeast("2026.11.9", "2026.12.2"));
assert.ok(!buildAtLeast(undefined, "2026.12.2"));

// Fresh computer: nothing installed, then the installer runs; pairing, AI and Abaqus all pass.
{
  const { client, calls } = fakeClient({ infoSequence: [null, null, expectedBuild] });
  let saved = 0;
  const runner = new SetupRunner(client, { getKey: () => "", ...instant, save: () => saved++ });
  const seen: string[] = [];
  runner.subscribe(() => { const c = runner.getState().steps.connector; seen.push(c.status + ":" + c.code); });
  const result = await runner.run();
  assert.ok(seen.includes("action:missing"), "asks to install while nothing answers");
  assert.ok(result?.ready);
  assert.equal(saved, 1);
  assert.deepEqual(calls.filter((c) => c !== "info"), ["pair", "tools", "selftest:claude", "abaqus"]);
  const s = runner.getState().steps;
  assert.deepEqual([s.connector.status, s.pair.status, s.ai.status, s.abaqus.status], ["ok", "ok", "ok", "ok"]);
}

// Old connector (no build) asks for the new installer; an already paired browser is not paired again.
{
  const { client, calls } = fakeClient({ infoSequence: [undefined, undefined, expectedBuild] });
  const runner = new SetupRunner(client, { getKey: () => "k", ...instant });
  const seen = new Set<string>();
  runner.subscribe(() => seen.add(runner.getState().steps.connector.code));
  const result = await runner.run();
  assert.ok(seen.has("outdated"));
  assert.ok(result?.ready);
  assert.ok(!calls.includes("pair"));
}

// Pairing declined: stop there and do not touch the AI or Abaqus.
{
  const { client, calls } = fakeClient({ async pair() { throw new ConnectorError("declined", 403); } });
  const runner = new SetupRunner(client, { getKey: () => "", ...instant });
  const result = await runner.run();
  assert.equal(result?.ready, false);
  assert.equal(runner.getState().steps.pair.status, "fail");
  assert.ok(!calls.some((c) => c.startsWith("selftest") || c === "abaqus"));
}

// No signed-in AI and no Abaqus: warnings, not ready. Then sign in from the page and re-run the AI step only.
{
  let signedIn = false;
  const { client, calls } = fakeClient({
    async tools(key) { if (key !== "k") throw new ConnectorError("x", 403); return tools({ claude: signedIn ? "ready" : "signedOut", abaqus: false }); },
    async login() { calls.push("login"); },
  });
  const runner = new SetupRunner(client, { getKey: () => "k", ...instant });
  let result = await runner.run();
  assert.equal(result?.ready, false);
  assert.equal(runner.getState().steps.ai.code, "noAgent");
  assert.equal(runner.getState().steps.abaqus.code, "notFound");
  await runner.login("claude");
  setTimeout(() => { signedIn = true; }, 5);
  const slow = new SetupRunner(client, { getKey: () => "k", pollMs: 2, waitLimitMs: 5000, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
  await slow.login("claude");
  result = await slow.run(["ai"]);
  assert.equal(slow.getState().steps.ai.status, "ok");
  assert.equal(slow.getState().steps.abaqus.status, "idle", "the Abaqus step is not re-run");
  assert.ok(result?.ready);
}

// A wrong answer from the AI or an Abaqus licence error is reported as a failure with its message.
{
  const { client } = fakeClient({
    async selfTest(_k, agent) { return { agent, ok: false, seconds: 9, version: "x", detail: "The answer did not contain the test token." }; },
    async abaqusTest() { throw new ConnectorError("Abaqus solve failed.\nLicense server not available", 502); },
  });
  const runner = new SetupRunner(client, { getKey: () => "k", ...instant });
  const result = await runner.run();
  const s = runner.getState().steps;
  assert.equal(s.ai.status, "fail");
  assert.equal(s.abaqus.status, "fail");
  assert.match(s.abaqus.detail ?? "", /License/);
  assert.equal(result?.ready, false);
}

// Local Claude Code transport: request shape, and conversion of its JSON into tool calls.
{
  const sent: { url: string; body: { system: string; schema: typeof stepSchema; content: { type: string; text?: string }[] }; auth: string }[] = [];
  const replies = [
    { message: "Reading the drawings.", calls: [{ name: "set_stage", input: { stage: "read", message: "Reading" } },
      { name: "ask_user", input: { topic: "slab", question: "LW or NW?", why: "S2.07 vs S3.07", options: [{ id: "lw", label: "LW" }, { id: "nw", label: "NW" }], sheets: ["S2.07"] } },
      { name: "set_stage", input: { stage: "cable", message: "must be skipped" } }] },
    { message: "", calls: [{ name: "finish", input: { summary: "Done." } }] },
  ];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)), auth: String((init.headers as Record<string, string>).Authorization) });
    return new Response(JSON.stringify({ result: replies[sent.length - 1] }), { status: 200 });
  }) as unknown as typeof fetch;
  const agent = new CoBuildAgent(localClaudeTransport({ key: "k", locale: "en", pdf: { name: "d.pdf", data: "JVBERi0xLjQK" }, fetcher }), { locale: "en", stepDelayMs: 0, sleep: async () => {} });
  await agent.start();
  for (let i = 0; i < 50 && agent.getState().status === "running"; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(agent.getState().status, "awaiting_answer");
  assert.equal(sent[0].url, "http://127.0.0.1:8789/assistant/claude/turn");
  assert.equal(sent[0].auth, "Bearer k");
  assert.deepEqual(sent[0].body.content.map((b) => b.type), ["document", "text"]);
  assert.match(sent[0].body.system, /cannot call tools directly/);
  assert.ok(sent[0].body.schema.properties.calls.items.properties.name.enum.includes("ask_user"));
  await agent.answer({ optionId: "nw" });
  for (let i = 0; i < 50 && agent.getState().status === "running"; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(agent.getState().status, "done");
  const second = sent[1].body.content[1].text!;
  assert.match(second, /CALL lc1_1 ask_user/);
  assert.match(second, /RESULT lc1_1: \{"answer":"nw"/);
  assert.match(second, /RESULT lc1_2: Skipped/);
  assert.equal(toMessage({ message: "", calls: [] }, 9).content[0].type, "text");
  assert.equal(toMessage({ calls: [{ name: "finish", input: [1] }] }, 9).content[0].type, "tool_use");
  assert.match(renderTranscript([]), /Decide your next calls/);
}

console.log("check-setup: ok");
