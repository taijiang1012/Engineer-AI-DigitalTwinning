import assert from "node:assert/strict";
import { initialSession, latestUndoTarget, restoreSession, sessionSchema, transition, type ModelSession, type Parameters } from "../src/modeling/engine";
import { createDemoReport, modelFingerprint, reportFreshness } from "../src/modeling/analysis";
import { getInputIssues } from "../src/modeling/inputChecks";

const bridge = { id: "SB-0002", length: 150, model: "girder" as const };
const initial = { ...initialSession(bridge), status: "completed" as const, stage: 6 };
const component = initial.components.find((item) => item.id === "G1")!;
let session: ModelSession = transition(initial, {
  type: "apply_input", id: "G1", source: "人工参数编辑",
  parameters: { ...component.parameters, height: 3, offsetZ: 50 },
});
assert.equal(initial.revision, 0, "Transitions must not mutate the previous session");
assert.equal(initial.components.find((item) => item.id === "G1")!.parameters.height, component.parameters.height);
assert.equal(session.revision, 1);
const edit = session.history[0];
assert.equal(edit.action, "apply");
assert.equal(edit.componentId, "G1");
assert.equal(edit.componentName, component.name);
assert.equal(edit.actor, "human");
assert.equal(edit.source, "人工参数编辑");
assert.ok(Number.isFinite(Date.parse(edit.time)));
assert.deepEqual([edit.revisionBefore, edit.revisionAfter], [0, 1]);
assert.deepEqual(edit.changes?.map((item) => ({ field: item.field, before: item.before, after: item.after, unit: item.unit })), [
  { field: "height", before: component.parameters.height, after: 3, unit: "m" },
  { field: "offsetZ", before: 0, after: 50, unit: "mm" },
]);
assert.equal(latestUndoTarget(session)?.historyId, edit.id);
assert.equal(latestUndoTarget(session)?.componentName, component.name);
assert.deepEqual(latestUndoTarget(session)?.changes, edit.changes);

const saved = restoreSession(JSON.stringify(session), bridge);
assert.deepEqual(saved.history, session.history, "Exact structured history must survive reload");
assert.deepEqual(saved.undo, session.undo);
session = transition(saved, { type: "undo" });
assert.equal(session.revision, 2);
assert.deepEqual(session.components.find((item) => item.id === "G1")!.parameters, component.parameters);
assert.equal(session.history[0].undoOf, edit.id);
assert.equal(session.history[0].actor, "human");
assert.deepEqual(session.history[0].changes?.map((item) => [item.field, item.before, item.after]), [["height", 3, component.parameters.height], ["offsetZ", 50, 0]]);
assert.equal(latestUndoTarget(session), null);

session = transition(session, { type: "apply", id: "G1", source: "GPT-5 mini · OpenAI", parameters: { ...component.parameters, elasticModulus: 190000 } });
assert.equal(session.history[0].actor, "ai_confirmed");
assert.match(session.history[0].actorLabel!, /GPT-5 mini.*由你确认/);
assert.equal(session.history[0].changes![0].unit, "MPa");
session = transition(session, { type: "apply", id: "G1", source: "本地指令演示", parameters: { ...component.parameters, elasticModulus: 190000, height: 4 } });
assert.equal(session.history[0].actor, "human");
assert.match(session.history[0].actorLabel!, /本地指令解析/);

// Existing save records stay intact; unknown historical diffs and actors are not invented.
const legacyHistory = { id: "old-entry", time: "2026-01-01T12:00:00.000Z", title: "旧修正", detail: "旧版记录" };
const legacyRaw = { ...initial, components: initial.components.map(({ materialConfirmed: _confirmed, ...item }) => item), history: [legacyHistory], undo: [{ componentId: "G1", before: component.parameters, after: { ...component.parameters, height: 3 } }] };
const legacy = restoreSession(JSON.stringify(legacyRaw), bridge);
assert.deepEqual(legacy.history, [legacyHistory]);
assert.equal(legacy.history[0].changes, undefined);
assert.equal(legacy.history[0].actor, undefined);
assert.equal(legacy.components[0].materialConfirmed, undefined);
assert.match(latestUndoTarget(legacy)!.actorLabel, /未记录/);
assert.equal(getInputIssues(legacy).some((item) => item.code === "material_unconfirmed"), true);

