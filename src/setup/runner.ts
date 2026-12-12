import {
  buildAtLeast, ConnectorError, expectedBuild, type AbaqusTest, type AgentName, type AgentStatus,
  type ConnectorClient, type ConnectorTools, type SelfTest,
} from "./connector";

// One-click setup: runs the checks in order and only stops for what a person has to do
// (run the installer, approve pairing on the computer, sign in). Each check is real:
// the AI step sends a question and checks the answer, the Abaqus step solves a small model.

export type StepId = "connector" | "pair" | "ai" | "abaqus";
export type StepStatus = "idle" | "running" | "action" | "ok" | "warn" | "fail";
export type Action = "install" | "update" | "approve" | "login" | "retry";
export type Step = { status: StepStatus; code: string; detail?: string; action?: Action };

export type SetupResult = {
  at: string;
  build?: string;
  machine?: string;
  agents: Partial<Record<AgentName, SelfTest | { agent: AgentName; ok: false; status: AgentStatus; detail?: string }>>;
  abaqus?: AbaqusTest | { ok: false; detail: string };
  ready: boolean;
};

export type SetupState = {
  running: boolean;
  steps: Record<StepId, Step>;
  tools?: ConnectorTools;
  result?: SetupResult;
};

export const stepOrder: StepId[] = ["connector", "pair", "ai", "abaqus"];
const storageKey = "engineer-ai.setup.v1";

export function savedSetup(): SetupResult | undefined {
  try { return JSON.parse(localStorage.getItem(storageKey) || "null") ?? undefined; } catch { return undefined; }
}

const idle = (): Record<StepId, Step> => ({
  connector: { status: "idle", code: "" }, pair: { status: "idle", code: "" },
  ai: { status: "idle", code: "" }, abaqus: { status: "idle", code: "" },
});

export class SetupRunner {
  private state: SetupState = { running: false, steps: idle() };
  private listeners = new Set<() => void>();
  private generation = 0;
  private loginWanted?: AgentName;

  constructor(
    private client: ConnectorClient,
    private options: { getKey: () => string; pollMs?: number; waitLimitMs?: number; sleep?: (ms: number) => Promise<void>; save?: (r: SetupResult) => void } ,
  ) {}

