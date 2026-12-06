import type { Bridge } from "../api/schema";
import { generateEvents } from "./generator";
import { eventSchema, encodeSSE, type ProgressEvent } from "./protocol";
const key = "smartbridge.sse-server.v1";
type ServerJob = {
  id: string;
  bridgeId: string;
  createdAt: string;
  plan: ProgressEvent[];
};
function read(): ServerJob[] {
  try {
    return JSON.parse(localStorage.getItem(key) || "[]");
  } catch {
    return [];
  }
}
function write(jobs: ServerJob[]) {
  localStorage.setItem(key, JSON.stringify(jobs));
}
export function createMockJob(
  bridge: Pick<Bridge, "id" | "length" | "model">,
  fail = false,
) {
  const id = "demo-" + crypto.randomUUID(),
    createdAt = new Date().toISOString();
  const job = {
    id,
    bridgeId: bridge.id,
    createdAt,
    plan: generateEvents(id, bridge, createdAt, fail),
  };
  write([...read(), job]);
  return job;
}
export function cancelMockJob(id: string) {
  const all = read(),
    job = all.find((j) => j.id === id);
  if (!job) throw new Error("Job not found");
  const published = job.plan.filter(
    (e) => Date.parse(e.timestamp) <= Date.now(),
  );
  const last = published.at(-1);
  if (last?.type === "job.status" && last.payload.status !== "running") return;
  const terminal = eventSchema.parse({
    jobId: id,
    step: last?.step || "geometry",
    sequence: published.length + 1,
    progress: last?.progress || 0,
    timestamp: new Date().toISOString(),
    type: "job.status",
    message: "任务已由用户取消",
    payload: { status: "cancelled", reason: "Cancelled by user" },
  });
  job.plan = [...published, terminal];
  write(all);
}
/** The static demo uses the same authenticated HTTP/SSE wire format as the service. */
export async function mockStreamFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
) {
  const req = input instanceof Request ? input : new Request(input, init);
  if (req.headers.get("Authorization") !== "Bearer mock-research-session")
    return new Response("Unauthorized", { status: 401 });
  const url = new URL(req.url),
    id = decodeURIComponent(url.pathname.split("/").at(-2)!),
    after = Number(
      req.headers.get("Last-Event-ID") || url.searchParams.get("after") || 0,
    );
  if (!Number.isSafeInteger(after) || after < 0)
    return new Response("Invalid sequence", { status: 422 });
  if (!read().some((j) => j.id === id))
    return new Response("Job not found", { status: 404 });
  if (
    after >
    read()
      .find((j) => j.id === id)!
      .plan.filter((e) => Date.parse(e.timestamp) <= Date.now()).length
  )
    return new Response("Sequence beyond log", { status: 409 });
  let timer: ReturnType<typeof setInterval> | undefined,
    closed = false,
    cursor = after;
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      stop = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        req.signal.removeEventListener("abort", stop);
        try {
          controller.close();
        } catch {}
      };
      const pump = () => {
        if (closed) return;
        const job = read().find((j) => j.id === id);
        if (!job) {
          controller.error(new Error("Job not found"));
          stop();
          return;
        }
        for (const event of job.plan) {
          if (
            event.sequence > cursor &&
            Date.parse(event.timestamp) <= Date.now()
          ) {
            controller.enqueue(encoder.encode(encodeSSE(event)));
            cursor = event.sequence;
          }
        }
        const last = job.plan.at(-1);
        if (last && cursor >= last.sequence) stop();
      };
      if (req.signal.aborted) {
        stop();
        return;
      }
      req.signal.addEventListener("abort", stop, { once: true });
      timer = setInterval(pump, 100);
      pump();
    },
    cancel() {
      stop();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
    },
  });
}
