import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Box3, PerspectiveCamera, Vector3 } from "three";
import { modelFingerprint } from "../src/modeling/analysis";
import { suggestParameters } from "../src/modeling/assistant";
import { initialSession, interpretPrompt } from "../src/modeling/engine";
import { fitPerspectiveCameraToBounds, layoutSceneLabels } from "../src/modeling/sceneLabels";
import { compareDrafts, finishDraft, fromTable, prepareDraft, readSchedule, validateRow } from "../src/projects/intake";
import { sectionPieces } from "../src/modeling/assemblyGeometry";
import { mentionsTarget, pendingTargets, stripTarget } from "../src/task/target";
import { addDecision, isDecisionCurrent, readTaskState } from "../src/task/workflow";

const csv = await readFile(new URL("../public/smartbridge-schedule.csv", import.meta.url), "utf8");
const draft = await readSchedule(new File([csv], "table.csv"));
assert.equal(draft.rows.length, 9);
assert.equal(draft.rows[6].id, "P1");
assert.ok(draft.rows[6].generated);
assert.equal(draft.rows[0].values.y, "7.6");
const { input, parts } = finishDraft(draft, draft.rows);
assert.equal(input.length, 36);
assert.equal(input.components[0].y, 7.6);
assert.ok(input.components.every(c => !c.materialConfirmed));
assert.equal(parts[0].source, "Example");
assert.deepEqual(prepareDraft(input).rows.map(r => r.id), draft.rows.map(r => r.id));
const two = fromTable([["编号", "构件类型", "中心Y(m)", "长度(m)"], ["", "桥墩", 12, 2], ["P1", "pier", 15, 2]]);
assert.equal(two.rows[0].id, "P2");
assert.ok(validateRow(two.rows[0]).invalid.includes("poisson"));
assert.ok(validateRow(two.rows[0]).invalid.includes("z"));
assert.ok(!validateRow(two.rows[0]).invalid.includes("y"));
assert.throws(() => finishDraft(two, two.rows));
assert.throws(() => fromTable([["id", "kind"], ["G1", "deck"], [" G1 ", "girder"]]));
assert.throws(() => fromTable([["id", "kind", "height_mm"], ["G1", "deck", 2500]]));
assert.throws(() => fromTable([["kind", "kind"], ["girder", "pier"]]));
assert.throws(() => fromTable([["kind"], ["tower"]]));
assert.throws(() => prepareDraft({ components: Array(501).fill({ kind: "deck" }) }));
const cableTable = prepareDraft({ components: [{ id: "C-N", kind: "cable", path: [[-0.5, 0], [0.5, 0]] }] });
const cableAI = structuredClone(cableTable);
assert.deepEqual(compareDrafts(cableTable, cableAI), []);
cableAI.rows[0].path![1][1] = 0.5;
assert.match(compareDrafts(cableTable, cableAI)[0], /C-N.*主缆线形/);
const corrected = structuredClone(draft.rows);
corrected[1].values.elasticModulus = "32500000000";
assert.deepEqual(validateRow(corrected[1]).invalid, ["elasticModulus"]);
corrected[1].values.elasticModulus = "3.2e4";
assert.deepEqual(finishDraft(draft, corrected).parts[1].edited, ["elasticModulus"]);
assert.equal(compareDrafts(draft, { ...draft, rows: corrected })[0].split(" ")[0], "D2");
assert.equal(draft.rows[1].values.elasticModulus, "32500");
// Only the auto-numbered P1 is flagged: an identical AI ID is not a drawing match.
assert.deepEqual(compareDrafts(draft, prepareDraft(input)).map(q => q.split(" · ")[0]), draft.rows.filter(r => r.generated).map(r => r.id));
const session = { ...initialSession({ id: "Intake", model: "girder", length: 36 }), components: input.components, status: "completed" as const, stage: 6 };
const shifted = structuredClone(session);
shifted.components[1].y = 7.7;
assert.notEqual(modelFingerprint(session), modelFingerprint(shifted));
const state = addDecision({ ...readTaskState("Intake"), reviewAnswers: ["A"] }, session, "model", "Review");
assert.ok(isDecisionCurrent(state, session, "model"));
assert.ok(!isDecisionCurrent({ ...state, reviewAnswers: ["B"] }, session, "model"));
assert.ok(!mentionsTarget("把 G10 高度改为 1.8 m", "G1"));
assert.ok(mentionsTarget("把 G10 高度改为 1.8 m", "G10"));
assert.ok(mentionsTarget("将墩-2.3的高度改为 6 米", "墩-2.3"));
assert.equal(interpretPrompt(stripTarget("把 G10 的高度改为 1.8 m", "G10"), input.components[0].parameters).parameters?.height, 1.8);

