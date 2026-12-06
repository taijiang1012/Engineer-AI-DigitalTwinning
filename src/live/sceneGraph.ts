import * as THREE from "three";
import { sourceAt } from "./synthetic";
import { project, type ProgressEvent, type VisualEvent } from "./protocol";
type Entry = { object: THREE.Object3D; event: VisualEvent; born: number };
function dispose(object: THREE.Object3D) {
  object.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) {
      o.geometry.dispose();
      const materials = Array.isArray(o.material) ? o.material : [o.material];
      materials.forEach((m) => m.dispose());
    }
  });
}
function make(e: VisualEvent) {
  const p = e.payload;
  const group = new THREE.Group();
  if (e.type === "geometry.part") {
    const p = e.payload;
    let geometry: THREE.BufferGeometry, mesh: THREE.Mesh;
    if (p.kind === "beam" && p.a && p.b) {
      const a = new THREE.Vector3(...p.a),
        b = new THREE.Vector3(...p.b),
        dir = b.clone().sub(a);
      geometry = new THREE.CylinderGeometry(
        p.size[0] / 2,
        p.size[0] / 2,
        dir.length(),
        8,
      );
      mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          color: p.color,
          roughness: 0.7,
          transparent: true,
          opacity: 0,
        }),
      );
      mesh.position.copy(a.add(b).multiplyScalar(0.5));
      mesh.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        dir.normalize(),
      );
    } else {
      mesh = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1, e.original ? 48 : 1, 1, 1),
        new THREE.MeshStandardMaterial({
          color: p.color,
          roughness: 0.7,
          transparent: true,
          opacity: 0,
        }),
      );
      mesh.scale.set(...p.size);
      mesh.userData.restPositions = (
        mesh.geometry.attributes.position.array as Float32Array
      ).slice();
    }
    mesh.userData.partId = p.partId;
    group.position.set(...p.position);
    group.add(mesh);
  } else if (e.type === "mesh.chunk") {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(e.payload.positions, 3),
    );
    group.add(
      new THREE.LineSegments(
        geometry,
        new THREE.LineBasicMaterial({
          color: "#246f99",
          transparent: true,
          opacity: 0,
        }),
      ),
    );
  } else if (e.type === "boundary.condition") {
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(0.24, 0.42, 4),
      new THREE.MeshStandardMaterial({
        color: "#48876b",
        transparent: true,
        opacity: 0,
      }),
    );
    cone.position.y = 0.2;
    group.position.set(...e.payload.position);
    group.add(cone);
  } else {
    const p = e.payload,
      direction = new THREE.Vector3(...p.vector).normalize(),
      arrow = new THREE.Group();
    arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.025, 1.4, 8),
      new THREE.MeshStandardMaterial({
        color: "#b36d39",
        transparent: true,
        opacity: 0,
      }),
    );
    shaft.position.y = 0.7;
    const tip = new THREE.Mesh(
      new THREE.ConeGeometry(0.12, 0.4, 8),
      new THREE.MeshStandardMaterial({
        color: "#b36d39",
        transparent: true,
        opacity: 0,
      }),
    );
    tip.position.y = 1.6;
    arrow.add(shaft, tip);
    group.position.set(...p.position).addScaledVector(direction, -1.8);
    group.add(arrow);
  }
  group.name = p.id;
  return group;
}

