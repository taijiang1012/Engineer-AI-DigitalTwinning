import {
  buildAtLeast, ConnectorError, expectedBuild, storedKey,
  type AbaqusTest, type AgentName, type AgentStatus, type ConnectorClient,
  type ConnectorTools, type SelfTest, type SetupComponentId, type SetupStatus,
} from "./connector";

// One-click setup: runs the checks in order and only stops for what a person has to do
// (run the installer, approve pairing on the computer, choose a plugin zip if needed,
// sign in to Claude). Each check is real: the AI step sends a question and checks the
// answer; Abaqus is detection-only unless the person starts the separate trial solve.

export type StepId = "connector" | "pair" | "components" | "ai" | "abaqus";
export type StepStatus = "idle" | "running" | "action" | "ok" | "warn" | "fail";
export type Action = "install" | "update" | "approve" | "pluginFile" | "login" | "retry";
export type Step = { status: StepStatus; code: string; detail?: string; action?: Action };

export type SetupResult = {
  at: string;
  build?: string;
  machine?: string;
  components?: SetupStatus["components"];
  agents: Partial<Record<AgentName, SelfTest | { agent: AgentName; ok: false; status: AgentStatus; detail?: string }>>;
  abaqus?: AbaqusTest | { ok: false; detail: string };
  ready: boolean;
};

export type SetupState = {
  running: boolean;
  steps: Record<StepId, Step>;
  tools?: ConnectorTools;
  setup?: SetupStatus;
  pluginError?: string;
  repairError?: string;
  codexResult?: SelfTest | { agent: "codex"; ok: false; status: AgentStatus; detail?: string };
  codexBusy?: boolean;
  abaqusBusy?: boolean;
  result?: SetupResult;
};

export const stepOrder: StepId[] = ["connector", "pair", "components", "ai", "abaqus"];
export const requiredComponentIds: SetupComponentId[] = ["python", "pymupdf", "bash", "plugin"];
const storageKey = "engineer-ai.setup.v1";

export function savedSetup(): SetupResult | undefined {
  try { return JSON.parse(localStorage.getItem(storageKey) || "null") ?? undefined; } catch { return undefined; }
}

export function isSetupReady(): boolean {
  return Boolean(savedSetup()?.ready && storedKey());
}

