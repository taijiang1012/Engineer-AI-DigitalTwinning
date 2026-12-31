import { z } from "zod";
import type { ModelComponent } from "./engine";

// Imported dimensions follow the global X/Z bounding box. A transverse
// member's X extent can be a flange width, not the distance between supports.
export function ambiguousGirderSpan(part: ModelComponent): boolean {
  return part.kind === "girder" && (part.parameters.length <= part.parameters.width ||
    (part.memberAxis !== undefined && Math.abs(part.memberAxis[0]) < 1 - 1e-6));
}


export const beamCaseSchema = z.object({
  componentId: z.string().min(1),
  load: z.number().finite().positive().max(10000),
  support: z.enum(["pinned", "cantilever", "fixed"]),
  elements: z.number().int().min(4).max(40),
});
export type BeamCase = z.infer<typeof beamCaseSchema>;
export const beamResultSchema = z
  .object({
    case: beamCaseSchema,
    length: z.number().positive(),
    width: z.number().positive(),
    height: z.number().positive(),
    E: z.number().positive(),
    I: z.number().positive(),
    stations: z.array(z.number().finite()).min(2).max(321),
    displacementMm: z.array(z.number().finite()).min(2).max(321),
    stressMPa: z.number().nonnegative(),
    reactionsKN: z.array(z.number()),
    residual: z.number().nonnegative(),
  })
  .refine(
    (b) =>
      b.stations.length === b.displacementMm.length &&
      b.stations.every((x, i) => (i === 0 ? x === 0 : x > b.stations[i - 1])) &&
      Math.abs(b.stations.at(-1)! - b.length) < 1e-7,
    { message: "梁曲线坐标与位移必须对应且覆盖全长" },
  );
export type BeamResult = z.infer<typeof beamResultSchema>;

export function caseKey(projectId: string) {
  return "smartbridge.beam-case.v1." + projectId;
}

export function readCase(projectId: string): BeamCase | undefined {
  try {
    const parsed = beamCaseSchema.safeParse(
      JSON.parse(localStorage.getItem(caseKey(projectId)) || "null"),
    );
    if (parsed.success && parsed.data.load >= 0.0001 && [10, 20, 40].includes(parsed.data.elements)) return parsed.data;
  } catch {
    // Invalid or inaccessible storage starts with the visible default case.
  }
  return undefined;
}

export function sameCase(left: BeamCase, right: BeamCase) {
  return left.componentId === right.componentId && left.load === right.load &&
    left.support === right.support && left.elements === right.elements;
}
