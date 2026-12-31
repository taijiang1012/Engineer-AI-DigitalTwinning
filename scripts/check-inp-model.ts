import assert from "node:assert/strict";
import { buildInpGeometry, InpError, parseInp, type Vec3 } from "../src/projects/inpModel";

const deck = `
** Synthetic bridge. Two separate girder elsets share a section.
*Node
1, 0, 0, 0
2, 10, 0, 0
3, 0, 4, 0
4, 10, 4, 0
5, 0, 0, -3
6, 0, 0, 1.5
7, 5, 0, 1.5
8, 10, 0, 1.5
9, 0, 4, 1.5
10, 5, 4, 1.5
11, 10, 4, 1.5
*Element, type=B31, elset=M1
11, 1, 2
*ELEMENT, TYPE=B31, ELSET=M2
12, 3, 4
*Elset, elset=GIRDERS, generate
11, 12, 1
*Beam Section, elset=girders,
 material=STEEL, section=I
0.5, 2, 1, 1, 0.1, 0.1, 0.08
1, 2, 0
*Element, type=B33, elset=POST
13, 5, 1
*Beam Section, elset=POST, material=STEEL, section=BOX
2, 1, 0.1, 0.1, 0.1, 0.1
1, 0, 0
*Element, type=T3D2, elset=ROD
14, 6, 8
*Solid Section, elset=ROD, material=STEEL
${Math.PI * 0.1 ** 2}
*Element, type=S4R, elset=DECK
15, 6, 7,
** continuation across a comment
10, 9
16, 7, 8, 11, 10
*Shell Section, elset=DECK, material=C40, offset=SPOS
0.2, 5
*Element, type=B31, elset=CABLE
17, 2, 4
*Beam General Section, elset=CABLE, section=GENERAL
0.005, 1e-6, 0, 1e-6, 2e-6
0, 0, 1
2e11, 8e10
*Element, type=MASS, elset=WEIGHTS
18, 7
19, 10
*Mass, elset=WEIGHTS
2.5
*Nset, nset=ENDS, generate
1, 3, 2
*Boundary
ends, 2, 3
2, PINNED
5, ENCASTRE
*Dload
DECK, GRAV, 9.81, 0, -1, 0
`;

const model = parseInp(deck);
const { parts } = buildInpGeometry(model);
const component = (id: string) => model.components.find(c => c.id === id)!;
const mesh = (id: string) => parts[model.components.indexOf(component(id))];
const close = (a: number, b: number) => Math.abs(a - b) < 1e-6;
function hasCorner(id: string, point: Vec3) {
  const p = mesh(id).positions;
  assert.ok(p.some((_, i) => i % 3 === 0 && point.every((x, j) => close(x, p[i + j]))),
    `${id} missing corner (${point.join(", ")})`);
}

assert.deepEqual(model.counts, { nodes: 11, elements: 7, masses: 2 });
assert.equal(model.totalMass, 5);
assert.equal(model.components.length, 6);
assert.equal(parts.length, 6);
assert.deepEqual(model.bounds, { min: [0, 0, -3], max: [10, 4, 1.5] });
assert.ok(model.up.every((x, i) => close(x, [0, 1, 0][i])));
const dofs = new Map(model.supports.map(s => [s.node, s.dofs]));
assert.deepEqual(dofs, new Map([[1, [2, 3]], [3, [2, 3]], [2, [1, 2, 3]], [5, [1, 2, 3, 4, 5, 6]]]));

