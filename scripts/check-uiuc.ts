import assert from "node:assert/strict";

const memory = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
    clear: () => memory.clear(),
  },
});
// Minimal FileReader so three's GLTFExporter can build the GLB under Node.
const g = globalThis as Record<string, unknown>;
g.FileReader ??= class {
  result: unknown = null; onloadend?: () => void;
  readAsArrayBuffer(b: Blob) { b.arrayBuffer().then(r => { this.result = r; this.onloadend?.(); }); }
  readAsDataURL(b: Blob) { b.arrayBuffer().then(r => { this.result = "data:application/octet-stream;base64," + Buffer.from(r).toString("base64"); this.onloadend?.(); }); }
};

const { uiucExample, uiucExampleId, openUiucExample } = await import("../src/examples/uiuc");
const { createProject, sampleProjectInput, readProjects, saveProject } = await import("../src/projects/store");
const { intakeSchema, prepareDraft, validateRow } = await import("../src/projects/intake");
const { initialSession, sessionKey, sessionSchema, transition, componentSchema } = await import("../src/modeling/engine");
const { members } = await import("../src/modeling/assemblyGeometry");
const { modelSheet, modelingSteps, cablePoints, hangerEnds, distanceToPolyline } = await import("../src/modeling/modelSheet");
const { exportGlb } = await import("../src/modeling/exportGlb");

const ex = uiucExample;
const comps = ex.input.components;

// Review questions are stored in Chinese and name 9 components, all found as pending targets.
const { pendingTargets } = await import("../src/task/target");
const { translateEnglish } = await import("../src/design/messages");
for (const q of uiucExample.reviewItems) {
  assert.ok(!q.includes(" / "), "zh only");
  assert.ok(!/[\p{Script=Han}]/u.test(translateEnglish(q)), "English text in en.json");
}
assert.deepEqual([...pendingTargets(uiucExample.input.components, uiucExample.reviewItems)].sort(),
  ["C-N", "C-S", "D1", "G-N", "G-S", "S-E-N", "S-E-S", "S-W-N", "S-W-S"]);

// IDs, counts, schema.
const ids = comps.map(c => c.id);
assert.equal(new Set(ids).size, ids.length, "IDs unique");
const count = (kind: string) => comps.filter(c => c.kind === kind).length;
assert.equal(count("abutment"), 2);
assert.equal(count("bearing"), 4);
assert.equal(count("cable"), 2);
assert.equal(count("hanger"), 20);
assert.equal(comps.filter(c => c.kind === "girder" && c.id.startsWith("G-")).length, 2);
assert.equal(comps.filter(c => c.id.startsWith("FB")).length, 10);
assert.equal(count("deck"), 1);
for (const id of ["BT-W", "BT-E", "C-N", "C-S", "H-N1", "H-S10", "G-N", "G-S", "FB1", "D1", "S-W-N", "S-E-S"]) assert.ok(ids.includes(id), id);
for (const c of comps) componentSchema.parse(c);
intakeSchema.parse(ex.intake);
assert.ok(ex.reviewItems.length <= 3 && ex.reviewItems.length > 0);
for (const item of ex.reviewItems) assert.ok(/[A-Z]+-?[A-Z0-9]*\d|D1|C-N|G-N/.test(item), "review item names component IDs");
assert.equal(comps.find(c => c.id === "G-N")!.section?.type, "i");
assert.ok(comps.filter(c => c.kind === "cable" || c.kind === "hanger").every(c => c.section === undefined));

// Every given tag has a ref; every component has a part.
for (const part of ex.intake.parts)
  for (const [field, cell] of Object.entries(part.tags ?? {}))
    if (cell?.tag === "given") assert.ok(cell.ref?.trim(), `${part.id}.${field} given without ref`);
assert.deepEqual(ex.intake.parts.map(p => p.id), ids);

// Hanger tops meet the cable path within 1 mm, in the same plane.
const cables = comps.filter(c => c.kind === "cable");
for (const h of comps.filter(c => c.kind === "hanger")) {
  const top = hangerEnds(h)[1];
  const cable = cables.find(c => Math.abs(c.z - h.z) < 1e-9)!;
  assert.ok(cable, h.id + " has a cable in its plane");
  const d = distanceToPolyline(top, cablePoints(cable));
  assert.ok(d <= 0.001, `${h.id} top is ${d} m from ${cable.id}`);
}

// Parses through createProject.
const project = createProject(structuredClone(ex.input), "UIUC", "drawings", ex.reviewItems, ex.intake);
assert.equal(project.bridge.model, "suspension");
const session = sessionSchema.parse(JSON.parse(localStorage.getItem(sessionKey(project.id))!));
assert.equal(session.components.length, comps.length);
assert.ok(session.components.find(c => c.id === "C-N")!.path!.length === 12);

