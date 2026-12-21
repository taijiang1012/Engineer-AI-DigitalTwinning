import assert from "node:assert/strict";
import { agentTools, stages } from "../worker/agentTools.js";
import { CoBuildAgent } from "../src/cobuild/agent";
import { prepareModalFile } from "../src/cobuild/iteration";
import { compareModes, modeLabels } from "../src/projects/modalCalibration";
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
  const bad: ToolUseBlock = {
    type: "tool_use",
    id: "x1",
    name: "add_component",
    input: {
      id: "H1",
      kind: "hanger",
      label: "H",
      params: { x: 0, cableY: -3, diameterIn: 1.5, Eksi: 18800 },
      sheets: [],
      note: "",
      confidence: 1,
    },
  };
  const out = applyTool(newSession(), bad);
  assert.equal(out.result.is_error, true);
  assert.equal(out.session.model.components.length, 0);
  assert.equal(
    applyTool(newSession(), { type: "tool_use", id: "x2", name: "run_analysis", input: { label: "too early" } }).result
      .is_error,
    true,
  );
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
assert.deepEqual(
  answered,
  ["anchorage", "cable_area", "slab", "supports"],
  "asks exactly the four drawing ambiguities",
);
assert.equal(s.status, "done");
assert.equal(byKind(s.model, "hanger").length, 10);
assert.equal(s.runs.length, 1);
assert.ok(
  s.steps.every((step) => step.status === "done"),
  "no failed steps: " +
    s.steps
      .filter((x) => x.status !== "done")
      .map((x) => x.detail)
      .join(" / "),
);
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
assert.equal(s.status, "reviewing");
assert.equal(s.runs.length, 1);
assert.equal(byKind(s.model, "hanger")[0].params.diameterIn, 1.5);
await agent.decide(true, true);
s = await settle(agent);
assert.equal(s.runs.length, 2);
assert.ok(byKind(s.model, "hanger").every((h) => h.params.diameterIn === 2));
assert.ok(s.model.components.find((c) => c.id === "H1")!.status === "edited");

// Component-scoped instruction only touches the selected component.
await agent.instruct("make this hanger 2.5 in diameter", "H3");
s = await settle(agent);
assert.equal(s.status, "reviewing");
await agent.decide(true);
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
  if (!next) {
    assert.equal(ids.length, 0, "last assistant message must not leave tool calls open");
    continue;
  }
  const results = next.content
    .filter((b) => b.type === "tool_result")
    .map((b) => (b as { tool_use_id: string }).tool_use_id);
  assert.deepEqual(results.sort(), ids.sort());
  const firstText = next.content.findIndex((b) => b.type === "text");
  if (firstText >= 0) assert.ok(next.content.slice(firstText).every((b) => b.type === "text"));
}

// Pausing mid-stage and redirecting: skipped steps are re-planned with the new instruction applied.
{
  const a = new CoBuildAgent(offlineAgent("zh-CN", 0), { locale: "zh-CN", stepDelayMs: 0, sleep: async () => {} });
  await a.start();
  let st = await settle(a);
  for (let k = 0; k < 2; k++) {
    await a.answer({ optionId: pending(st)!.options[0].id });
    st = await settle(a);
  }
  // Now the agent is waiting on the slab question after placing hangers; redirect instead of answering.
  assert.equal(pending(st)?.topic, "slab");
  await a.instruct("边梁换成 W27x84");
  st = await settle(a);
  assert.equal(st.status, "reviewing");
  await a.decide(true);
  st = await settle(a);
  assert.equal(pending(st)?.topic, "slab", "the unanswered question is asked again");
  assert.equal(byKind(st.model, "girder")[0].params.section, "W27x84");
  await a.answer({ optionId: "normal" });
  st = await settle(a);
  assert.equal(st.status, "reviewing");
  await a.decide(true);
  st = await settle(a);
  assert.equal(pending(st)?.topic, "supports");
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
  const both = {
    ...base,
    components: base.components.map((c) => (c.kind === "support" ? { ...c, params: { ...c.params, type: "pin" } } : c)),
  };
  assert.doesNotThrow(() => analyze(both, "TL"));
}

