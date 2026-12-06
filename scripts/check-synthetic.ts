import assert from "node:assert/strict";
import fs from "node:fs";
import * as THREE from "three";
import bridges from "../data/synthetic/bridges.json";
import raw from "../data/synthetic/modeling_events.json";
import { suppliedEvents } from "../src/live/synthetic";
import { acceptEvent, ProgressEvent } from "../src/live/protocol";
import { IncrementalScene } from "../src/live/sceneGraph";
import { saveRecord, loadRecords } from "../src/live/repository";
const base = "2026-11-15T15:00:00.000Z";
const events = suppliedEvents("job-demo-0001", base);
assert.equal(events.length, 66);
assert.equal(events.at(-1)!.t_ms, 30900);
assert.equal(events.at(-1)!.progress, 1);
const accepted: ProgressEvent[] = [];
for (let i = 0; i < events.length; i++) {
  const e = events[i];
  assert.deepEqual(e.original, raw.events[i]);
  assert.equal(Date.parse(e.timestamp) - Date.parse(base), raw.events[i].t_ms);
  assert.ok(e.synthetic);
  const next = acceptEvent(accepted, e, e.jobId);
  if (next) accepted.push(next);
}
assert.equal(events.filter((e) => e.type === "geometry.part").length, 9);
assert.equal(events.filter((e) => e.type === "mesh.chunk").length, 10);
assert.equal(events.filter((e) => e.type === "solver.increment").length, 20);
assert.equal(bridges.bridges.filter((b) => b.twin?.available).length, 4);
assert.equal(bridges.findings.length, 2);
assert.equal(
  bridges.ai_workflows.filter((w) => w.status === "running").length,
  2,
);
const graph = new IncrementalScene();
graph.sync(events, 12);
const deck = graph.entries.get("deck")!.object;
const mesh = deck.children[0] as THREE.Mesh;
const attr = mesh.geometry.attributes.position;
const rest = Array.from(attr.array);
graph.sync(events, 60);
assert.equal(graph.entries.get("deck")!.object, deck);
assert.notDeepEqual(Array.from(attr.array), rest);
graph.sync(events, 12);
assert.equal(graph.entries.get("deck")!.object, deck);
assert.deepEqual(Array.from(attr.array), rest);
graph.sync(events, 66);
assert.equal(graph.entries.size, 26);
const memory = new Map<string, string>();
const storage = {
  getItem: (k: string) => memory.get(k) || null,
  setItem: (k: string, v: string) => {
    memory.set(k, v);
  },
};
saveRecord(storage, {
  id: "job-demo-0001",
  bridgeId: "SB-0002",
  createdAt: base,
  source: "mock",
  status: "done",
  events,
});
assert.deepEqual(loadRecords(storage)[0].events, events);
assert.deepEqual(
  JSON.parse(fs.readFileSync("data/synthetic/normalized_events.json", "utf8")),
  events,
);
graph.dispose();
console.log(
  "PASS: supplied 66-event source preserved exactly, 30.9s timing, 9 parts/10 mesh chunks/20 increments, in-place deformation and exact rewind, durable replay and Python wire fixture parity.",
);