const { assessModel } = await import("../src/task/workflow");
const { modelFingerprint } = await import("../src/modeling/analysis");
assert.ok(!assessModel(session).some(c => c.id.endsWith("-abaqus-id")), "UIUC IDs are supported by the Abaqus runner");
const adjustedPath = structuredClone(session);
adjustedPath.components.find(c => c.id === "C-N")!.path![1][1] += 0.001;
assert.notEqual(modelFingerprint(adjustedPath), modelFingerprint(session), "Cable geometry is part of the result snapshot");

// openUiucExample: fixed id, idempotent, leaves other projects alone.
const other = readProjects().find(p => p.id === project.id)!;
const opened = openUiucExample();
assert.equal(opened.id, uiucExampleId);
assert.equal(openUiucExample().createdAt, opened.createdAt, "unchanged example is reused");
assert.ok(readProjects().some(p => p.id === other.id), "other projects untouched");
saveProject(opened);
// A copy saved by an older example (different signature) is refreshed.
saveProject({ ...opened, reviewItems: ["旧问题 / old question"] });
localStorage.setItem("smartbridge.example.uiuc.signature", "old");
assert.deepEqual(openUiucExample().reviewItems, uiucExample.reviewItems);
assert.deepEqual(readProjects().find(p => p.id === uiucExampleId)!.reviewItems, ["旧问题 / old question"]);
assert.notEqual(openUiucExample().id, uiucExampleId);
assert.equal(readProjects().length, 3);

// Path and section validation everywhere components are parsed.
const girder = comps.find(c => c.id === "G-N")!;
const cable = comps.find(c => c.id === "C-N")!;
assert.throws(() => createProject({ components: [{ ...girder, path: [[-0.5, 0], [0.5, 0]] }] }, "x", "x"), /path/);
assert.throws(() => createProject({ components: [{ ...cable, section: { type: "i", web: 0.01, top: 0.01, bottom: 0.01 } }] }, "x", "x"), /截面/);
assert.throws(() => createProject({ components: [{ ...cable, path: [[0, 0]] }] }, "x", "x"));
assert.throws(() => createProject({ components: [{ ...cable, path: [[-0.6, 0], [0.5, 0]] }] }, "x", "x"));
const draft = prepareDraft({ components: [
  { id: "C1", kind: "cable", x: 0, y: 5, z: 0, parameters: { length: 30, width: 0.1, height: 5, elasticModulus: 130000, density: 7850, poisson: 0.3, material: "steel" }, path: [[-0.5, 0.5], [0, -0.5], [0.5, 0.5]] },
  { id: "H1", kind: "hanger", x: 0, y: 2, z: 0, parameters: { length: 0.05, width: 0.04, height: 2, elasticModulus: 130000, density: 7850, poisson: 0.3, material: "steel" } },
  { id: "G1", kind: "girder", x: 0, y: 0, z: 0, parameters: { length: 30, width: 0.3, height: 0.6, elasticModulus: 200000, density: 7850, poisson: 0.3, material: "steel" }, path: [[-0.5, 0], [0.5, 0]] },
  { id: "H2", kind: "hanger", x: 0, y: 2, z: 0, parameters: { length: 0.05, width: 0.04, height: 2, elasticModulus: 130000, density: 7850, poisson: 0.3, material: "steel" }, section: { type: "i", web: 0.01, top: 0.01, bottom: 0.01 } },
] });
assert.equal(draft.structure, "suspension");
assert.ok(validateRow(draft.rows[0]).component?.path?.length === 3);
assert.ok(validateRow(draft.rows[1]).component);
assert.deepEqual(validateRow(draft.rows[2]).invalid, ["path"]);
assert.ok(validateRow(draft.rows[3]).invalid.includes("section"));
// transition refuses a session reset that carries a path on a girder.
const base = initialSession({ id: "T", length: 30, model: "concrete" });
const bad = { ...base, components: base.components.map(c => c.id === "G1" ? { ...c, path: [[-0.5, 0], [0.5, 0]] as [number, number][] } : c) };
assert.equal(transition(base, { type: "reset", session: bad }), base);

// members(): cable polyline through path, default parabola, hanger bar.
const cm = members("cable", cable.parameters, cable.path);
assert.equal(cm.length, cable.path!.length - 1);
assert.ok(Math.abs(cm[0].a[0] + cable.parameters.length / 2) < 1e-9 && Math.abs(cm.at(-1)!.b[0] - cable.parameters.length / 2) < 1e-9);
assert.ok(Math.abs(cm[0].radius - cable.parameters.width / 2) < 1e-12);
const sag = members("cable", cable.parameters);
assert.equal(sag.length, 24);
assert.ok(Math.abs(sag[12].a[1] + cable.parameters.height / 2) < 1e-9, "default sag lowest at midspan");
const hm = members("hanger", { ...cable.parameters, height: 3, width: 0.04 });
assert.deepEqual(hm, [{ a: [0, -1.5, 0], b: [0, 1.5, 0], radius: 0.02 }]);
assert.deepEqual(members("girder", girder.parameters, cable.path), []);