// Confirmation alone records the decision without changing physical snapshot/revision.
const report = createDemoReport(initial);
const confirmed = transition(initial, { type: "confirm_material", id: "G1" });
assert.equal(confirmed.components.find((item) => item.id === "G1")!.materialConfirmed, true);
assert.equal(confirmed.revision, initial.revision);
assert.equal(modelFingerprint(confirmed), modelFingerprint(initial));
assert.equal(reportFreshness(report, confirmed).state, "current");
assert.equal(confirmed.history[0].action, "confirm_material");
assert.deepEqual(confirmed.history[0].changes, []);
assert.equal(latestUndoTarget(confirmed)?.confirmationOnly, true);
assert.equal(getInputIssues(confirmed).some((item) => item.componentId === "G1"), false);
const confirmationUndone = transition(confirmed, { type: "undo" });
assert.equal(confirmationUndone.revision, initial.revision);
assert.equal(confirmationUndone.components.find((item) => item.id === "G1")!.materialConfirmed, false);
assert.equal(reportFreshness(report, confirmationUndone).state, "current");
assert.equal(transition(confirmed, { type: "confirm_material", id: "G1" }), confirmed, "Repeated confirmation is a no-op");

const geometry = transition(confirmed, { type: "apply_input", id: "G1", source: "人工参数编辑", parameters: { ...component.parameters, height: 4 } });
assert.equal(geometry.components.find((item) => item.id === "G1")!.materialConfirmed, true, "Geometry edit keeps material confirmation");
assert.equal(reportFreshness(report, geometry).state, "stale");
assert.equal(reportFreshness(report, transition(geometry, { type: "undo" })).state, "stale", "Physical undo increments revision and requires reanalysis");
const materialEdit = transition(confirmed, { type: "apply_input", id: "G1", source: "人工参数编辑", parameters: { ...component.parameters, material: "C50 concrete", elasticModulus: 34500, density: 2500, poisson: 0.2 } });
assert.equal(materialEdit.components.find((item) => item.id === "G1")!.materialConfirmed, false);
assert.equal(materialEdit.history[0].changes?.find((item) => item.field === "material")?.after, "C50 concrete");
assert.equal(materialEdit.history[0].changes?.find((item) => item.field === "density")?.unit, "kg/m³");
assert.equal(transition(materialEdit, { type: "undo" }).components.find((item) => item.id === "G1")!.materialConfirmed, true);
assert.equal(transition({ ...initial, status: "running" }, { type: "confirm_material", id: "G1" }).history.length, 0);
assert.equal(transition(initial, { type: "confirm_material", id: "UNKNOWN" }), initial);
assert.equal(transition(initial, { type: "confirm_material", id: "G1", parameters: { ...component.parameters, elasticModulus: -1 } }), initial);

// Follow-up questions identify the selected component and actual bad field.
const inputIssues = getInputIssues({ ...initial, selected: "P2" });
assert.equal(inputIssues[0].componentId, "P2");
assert.equal(inputIssues[0].code, "material_unconfirmed");
assert.match(inputIssues[0].message, /当前已填写材料/);
assert.doesNotMatch(inputIssues[0].message, /没有材料|未填写材料/);
const invalidInput = { ...initial, selected: "P1", components: initial.components.map((item) => item.id === "P1" ? { ...item, parameters: { ...item.parameters, density: -1, height: undefined } as unknown as Parameters } : item) };
const invalidIssues = getInputIssues(invalidInput).filter((item) => item.componentId === "P1");
assert.equal(invalidIssues.find((item) => item.field === "density")?.code, "invalid_parameter");
assert.equal(invalidIssues.find((item) => item.field === "height")?.code, "missing_parameter");
assert.equal(invalidIssues.some((item) => item.code === "material_unconfirmed"), false, "Ask for the invalid material field before generic confirmation");
sessionSchema.parse(session);
console.log("PASS: attributed component/field/unit history, inverse undo and persistence, honest legacy restoration, material confirmation/reset/undo, input follow-ups, and physical-result freshness.");
