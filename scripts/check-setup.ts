import assert from "node:assert/strict";
import { CoBuildAgent } from "../src/cobuild/agent";
import { localClaudeTransport, renderTranscript, stepSchema, toMessage } from "../src/cobuild/localClaude";
import {
  buildAtLeast, ConnectorError, detectSetupOs, expectedBuild,
  setupComponentOrder, type ConnectorClient, type ConnectorTools,
  type SetupComponent, type SetupComponentId, type SetupStatus,
} from "../src/setup/connector";
import { safeReturnPath, SetupRunner } from "../src/setup/runner";

const instant = { pollMs: 1, setupPollMs: 1, waitLimitMs: 50, sleep: async () => {} };
const tools = (patch: Partial<ConnectorTools> = {}): ConnectorTools => ({
  machine: "LAB-PC", python: "3.11", abaqus: true, claude: "ready", codex: "missing", build: expectedBuild, ...patch,
});

function setupStatus(
  overrides: Partial<Record<SetupComponentId, Partial<SetupComponent>>> = {},
  running = false,
): SetupStatus {
  return {
    running,
    components: setupComponentOrder.map((id) => ({
      id,
      state: "ready",
      version: "1.0.0",
      detail: null,
      repairable: true,
      ...overrides[id],
    })),
  };
}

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
    async setup(key) { calls.push("setup"); if (key !== "k") throw new ConnectorError("bad key", 403); return setupStatus(); },
    async repairComponent(key, id) { calls.push("repair:" + id); if (key !== "k") throw new ConnectorError("bad key", 403); return setupStatus({}, true); },
    async pickPluginFile(key) { calls.push("pickPlugin"); if (key !== "k") throw new ConnectorError("bad key", 403); return setupStatus(); },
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

