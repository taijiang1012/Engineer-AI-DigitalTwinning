import {publishedBridges} from "../projects/store";
import { chinese } from "../design/chinese";
import supplied from "../../data/synthetic/bridges.json";
import seedJson from "./seed.json";
import {
  bridgeSchema,
  decisionSchema,
  findingSchema,
  activitySchema,
  filtersSchema,
  type Bridge,
  type BridgeFilter,
} from "./schema";
export type Scenario =
  | "normal"
  | "loading"
  | "error"
  | "empty"
  | "offline"
  | "map-error"
  | "twin-error";
let scenario: Scenario = "normal";
export function setMockScenario(value: Scenario) {
  scenario = value;
}
export function getMockScenario() {
  return scenario;
}
const seed = bridgeSchema.array().parse(seedJson);
export function selectSeed(filters: BridgeFilter, rows: Bridge[] = seed) {
  const { status, q, bbox } = filters;
  const bounds = bbox?.split(",").map(Number);
  return rows.filter((b) => {
    const matches =
      status === "all" ||
      (status === "ready" && b.hasModel) ||
      (status === "workflows" && b.workflowIds.length > 0) ||
      b.status === status;
    return (
      matches &&
      (!q ||
        [b.name, b.id, b.type, b.river, chinese(b.name), chinese(b.type), chinese(b.river)].join(" ")
          .toLowerCase()
          .includes(q.toLowerCase())) &&
      (!bounds ||
        (b.coordinates[0] >= bounds[0] &&
          b.coordinates[0] <= bounds[2] &&
          b.coordinates[1] >= bounds[1] &&
          b.coordinates[1] <= bounds[3]))
    );
  });
}
export const mockFindings = supplied.findings.map((f) => ({
  id: f.id,
  bridgeId: f.bridge_id,
  title: f.title,
  confidence: Math.round(f.confidence * 100),
  status: "pending",
  source: f.evidence.map((e) => e.type + " · " + e.ref).join("; "),
  modelUsed: f.model,
  createdAt: f.created,
  oldestDays: Math.max(
    0,
    Math.floor(
      (Date.parse("2026-11-15T15:00:00Z") - Date.parse(f.created)) / 86400000,
    ),
  ),
  disclaimer: supplied.meta.note,
  revision: 0,
  basis:
    "Synthetic AI finding supplied in bridges.json. Original evidence is not attached.",
  evidence: {
    label: f.evidence.map((e) => e.ref).join(", "),
    region: f.bridge_id,
    observation: f.title,
    limitation:
      "Reference only; synthetic evidence. No photo or measured sensor series is attached.",
  },
  history: [],
}));
const activity = [
 {id:"ACT-DATASET",title:"Synthetic dataset loaded",detail:"8 placeholder bridges · supplied bridges.json · not real inspection data",user:"Demo dataset",timestamp:"2026-11-15T15:00:00Z",kind:"model",illustrative:true},
 ...supplied.findings.map(f=>({id:"ACT-"+f.id,title:"Synthetic finding queued for review",detail:f.bridge_id+" · "+f.title+" · "+f.id,user:f.model,timestamp:f.created,kind:"review",illustrative:true}))
];
const initialSummary = {
  bridges: seed.length,
  modelsReady: seed.filter((b) => b.hasModel).length,
  awaitingReview: seed.filter((b) => b.status === "review").length,
  aiWorkflowsRunning: supplied.ai_workflows.filter((w) =>
    ["running", "queued"].includes(w.status),
  ).length,
  oldestWaitingDays: 5,
  updatedAt: "2026-11-15T15:00:00Z",
};
type ReviewState = {
  findings: ReturnType<typeof findingSchema.array>["_output"];
  activity: ReturnType<typeof activitySchema.array>["_output"];
};
const storageKey = "smartbridge.phase2.reviews.synthetic-20261115.v1";
function readState(): ReviewState {
  try {
    const raw =
      typeof localStorage !== "undefined" && localStorage.getItem(storageKey);
    if (raw) {
      const value = JSON.parse(raw);
      return {
        findings: findingSchema.array().parse(value.findings),
        activity: activitySchema.array().parse(value.activity),
      };
    }
  } catch {
    /* Invalid local data falls back to the sample seed. */
  }
  return {
    findings: findingSchema.array().parse(mockFindings),
    activity: activitySchema.array().parse(activity),
  };
}
let state = readState();
export function resetReviewState() {
  state = {
    findings: findingSchema.array().parse(mockFindings),
    activity: activitySchema.array().parse(activity),
  };
  if (typeof localStorage !== "undefined") localStorage.removeItem(storageKey);
}
function currentBridges() {
  const published=publishedBridges();
  return [...seed.filter(b=>!published.some(p=>p.id===b.id)),...published].map((b) => {
    if (b.status !== "review") return b;
    const findings = state.findings.filter((f) => f.bridgeId === b.id);
    return {
      ...b,
      status: findings.some((f) =>
        ["pending", "changes_requested"].includes(f.status),
      )
        ? ("review" as const)
        : ("inspection" as const),
    };
  });
}
function currentSummary() {
  return {
    ...initialSummary,
    bridges:currentBridges().length,
    modelsReady:currentBridges().filter(b=>b.hasModel).length,
    awaitingReview: state.findings.filter((f) =>
      ["pending", "changes_requested"].includes(f.status),
    ).length,
    oldestWaitingDays: Math.max(
      0,
      ...state.findings
        .filter((f) => ["pending", "changes_requested"].includes(f.status))
        .map((f) => f.oldestDays),
    ),
  };
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "X-SmartBridge-Mode": "mock",
    },
  });
}
function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}
export async function mockFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const req = input instanceof Request ? input : new Request(input, init);
  if (req.headers.get("Authorization") !== "Bearer mock-research-session")
    return json(
      { code: "unauthorized", message: "A mock bearer session is required." },
      401,
    );
  await pause(scenario === "loading" ? 4500 : 180, req.signal);
  if (scenario === "offline") throw new TypeError("Mock network is offline");
  if (scenario === "error")
    return json(
      {
        code: "mock_unavailable",
        message:
          "The mock service is temporarily unavailable. Retry or reset the test state.",
      },
      503,
    );
  const url = new URL(req.url),
    path =
      url.pathname.match(
        /(\/(?:bridges|findings|activity|llm|surrogates|extractions|analyses)(?:\/.*)?)$/,
      )?.[1] || url.pathname;
  const decisionMatch = path.match(/^\/findings\/([^/]+)\/decision$/);
  if (req.method === "POST" && decisionMatch) {
    let body;
    try {
      body = await req.json();
    } catch {
      return json(
        { code: "invalid_json", message: "Expected a JSON decision." },
        422,
      );
    }
    const parsed = decisionSchema.safeParse(body);
    if (!parsed.success)
      return json(
        { code: "invalid_decision", message: parsed.error.issues[0].message },
        422,
      );
    if (typeof localStorage !== "undefined") state = readState();
    const current = state.findings.find((f) => f.id === decisionMatch[1]);
    if (!current)
      return json({ code: "not_found", message: "Finding not found." }, 404);
    if (
      current.revision !== parsed.data.expectedRevision ||
      !["pending", "changes_requested"].includes(current.status)
    )
      return json(
        {
          code: "review_conflict",
          message:
            "This finding changed or is already closed. Refresh the queue before reviewing.",
        },
        409,
      );
    const { decision, comment } = parsed.data;
    const timestamp = new Date().toISOString(),
      user = "Demo researcher";
    const record = {
      decision,
      comment,
      timestamp,
      user,
      revision: current.revision + 1,
    };
    const updated = {
      ...current,
      revision: record.revision,
      status:
        decision === "approve"
          ? "approved"
          : decision === "reject"
            ? "rejected"
            : "changes_requested",
      history: [...current.history, record],
    };
    const next = {
      findings: state.findings.map((f) => (f.id === current.id ? updated : f)),
      activity: [
        {
          id: "ACT-" + crypto.randomUUID(),
          title:
            decision === "approve"
              ? "Finding approved for follow-up"
              : decision === "reject"
                ? "Finding rejected"
                : "Changes requested",
          detail:
            current.id +
            " · " +
            current.title +
            " · " +
            (comment || "Accepted observation; inspection still required."),
          user,
          timestamp,
          kind: "review",
          illustrative: true,
        },
        ...state.activity,
      ],
    };
    try {
      if (typeof localStorage !== "undefined")
        localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      return json(
        {
          code: "storage_unavailable",
          message:
            "Could not save the decision in this browser. Enable site storage and retry.",
        },
        503,
      );
    }
    state = {
      findings: findingSchema.array().parse(next.findings),
      activity: activitySchema.array().parse(next.activity),
    };
    return json(updated);
  }
  if (req.method !== "GET")
    return json(
      {
        code: "phase_not_implemented",
        message:
          "Mutation endpoints are reserved for later review, analysis, and backend phases.",
      },
      501,
    );
  if (path === "/bridges") {
    const parsed = filtersSchema.safeParse(
      Object.fromEntries(url.searchParams),
    );
    if (!parsed.success)
      return json(
        { code: "invalid_query", message: parsed.error.issues[0].message },
        422,
      );
    const items =
      scenario === "empty" ? [] : selectSeed(parsed.data, currentBridges());
    return json({
      items,
      total: items.length,
      summary: currentSummary(),
      dataMode: "mock",
    });
  }
  const match = path.match(/^\/bridges\/([^/]+)(\/twin)?$/);
  if (match) {
    const b = currentBridges().find(
      (b) => b.id === decodeURIComponent(match[1]),
    );
    if (!b)
      return json({ code: "not_found", message: "Bridge not found." }, 404);
    if (match[2]) {
      if (!b.hasModel)
        return json(
          { code: "no_twin", message: "This bridge has no digital twin." },
          404,
        );
      if (scenario === "twin-error")
        return json(
          {
            code: "twin_unavailable",
            message: "The model metadata could not be loaded.",
          },
          503,
        );
      return json({
        bridgeId: b.id,
        url: "/models/" + b.model + ".glb",
        format: "glTF",
        version: b.version,
        lod: b.lod,
        structureType: b.type,
        geometrySource: "illustrative",
        analysisResultAvailable: false,
      });
    }
    return json(b);
  }
  if (
    path === "/findings" &&
    url.searchParams.has("status") &&
    ![
      "pending",
      "approved",
      "rejected",
      "changes_requested",
      "completed",
    ].includes(url.searchParams.get("status")!)
  )
    return json(
      { code: "invalid_status", message: "Unknown finding status." },
      422,
    );
  if (path === "/findings")
    return json(
      scenario === "empty"
        ? []
        : state.findings.filter(
            (f) =>
              !url.searchParams.get("status") ||
              f.status === url.searchParams.get("status"),
          ),
    );
  if (path === "/activity")
    return json(scenario === "empty" ? [] : state.activity);
  if (path === "/llm/models")
    return json([
      {
        id: "demo-language-model",
        label: "Mock extraction / summary model",
        provider: "mock",
        available: false,
        purpose: "language_only",
      },
    ]);
  if (path === "/surrogates") return json([]);
  return json(
    {
      code: "phase_not_implemented",
      message: "This endpoint is specified but is not implemented in Phase 1.",
    },
    501,
  );
}
