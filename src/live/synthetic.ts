import raw from "../../data/synthetic/modeling_events.json";
import { eventSchema, type ProgressEvent } from "./protocol";
export const syntheticRun = raw;
const point = (v: number[]) => [(v[0] - 45) * 0.2, v[1] * 0.2, v[2] * 0.2];
const size = (v: number[]) => v.map((x) => x * 0.2);
/** Lossless source envelope; normalization is confined to the viewer boundary. */
export function suppliedEvents(
  jobId: string,
  createdAt: string,
): ProgressEvent[] {
  const parts = new Map(
    raw.events
      .filter((e) => e.type === "geometry_added")
      .map((e) => {
        const p = (e.payload as any).part;
        return [p.id, p];
      }),
  );
  return raw.events.map((e) => {
    const p = e.payload as any;
    let type = "log",
      payload: any = { level: "info" };
    if (e.type === "job_started" || e.type === "job_completed") {
      type = "job.status";
      payload = { status: e.type === "job_started" ? "running" : "done" };
    }
    if (e.type === "geometry_added") {
      type = "geometry.part";
      payload = {
        id: p.part.id,
        partId: p.part.id,
        kind: "box",
        position: point(p.part.center),
        size: size(p.part.size),
        color: p.part.kind === "girder" ? "#7d98b0" : "#b0bfcc",
      };
    }
    if (e.type === "mesh_chunk") {
      type = "mesh.chunk";
      const positions: number[] = [];
      const line = (a: number[], b: number[]) =>
        positions.push(...point(a), ...point(b));
      if (p.x_range) {
        const [a, b] = p.x_range;
        const [nx, nz] = p.grid;
        for (let i = 0; i <= nx; i++) {
          const x = a + ((b - a) * i) / nx;
          line([x, 7.67, -6], [x, 7.67, 6]);
        }
        for (let j = 0; j <= nz; j++) {
          const z = -6 + (12 * j) / nz;
          line([a, 7.67, z], [b, 7.67, z]);
        }
        for (const z of [-4.5, -1.5, 1.5, 4.5]) {
          line([a, 6, z], [b, 6, z]);
          line([a, 7.4, z], [b, 7.4, z]);
        }
      } else {
        const part = parts.get(p.part),
          [cx, cy, cz] = part.center,
          [sx, sy, sz] = part.size,
          [nx, ny, nz] = p.grid;
        for (let i = 0; i <= nx; i++)
          for (const z of [cz - sz / 2, cz + sz / 2])
            line(
              [cx - sx / 2 + (sx * i) / nx, cy - sy / 2, z],
              [cx - sx / 2 + (sx * i) / nx, cy + sy / 2, z],
            );
        for (let j = 0; j <= ny; j++) {
          const y = cy - sy / 2 + (sy * j) / ny;
          for (const z of [cz - sz / 2, cz + sz / 2])
            line([cx - sx / 2, y, z], [cx + sx / 2, y, z]);
          for (const x of [cx - sx / 2, cx + sx / 2])
            line([x, y, cz - sz / 2], [x, y, cz + sz / 2]);
        }
        for (let k = 0; k <= nz; k++)
          for (const x of [cx - sx / 2, cx + sx / 2])
            line(
              [x, cy - sy / 2, cz - sz / 2 + (sz * k) / nz],
              [x, cy + sy / 2, cz - sz / 2 + (sz * k) / nz],
            );
      }
      payload = { id: "mesh-" + e.seq, partId: p.part, positions };
    }
    if (e.type === "bc_added") {
      type = "boundary.condition";
      payload = { id: p.id, position: point(p.position), axes: p.description };
    }
    if (e.type === "load_added") {
      type = "load.applied";
      const axle = p.axles?.[1];
      payload = {
        id: p.id,
        position: point([axle?.x ?? 45, 7.7, axle?.z ?? 0]),
        vector: [0, -1, 0],
      };
    }
    if (e.type === "increment_completed") {
      type = "solver.increment";
      payload = {
        increment: p.increment,
        total: 20,
        displacementMm: p.max_displacement_mm,
        residual: p.residual,
      };
    }
    if (e.type === "result_ready" && p.field === "displacement_y") {
      type = "result.frame";
      payload = {
        id: "displacement_y",
        values: Object.fromEntries(
          [...parts.keys()]
            .filter((id) => id === "deck" || id.startsWith("girder"))
            .map((id) => [id, Math.abs(p.min)]),
        ),
        unit: "mm",
        label: "Simulated result — not a finite-element result",
      };
    }
    const step =
      e.step === "init"
        ? "geometry"
        : e.step === "done"
          ? "results"
          : e.step === "boundary_conditions"
            ? "boundary"
            : e.step;
    return eventSchema.parse({
      jobId,
      step,
      sequence: e.seq,
      progress: e.progress,
      timestamp: new Date(Date.parse(createdAt) + e.t_ms).toISOString(),
      message: e.message,
      type,
      payload,
      t_ms: e.t_ms,
      ...((e as any).duration_ms !== undefined
        ? { duration_ms: (e as any).duration_ms }
        : {}),
      synthetic: true,
      original: e,
    });
  });
}
export function sourceAt(
  events: ProgressEvent[],
  cursor: number,
  type: string,
) {
  return events
    .slice(0, cursor)
    .filter((e) => e.original?.type === type)
    .at(-1)?.original as any;
}