console.log("check-cobuild: ok");

// Iteration: a paused question, a proposed change and an approved solve each
// survive a complete JSON round trip without replaying earlier tool calls.
{
  const options = { locale: "zh-CN" as const, ...instant };
  let a = new CoBuildAgent(offlineAgent("zh-CN", 0), options);
  const reload = () => {
    const saved = JSON.parse(JSON.stringify(a.checkpoint()));
    a = CoBuildAgent.reopen(offlineAgent("zh-CN", 0, saved.offline), options, saved);
  };
  await a.start();
  for (let i = 0; i < 4; i++) {
    const q = pending(a.getState())!;
    reload();
    assert.deepEqual(pending(a.getState()), q);
    await a.answer({ optionId: q.options[0].id });
    await settle(a);
  }
  const v1 = a.getState().runs[0];
  assert.equal(v1.model.components.length, 21);
  for (const [id, command] of [
    ["BW", "把这根吊杆直径改成 2 英寸"],
    ["H1", "把 H2 直径改为 2 英寸"],
    ["H1", "所有吊杆直径改成 2 英寸"],
    ["H1", "边梁换成 W27x84"],
    ["H77", "直径改为 3 英寸"],
  ]) {
    await a.instruct(command, id);
    await settle(a);
    assert.equal(a.getState().proposal, undefined);
    assert.deepEqual(a.getState().model, v1.model);
  }
  await a.instruct("把这根吊杆直径改成 2 英寸", "H1");
  await settle(a);
  assert.equal(a.getState().proposal?.blocks.length, 1);
  const amended = structuredClone(a.getState().proposal!.blocks);
  amended[0].input.params = { diameterIn: 2.2 };
  a.amend(amended);
  reload();
  assert.equal(a.getState().status, "reviewing");
  assert.deepEqual(a.getState().model, v1.model);
  await a.decide(true);
  const s2 = await settle(a);
  assert.equal(s2.runs.length, 2);
  assert.equal(byKind(s2.model, "hanger")[0].params.diameterIn, 2.2);
  assert.deepEqual(
    s2.model.components.filter((c) => c.id !== "H1"),
    v1.model.components.filter((c) => c.id !== "H1"),
  );
  assert.deepEqual(s2.runs[0], v1);
  assert.notEqual(s2.runs[1].results.TL.fingerprint, v1.results.TL.fingerprint);
  assert.ok(Object.values(s2.runs[1].results).every((r) => r.converged));
  a.proposeRestore(0);
  a.decide(false);
  assert.deepEqual(a.getState().model, s2.model);
  a.proposeRestore(0);
  a.decide(true);
  reload();
  const s3 = a.getState();
  assert.equal(s3.runs.length, 3);
  assert.deepEqual(s3.runs[2].model.components, v1.model.components);
  assert.deepEqual(s3.runs[2].results, v1.results);
  assert.equal(s3.runs[2].restoredFrom, 1);
  assert.equal(s3.runs[2].revision, s2.model.revision + 1);
  a.proposeEdit("H1", { diameterIn: -1 });
  assert.equal(a.getState().proposal, undefined);
  a.proposeEdit("H1", { diameterIn: 1.8 });
  assert.equal(a.getState().status, "reviewing");
  const bad = structuredClone(a.getState().proposal!.blocks);
  bad[0].input.params = { diameterIn: 0 };
  a.amend(bad);
  a.decide(true);
  assert.ok(a.getState().proposal?.error);
  assert.deepEqual(a.getState().model, s3.model);
  a.decide(false);
  await a.instruct("所有吊杆直径改成 2 英寸");
  await settle(a);
  assert.equal(a.getState().proposal?.blocks.length, 10);
  a.decide(true);
  assert.equal(a.getState().status, "reviewing", "bulk edits need separate acknowledgement");
  a.decide(false);
  assert.equal(a.getState().runs.length, 3);
  assert.deepEqual(a.getState().model, s3.model);
  // Even if an agent proposes an unrelated edit, reject the entire batch.
  const saved = a.checkpoint();
  const cross = CoBuildAgent.reopen(
    {
      kind: "local-claude",
      next: async () => ({
        role: "assistant",
        content: ["H1", "H2"].map((id) => ({
          type: "tool_use",
          name: "update_component",
          id: "op-" + id,
          input: { id, params: { diameterIn: 3 }, reason: "test" },
        })),
      }),
    },
    options,
    saved,
  );
  await cross.instruct("更改直径", "H1");
  assert.equal(cross.getState().proposal, undefined);
  assert.equal(cross.getState().log.at(-1)?.type, "blocked");
  assert.deepEqual(cross.getState().model, s3.model);
  let asked = false;
  const followup = CoBuildAgent.reopen(
    {
      kind: "claude",
      next: async () => {
        if (!asked) {
          asked = true;
          return {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "clarify",
                name: "ask_user",
                input: {
                  topic: "diameter",
                  question: "Confirm size?",
                  why: "Missing diameter",
                  options: [
                    { id: "yes", label: "Yes" },
                    { id: "no", label: "No" },
                  ],
                },
              },
            ],
          };
        }
        return {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              name: "update_component",
              id: "wrong",
              input: { id: "H2", params: { diameterIn: 3 }, reason: "test" },
            },
          ],
        };
      },
    },
    options,
    saved,
  );
  await followup.instruct("确认再调直径", "H1");
  assert.equal(followup.getState().status, "awaiting_answer");
  await followup.answer({ optionId: "yes" });
  assert.equal(followup.getState().log.at(-1)?.type, "blocked");
  assert.deepEqual(followup.getState().model, s3.model);
  // An invalid structural deletion must not commit or publish a stale result.
  const missing = CoBuildAgent.reopen(
    {
      kind: "claude",
      next: async () => ({
        role: "assistant",
        content: [{ type: "tool_use", name: "remove_component", id: "delete", input: { id: "CABLE", reason: "test" } }],
      }),
    },
    options,
    saved,
  );
  await missing.instruct("remove", "CABLE");
  missing.decide(true);
  assert.match(missing.getState().proposal?.error ?? "", /missing cable/);
  assert.deepEqual(missing.getState().model, s3.model);
  assert.equal(missing.getState().runs.length, 3);

  // Synthetic mode shapes: verify version binding, rejection and persistence.
  const sensorNames = ["A", "B", "C", "D", "E", "F"];
  const ref = modeLabels.map((label, i) => ({
    label,
    frequency_Hz: 10 + i,
    sensors: sensorNames.map((name, j) => ({ name, value: Number(i === j) })),
  }));
  const sim = (n: number, factor: number) => ({
    revision: s3.runs[n - 1].revision,
    fingerprint: s3.runs[n - 1].results.TL.fingerprint,
    sensorNames,
    modes: ref.map((r, i) => ({
      mode: i + 1,
      frequencyHz: r.frequency_Hz * factor,
      values: r.sensors.map((s) => s.value),
      sensorParticipation: 0.5,
      deckSymmetry: i < 3 ? 1 : 0,
    })),
  });
  const add = (file: string, data: unknown, n?: number) =>
    a.setModal(prepareModalFile(a.getState(), file, JSON.stringify(data), n), file, n);
  add("measured", { modes: ref });
  add("initial", sim(1, 1.1), 1);
  add("revised", sim(2, 1.02), 2);
  assert.throws(() => add("wrong", sim(1, 1.1), 2), /revision/);
  assert.throws(() => add("wrong", { ...sim(2, 1.1), sensorNames: sensorNames.map((n) => n + "X") }, 2), /channels/);
  assert.throws(() => add("bad", { modes: [] }));
  reload();
  const { measured, byVersion } = a.getState().modal!;
  assert.equal(byVersion[3], undefined);
  assert.equal(byVersion[2].name, "revised");
  const passes = (version: number) =>
    compareModes(measured!.data, byVersion[version].data).matches.filter((r) => r.passes).length;
  assert.deepEqual([passes(1), passes(2)], [0, 6]);
}
console.log("Iteration checks passed");
