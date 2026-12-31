import assert from "node:assert/strict";
import {
  initialSession,
  transition,
  interpretPrompt,
  parameterSchema,
  progress,
  restoreSession,
  sessionSchema,
} from "../src/modeling/engine";
const bridge = { id: "SB-0001", length: 151, model: "arch" as const };
let s = initialSession(bridge);
assert.equal(s.components.length, 13);
assert.equal(s.status, "idle");
assert.equal(progress(s), 0);
assert.ok(s.components.some((c) => c.kind === "arch"));
assert.equal(new Set(s.components.map((c) => c.id)).size, s.components.length);
s = transition(s, { type: "start" });
for (let i = 0; i < 5; i++) s = transition(s, { type: "tick" });
assert.equal(s.stage, 1);
s = transition(s, { type: "pause" });
const paused = JSON.stringify(s);
for (let i = 0; i < 20; i++) s = transition(s, { type: "tick" });
assert.equal(JSON.stringify(s), paused);
s = transition(s, { type: "select", id: "D1" });
const before = { ...s.components[0].parameters };
const invalid = { ...before, width: -1 };
assert.equal(
  transition(s, {
    type: "apply",
    id: "D1",
    parameters: invalid,
    source: "test",
  }).revision,
  0,
);
s = transition(s, {
  type: "apply",
  id: "D1",
  parameters: { ...before, width: 14 },
  source: "test",
});
assert.equal(s.revision, 1);
assert.equal(s.components[0].parameters.width, 14);
assert.ok(s.history[0].time);
assert.equal(s.undo.length, 1);
assert.equal(
  transition(s, {
    type: "apply",
    id: "P1",
    parameters: { ...before, width: 14 },
    source: "test",
  }).revision,
  1,
  "Ungenerated components cannot be edited",
);
s = transition(s, { type: "undo" });
assert.equal(s.components[0].parameters.width, before.width);
assert.equal(s.revision, 2);
s = transition(s, { type: "resume" });
assert.equal(s.status, "running");
assert.equal(
  transition(s, {
    type: "apply",
    id: "D1",
    parameters: { ...before, width: 15 },
    source: "test",
  }).revision,
  2,
);
for (let i = 0; i < 10; i++) s = transition(s, { type: "tick" });
assert.equal(s.stage, 3);
assert.equal(s.status, "needs_review");
assert.equal(s.selected, "B2");
const checkpoint = JSON.stringify(s);
s = transition(s, { type: "resume" });
s = transition(s, { type: "tick" });
assert.equal(JSON.stringify(s), checkpoint);
s = transition(s, { type: "confirm" });
assert.equal(s.status, "paused");
assert.equal(s.checkpointConfirmed, true);
s = transition(s, { type: "resume" });
for (let i = 0; i < 20; i++) s = transition(s, { type: "tick" });
assert.equal(s.status, "completed");
assert.equal(progress(s), 100);
sessionSchema.parse(s);
const restored = restoreSession(
  JSON.stringify({ ...s, status: "running" }),
  bridge,
);
assert.equal(restored.status, "paused");
assert.equal(restoreSession("invalid JSON", bridge).status, "idle");
assert.equal(
  restoreSession(JSON.stringify({ ...s, bridgeId: "wrong" }), bridge).status,
  "idle",
);
assert.equal(interpretPrompt("宽度改为 12 m", before).parameters, undefined);
let result = interpretPrompt("宽度改为 2.8 m，弹性模量改为 32 GPa", before);
assert.equal(result.parameters?.width, 2.8);
assert.equal(result.parameters?.elasticModulus, 32000);
assert.equal(
  interpretPrompt("厚度改为 1500 mm", before).parameters?.height,
  1.5,
);
assert.equal(
  interpretPrompt("横向偏移 Z 改为 20 cm", before).parameters?.offsetZ,
  200,
);
assert.equal(
  interpretPrompt("材料改为钢材", before).parameters?.material,
  "Structural steel",
);
assert.equal(interpretPrompt("高度改为 1.6 米", before).parameters?.height, 1.6);
assert.equal(interpretPrompt("set depth to 1.5 m", before).parameters?.height, 1.5);
assert.equal(interpretPrompt("横向偏移 Z 改成 20 厘米", before).parameters?.offsetZ, 200);
assert.equal(interpretPrompt("宽度改为 300 毫米，弹性模量设为 32 吉帕", before).parameters?.width, .3);
for (const text of [
  "宽度改为 300 兆帕",
  "高度改为 1.6 米，同时修改荷载",
  "宽度改为 -1 m",
  "泊松比改为 0.8",
  "宽度改为 2 m，宽度改为 4 m",
  "宽度改为 2 GPa",
  "对齐点云",
  "宽度改为 2 m 并施加荷载 20 kN",
  "宽度改为 3 m，并删除桥墩",
  "密度改为 10 MPa",
  "宽度改为 3 m，同时把桥墩改成圆柱形",
])
  assert.equal(interpretPrompt(text, before).parameters, undefined, text);
assert.equal(
  parameterSchema.safeParse({ ...before, elasticModulus: 0 }).success,
  false,
);
const truss = initialSession({ ...bridge, model: "truss" });
assert.ok(truss.components.some((c) => c.kind === "truss"));
assert.ok(!truss.components.some((c) => c.kind === "arch"));
console.log(
  "PASS: modeling pause/resume, frozen progress, individual component edits/undo, running/edit guards, mandatory intervention, completion, reload recovery, structure type, bounded prompt parsing, units and rejection of unsupported/invalid requests.",
);
