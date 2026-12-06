import { z } from "zod";
export const steps = [
  "geometry",
  "materials",
  "mesh",
  "boundary",
  "loads",
  "solve",
  "results",
] as const;
export const stepLabels: Record<(typeof steps)[number], string> = {
  geometry: "几何构建",
  materials: "材料指派",
  mesh: "网格划分",
  boundary: "边界条件",
  loads: "荷载施加",
  solve: "求解增量",
  results: "结果帧",
};
const vec = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);
const base = z.object({
  synthetic: z.boolean().optional(),
  t_ms: z.number().nonnegative().optional(),
  duration_ms: z.number().nonnegative().optional(),
  original: z.record(z.string(), z.unknown()).optional(),
  jobId: z.string().min(1),
  step: z.enum(steps),
  sequence: z.number().int().positive(),
  progress: z.number().min(0).max(1),
  timestamp: z.string().datetime(),
  message: z.string().max(1000),
});
export const eventSchema = z.discriminatedUnion("type", [
  base.extend({
    type: z.literal("geometry.part"),
    payload: z.object({
      id: z.string(),
      partId: z.string(),
      kind: z.enum(["box", "beam"]),
      position: vec,
      size: vec,
      a: vec.optional(),
      b: vec.optional(),
      color: z.string().regex(/^#[\da-fA-F]{6}$/),
    }),
  }),
  base.extend({
    type: z.literal("mesh.chunk"),
    payload: z.object({
      id: z.string(),
      partId: z.string(),
      positions: z
        .array(z.number().finite())
        .min(6)
        .max(6000)
        .refine(
          (a) => a.length % 6 === 0,
          "Mesh lines require coordinate pairs",
        ),
    }),
  }),
  base.extend({
    type: z.literal("boundary.condition"),
    payload: z.object({ id: z.string(), position: vec, axes: z.string() }),
  }),
  base.extend({
    type: z.literal("load.applied"),
    payload: z.object({
      id: z.string(),
      position: vec,
      vector: vec.refine(
        (v) => v.some((x) => x !== 0),
        "A load vector cannot be zero",
      ),
    }),
  }),
  base.extend({
    type: z.literal("solver.increment"),
    payload: z.object({
      increment: z.number().int().positive(),
      total: z.number().int().positive(),
      displacementMm: z.number().nonnegative(),
      residual: z.number().nonnegative(),
    }),
  }),
  base.extend({
    type: z.literal("result.frame"),
    payload: z.object({
      id: z.string(),
      values: z.record(z.string(), z.number().finite()),
      unit: z.literal("mm"),
      label: z.literal("Simulated result — not a finite-element result"),
    }),
  }),
  base.extend({
    type: z.literal("job.status"),
    payload: z.object({
      status: z.enum(["running", "done", "failed", "cancelled"]),
      reason: z.string().optional(),
    }),
  }),
  base.extend({
    type: z.literal("log"),
    payload: z
      .object({ level: z.enum(["info", "warning", "error"]) })
      .optional(),
  }),
]);
export type ProgressEvent = z.infer<typeof eventSchema>;
export type VisualEvent = Extract<
  ProgressEvent,
  {
    type:
      | "geometry.part"
      | "mesh.chunk"
      | "boundary.condition"
      | "load.applied";
  }
>;
export const jobSchema = z.object({
  id: z.string(),
  bridgeId: z.string(),
  createdAt: z.string().datetime(),
  source: z.enum(["mock", "service"]),
  events: z.array(eventSchema),
  status: z.enum(["running", "done", "failed", "cancelled"]),
  lastError: z.string().optional(),
});
export type RecordedJob = z.infer<typeof jobSchema>;
export function acceptEvent(
  events: ProgressEvent[],
  raw: unknown,
  jobId: string,
) {
  const event = eventSchema.parse(raw);
  if (event.jobId !== jobId) throw new Error("Event belongs to another job");
  if (event.sequence <= events.length) {
    if (JSON.stringify(events[event.sequence - 1]) !== JSON.stringify(event))
      throw new Error("Conflicting duplicate sequence");
    return false;
  }
  if (event.sequence !== events.length + 1)
    throw new Error(
      `Event gap: expected ${events.length + 1}, got ${event.sequence}`,
    );
  if (events.length) {
    const last = events.at(-1)!;
    if (
      event.progress < last.progress ||
      Date.parse(event.timestamp) < Date.parse(last.timestamp)
    )
      throw new Error("Event progress or timestamp moved backwards");
    if (last.type === "job.status" && last.payload.status !== "running")
      throw new Error("Event after terminal status");
  }
  return event;
}
export function encodeSSE(event: ProgressEvent) {
  return `id: ${event.sequence}\nevent: progress\ndata: ${JSON.stringify(event)}\n\n`;
}
/** Incremental UTF-8/SSE decoder. Handles CRLF, arbitrary chunk boundaries, comments and multiline data. */
export class SSEDecoder {
  private buffer = "";
  private id = "";
  private data: string[] = [];
  private size = 0;
  constructor(private emit: (value: unknown, id: string) => void) {}
  push(text: string) {
    this.buffer += text;
    if (this.buffer.length > 2_000_000) throw new Error("SSE frame too large");
    let pos;
    while ((pos = this.buffer.search(/[\r\n]/)) >= 0) {
      if (this.buffer[pos] === "\r" && pos === this.buffer.length - 1) break;
      const line = this.buffer.slice(0, pos);
      const n =
        this.buffer[pos] === "\r" && this.buffer[pos + 1] === "\n" ? 2 : 1;
      this.buffer = this.buffer.slice(pos + n);
      this.line(line);
    }
  }
  private line(line: string) {
    if (!line) {
      if (this.data.length) {
        this.emit(JSON.parse(this.data.join("\n")), this.id);
      }
      this.data = [];
      this.size = 0;
      return;
    }
    if (line.startsWith(":")) return;
    const at = line.indexOf(":"),
      field = at < 0 ? line : line.slice(0, at);
    let value = at < 0 ? "" : line.slice(at + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "id" && !value.includes("\0")) this.id = value;
    if (field === "data") {
      this.size += value.length;
      if (this.size > 2_000_000) throw new Error("SSE frame too large");
      this.data.push(value);
    }
  }
}
export function project(events: ProgressEvent[], cursor: number) {
  const objects = new Map<string, VisualEvent>();
  let increment:
      | Extract<ProgressEvent, { type: "solver.increment" }>
      | undefined,
    result: Extract<ProgressEvent, { type: "result.frame" }> | undefined;
  for (const e of events.slice(0, cursor)) {
    if (
      [
        "geometry.part",
        "mesh.chunk",
        "boundary.condition",
        "load.applied",
      ].includes(e.type)
    ) {
      const v = e as VisualEvent;
      objects.set(v.payload.id, v);
    } else if (e.type === "solver.increment") increment = e;
    else if (e.type === "result.frame") result = e;
  }
  return { objects, increment, result };
}
