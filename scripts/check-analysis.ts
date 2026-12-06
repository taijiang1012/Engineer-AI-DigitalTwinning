import assert from "node:assert/strict";
import { initialSession } from "../src/modeling/engine";
import {
  analysisFindingSchema,
  buildAnalysisContext,
  buildAnalysisPrompt,
  createDemoReport,
  displacementComparison,
  exportJob,
  modelFingerprint,
  reportFreshness,
  reportSchema,
  resolveFinding,
} from "../src/modeling/analysis";

const session = { ...initialSession({ id: "SB-0001", length: 151, model: "arch" }), stage: 6, status: "completed" as const };
const report = createDemoReport(session);
const finding = report.analysis!.findings[0];
assert.equal(report.analysis!.source, "demonstration");
assert.match(report.message, /示例/);
assert.equal(reportFreshness(report, session).state, "current");
assert.equal(exportJob(session).modelFingerprint, report.modelFingerprint);
assert.equal(resolveFinding(finding, session).component?.id, "G1");
assert.deepEqual(displacementComparison(finding), { actualMm: 32, limitMm: 20, exceeded: true, ratio: 1.6 });
assert.deepEqual(displacementComparison({ ...finding, actual: 0.032, limit: 0.02, unit: "m" }), displacementComparison(finding));
assert.equal(displacementComparison({ ...finding, actual: 20 }).exceeded, false);
assert.equal(displacementComparison({ ...finding, limit: null }).exceeded, null);
assert.equal(displacementComparison({ ...finding, limit: null }).ratio, null);
assert.equal(displacementComparison({ ...finding, actual: null }).exceeded, null);
assert.equal(displacementComparison({ ...finding, actual: null }).ratio, null);
assert.equal(displacementComparison({ ...finding, actual: null }).actualMm, null);
assert.equal(analysisFindingSchema.safeParse({ ...finding, actual: 0 }).success, true);
for (const actual of [NaN, Infinity, -1])
  assert.equal(analysisFindingSchema.safeParse({ ...finding, actual }).success, false);
for (const limit of [NaN, Infinity, -1, 0])
  assert.equal(analysisFindingSchema.safeParse({ ...finding, limit }).success, false);
assert.equal(analysisFindingSchema.safeParse({ ...finding, unit: "cm" }).success, false);
assert.equal(analysisFindingSchema.safeParse({ ...finding, actual: "32" }).success, false);
assert.equal(analysisFindingSchema.safeParse({ ...finding, context: { frame: -1 } }).success, false);
assert.equal(analysisFindingSchema.safeParse({ ...finding, context: { frame: 0.5 } }).success, false);

for (const componentId of [null, "g1", " G1", "G1 ", "主梁 G1", "G999", "D1,G1"])
  assert.equal(resolveFinding({ ...finding, componentId }, session).component, null, String(componentId));
assert.equal(resolveFinding(finding, { ...session, stage: 3 }).component, null);
assert.equal(resolveFinding(finding, { ...session, components: [...session.components, session.components.find((c) => c.id === "G1")!] }).component, null);

assert.equal(reportFreshness(report, { ...session, bridgeId: "SB-0002" }).state, "bridge-mismatch");
assert.equal(reportFreshness(report, { ...session, revision: 1 }).state, "stale");
assert.equal(reportFreshness(report, { ...session, stage: 0 }).state, "stale", "A reset must be stale even if revision is still zero");
const changed = { ...session, components: session.components.map((c) => c.id === "G1" ? { ...c, parameters: { ...c.parameters, height: 3 } } : c) };
assert.equal(reportFreshness(report, changed).state, "stale", "Fingerprint catches changed parameters at the same revision");
assert.equal(modelFingerprint(session), modelFingerprint({ ...session, selected: "P1", history: [], status: "paused" }));
assert.equal(modelFingerprint(session), modelFingerprint({ ...session, components: [...session.components].reverse() }));
assert.equal(modelFingerprint(session), modelFingerprint(JSON.parse(JSON.stringify(session))));
assert.notEqual(modelFingerprint(session), modelFingerprint(changed));

const legacy = reportSchema.parse({
  schema: "smartbridge-abaqus-result-v1", bridgeId: session.bridgeId, revision: 0,
  status: "completed", message: "Solver completion verified.", odb: "bridge.odb",
});
assert.equal(legacy.analysis, undefined);
assert.equal(reportFreshness(legacy, session).state, "unverified");
assert.equal(reportSchema.safeParse({ ...report, analysis: { source: "imported", findings: [finding, finding] } }).success, false);
assert.equal(reportSchema.safeParse({ ...report, analysis: { source: "guessed", findings: [] } }).success, false);

const context = buildAnalysisContext(report, finding, session);
assert.equal(context.component?.id, "G1");
assert.equal(context.component?.parameters.height, session.components.find((c) => c.id === "G1")!.parameters.height);
assert.equal(context.report.source, "demonstration");
assert.equal(context.currentModel.modelFingerprint, report.modelFingerprint);
assert.equal(buildAnalysisContext(report, finding, changed).component, null, "Never attach current parameters to obsolete results");
assert.equal(buildAnalysisContext(legacy, finding, session).component, null);
assert.equal(buildAnalysisContext(report, { ...finding, componentId: null }, session).component, null);
assert.equal(context.component?.parameterUnits.height, "m");
assert.equal(context.component?.parameterUnits.offsetX, "mm");
for (const action of ["cause", "data", "suggestion"] as const) {
  const prompt = buildAnalysisPrompt(context, action);
  assert.match(prompt, /演示数据/);
  assert.match(prompt, /smartbridge-analysis-context-v1/);
  assert.match(prompt, /未定位或目标值缺失/);
}
assert.match(buildAnalysisPrompt(context, "cause"), /不要把可能因素说成已确认原因/);
assert.match(buildAnalysisPrompt(context, "data"), /不要猜测/);
assert.match(buildAnalysisPrompt(context, "suggestion"), /不要自动改参数/);
console.log("PASS: analysis report validation, legacy compatibility, explicit demo provenance, unit conversion, null limits, exact/unknown/ungenerated component mapping, model snapshot staleness including reset, and bounded analysis context.");
