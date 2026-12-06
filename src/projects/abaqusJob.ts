import { z } from "zod";
import { simulationSchema } from "./modalCalibration";

export const stage = z.enum(["queued", "model", "material", "mesh", "constraints", "solve", "extract", "save", "complete"]);
export const jobSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  status: z.enum(["running", "completed", "failed"]),
  stage,
  events: z.array(stage),
  error: z.string().optional(),
  result: z.object({
    folder: z.string(),
    inputDeck: z.string().optional(),
    frequencies: z.array(z.number().positive()).optional(),
    caeWarning: z.boolean().optional(),
    artifacts: z.array(z.enum(["inp", "cae"])).optional(),
    decision: z.object({ pilot: z.object({ modulusSource: z.enum(["drawing", "description"]),
      youngModulusPsi: z.number().positive(),
    }).optional() }).passthrough().optional(),
  }).passthrough().optional(),
});
export const pilotSourcesSchema = z.object({
  drawing: z.string().regex(/^[a-f0-9]{64}$/),
  description: z.string().regex(/^[a-f0-9]{64}$/),
});
export const bridgeSchema = z.object({
  name: z.string(),
  materials: z.record(z.string(), z.number().positive()),
  sensorNames: z.array(z.string()),
  mappingNote: z.string(),
});
export type BridgeModel = z.infer<typeof bridgeSchema>;
export type AbaqusJob = z.infer<typeof jobSchema>;

export function readSimulation(job: AbaqusJob | undefined) {
  const parsed = simulationSchema.safeParse(job?.result);
  return parsed.success ? parsed.data : undefined;
}