assert.equal(detectSetupOs("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), "mac");
assert.equal(detectSetupOs("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "windows");
assert.equal(detectSetupOs("Linux x86_64", "Mozilla/5.0 (X11; Linux x86_64)"), "other");
assert.equal(detectSetupOs("iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"), "other");
assert.equal(detectSetupOs("MacIntel", "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)"), "other");

assert.equal(safeReturnPath("/projects?new=1"), "/projects?new=1");
assert.equal(safeReturnPath("/projects/task-1"), "/projects/task-1");
assert.equal(safeReturnPath("https://evil.example"), "/projects?new=1");
assert.equal(safeReturnPath("//evil.example"), "/projects?new=1");
assert.equal(safeReturnPath(null), "/projects?new=1");

// 1. Fresh install: nothing listening -> helper starts -> pair -> setup polls while installing -> Claude test passes.
// Abaqus is detected only and NOT solved automatically. Codex is NOT tested automatically.
{
  let setupCalls = 0;
  const { client, calls } = fakeClient({
    infoSequence: [null, null, expectedBuild],
    async setup(key) {
      calls.push("setup");
      if (key !== "k") throw new ConnectorError("bad key", 403);
      setupCalls++;
      return setupCalls === 1
        ? setupStatus({ pymupdf: { state: "installing" } }, true)
        : setupStatus();
    },
  });
  let saved = 0;
  const runner = new SetupRunner(client, { getKey: () => "", ...instant, save: () => saved++ });
  const seen: string[] = [];
  runner.subscribe(() => { const c = runner.getState().steps.connector; seen.push(c.status + ":" + c.code); });
  const result = await runner.run();
  assert.ok(seen.includes("action:missing"), "asks to install while nothing answers");
  assert.ok(result?.ready);
  assert.equal(saved, 1);
  assert.ok(setupCalls >= 2, "polls setup while installing");
  assert.ok(!calls.includes("abaqus"), "does not solve Abaqus automatically");
  assert.ok(!calls.includes("selftest:codex"), "does not test Codex automatically");
  assert.ok(calls.includes("selftest:claude"));
  const s = runner.getState().steps;
  assert.deepEqual(
    [s.connector.status, s.pair.status, s.components.status, s.ai.status, s.abaqus.status],
    ["ok", "ok", "ok", "ok", "ok"],
  );
  assert.equal(s.abaqus.code, "detected");
  // Separate trial solve button works without blocking readiness.
  await runner.testAbaqus();
  assert.ok(calls.includes("abaqus"));
  assert.equal(runner.getState().steps.abaqus.code, "solved");
}

// 2. Old helper (404 from /assistant/setup) falls back to the outdated path.
{
  const { client, calls } = fakeClient({
    async setup() { calls.push("setup:404"); return null; },
  });
  const runner = new SetupRunner(client, { getKey: () => "k", ...instant });
  const result = await runner.run();
  assert.equal(result?.ready, false);
  assert.equal(runner.getState().steps.connector.code, "outdated");
  assert.equal(runner.getState().steps.components.status, "fail");
  assert.ok(!calls.includes("selftest:claude"));
}

// 3. Pairing declined: stop there and do not touch setup, AI, or Abaqus.
{
  const { client, calls } = fakeClient({ async pair() { throw new ConnectorError("declined", 403); } });
  const runner = new SetupRunner(client, { getKey: () => "", ...instant });
  const result = await runner.run();
  assert.equal(result?.ready, false);
  assert.equal(runner.getState().steps.pair.status, "fail");
  assert.ok(!calls.some((c) => c === "setup" || c.startsWith("selftest") || c === "abaqus"));
}

// 4. Component failure + repair: pymupdf fails, user retries repair, polls until ready, continues to ready.
{
  let repaired = false;
  const { client, calls } = fakeClient({
    async setup() {
      calls.push("setup");
      return repaired
        ? setupStatus()
        : setupStatus({ pymupdf: { state: "failed", detail: "pip failed", repairable: true } });
    },
    async repairComponent(_key, id) {
      calls.push("repair:" + id);
      repaired = true;
      return setupStatus({ pymupdf: { state: "installing" } }, true);
    },
  });
  const runner = new SetupRunner(client, { getKey: () => "k", ...instant });
  const first = await runner.run();
  assert.equal(first?.ready, false);
  assert.equal(runner.getState().steps.components.status, "fail");
  await runner.repairComponent("pymupdf");
  assert.ok(calls.includes("repair:pymupdf"));
  assert.equal(runner.getState().steps.components.status, "ok");
  assert.equal(runner.getState().result?.ready, true);
}

// 5. Plugin needs_file -> pickPluginFile -> continues to ready.
{
  let picked = false;
  const { client, calls } = fakeClient({
    async setup() {
      calls.push("setup");
      return picked
        ? setupStatus()
        : setupStatus({ plugin: { state: "needs_file", detail: "No download source", repairable: false } });
    },
    async pickPluginFile() {
      calls.push("pickPlugin");
      picked = true;
      return setupStatus();
    },
  });
  const runner = new SetupRunner(client, { getKey: () => "k", ...instant });
  const first = await runner.run();
  assert.equal(first?.ready, false);
  assert.equal(runner.getState().steps.components.code, "needsFile");
  const err = await runner.pickPluginFile();
  assert.equal(err, null);
  assert.ok(calls.includes("pickPlugin"));
  assert.equal(runner.getState().result?.ready, true);
}

// 6. Signed out auto-starts Claude login and waits until signed in; no Abaqus is still ready.
{
  let signedIn = false;
  const { client, calls } = fakeClient({
    async tools(key) {
      calls.push("tools");
      if (key !== "k") throw new ConnectorError("x", 403);
      return tools({ claude: signedIn ? "ready" : "signedOut", abaqus: false });
    },
    async login(_key, agent) {
      calls.push("login:" + agent);
      setTimeout(() => { signedIn = true; }, 5);
    },
  });
  const runner = new SetupRunner(client, {
    getKey: () => "k",
    pollMs: 2,
    setupPollMs: 1,
    waitLimitMs: 5000,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  });
  const result = await runner.run();
  assert.ok(calls.includes("login:claude"), "starts Claude login automatically when signedOut");
  assert.equal(runner.getState().steps.ai.status, "ok");
  assert.equal(runner.getState().steps.abaqus.code, "notFound");
  assert.ok(result?.ready, "no Abaqus still ready");
}

// 7. A wrong answer or plan/usage-limit error from Claude is reported plainly with Retry and not ready.
{
  const { client } = fakeClient({
    async selfTest(_k, agent) {
      return { agent, ok: false, seconds: 9, version: "x", detail: "Your plan does not include Claude Code or usage limit was reached." };
    },
  });
  const runner = new SetupRunner(client, { getKey: () => "k", ...instant });
  const result = await runner.run();
  assert.equal(runner.getState().steps.ai.status, "fail");
  assert.equal(runner.getState().steps.ai.action, "retry");
  assert.match(runner.getState().steps.ai.detail ?? "", /usage limit/i);
  assert.equal(result?.ready, false);
}

// 7b. Transient network failures during polling retry and recover without leaving running:true.
{
  let setupErrors = 0;
  let toolsErrors = 0;
  const { client } = fakeClient({
    async setup() {
      if (setupErrors++ < 2) throw new TypeError("Failed to fetch");
      return setupStatus();
    },
    async tools(key) {
      if (key !== "k") throw new ConnectorError("bad key", 403);
      if (toolsErrors++ === 1) throw new TypeError("Network reset");
      return tools();
    },
  });
  const runner = new SetupRunner(client, { getKey: () => "k", ...instant, transientLimitMs: 10 });
  const result = await runner.run();
  assert.equal(result?.ready, true);
  assert.equal(runner.getState().running, false);
}

// 7c. Repeated failure past transientLimitMs ends in connectionLost with Retry and running:false.
{
  const { client } = fakeClient({
    async setup() { throw new TypeError("Failed to fetch"); },
  });
  const runner = new SetupRunner(client, { getKey: () => "k", ...instant, transientLimitMs: 3 });
  const result = await runner.run();
  assert.equal(result?.ready, false);
  assert.equal(runner.getState().running, false);
  assert.equal(runner.getState().steps.components.status, "fail");
  assert.equal(runner.getState().steps.components.code, "connectionLost");
  assert.equal(runner.getState().steps.components.action, "retry");
}

// 7d. Auto-login opens sign-in at most once across re-runs; reopenLogin explicitly triggers it again.
{
  let loginCalls = 0;
  const { client } = fakeClient({
    async tools(key) { if (key !== "k") throw new ConnectorError("x", 403); return tools({ claude: "signedOut" }); },
    async login() { loginCalls++; },
  });
  const runner = new SetupRunner(client, { getKey: () => "k", pollMs: 1, setupPollMs: 1, waitLimitMs: 2, transientLimitMs: 10, sleep: async () => {} });
  await runner.run();
  assert.equal(loginCalls, 1, "auto-login called once on first run");
  await runner.run(["ai"]);
  assert.equal(loginCalls, 1, "auto-login not repeated automatically on re-run");
  await runner.reopenLogin("claude");
  assert.equal(loginCalls, 2, "explicit reopenLogin triggers login");
}

// 7e. Unexpected exception in selfTest or run still ends cleanly with running:false and Retry.
{
  const { client } = fakeClient({
    async info() { return { version: 2, build: expectedBuild }; },
    async pair() { throw new Error("Boom unexpected"); },
  });
  const runner = new SetupRunner(client, { getKey: () => "", ...instant });
  const result = await runner.run();
  assert.equal(result?.ready, false);
  assert.equal(runner.getState().running, false);
  assert.equal(runner.getState().steps.pair.status, "fail");
}

// 8. Local Claude Code transport: request shape, and conversion of its JSON into tool calls.
{
  const sent: { url: string; body: { system: string; schema: typeof stepSchema; content: { type: string; text?: string }[] }; auth: string }[] = [];
  const replies = [
    {
      message: "Reading the drawings.",
      calls: [
        { name: "set_stage", input: { stage: "read", message: "Reading" } },
        { name: "ask_user", input: { topic: "slab", question: "LW or NW?", why: "S2.07 vs S3.07", options: [{ id: "lw", label: "LW" }, { id: "nw", label: "NW" }], sheets: ["S2.07"] } },
        { name: "set_stage", input: { stage: "cable", message: "must be skipped" } },
      ],
    },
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
