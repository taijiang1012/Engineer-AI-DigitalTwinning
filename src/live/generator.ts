import { suppliedEvents } from "./synthetic";
import type { Bridge } from "../api/schema";
import { initialSession } from "../modeling/engine";
import { eventSchema, type ProgressEvent } from "./protocol";
export function generateEvents(
  jobId: string,
  bridge: Pick<Bridge, "id" | "length" | "model">,
  createdAt: string,
  fail = false,
): ProgressEvent[] {
  if (bridge.id === "SB-0002" && !fail) return suppliedEvents(jobId, createdAt);
  const raw: any[] = [];
  const add = (
    step: string,
    type: string,
    message: string,
    payload?: unknown,
  ) => raw.push({ step, type, message, payload });
  add("geometry", "job.status", "模拟任务已启动", { status: "running" });
  const parts = initialSession(bridge).components;
  for (const c of parts) {
    const p = c.parameters,
      x = c.x * 0.2,
      z = c.z * 0.2;
    if (c.kind === "arch" || c.kind === "truss") {
      for (let i = 0; i < 10; i++) {
        const ax = (i / 10 - 0.5) * p.length * 0.2,
          bx = ((i + 1) / 10 - 0.5) * p.length * 0.2,
          ay =
            c.kind === "arch"
              ? 0.2 + p.height * 0.2 * (1 - (i / 5 - 1) ** 2)
              : 4 + (i % 2) * 1.8,
          by =
            c.kind === "arch"
              ? 0.2 + p.height * 0.2 * (1 - ((i + 1) / 5 - 1) ** 2)
              : 4 + ((i + 1) % 2) * 1.8;
        add("geometry", "geometry.part", `${c.name} · 分段 ${i + 1}/10`, {
          id: c.id + "-" + i,
          partId: c.id,
          kind: "beam",
          position: [x, 0, z],
          size: [0.16, 0.16, 0.16],
          a: [ax, ay, 0],
          b: [bx, by, 0],
          color: "#a5b8c8",
        });
      }
    } else {
      const y =
        c.kind === "deck"
          ? 4.2
          : c.kind === "bearing"
            ? 3.85
            : c.kind === "girder"
              ? 3.7
              : p.height * 0.1;
      add("geometry", "geometry.part", `添加 ${c.name}`, {
        id: c.id,
        partId: c.id,
        kind: "box",
        position: [x, y, z],
        size: [p.length * 0.2, p.height * 0.2, p.width * 0.2],
        color: c.kind === "bearing" ? "#4d7694" : "#b0bfcc",
      });
    }
  }
  const d = parts.find((c) => c.id === "D2")!;
  add("geometry", "geometry.part", "更新 D2 几何公差（原对象保持）", {
    id: "D2",
    partId: "D2",
    kind: "box",
    position: [0, 4.2, 0],
    size: [d.parameters.length * 0.2, 0.25, 2.4],
    color: "#b0bfcc",
  });
  for (let i = 0; i < 24; i++) {
    const x = -bridge.length * 0.1 + (i * bridge.length * 0.2) / 24,
      dx = (bridge.length * 0.2) / 24,
      pos: number[] = [];
    for (let j = 0; j < 6; j++) {
      let z = -1.2 + j * 0.48;
      pos.push(x, 4.34, z, x + dx, 4.34, z);
      if (j < 5)
        pos.push(
          x,
          4.34,
          z,
          x,
          4.34,
          z + 0.48,
          x + dx,
          4.34,
          z,
          x,
          4.34,
          z + 0.48,
        );
    }
    add("mesh", "mesh.chunk", `网格块 ${i + 1}/24`, {
      id: "mesh-" + i,
      partId: "D" + (Math.floor(i / 8) + 1),
      positions: pos,
    });
  }
  for (let i = 0; i < 4; i++)
    add("boundary", "boundary.condition", `约束 ${i + 1} · XYZ`, {
      id: "bc-" + i,
      position: [
        (i < 2 ? -1 : 1) * bridge.length * 0.1,
        0,
        (i % 2 ? 1 : -1) * 0.9,
      ],
      axes: "XYZ",
    });
  for (let i = 0; i < 5; i++)
    add("loads", "load.applied", `荷载标记 ${i + 1} · 仅示意`, {
      id: "load-" + i,
      position: [(i - 2) * bridge.length * 0.035, 4.5, 0],
      vector: [0, -1, 0],
    });
  for (let i = 1; i <= 16; i++) {
    add(
      "solve",
      "solver.increment",
      `模拟求解增量 ${i}/16 · residual ${(1 / i ** 2).toFixed(4)}`,
      {
        increment: i,
        total: 16,
        displacementMm: Number(((3.2 * i) / 16).toFixed(3)),
        residual: Number((1 / i ** 2).toFixed(6)),
      },
    );
    if (fail && i === 5) {
      add("solve", "job.status", "模拟求解器未收敛；任务已失败", {
        status: "failed",
        reason: "Injected demonstration failure at increment 5",
      });
      break;
    }
  }
  if (!fail) {
    for (let i = 1; i <= 4; i++)
      add("results", "result.frame", `模拟位移结果帧 ${i}/4`, {
        id: "frame-" + i,
        values: { D1: (0.8 * i) / 4, D2: (3.2 * i) / 4, D3: (1.1 * i) / 4 },
        unit: "mm",
        label: "Simulated result — not a finite-element result",
      });
    add("results", "job.status", "模拟任务已完成；事件已归档", {
      status: "done",
    });
  }
  return raw.map((r, i) =>
    eventSchema.parse({
      ...r,
      jobId,
      sequence: i + 1,
      progress: fail
        ? Math.min(0.82, i / (raw.length + 10))
        : i / (raw.length - 1),
      timestamp: new Date(Date.parse(createdAt) + (i + 1) * 250).toISOString(),
    }),
  );
}
