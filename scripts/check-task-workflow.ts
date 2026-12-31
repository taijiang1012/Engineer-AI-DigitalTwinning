import assert from "node:assert/strict";
import type { FemSheetData } from "../src/setup/connector";
import { beamReport } from "../src/modeling/beamFE";
import { createDemoReport } from "../src/modeling/analysis";
import { initialSession, sessionKey, transition, type ModelSession } from "../src/modeling/engine";
import { prepareTaskSession } from "../src/task/session";
import { bridgeSchema } from "../src/api/schema";
import bridgeSeeds from "../src/api/seed.json";
import {
  addDecision,
  applyConfirmations,
  assessModel,
  currentConfirmations,
  syncConfirmations,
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
    removeItem: (key: string) => { memory.delete(key); },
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
for (const ids of [["G1.left"], ["G1", "g1"], ["C-N", "c_n"]]) {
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
assert.throws(() => addDecision(state, session, "results", "无模型审核", report));
assert.throws(() => addDecision(approved, session, "results", "   ", report));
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
const wrongSection = structuredClone(report);
wrongSection.analysis!.beam!.height *= 2;
assert.throws(() => addDecision(approved, session, "results", "wrong dimensions", wrongSection));
const wrongMember = structuredClone(report);
wrongMember.analysis!.findings[0].componentId = "UNMAPPED";
assert.throws(() => addDecision(approved, session, "results", "wrong member", wrongMember));
assert.throws(() => addDecision(approved, session, "results", "unmapped ODB", {
  ...report, analysis: { source: "abaqus-odb", findings: wrongMember.analysis!.findings },
}));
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

// Confirmed material checks are kept in the task record, bound to the checked values.
{
  storageFails = false;
  const { createProject, projectConfirmations, sampleProjectInput } = await import("../src/projects/store");
  const { femSheetToProject } = await import("../src/modeling/femSheet");
  const { readFileSync } = await import("node:fs");
  const s1 = JSON.parse(readFileSync(new URL("./fixtures/fem-sheet-test-s1.json", import.meta.url), "utf8"));
  const original = femSheetToProject(s1, { lang: "zh", id: "fem-confirm" });
  const materialWarnings = (s: ModelSession) => assessModel(s).filter((c) => c.id.endsWith("-material")).length;
  let s = prepareTaskSession(original.bridge, memory.get(sessionKey(original.id)) ?? null, original.inputs);
  assert.equal(materialWarnings(s), 3, "TEST-S1 asks to confirm three materials");
  s = transition(s, { type: "confirm_material", id: "M1" });
  s = transition(s, { type: "confirm_material", id: "S1" });
  let state = syncConfirmations(readTaskState(original.id), s);
  assert.deepEqual(state.checkConfirmations!.map((r) => r.checkId), ["material:M1", "material:S1"]);
  assert.equal(syncConfirmations(state, s), state, "unchanged confirmations do not rewrite the record");
  saveTaskState(state);
  memory.set(sessionKey(original.id), JSON.stringify(s));
  // A model reset to its import values still shows the confirmed checks; changing a checked value re-opens it.
  const reset = applyConfirmations(prepareTaskSession(original.bridge, null, original.inputs), readTaskState(original.id).checkConfirmations);
  assert.equal(materialWarnings(reset), 1);
  const m1 = s.components.find((c) => c.id === "M1")!;
  const stiffer = transition(s, { type: "apply", id: "M1", parameters: { ...m1.parameters, elasticModulus: m1.parameters.elasticModulus + 1000 }, source: "人工参数编辑" });
  assert.equal(materialWarnings(stiffer), 2, "a material change re-opens the M1 check");
  assert.equal(currentConfirmations(state.checkConfirmations, stiffer.components).has("M1"), false);
  assert.deepEqual(syncConfirmations(state, stiffer).checkConfirmations!.map((r) => r.componentId), ["S1"]);
  const longer = transition(s, { type: "apply", id: "M1", parameters: { ...m1.parameters, offsetX: 0.5 }, source: "人工参数编辑" });
  assert.equal(materialWarnings(longer), 1, "a change that does not affect the material check keeps it confirmed");
  // A reimport of the same plugin task is a new project that keeps the confirmations (twice in a row, from the latest copy).
  const copy = femSheetToProject(s1, { lang: "zh", id: "fem-confirm" });
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.origin, original.id);
  const copySession = prepareTaskSession(copy.bridge, memory.get(sessionKey(copy.id)) ?? null, copy.inputs);
  assert.equal(materialWarnings(copySession), 1, "the reimport keeps the two unchanged confirmations");
  assert.ok(copySession.history.some((h) => h.action === "confirm_material" && h.componentId === "M1" && /沿用/.test(h.source ?? "")), "carried confirmation is logged");
  assert.deepEqual(readTaskState(copy.id).checkConfirmations!.map((r) => r.componentId), ["M1", "S1"]);
  memory.set(sessionKey(copy.id), JSON.stringify(transition(copySession, { type: "confirm_material", id: "S2" })));
  assert.deepEqual(projectConfirmations(copy.id).map((r) => r.componentId), ["M1", "S1", "S2"]);
  const again = femSheetToProject(s1, { lang: "zh", id: "fem-confirm" });
  assert.equal(materialWarnings(prepareTaskSession(again.bridge, memory.get(sessionKey(again.id)) ?? null, again.inputs)), 0, "carried from the latest reimport");
  // Plugin values that changed since the confirmation re-open that check on reimport.
  const raw = { structure: "girder", length: 12, components: again.inputs!.map((c) => c.id === "S2" ? { ...c, parameters: { ...c.parameters, density: c.parameters.density + 10 } } : c) };
  const revised = createProject(raw, "revised", "plugin", undefined, again.intake, undefined, { origin: original.id, carry: { from: again.id, confirmations: projectConfirmations(again.id) } });
  assert.equal(materialWarnings(prepareTaskSession(revised.bridge, memory.get(sessionKey(revised.id)) ?? null, revised.inputs)), 1, "S2 asks again");
  const tampered = { ...sampleProjectInput(), components: sampleProjectInput().components.map((c) => ({ ...c, materialConfirmed: true })) };
  const fromFile = createProject(tampered, "file", "file.json");
  assert.ok(fromFile.inputs!.every((c) => !c.materialConfirmed), "a file never brings its own sign-off");
}

// Unified project card merge logic (one card per modeling project).
{
  const { mergeProjectCards, resolveCardTitle } = await import("../src/projects/projectCards");
  const { readProjects, createProject, sampleProjectInput } = await import("../src/projects/store");
  const base = readProjects();
  const makeProj = (id: string, name: string, createdAt: string, extra: Record<string, unknown> = {}) => {
    const p = createProject(sampleProjectInput(), name, "test", undefined, undefined, undefined, { id });
    return { ...p, createdAt, bridge: { ...p.bridge, updatedAt: createdAt }, ...extra };
  };
  const taskId = "fem-112233445566";
  const p1 = makeProj(taskId, "TEST-S1", "2026-12-20T10:00:00Z");
  const p2 = makeProj("PRJ-dup-2", "TEST-S1", "2026-12-21T10:00:00Z", { origin: taskId });
  const p3 = makeProj("PRJ-dup-3", "TEST-S1 v3", "2026-12-22T10:00:00Z", { origin: taskId });
  const jsonProj = makeProj("PRJ-json-1", "JSON Import", "2026-12-22T11:00:00Z");
  const uiucProj = makeProj("uiuc-example-1", "UIUC Example", "2026-12-22T12:00:00Z", { archived: true });
  const merged = mergeProjectCards({
    projects: [p1, p2, p3, jsonProj, uiucProj],
    femTasks: [
      { name: "sb-" + taskId, started: true, port: 8711, inputs: 1, title: "TEST-S1", goal: "model", created: "2026-12-20T09:50:00Z", runId: "r2", state: "running", stage: 2, atReview: false, sheet: true },
      { name: "sb-fem-aabbccddeeff", started: true, port: 8712, inputs: 1, title: "Reading Bridge", goal: "model", created: "2026-12-23T09:00:00Z", runId: "r1", state: "running", stage: 2, atReview: false, sheet: false },
      { name: "sb-fem-998877665544", started: true, port: 8713, inputs: 1, title: "Ready Bridge", goal: "calibrate", created: "2026-12-23T10:00:00Z", runId: "r1", state: "done", stage: 3, atReview: false, sheet: true },
      { name: "sb-fem-001122334455", started: true, port: 8714, inputs: 1, title: "Asking Bridge", goal: "model", created: "2026-12-23T11:00:00Z", runId: "r1", state: "waiting", stage: 2, atReview: true, sheet: false },
      { name: "uiuc-real-1", started: true, port: null, inputs: 3 },
    ],
    femImports: { [taskId]: { projectId: p3.id, fingerprint: "r1:old", importedAt: p3.createdAt } },
    trackedTasks: [
      { projectId: "fem-aabbccddeeff", task: "sb-fem-aabbccddeeff", name: "Reading Bridge", goal: "model", started: "2026-12-23T09:00:00Z" },
    ],
    paired: true,
    liveByTask: {
      ["sb-" + taskId]: { fingerprint: "r2:new" },
      "sb-fem-aabbccddeeff": {
        snapshot: { runId: "r1", state: "running", busy: false, atReview: false, steps: [{ id: "inputs", status: "done" }, { id: "read", status: "todo", running: true }], questions: [] },
      },
      "sb-fem-001122334455": {
        snapshot: { runId: "r1", state: "waiting", busy: false, atReview: true, steps: [{ id: "read", status: "ask" }], questions: [{ id: "Q1", text: "Support?", why: "", options: [] }, { id: "Q2", text: "Deck?", why: "", options: [] }] },
      },
    },
  });
  assert.equal(merged.inProgress.length, 5, "3 duplicates collapse into 1 + json + reading + ready + asking");
  assert.equal(merged.completed.length, 1);
  assert.equal(merged.completed[0].title, "UIUC Example");
  const dupCard = merged.inProgress.find((c) => c.taskProjectId === taskId)!;
  assert.equal(dupCard.currentProject?.id, p3.id);
  assert.deepEqual(dupCard.previousProjects.map((p) => p.id), [p2.id, p1.id]);
  assert.equal(dupCard.stage, "imported");
  assert.equal(dupCard.title, "TEST-S1", "the task title takes priority over the imported model name");
  assert.equal(dupCard.hasNewVersion, true);
  assert.deepEqual(merged.inProgress.map(c => c.title),
    ["Asking Bridge", "Ready Bridge", "Reading Bridge", "JSON Import", "TEST-S1"],
    "sort by action first, then update time, including cards with new versions");
  assert.equal(merged.inProgress.find((c) => c.title === "Asking Bridge")?.stage, "waiting_answers");
  assert.equal(merged.inProgress.find((c) => c.title === "Asking Bridge")?.waitingQuestionCount, 2);
  assert.equal(merged.inProgress.find((c) => c.title === "Reading Bridge")?.stage, "reading");
  assert.equal(merged.inProgress.find((c) => c.title === "Reading Bridge")?.readingStep?.number, 2);
  assert.equal(merged.inProgress.find((c) => c.title === "Ready Bridge")?.stage, "model_ready");
  assert.equal(merged.inProgress.find((c) => c.title === "JSON Import")?.stage, "imported");
  assert.ok(!merged.inProgress.some((c) => c.title === "uiuc-real-1"), "non-flow tasks excluded");
  // When unpaired: retain the progress entry point, but no connector-only tasks appear.
  const offline = mergeProjectCards({
    projects: [p1, p2, p3, jsonProj],
    femTasks: [{ name: "sb-fem-998877665544", started: true, port: null, inputs: 1, title: "Should hide" }],
    femImports: { [taskId]: { projectId: p3.id, fingerprint: "r1:old", importedAt: p3.createdAt } },
    trackedTasks: [{ projectId: "fem-aabbccddeeff", task: "sb-fem-aabbccddeeff", name: "Reading Bridge", goal: "model", started: "2026-12-23T09:00:00Z" }],
    paired: false,
  });
  assert.equal(offline.inProgress.length, 3);
  assert.equal(offline.inProgress.find((c) => c.title === "Reading Bridge")?.stage, "reading");
  assert.equal(offline.inProgress.find((c) => c.taskProjectId === taskId)?.stage, "imported");
  assert.ok(!offline.inProgress.some(c => c.title === "Should hide"));

  // Regression: a draft sheet written while the agent is still busy must stay "reading", not prematurely "model_ready".
  const draftSheet = {
    runId: "r1", sheet: { components: [{ id: "M1", kind: "truss", count: 3 }] },
    resolved: null, drawings: [], components: [],
  };
  const busyWithSheet = mergeProjectCards({
    projects: [],
    femTasks: [{ name: "sb-fem-5566778899aa", started: true, port: 8799, inputs: 1, title: "Busy Truss", sheet: true, state: "running" }],
    femImports: {},
    trackedTasks: [],
    paired: true,
    liveByTask: {
      "sb-fem-5566778899aa": {
        sheet: draftSheet,
        snapshot: { runId: "r1", host: { busy: true }, steps: [{ id: "read", status: "todo", running: true }], questions: [] },
      },
    },
  });
  assert.equal(busyWithSheet.inProgress[0].stage, "reading", "busy agent with draft sheet must stay reading");

  const updating = mergeProjectCards({
    projects: [p1], femTasks: [], trackedTasks: [], paired: true,
    femImports: { [taskId]: { projectId: p1.id, fingerprint: "r1:old", importedAt: p1.createdAt } },
    liveByTask: { ["sb-" + taskId]: { ...busyWithSheet.inProgress[0].live, fingerprint: "r1:incomplete" } },
  }).inProgress[0];
  assert.equal(updating.stage, "imported");
  assert.equal(updating.hasNewVersion, false, "a draft update must not be offered for reimport");

  const idleWithSheet = mergeProjectCards({
    projects: [],
    femTasks: [{ name: "sb-fem-5566778899aa", started: true, port: null, inputs: 1, title: "Ready Truss", sheet: true, state: "idle" }],
    femImports: {},
    trackedTasks: [],
    paired: true,
    liveByTask: {
      "sb-fem-5566778899aa": {
        sheet: draftSheet,
        snapshot: { runId: "r1", host: { busy: false }, steps: [{ id: "build", status: "done", running: false }], questions: [] },
      },
    },
  });
  assert.equal(idleWithSheet.inProgress[0].stage, "model_ready", "idle agent with sheet must be model_ready");
  assert.equal(idleWithSheet.inProgress[0].componentCount, 3);
  assert.equal(idleWithSheet.inProgress[0].bridgeType, "truss");

  // Regression: card title skips raw sb-fem-<12 hex> task id in favor of task title or build.title.
  const rawTaskId = "fem-e15a5e9418f1";
  const badNamedProj = makeProj(rawTaskId, "sb-" + rawTaskId, "2026-12-27T20:44:00Z");
  const titledByMeta = mergeProjectCards({
    projects: [badNamedProj],
    femTasks: [{ name: "sb-" + rawTaskId, started: true, port: null, inputs: 1, title: "Example Bridge", state: "done", sheet: true }],
    femImports: { [rawTaskId]: { projectId: badNamedProj.id, fingerprint: "r1:a", importedAt: badNamedProj.createdAt } },
    trackedTasks: [],
    paired: true,
  });
  assert.equal(titledByMeta.inProgress[0].title, "Example Bridge");
  const titledByBuild = mergeProjectCards({
    projects: [badNamedProj],
    femTasks: [{ name: "sb-" + rawTaskId, started: true, port: null, inputs: 1, title: null, state: "done", sheet: true }],
    femImports: { [rawTaskId]: { projectId: badNamedProj.id, fingerprint: "r1:a", importedAt: badNamedProj.createdAt } },
    trackedTasks: [],
    paired: true,
    liveByTask: {
      ["sb-" + rawTaskId]: {
        sheet: { ...draftSheet, build: { title: "Example arch bridge", components: {}, supports: {} } },
      },
    },
  });
  assert.equal(titledByBuild.inProgress[0].title, "Example arch bridge");
  const drawing = { runId: "r1", sheet: {}, resolved: null, components: [], drawings: ["inputs/drawings/East_River-Bridge.PDF"] };
  const namedBuild = { ...drawing, build: { title: "East Arch", components: {}, supports: {} } };
  assert.equal(resolveCardTitle({ currentProject: p3 }, namedBuild), p3.name);
  assert.equal(resolveCardTitle({ currentProject: badNamedProj }, namedBuild), "East Arch");
  assert.equal(resolveCardTitle({ currentProject: badNamedProj }, drawing), "East River Bridge");
  assert.equal(resolveCardTitle({ currentProject: { ...badNamedProj, sourceName: "Ziluo fem r1 · 老桥_总图.pdf, Sheet 2.pdf" } }), "老桥 总图");
  assert.equal(resolveCardTitle({ live: { snapshot: { runId: "r1", steps: [
    { id: "inputs", status: "done", files: ["notes.txt", "sb-fem-73315393a67f.pdf", "Lake_View.pdf"] },
  ], questions: [] } } }), "Lake View");
  const unnamed = mergeProjectCards({
    projects: [badNamedProj, jsonProj], femTasks: [], paired: false, femImports: {},
    trackedTasks: [{ projectId: "fem-73315393a67f", task: "sb-fem-73315393a67f", name: "", goal: "model",
      pdfName: "North_Pier.pdf", started: "2026-12-22T12:00:00Z" }],
    workbenchOf: p => p.id === jsonProj.id ? { count: 17, updatedAt: "2026-12-28T12:00:00Z" } : null,
  }).inProgress;
  assert.deepEqual(unnamed.map(c => c.title), ["North Pier", "JSON Import", "未命名桥梁"]);
  assert.equal(unnamed[1].componentCount, 17, "show current session count, not the original input count");
  assert.equal(unnamed[2].shortId, rawTaskId.slice(-6));
  assert.equal(unnamed[2].componentCount, badNamedProj.inputs?.length);
  assert.ok(base.every(p => readProjects().some(saved => p.id === saved.id)), "merging cards preserves unrelated projects");

  const { bridgeMetadata } = await import("../src/projects/bridgeMetadata");
  const { existsSync, readFileSync } = await import("node:fs");
  const fixtureUrl = (name: string) => new URL(`./fixtures/fem-sheet-${name}.json`, import.meta.url);
  function fixture(name: string): FemSheetData {
    const file = fixtureUrl(name);
    return JSON.parse(readFileSync(file, "utf8"));
  }

  // Quantities are the schedule members before import, not the rows, supports or FE mesh elements.
  for (const [name, bridgeType, componentCount] of [
    ["fairmount", "girder", 56],
    ["test-s1", "girder", 1],
    ["muscatatuck", "truss", 123],
    ["nguyen-trai", "arch", 169],
    ["uiuc", "suspension", 139],
  ] as const) {
    if (!existsSync(fixtureUrl(name))) continue; // sheets of real bridges are not in the public repository
    const data = fixture(name);
    assert.deepEqual(bridgeMetadata(undefined, data), { bridgeType, componentCount }, name);
    assert.equal(bridgeMetadata(undefined, { ...data, build: null }).bridgeType, bridgeType, name + " before build");
  }
  const empty: FemSheetData = { sheet: {}, resolved: null, runId: null, components: [], drawings: [] };
  assert.deepEqual(bridgeMetadata(undefined, empty), { bridgeType: undefined, componentCount: undefined });
  const stays = { ...empty, components: [{ category: "stay_cable", count: 8 }, { category: "support" }] };
  assert.deepEqual(bridgeMetadata(undefined, stays), { bridgeType: "cable_stayed", componentCount: 8 });
  const build = { title: "斜拉桥", components: {}, supports: {} };
  assert.equal(bridgeMetadata(undefined, { ...empty, build }).bridgeType, "cable_stayed");

  assert.deepEqual(bridgeMetadata(jsonProj), { bridgeType: "girder", componentCount: jsonProj.inputs?.length });
  const imported = { ...jsonProj, bridge: { ...jsonProj.bridge, model: "suspension" as const } };
  assert.deepEqual(bridgeMetadata(imported, stays), { bridgeType: "cable_stayed", componentCount: jsonProj.inputs?.length });
  console.log("PASS project card titles, stages, sorting, bridge types and quantities, before and after import");
}

console.log("PASS: actual input checks without simulated B2 reviews; completed model/report, snapshot/revision and exact report/context approval invalidation; purpose/evidence changes retain history; evidence ordering/replacement; safe reads and visible save failures.");
