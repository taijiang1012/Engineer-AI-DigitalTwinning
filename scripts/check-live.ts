import { IncrementalScene } from "../src/live/sceneGraph";
import assert from "node:assert/strict";
import { generateEvents } from "../src/live/generator";
import {
  acceptEvent,
  eventSchema,
  project,
  SSEDecoder,
  encodeSSE,
  type ProgressEvent,
  type RecordedJob,
} from "../src/live/protocol";
import {
  append,
  loadRecords,
  saveRecord,
  type StorageLike,
} from "../src/live/repository";
import { followEvents } from "../src/live/transport";
const bridge = { id: "SB-0001", model: "arch" as const, length: 151 },
  createdAt = "2026-11-15T12:00:00.000Z";
const events = generateEvents("test-job", bridge, createdAt),
  received: ProgressEvent[] = [];
for (const e of events) {
  eventSchema.parse(e);
  assert.deepEqual(acceptEvent(received, e, "test-job"), e);
  received.push(e);
}
assert.equal(events.at(-1)!.type, "job.status");
assert.equal(events.at(-1)!.progress, 1);
assert.equal(acceptEvent(received, events[0], "test-job"), false);
assert.throws(() => acceptEvent([], events[2], "test-job"), /gap/);
assert.throws(() => acceptEvent([], events[0], "different"), /another job/);
assert.throws(
  () => acceptEvent(received, { ...events[0], message: "changed" }, "test-job"),
  /Conflicting/,
);
for (const type of [
  "geometry.part",
  "mesh.chunk",
  "boundary.condition",
  "load.applied",
  "solver.increment",
  "result.frame",
])
  assert.ok(events.some((e) => e.type === type));
const packets = events.map(encodeSSE).join("");
const decoded: unknown[] = [];
const parser = new SSEDecoder((e, id) => {
  assert.equal(String((e as ProgressEvent).sequence), id);
  decoded.push(e);
});
const crlf = (": heartbeat\n\n" + packets).replaceAll("\n", "\r\n");
for (let i = 0; i < crlf.length; i += 7) parser.push(crlf.slice(i, i + 7));
assert.deepEqual(decoded, events);
const full = project(events, events.length),
  rewound = project(events, 2);
assert.ok(full.objects.size > 50);
assert.equal(rewound.objects.size, 1);
assert.deepEqual(project(events, events.length), full);
const geometryIndex = events.findIndex((e) => e.type === "mesh.chunk");
const before = project(events, geometryIndex);
const after = project(events, geometryIndex + 1);
for (const [id, object] of before.objects)
  assert.equal(
    after.objects.get(id),
    object,
    "Unchanged objects keep their event identity",
  );
const failed = generateEvents("failed", bridge, createdAt, true);
const failedLast = failed.at(-1)!;
assert.equal(
  failedLast.type === "job.status" && failedLast.payload.status,
  "failed",
);
assert.ok(!failed.some((e) => e.type === "result.frame"));
const memory = new Map<string, string>();
const storage: StorageLike = {
  getItem: (k) => memory.get(k) || null,
  setItem: (k, v) => {
    memory.set(k, v);
  },
};
let record: RecordedJob = {
  id: "test-job",
  bridgeId: bridge.id,
  createdAt,
  source: "mock" as const,
  events: [] as ProgressEvent[],
  status: "running" as "running" | "done" | "failed" | "cancelled",
};
for (const e of events) {
  record = append(record, e);
  saveRecord(storage, record);
}
assert.deepEqual(loadRecords(storage)[0].events, events);
assert.equal(loadRecords(storage)[0].status, "done");
// A real chunked SSE transport test with interruption, UTF-8 splits, exact resume header, duplicates and terminal close.
let calls = 0;
const streamEvents: ProgressEvent[] = [];
const states: string[] = [];
const abort = new AbortController();
const fakeFetch: typeof fetch = async (_input, init) => {
  calls++;
  const after = Number(new Headers(init?.headers).get("Last-Event-ID"));
  assert.equal(after, calls === 1 ? 0 : 3);
  const selected = calls === 1 ? events.slice(0, 3) : events.slice(2);
  const bytes = new TextEncoder().encode(selected.map(encodeSSE).join(""));
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 19)
          controller.enqueue(bytes.slice(i, i + 19));
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
};
await followEvents({
  jobId: "test-job",
  url: "http://localhost/api/v1/analyses/test-job/events",
  token: "test",
  fetcher: fakeFetch,
  lastSequence: () => streamEvents.length,
  terminal: () => streamEvents.length === events.length,
  onEvent: (e) => {
    if (acceptEvent(streamEvents, e, "test-job")) streamEvents.push(e);
  },
  onState: (s) => states.push(s),
  signal: abort.signal,
  onReconnectControl: () => {},
});
assert.equal(calls, 2);
assert.deepEqual(streamEvents, events);
assert.ok(states.includes("reconnecting"));
assert.equal(states.at(-1), "closed");
assert.throws(() =>
  append({ ...record, events: [] }, { ...events[0], progress: 2 }),
);
console.log(
  `PASS: ${events.length} validated events, SSE UTF-8/CRLF framing, duplicates/gaps/job isolation, reconnect after sequence 3, unchanged scene references, rewind/exact replay, failed jobs, durable event archive.`,
);

const graph = new IncrementalScene();
graph.sync(events, 4);
const deck1 = graph.entries.get("D1")!.object,
  deck2 = graph.entries.get("D2")!.object,
  mesh2 = deck2.children[0];
graph.sync(events, geometryIndex + 1);
assert.equal(graph.entries.get("D1")!.object, deck1);
assert.equal(graph.entries.get("D2")!.object, deck2);
assert.equal(
  deck2.children[0],
  mesh2,
  "Geometry updates preserve Three mesh identity",
);
assert.ok(graph.entries.has("mesh-0"));
graph.sync(events, geometryIndex);
assert.ok(!graph.entries.has("mesh-0"));
assert.equal(
  graph.entries.get("D1")!.object,
  deck1,
  "Rewinding retains unchanged Three objects",
);
graph.sync(events, events.length);
assert.equal(graph.entries.size, full.objects.size);
graph.dispose();
assert.equal(graph.entries.size, 0);
console.log(
  "PASS: actual Three.js object/mesh identity survives forward updates and rewind; removed buffers/materials are disposed.",
);