// modelSheet on UIUC: no missing cells, checks pass.
const sheet = modelSheet(session, ex.intake);
assert.equal(sheet.rows.length, comps.length);
const missing = sheet.rows.flatMap(r => (["position", "section", "material", "mass"] as const).filter(k => r[k].tag === "missing").map(k => r.id + "." + k));
assert.deepEqual(missing, [], "no missing values");
const item = (k: string) => sheet.checklist.find(c => c.key === k)!;
assert.equal(item("members").status, "estimated");
assert.equal(item("connections").status, "complete", item("connections").detail[1]);
assert.equal(item("supports").status, "estimated");
assert.equal(item("loadPath").status, "complete", item("loadPath").detail[1]);
assert.equal(item("consistency").status, "complete");
assert.ok(sheet.sources.reduce((s, x) => s + x.count, 0) === comps.length);
const tagCount = { given: 0, convention: 0, estimated: 0, missing: 0 };
for (const r of sheet.rows) for (const k of ["position", "section", "material", "mass"] as const) tagCount[r[k].tag]++;

// A broken hanger is caught.
const moved = { ...session, components: session.components.map(c => c.id === "H-N5" ? { ...c, y: c.y! - 0.2 } : c) };
const broken = modelSheet(moved, ex.intake).checklist.find(c => c.key === "connections")!;
assert.equal(broken.status, "missing");
assert.ok(broken.componentIds.includes("H-N5"));

// The nine-component sample: generic defaults and honest n/a.
const sample = createProject(sampleProjectInput(), "sample", "template");
const sampleSession = sessionSchema.parse(JSON.parse(localStorage.getItem(sessionKey(sample.id))!));
const s9 = modelSheet(sampleSession);
assert.equal(s9.rows.length, sampleSession.components.length);
assert.ok(s9.rows.filter(r => r.kind === "girder").every(r => r.section.tag === "missing"), "girder without section is missing");
assert.equal(s9.checklist.find(c => c.key === "connections")!.status, "na");
assert.equal(s9.checklist.find(c => c.key === "loadPath")!.status, "na");
assert.equal(s9.checklist.find(c => c.key === "consistency")!.status, "na");
const intake9 = { parts: sampleSession.components.map(c => ({ id: c.id, source: c.id === "D1" ? "Drawing 1" : "", generated: c.id === "P1", edited: [] })) };
const s9b = modelSheet(sampleSession, intake9);
assert.deepEqual(s9b.rows.find(r => r.id === "D1")!.material, { tag: "given", ref: "Drawing 1" });
assert.equal(s9b.rows.find(r => r.id === "P1")!.material.tag, "estimated");
assert.equal(s9b.checklist.find(c => c.key === "consistency")!.status, "complete");

// modelingSteps.
const titles = ["收到资料", "读取", "整理成信息表", "检查是否齐全", "建模", "模型检查", "你审核"];
const steps9 = modelingSteps({ session: sampleSession, openQuestions: 0, reviewed: false });
assert.deepEqual(steps9.map(s => s.title[0]), titles);
assert.equal(steps9.find(s => s.key === "complete")!.status, "blocked");
assert.ok(steps9.slice(4).every(s => s.status === "todo"));
let stepsU = modelingSteps({ session, intake: ex.intake, openQuestions: 3, reviewed: false });
assert.deepEqual(stepsU.map(s => s.status), ["done", "done", "done", "done", "current", "todo", "todo"]);
stepsU = modelingSteps({ session: { ...session, status: "completed" }, intake: ex.intake, openQuestions: 3, reviewed: false });
assert.deepEqual(stepsU.map(s => s.status), ["done", "done", "done", "done", "done", "done", "current"]);
assert.equal(stepsU.at(-1)!.note?.[1], "3 open question(s)");
stepsU = modelingSteps({ session: { ...session, status: "completed" }, intake: ex.intake, openQuestions: 0, reviewed: true });
assert.ok(stepsU.every(s => s.status === "done"));

// GLB export includes cable and hanger meshes.
const blob = await exportGlb(session);
const buf = Buffer.from(await blob.arrayBuffer());
const gltf = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString("utf8"));
const node = (name: string) => gltf.nodes.find((n: { name?: string }) => n.name === name);
assert.equal(node("C-N").children.length, cable.path!.length - 1);
assert.equal(node("C-N").extras.path.length, cable.path!.length);
assert.equal(node("H-S3").children.length, 1);
assert.equal(gltf.nodes[node("H-S3").children[0]].extras.role, "hanger");

const fmt = (x: number) => x.toFixed(3);
const c = (id: string) => comps.find(x => x.id === id)!;
console.log(`UIUC example: ${comps.length} components (${["abutment", "bearing", "cable", "hanger", "girder", "deck"].map(k => k + " " + count(k)).join(", ")})`);
console.log(`C–B.14 extent ${fmt(ex.input.length)} m; horizontal anchor separation ${fmt(c("C-N").parameters.length)} m, rise ${fmt(c("C-N").parameters.height)} m; hanger H-N5 ${fmt(c("H-N5").parameters.height)} m`);
console.log("tags:", JSON.stringify(tagCount));
console.log("check-uiuc ok");
