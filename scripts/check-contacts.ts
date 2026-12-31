import assert from "node:assert/strict";
import { initialSession, type ModelComponent } from "../src/modeling/engine";
import { bearingContacts } from "../src/modeling/bearingContacts";

const base = initialSession({ id: "SB-C", length: 40, model: "girder" as never }).components[0].parameters;
const comp = (id: string, kind: ModelComponent["kind"], x: number, y: number, z: number, size: [number, number, number], section?: ModelComponent["section"]): ModelComponent => ({
  id, name: id, group: "g", kind, stage: 1, x, y, z, section,
  parameters: { ...base, length: size[0], height: size[1], width: size[2], offsetX: 0, offsetZ: 0 },
});
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);

// Bearing 1.2 x 0.6 x 1.2, plates 0.05, top at y=0.6, bottom at y=0.
const B = comp("B", "bearing", 0, 0.3, 0, [1.2, 0.6, 1.2], { type: "bearing", plate: 0.05 });
const pier = comp("P", "pier", 0, -5, 0, [3, 10, 2.4]);             // top 0
const girder = comp("G", "girder", 0, 1.6, 0, [30, 2, 1.2]);        // bottom 0.6

// Flush above and below.
let r = bearingContacts([B, pier, girder], B);
assert.deepEqual(r.above.map(c => c.id), ["G"]); near(r.above[0].gap, 0);
assert.deepEqual(r.below.map(c => c.id), ["P"]); near(r.below[0].gap, 0);

// Missing: no supporting components, or bearing without y.
assert.deepEqual(bearingContacts([B], B), { above: [], below: [] });
assert.deepEqual(bearingContacts([pier, girder, { ...B, y: undefined }], { ...B, y: undefined }), { above: [], below: [] });

// Gap (positive) and penetration (negative).
r = bearingContacts([B, comp("P", "pier", 0, -5.1, 0, [3, 10, 2.4]), comp("G", "girder", 0, 1.5, 0, [30, 2, 1.2])], B);
near(r.below[0].gap, 0.1); near(r.above[0].gap, -0.1);

// Horizontal offset: edge-only touch is excluded, partial overlap counts.
r = bearingContacts([B, comp("P", "pier", 2.1, -5, 0, [3, 10, 2.4])], B);   // pier x in [0.6,3.6], bearing [-0.6,0.6]
assert.equal(r.below.length, 0);
r = bearingContacts([B, comp("P", "pier", 2.0, -5, 0, [3, 10, 2.4])], B);
assert.equal(r.below.length, 1); near(r.below[0].gap, 0);
r = bearingContacts([B, comp("G", "girder", 0, 1.6, 5, [30, 2, 1.2])], B);
assert.equal(r.above.length, 0);

// Nearest wins; deck above the girder is ignored; ties are all returned.
const deck = comp("D", "deck", 0, 3.2, 0, [30, 1.2, 12]);
r = bearingContacts([B, pier, girder, deck], B);
assert.deepEqual(r.above.map(c => c.id), ["G"]);
const g2 = comp("G2", "girder", 0.5, 1.6, 0, [30, 2, 1.2]);
const ab = comp("AB", "abutment", -0.5, -10, 0, [1.5, 20, 14]);
r = bearingContacts([B, pier, girder, g2, ab], B);
assert.deepEqual(r.above.map(c => c.id), ["G", "G2"]);
assert.deepEqual(r.below.map(c => c.id), ["AB", "P"]);

// T girder: web only 0.3 wide. Bearing under the web sees the web bottom;
// bearing beside the web (under the flange only) sees the flange underside.
const T = comp("T", "girder", 0, 1.6, 0, [30, 2, 4], { type: "t", web: 0.3, top: 0.25 });
r = bearingContacts([T], B);
near(r.above[0].gap, 0);
const Bside = comp("Bs", "bearing", 0, 0.3, 1.2, [1.2, 0.6, 1.2], { type: "bearing", plate: 0.05 });
r = bearingContacts([T], Bside);                                    // bearing z in [0.6,1.8], web z in [-0.15,0.15]
near(r.above[0].gap, 2.6 - 0.25 - 0.6);
// Box girder: webs at the sides but the bottom flange spans the full width.
const box = comp("X", "girder", 0, 1.6, 1.2, [30, 2, 4], { type: "box", web: 0.3, top: 0.25, bottom: 0.2 });
r = bearingContacts([box], B);
near(r.above[0].gap, 0);

// Bearing without a section uses its outline.
const plain = { ...B, section: undefined };
r = bearingContacts([pier, girder], plain);
near(r.above[0].gap, 0); near(r.below[0].gap, 0);

// Sloped girder (4% rising east, L=10 m): east bearing evaluates underside at the east end, not the AABB low end.
const slope = 0.04, hyp = Math.hypot(1, slope), cp = 1 / hyp, sp = slope / hyp;
const sloped: ModelComponent = { ...comp("GS", "girder", 0, 0, 0, [10, 1.5, 0.4]), memberAxis: [cp, sp, 0] };
const eastEndBot = 5 * sp - 0.75 * cp;
const bEast = comp("BE", "bearing", 5, eastEndBot - 0.05, 0, [0.4, 0.1, 0.4]);
r = bearingContacts([sloped], bEast);
assert.deepEqual(r.above.map(c => c.id), ["GS"]);
assert.ok(r.above[0].gap <= 0 && r.above[0].gap > -0.02, `expected tight sloped contact, got ${r.above[0].gap}`);
// Moving the bearing 1 m past the girder end gives no contact.
assert.equal(bearingContacts([sloped], { ...bEast, x: bEast.x + 1 }).above.length, 0);
assert.equal(bearingContacts([sloped], { ...bEast, z: bEast.z + 1 }).above.length, 0);

console.log("contacts ok");
