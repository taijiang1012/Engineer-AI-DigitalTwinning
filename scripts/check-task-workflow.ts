import assert from "node:assert/strict";
import { beamReport } from "../src/modeling/beamFE";
import { createDemoReport } from "../src/modeling/analysis";
import { initialSession, type ModelSession } from "../src/modeling/engine";
import { prepareTaskSession } from "../src/task/session";
import { bridgeSchema } from "../src/api/schema";
import bridgeSeeds from "../src/api/seed.json";
import {
  addDecision,
  assessModel,
  getEvidence,
  isDecisionCurrent,
  readTaskState,
  saveTaskState,
  setEvidence,
  taskKey,
  type EvidenceRecord,
} from "../src/task/workflow";

const memory = new Map<string, string>();
let storageFails = false;
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => {
      if (storageFails) throw new Error("storage unavailable");
      return memory.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (storageFails) throw new Error("storage unavailable");
      memory.set(key, value);
    },
  },
});

const id = "SB-TASK-TEST";
const session: ModelSession = {
  ...initialSession({ id, length: 30, model: "concrete" }),
  status: "completed",
  stage: 6,
};
session.components = session.components.map((component) => ({ ...component, materialConfirmed: true }));
const importedBridge = bridgeSchema.parse({ ...bridgeSeeds[1], id });
const importedParts = [{ ...session.components[0], id: "CUSTOM42", parameters: { ...session.components[0].parameters, length: 17.25 } }];
const customSession = { ...session, components: importedParts, selected: "CUSTOM42", revision: 3 };
assert.equal(prepareTaskSession(importedBridge, JSON.stringify(customSession), importedParts).components[0].id, "CUSTOM42");
assert.equal(prepareTaskSession(importedBridge, JSON.stringify(customSession), importedParts).revision, 3);
assert.equal(prepareTaskSession(importedBridge, "invalid json", importedParts).components[0].parameters.length, 17.25);
assert.equal(prepareTaskSession(importedBridge, null, importedParts).components.length, 1);
assert.equal(prepareTaskSession(importedBridge, JSON.stringify({ ...customSession, bridgeId: "other" }), importedParts).components[0].id, "CUSTOM42");
const state = readTaskState(id);
assert.equal(taskKey(id), "smartbridge.task.v1." + id);
assert.equal(state.purpose, "核对构件参数，比较静力响应");
assert.deepEqual(state.evidence, []);
saveTaskState(state);
assert.deepEqual(readTaskState(id), state);
memory.set(taskKey(id), "{bad json");
assert.deepEqual(readTaskState(id), state);
memory.set(taskKey(id), JSON.stringify({ ...state, projectId: "another-project" }));
assert.deepEqual(readTaskState(id), state, "Do not load another project's acknowledgement");
memory.set(taskKey(id), JSON.stringify({ ...state, decisions: [{ kind: "model" }] }));
assert.deepEqual(readTaskState(id), state);
storageFails = true;
assert.deepEqual(readTaskState(id), state);
assert.throws(() => saveTaskState(state), /storage unavailable/);
storageFails = false;
assert.throws(() => saveTaskState({ ...state, schema: 2 } as unknown as typeof state));

const checks = assessModel(session);
assert.equal(checks.some((check) => check.status === "error"), false);
assert.equal(checks.some((check) => /B2|人工介入|连接检查通过/.test(check.title + check.detail)), false,
  "The B2 sample component does not fabricate a review event or connectivity result");
const unconfirmed = { ...session, components: session.components.map((component) => ({ ...component, materialConfirmed: false })) };
assert.equal(assessModel(unconfirmed).filter((check) => check.id.endsWith("-material")).length, session.components.length);
const invalid = {
  ...session,
  components: session.components.map((component, index) => index === 0
    ? { ...component, parameters: { ...component.parameters, width: 0 } }
    : component),
};
assert.ok(assessModel(invalid).some((check) => check.status === "error" && check.field === "width"));
assert.throws(() => addDecision(state, invalid, "model", "invalid"), /修复/);
assert.ok(assessModel({ ...session, components: [] }).some((check) => check.status === "error"));
assert.ok(assessModel({ ...session, components: [session.components[0], session.components[0]] }).some((check) => check.title === "构件编号重复"));
assert.ok(assessModel({ ...session, components: [{ ...session.components[0], x: Infinity }] }).some((check) => check.title === "构件坐标无效"));
assert.ok(assessModel({ ...session, components: [{ ...session.components[0], kind: "pier" }] }).some((check) => check.id === "beam-availability" && check.status === "warning"));
for (const ids of [["G1-left"], ["G1", "g1"]]) {
  const components = ids.map((partId) => ({ ...session.components[0], id: partId }));
  assert.ok(assessModel({ ...session, components }).some((check) => check.id.endsWith("-abaqus-id")));
}

