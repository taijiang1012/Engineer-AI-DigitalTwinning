// Browser client for the local connector (public/abaqus/smartbridge_connector.py) on 127.0.0.1:8789
// (or the separately paired preview helper on 127.0.0.1:8790 when this page is the local preview).
// The connector accepts requests only from the deployed site's origin and, apart from the
// version probes, only with the key this browser was paired with.

/** Local preview page served by the preview helper (PREVIEW_ORIGIN in smartbridge_connector.py). */
export const previewOrigin = "http://127.0.0.1:4278";
/** True only on the exact preview origin; Node tests and every other origin keep the deployed defaults. */
export const isPreview = (globalThis as { location?: { origin?: string } }).location?.origin === previewOrigin;
export const connectorUrl = isPreview ? "http://127.0.0.1:8790" : "http://127.0.0.1:8789";
/** The connector only answers pages from this origin (ORIGIN in smartbridge_connector.py). */
export const siteOrigin = "https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site";
/** The connector build this page needs (BUILD in smartbridge_connector.py). */
export const expectedBuild = "2026.12.31.1";
const pairingKey = "engineer-ai.local-pair.v1";

export type AgentName = "claude" | "codex";
export type AgentStatus = "ready" | "signedOut" | "missing" | "pending" | "other" | "unknown" | "failed";
export type ConnectorInfo = { version: number; build?: string; features?: string[] };
export type ConnectorTools = { machine: string; python: string; abaqus: boolean; build?: string } & Record<AgentName, AgentStatus>;
export type SelfTest = { agent: AgentName; ok: boolean; seconds: number; version: string; detail?: string };
export type AbaqusTest = { frequencies: number[]; seconds: number };
export type SetupComponentId = "python" | "pymupdf" | "bash" | "claude" | "plugin";
export type SetupComponentState = "ready" | "installing" | "missing" | "failed" | "needs_file";
export type SetupComponent = {
  id: SetupComponentId;
  state: SetupComponentState;
  version: string | null;
  detail: string | null;
  repairable: boolean;
};
export type SetupStatus = {
  running: boolean;
  components: SetupComponent[];
};
export const setupComponentOrder: SetupComponentId[] = ["python", "pymupdf", "bash", "claude", "plugin"];
export const macInstallCommand = `curl -fsSL ${siteOrigin}/abaqus/install-mac.sh | sh`;
export const macDmgFile = "Enable-Modeling.dmg";
export const windowsInstallerFile = "Enable-Modeling.cmd";

export class ConnectorError extends Error {
  constructor(message: string, readonly status: number, readonly detail?: string, readonly errorZh?: string) { super(message); }
}

export function storedKey() {
  try { return localStorage.getItem(pairingKey) || ""; } catch { return ""; }
}

export interface ConnectorClient {
  /** null when nothing answers on the port. */
  info(): Promise<ConnectorInfo | null>;
  tools(key: string): Promise<ConnectorTools>;
  pair(): Promise<string>;
  /** null when an older helper answers 404. */
  setup?(key: string): Promise<SetupStatus | null>;
  repairComponent?(key: string, id: SetupComponentId): Promise<SetupStatus>;
  pickPluginFile?(key: string): Promise<SetupStatus>;
  login(key: string, agent: AgentName): Promise<void>;
  selfTest(key: string, agent: AgentName): Promise<SelfTest>;
  abaqusTest(key: string): Promise<AbaqusTest>;
}

// A timeout, disconnected helper, or unrelated 403 must not unpair the browser.
// A late response from an old session must also leave a newer key intact.
function discardRejectedKey(status: number, data: unknown, key?: string) {
  if (!key || key !== storedKey()) return;
  if (status === 401 || (status === 403 && String((data as { error?: unknown })?.error).includes("连接码无效"))) {
    try { localStorage.removeItem(pairingKey); } catch { /* storage may be unavailable */ }
  }
}

