import { z } from "zod";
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
