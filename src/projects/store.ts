import { z } from "zod";
import seed from "../api/seed.json";
import { bridgeSchema, type Bridge } from "../api/schema";
import {
  componentSchema,
  initialSession,
  sessionKey,
  sessionSchema,
  type ModelSession,
} from "../modeling/engine";
import {
  reportFreshness,
  modelFingerprint,
  type AnalysisReport,
} from "../modeling/analysis";
export const projectsKey = "smartbridge.projects.v1";
const projectSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(100),
  bridge: bridgeSchema,
  createdAt: z.string(),
  sourceName: z.string(),
  inputs: z.array(componentSchema).optional(),
  publication: z
    .object({
      longitude: z.number().min(-180).max(180),
      latitude: z.number().min(-90).max(90),
      revision: z.number(),
      fingerprint: z.string(),
      source: z.string(),
    })
    .optional(),
});
export type Project = z.infer<typeof projectSchema>;
export function readProjects(): Project[] {
  try {
    return projectSchema
      .array()
      .parse(JSON.parse(localStorage.getItem(projectsKey) || "[]"));
  } catch {
    return [];
  }
}
export function findProject(id: string) {
  return readProjects().find((p) => p.id === id);
}
export function saveProject(p: Project) {
  const all = readProjects();
  localStorage.setItem(
    projectsKey,
    JSON.stringify([
      ...all.filter((x) => x.id !== p.id),
      projectSchema.parse(p),
    ]),
  );
}
export function createProject(
  raw: unknown,
  name: string,
  sourceName: string,
): Project {
  const obj = z
    .object({
      components: z.array(componentSchema).min(1).max(500),
      structure: z.enum(["arch", "girder", "concrete", "truss"]).optional(),
      length: z.number().positive().max(1000).optional(),
    })
    .parse(raw);
  if (
    new Set(obj.components.map((c) => c.id)).size !== obj.components.length ||
    obj.components.some(
      (c) =>
        !c.id.trim() ||
        !Number.isFinite(c.x) ||
        !Number.isFinite(c.z) ||
        c.stage < 0 ||
        c.stage > 6,
    )
  )
    throw new Error("构件编号必须唯一，阶段必须在 0–6 之间。");
  const id = "PRJ-" + crypto.randomUUID(),
    createdAt = new Date().toISOString();
  const bridge = bridgeSchema.parse({
    ...seed[1],
    id,
    name: name.trim() || "未命名分析项目",
    coordinates: [0, 0],
    model: obj.structure || "concrete",
    type: obj.structure === "arch" ? "用户参数拱桥" : "用户参数模型",
    length:
      obj.length || Math.max(...obj.components.map((c) => c.parameters.length)),
    hasModel: true,
    version: "0",
    location: "未添加地图位置",
    river: "",
    year: null,
    condition: null,
    inspection: null,
    load: "待设置",
    sensor: "未连接",
    alerts: 0,
    lod: null,
    workflowIds: [],
    parts: {},
    inspectionRecords: [],
    source: {
      coordinates: "未发布到地图",
      engineering: "用户导入的参数；需人工核对",
    },
    updatedAt: createdAt,
  });
  const base = initialSession(bridge);
  const session = sessionSchema.parse({
    ...base,
    components: obj.components,
    selected: obj.components[0].id,
    checkpointConfirmed: !obj.components.some((c) => c.id === "B2"),
  });
  const p = projectSchema.parse({
    id,
    name: bridge.name,
    bridge,
    createdAt,
    sourceName,
    inputs: obj.components,
  });
  // Save the model first: an inventory row is only written after its model is durable.
  localStorage.setItem(sessionKey(id), JSON.stringify(session));
  saveProject(p);
  return p;
}
export function sampleProjectInput() {
  const s = initialSession({ id: "example", length: 30, model: "concrete" });
  return {
    structure: "concrete",
    length: 30,
    components: s.components.map((c) => ({ ...c, materialConfirmed: false })),
  };
}
export function publicationIssue(
  session: ModelSession,
  report: AnalysisReport | null,
) {
  if (session.status !== "completed") return "请先完成模型装配。";
  if (
    !report ||
    report.status !== "completed" ||
    !report.analysis?.findings.length
  )
    return "请先完成分析并生成或导入有结果的报告。";
  if (report.analysis.source === "demonstration")
    return "交互示例不能作为分析完成的依据。";
  if (reportFreshness(report, session).state !== "current")
    return "模型已改变，请重新分析后再添加地图。";
  return "";
}
export function publishProject(
  bridge: Bridge,
  session: ModelSession,
  report: AnalysisReport,
  longitude: number,
  latitude: number,
) {
  const issue = publicationIssue(session, report);
  if (issue) throw new Error(issue);
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    Math.abs(longitude) > 180 ||
    Math.abs(latitude) > 90
  )
    throw new Error("请输入有效的经纬度。");
  const existing = findProject(bridge.id);
  const p = projectSchema.parse({
    ...(existing || {
      id: bridge.id,
      name: bridge.name,
      bridge,
      createdAt: new Date().toISOString(),
      sourceName: "已有桥梁模型",
    }),
    publication: {
      longitude,
      latitude,
      revision: session.revision,
      fingerprint: report.modelFingerprint,
      source: report.analysis!.source,
    },
  });
  saveProject(p);
  return p;
}
export function publishedBridges(): Bridge[] {
  return readProjects()
    .filter((p) => p.publication)
    .flatMap((p) => {
      try {
        const s = sessionSchema.parse(
          JSON.parse(localStorage.getItem(sessionKey(p.id)) || "null"),
        );
        if (
          s.status !== "completed" ||
          s.revision !== p.publication!.revision ||
          modelFingerprint(s) !== p.publication!.fingerprint
        )
          return [];
        return [
          {
            ...p.bridge,
            coordinates: [
              p.publication!.longitude,
              p.publication!.latitude,
            ] as [number, number],
            version: String(s.revision),
            location: "用户添加 · 本机地图",
            source: {
              coordinates: "用户填写的位置",
              engineering:
                p.publication!.source === "browser-beam-fe"
                  ? "已完成矩形等效梁分析；非整桥验证"
                  : "用户导入分析报告",
            },
          },
        ];
      } catch {
        return [];
      }
    });
}
