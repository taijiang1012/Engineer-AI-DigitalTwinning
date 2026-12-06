import assert from "node:assert/strict";
import fs from "node:fs";
import { filterBridges, validateChange, exportBridges } from "../src/utils.js";
import { makeIfc } from "../src/ifc.js";
const bridges = JSON.parse(fs.readFileSync("src/data/bridges.json"));
assert.deepEqual(
  bridges,
  JSON.parse(fs.readFileSync("public/data/bridges.json")),
  "Published data must match source data",
);
assert.equal(bridges.length, 8);
assert.equal(new Set(bridges.map((b) => b.id)).size, 8);
assert.equal(filterBridges(bridges, { status: "models" }).length, 4);
assert.equal(filterBridges(bridges, { status: "review" }).length, 2);
assert.equal(filterBridges(bridges, { query: "no such bridge" }).length, 0);
assert.equal(filterBridges(bridges, { query: "BROADWAY" })[0].id, "SB-0001");
assert.equal(
  filterBridges(bridges, { region: "east" }).length +
    filterBridges(bridges, { region: "west" }).length,
  8,
);
assert.equal(validateChange("Set thickness to 300 mm").thickness, 300);
assert.equal(validateChange("Use C50").material, "C50 concrete");
assert.ok(validateChange("Set thickness to 20 mm").error);
assert.ok(validateChange("Use C99").error);
assert.ok(validateChange("Make it safe").error);
for (const kind of ["arch", "concrete", "girder", "truss"]) {
  const bytes = fs.readFileSync(`public/models/${kind}.glb`);
  assert.equal(bytes.readUInt32LE(0), 0x46546c67);
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)));
  assert.ok(json.nodes.some((n) => n.extras?.component === "Deck slab"));
  if (kind === "truss")
    assert.ok(
      json.nodes.some((n) => n.extras?.component === "Truss diagonals"),
    );
}
const ifc = makeIfc(bridges[0]);
assert.ok(ifc.includes("FILE_SCHEMA(('IFC4'))"));
assert.equal((ifc.match(/IFCBUILDINGELEMENTPROXY\(/g) || []).length, 5);
const definitions = new Set([...ifc.matchAll(/^#(\d+)=/gm)].map((m) => m[1]));
for (const reference of ifc.matchAll(/#(\d+)/g))
  assert.ok(definitions.has(reference[1]));
const createObjectURL = URL.createObjectURL,
  revoke = URL.revokeObjectURL;
let blob;
URL.createObjectURL = (b) => {
  blob = b;
  return "blob:test";
};
URL.revokeObjectURL = () => {};
globalThis.document = { createElement: () => ({ click() {} }) };
exportBridges(bridges, "geojson");
const geo = JSON.parse(await blob.text());
assert.equal(geo.features.length, 8);
assert.deepEqual(geo.features[0].geometry.coordinates, bridges[0].coordinates);
exportBridges([{ ...bridges[0], name: "=1+1" }], "csv");
const csv = await blob.text();
assert.ok(csv.includes('"\'=1+1"'), "CSV formula cells must be escaped");
URL.createObjectURL = createObjectURL;
setTimeout(() => {
  URL.revokeObjectURL = revoke;
}, 1100);
console.log(
  "PASS: inventory, synchronized data, filtering, empty results, edit constraints, four GLBs, IFC references, CSV safety, and GeoJSON coordinates.",
);