const approved = addDecision(state, session, "model", "已按资料核对输入");
assert.equal(isDecisionCurrent(approved, session, "model"), true);
assert.equal(approved.decisions[0].reportSignature, undefined);
const changed = {
  ...session,
  components: session.components.map((component, index) => index === 0
    ? { ...component, parameters: { ...component.parameters, width: component.parameters.width + 0.1 } }
    : component),
};
assert.equal(changed.revision, session.revision);
assert.equal(isDecisionCurrent(approved, changed, "model"), false, "Snapshot changes invalidate a reused revision");
assert.equal(isDecisionCurrent(approved, { ...session, revision: session.revision + 1 }, "model"), false);
assert.equal(isDecisionCurrent(approved, { ...session, bridgeId: "other" }, "model"), false);
assert.equal(isDecisionCurrent(approved, { ...session, status: "paused" }, "model"), false);
assert.throws(() => addDecision(state, { ...session, status: "idle" }, "model", "not assembled"), /完成模型/);
const legacyApproval = { ...approved, decisions: approved.decisions.map(({ contextSignature: _signature, ...decision }) => decision) };
assert.equal(isDecisionCurrent(legacyApproval, session, "model"), false, "Legacy approvals lack the task context snapshot");
saveTaskState(legacyApproval);
assert.equal(readTaskState(id).decisions.length, 1, "Legacy approval history is retained");
assert.equal(isDecisionCurrent(readTaskState(id), session, "model"), false);

const part = session.components.find((component) => component.kind === "girder")!;
const report = beamReport(session, { componentId: part.id, load: 10, support: "pinned", elements: 20 });
const reviewed = addDecision(approved, session, "results", "已核对工况与数值", report);
assert.equal(isDecisionCurrent(reviewed, session, "results", report), true);
assert.equal(isDecisionCurrent(reviewed, session, "results"), false);
assert.equal(isDecisionCurrent(reviewed, { ...session, status: "paused" }, "results", report), false);
assert.equal(isDecisionCurrent(reviewed, session, "results", { ...report, status: "failed" }), false);
assert.equal(isDecisionCurrent(reviewed, changed, "results", report), false);
assert.equal(isDecisionCurrent(reviewed, session, "results", { ...report, message: report.message + " altered" }), false);
const otherValues = structuredClone(report);
otherValues.analysis!.findings[0].actual! += 1;
assert.equal(isDecisionCurrent(reviewed, session, "results", otherValues), false);
const otherTarget = structuredClone(report);
otherTarget.analysis!.findings[0].limit = 20;
assert.equal(isDecisionCurrent(reviewed, session, "results", otherTarget), false);
const reorderedReport = Object.fromEntries(Object.entries(report).reverse()) as typeof report;
assert.equal(isDecisionCurrent(reviewed, session, "results", reorderedReport), true, "JSON key order does not change a report");
assert.throws(() => addDecision(approved, session, "results", "missing"));
assert.throws(() => addDecision(approved, session, "results", "demo", createDemoReport(session)));
assert.throws(() => addDecision(approved, session, "results", "failed", { ...report, status: "failed" }));
assert.throws(() => addDecision(approved, changed, "results", "stale", report));
assert.throws(() => addDecision(approved, session, "results", "empty", { ...report, analysis: { source: "imported", findings: [] } }));
const nullReport = structuredClone(report);
nullReport.analysis!.findings[0].actual = null;
assert.throws(() => addDecision(approved, session, "results", "no computed value", nullReport));
saveTaskState(reviewed);
assert.equal(isDecisionCurrent(readTaskState(id), session, "results", report), true);

const evidence: EvidenceRecord = {
  componentId: part.id,
  field: "height",
  source: "drawing",
  reference: "图纸 S-03，剖面 A",
  note: "核对梁高",
  valueSnapshot: String(part.parameters.height),
  updatedAt: new Date().toISOString(),
};
const withEvidence = setEvidence(state, evidence);
const replacement = { ...evidence, source: "measurement" as const, reference: "测量记录 M-04" };
const replaced = setEvidence(withEvidence, replacement);
assert.equal(replaced.evidence.length, 1);
assert.deepEqual(getEvidence(replaced, part.id, "height"), replacement);
assert.equal(getEvidence(replaced, part.id, "width"), undefined);
assert.deepEqual(getEvidence(withEvidence, part.id, "height"), evidence, "Evidence replacement is immutable");
assert.equal(setEvidence(replaced, { ...evidence, field: "width" }).evidence.length, 2);

const twoEvidenceRecords = setEvidence(withEvidence, { ...evidence, field: "width" });
const contextReviewed = addDecision(addDecision(twoEvidenceRecords, session, "model", "核对资料"), session, "results", "核对结果", report);
for (const kind of ["model", "results"] as const) {
  assert.equal(isDecisionCurrent(contextReviewed, session, kind, report), true);
  assert.equal(isDecisionCurrent({ ...contextReviewed, evidence: [...contextReviewed.evidence].reverse() }, session, kind, report), true,
    "Evidence presentation order does not change its meaning");
  assert.equal(isDecisionCurrent({ ...contextReviewed, purpose: "核对不同的设计目标" }, session, kind, report), false,
    "Changing task purpose invalidates both acknowledgement kinds");
  const changedSource = setEvidence(contextReviewed, { ...evidence, source: "assumption", note: "待测量确认" });
  assert.equal(isDecisionCurrent(changedSource, session, kind, report), false,
    "Changing a parameter's source to an assumption invalidates both acknowledgement kinds");
  assert.equal(changedSource.decisions.length, contextReviewed.decisions.length,
    "Task context edits preserve acknowledgement history");
  assert.equal(isDecisionCurrent({ ...contextReviewed, evidence: [] }, session, kind, report), false,
    "Removing source evidence invalidates acknowledgements");
}
saveTaskState(contextReviewed);
assert.equal(isDecisionCurrent(readTaskState(id), session, "results", report), true);

console.log("PASS: actual input checks without simulated B2 reviews; completed model/report, snapshot/revision and exact report/context approval invalidation; purpose/evidence changes retain history; evidence ordering/replacement; safe reads and visible save failures.");
