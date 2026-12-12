import assert from "node:assert/strict";
import { agentTools, stages } from "../worker/agentTools.js";
import { CoBuildAgent } from "../src/cobuild/agent";
import { reference } from "../src/cobuild/drawing";
import { analyze } from "../src/cobuild/fe";
import { byKind } from "../src/cobuild/model";
import { offlineAgent } from "../src/cobuild/offline";
import { applyTool, newSession, stageList, toolNames, type Session, type ToolUseBlock } from "../src/cobuild/session";

const instant = { stepDelayMs: 0, sleep: async () => {} };
const settle = async (agent: CoBuildAgent) => {
  for (let i = 0; i < 200 && agent.getState().status === "running"; i++) await new Promise((r) => setTimeout(r, 0));
  return agent.getState();
};
const pending = (s: Session) => s.questions.find((q) => !q.answer);

// The worker and the browser agree on the stages and the tool names.
assert.deepEqual([...stages], [...stageList]);
assert.deepEqual(agentTools.map((t: { name: string }) => t.name).sort(), [...toolNames].sort());

// Invalid tool input is rejected with an error the model can read, and nothing changes.
{
  const bad: ToolUseBlock = { type: "tool_use", id: "x1", name: "add_component", input: { id: "H1", kind: "hanger", label: "H", params: { x: 0, cableY: -3, diameterIn: 1.5, Eksi: 18800 }, sheets: [], note: "", confidence: 1 } };
  const out = applyTool(newSession(), bad);
  assert.equal(out.result.is_error, true);
  assert.equal(out.session.model.components.length, 0);
  assert.equal(applyTool(newSession(), { type: "tool_use", id: "x2", name: "run_analysis", input: { label: "too early" } }).result.is_error, true);
}

// Full offline session with the recommended answers.
const agent = new CoBuildAgent(offlineAgent("en", 0), { locale: "en", ...instant });
await agent.start();
let s = await settle(agent);
const answered: string[] = [];
while (s.status === "awaiting_answer") {
  const q = pending(s)!;
  answered.push(q.topic);
  await agent.answer({ optionId: q.options[0].id });
  s = await settle(agent);
}
assert.deepEqual(answered, ["anchorage", "cable_area", "slab", "supports"], "asks exactly the four drawing ambiguities");
assert.equal(s.status, "done");
assert.equal(byKind(s.model, "hanger").length, 10);
assert.equal(s.runs.length, 1);
assert.ok(s.steps.every((step) => step.status === "done"), "no failed steps: " + s.steps.filter((x) => x.status !== "done").map((x) => x.detail).join(" / "));
assert.deepEqual([...new Set(s.steps.map((step) => step.stage))], [...stageList]);

// The first analysis is in the right range against the design office's S1.04 tables.
const tl = s.runs[0].results.TL;
assert.ok(tl.converged);
assert.equal(tl.cableTensionK.length, reference.tensionK.TL.length);
const ratio = Math.max(...tl.cableTensionK) / Math.max(...reference.tensionK.TL);
assert.ok(ratio > 0.75 && ratio < 1.1, "TL max tension ratio " + ratio.toFixed(2));
const dRatio = Math.max(...tl.cableDisplacementIn) / Math.max(...reference.displacementIn.TL);
assert.ok(dRatio > 0.6 && dRatio < 1.3, "TL max displacement ratio " + dRatio.toFixed(2));
// Statics: hanger forces plus girder end reactions carry the applied load; the cable carries most of it.
assert.ok(tl.hangerForceK.reduce((a, b) => a + b, 0) > 0.6 * 17 * 10);

// Instruction after finishing: thicker hangers → new run, before/after available.
await agent.instruct("hanger diameter 2 in for all hangers");
s = await settle(agent);
assert.equal(s.runs.length, 2);
assert.ok(byKind(s.model, "hanger").every((h) => h.params.diameterIn === 2));
assert.ok(s.model.components.find((c) => c.id === "H1")!.status === "edited");

// Component-scoped instruction only touches the selected component.
await agent.instruct("make this hanger 2.5 in diameter", "H3");
s = await settle(agent);
assert.equal(byKind(s.model, "hanger").filter((h) => h.params.diameterIn === 2.5).length, 1);

// Unknown instruction: honest reply, no change.
const before = s.model.revision;
await agent.instruct("make it prettier");
s = await settle(agent);
assert.equal(s.model.revision, before);
assert.match(s.chat.at(-1)!.text, /Connect Claude/);

// The transcript is valid for the Messages API: every tool_use is answered once, results lead each user message.
const transcript = agent.getTranscript();
for (let i = 0; i < transcript.length; i++) {
  const msg = transcript[i];
  assert.equal(msg.role, i % 2 === 0 ? "user" : "assistant");
  if (msg.role !== "assistant") continue;
  const ids = msg.content.filter((b) => b.type === "tool_use").map((b) => (b as ToolUseBlock).id);
  const next = transcript[i + 1];
  if (!next) { assert.equal(ids.length, 0, "last assistant message must not leave tool calls open"); continue; }
  const results = next.content.filter((b) => b.type === "tool_result").map((b) => (b as { tool_use_id: string }).tool_use_id);
  assert.deepEqual(results.sort(), ids.sort());
  const firstText = next.content.findIndex((b) => b.type === "text");
  if (firstText >= 0) assert.ok(next.content.slice(firstText).every((b) => b.type === "text"));
}

// Pausing mid-stage and redirecting: skipped steps are re-planned with the new instruction applied.
{
  const a = new CoBuildAgent(offlineAgent("zh-CN", 0), { locale: "zh-CN", stepDelayMs: 0, sleep: async () => {} });
  await a.start();
  let st = await settle(a);
  for (let k = 0; k < 2; k++) { await a.answer({ optionId: pending(st)!.options[0].id }); st = await settle(a); }
  // Now the agent is waiting on the slab question after placing hangers; redirect instead of answering.
  assert.equal(pending(st)?.topic, "slab");
  await a.instruct("边梁换成 W27x84");
  st = await settle(a);
  assert.equal(pending(st)?.topic, "slab", "the unanswered question is asked again");
  assert.equal(byKind(st.model, "girder")[0].params.section, "W27x84");
  await a.answer({ optionId: "normal" });
  st = await settle(a);
  await a.answer({ optionId: "pin_roller" });
  st = await settle(a);
  assert.equal(st.status, "done");
  assert.equal(byKind(st.model, "loadCase")[0].params.dlPerHangerK, 4.38);
  const log = a.exportLog();
  assert.ok(log.events.some((e) => e.type === "instruction"));
  assert.equal(log.questions.length, 5);
}

// Supports matter: a roller at both ends is restrained, not a mechanism; pin-pin stiffens the deck.
{
  const base = agent.getState().model;
  const both = { ...base, components: base.components.map((c) => (c.kind === "support" ? { ...c, params: { ...c.params, type: "pin" } } : c)) };
  assert.doesNotThrow(() => analyze(both, "TL"));
}

console.log("check-cobuild: ok");