const original = globalThis.fetch;
try {
  for (const componentId of [undefined, "G10", "G1"]) {
    const text = JSON.stringify({ componentId, message: "Preview", changes: { width: 2 } });
    globalThis.fetch = async () => Response.json({ choices: [{ message: { content: text } }] });
    const result = suggestParameters("gpt-5-mini", "test-only", "width 2 m", "G1",
      input.components[0].parameters, new AbortController().signal, undefined, { revision: 1 }, true);
    if (componentId === "G1") assert.equal((await result).parameters?.width, 2);
    else await assert.rejects(result, /编号/);
  }
} finally { globalThis.fetch = original; }

const labels = layoutSceneLabels(Array.from({ length: 100 }, (_, i) => ({
  id: "G" + i, anchorX: 140, anchorY: 130, distance: i, width: 50, height: 22, order: i,
  selected: i === 99, pending: true, hovered: false, focused: false, preview: false, occluded: false,
})), { width: 320, height: 260, maxVisible: 8 });
assert.ok(labels.hiddenCount >= 92);
assert.ok(labels.labels.some(l => l.id === "G99" && l.visible));
const camera = new PerspectiveCamera(30, 1.8, 0.1, 1000);
const bounds = new Box3(new Vector3(500, 220, -390), new Vector3(520, 230, -380));
const fit = fitPerspectiveCameraToBounds(camera, bounds, new Vector3(1, 1, 1));
assert.deepEqual(fit.target.toArray(), [510, 225, -385]);
console.log("PASS intake, units, unique IDs, source tracking, positioning, review invalidation, scoped edits and dense labels");

// Auto-numbered schedule IDs never count as an explicit drawing match.
const autoTable = fromTable([["编号", "构件类型", "中心Y(m)"], ["", "桥墩", 12]]);
const aiExplicit = prepareDraft({ components: [{ id: "P1", kind: "pier", x: 0, y: 12, z: 0 }] });
const autoIssues = compareDrafts(autoTable, aiExplicit);
assert.equal(autoIssues.length, 1);
assert.match(autoIssues[0], /^P1 · 构件表中为自动编号/);
// Pending markers: exact IDs, Chinese IDs, and no same-name over-marking.
const pendingParts = [{ id: "G1", name: "主梁" }, { id: "G10", name: "主梁" }, { id: "横梁一", name: "端横梁" }, { id: "P1", name: "桥墩" }];
assert.deepEqual([...pendingTargets(pendingParts, ["G10 · 请核对 AI 读数 E=1"])], ["G10"]);
assert.deepEqual([...pendingTargets(pendingParts, ["请确认主梁截面"])], []);
assert.deepEqual([...pendingTargets(pendingParts, ["横梁一 · AI 草稿没有明确对应的编号"])], ["横梁一"]);
assert.deepEqual([...pendingTargets(pendingParts, ["G1号构件的材料？"])], ["G1"]);
assert.deepEqual([...pendingTargets(pendingParts, ["桥墩高度？"])], ["P1"]);
const numbered = [{ id: "B1", name: "主梁1" }, { id: "B2", name: "主梁10" }];
assert.deepEqual([...pendingTargets(numbered, ["B1 · 主梁10 的读数需核对"])], ["B1"]);
assert.deepEqual([...pendingTargets(numbered, ["请核对主梁10截面"])], ["B2"]);
// Hyphenated uppercase codes match without a marker, whole only.
assert.ok(mentionsTarget("影响 C-N、C-S。", "C-N"));
assert.ok(mentionsTarget("影响 C-N、C-S。", "C-S"));
assert.ok(mentionsTarget("Affects C-N, C-S.", "C-S"));
assert.ok(!mentionsTarget("影响 C-NX。", "C-N"));
assert.ok(!mentionsTarget("影响 S-C-N。", "C-N"));
assert.ok(!mentionsTarget("见 C-N.1 节", "C-N"));
assert.ok(mentionsTarget("影响 S-W-N、S-W-S、BT-W。", "S-W-N"));
assert.ok(!mentionsTarget("影响 S-W-NE。", "S-W-N"));
assert.ok(mentionsTarget("请核对 #BT-W", "BT-W"));
const coded = [{ id: "S-W-N", name: "西北支座" }, { id: "S-W-S", name: "西南支座" }, { id: "BT-W", name: "西锚固墩" }, { id: "C-N", name: "北主缆" }, { id: "C-NX", name: "附加缆" }];
assert.deepEqual([...pendingTargets(coded, ["支座怎么约束？影响 S-W-N、S-W-S 和 BT-W。"])].sort(), ["BT-W", "S-W-N", "S-W-S"]);
assert.deepEqual([...pendingTargets(coded, ["C-NX 的直径？"])], ["C-NX"]);
// Existing rules unchanged: G1 vs G10, plain words and bare numbers still need a marker.
assert.ok(!mentionsTarget("G10 截面", "G1"));
assert.ok(mentionsTarget("G1、G10 截面", "G1"));
assert.ok(!mentionsTarget("宽度 12 m", "12"));
assert.ok(!mentionsTarget("请核对 ABC 的读数", "ABC"));
assert.ok(mentionsTarget("请核对构件 ABC 的读数", "ABC"));
assert.ok(!mentionsTarget("影响 G-1 和 g-n", "G-N"));
console.log("intake regressions ok");