async function call<T>(path: string, init: RequestInit & { key?: string; timeout: number }): Promise<T> {
  const response = await fetch(connectorUrl + path, {
    method: init.method ?? "GET",
    body: init.body,
    headers: { ...(init.key ? { Authorization: "Bearer " + init.key } : {}), ...(init.body ? { "Content-Type": "application/json" } : {}) },
    signal: AbortSignal.timeout(init.timeout),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) discardRejectedKey(response.status, data, init.key);
  if (!response.ok) throw new ConnectorError(data?.error ?? "HTTP " + response.status, response.status,
    typeof data?.detail === "string" ? data.detail : undefined, typeof data?.errorZh === "string" ? data.errorZh : undefined);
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
  async setup(key) {
    try {
      return await call<SetupStatus>("/assistant/setup", { key, timeout: 30000 });
    } catch (e) {
      if (e instanceof ConnectorError && e.status === 404) return null;
      throw e;
    }
  },
  repairComponent: (key, id) =>
    call<SetupStatus>("/assistant/setup/repair", { method: "POST", key, body: JSON.stringify({ id }), timeout: 30000 }),
  pickPluginFile: (key) =>
    call<SetupStatus>("/assistant/setup/plugin-file", { method: "POST", key, body: "{}", timeout: 180000 }),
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

export function detectSetupOs(platform: string, userAgent = ""): "mac" | "windows" | "other" {
  const combined = `${platform} ${userAgent}`.toLowerCase();
  if (/iphone|ipad|ipod|android|mobile|tablet/.test(combined)) return "other";
  if (platform.toLowerCase().includes("win") || userAgent.toLowerCase().includes("windows")) return "windows";
  if (platform.toLowerCase().includes("mac") || userAgent.toLowerCase().includes("macintosh")) return "mac";
  return "other";
}

export function installerFor(platform: string) {
  const os = detectSetupOs(platform);
  if (os === "windows") return { file: windowsInstallerFile, os: "windows" as const };
  if (os === "mac") return { file: macDmgFile, os: "mac" as const, command: macInstallCommand };
  return null;
}

// fem plugin (Abaqus modeling and calibration by Claude Code), run per task by the connector.
export type FemEnv = { plugin: string | null; version: string; python: string; pymupdf: boolean; bash: boolean; claude: AgentStatus; abaqus: boolean; tasksRoot: string };
export type FemTask = {
  name: string; started: boolean; port: number | null; inputs: number;
  // Since the task list on the start page; older connectors leave them out.
  title?: string | null; goal?: "model" | "calibrate" | null; created?: string;
  runId?: string | null; state?: string | null; stage?: number | null; atReview?: boolean; sheet?: boolean;
};

export const fem = {
  env: (key: string) => call<FemEnv>("/fem/env", { key, timeout: 60000 }),
  tasks: (key: string) => call<{ tasks: FemTask[]; root: string }>("/fem/tasks", { key, timeout: 15000 }),
  setPlugin: (key: string, path: string) => call<{ plugin: string; version: string }>("/fem/plugin", { method: "POST", key, body: JSON.stringify({ path }), timeout: 100000 }),
  open: (key: string, name: string) => call<{ name: string; port: number }>("/fem/tasks/open", { method: "POST", key, body: JSON.stringify({ name }), timeout: 40000 }),
  stop: (key: string, name: string) => call<{ stopped: boolean }>("/fem/tasks/stop", { method: "POST", key, body: JSON.stringify({ name }), timeout: 20000 }),
  // "fem-intake" (build 2026.12.5): the website's own task, from upload to the model sheet.
  /** Raw file body into the task's inputs/ (≤ 80 MB); supports progress and cancel. */
  upload(key: string, name: string, file: Blob & { name: string }, options?: { onProgress?: (pct: number) => void; signal?: AbortSignal }): Promise<{ ok: true; path: string; filename?: string; size?: number; sha256?: string; duplicate?: boolean; duplicateOf?: string[] }> {
    return new Promise((resolve, reject) => {
      if (options?.signal?.aborted) {
        reject(new DOMException("Upload cancelled", "AbortError"));
        return;
      }
      const xhr = new XMLHttpRequest();
      const url = connectorUrl + "/fem/tasks/upload";
      xhr.open("POST", url, true);
      xhr.timeout = 180000;
      xhr.setRequestHeader("Authorization", "Bearer " + key);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.setRequestHeader("X-Task", name);
      xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
      const onAbort = () => { xhr.abort(); };
      options?.signal?.addEventListener("abort", onAbort, { once: true });
      const cleanup = () => { options?.signal?.removeEventListener("abort", onAbort); };
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          options?.onProgress?.(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
        }
      };
      xhr.onload = () => {
        cleanup();
        let data: Record<string, unknown> = {};
        try { data = JSON.parse(xhr.responseText || "{}"); } catch { data = {}; }
        if (xhr.status < 200 || xhr.status >= 300) {
          discardRejectedKey(xhr.status, data, key);
          reject(new ConnectorError((typeof data.error === "string" ? data.error : undefined) ?? "HTTP " + xhr.status, xhr.status,
            typeof data.detail === "string" ? data.detail : undefined,
            typeof data.errorZh === "string" ? data.errorZh : undefined));
          return;
        }
        options?.onProgress?.(100);
        resolve(data as { ok: true; path: string; filename?: string; size?: number; sha256?: string; duplicate?: boolean; duplicateOf?: string[] });
      };
      xhr.onerror = () => { cleanup(); reject(new ConnectorError("Upload failed.", 0)); };
      xhr.ontimeout = () => { cleanup(); reject(new ConnectorError("Upload timed out.", 408)); };
      xhr.onabort = () => { cleanup(); reject(new DOMException("Upload cancelled", "AbortError")); };
      xhr.send(file);
    });
  },
  addPath: (key: string, body: { name: string; path: string; requestId?: string }) =>
    call<{ ok: true; path: string; filename: string; size: number; sha256: string; duplicate?: boolean; duplicateOf?: string[] }>(
      "/fem/tasks/addpath",
      { method: "POST", key, body: JSON.stringify(body), timeout: 60000 },
    ),
  caeModels: (key: string, body: { name: string; filename: string }) =>
    call<FemCaeModelsResponse>(
      "/fem/tasks/cae-models",
      { method: "POST", key, body: JSON.stringify(body), timeout: 90000 },
    ),
  translateStatus: (key: string, task: string, run?: string, to: "en" | "zh" = "en") => {
    const params = new URLSearchParams({ task, to });
    if (run) params.set("run", run);
    return call<FemTranslateStatus>("/fem/tasks/translate?" + params.toString(), { key, timeout: 15000 });
  },
  translateStart: (key: string, body: { task: string; run?: string; to: "en" | "zh"; requestId?: string }) =>
    call<FemTranslateStatus>("/fem/tasks/translate", { method: "POST", key, body: JSON.stringify(body), timeout: 30000 }),
  start: (key: string, body: FemStart) => call<{ ok: true; message?: string }>("/fem/tasks/start", { method: "POST", key, body: JSON.stringify(body), timeout: 60000 }),
  progress: (key: string, name: string, run?: string) => call<FemSnapshot>(
    "/fem/tasks/progress?name=" + encodeURIComponent(name) + (run ? "&run=" + encodeURIComponent(run) : ""),
    { key, timeout: 15000 },
  ),
  declare: (key: string, body: FemDeclareRequest) =>
    call<{ ok: boolean; changed: Record<string, unknown> }>("/fem/tasks/declare", { method: "POST", key, body: JSON.stringify(body), timeout: 20000 }),
  control: (key: string, body: FemControlRequest) =>
    call<FemControlResponse>("/fem/tasks/control", { method: "POST", key, body: JSON.stringify(body), timeout: 25000 }),
  runs: (key: string, name: string) =>
    call<FemRunsResponse>("/fem/tasks/runs?name=" + encodeURIComponent(name), { key, timeout: 15000 }),
  review: (key: string, body: { name: string; runId: string | null; answers: Record<string, { choice: string; text: string }> }) =>
    call<{ ok: true }>("/fem/tasks/review", { method: "POST", key, body: JSON.stringify(body), timeout: 25000 }),
  sheet: (key: string, name: string) => call<FemSheetData>("/fem/tasks/sheet?name=" + encodeURIComponent(name), { key, timeout: 20000 }),
  files: (key: string, task: string) => call<{ files: string[] }>("/fem/tasks/files?task=" + encodeURIComponent(task), { key, timeout: 15000 }),
  async fileBlob(key: string, task: string, name: string): Promise<Blob> {
    const response = await fetch(
      connectorUrl + "/fem/tasks/file?task=" + encodeURIComponent(task) + "&name=" + encodeURIComponent(name),
      {
        method: "GET",
        headers: { Authorization: "Bearer " + key },
        signal: AbortSignal.timeout(60000),
      },
    );
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    return response.blob();
  },
  async solvePackage(key: string, task: string, run?: string, model?: string): Promise<{ blob: Blob; filename: string; modelSha256: string; modelFile: string; runId: string }> {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    if (model) params.set("model", model);
    const response = await fetch(connectorUrl + "/fem/tasks/solve-package?" + params.toString(), {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    const disp = response.headers.get("Content-Disposition") || "";
    const m = disp.match(/filename="([^"]+)"/i);
    return {
      blob: await response.blob(),
      filename: m?.[1] || `solve-${task}.zip`,
      modelSha256: response.headers.get("X-Model-Sha256") || "",
      modelFile: response.headers.get("X-Model-File") || "",
      runId: response.headers.get("X-Run-Id") || "",
    };
  },
  results(key: string, task: string, run?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    return call<FemResultsList>("/fem/tasks/results?" + params.toString(), { key, timeout: 20000 });
  },
  async uploadResults(
    key: string,
    task: string,
    file: Blob,
    options: { run?: string; label?: string; source?: string; unbound?: boolean; round?: string } = {},
  ): Promise<{ ok: true; record: FemResultVersion }> {
    const params = new URLSearchParams({ task });
    if (options.run) params.set("run", options.run);
    if (options.label) params.set("label", options.label);
    if (options.source) params.set("source", options.source);
    if (options.unbound) params.set("unbound", "1");
    if (options.round) params.set("round", options.round);
    const response = await fetch(connectorUrl + "/fem/tasks/results?" + params.toString(), {
      method: "POST",
      body: file,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/zip" },
      signal: AbortSignal.timeout(120000),
    });
    const data = await response.json().catch(() => ({})) as { error?: string; code?: string; ok?: boolean; record?: FemResultVersion };
    if (!response.ok) discardRejectedKey(response.status, data, key);
    if (!response.ok) {
      const err = new ConnectorError(data.error ?? "HTTP " + response.status, response.status) as ConnectorError & { code?: string };
      if (data.code) err.code = data.code;
      throw err;
    }
    return data as { ok: true; record: FemResultVersion };
  },
  async resultZip(key: string, task: string, version: string, run?: string): Promise<Blob> {
    const params = new URLSearchParams({ task, version });
    if (run) params.set("run", run);
    const response = await fetch(connectorUrl + "/fem/tasks/results?" + params.toString(), {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    return response.blob();
  },
  stopa(key: string, task: string, run?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    return call<FemStopAStatus>("/fem/tasks/stopa?" + params.toString(), { key, timeout: 20000 });
  },
  stopaSignoff(key: string, body: FemStopASignoffRequest) {
    return call<FemStopASignoffResponse>("/fem/tasks/stopa/signoff", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 30000,
    });
  },
  async stopaDelivery(key: string, task: string, run?: string): Promise<{ blob: Blob; filename: string; modelSha256: string; modelFile: string; runId: string }> {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    const response = await fetch(connectorUrl + "/fem/tasks/stopa/delivery?" + params.toString(), {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    const disp = response.headers.get("Content-Disposition") || "";
    const m = disp.match(/filename="([^"]+)"/i);
    return {
      blob: await response.blob(),
      filename: m?.[1] || `delivery-${task}.zip`,
      modelSha256: response.headers.get("X-Model-Sha256") || "",
      modelFile: response.headers.get("X-Model-File") || "",
      runId: response.headers.get("X-Run-Id") || "",
    };
  },
  calibration(key: string, task: string, run?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    return call<FemCalStatus>("/fem/tasks/calibration?" + params.toString(), { key, timeout: 20000 });
  },
  calibrationUploadMeasured(key: string, body: { task: string; run?: string; source_name?: string; measured: unknown }) {
    return call<{ ok: boolean; measured: FemCalMeasuredSummary }>("/fem/tasks/calibration/measured", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 30000,
    });
  },
  calibrationFreezePlan(key: string, body: FemCalFreezePlanRequest) {
    return call<{ ok: boolean; duplicate: boolean; plan: FemCalPlan }>("/fem/tasks/calibration/plan", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 30000,
    });
  },
  calibrationEvaluate(key: string, body: { task: string; run?: string; result_version: string; reveal_holdout?: boolean }) {
    return call<{ ok: boolean; evaluation: FemCalEvaluation }>("/fem/tasks/calibration/evaluate", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 60000,
    });
  },
  calParams(key: string, task: string, run?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    return call<FemCalParamsStatus>("/fem/tasks/calibration/params?" + params.toString(), { key, timeout: 20000 });
  },
  calRegisterParam(key: string, body: FemCalRegisterParamRequest) {
    return call<{ ok: true; status: FemCalParamsStatus }>("/fem/tasks/calibration/params", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 20000,
    });
  },
  calRounds(key: string, task: string, run?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    return call<FemCalRoundsStatus>("/fem/tasks/calibration/rounds?" + params.toString(), { key, timeout: 20000 });
  },
  calCreateProposal(key: string, body: FemCalCreateProposalRequest) {
    return call<{ ok: true; duplicate: boolean; proposal: FemCalProposal }>("/fem/tasks/calibration/proposals", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 130000,
    });
  },
  calDecideProposal(key: string, proposalId: string, body: FemCalDecisionRequest) {
    return call<FemCalDecisionResponse>(`/fem/tasks/calibration/proposals/${encodeURIComponent(proposalId)}/decision`, {
      method: "POST",
      key,
      body: JSON.stringify({ ...body, proposal_id: proposalId }),
      timeout: 30000,
    });
  },
  calUpdateBudget(key: string, body: FemCalBudgetRequest) {
    return call<{ ok: true; budget: FemCalBudget; status: FemCalRoundsStatus }>("/fem/tasks/calibration/budget", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 20000,
    });
  },
  calExhaustionDecision(key: string, body: FemCalExhaustionDecisionRequest) {
    return call<{ ok: true; duplicate: boolean; decision: FemCalExhaustionDecision; status: FemCalRoundsStatus }>("/fem/tasks/calibration/exhaustion", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 20000,
    });
  },
  calMultiRoundAuth(key: string, body: FemCalMultiRoundAuthRequest) {
    return call<{ ok: true; duplicate: boolean; multiRoundAuth: FemCalMultiRoundAuthStatus; status: FemCalRoundsStatus }>("/fem/tasks/calibration/authorization", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 20000,
    });
  },
  calAuto(key: string, task: string, run?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    return call<FemAutoStatus>("/fem/tasks/calibration/auto?" + params.toString(), { key, timeout: 20000 });
  },
  calAutoControl(key: string, body: { task: string; run?: string; action: "start" | "stop" | "solve"; kind?: "model" | "round" | "batch" | "rsm" | "candidate" | "change"; id?: string }) {
    return call<FemAutoStatus>("/fem/tasks/calibration/auto", { method: "POST", key, body: JSON.stringify(body), timeout: 20000 });
  },
  calReconfirmRound(key: string, body: { task: string; run?: string; round_id: string }) {
    return call<{ ok: true; roundId: string; approvalEpoch: number }>("/fem/tasks/calibration/rounds/reconfirm", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 20000,
    });
  },
  credibility(key: string, task: string, version: string, run?: string) {
    const params = new URLSearchParams({ task, version });
    if (run) params.set("run", run);
    return call<FemCredStatus>("/fem/tasks/credibility?" + params.toString(), { key, timeout: 30000 });
  },
  audit(key: string, task: string, version: string, run?: string) {
    const params = new URLSearchParams({ task, version });
    if (run) params.set("run", run);
    return call<FemAuditStatus>("/fem/tasks/audit?" + params.toString(), { key, timeout: 60000 });
  },
  stopc(key: string, task: string, version: string, run?: string) {
    const params = new URLSearchParams({ task, version });
    if (run) params.set("run", run);
    return call<FemStopCStatus>("/fem/tasks/stopc?" + params.toString(), { key, timeout: 60000 });
  },
  stopcDecision(key: string, body: FemStopCDecisionRequest) {
    return call<FemStopCDecisionResponse>("/fem/tasks/stopc/decision", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 60000,
    });
  },
  versions(key: string, task: string, run?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    return call<FemVersionsResponse>("/fem/tasks/versions?" + params.toString(), { key, timeout: 30000 });
  },
  compareVersions(key: string, task: string, a: string, b: string, run?: string) {
    const params = new URLSearchParams({ task, a, b });
    if (run) params.set("run", run);
    return call<FemVersionCompareResponse>("/fem/tasks/versions/compare?" + params.toString(), { key, timeout: 60000 });
  },
  branchFromCheckpoint(key: string, body: FemBranchRequest) {
    return call<FemBranchResponse>("/fem/tasks/branch", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 130000,
    });
  },
  switchActiveRun(key: string, body: { task: string; run: string; confirmed: boolean }) {
    return call<FemSwitchRunResponse>("/fem/tasks/runs/switch", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 35000,
    });
  },
  dialogueList(key: string, task: string, run?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    return call<FemDialogueListResponse>("/fem/tasks/dialogue?" + params.toString(), { key, timeout: 15000 });
  },
  dialogueAsk(key: string, body: { task: string; run?: string; question: string; requestId?: string; contextView?: string; contextComponent?: string; forward?: boolean }) {
    return call<FemDialogueMessage>("/fem/tasks/dialogue/ask", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 20000,
    });
  },
  dialogueRetry(key: string, body: { task: string; run?: string; messageId: string }) {
    return call<FemDialogueMessage>("/fem/tasks/dialogue/retry", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 20000,
    });
  },
  async dialogueImageBlob(key: string, task: string, path: string, run?: string): Promise<Blob> {
    const params = new URLSearchParams({ task, path });
    if (run) params.set("run", run);
    const response = await fetch(connectorUrl + "/fem/tasks/dialogue/image?" + params.toString(), {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    return response.blob();
  },
  questionsList(key: string, task: string, run?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    return call<FemQuestionsListResponse>("/fem/tasks/questions?" + params.toString(), { key, timeout: 20000 });
  },
  questionsAnswer(key: string, body: FemQuestionsAnswerRequest) {
    return call<FemQuestionsAnswerResponse>("/fem/tasks/questions/answer", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 25000,
    });
  },
  linksIndex(key: string, task: string, run?: string, q?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    if (q && q.trim()) params.set("q", q.trim());
    return call<FemLinksIndexResponse>("/fem/tasks/links?" + params.toString(), { key, timeout: 20000 });
  },
  linksCorrection(key: string, body: { task: string; run?: string; componentId: string; field: string; valueSha256: string; newValue: string; page?: string; note?: string; requestId: string }) {
    return call<FemLinkCorrectionRecord>("/fem/tasks/links/correction", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 20000,
    });
  },
  linksLock(key: string, body: { task: string; run?: string; componentId: string; field: string; valueSha256: string; locked: boolean }) {
    return call<FemLinkLockRecord>("/fem/tasks/links/lock", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 20000,
    });
  },
  refs(key: string, query: { task?: string; run?: string; q?: string; topic?: string; role?: string; system?: string; limit?: number }) {
    const params = new URLSearchParams();
    if (query.task) params.set("task", query.task);
    if (query.run) params.set("run", query.run);
    if (query.q) params.set("q", query.q);
    if (query.topic) params.set("topic", query.topic);
    if (query.role) params.set("role", query.role);
    if (query.system) params.set("system", query.system);
    if (query.limit) params.set("limit", String(query.limit));
    return call<FemRefsResponse>("/fem/tasks/refs?" + params.toString(), { key, timeout: 30000 });
  },
  walking(key: string, task: string, run?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    return call<FemWalkingStatus>("/fem/tasks/walking?" + params.toString(), { key, timeout: 30000 });
  },
  uploadWalkingRecord(key: string, body: {
    task: string;
    run?: string;
    fileName: string;
  } & ({
    group: "metadata";
    content?: string;
    contentBase64?: string;
    xOrigin: "north" | "south";
    yOrigin: "west" | "east";
    bridgeLengthIn: number;
    bridgeWidthIn: number;
  } | {
    content: string;
    units: FemWalkUnit;
    sampleRateHz: number;
    group: "test" | "blind";
  })) {
    return call<FemWalkResponse>("/fem/tasks/walking/record", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 60000,
    });
  },
  predictWalking(key: string, body: { task: string; run?: string; requestId?: string }) {
    return call<FemWalkResponse>("/fem/tasks/walking/predict", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 270000,
    });
  },
  revealWalking(key: string, body: { task: string; run?: string; predictionId: string; predictionSha256: string; group: "test" | "blind" }) {
    return call<FemWalkResponse>("/fem/tasks/walking/reveal", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 150000,
    });
  },
  researchLog(key: string, task: string, run?: string, kind?: string, limit?: number) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    if (kind) params.set("kind", kind);
    if (limit) params.set("limit", String(limit));
    return call<FemResearchLogResponse>("/fem/tasks/research-log?" + params.toString(), { key, timeout: 20000 });
  },
  setResearchLogConfig(key: string, body: { task: string; run?: string; enabled: boolean }) {
    return call<{ ok: true; task: string; run: string; enabled: boolean; updatedAt: string; separateFromAudit: true }>("/fem/tasks/research-log/config", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 15000,
    });
  },
  exportResearchLog(key: string, body: { task: string; run?: string; projectName?: string; redact: boolean }) {
    return call<Record<string, unknown>>("/fem/tasks/research-log/export", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 30000,
    });
  },
  deleteResearchLog(key: string, body: { task: string; run?: string; confirm: true }) {
    return call<{ ok: true; task: string; run: string; deletedEvents: number; auditAffected: false }>("/fem/tasks/research-log/delete", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 15000,
    });
  },
  async finalDelivery(key: string, task: string, version: string, run?: string, file?: string): Promise<{ blob: Blob; filename: string }> {
    const params = new URLSearchParams({ task, version });
    if (run) params.set("run", run);
    if (file) params.set("file", file);
    const response = await fetch(connectorUrl + "/fem/tasks/final-delivery?" + params.toString(), {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    const disp = response.headers.get("Content-Disposition") ?? "";
    const m = /filename="([^"]+)"/.exec(disp);
    const filename = m?.[1] ?? (file ? file.split("/").pop() ?? file : `final-delivery-${task}-${version}.zip`);
    return { blob: await response.blob(), filename };
  },
  async caePackage(key: string, task: string, version: string, run?: string): Promise<{ blob: Blob; filename: string }> {
    const params = new URLSearchParams({ task, version });
    if (run) params.set("run", run);
    const response = await fetch(connectorUrl + "/fem/tasks/cae/package?" + params.toString(), {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    const disp = response.headers.get("Content-Disposition") ?? "";
    const m = /filename="([^"]+)"/.exec(disp);
    const filename = m?.[1] ?? `cae-export-${task}-${version}.zip`;
    return { blob: await response.blob(), filename };
  },
  async caeUpload(
    key: string,
    opts: { task: string; run?: string; version: string; inpSha256: string; requestId: string; file: File | Blob },
  ): Promise<{
    ok: boolean;
    duplicate: boolean;
    record: {
      caeFile: string;
      caeSha256: string;
      inpSha256: string;
      size: number;
      headerRecognized?: boolean;
      headerFormat?: string;
      headerNote?: string;
      headerNoteEn?: string;
      abaqusVerified?: boolean;
    };
  }> {
    const params = new URLSearchParams({
      task: opts.task,
      version: opts.version,
      inpSha256: opts.inpSha256,
      requestId: opts.requestId,
    });
    if (opts.run) params.set("run", opts.run);
    const response = await fetch(connectorUrl + "/fem/tasks/cae/upload?" + params.toString(), {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/octet-stream" },
      body: opts.file,
      signal: AbortSignal.timeout(60000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    return data as {
      ok: boolean;
      duplicate: boolean;
      record: {
        caeFile: string;
        caeSha256: string;
        inpSha256: string;
        size: number;
        headerRecognized?: boolean;
        headerFormat?: string;
        headerNote?: string;
        headerNoteEn?: string;
        abaqusVerified?: boolean;
      };
    };
  },
  calReveal(key: string, body: FemCalRevealRequest) {
    return call<FemCalRevealResponse>("/fem/tasks/calibration/reveal", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 60000,
    });
  },
  async calRoundPackage(key: string, task: string, roundId: string, run?: string): Promise<{ blob: Blob; filename: string; modelSha256: string; modelFile: string; runId: string; roundId: string }> {
    const params = new URLSearchParams({ task, round: roundId });
    if (run) params.set("run", run);
    const response = await fetch(connectorUrl + "/fem/tasks/calibration/round-package?" + params.toString(), {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    const disp = response.headers.get("Content-Disposition") || "";
    const m = disp.match(/filename="([^"]+)"/i);
    return {
      blob: await response.blob(),
      filename: m?.[1] || `solve-${task}-${roundId}.zip`,
      modelSha256: response.headers.get("X-Model-Sha256") || "",
      modelFile: response.headers.get("X-Model-File") || "",
      runId: response.headers.get("X-Run-Id") || "",
      roundId: response.headers.get("X-Round-Id") || roundId,
    };
  },
  calBatches(key: string, task: string, run?: string, batchId?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    if (batchId) params.set("batch", batchId);
    return call<FemCalBatchesStatus>("/fem/tasks/calibration/batches?" + params.toString(), { key, timeout: 20000 });
  },
  calCreateBatch(key: string, body: FemCalCreateBatchRequest) {
    return call<{ ok: true; batch: FemCalBatch }>("/fem/tasks/calibration/batches", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 180000,
    });
  },
  calDecideBatch(key: string, batchId: string, body: FemCalBatchDecisionRequest) {
    return call<FemCalBatchDecisionResponse>(`/fem/tasks/calibration/batches/${encodeURIComponent(batchId)}/decision`, {
      method: "POST",
      key,
      body: JSON.stringify({ ...body, batch_id: batchId }),
      timeout: 30000,
    });
  },
  async calBatchPackage(key: string, task: string, batchId: string, run?: string): Promise<{ blob: Blob; filename: string; batchId: string; runId: string }> {
    const params = new URLSearchParams({ task, batch: batchId });
    if (run) params.set("run", run);
    const response = await fetch(connectorUrl + "/fem/tasks/calibration/batches/package?" + params.toString(), {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    const disp = response.headers.get("Content-Disposition") || "";
    const m = disp.match(/filename="([^"]+)"/i);
    return {
      blob: await response.blob(),
      filename: m?.[1] || `batch-solve-${task}-${batchId}.zip`,
      batchId: response.headers.get("X-Batch-Id") || batchId,
      runId: response.headers.get("X-Run-Id") || "",
    };
  },
  async calUploadBatchResults(key: string, task: string, batchId: string, file: Blob, run?: string): Promise<FemCalBatchUploadResponse> {
    const headers: Record<string, string> = {
      Authorization: "Bearer " + key,
      "Content-Type": "application/zip",
      "X-Task": task,
      "X-Batch-Id": batchId,
    };
    if (run) headers["X-Run"] = run;
    const response = await fetch(connectorUrl + "/fem/tasks/calibration/batches/results", {
      method: "POST",
      headers,
      body: file,
      signal: AbortSignal.timeout(120000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    return data as FemCalBatchUploadResponse;
  },
  calRsm(key: string, task: string, run?: string, rsmId?: string) {
    const params = new URLSearchParams({ task });
    if (run) params.set("run", run);
    if (rsmId) params.set("rsm", rsmId);
    return call<FemCalRsmStatus>("/fem/tasks/calibration/rsm?" + params.toString(), { key, timeout: 20000 });
  },
  calRsmDesign(key: string, body: { task: string; run?: string; base?: { kind: "model" | "round"; id?: string; model_sha256?: string }; params: string[]; n_fit?: number; seed?: number }) {
    return call<{ ok: true; rsm: FemCalRsmRun }>("/fem/tasks/calibration/rsm", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 180000,
    });
  },
  calRsmDecide(key: string, body: { task: string; run?: string; rsm_id: string; action: "approve" | "reject"; reason?: string; requestId?: string }) {
    return call<{ ok: true; duplicate: boolean; rsm: FemCalRsmRun }>("/fem/tasks/calibration/rsm/decision", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 30000,
    });
  },
  async calRsmPackage(key: string, task: string, rsmId: string, run?: string): Promise<{ blob: Blob; filename: string }> {
    const params = new URLSearchParams({ task, rsm: rsmId });
    if (run) params.set("run", run);
    const response = await fetch(connectorUrl + "/fem/tasks/calibration/rsm/package?" + params.toString(), {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    const disp = response.headers.get("Content-Disposition") || "";
    const m = disp.match(/filename="([^"]+)"/i);
    return { blob: await response.blob(), filename: m?.[1] || `rsm-solve-${task}-${rsmId}.zip` };
  },
  async calRsmUploadResults(key: string, task: string, rsmId: string, file: Blob, run?: string): Promise<{ ok: true; stored: string[]; duplicates: string[]; failed: { sample_id: string; reason: string }[]; unmatched: { sample_id: string | null; model_sha256: string; reason: string }[]; missingSampleIds: string[]; rsm: FemCalRsmRun }> {
    const headers: Record<string, string> = {
      Authorization: "Bearer " + key,
      "Content-Type": "application/zip",
      "X-Task": task,
      "X-Rsm-Id": rsmId,
    };
    if (run) headers["X-Run"] = run;
    const response = await fetch(connectorUrl + "/fem/tasks/calibration/rsm/results", {
      method: "POST",
      headers,
      body: file,
      signal: AbortSignal.timeout(120000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    return data;
  },
  calRsmFit(key: string, body: { task: string; run?: string; rsm_id: string; max_val_err_pct?: number }) {
    return call<{ ok: boolean; code?: string; error?: string; rsm: FemCalRsmRun }>("/fem/tasks/calibration/rsm/fit", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 180000,
    });
  },
  async calRsmCandidatePackage(key: string, task: string, rsmId: string, candidateId = "C1", run?: string): Promise<{ blob: Blob; filename: string; modelSha256: string }> {
    const params = new URLSearchParams({ task, rsm: rsmId, candidate: candidateId });
    if (run) params.set("run", run);
    const response = await fetch(connectorUrl + "/fem/tasks/calibration/rsm/candidate-package?" + params.toString(), {
      method: "GET",
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      discardRejectedKey(response.status, data, key);
      throw new ConnectorError((data as { error?: string }).error ?? "HTTP " + response.status, response.status);
    }
    const disp = response.headers.get("Content-Disposition") || "";
    const m = disp.match(/filename="([^"]+)"/i);
    return {
      blob: await response.blob(),
      filename: m?.[1] || `rsm-candidate-${rsmId}-${candidateId}.zip`,
      modelSha256: response.headers.get("X-Model-Sha256") || "",
    };
  },
  calRsmPromote(key: string, body: { task: string; run?: string; rsm_id: string; candidate_id: string; reason: string; requestId?: string }) {
    return call<{ ok: true; duplicate: boolean; roundId: string }>("/fem/tasks/calibration/rsm/promote", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 30000,
    });
  },
  calRsmReveal(key: string, body: { task: string; run?: string; rsm_id: string; candidate_id: string; expected_plan_id: string; reason: string; requestId?: string }) {
    return call<{ ok: true; reveal: unknown }>("/fem/tasks/calibration/rsm/reveal", {
      method: "POST",
      key,
      body: JSON.stringify(body),
      timeout: 60000,
    });
  },
};

export type FemCalParamItem = {
  path: string;
  currentValue: number;
  locked: boolean;
  lockedReason: string | null;
  kind: "uncertain" | "known_fact" | null;
  lower: number | null;
  upper: number | null;
  unit: string;
  basis: string;
  physicalState: string;
  registered: boolean;
  eligible: boolean;
  statusNote: string;
  updatedAt: string | null;
};
export type FemCalParamsStatus = {
  task: string;
  run: string;
  baseModel: string;
  baseModelSha256: string;
  planId: string | null;
  planSha256: string | null;
  params: FemCalParamItem[];
};
export type FemCalRegisterParamRequest = {
  task: string;
  run?: string;
  path: string;
  lower?: number | null;
  upper?: number | null;
  unit: string;
  basis: string;
  kind: "uncertain" | "known_fact";
  physical_state?: string;
};
export type FemCalChange = {
  path: string;
  old?: number;
  new: number;
  lower?: number;
  upper?: number;
  unit?: string;
};
export type FemCalBaseRef = {
  kind: "model" | "round";
  id: string;
  model_file?: string;
  model_sha256: string;
};
export type FemCalProposal = {
  proposal_id: string;
  task: string;
  run: string;
  status: "pending" | "approved" | "rejected";
  created: string;
  expires_at: string;
  expires_hours: number;
  base: FemCalBaseRef;
  changes: FemCalChange[];
  reason: string;
  expected_effect: string;
  plan_id: string;
  plan_sha256: string;
  build_script: string;
  repro_mode: string;
  candidate_job: string;
  candidate_model_file: string;
  candidate_model_sha256: string;
  inp_diff: FemStopAInpDiff | null;
  decision?: { action: "approve" | "reject"; reason: string; created: string; round_id?: string | null; by?: string; auth_id?: string; approval_source?: string };
  auto_approval?: { approved: boolean; by?: string; auth_id?: string | null; round_id?: string | null; reasons?: string[]; detail?: string };
};
export type FemCalEvalMode = {
  label: string;
  role: string;
  measured_hz: number | null;
  calc_mode: number | null;
  calc_hz: number | null;
  error_pct: number | null;
  mac: number | null;
  mac_reason: string | null;
  status: string;
  reasons: string[];
};
export type FemCalModeDiffItem = {
  label: string;
  beforeErrPct: number;
  afterErrPct: number;
  beforeMac: number | null;
  afterMac: number | null;
};
export type FemCalRound = {
  round_id: string;
  proposal_id: string;
  parent: FemCalBaseRef;
  changes: FemCalChange[];
  reason: string;
  expected_effect: string;
  plan_id: string;
  plan_sha256: string;
  model_file: string;
  model_sha256: string;
  inp_diff: FemStopAInpDiff | null;
  scope: string;
  status: string;
  solve_status: string;
  result_version: string | null;
  evaluation_id: string | null;
  evaluation?: { overall: string; modes: FemCalEvalMode[]; summary: { required: number; passed: number; max_abs_error_pct: number | null; min_mac: number | null } } | null;
  evaluationStale?: boolean;
  staleEvaluation?: { overall: string; modes: FemCalEvalMode[]; summary: { required: number; passed: number; max_abs_error_pct: number | null; min_mac: number | null } } | null;
  evaluation_error?: string | null;
  evaluation_error_code?: string | null;
  keepReason?: string | null;
  rf_z_over_weight: number | null;
  feasible?: boolean | null;
  infeasibleReason?: string | null;
  invalidatedByPause?: boolean;
  modeComparison?: { improved: FemCalModeDiffItem[]; worsened: FemCalModeDiffItem[]; unchanged: string[] };
  created: string;
};
export type FemCalBaseline = {
  modelFile: string | null;
  modelSha256: string | null;
  evaluated: boolean;
  resultVersion: string | null;
  evaluationId: string | null;
  rf_z_over_weight: number | null;
  evaluation?: { overall: string; modes: FemCalEvalMode[]; summary: { required: number; passed: number; max_abs_error_pct: number | null; min_mac: number | null } } | null;
  keepReason?: string | null;
  isBest?: boolean;
};
export type FemCalBudget = {
  max_rounds: number;
  max_solves: number;
  max_no_improve: number;
  reason: string;
  created: string | null;
  is_default: boolean;
  default_note: string | null;
};
export type FemCalStopCondition = {
  code: string;
  message: string;
  nextStepZh?: string | null;
  nextStepEn?: string | null;
  active: boolean;
};
export type FemCalExhaustionChoice = "add_info" | "record_inference_continue" | "proceed_stop_c";
export type FemCalExhaustionDecision = {
  id: string;
  requestId?: string | null;
  choice: FemCalExhaustionChoice;
  note: string;
  stop_reason: string | null;
  after_round_count: number;
  after_solve_count: number;
  by: string;
  created: string;
  tolerancesChanged: boolean;
};
export type FemCalExhaustionGate = {
  blocking: boolean;
  triggered: boolean;
  reason: string | null;
  choices: FemCalExhaustionChoice[];
  resolution: FemCalExhaustionDecision | null;
  waived?: { choice: string; reason: string; decision_id?: string; after_solve_count?: number } | null;
};
export type FemCalExhaustionDecisionRequest = {
  task: string;
  run?: string;
  choice: FemCalExhaustionChoice;
  note?: string;
  plan_sha256?: string | null;
  model_sha256?: string | null;
  requestId?: string;
};
export type FemCalMultiRoundAuth = {
  auth_id: string;
  revoked?: boolean;
  allowed_params?: { path: string; lower: number; upper: number }[];
  max_rounds?: number;
  max_solves?: number;
  used_rounds?: number;
  used_solves?: number;
  expires_at?: string;
  reason?: string;
  by?: string;
  approval_source?: string;
  created?: string;
};
export type FemCalMultiRoundAuthStatus = {
  active: boolean;
  mode: "per_round" | "bounded_multi_round";
  auth: FemCalMultiRoundAuth | null;
  invalidReasons: string[];
};
export type FemAutoStatus = {
  ok: true;
  task: string;
  run: string;
  abaqusAvailable: boolean;
  state: {
    status: "idle" | "running" | "done" | "stopped" | "failed" | "interrupted";
    code?: string;
    zh?: string;
    en?: string;
    target?: string | null;
    workDir?: string;
    errors?: string[];
    log: { t: string; zh: string; en: string }[];
  };
};
export type FemCalMultiRoundAuthRequest = {
  task: string;
  run?: string;
  action: "grant" | "revoke";
  reason?: string;
  max_rounds?: number;
  max_solves?: number;
  expires_at?: string;
  allowed_params?: { path: string; lower: number; upper: number }[];
  requestId?: string;
};
export type FemCalRoundsStatus = {
  task: string;
  run: string;
  planId: string | null;
  planSha256: string | null;
  modelSha256?: string | null;
  baseline?: FemCalBaseline;
  baselineEvaluated?: boolean;
  proposals: FemCalProposal[];
  rounds: FemCalRound[];
  budget: FemCalBudget;
  runState: string | null;
  paused: boolean;
  controlEpoch: number;
  roundCount: number;
  solveCount: number;
  noImproveStreak: number;
  bestFeasibleId: string | null;
  lastTrialId: string | null;
  stopCondition: FemCalStopCondition | null;
  exhaustionGate?: FemCalExhaustionGate;
  multiRoundAuth?: FemCalMultiRoundAuthStatus;
  rfToleranceDefault: number;
  rfToleranceNote: string;
};
export type FemCalCreateProposalRequest = {
  task: string;
  run?: string;
  base: { kind: "model" | "round"; id: string; model_sha256: string };
  changes: { path: string; new: number }[];
  reason: string;
  expected_effect: string;
  expires_hours?: number;
  idempotencyKey?: string;
  build_script?: string;
};
export type FemCalDecisionRequest = {
  task: string;
  run?: string;
  proposal_id?: string;
  action: "approve" | "reject";
  reason?: string;
  idempotencyKey?: string;
};
export type FemCalDecisionResponse = {
  ok: boolean;
  duplicate: boolean;
  roundId: string | null;
  decision: { decision_id: string; proposal_id: string; action: "approve" | "reject"; reason: string; created: string; round_id?: string | null };
};
export type FemCalBudgetRequest = {
  task: string;
  run?: string;
  max_rounds: number;
  max_solves: number;
  max_no_improve: number;
  reason: string;
};
export type FemCredItemId = "fit" | "motion" | "state" | "check" | "supports" | "weight" | "modes" | "count" | "ranges";
export type FemCredItemStatus = "pass" | "fail" | "not_checked" | "pending_reveal";
export type FemCredOverallCode = "success" | "check_pending" | "check_failed" | "not_shown" | "undetermined" | "not_reached";
export type FemCredEvidence = {
  label: string;
  value: string | number | null;
  unit: string;
  source_file: string;
};
export type FemCredItem = {
  id: FemCredItemId;
  status: FemCredItemStatus;
  reason: string;
  evidence: FemCredEvidence[];
  threshold: string | null;
  threshold_is_default: boolean;
  independence_lost?: boolean;
  blind_check?: boolean;
  visible_before_freeze?: string[];
  reveal_id?: string | null;
  set_verdict?: string | null;
};
export type FemCredRevealSummary = {
  reveal_id: string | null;
  revealed_at: string | null;
  reason: string | null;
  blind_check: boolean | null;
  independence_lost: boolean | null;
  visible_before_freeze: string[] | null;
  set_verdict: string | null;
};
export type FemCredStatus = {
  task: string;
  run: string;
  version: string;
  resultVersion: string | null;
  modelFile: string | null;
  modelSha256: string | null;
  planId: string | null;
  planSha256: string | null;
  overall: FemCredOverallCode;
  failed: FemCredItemId[];
  not_checked: FemCredItemId[];
  pending: FemCredItemId[];
  items: FemCredItem[];
  revealed: boolean;
  reveal: FemCredRevealSummary | null;
  independenceLost: boolean;
  availableVersions: string[];
  disclaimer: string;
};
export type FemCalRevealRequest = {
  task: string;
  run?: string;
  version: string;
  expected_plan_id: string;
  reason: string;
  idempotencyKey: string;
};
export type FemCalRevealResponse = {
  ok: true;
  duplicate: boolean;
  reveal: Record<string, unknown>;
};

export type FemStopAParamDiff = { key: string; before: unknown; after: unknown; kind: "added" | "removed" | "changed" };
export type FemStopAInpDiff = {
  changed: boolean;
  /** Same name in both files, different numbers. */
  values?: { name: string; before: string; after: string }[];
  materials: { added: string[]; removed: string[]; beforeCount: number; afterCount: number };
  sections: { added: string[]; removed: string[]; beforeCount: number; afterCount: number };
  elements: { before: number; after: number; delta: number };
  supports: { beforeCount: number; afterCount: number; added: string[]; removed: string[] };
  mass: { beforeCount: number; afterCount: number; beforeTotal: number; afterTotal: number; totalDelta: number };
};
export type FemStopASnapshotRef = {
  source: string; id: string; created: string | null; modelFile: string | null; modelSha256: string | null;
};
export type FemStopAEvidence = {
  questionId: string;
  questionText: string;
  decisionId: string | null;
  answer: string;
  choice: string;
  answeredAt: string | null;
  by: string;
  source: "engineer" | "ai_proxy";
  aiProxy: boolean;
  aiConfirmed: boolean;
  sourceLabel: string;
  beforeAvailable: boolean;
  afterAvailable: boolean;
  before: FemStopASnapshotRef | null;
  after: FemStopASnapshotRef | null;
  modelChanged: boolean | null;
  /** Other questions answered before the same rebuild; the change cannot be split between them. */
  sharedWith?: string[];
  paramsDiff: FemStopAParamDiff[];
  inpDiff: FemStopAInpDiff | null;
};
export type FemStopASignoffRecord = {
  id: string;
  action: "approve" | "request_changes";
  run: string;
  modelFile: string;
  modelSha256: string;
  timestamp: string;
  comment: string;
  confirmedAiIds: string[];
  idempotencyKey?: string | null;
  pluginEndpoint?: string;
  pluginNoteRecorded?: boolean;
  valid?: boolean;
  invalidationReason?: string | null;
};
export type FemStopAModelCheckItem = {
  id: string;
  titleZh: string;
  titleEn: string;
  level: "blocking" | "warning" | "info" | "pass";
  severityRecognized?: boolean;
  rawSeverity?: string | null;
  message: string;
  messageZh?: string;
  components: string[];
  nodeCount: number;
  whyImportantZh: string;
  whyImportantEn: string;
  owner: "engineer" | "assistant" | "solver" | "none";
};
export type FemStopAModelChecks = {
  recorded: boolean;
  created: string | null;
  status: string | null;
  counts: { blocking: number; warning: number; info: number; pass: number };
  items: FemStopAModelCheckItem[];
};
export type FemStopAStatus = {
  task: string;
  run: string;
  projectName: string;
  modelFile: string | null;
  modelSha256: string | null;
  openQuestions: { id: string; text: string; why: string }[];
  evidence: FemStopAEvidence[];
  unconfirmedAiIds: string[];
  canSignOff: boolean;
  blockers: { openQuestions: number; unconfirmedAi: number; missingModel: boolean };
  signoff: FemStopASignoffRecord | null;
  history: FemStopASignoffRecord[];
  delivery: {
    available: boolean;
    reason: string | null;
    solveStatus: "solved" | "unsolved";
    solveSummary: Record<string, unknown> | null;
    caeStatus: "available" | "unavailable";
  };
  snapshots: FemStopASnapshotRef[];
  modelChecks?: FemStopAModelChecks;
};
export type FemStopASignoffRequest = {
  task: string;
  run?: string;
  action: "approve" | "request_changes";
  comment?: string;
  confirmedAiIds?: string[];
  modelSha256?: string;
  idempotencyKey?: string;
};
export type FemStopASignoffResponse = {
  ok: boolean;
  duplicate: boolean;
  decision: FemStopASignoffRecord;
  status: FemStopAStatus;
};

export type FemCalRole = "required" | "report" | "holdout";
export type FemCalFreqOp = "<" | "<=";
export type FemCalMacOp = ">" | ">=";

export type FemCalMeasuredModeSummary = {
  label: string;
  type: string;
  frequency: number | null;
  std: number | null;
  hasShape: boolean;
  sensorCount: number;
  hidden: boolean;
};

export type FemCalMeasuredSummary = {
  schema: string;
  sha256: string;
  units_length: string;
  source_name: string;
  created: string;
  modes: FemCalMeasuredModeSummary[];
};

export type FemCalPlanMode = {
  label: string;
  role: FemCalRole;
  freq_tol_pct: number;
  freq_op: FemCalFreqOp;
  mac_min: number;
  mac_op: FemCalMacOp;
  pinned_mode: number | null;
  pinned_version: string | null;
};

export type FemCalPlan = {
  plan_id: string;
  version: number;
  state: string;
  created: string;
  by: string;
  reason: string | null;
  measured_sha256: string;
  modes: FemCalPlanMode[];
  locked_params: string[];
  visible_before_freeze: string[];
  plan_sha256: string;
};

export type FemCalFreezePlanRequest = {
  task: string;
  run?: string;
  expected_plan_id: string | null;
  reason?: string;
  modes: FemCalPlanMode[];
  locked_params: string[];
  visible_before_freeze?: string[];
  idempotencyKey?: string;
};

export type FemCalCandidate = {
  mode: number;
  hz: number;
  mac: number;
  type?: string;
  type_zh?: string;
  type_en?: string;
  sensor_type?: string | null;
};

export type FemCalModeTypeInfo = {
  /** Element group that twists on its own in this mode (not a bridge mode). */
  member_group?: string | null;
  type: string;
  label_zh: string;
  label_en: string;
  reason?: string;
  share_long?: number | null;
  share_trans?: number | null;
  share_vert?: number | null;
  torsion_index?: number | null;
  nodes_for_90pct_energy?: number | null;
  sensor_type?: string | null;
  sensor_type_zh?: string | null;
  sensor_type_en?: string | null;
  lat_measured?: boolean | null;
};

export type FemCalModeEval = {
  label: string;
  role: FemCalRole;
  measured_hz: number | null;
  calc_mode: number | null;
  calc_hz: number | null;
  calc_mode_type?: string | null;
  calc_mode_type_info?: FemCalModeTypeInfo | null;
  error_pct: number | null;
  mac: number | null;
  mac_reason: string | null;
  status: "pass" | "fail" | "not_comparable" | "ambiguous" | "hidden";
  reasons: string[];
  candidates: FemCalCandidate[];
};

export type FemCalDiagnosisCause = {
  id: string;
  strength: "strong" | "medium" | "weak";
  kind: string;
  titleZh: string;
  titleEn: string;
  evidenceZh: string;
  evidenceEn: string;
  refs: string[];
  nextCheckZh: string;
  nextCheckEn: string;
};

export type FemCalDiagnosisModeDetail = {
  label: string;
  role: string;
  status: string;
  errorPct: number | null;
  mac: number | null;
  calcMode: number | null;
  calcModeType: string | null;
  topEnergyGroups: { group: string; nElements: number | null; sharePct: number }[];
  energyAvailable: boolean;
  sensorNote: string | null;
  ledgerSimplifications: { id: string; text: string; component: string }[];
};

export type FemCalDiagnosis = {
  readOnly: boolean;
  resultVersion: string;
  modelSha256: string | null;
  overallBias: {
    count: number;
    meanErrorPct: number | null;
    direction: string;
    summaryZh: string;
    summaryEn: string;
  };
  typeComparison: Record<string, { count: number; meanErrorPct: number; maxAbsErrorPct: number }>;
  vertVsTorsionDiffPct: number | null;
  outlierModes: { label: string; reason: string; errorPct: number | null; mac: number | null }[];
  localModes: { label: string; calcMode: number | null; nodesFor90Pct: number | null }[];
  energyAvailable: boolean;
  modeDetails: FemCalDiagnosisModeDetail[];
  supportStatus: {
    available: boolean;
    tensionCount: number;
    groupCount: number;
    summaryZh: string;
    summaryEn: string;
  };
  causes: FemCalDiagnosisCause[];
  pluginOutputs?: {
    explainAvailable: boolean;
    directionsAvailable: boolean;
    directionsCount: number;
  };
};

export type FemCalSensorMapRow = {
  sensor: string;
  direction: string;
  instance: string | null;
  node: number | null;
  distance: number | null;
  unit: string;
  threshold: number;
  included: boolean;
  reason: string | null;
};

export type FemCalEvaluation = {
  evaluation_id: string;
  plan_id: string;
  plan_sha256: string;
  result_version: string;
  model_sha256: string;
  measured_sha256: string;
  created: string;
  modes: FemCalModeEval[];
  overall: "met" | "not_met" | "undetermined";
  summary: {
    required: number;
    passed: number;
    max_abs_error_pct: number | null;
    min_mac: number | null;
  };
  coverage?: {
    feMax: number | null;
    measMax: number | null;
    need: number | null;
    factor: number;
    ok: boolean | null;
  };
  sensor_mapping?: FemCalSensorMapRow[];
  distance_threshold?: {
    value: number;
    unit: string;
    ratio: number;
    note: string;
  };
  diagnosis?: FemCalDiagnosis | null;
};

export type FemCalStatus = {
  task: string;
  run: string;
  stopA: {
    valid: boolean;
    modelFile: string | null;
    modelSha256: string | null;
    signoff: FemStopASignoffRecord | null;
  };
  measured: FemCalMeasuredSummary | null;
  currentPlan: FemCalPlan | null;
  /** False when the measured file was replaced after the plan was frozen. */
  planMatchesMeasured?: boolean;
  planHistory: FemCalPlan[];
  visibleBeforeFreeze: string[];
  resultVersions: FemResultVersion[];
  latestEvaluation: FemCalEvaluation | null;
  evaluations: FemCalEvaluation[];
  defaults: {
    freq_tol_pct: number;
    freq_op: FemCalFreqOp;
    mac_min: number;
    mac_op: FemCalMacOp;
    dist_ratio: number;
    cover_factor: number;
    note: string;
  };
};

export type FemResultVersion = {
  version: string;
  label: string;
  uploadedAt: string;
  sha256: string;
  sizeBytes?: number;
  modelFile?: string | null;
  modelSha256?: string | null;
  modes?: number;
  rfZOverWeight?: number | null;
  source?: string;
  bindingStatus: "bound" | "unbound";
  modelMatches: boolean | null;
};
export type FemResultsList = {
  task: string;
  run: string;
  currentModel: string | null;
  currentModelSha256: string | null;
  abaqusAvailable: boolean;
  versions: FemResultVersion[];
};

export type FemFileRole = "drawing" | "description" | "data" | "model" | "skip";
export type FemStartScope = "model" | "full" | "calibrate";
export type FemCodeSystem = "US" | "CN" | "US+CN";
export type FemControlAction = "pause" | "resume" | "stop";
export type FemDeclaration = { noMoreSources: boolean | null; codeSystem: string | null };
export type FemDeclareRequest = { name: string; run?: string; no_more_sources?: boolean; code_system?: FemCodeSystem | "" };
export type FemControlRequest = { name: string; run?: string; action: FemControlAction; reason?: string };
export type FemControlResponse = { ok: boolean; message: string; state: Record<string, unknown>; runState: string | null };
export type FemRunItem = { runId: string; created: string | null; state: string | null; stage: number | null; active: boolean };
export type FemRunsResponse = { name: string; activeRun: string | null; runs: FemRunItem[] };
export type FemStartTarget = {
  modes?: string[];
  compare?: "freq" | "freq_and_shape" | "";
  freq_tol_pct?: number;
  mac_min?: number;
  other?: string;
};
export type FemCaeModelsResponse = {
  ok: boolean;
  task: string;
  filename: string;
  sha256: string;
  abaqusAvailable: boolean;
  needsInp?: boolean;
  requiresSelection?: boolean;
  models: string[];
  error?: string;
  errorZh?: string;
};
export type FemTranslateStatus = {
  ok: boolean;
  task: string;
  run: string;
  to: "en" | "zh";
  state: string;
  ready?: boolean;
  done?: number;
  total?: number;
  replaced?: number;
  missing?: number;
  error?: string | null;
  replayed?: boolean;
};
export type FemStart = {
  name: string; lang: "zh" | "en"; purpose: string; text: string; files: Record<string, FemFileRole>; title?: string;
  scope?: FemStartScope;
  sources_complete?: boolean;
  code_system?: FemCodeSystem;
  target?: FemStartTarget;
  caeModel?: string;
};
export type FemStep = {
  id: "inputs" | "read" | "sheet" | "check" | "build" | "solve" | "verify" | "review";
  status: "todo" | "done" | "fail" | "ask"; running?: boolean; files?: string[]; jobs?: string[];
  read?: number; unread?: number; conflicts?: number; materials?: number; missing?: number; estimated?: number;
  n?: number; warn?: number; blocking?: number;
};
export type FemQuestion = { id: string; text: string; why: string; options: { label: string; text: string }[] };
export type FemSnapshot = {
  runId: string | null; stage?: number | string | null; state?: string; busy?: boolean; atReview?: boolean;
  declaration?: FemDeclaration;
  steps: FemStep[]; questions: FemQuestion[];
  host?: { busy?: boolean; turn?: number | null; elapsed_s?: number | null; last_error?: string | null };
};
/** GET /fem/tasks/sheet: the run's model sheet files, read by the connector (unknown JSON until femSheet.ts checks it). */
export type FemSheetData = {
  /** Stop A questions still asked; `related` = the plugin rows / assumptions each one is about (S1, M7, A1 …). */
  openQuestions?: { id: string; text: string; related?: string[] }[];
  runId: string | null; stage?: unknown; state?: unknown; sheet: unknown; resolved: unknown; components: unknown[]; drawings: string[];
  /** <run>/model/initial.build.json (the baseline; never a variant_* alternative) reduced by the connector (absent until the plugin has built the model). */
  build?: FemBuildData | null;
  /** The baseline's .inp file name (initial.inp). */
  paramsFile?: string | null;
  /** <run>/model/params.json, only _units, col_long_side and end_slide (older connectors leave it out). */
  params?: { _units?: string; col_long_side?: string; end_slide?: string } | null;
};
export type FemBuildData = {
  file?: string; title?: string; up?: string; units?: string;
  components: Record<string, {
    element?: string; material?: string; n_elements?: number; geometry: { points?: number[][]; [key: string]: unknown }[];
    /** inpgen section_data, only kind, dims (Abaqus *BEAM SECTION order), node_to_top and node_to_bottom (newer connectors). */
    section_data?: { kind?: string; dims?: number[]; node_to_top?: number; node_to_bottom?: number };
    /** The first n1 vector (local 1 of the beam section). */
    n1?: number[];
    /** The component's elset name, which model_ref.sections in the sheet points at. */
    elset?: string;
  }>;
  supports: Record<string, { condition?: string; dofs?: unknown; nodes: number[][] }>;
  materials?: unknown; counts?: unknown;
};

export type FemAuditEntry = {
  id: string;
  category: string;
  key: string;
  before: string;
  after: string;
  explained: boolean;
  params: string[];
  rounds: string[];
  causes: { param: string; rounds: string[]; method: string }[];
  source?: string;
  sourceLabelZh?: string;
  sourceLabelEn?: string;
  reason?: string;
};

export type FemFailureReason = {
  label: string;
  modeStatus: string;
  measuredHz: number | null;
  calcHz: number | null;
  errorPct: number | null;
  mac: number | null;
  category: "insufficient_data" | "model_issue" | "undetermined";
  categoryLabel: string;
  evidenceStrength: "strong" | "moderate" | "weak";
  rulesApplied: string[];
  evidence: { kind: string; status: string; detail?: string }[];
};

export type FemAuditStatus = {
  task: string;
  run: string;
  version: string;
  uncalibrated: boolean;
  baselineModel: string | null;
  baselineSha256: string | null;
  targetModel: string | null;
  targetSha256: string | null;
  changed: boolean;
  categoryCounts: Record<string, number>;
  unclassifiedCount: number;
  unexplainedCount: number;
  comparable?: boolean;
  explainedCount: number;
  totalDiffCount: number;
  truncated: boolean;
  entries: FemAuditEntry[];
  unexplained: FemAuditEntry[];
  failureReasons: FemFailureReason[];
  auditDigest: string;
  scriptName: string | null;
  lineageRounds: string[];
};

export type FemStopCDecisionRecord = {
  id: string;
  action: "accept" | "repair" | "need_info";
  run: string;
  version: string;
  modelSha256: string | null;
  planSha256: string | null;
  measuredSha256: string | null;
  auditDigest: string;
  toolJudgmentAtDecision: string;
  limitations: string;
  reason: string;
  acknowledgedItems: string[];
  timestamp: string;
  valid: boolean;
  invalidationReasons: string[];
  pluginEndpoint?: string;
  pluginNoteRecorded?: boolean;
};

export type FemStopCThreePart = {
  titleZh: string;
  titleEn: string;
  text: string;
  points: string[];
};

export type FemStopCStatus = {
  task: string;
  run: string;
  version: string;
  availableVersions: string[];
  binding: {
    version: string;
    modelSha256: string | null;
    planSha256: string | null;
    measuredSha256: string | null;
    auditDigest: string;
    credibilityDigest: string;
  };
  toolJudgment: {
    overall: string;
    labelZh: string;
    labelEn: string;
    failed: string[];
    notChecked: string[];
    pending: string[];
    note: string;
  };
  engineerDecision: FemStopCDecisionRecord | null;
  history: FemStopCDecisionRecord[];
  accepted: boolean;
  requiredAcknowledgements: { id: string; status: string; reason: string }[];
  threeParts: {
    canReproduce: FemStopCThreePart;
    dataCanDetermine: FemStopCThreePart;
    fragile: FemStopCThreePart;
  };
  credibility: FemCredStatus;
  audit: FemAuditStatus;
  failureReasons: FemFailureReason[];
  delivery: {
    available: boolean;
    reason: string | null;
    uncalibrated: boolean;
  };
  disclaimer: string;
};

export type FemStopCDecisionRequest = {
  task: string;
  run?: string;
  version: string;
  action: "accept" | "repair" | "need_info";
  limitations?: string;
  reason?: string;
  acknowledgedItems?: string[];
  modelSha256?: string | null;
  planSha256?: string | null;
  measuredSha256?: string | null;
  auditDigest?: string;
  credibilityDigest?: string;
  idempotencyKey?: string;
};

export type FemStopCDecisionResponse = {
  ok: boolean;
  duplicate: boolean;
  decision: FemStopCDecisionRecord;
  status: FemStopCStatus;
};

export type FemFinalManifestFile = {
  path: string;
  size: number;
  sha256: string | null;
  available: boolean;
  missing_reason: string | null;
  header_recognized?: boolean;
  header_format?: string;
  header_note?: string;
  header_note_en?: string;
  abaqus_verified?: boolean;
};

export type FemFinalManifest = {
  schema: string;
  task: string;
  run: string;
  version: string;
  uncalibrated: boolean;
  bridge_name: string;
  generated_at: string;
  tool_judgment: string;
  engineer_decision: string;
  holdout_redacted: boolean;
  files: FemFinalManifestFile[];
};

export type FemCalAssumptionAlternative = {
  assumption_id: string;
  title: string;
  statement: string;
  impact: string;
  component: string;
  param: string;
  status: string;
  alternatives: { index: number; text: string }[];
};

export type FemCalBatchVariantInput = {
  assumption_id: string;
  alternative_index: number;
  param_path: string;
  value: string | number | boolean;
};

export type FemCalBatchVariantAnalysis = {
  sample_id: string;
  assumption_id: string;
  assumption_title: string;
  alternative: string;
  param_path: string;
  base_value: unknown;
  value: unknown;
  solved: boolean;
  solve_status: string;
  deltas_hz: Record<string, number>;
  deltas_pct: Record<string, number>;
  track_mac: Record<string, number>;
  rf_change: number | null;
};

export type FemCalBatchSample = {
  sample_id: string;
  sample_kind?: "perturb" | "variant";
  assumption_id?: string;
  assumption_title?: string;
  alternative?: string;
  param_path: string;
  side: "+" | "-" | "variant";
  unit: string;
  base_value: number | string | boolean;
  value: number | string | boolean;
  actual_rel_change: number;
  perturb_pct: number;
  model_file: string;
  model_sha256: string | null;
  build_status: "ok" | "failed" | "no_effect";
  build_error: string | null;
  solve_status: "unsolved" | "ok" | "failed";
  solve_reason?: string | null;
  rf_z_over_weight?: number | null;
  result_uploaded_at?: string | null;
};

export type FemCalBatchSkippedSide = {
  param_path: string;
  side: "+" | "-";
  base_value: number;
  target_value: number;
  lower: number;
  upper: number;
  unit: string;
  reason: string;
  reason_en: string;
};

export type FemCalBatchExcludedMode = {
  label: string;
  reasons: string[];
  reason_text: string;
  sample_ids: string[];
};

export type FemCalBatchParamAnalysis = {
  path: string;
  unit: string;
  base_value: number;
  actual_rel_plus: number | null;
  actual_rel_minus: number | null;
  sensitivities: Record<string, number>;
  plus_sensitivities: Record<string, number>;
  minus_sensitivities: Record<string, number>;
  asymmetry: Record<string, number>;
  importance: number;
  relative_importance: number;
  max_abs_sensitivity: number;
  rf_change_plus: number | null;
  rf_change_minus: number | null;
};

export type FemCalBatchPair = {
  a: string;
  b: string;
  cosine: number | null;
  collinearity_index: number | null;
  indistinguishable: boolean;
  no_effect_params?: string[];
};

export type FemCalBatchAnalysis = {
  ready: boolean;
  reason?: string;
  message_zh?: string;
  message_en?: string;
  base_rf_z_over_weight?: number | null;
  effective_modes: string[];
  excluded_modes: FemCalBatchExcludedMode[];
  holdout_hidden_count: number;
  insufficient_data: boolean;
  n_effective_modes?: number;
  n_parameters?: number;
  parameters: FemCalBatchParamAnalysis[];
  variants?: FemCalBatchVariantAnalysis[];
  pairs: FemCalBatchPair[];
  collinearity_index_all: number | null;
  collinearity_threshold?: number;
  all_indistinguishable: boolean;
  mode_basis?: "plan" | "calculated";
  insensitive_params?: string[];
  missing_params?: string[];
  conclusion_zh: string;
  conclusion_en: string;
  sample_solved_count?: number;
};

export type FemCalBatch = {
  batch_id: string;
  task: string;
  run: string;
  status: "pending" | "approved" | "rejected";
  created: string;
  base: { kind: "model" | "round"; id: string; model_file: string; model_sha256: string };
  plan_id: string;
  plan_sha256: string;
  params: string[];
  perturb_pct: number;
  perturb_is_default: boolean;
  perturb_note: string;
  build_script: string;
  repro_mode: string;
  samples: FemCalBatchSample[];
  skipped_sides: FemCalBatchSkippedSide[];
  sample_count: number;
  planned_solves: number;
  build_failed_count: number;
  invalidatedByPause?: boolean;
  decision?: { decision_id: string; action: "approve" | "reject"; reason: string; created: string; approved_sample_count?: number };
  analysis?: FemCalBatchAnalysis;
};

export type FemCalBatchesStatus = {
  task: string;
  run: string;
  batches: FemCalBatch[];
  assumptionAlternatives?: FemCalAssumptionAlternative[];
  budget: FemCalBudget;
  solveCount: number;
  roundSolveCount?: number;
  batchSolveCount?: number;
  defaultPerturbPct: number;
  defaultPerturbNote: string;
  runState: string;
  paused: boolean;
};

export type FemCalCreateBatchRequest = {
  task: string;
  run?: string;
  base: { kind: "model" | "round"; id?: string; model_sha256?: string };
  params: string[];
  variants?: FemCalBatchVariantInput[];
  perturb_pct?: number;
};

export type FemCalBatchDecisionRequest = {
  task: string;
  run?: string;
  batch_id?: string;
  action: "approve" | "reject";
  reason?: string;
  idempotencyKey?: string;
};

export type FemCalBatchDecisionResponse = {
  ok: true;
  duplicate: boolean;
  decision: { decision_id: string; action: "approve" | "reject"; reason: string; created: string; approved_sample_count?: number };
  batch: FemCalBatch;
};

export type FemCalBatchUploadResponse = {
  ok: true;
  batchId: string;
  stored: string[];
  duplicates: string[];
  failed: { sample_id: string; reason: string }[];
  unmatched: { sample_id: string | null; model_sha256: string; reason: string }[];
  missingSampleIds: string[];
  batch: FemCalBatch;
  analysis: FemCalBatchAnalysis;
};

export type FemCalRsmEnv = {
  ready: boolean;
  python: string | null;
  numpy: boolean;
  rsmScript: string | null;
  missing: string[];
};

export type FemCalRsmSample = {
  sample_id: string;
  role: "fit" | "validation";
  x: Record<string, number>;
  model_file: string;
  model_sha256: string | null;
  build_status: "ok" | "failed";
  build_error: string | null;
  solve_status: "unsolved" | "ok" | "failed";
  solve_reason?: string | null;
};

export type FemCalRsmModeFit = {
  label: string;
  role: "required" | "holdout";
  hidden: boolean;
  ok: boolean | null;
  loo_rmse_pct?: number;
  val_max_pct?: number;
  val_err_pct?: number[];
  f_meas?: number;
};

export type FemCalRsmCandidate = {
  candidate_id: string;
  why: string;
  x: Record<string, number>;
  model_file: string | null;
  model_sha256: string | null;
  build_status: string;
  real_solved: boolean;
  result_version?: string | null;
  promoted_round_id: string | null;
};

export type FemCalRsmRun = {
  rsm_id: string;
  task: string;
  run: string;
  status: "pending" | "approved" | "rejected";
  created: string;
  plan_id: string;
  plan_sha256: string;
  params: { path: string; lower: number; upper: number; nominal: number; unit: string; basis: string }[];
  n_fit: number;
  n_validation: number;
  samples: FemCalRsmSample[];
  sample_count: number;
  build_failed_count: number;
  invalidatedByPause?: boolean;
  holdoutHiddenCount?: number;
  holdoutRevealed?: boolean;
  fit: {
    n_fit: number;
    n_validation: number;
    labels: string[];
    modes: Record<string, FemCalRsmModeFit>;
    val_limit_pct: number;
    val_passed: boolean;
    val_failed_modes: { label: string; val_max_pct: number | null; ok: boolean; reason?: string }[];
    missing_samples: string[];
    bad_samples: { sample_id: string; reason: string }[];
  } | null;
  calibration: {
    n_cloud: number;
    n_acceptable: number;
    acceptable_is_best_200?: boolean;
    calibration_modes: string[];
    check_modes: string[];
    identifiability: { name: string; lower: number; upper: number; share: number; level: string }[];
    warnings: { kind: string; severity: string; text: string }[];
    pick?: { x: Record<string, number>; err_pct: Record<string, number> };
    prediction?: Record<string, { lo: number; hi: number; point: number }>;
    options?: { id: string; why: string; x: Record<string, number>; err_pct: Record<string, number> }[];
  } | null;
  candidates: FemCalRsmCandidate[];
  reveal: unknown;
};

export type FemCalRsmStatus = {
  task: string;
  run: string;
  env: FemCalRsmEnv;
  runs: FemCalRsmRun[];
  budget: FemCalBudget;
  solveCount: number;
  runState: string;
  paused: boolean;
  defaultValErrLimitPct: number;
  defaultValErrNote: string;
  holdoutRevealed: boolean;
};

// M4-B: Versions, checkpoints, branching, run switch, compare, staged geometry
export type FemVersionRunMeta = {
  runId: string;
  active: boolean;
  label: string | null;
  created: string | null;
  ts: number;
  state: string | null;
  stage: number | null;
  scope: string | null;
  parentRun: string | null;
  fromCheckpoint: string | null;
  lastCheckpoint: string | null;
  isRunning: boolean;
  runningReasonZh: string | null;
  runningReasonEn: string | null;
};

export type FemVersionItem = {
  id: string;
  kind: "checkpoint" | "snapshot" | "round" | "change" | "current";
  dirName: string;
  label: string;
  note: string | null;
  created: string | null;
  ts: number;
  stage: number | null;
  step: string | null;
  state: string | null;
  by: string | null;
  parentId?: string | null;
  proposalId?: string | null;
  modelFile: string | null;
  modelSha256: string | null;
  solved: boolean;
  hasResultFiles: boolean;
  resultVersion: string | null;
  resultBinding: string | null;
  hasBuildJson: boolean;
  buildJsonFile: string | null;
  canBranch: boolean;
  canContinueFromRound?: boolean;
  maxAbsErrorPct?: number | null;
  minMac?: number | null;
  evalOverall?: string | null;
  evalId?: string | null;
};

export type FemConvergencePoint = {
  roundId: string;
  label: string;
  created: string | null;
  ts: number;
  solved: boolean;
  resultVersion: string | null;
  maxAbsErrorPct: number | null;
  minMac: number | null;
  overall: string | null;
  parentId?: string | null;
};

export type FemBuildComponentSummary = {
  id: string;
  elset: string;
  element: string | null;
  material: string | null;
  nElements: number | null;
  section: string | Record<string, unknown> | null;
  props: Record<string, unknown> | null;
  geometryHash: string;
  fullPointCount: number;
  bbox: number[] | null;
  polylines?: number[][][];
};

export type FemBuildDiff = {
  added: string[];
  removed: string[];
  modified: {
    id: string;
    changedFields: string[];
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  }[];
  unchanged: string[];
  unchangedCount: number;
};

export type FemStagedGeometry = {
  id: string;
  source: "checkpoint" | "snapshot" | "round" | "current";
  label: string;
  created: string | null;
  ts: number;
  file: string;
  sha256: string;
  up: string;
  title: string;
  componentCount: number;
  bbox: number[] | null;
  components: Record<string, FemBuildComponentSummary>;
  diffFromPrevious: FemBuildDiff | null;
};

export type FemVersionsResponse = {
  task: string;
  run: string;
  activeRun: string | null;
  isActiveRun: boolean;
  isRunning: boolean;
  runningReasonZh: string | null;
  runningReasonEn: string | null;
  runs: FemVersionRunMeta[];
  items: FemVersionItem[];
  convergence: FemConvergencePoint[];
  bestRound: FemConvergencePoint | null;
  stagedGeometries: FemStagedGeometry[];
  singleStageOnly: boolean;
  singleStageMessage: string | null;
};

export type FemBranchRequest = {
  task: string;
  run?: string;
  checkpoint: string;
  label?: string;
  idempotencyKey: string;
};

export type FemBranchResponse = {
  ok: true;
  duplicate: boolean;
  idempotencyKey: string;
  created: string;
  task: string;
  parentRun: string;
  fromCheckpoint: string;
  label: string | null;
  newRunId: string | null;
  activated: boolean;
  originalUnchanged: boolean;
  integrityCheck: {
    unchanged: boolean;
    beforeCount: number;
    afterCount: number;
    added: string[];
    removed: string[];
    modified: string[];
  };
  stdout?: string;
};

export type FemSwitchRunResponse = {
  ok: true;
  task: string;
  previousActiveRun: string | null;
  activeRun: string;
  stdout?: string;
};

export type FemVersionCompareModalRow = {
  label: string;
  role?: string | null;
  measuredHz?: number | null;
  modeA?: number | null;
  freqA?: number | null;
  errorPctA?: number | null;
  macA?: number | null;
  statusA?: string | null;
  modeB?: number | null;
  freqB?: number | null;
  errorPctB?: number | null;
  macB?: number | null;
  statusB?: string | null;
  deltaPct?: number | null;
  mac?: number | null;
  alignedBy: "measured_label" | "mac_tracking";
};

export type FemLocalEdit = { id: string; componentIds: string[]; property: string; before: number; after: number; unit?: string; elements: number };

export type FemVersionCompareResponse = {
  task: string;
  run: string;
  a: FemVersionItem;
  b: FemVersionItem;
  paramsAvailable: boolean;
  localEditsA?: FemLocalEdit[];
  localEditsB?: FemLocalEdit[];
  paramDiff: { path: string; before?: unknown; after?: unknown; kind?: string }[] | null;
  inpAvailable: boolean;
  inpDiff: Record<string, unknown> | null;
  componentDiffAvailable: boolean;
  componentDiff: FemBuildDiff | null;
  modal: {
    solvedA: boolean;
    solvedB: boolean;
    statusLabel: string;
    alignmentMethod: "measured_label" | "mac_tracking" | null;
    rows: FemVersionCompareModalRow[];
    unmatchedA: { label?: string; mode?: number | null; freq?: number | null; reason?: string }[];
    unmatchedB: { label?: string; mode?: number | null; freq?: number | null; reason?: string }[];
  };
  checksA: { solved: boolean; status: string; overall: string | null };
  checksB: { solved: boolean; status: string; overall: string | null };
  nineChecks: {
    id: string;
    statusA: string | null;
    statusB: string | null;
    reasonA: string | null;
    reasonB: string | null;
    changed: boolean;
  }[];
  verificationPlan: {
    same: boolean | null;
    planIdA: string | null;
    planShaA: string | null;
    planIdB: string | null;
    planShaB: string | null;
  };
};

export type FemDialogueDeliveryStatus = "sent" | "waiting" | "pending" | "executed" | "answered" | "failed" | null;

/** Shape by kind: see `_fem_dlg_collect_facts` in the connector; worded in FemDialogueFacts. */
export type FemDialogueFact = { kind: string; [key: string]: unknown };

export type FemDialogueMessage = {
  messageId: string;
  requestId?: string | null;
  task?: string;
  run?: string;
  contextView?: string | null;
  question: string;
  status: "answered" | "forwarded";
  answeredBy: "record" | "plugin_note";
  facts?: FemDialogueFact[];
  citations: string[];
  deliveryStatus: FemDialogueDeliveryStatus;
  deliveryReason?: string | null;
  statusEvidence?: { source?: string; id?: string | null; at?: string | null } | null;
  noteMarker?: string | null;
  replies?: { text: string; at?: string | null; forwarded: boolean; final: boolean }[];
  created: string;
  retriedAt?: string;
  deduplicated?: boolean;
};

export type FemDialogueListResponse = {
  task: string;
  run: string;
  messages: FemDialogueMessage[];
};

export type FemDrawingBbox = { x0: number; y0: number; x1: number; y1: number; units: "pct" };

export type FemQuestionFigure =
  | {
      kind: "drawing";
      file: string;
      fullPageFile?: string | null;
      caption?: string;
      page?: number | null;
      bbox?: FemDrawingBbox | null;
      hasCropCoords: boolean;
      isFallbackFullPage?: boolean;
    }
  | {
      kind: "effect" | "model";
      caption?: string;
      quantity?: string;
      unit?: string;
      values?: { option: string; value: number }[] | null;
    };

export type FemQuestionCard = {
  id: string;
  status: string;
  stage?: number | string | null;
  components: string[];
  figure: FemQuestionFigure | null;
  text: string;
  impact?: string;
  how?: string;
  recommended: string | null;
  options: { label: string; text: string }[];
  required: boolean;
  skippable: boolean;
  allowMultiRank: boolean;
  questionSha256: string;
  created?: string | null;
};

export type FemQuestionAnswerEntry = {
  questionId: string;
  questionSha256: string;
  skip: boolean;
  choice: string;
  selection: string[];
  text: string;
  uncertain: boolean;
  requestImage: boolean;
  deliveryStatus?: FemDialogueDeliveryStatus;
  created?: string;
};

export type FemQuestionsListResponse = {
  task: string;
  run: string;
  questions: FemQuestionCard[];
  savedAnswers: Record<string, FemQuestionAnswerEntry>;
  /** The last batch, when it was saved but the assistant did not get all of it. */
  pendingBatch: FemQuestionBatch | null;
};

export type FemQuestionsAnswerRequest = { task: string; run?: string; requestId: string; answers: FemQuestionAnswerEntry[] };

export type FemQuestionBatch = {
  requestId: string;
  answers: FemQuestionAnswerEntry[];
  deliveryStatus: FemDialogueDeliveryStatus;
  deliveryReason: "not_running" | "not_at_review" | "busy" | "answer_failed" | "submit_failed" | null;
  deliveryDetail: string | null;
  writtenQuestions: string[];
};

export type FemQuestionsAnswerResponse = FemQuestionBatch & { ok: true; deduplicated: boolean };

export type FemLinkCrop = { file: string; bbox: FemDrawingBbox | null; hasCropCoords: boolean };

export type FemLinkProperty = {
  field: string;
  value: string;
  valueSha256: string;
  locked: boolean;
  lockedValue: string | null;
  lockedAt: string | null;
  changedSinceLock: boolean;
};

/** `uncertain`: the source text gives a page number that exists in several PDFs. */
export type FemLinkComponent = {
  id: string;
  name: string;
  category?: string | null;
  source: string;
  pages: { key: string; page: number; file: string; uncertain: boolean }[];
  properties: FemLinkProperty[];
};

export type FemLinkPage = {
  key: string;
  page: number;
  file: string;
  fullPageFile: string | null;
  crops: FemLinkCrop[];
  readLevel: string | null;
  components: { id: string; name: string; uncertain: boolean }[];
  textExtracted?: boolean;
  textChars?: number | null;
  hasText?: boolean;
  needsVision?: boolean;
  textPreview?: string | null;
  searchMatch?: boolean | null;
  matchSnippet?: string | null;
};

export type FemLinkCorrectionRecord = {
  correctionId: string;
  componentId: string;
  field: string;
  oldValue: string;
  newValue: string;
  page?: string | null;
  note?: string | null;
  deliveryStatus: FemDialogueDeliveryStatus;
  adopted?: boolean;
  created: string;
};

export type FemLinkLockRecord = { componentId: string; field: string; locked: boolean; lockedValue: string | null; created: string };

export type FemSheetDetailRow = {
  id: string;
  category: string;
  name: string;
  status: string | null;
  rawValue: string | null;
  unifiedValue: string | null;
  sourceLocation: string | null;
  basis: string | null;
  alternative: string | null;
  impact: string | null;
};

export type FemRereadDiffItem = {
  id: string;
  first: string | null;
  firstWhere: string | null;
  second: string | null;
  secondWhere: string | null;
  numbersDiffer: boolean;
  formDiffers: boolean;
  status: string | null;
  resolution: string | null;
  pages: { key: string; page: number; file: string; uncertain: boolean }[];
};

export type FemSheetDetails = {
  units: string | null;
  sheetRecorded: boolean;
  rows: FemSheetDetailRow[];
  rereadDiff: {
    recorded: boolean;
    created: string | null;
    nKey: number;
    notAnswered: string[];
    items: FemRereadDiffItem[];
  };
};

export type FemLinksIndexResponse = {
  task: string;
  run: string;
  fileCount: number;
  components: FemLinkComponent[];
  pages: FemLinkPage[];
  overviewFiles?: string[];
  searchQuery?: string | null;
  pageSummary?: {
    total: number;
    read: number;
    overview: number;
    unread: number;
    needsVision: number;
    notExtracted: number;
  };
  unreadPages?: { key: string; file: string; page: number }[];
  referencedNotReadClosely?: {
    key: string;
    file: string;
    page: number;
    readLevel: string | null;
    components: { id: string; name: string; uncertain: boolean }[];
  }[];
  sheetDetails?: FemSheetDetails;
  corrections: FemLinkCorrectionRecord[];
};

// ---- M5-A: Extensions (Literature/Ranges/Directions, Pedestrian Walking, Research Log) ----

export type FemRefCard = {
  cardId: string;
  sourceId: string;
  title: string;
  authors: string[];
  year: number | null;
  source: string;
  reportNumber: string | null;
  doi: string | null;
  pdfPage: number | string | null;
  printedPage: number | string | null;
  section: string;
  topic: string;
  claim: string;
  evidenceRole: string;
  verificationStatus: string;
  isChecked: boolean;
  checkedResult: string | null;
  checkedBy: string | null;
  checkedDate: string | null;
  locatorStatus: string | null;
  limitations: string;
  sourceLimitations: string[];
  applicableStructureTask: string;
  system: string;
  authority: string;
  useRule: string;
  isCaseObservation: boolean;
  allowApply: false;
};

export type FemRefRange = {
  id: string;
  kind: string;
  unit: string;
  title: { en?: string; zh?: string };
  entries: {
    system?: string;
    status?: string;
    lower?: number;
    upper?: number;
    value?: number;
    card?: string;
    basis?: { en?: string; zh?: string };
  }[];
  conflict: boolean;
};

export type FemRefDirectionRow = {
  id: string;
  title: string;
  component: string;
  expects: string;
  why: string;
  test: string;
  solves: number | null;
  origins: ("literature" | "pattern" | "property" | "ai" | "engineer" | "unknown")[];
  first: boolean;
  cards: unknown[];
  otherSystem: boolean;
};

export type FemRefsResponse = {
  readOnly: true;
  allowApply: false;
  pluginVersion: string;
  version: {
    date: string | null;
    hash: string | null;
    sources: number;
    cards: number;
    cardsChecked: number;
    cardsUnchecked: number;
  };
  topics: { topic: string; count: number }[];
  totalMatched: number;
  cards: FemRefCard[];
  ranges: FemRefRange[];
  directions: {
    available: boolean;
    folder?: string;
    created?: string | null;
    rows: FemRefDirectionRow[];
    counts: Record<string, number>;
    reason: string | null;
  };
  maintenance: {
    readOnly: true;
    coverage: { available: boolean; output: string; reason: string };
    bySystem: Record<string, { cards: number; checked: number; unchecked: number }>;
    byAuthority: Record<string, { cards: number; checked: number }>;
    uncheckedTotal: number;
    uncheckedCards: {
      cardId: string;
      sourceId: string;
      title: string;
      topic: string;
      system: string;
      verificationStatus: string;
      locatorStatus: string | null;
      pdfPage: number | string | null;
      printedPage: number | string | null;
    }[];
  };
};

export type FemWalkUnit = "in/s^2";

export type FemWalkResponse = {
  ok: boolean;
  status?: FemWalkingStatus;
  error?: string;
  errorZh?: string;
  detail?: string;
};

export type FemWalkRecord = {
  fileName: string;
  group: "test" | "blind";
  sha256?: string;
  sizeBytes?: number;
  uploadedAt?: string;
  hidden: boolean;
  format?: "csv";
  units?: FemWalkUnit;
  sampleRateHz?: number;
  channels?: string[];
  rowCount?: number;
  durationS?: number;
};

export type FemWalkUncertaintySource = {
  parameter: string;
  labelEn: string;
  labelZh: string;
  range: string;
  source: string;
  verified: boolean;
};

export type FemWalkPredictionRecord = {
  file: string;
  group: "test" | "blind";
  hidden?: boolean;
  speed_class?: string | null;
  direction?: string | null;
  fp_hz?: number;
  rms?: { p5: number[]; p50: number[]; p95: number[]; logsd?: number[] };
  peak?: { p5: number[]; p50: number[]; p95: number[] };
  env_t?: number[];
  env_p50?: number[];
  env_p5?: number[];
  env_p95?: number[];
  env_sensor?: string;
  psd_f?: number[];
  psd_p50?: number[];
  peaks?: { f: number; share: number }[];
};

export type FemWalkPrediction = {
  predictionId: string;
  predictionSha256: string;
  created: string;
  modelSha256: string | null;
  resultVersion: string | null;
  recordsSha256: string;
  isBlind: boolean;
  blindRevealed: boolean;
  blindRevealedAt: string | null;
  testRevealedAt: string | null;
  immutable: boolean;
  stale: boolean;
  staleReasons: string[];
  units: string;
  bandHz?: [number, number];
  nMc?: number;
  damping?: { mode: number; f: number; zeta: number; range: [number, number]; from: string }[];
  sensors: string[];
  loadModel: string;
  records: FemWalkPredictionRecord[];
  uncertaintySources: FemWalkUncertaintySource[];
};

export type FemWalkReveal = {
  group: "test" | "blind";
  sensors: string[];
  records: {
    file: string;
    rms_meas: number[];
    peak_meas: number[];
    env_t: number[];
    env_meas: number[];
    psd_f: number[];
    psd_meas: number[];
  }[];
  checks: {
    B1: { pass: boolean | null; max_abs_err_pct: number | null; missing: number };
    B2: { pass: boolean | null; share_within: number };
    C1: { pass: boolean | null; log_scatter: number | null; limit: number };
    C2: { pass: boolean | null; share_inside?: number; units: string };
  };
};

export type FemWalkingStatus = {
  task: string;
  run: string;
  ready: boolean;
  missing: string[];
  issues?: { zh: string; en: string }[];
  metadata?: {
    fileName: string; rowCount: number;
    xOrigin: "north" | "south"; yOrigin: "west" | "east";
    bridgeLengthIn: number; bridgeWidthIn: number;
  } | null;
  structure: {
    accepted: boolean;
    acceptedDecisionId: string | null;
    acceptedAt: string | null;
    acceptedModelSha: string | null;
    frozenPlan: boolean;
    modelSha256: string | null;
    resultVersion: string | null;
  };
  dependencies: {
    python: string;
    available: string[];
    missing: string[];
    ready: boolean;
  };
  recordsSha256: string;
  records: FemWalkRecord[];
  hasTestRecords: boolean;
  hasBlindRecords: boolean;
  prediction: FemWalkPrediction | null;
  testReveal: FemWalkReveal | null;
  blindReveal: FemWalkReveal | null;
  uncertaintySources: FemWalkUncertaintySource[];
  doNotRecalibrateNotice: string;
};

export type FemResearchLogEvent = {
  eventId: string;
  ts: string;
  kind: string;
  action: string;
  summary: string;
  outcome: string;
  meta: Record<string, unknown>;
  refs: Record<string, unknown>;
};

export type FemResearchLogResponse = {
  task: string;
  run: string;
  enabled: boolean;
  updatedAt: string | null;
  storageLabel: string;
  totalCount: number;
  filteredCount: number;
  events: FemResearchLogEvent[];
  whatRecorded: string[];
  whatNotRecorded: string[];
  separateFromAudit: true;
};
