import { z } from "zod";
import { connectorUrl, storedKey } from "../setup/connector";
import { jobSchema, readSimulation } from "../projects/abaqusJob";
import { adviceContext, exampleSolution, numericAdvice, proposed, solved, type Cycle } from "./engine";
import type { RemoteAdvisor } from "./relay";

export const contextSchema = z.object({
  abaqus: z.boolean(),
  machine: z.string(),
  codex: z.boolean(),
  claude: z.boolean(),
  case: z
    .object({
      source: z.string().regex(/^[a-f0-9]{64}$/),
      deck: z.string(),
      materials: z.record(z.string(), z.number().positive()),
      mapping: z.string(),
      channels: z.array(z.string()).min(2).max(500),
      pairs: z.number().int().positive(),
      nodes: z.array(
        z.object({ node: z.number().int().positive(), dof: z.enum(["U1", "U2", "U3"]), instance: z.string() }),
      ),
      edgePairs: z.array(z.tuple([z.number().int(), z.number().int()])),
      measured: z.object({ name: z.string(), content: z.string() }).nullable(),
    })
    .refine(({ nodes, channels, edgePairs, pairs }) => {
      const indices = edgePairs.flat();
      return nodes.length === channels.length && new Set(channels).size === channels.length &&
        channels.every((name) => name.trim() && name === name.trim()) &&
        pairs === edgePairs.length && new Set(indices).size === indices.length &&
        indices.every((index) => index >= 0 && index < channels.length);
    }, "mapping")
    .nullable(),
});
export type Context = z.infer<typeof contextSchema>;
export class Interrupted extends Error {}
export type Request = (path: string, signal: AbortSignal, body?: unknown) => Promise<unknown>;

export const request: Request = async (path, signal, body) => {
  const key = storedKey();
  if (!key) throw new Interrupted("pair");
  let response: Response;
  try {
    response = await fetch(connectorUrl + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + key, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(path.endsWith("advice") ? 310000 : path.endsWith("select") ? 165000 : 30000),
      ]),
    });
  } catch {
    throw new Interrupted("offline");
  }
  const json = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 403) throw new Interrupted("pair");
    if (response.status === 404 && path.startsWith("/calibration")) throw new Interrupted("update");
    if (response.status === 409 || response.status === 503 || path.endsWith("/advice"))
      throw new Interrupted(json?.error || "busy");
    throw Error(json?.error || "HTTP " + response.status);
  }
  return json;
};
export async function getContext(select = false) {
  const json = await request(
    select ? "/calibration/select" : "/calibration/context",
    new AbortController().signal,
    select ? {} : undefined,
  );
  const parsed = contextSchema.safeParse(json);
  if (!parsed.success) throw Error("mapping");
  return parsed.data;
}
export async function download(job: string, ext: "inp" | "cae", index: number) {
  const r = await fetch(connectorUrl + "/jobs/" + job + "/artifacts/" + ext, {
    headers: { Authorization: "Bearer " + storedKey() },
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) throw Error("artifact");
  saveFile(await r.blob(), "SmartBridge-R" + index + "-" + job.slice(0, 8) + "." + ext);
}
export function saveFile(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function digest(value: unknown) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return [...new Uint8Array(bytes)].map((n) => n.toString(16).padStart(2, "0")).join("");
}
export async function jobBody(s: Cycle) {
  const p = s.pending!,
    i = s.rounds.length,
    proposal = s.proposals.at(-1);
  if (
    s.input.origin !== "abaqus" ||
    s.phase !== "solve" ||
    !p ||
    i > s.input.limit ||
    (i > 0 && (!proposal || proposal.decision !== p.approval || proposal.value !== p.value || !proposal.decidedAt)) ||
    (!i && (p.approval !== "baseline" || s.input.original !== p.value))
  )
    throw Error("approval");
  const { material, source, lower, upper, advisor, limit, measured } = s.input;
  return {
    id: p.job,
    series: s.id,
    index: i,
    scope: await digest(s.scope),
    source,
    material,
    lower,
    upper,
    advisor,
    limit,
    measurementId: await digest(measured),
    value: p.value,
    approval: p.approval,
    confirmed: true,
    previous: s.rounds.at(-1)?.job ?? null,
    base: proposal ? s.rounds[proposal.from].job : null,
  };
}
function delay(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(t);
      reject(signal.reason);
    };
    const t = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}
// Each invocation crosses one checkpoint only. The view commits the next state
// to IndexedDB before starting an external request (including automatic steps).
export async function advance(
  s: Cycle,
  signal: AbortSignal,
  progress: (stage: string) => void,
  send = request,
  sleep = delay,
  remote?: RemoteAdvisor,
) {
  signal.throwIfAborted();
  if (s.phase === "advise") {
    if (s.input.remoteAdvisor) {
      if (!remote || remote.agent !== s.input.advisor) throw new Interrupted("relay");
      const answer = await remote.ask(adviceContext(s), signal);
      signal.throwIfAborted();
      return proposed(s, answer);
    }
    const answer =
      s.input.advisor === "numeric"
        ? numericAdvice(s)
        : await send("/calibration/advice", signal, { agent: s.input.advisor, context: adviceContext(s) });
    signal.throwIfAborted();
    return proposed(s, answer);
  }
  if (s.phase !== "solve" || !s.pending) throw Error("approval");
  if (s.input.origin === "example") {
    await sleep(650, signal);
    return solved(s, { job: s.pending.job, solution: exampleSolution(s.pending.value) });
  }
  const body = await jobBody(s);
  const posted = z.object({ id: z.string() }).parse(await send("/calibration/jobs", signal, body));
  if (posted.id !== body.id) throw Error("wrong-job");
  const start = Date.now();
  for (;;) {
    signal.throwIfAborted();
    const job = jobSchema.parse(await send("/jobs/" + posted.id, signal));
    if (job.id !== posted.id) throw Error("wrong-job");
    progress(job.stage);
    if (job.status === "failed") throw Error(job.error || "solver");
    if (job.status === "completed") {
      const receipt = job.result?.decision?.calibration as Record<string, unknown> | undefined;
      if (!receipt || Object.entries(body).some(([k, v]) => receipt[k] !== v)) throw Error("wrong-job");
      const solution = readSimulation(job);
      if (!solution || !job.result) throw Error("invalid-result");
      return solved(s, {
        job: job.id,
        solution,
        folder: job.result.folder,
        artifacts: job.result.artifacts,
        caeWarning: job.result.caeWarning,
      });
    }
    if (Date.now() - start > 4200000) throw new Interrupted("timeout");
    await sleep(1800, signal);
  }
}
