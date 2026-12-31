import { z } from "zod";
export const statusSchema = z.enum([
  "normal",
  "inspection",
  "review",
  "unmodeled",
]);
export const filterSchema = z.enum([
  "all",
  "normal",
  "inspection",
  "review",
  "unmodeled",
  "ready",
  "workflows",
]);
export const bridgeSchema = z.object({
  id: z.string(),
  name: z.string(),
  coordinates: z.tuple([
    z.number().min(-180).max(180),
    z.number().min(-90).max(90),
  ]),
  status: statusSchema,
  hasModel: z.boolean(),
  model: z.enum(["arch", "girder", "concrete", "truss", "suspension"]),
  type: z.string(),
  length: z.number().positive(),
  year: z.number().int().nullable(),
  condition: z.number().min(0).max(9).nullable(),
  inspection: z.string().nullable(),
  load: z.string(),
  sensor: z.string(),
  alerts: z.number().int().nonnegative(),
  version: z.string().nullable(),
  location: z.string(),
  river: z.string(),
  lod: z.number().nullable(),
  workflowIds: z.array(z.string()),
  updatedAt: z.string(),
  source: z.object({
    coordinates: z.string(),
    engineering: z.string(),
    osmWayId: z.number().optional(),
    retrieved: z.string().optional(),
    structure: z.string().optional(),
  }),
  parts: z.record(
    z.string(),
    z.object({ material: z.string(), thickness: z.number() }),
  ),
  inspectionRecords: z.array(
    z.object({
      date: z.string(),
      title: z.string(),
      result: z.string(),
      demo: z.boolean(),
    }),
  ),
});
export const summarySchema = z.object({
  bridges: z.number(),
  modelsReady: z.number(),
  awaitingReview: z.number(),
  aiWorkflowsRunning: z.number(),
  oldestWaitingDays: z.number(),
  updatedAt: z.string(),
});
export const bridgeListSchema = z.object({
  items: z.array(bridgeSchema),
  total: z.number(),
  summary: summarySchema,
  dataMode: z.enum(["mock", "live"]),
});
export const twinSchema = z.object({
  bridgeId: z.string(),
  url: z.string(),
  format: z.literal("glTF"),
  version: z.string(),
  lod: z.number(),
  structureType: z.string(),
  geometrySource: z.enum(["illustrative", "surveyed"]),
  analysisResultAvailable: z.boolean(),
});
export const decisionSchema = z
  .object({
    decision: z.enum(["approve", "reject", "request_changes"]),
    comment: z.string().trim().max(2000).default(""),
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.decision !== "approve" && !v.comment)
      ctx.addIssue({
        code: "custom",
        path: ["comment"],
        message: "Explain the rejection or requested changes.",
      });
  });
export const reviewRecordSchema = z.object({
  decision: z.enum(["approve", "reject", "request_changes"]),
  comment: z.string(),
  user: z.string(),
  timestamp: z.string(),
  revision: z.number(),
});
export const findingSchema = z.object({
  id: z.string(),
  bridgeId: z.string(),
  title: z.string(),
  confidence: z.number().min(0).max(100),
  status: z.enum([
    "pending",
    "approved",
    "rejected",
    "changes_requested",
    "completed",
  ]),
  source: z.string(),
  modelUsed: z.string(),
  createdAt: z.string(),
  oldestDays: z.number(),
  disclaimer: z.string(),
  revision: z.number().int().nonnegative(),
  basis: z.string(),
  evidence: z.object({
    label: z.string(),
    region: z.string(),
    observation: z.string(),
    limitation: z.string(),
  }),
  history: z.array(reviewRecordSchema),
});
export const activitySchema = z.object({
  id: z.string(),
  title: z.string(),
  detail: z.string(),
  user: z.string(),
  timestamp: z.string(),
  kind: z.enum(["model", "review", "workflow"]),
  illustrative: z.boolean(),
});
export const filtersSchema = z
  .object({
    q: z.string().max(200).default(""),
    status: filterSchema.default("all"),
    bbox: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.bbox) {
      const n = value.bbox.split(",").map(Number);
      if (
        n.length !== 4 ||
        n.some((v) => !Number.isFinite(v)) ||
        n[0] < -180 ||
        n[2] > 180 ||
        n[1] < -90 ||
        n[3] > 90 ||
        n[0] >= n[2] ||
        n[1] >= n[3]
      )
        ctx.addIssue({
          code: "custom",
          path: ["bbox"],
          message:
            "bbox must be west,south,east,north with increasing valid bounds.",
        });
    }
  });
export type Bridge = z.infer<typeof bridgeSchema>;
export type BridgeFilter = z.infer<typeof filtersSchema>;
export type BridgeStatus = z.infer<typeof statusSchema>;
export type StatusFilter = z.infer<typeof filterSchema>;
export type Summary = z.infer<typeof summarySchema>;
export type Finding = z.infer<typeof findingSchema>;
export type ActivityEvent = z.infer<typeof activitySchema>;
export type Twin = z.infer<typeof twinSchema>;
