import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { mkdir, writeFile } from "node:fs/promises";
globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend?.();
  }
  async readAsDataURL(blob) {
    this.result =
      "data:application/octet-stream;base64," +
      Buffer.from(await blob.arrayBuffer()).toString("base64");
    this.onloadend?.();
  }
};
await mkdir("public/models", { recursive: true });
function generate(type) {
  const scene = new THREE.Scene();
  const concrete = new THREE.MeshStandardMaterial({
    color: 0xb4c2cf,
    roughness: 0.85,
  });
  const steel = new THREE.MeshStandardMaterial({
    color: 0x52728c,
    metalness: 0.35,
    roughness: 0.6,
  });
  const deckMat = new THREE.MeshStandardMaterial({
    color: 0xd9e0e6,
    roughness: 0.85,
  });
  const yellow = new THREE.MeshStandardMaterial({
    color: 0xe2b526,
    roughness: 0.6,
  });
  function box(name, w, h, d, x, y, z, material = concrete) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.name = name;
    mesh.userData.component = name;
    mesh.position.set(x, y, z);
    scene.add(mesh);
    return mesh;
  }
  function beam(name, a, b, r = 0.12, mat = steel) {
    const av = new THREE.Vector3(...a),
      bv = new THREE.Vector3(...b),
      dir = bv.clone().sub(av);
    const m = new THREE.Mesh(
      new THREE.CylinderGeometry(r, r, dir.length(), 8),
      mat,
    );
    m.position.copy(av).add(bv).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      dir.normalize(),
    );
    m.name = name;
    m.userData.component = name;
    scene.add(m);
  }
  box("Deck slab", 30, 0.42, 5, 0, 4, 0, deckMat);
  for (const x of [-14, 14]) box("Abutments", 1.5, 4.4, 6, x, 1.6, 0);
  for (const x of [-7, 7]) {
    box("Support piers", 0.75, 3.8, 3.5, x, 1.7, 0);
    box("Pier bearings", 1.3, 0.25, 4.2, x, 3.5, 0, steel);
  }
  for (const z of [-2.4, 2.4]) {
    beam("Safety railings", [-15, 5.1, z], [15, 5.1, z], 0.06, yellow);
    for (let x = -15; x <= 15; x += 1.5)
      beam("Safety railings", [x, 4.2, z], [x, 5.1, z], 0.05, steel);
  }
  if (type === "truss") {
    for (const z of [-2.25, 2.25]) {
      beam("Truss chords", [-14, 7, z], [14, 7, z], 0.13);
      for (let x = -14; x < 14; x += 4) {
        beam("Truss diagonals", [x, 4.25, z], [x + 2, 7, z], 0.12);
        beam(
          "Truss diagonals",
          [x + 2, 7, z],
          [Math.min(14, x + 4), 4.25, z],
          0.12,
        );
      }
    }
  } else if (type === "arch") {
    for (const z of [-1.6, 1.6]) {
      for (let x = -13; x < 13; x += 0.65) {
        const y = 1.1 + 2.4 * (1 - (x / 13) ** 2),
          nx = x + 0.65,
          ny = 1.1 + 2.4 * (1 - (nx / 13) ** 2);
        beam("Arch girders", [x, y, z], [nx, ny, z], 0.22, concrete);
      }
      for (let x = -11; x <= 11; x += 3.7)
        beam(
          "Arch spandrels",
          [x, 1.1 + 2.4 * (1 - (x / 13) ** 2), z],
          [x, 3.75, z],
          0.12,
          concrete,
        );
    }
  } else {
    for (const z of [-1.7, 0, 1.7])
      box(
        "Main girders",
        28,
        0.75,
        0.23,
        0,
        3.4,
        z,
        type === "concrete" ? concrete : steel,
      );
  }
  for (let x = -12; x < 15; x += 2)
    box("Road markings", 0.9, 0.025, 0.07, x, 4.23, 0, yellow);
  return scene;
}
for (const type of ["arch", "girder", "concrete", "truss"]) {
  const scene = generate(type);
  const output = await new GLTFExporter().parseAsync(scene, { binary: true });
  await writeFile(`public/models/${type}.glb`, Buffer.from(output));
  console.log(type, output.byteLength);
}