// Cross-sections: CSV columns, JSON/AI objects, no guessed thickness, legacy files unchanged.
const legacy = fromTable([["id", "kind", "x_m", "y_m", "z_m", "length_m", "width_m", "height_m", "material", "elasticModulus_MPa", "density_kg/m3", "poisson"],
  ["G1", "girder", "0", "5", "0", "18", "2", "1.6", "C50 concrete", "34500", "2500", "0.2"]]);
assert.ok(!legacy.rows[0].section.type);
assert.ok(!("section" in finishDraft(legacy, legacy.rows).input.components[0]));
assert.ok(draft.rows.every(r => validateRow(r).component)); // sample with section columns still loads
const base = ["kind", "id", "x_m", "y_m", "z_m", "length_m", "width_m", "height_m", "material", "elasticModulus_MPa", "density_kg/m3", "poisson"];
const props = ["0", "5", "0", "18", "2", "1.6", "C50 concrete", "34500", "2500", "0.2"];
const sec = fromTable([[...base, "section", "web_m", "top_m", "bottom_m", "plate_m"],
  ["girder", "G1", ...props, "box", "0.2", "0.25", "0.2", ""],
  ["girder", "G2", ...props, "t", "0.3", "0.2", "", ""],
  ["bearing", "B1", "0", "4", "0", "0.6", "0.6", "0.1", "Structural steel", "206000", "7850", "0.3", "bearing", "", "", "", "0.02"],
  ["girder", "G3", ...props, "i", "0.2", "0.25", "", ""],
  ["girder", "G4", ...props, "", "", "", "", ""]]);
