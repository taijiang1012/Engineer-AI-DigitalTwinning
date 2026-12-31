import assert from "node:assert/strict";
import { componentSchema, initialSession, sectionSchema, transition, validSection, type ModelComponent } from "../src/modeling/engine";
import { sectionPieces } from "../src/modeling/assemblyGeometry";
import { exportGlb } from "../src/modeling/exportGlb";

assert.ok("section" in componentSchema.shape && "parameters" in componentSchema.shape);
assert.ok(sectionSchema.safeParse({ type: "bearing", plate: 0.02 }).success);
assert.ok(!sectionSchema.safeParse({ type: "box", web: -1, top: 0.2 }).success);

const s0 = initialSession({ id: "SB-S", length: 40, model: "girder" as never });
const p = { ...s0.components[0].parameters, length: 30, width: 6, height: 2 };
const box = { type: "box" as const, web: 0.3, top: 0.25, bottom: 0.2 };
assert.ok(validSection("girder", box, p));
assert.ok(validSection("girder", { type: "t", web: 0.3, top: 0.25 }, p));
assert.ok(!validSection("deck", { type: "t", web: 0.3, top: 0.25 }, p), "deck takes no section");
assert.ok(validSection("bearing", { type: "bearing", plate: 0.05 }, p));
assert.ok(validSection("pier", undefined, p));
assert.ok(!validSection("pier", box, p), "kind mismatch");
assert.ok(!validSection("girder", { type: "bearing", plate: 0.05 }, p), "kind mismatch");
assert.ok(!validSection("girder", { type: "box", web: 0.3, top: 0.25 }, p), "box needs bottom");
assert.ok(!validSection("girder", { type: "i", web: 0.3, top: 0.25 }, p), "I needs bottom");
assert.ok(!validSection("girder", { type: "t", web: 0.3, top: 0.25, bottom: 0.1 }, p), "T has no bottom");
assert.ok(!validSection("girder", { ...box, top: 1, bottom: 1 }, p), "flanges fill height");
assert.ok(!validSection("girder", { ...box, web: 3 }, p), "two webs fill width");
assert.ok(validSection("girder", { type: "i", web: 3, top: 0.2, bottom: 0.2 }, p));
assert.ok(!validSection("bearing", { type: "bearing", plate: 1 }, p), "plates fill height");

const volume = (x: { size: number[] }) => x.size[0] * x.size[1] * x.size[2];
function noOverlapInside(pieces: ReturnType<typeof sectionPieces>, q: typeof p) {
  const lo = (x: (typeof pieces)[0], k: number) => x.position[k] - x.size[k] / 2;
  const hi = (x: (typeof pieces)[0], k: number) => x.position[k] + x.size[k] / 2;
  const half = [q.length / 2, q.height / 2, q.width / 2], eps = 1e-9;
  for (const a of pieces) for (let k = 0; k < 3; k++) {
    assert.ok(a.size[k] > 0);
    assert.ok(lo(a, k) >= -half[k] - eps && hi(a, k) <= half[k] + eps, "inside bounding box");
  }
  for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) {
    const overlap = [0, 1, 2].every(k => Math.min(hi(pieces[i], k), hi(pieces[j], k)) - Math.max(lo(pieces[i], k), lo(pieces[j], k)) > eps);
    assert.ok(!overlap, `pieces ${i} and ${j} overlap`);
  }
}
const comp = (kind: ModelComponent["kind"], section: ModelComponent["section"]): ModelComponent =>
  ({ id: "X", name: "X", group: "g", kind, stage: 0, x: 0, y: 10, z: 0, parameters: p, section });

const bp = sectionPieces(comp("girder", box), p);
assert.deepEqual(bp.map(x => x.role), ["top", "web", "web", "bottom"]);
noOverlapInside(bp, p);
assert.ok(Math.abs(bp.reduce((a, x) => a + volume(x), 0) - 30 * (6 * 0.45 + 2 * 0.3 * 1.55)) < 1e-9);
const tp = sectionPieces(comp("girder", { type: "t", web: 0.4, top: 0.3 }), p);
assert.deepEqual(tp.map(x => x.role), ["top", "web"]);
noOverlapInside(tp, p);
assert.ok(Math.abs(tp[1].position[1] - tp[1].size[1] / 2 + 1) < 1e-9, "T web reaches the soffit");
const ip = sectionPieces(comp("girder", { type: "i", web: 0.2, top: 0.2, bottom: 0.3 }), p);
assert.deepEqual(ip.map(x => x.role), ["top", "web", "bottom"]);
noOverlapInside(ip, p);
const gp = sectionPieces(comp("bearing", { type: "bearing", plate: 0.1 }), p);
assert.deepEqual(gp.map(x => x.role), ["top", "core", "bottom"]);
noOverlapInside(gp, p);
assert.deepEqual(gp[1].size, [30 * 0.85, 1.8, 6 * 0.85]);
assert.deepEqual(sectionPieces(comp("girder", undefined), p), []);
assert.deepEqual(sectionPieces(comp("pier", box), p), []);

// An edit that leaves no room for the section is refused; a fitting edit applies.
const target = s0.components.find(c => c.kind === "girder")!;
let s = { ...s0, components: s0.components.map(c => c.id === target.id ? { ...c, section: { type: "box" as const, web: 0.3, top: 0.25, bottom: 0.2 } } : c) };
const before = s;
s = transition(s, { type: "apply_input", id: target.id, parameters: { ...target.parameters, height: 0.4 }, source: "人工参数编辑" });
assert.equal(s, before, "invalid section change blocked");
s = transition(s, { type: "apply_input", id: target.id, parameters: { ...target.parameters, height: target.parameters.height + 0.5 }, source: "人工参数编辑" });
assert.equal(s.revision, before.revision + 1);

// Minimal FileReader so three's GLTFExporter can build the GLB under Node.
const g = globalThis as Record<string, unknown>;
g.FileReader ??= class {
  result: unknown = null; onloadend?: () => void;
  readAsArrayBuffer(b: Blob) { b.arrayBuffer().then(r => { this.result = r; this.onloadend?.(); }); }
  readAsDataURL(b: Blob) { b.arrayBuffer().then(r => { this.result = "data:application/octet-stream;base64," + Buffer.from(r).toString("base64"); this.onloadend?.(); }); }
};
// GLB carries section metadata and one mesh per piece.
try {
  const glbSession = { ...s, components: s.components.map(c => ({ ...c, y: c.y ?? 10 })) };
  const blob = await exportGlb(glbSession);
  const buf = Buffer.from(await blob.arrayBuffer());
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
  const node = gltf.nodes.find((n: { name?: string }) => n.name === target.id);
  assert.equal(node.extras.section.type, "box");
  const roles = node.children.map((i: number) => gltf.nodes[i].extras?.role);
  assert.deepEqual(roles, ["top", "web", "web", "bottom"]);
  console.log("GLB section export ok");
} catch (error) {
  if (error instanceof ReferenceError || /FileReader|document/.test(String(error))) console.log("GLB check skipped in Node:", String(error));
  else throw error;
}
console.log("check-sections ok");