/** Accept only internal hash routes (e.g. "/projects?new=1"); reject external URLs. */
export function safeReturnPath(from: string | null | undefined, fallback = "/projects?new=1"): string {
  if (!from) return fallback;
  const trimmed = from.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\") || /[\r\n]/.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

const idle = (): Record<StepId, Step> => ({
  connector: { status: "idle", code: "" },
  pair: { status: "idle", code: "" },
  components: { status: "idle", code: "" },
  ai: { status: "idle", code: "" },
  abaqus: { status: "idle", code: "" },
});

function componentsReady(setup?: SetupStatus): boolean {
  if (!setup) return false;
  return requiredComponentIds.every((id) => setup.components.find((c) => c.id === id)?.state === "ready");
}

function isAuthError(e: unknown): boolean {
  return e instanceof ConnectorError && (e.status === 401 || e.status === 403);
}

export class SetupRunner {
  private state: SetupState = { running: false, steps: idle() };
  private listeners = new Set<() => void>();
  private generation = 0;
  private loginWanted?: AgentName;
  private autoLoginTried = false;
  private sessionKey?: string;

  constructor(
    private client: ConnectorClient,
    private options: {
      getKey: () => string;
      pollMs?: number;
      setupPollMs?: number;
      waitLimitMs?: number;
      transientLimitMs?: number;
      sleep?: (ms: number) => Promise<void>;
      save?: (r: SetupResult) => void;
    },
  ) {}

  private activeKey() {
    return this.options.getKey() || this.sessionKey || "";
  }

  getState = () => this.state;
  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  private emit(patch: Partial<SetupState>) { this.state = { ...this.state, ...patch }; this.listeners.forEach((l) => l()); }
  private step(id: StepId, step: Step) { this.emit({ steps: { ...this.state.steps, [id]: step } }); }
  private sleep(ms: number) { return this.options.sleep ? this.options.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms)); }

  cancel() { this.generation++; this.emit({ running: false }); }

  /** Asked from the UI: start the CLI's own sign-in; the AI step keeps polling until it is done. */
  async login(agent: AgentName) {
    this.loginWanted = agent;
    await this.client.login(this.activeKey(), agent);
  }

  /** Re-open the Claude sign-in page while the runner is waiting (or restart the AI step). */
  async reopenLogin(agent: AgentName = "claude") {
    this.loginWanted = agent;
    try {
      await this.client.login(this.activeKey(), agent);
    } catch (e) {
      this.step("ai", {
        status: "fail",
        code: "signinFailed",
        detail: e instanceof Error ? e.message : String(e),
        action: "login",
      });
    }
  }

  /** Trigger background repair for one component and continue polling setup. */
  async repairComponent(id: SetupComponentId) {
    const key = this.activeKey();
    if (!key || !this.client.repairComponent) return;
    this.emit({ repairError: undefined });
    try {
      const setup = await this.client.repairComponent(key, id);
      this.emit({ setup });
      await this.run(["components", "ai", "abaqus"]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.emit({ repairError: msg });
    }
  }

  /** Open the native file chooser on the helper computer for the plugin zip. */
  async pickPluginFile(): Promise<string | null> {
    const key = this.activeKey();
    if (!key || !this.client.pickPluginFile) return "Not supported by this helper.";
    this.emit({ pluginError: undefined });
    try {
      const setup = await this.client.pickPluginFile(key);
      this.emit({ setup, pluginError: undefined });
      await this.run(["components", "ai", "abaqus"]);
      return null;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.emit({ pluginError: msg });
      return msg;
    }
  }

  /** Optional separate trial solve for Abaqus; never blocks overall setup readiness. */
  async testAbaqus() {
    const key = this.activeKey();
    if (!key) return;
    this.emit({ abaqusBusy: true });
    this.step("abaqus", { status: "running", code: "solving" });
    try {
      const test = await this.client.abaqusTest(key);
      const detail = test.frequencies.slice(0, 3).map((f) => f.toFixed(2)).join(", ") + " Hz · " + test.seconds + " s";
      this.step("abaqus", { status: "ok", code: "solved", detail });
      const prev = this.state.result ?? savedSetup();
      const next: SetupResult = {
        ...(prev ?? { at: new Date().toISOString(), agents: {}, ready: false }),
        abaqus: test,
      };
      this.emit({ abaqusBusy: false, result: this.state.result ? next : this.state.result });
      if (next.ready) this.options.save?.(next);
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      this.step("abaqus", { status: "fail", code: "solveFailed", detail, action: "retry" });
      const prev = this.state.result;
      this.emit({ abaqusBusy: false, result: prev ? { ...prev, abaqus: { ok: false, detail } } : undefined });
    }
  }

  /** Optional Codex test from the collapsed "Other" section; not required for modeling. */
  async testCodex() {
    const key = this.activeKey();
    if (!key) return;
    this.emit({ codexBusy: true });
    try {
      const tools = await this.client.tools(key);
      this.emit({ tools });
      if (tools.codex !== "ready") {
        this.emit({ codexBusy: false, codexResult: { agent: "codex", ok: false, status: tools.codex } });
        return;
      }
      const res = await this.client.selfTest(key, "codex");
      this.emit({ codexBusy: false, codexResult: res });
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      this.emit({ codexBusy: false, codexResult: { agent: "codex", ok: false, status: "ready", detail } });
    }
  }

  async run(only?: StepId[]) {
    const gen = ++this.generation;
    const live = () => gen === this.generation;
    const want = (id: StepId) => !only || only.includes(id);
    const prevResult = this.state.result;
    const nextSteps = only
      ? { ...this.state.steps, ...Object.fromEntries(only.map((id) => [id, { status: "idle" as const, code: "" }])) }
      : idle();
    this.emit({
      running: true,
      steps: nextSteps,
      pluginError: only ? this.state.pluginError : undefined,
      repairError: only ? this.state.repairError : undefined,
      result: undefined,
    });

    const poll = this.options.pollMs ?? 3000;
    const setupPoll = this.options.setupPollMs ?? this.options.pollMs ?? 2000;
    const limit = this.options.waitLimitMs ?? 15 * 60_000;
    const transientLimit = this.options.transientLimitMs ?? 60_000;
    const result: SetupResult = {
      at: new Date().toISOString(),
      build: prevResult?.build,
      machine: prevResult?.machine,
      components: this.state.setup?.components,
      agents: {},
      abaqus: prevResult?.abaqus,
      ready: false,
    };

    const failStep = (id: StepId, code: string, detail?: string) => {
      this.step(id, { status: "fail", code, detail, action: "retry" });
      return this.finish(result, live);
    };

    const retryTransient = async <T>(
      fn: () => Promise<T>,
      isFatal?: (e: unknown) => boolean,
    ): Promise<{ ok: true; value: T } | { ok: false; fatal?: unknown; timedOut?: boolean; error?: string }> => {
      let failedMs = 0;
      let lastErr = "";
      while (live()) {
        try {
          return { ok: true, value: await fn() };
        } catch (e) {
          if (isFatal?.(e)) return { ok: false, fatal: e };
          lastErr = e instanceof Error ? e.message : String(e);
          if (failedMs >= transientLimit) {
            return { ok: false, timedOut: true, error: lastErr };
          }
          await this.sleep(poll);
          failedMs += poll;
        }
      }
      return { ok: false, error: lastErr };
    };

    let currentStep: StepId = want("connector") || !result.build ? "connector" : want("pair") ? "pair" : want("components") ? "components" : want("ai") ? "ai" : "abaqus";

    try {
      // 1. Local connector: installed and new enough.
      if (want("connector") || !result.build) {
        currentStep = "connector";
        this.step("connector", { status: "running", code: "probing" });
        let info: Awaited<ReturnType<ConnectorClient["info"]>> = null;
        let infoFailedMs = 0;
        let waited = 0;
        while (live()) {
          try {
            info = await this.client.info();
            infoFailedMs = 0;
          } catch (e) {
            info = null;
            infoFailedMs += poll;
            if (infoFailedMs > transientLimit) {
              return failStep("connector", "connectionLost", e instanceof Error ? e.message : String(e));
            }
          }
          if (info && buildAtLeast(info.build, expectedBuild)) break;
          if (waited > limit) return failStep("connector", "timeout");
          this.step("connector", info
            ? { status: "action", code: "outdated", detail: info.build ?? "", action: "update" }
            : { status: "action", code: "missing", action: "install" });
          await this.sleep(poll);
          waited += poll;
        }
        if (!live()) return;
        result.build = info!.build;
        this.step("connector", { status: "ok", code: "ready", detail: info!.build });
      }

      // 2. Pairing: reuse this browser's key if the connector still accepts it.
      let key = this.activeKey();
      let tools: ConnectorTools | undefined = this.state.tools;
      if (want("pair") || !tools) {
        currentStep = "pair";
        tools = undefined;
        this.step("pair", { status: "running", code: "checking" });
        if (key) {
          const probe = await retryTransient(() => this.client.tools(key), isAuthError);
          if (!live()) return;
          if (probe.ok) {
            tools = probe.value;
          } else if (probe.timedOut) {
            return failStep("pair", "connectionLost", probe.error);
          }
        }
        if (!tools) {
          this.step("pair", { status: "action", code: "approve", action: "approve" });
          try {
            key = await this.client.pair();
            this.sessionKey = key;
            const fetched = await retryTransient(() => this.client.tools(key), isAuthError);
            if (!live()) return;
            if (!fetched.ok) {
              return failStep("pair", fetched.timedOut ? "connectionLost" : "declined", fetched.error);
            }
            tools = fetched.value;
          } catch {
            if (live()) return failStep("pair", "declined");
            return;
          }
        }
        if (!live()) return;
        this.sessionKey = key;
        result.machine = tools.machine;
        this.emit({ tools });
        this.step("pair", { status: "ok", code: "paired", detail: tools.machine });
      }

      // 3. Components: python, pymupdf, bash, claude, plugin via /assistant/setup.
      if (want("components")) {
        currentStep = "components";
        if (!this.client.setup) {
          this.step("connector", { status: "action", code: "outdated", detail: result.build ?? "", action: "update" });
          return failStep("components", "outdated");
        }
        this.step("components", { status: "running", code: "checking" });
        const initialSetup = await retryTransient(() => this.client.setup!(key), isAuthError);
        if (!live()) return;
        if (!initialSetup.ok) {
          return failStep("components", initialSetup.timedOut ? "connectionLost" : "componentsFailed", initialSetup.error ?? (initialSetup.fatal instanceof Error ? initialSetup.fatal.message : undefined));
        }
        let setup = initialSetup.value;
        if (setup === null) {
          this.step("connector", { status: "action", code: "outdated", detail: result.build ?? "", action: "update" });
          return failStep("components", "outdated");
        }
        this.emit({ setup });
        for (
          let waited = 0;
          live() && (setup.running || setup.components.some((c) => c.state === "installing"));
          waited += setupPoll
        ) {
          if (waited > limit) return failStep("components", "timeout");
          this.step("components", { status: "running", code: "installing" });
          await this.sleep(setupPoll);
          const polled = await retryTransient(() => this.client.setup!(key), isAuthError);
          if (!live()) return;
          if (!polled.ok) {
            return failStep("components", polled.timedOut ? "connectionLost" : "componentsFailed", polled.error ?? (polled.fatal instanceof Error ? polled.fatal.message : undefined));
          }
          if (polled.value === null) {
            this.step("connector", { status: "action", code: "outdated", detail: result.build ?? "", action: "update" });
            return failStep("components", "outdated");
          }
          setup = polled.value;
          this.emit({ setup });
        }
        if (!live()) return;
        result.components = setup.components;

        const plugin = setup.components.find((c) => c.id === "plugin");
        const problem = setup.components.filter((c) => c.state === "missing" || c.state === "failed");
        const requiredProblem = problem.filter((c) => requiredComponentIds.includes(c.id));

        if (plugin?.state === "needs_file") {
          this.step("components", { status: "action", code: "needsFile", action: "pluginFile" });
          return this.finish(result, live);
        }
        if (requiredProblem.length > 0 || problem.length > 0) {
          const ids = (requiredProblem.length > 0 ? requiredProblem : problem).map((c) => c.id).join(",");
          return failStep("components", "componentsFailed", ids);
        }
        if (!componentsReady(setup)) {
          return failStep("components", "componentsFailed");
        }
        this.step("components", { status: "ok", code: "ready" });
      }

      // 4. AI: Claude sign-in (auto-opened at most once) and real self-test.
      if (want("ai")) {
        currentStep = "ai";
        this.step("ai", { status: "running", code: "checking" });
        const fetchedTools = await retryTransient(() => this.client.tools(key), isAuthError);
        if (!live()) return;
        if (!fetchedTools.ok) {
          return failStep("ai", fetchedTools.timedOut ? "connectionLost" : "testFailed", fetchedTools.error ?? (fetchedTools.fatal instanceof Error ? fetchedTools.fatal.message : undefined));
        }
        tools = fetchedTools.value;
        this.emit({ tools });

        if (tools.claude === "signedOut" && !this.autoLoginTried) {
          this.autoLoginTried = true;
          this.loginWanted = "claude";
          try {
            await this.client.login(key, "claude");
          } catch {
            this.loginWanted = undefined;
          }
        }

        if (this.loginWanted === "claude" && tools.claude !== "ready") {
          for (let waited = 0; live() && tools.claude !== "ready" && waited <= limit; waited += poll) {
            this.step("ai", { status: "action", code: "waitingSignin", detail: "claude", action: "login" });
            await this.sleep(poll);
            const polled = await retryTransient(() => this.client.tools(key), isAuthError);
            if (!live()) return;
            if (!polled.ok) {
              return failStep("ai", polled.timedOut ? "connectionLost" : "signinFailed", polled.error ?? (polled.fatal instanceof Error ? polled.fatal.message : undefined));
            }
            tools = polled.value;
            this.emit({ tools });
          }
        }
        this.loginWanted = undefined;
        if (!live()) return;

        if (tools.claude !== "ready") {
          result.agents.claude = { agent: "claude", ok: false, status: tools.claude };
          this.step("ai", tools.claude === "failed"
            ? { status: "fail", code: "signinFailed", action: "login" }
            : tools.claude === "signedOut"
              ? { status: "action", code: "signedOut", action: "login" }
              : { status: "warn", code: "noAgent", detail: tools.claude, action: "login" });
        } else {
          this.step("ai", { status: "running", code: "testing", detail: "claude" });
          const testCall = await retryTransient(() => this.client.selfTest(key, "claude"), isAuthError);
          if (!live()) return;
          if (!testCall.ok) {
            const detail = testCall.error ?? (testCall.fatal instanceof Error ? testCall.fatal.message : "Test failed");
            result.agents.claude = { agent: "claude", ok: false, status: "ready", detail };
            this.step("ai", { status: "fail", code: testCall.timedOut ? "connectionLost" : "testFailed", action: "retry", detail });
          } else {
            result.agents.claude = testCall.value;
            this.step("ai", result.agents.claude.ok
              ? { status: "ok", code: "passed", detail: "claude" }
              : { status: "fail", code: "testFailed", action: "retry", detail: result.agents.claude.detail ?? "" });
          }
        }
      }

      // 5. Abaqus: optional detection only. Never blocks and never solves automatically.
      if (want("abaqus") && tools) {
        currentStep = "abaqus";
        if (!tools.abaqus) {
          this.step("abaqus", { status: "warn", code: "notFound" });
          if (!result.abaqus) result.abaqus = { ok: false, detail: "notFound" };
        } else {
          const solved = result.abaqus && "frequencies" in result.abaqus;
          if (solved) {
            const t = result.abaqus as AbaqusTest;
            this.step("abaqus", {
              status: "ok",
              code: "solved",
              detail: t.frequencies.slice(0, 3).map((f) => f.toFixed(2)).join(", ") + " Hz · " + t.seconds + " s",
            });
          } else {
            this.step("abaqus", { status: "ok", code: "detected" });
          }
        }
      }

      return this.finish(result, live);
    } catch (e) {
      if (!live()) return;
      return failStep(currentStep, "unexpected", e instanceof Error ? e.message : String(e));
    }
  }

  private finish(result: SetupResult, live: () => boolean) {
    if (!live()) return;
    const steps = this.state.steps;
    const compsOk = componentsReady(this.state.setup);
    result.ready = steps.connector.status === "ok"
      && steps.pair.status === "ok"
      && compsOk
      && steps.ai.status === "ok"
      && Boolean(result.agents.claude?.ok);
    if (result.ready) this.options.save?.(result);
    this.emit({ running: false, result });
    return result;
  }
}

export function saveSetup(result: SetupResult) {
  try { localStorage.setItem(storageKey, JSON.stringify(result)); } catch { /* shown on the page anyway */ }
}