  getState = () => this.state;
  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  private emit(patch: Partial<SetupState>) { this.state = { ...this.state, ...patch }; this.listeners.forEach((l) => l()); }
  private step(id: StepId, step: Step) { this.emit({ steps: { ...this.state.steps, [id]: step } }); }
  private sleep(ms: number) { return this.options.sleep ? this.options.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms)); }

  cancel() { this.generation++; this.emit({ running: false }); }

  /** Asked from the UI: start the CLI's own sign-in; the AI step keeps polling until it is done. */
  async login(agent: AgentName) {
    this.loginWanted = agent;
    await this.client.login(this.options.getKey(), agent);
  }

  async run(only?: StepId[]) {
    const gen = ++this.generation;
    const live = () => gen === this.generation;
    const want = (id: StepId) => !only || only.includes(id);
    this.emit({ running: true, steps: only ? { ...this.state.steps, ...Object.fromEntries(only.map((id) => [id, { status: "idle", code: "" }])) } : idle(), result: undefined });
    const poll = this.options.pollMs ?? 3000;
    const limit = this.options.waitLimitMs ?? 15 * 60_000;
    const result: SetupResult = { at: new Date().toISOString(), agents: {}, ready: false };

    // 1. Local connector: installed and new enough.
    this.step("connector", { status: "running", code: "probing" });
    let info = await this.client.info();
    for (let waited = 0; live() && (!info || !buildAtLeast(info.build, expectedBuild)); waited += poll) {
      if (waited > limit) { this.step("connector", { status: "fail", code: "timeout", action: "retry" }); return this.finish(result, live); }
      this.step("connector", info
        ? { status: "action", code: "outdated", detail: info.build ?? "", action: "update" }
        : { status: "action", code: "missing", action: "install" });
      await this.sleep(poll);
      info = await this.client.info();
    }
    if (!live()) return;
    result.build = info!.build;
    this.step("connector", { status: "ok", code: "ready", detail: info!.build });

    // 2. Pairing: reuse this browser's key if the connector still accepts it.
    let key = this.options.getKey();
    let tools: ConnectorTools | undefined;
    this.step("pair", { status: "running", code: "checking" });
    if (key) {
      try { tools = await this.client.tools(key); } catch (e) { if (!(e instanceof ConnectorError && e.status === 403)) throw e; }
    }
    if (!tools) {
      this.step("pair", { status: "action", code: "approve", action: "approve" });
      try {
        key = await this.client.pair();
        tools = await this.client.tools(key);
      } catch {
        if (live()) this.step("pair", { status: "fail", code: "declined", action: "retry" });
        return this.finish(result, live);
      }
    }
    if (!live()) return;
    result.machine = tools.machine;
    this.emit({ tools });
    this.step("pair", { status: "ok", code: "paired", detail: tools.machine });

    // 3. AI: a real question-and-answer through each signed-in CLI.
    if (want("ai")) {
      this.step("ai", { status: "running", code: "checking" });
      // After the person starts a sign-in from the page, wait for the CLI to report it.
      for (let waited = 0; live() && this.loginWanted && tools[this.loginWanted] !== "ready" && waited <= limit; waited += poll) {
        this.step("ai", { status: "action", code: "waitingSignin", detail: this.loginWanted });
        await this.sleep(poll);
        tools = await this.client.tools(key);
        this.emit({ tools });
      }
      this.loginWanted = undefined;
      if (!live()) return;
      for (const agent of ["claude", "codex"] as AgentName[]) {
        if (tools[agent] !== "ready") {
          result.agents[agent] = { agent, ok: false, status: tools[agent] };
          continue;
        }
        this.step("ai", { status: "running", code: "testing", detail: agent });
        try {
          result.agents[agent] = await this.client.selfTest(key, agent);
        } catch (e) {
          result.agents[agent] = { agent, ok: false, status: "ready", detail: e instanceof Error ? e.message : String(e) };
        }
        if (!live()) return;
      }
      const passed = Object.values(result.agents).filter((a) => a?.ok).map((a) => a!.agent);
      const tried = (["claude", "codex"] as AgentName[]).some((a) => tools![a] === "ready");
      this.step("ai", passed.length
        ? { status: "ok", code: "passed", detail: passed.join(",") }
        : tried ? { status: "fail", code: "testFailed", action: "retry", detail: Object.values(result.agents).map((a) => a?.detail).filter(Boolean).join(" · ") }
        : { status: "warn", code: "noAgent", action: "login" });
    }

    // 4. Abaqus: solve the connector's small modal model.
    if (want("abaqus")) {
      if (!tools.abaqus) {
        this.step("abaqus", { status: "warn", code: "notFound" });
        result.abaqus = { ok: false, detail: "notFound" };
      } else {
        this.step("abaqus", { status: "running", code: "solving" });
        try {
          const test = await this.client.abaqusTest(key);
          if (!live()) return;
          result.abaqus = test;
          this.step("abaqus", { status: "ok", code: "solved", detail: test.frequencies.slice(0, 3).map((f) => f.toFixed(2)).join(", ") + " Hz · " + test.seconds + " s" });
        } catch (e) {
          if (!live()) return;
          const detail = e instanceof Error ? e.message : String(e);
          result.abaqus = { ok: false, detail };
          this.step("abaqus", { status: "fail", code: "solveFailed", detail, action: "retry" });
        }
      }
    }
    return this.finish(result, live);
  }

  private finish(result: SetupResult, live: () => boolean) {
    if (!live()) return;
    const steps = this.state.steps;
    result.ready = steps.connector.status === "ok" && steps.pair.status === "ok"
      && (steps.ai.status === "ok" || steps.abaqus.status === "ok");
    if (result.ready) this.options.save?.(result);
    this.emit({ running: false, result });
    return result;
  }
}

export function saveSetup(result: SetupResult) {
  try { localStorage.setItem(storageKey, JSON.stringify(result)); } catch { /* shown on the page anyway */ }
}