const secOut = sec.rows.map(validateRow);
assert.deepEqual(secOut[0].component?.section, { type: "box", web: 0.2, top: 0.25, bottom: 0.2 });
assert.deepEqual(secOut[1].component?.section, { type: "t", web: 0.3, top: 0.2 });
assert.deepEqual(secOut[2].component?.section, { type: "bearing", plate: 0.02 });
assert.deepEqual(secOut[3].invalid, ["bottom"]); // I-girder without bottom flange: never guessed
assert.ok(secOut[4].component && !("section" in secOut[4].component));
assert.throws(() => finishDraft(sec, sec.rows));
const fixedSec = structuredClone(sec.rows);
fixedSec[3].section.bottom = "0.25";
const secResult = finishDraft(sec, fixedSec);
assert.deepEqual(secResult.input.components[3].section, { type: "i", web: 0.2, top: 0.25, bottom: 0.25 });
assert.deepEqual(secResult.parts[3].edited, ["section.bottom"]);
assert.ok(sectionPieces(secResult.input.components[0], secResult.input.components[0].parameters).length > 0);
// Round trip keeps the section; T with a bottom value, oversize or wrong-kind sections are blocked.
assert.deepEqual(prepareDraft(secResult.input).rows[0].section, { type: "box", web: "0.2", top: "0.25", bottom: "0.2", plate: "" });
const bad = structuredClone(fixedSec);
bad[1].section.bottom = "0.1";
assert.deepEqual(validateRow(bad[1]).invalid, ["bottom"]);
bad[0].section.top = "1"; bad[0].section.bottom = "0.8";
assert.deepEqual(validateRow(bad[0]).invalid, ["section"]);
bad[2].section.plate = "0.06";
assert.deepEqual(validateRow(bad[2]).invalid, ["section"]);
bad[4].section.type = "bearing"; bad[4].section.plate = "0.02";
assert.deepEqual(validateRow(bad[4]).invalid, ["section"]);
bad[3].section.web = "-0.1";
assert.ok(validateRow(bad[3]).invalid.includes("web"));
assert.throws(() => fromTable([["kind", "section"], ["girder", "cable"]]));
// AI JSON section without thickness stays blank and must be completed.
const aiSec = prepareDraft({ components: [{ id: "G1", kind: "girder", x: 0, y: 5, z: 0, section: { type: "box", web: 0.2 } }] });
assert.deepEqual(aiSec.rows[0].section, { type: "box", web: "0.2", top: "", bottom: "", plate: "" });
assert.ok(validateRow(aiSec.rows[0]).invalid.includes("top"));
assert.ok(validateRow(aiSec.rows[0]).invalid.includes("bottom"));
const aiCompare = compareDrafts(sec, prepareDraft({ components: [{ id: "G1", kind: "girder", section: { type: "box", web: 0.3 } }] }));
assert.ok(aiCompare.some(q => q.startsWith("G1 · ") && q.includes("section.web=0.3m")));
assert.ok(!aiCompare.some(q => q.startsWith("G1 · ") && q.includes("section=")));
console.log("section intake regressions ok");

// Exercise the same API → review → model conversion as the browser, with a
// simulated provider response built entirely from the bundled public example.
{
  const { apiRoutes } = await import("../worker/api.js");
  const { uiucExample } = await import("../src/examples/uiuc");
  const components = uiucExample.input.components.map(({ id, name, kind, x, y, z, parameters, section, path }, i) =>
    ({ id, name, kind, x, y, z, parameters, section, path, source: uiucExample.intake.parts[i].source }));
  const body = { plan: "Synthetic plan", REVIEW_ITEMS: uiucExample.reviewItems,
    MODEL_DRAFT: { structure: "suspension", length: uiucExample.input.length, components } };
  const url = new URL("http://127.0.0.1/api/ai/plan");
  const request = new Request(url, {
    method: "POST", headers: { origin: url.origin, "content-type": "application/json" },
    body: JSON.stringify({ provider: "gemini", mode: "personal", credential: "test-only", description: "Synthetic UIUC" }),
  });
  try {
    globalThis.fetch = async () => Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(body) }] } }],
    });
    const response = await apiRoutes.get(url.pathname)!(request, {}, url);
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(data.reviewItems, uiucExample.reviewItems);
    const reviewed = prepareDraft(data.modelDraft);
    const restored = finishDraft(reviewed, reviewed.rows);
    assert.equal(restored.input.structure, "suspension");
    assert.equal(restored.input.components.length, 41);
    for (const [i, part] of restored.input.components.entries()) {
      assert.equal(part.id, components[i].id);
      assert.deepEqual(part.path, components[i].path);
      assert.deepEqual(part.parameters, components[i].parameters);
      assert.deepEqual(part.section, components[i].section);
      assert.equal(restored.parts[i].source, components[i].source);
    }
    console.log("PASS simulated Gemini → API → reviewed UIUC suspension model, 41 components and sources");
  } finally { globalThis.fetch = original; }
}
