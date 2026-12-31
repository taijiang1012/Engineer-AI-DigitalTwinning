import assert from "node:assert/strict";
import { initialSession, transition } from "../src/modeling/engine";
import { buildAnalysisContext, createDemoReport, reportSchema } from "../src/modeling/analysis";
import { suggestParameters } from "../src/modeling/assistant";

const base = initialSession({ id: "SB-0002", length: 120, model: "girder" });
const session = { ...base, status: "completed" as const, stage: 6 };
const report = createDemoReport(session);
const finding = report.analysis!.findings[0];
const context = buildAnalysisContext(report, finding, session);
const component = session.components.find((part) => part.id === "G1")!;
const originalFetch = globalThis.fetch;
const requests: { url: string; body: any }[] = [];
try {
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, body: JSON.parse(String(init?.body)) });
    const text = JSON.stringify({ message: "请先核对荷载、支承和材料数据，现有位移不能确定原因。", changes: { width: 2.8 } });
    return new Response(JSON.stringify(url.includes("anthropic") ? { content: [{ type: "text", text }] } : url.includes("googleapis") ? { candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }] } : { choices: [{ message: { content: text } }] }), { status: 200 });
  };
  for (const model of ["gpt-5-mini", "claude-sonnet-4-6", "gemini-3.5-flash-lite"] as const) {
    const response = await suggestParameters(model, "test-only-key", "请提出核查建议", "G1", component.parameters, new AbortController().signal, context);
    assert.equal(response.parameters, undefined, "analysis must not produce parameter changes even if a provider returns them");
    assert.match(response.message, /核对荷载/);
    const body = requests.at(-1)!.body;
    if (model.startsWith("gemini")) {
      assert.ok(requests.at(-1)!.url.endsWith("/" + model + ":generateContent"));
      assert.equal(body.generationConfig.responseMimeType, "application/json");
      assert.equal(body.generationConfig.thinkingConfig, undefined);
    }
    const sent = JSON.parse(body.messages?.at(-1).content ?? body.contents[0].parts[0].text);
    assert.equal(sent.componentId, "G1");
    assert.deepEqual(sent.current, component.parameters);
    assert.ok(sent.analysis.includes('"actual": 32'));
    assert.ok(sent.analysis.includes('"limit": 20'));
    assert.ok(sent.analysis.includes('"source": "demonstration"'));
    assert.ok(sent.analysis.includes('"revision": 0'));
    assert.ok(sent.analysis.includes("演示分析步"));
    assert.ok(!JSON.stringify(body).includes("test-only-key"));
  }
  const normal = await suggestParameters("gpt-5-mini", "test-only-key", "宽度改为 2.8 m", "G1", component.parameters, new AbortController().signal);
  assert.equal(normal.parameters?.width, 2.8, "ordinary explicit edits remain available");
  const changed = transition(session, { type: "apply", id: "G1", parameters: { ...component.parameters, height: 2.4 }, source: "test" });
  assert.equal(buildAnalysisContext(report, finding, changed).component, null, "stale result must never obtain new parameters");
  assert.equal(buildAnalysisContext(report, report.analysis!.findings[1], session).component, null, "unmapped finding has no fallback component");
  const overflow = structuredClone(report);
  overflow.analysis!.findings[0] = { ...finding, actual: 1e308, limit: 9e307, unit: "m" };
  assert.equal(reportSchema.safeParse(overflow).success, false, "unit conversion overflow must be rejected");
} finally { globalThis.fetch = originalFetch; }
console.log("Analysis assistant: provider context, no automatic changes, version isolation and numeric bounds passed.");