export class IncrementalScene {
  root = new THREE.Group();
  entries = new Map<string, Entry>();
  snapshot = project([], 0);
  sync(events: ProgressEvent[], cursor: number) {
    const snapshot = project(events, cursor);
    this.snapshot = snapshot;
    const increment = sourceAt(events, cursor, "increment_completed");
    const displacement = events
      .slice(0, cursor)
      .filter(
        (e) =>
          e.original?.type === "result_ready" &&
          (e.original.payload as any)?.field === "displacement_y",
      )
      .at(-1)?.original as any;
    const field = displacement?.payload || increment?.payload;

    for (const [id, entry] of this.entries) {
      if (!snapshot.objects.has(id)) {
        this.root.remove(entry.object);
        dispose(entry.object);
        this.entries.delete(id);
      }
    }
    for (const [id, event] of snapshot.objects) {
      const entry = this.entries.get(id);
      if (entry?.event === event) continue;
      if (
        entry &&
        entry.event.type === "geometry.part" &&
        event.type === "geometry.part" &&
        entry.event.payload.kind === "box" &&
        event.payload.kind === "box"
      ) {
        const mesh = entry.object.children[0] as THREE.Mesh;
        mesh.scale.set(...event.payload.size);
        entry.object.position.set(...event.payload.position);
        (mesh.material as THREE.MeshStandardMaterial).color.set(
          event.payload.color,
        );
        entry.event = event;
        continue;
      }
      if (entry) {
        this.root.remove(entry.object);
        dispose(entry.object);
      }
      const object = make(event);
      this.root.add(object);
      this.entries.set(id, { object, event, born: performance.now() });
    }
    // Deform existing vertices from their rest coordinates. Never accumulate displacement.
    for (const entry of this.entries.values()) {
      const e = entry.event;
      if (e.type !== "geometry.part" || !e.original) continue;
      const part = (e.original.payload as any).part;
      if (part.kind !== "deck" && part.kind !== "girder") continue;
      const mesh = entry.object.children[0] as THREE.Mesh;
      const attr = mesh.geometry.attributes.position;
      const rest = mesh.userData.restPositions as Float32Array;
      const stations = field?.stations_x_m as number[] | undefined;
      const values = (field?.displacement_y_mm || field?.values) as
        | number[]
        | undefined;
      for (let i = 0; i < attr.count; i++) {
        const x = rest[i * 3] * part.size[0] + part.center[0];
        let dy = 0;
        if (stations && values) {
          let j = 0;
          while (j < stations.length - 2 && x > stations[j + 1]) j++;
          const f = Math.max(
            0,
            Math.min(1, (x - stations[j]) / (stations[j + 1] - stations[j])),
          );
          dy = ((values[j] * (1 - f) + values[j + 1] * f) / 1000) * 100;
        }
        attr.setY(i, rest[i * 3 + 1] + dy / part.size[1]);
      }
      attr.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      mesh.geometry.computeBoundingSphere();
    }
  }
  view(selected: string, layers: Record<string, boolean>) {
    for (const entry of this.entries.values()) {
      entry.object.visible = layers[entry.event.type] !== false;
      entry.object.traverse((o) => {
        if (o instanceof THREE.Mesh && entry.event.type === "geometry.part") {
          const mat = o.material as THREE.MeshStandardMaterial;
          mat.emissive.set(
            entry.event.payload.partId === selected ? "#17647b" : "#000000",
          );
          mat.emissiveIntensity = 0.6;
        }
      });
    }
  }
  animate(now: number) {
    let active = false;
    for (const entry of this.entries.values()) {
      const fraction = Math.min(
        1,
        (now - entry.born) / (entry.event.duration_ms || 420),
      );
      if (fraction < 1) active = true;
      entry.object.scale.setScalar(0.01 + 0.99 * fraction);
      entry.object.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) {
          const materials = Array.isArray(o.material)
            ? o.material
            : [o.material];
          for (const m of materials) if (m.transparent) m.opacity = fraction;
        }
      });
      if (entry.event.type === "geometry.part") {
        const mesh = entry.object.children[0] as THREE.Mesh,
          mat = mesh.material as THREE.MeshStandardMaterial,
          values = this.snapshot.result?.payload.values;
        mat.color.set(
          values && Object.hasOwn(values, entry.event.payload.partId)
            ? new THREE.Color("#b6dbe8").lerp(
                new THREE.Color("#6555ac"),
                Math.min(
                  1,
                  values[entry.event.payload.partId] /
                    Math.max(3.2, ...Object.values(values)),
                ),
              )
            : entry.event.payload.color,
        );
      }
    }
    return active;
  }
  dispose() {
    for (const e of this.entries.values()) dispose(e.object);
    this.entries.clear();
    this.root.clear();
  }
}
