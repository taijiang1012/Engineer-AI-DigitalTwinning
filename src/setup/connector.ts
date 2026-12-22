// Browser client for the local connector (public/abaqus/smartbridge_connector.py) on 127.0.0.1:8789.
// The connector accepts requests only from the deployed site's origin and, apart from the
// version probes, only with the key this browser was paired with.

export const connectorUrl = "http://127.0.0.1:8789";
/** The connector only answers pages from this origin (ORIGIN in smartbridge_connector.py). */
export const siteOrigin = "https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site";
/** The connector build this page needs (BUILD in smartbridge_connector.py). */
export const expectedBuild = "2026.12.4";
const pairingKey = "engineer-ai.local-pair.v1";

export type AgentName = "claude" | "codex";
export type AgentStatus = "ready" | "signedOut" | "missing" | "pending" | "other" | "unknown" | "failed";
export type ConnectorInfo = { version: number; build?: string; features?: string[] };
export type ConnectorTools = { machine: string; python: string; abaqus: boolean; build?: string } & Record<AgentName, AgentStatus>;
export type SelfTest = { agent: AgentName; ok: boolean; seconds: number; version: string; detail?: string };
export type AbaqusTest = { frequencies: number[]; seconds: number };

export class ConnectorError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function storedKey() {
  try { return localStorage.getItem(pairingKey) || ""; } catch { return ""; }
}

export interface ConnectorClient {
  /** null when nothing answers on the port. */
  info(): Promise<ConnectorInfo | null>;
  tools(key: string): Promise<ConnectorTools>;
  pair(): Promise<string>;
  login(key: string, agent: AgentName): Promise<void>;
  selfTest(key: string, agent: AgentName): Promise<SelfTest>;
  abaqusTest(key: string): Promise<AbaqusTest>;
}

async function call<T>(path: string, init: RequestInit & { key?: string; timeout: number }): Promise<T> {
  const response = await fetch(connectorUrl + path, {
    method: init.method ?? "GET",
    body: init.body,
    headers: { ...(init.key ? { Authorization: "Bearer " + init.key } : {}), ...(init.body ? { "Content-Type": "application/json" } : {}) },
    signal: AbortSignal.timeout(init.timeout),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
  return data as T;
}

export const browserConnector: ConnectorClient = {
  async info() {
    try {
      return await call<ConnectorInfo>("/assistant/info", { timeout: 3000 });
    } catch (e) {
      // Nothing listening: fetch itself fails. A connector older than /assistant/info refuses
      // the unknown path but still answers /assistant/version.
      if (!(e instanceof ConnectorError)) return null;
      try { return await call<ConnectorInfo>("/assistant/version", { timeout: 3000 }); } catch { return null; }
    }
  },
  tools: (key) => call<ConnectorTools>("/assistant/tools", { key, timeout: 30000 }),
  async pair() {
    const secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, "0")).join("");
    await call("/assistant/pair", { method: "POST", key: secret, timeout: 95000 });
    try { localStorage.setItem(pairingKey, secret); } catch { /* the pairing still holds for this page */ }
    window.dispatchEvent(new Event("engineer-paired"));
    return secret;
  },
  async login(key, agent) { await call("/assistant/" + agent + "/login", { method: "POST", key, timeout: 10000 }); },
  selfTest: (key, agent) => call<SelfTest>("/assistant/" + agent + "/selftest", { method: "POST", key, timeout: 170000 }),
  async abaqusTest(key) {
    const started = performance.now();
    const data = await call<{ frequencies: number[] }>("/test", { method: "POST", key, timeout: 180000 });
    return { frequencies: data.frequencies, seconds: Math.round((performance.now() - started) / 100) / 10 };
  },
};

/** Compare dotted builds such as 2026.12.2; missing builds are older than any build. */
export function buildAtLeast(build: string | undefined, wanted: string) {
  if (!build) return false;
  const a = build.split(".").map(Number), b = wanted.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

export function installerFor(platform: string) {
  const p = platform.toLowerCase();
  if (p.includes("win")) return { file: "Enable-Modeling.cmd", os: "windows" as const };
  if (p.includes("mac")) return { file: "local-assistant.zip", os: "mac" as const };
  return null;
}

// fem plugin (Abaqus modeling and calibration by Claude Code), run per task by the connector.
export type FemEnv = { plugin: string | null; version: string; python: string; pymupdf: boolean; bash: boolean; claude: AgentStatus; abaqus: boolean; tasksRoot: string };
export type FemTask = { name: string; started: boolean; port: number | null; inputs: number };

export const fem = {
  env: (key: string) => call<FemEnv>("/fem/env", { key, timeout: 60000 }),
  tasks: (key: string) => call<{ tasks: FemTask[]; root: string }>("/fem/tasks", { key, timeout: 15000 }),
  setPlugin: (key: string, path: string) => call<{ plugin: string; version: string }>("/fem/plugin", { method: "POST", key, body: JSON.stringify({ path }), timeout: 100000 }),
  open: (key: string, name: string) => call<{ name: string; port: number }>("/fem/tasks/open", { method: "POST", key, body: JSON.stringify({ name }), timeout: 40000 }),
  stop: (key: string, name: string) => call<{ stopped: boolean }>("/fem/tasks/stop", { method: "POST", key, body: JSON.stringify({ name }), timeout: 20000 }),
};
