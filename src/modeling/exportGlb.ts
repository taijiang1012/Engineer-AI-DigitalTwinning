import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, Scene, Vector3 } from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { centre, memberRotation, members, sectionPieces } from "./assemblyGeometry";
import type { ModelSession } from "./engine";

// Export only committed geometry. Viewer scale, highlights, grid and ghost outlines
// are presentation state and do not belong to the bridge.
export async function exportGlb(session: ModelSession) {
  const scene = new Scene();
  scene.name = "SmartBridge";
  scene.userData = { revision: session.revision, units: "m", stage: "preliminary" };
  const concrete = new MeshStandardMaterial({ color: 0xb0becd, roughness: 0.8 });
  const steel = new MeshStandardMaterial({ color: 0x537795, roughness: 0.65, metalness: 0.3 });
  const up = new Vector3(0, 1, 0);
  try {
    for (const part of session.components) {
      if (part.y === undefined) throw Error("Missing elevation");
      const p = part.parameters;
      const group = new Group();
      group.name = part.id;
      group.userData = { componentId: part.id, kind: part.kind, name: part.name, material: p.material, materialConfirmed: !!part.materialConfirmed, ...(part.section ? { section: { ...part.section } } : {}), ...(part.path ? { path: part.path.map(([u, v]) => [u, v]) } : {}) };
      group.position.set(...centre(part, p));
      group.rotation.set(...memberRotation(part.memberAxis));
      scene.add(group);
      const mat = p.material === "Structural steel" ? steel : concrete;
      const bars = members(part.kind, p, part.path, part.memberAxis);
      const pieces = bars.length ? [] : sectionPieces(part, p);
      pieces.forEach((piece, i) => {
        const mesh = new Mesh(new BoxGeometry(...piece.size), mat);
        mesh.name = `${part.id}-${piece.role}-${i}`;
        mesh.position.set(...piece.position);
        mesh.userData = { role: piece.role };
        group.add(mesh);
      });
      if (!bars.length && !pieces.length) group.add(new Mesh(new BoxGeometry(p.length, p.height, p.width), mat));
      bars.forEach((bar, i) => {
        const a = new Vector3(...bar.a), b = new Vector3(...bar.b);
        const direction = b.clone().sub(a);
        const mesh = new Mesh(new CylinderGeometry(bar.radius, bar.radius, direction.length(), 8), mat);
        mesh.quaternion.setFromUnitVectors(up, direction.normalize());
        mesh.position.addVectors(a, b).multiplyScalar(0.5);
        mesh.name = `${part.id}-${part.kind}-${i}`;
        mesh.userData = { role: part.kind };
        group.add(mesh);
      });
    }
    const data = await new GLTFExporter().parseAsync(scene, { binary: true, trs: true });
    if (!(data instanceof ArrayBuffer)) throw Error("Expected a binary GLB");
    return new Blob([data], { type: "model/gltf-binary" });
  } finally {
    scene.traverse(node => { if (node instanceof Mesh) node.geometry.dispose(); });
    concrete.dispose();
    steel.dispose();
  }
}