// Projecting (1,2,0) off the tangent +X gives local 1 = +Y and local 2 = +Z.
for (const [id, y] of [["M1", 0], ["M2", 4]] as const) {
  const girder = component(id);
  assert.equal(girder.sectionType, "I");
  assert.equal(girder.material, "STEEL");
  assert.equal(girder.length, 10);
  assert.ok(mesh(id).edges.length > 0);
  for (const x of [0, 10]) {
    for (const sign of [-1, 1]) {
      hasCorner(id, [x, y + sign * 0.5, -0.5]);
      hasCorner(id, [x, y + sign * 0.5, 1.5]);
      hasCorner(id, [x, y + sign * 0.04, -0.4]); // web meets bottom flange
    }
  }
}
hasCorner("POST", [1, 0.5, -3]);
hasCorner("POST", [0.9, 0.4, -3]); // hollow
assert.equal(component("ROD").kind, "truss");
assert.equal(component("ROD").area, Math.PI * 0.1 ** 2);
assert.equal(component("CABLE").sectionType, "GENERAL");
assert.equal(component("CABLE").area, 0.005);
assert.deepEqual(component("CABLE").n1, [0, 0, 1]);
assert.ok(model.warnings.some(w => w.en.includes("CABLE") && w.en.includes("schematic")));
for (const id of ["ROD", "CABLE"]) {
  const p = mesh(id).positions;
  let radius = 0;
  for (let i = 0; i < p.length; i += 3) {
    const r = id === "ROD" ? Math.hypot(p[i + 1], p[i + 2] - 1.5) : Math.hypot(p[i] - 10, p[i + 2]);
    radius = Math.max(radius, r);
  }
  assert.ok(close(radius, Math.sqrt(component(id).area! / Math.PI)), id);
}

assert.deepEqual(component("DECK").connectivity, [[6, 7, 10, 9], [7, 8, 11, 10]]);
assert.equal(component("DECK").nodeCount, 6);
assert.equal(component("DECK").thickness, 0.2);
assert.equal(component("DECK").offset, 0.5);
hasCorner("DECK", [0, 0, 1.5]);
hasCorner("DECK", [0, 0, 1.3]);
assert.equal(mesh("DECK").indices.length / 3, 20, "four skins and six free-edge quads");
for (const [offset, expected] of [["SNEG", -0.5], ["0.25", 0.25]] as const) {
  const alternate = parseInp(deck.replace("SPOS", offset));
  assert.equal(alternate.components.find(c => c.id === "DECK")?.offset, expected);
}

const solid = parseInp(`
*Node
1, 0, 0, 0
2, 1, 0, 0
3, 0, 1, 0
4, 0, 0, 1
5, 0, 0, -1
*Element, type=C3D4, elset=BLOCK
1, 1, 2, 3, 4
2, 1, 3, 2, 5
`);
assert.deepEqual(solid.up, [0, 0, 1]);
assert.equal(buildInpGeometry(solid).parts[0].indices.length / 3, 6, "omit shared tetrahedron face");

const arch = parseInp(`
*Node
1, 0, 0, 0
2, 1, 0, 1
3, 2, 0, 0
*Element, type=B32, elset=ARCH
1, 1, 2, 3
*Beam Section, section=RECT, elset=ARCH
0.4, 0.2
0, 1, 0
`);
const curve = buildInpGeometry(arch).parts[0];
const arcLength = Math.sqrt(5) + Math.asinh(2) / 2;
assert.ok(Math.abs(arch.components[0].length - arcLength) < 1e-5, "quadratic arc length");
assert.ok(curve.positions.some((x, i) => i % 3 === 0 && close(x, -0.2 / Math.sqrt(5))),
  "end section perpendicular to the quadratic tangent (1, 0, 2)");

const unknown = parseInp(deck.replace("section=I", "section=CUSTOM"));
assert.ok(unknown.warnings.some(w => w.en.includes("M1") && w.en.includes("schematic")));
assert.ok(buildInpGeometry(unknown).parts[0].positions.every(Number.isFinite));
const many = { ...component("M1"), connectivity: Array(40_001).fill([1, 2]) };
const large = buildInpGeometry({ ...model, components: [many], counts: { ...model.counts, elements: 40_001 } });
assert.equal(large.parts[0].lines.length, 40_001 * 6);
assert.equal(large.parts[0].positions.length, 0);
assert.ok(large.warnings.length);
assert.throws(() => parseInp(`*Part, name=P\n${deck}\n*End Part`), InpError);
assert.throws(() => parseInp(`${deck}\n*Instance, name=A, part=P\n5, 0, 0\n*End Instance`), InpError);
console.log("INP parser and model geometry checks passed");
