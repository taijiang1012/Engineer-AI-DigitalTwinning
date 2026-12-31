import { z } from "zod";
import { intakeSchema, type Intake } from "./intake";
import { currentConfirmations, materialCheckId, materialFingerprint, readTaskState, saveTaskState, taskKey, type CheckConfirmation, type EvidenceRecord } from "../task/workflow";
import seed from "../api/seed.json";
import { bridgeSchema, type Bridge } from "../api/schema";
import {
  componentSchema, validShape,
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
export const femTaskKey = "smartbridge.fem-intake.v1";
export const femTasksKey = "smartbridge.fem-tasks.v1";
export const femDismissedKey = "smartbridge.fem-dismissed.v1";
const projectSchema = z.object({
  id: z.string(),
  goal: z.enum(["model", "calibrate"]).optional(),
  /** For a reimport: the id of the project it was imported again from (the plugin task's project). */
  origin: z.string().optional(),
  /** Whether the user moved this project to the Completed section. */
  archived: z.boolean().optional(),
  name: z.string().min(1).max(100),
  bridge: bridgeSchema,
  createdAt: z.string(),
  sourceName: z.string(),
  inputs: z.array(componentSchema).optional(),
  reviewItems: z.array(z.string().max(1000)).max(1100).optional(),
  intake: intakeSchema.optional(),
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
  reviewItems?: string[],
  intake?: Intake,
  reviewAnswers?: string[],
  options: { id?: string; goal?: Project["goal"]; origin?: string; carry?: { from: string; confirmations: CheckConfirmation[] } } = {},
): Project {
  const obj = z
    .object({
      components: z.array(componentSchema).min(1).max(500),
      structure: z.enum(["arch", "girder", "concrete", "truss", "suspension"]).optional(),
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
  if (obj.components.some(c => c.id.length > 80 || !c.name.trim() || c.name.length > 180))
    throw new Error("构件编号最多 80 个字符，名称应为 1–180 个字符。");
  const invalid = obj.components.find(c => !validShape(c));
  if (invalid) throw new Error(invalid.id + (invalid.path !== undefined && invalid.kind !== "cable"
    ? " 不是主缆，不能带线形 path。"
    : (invalid.kind === "cable" || invalid.kind === "hanger") && invalid.section !== undefined
      ? " 是主缆或吊杆，不能带截面。"
      : " 的截面或线形与构件类型或外包尺寸不符。"));
  // A new project must not inherit a previous user's material sign-off from the file.
  for (const component of obj.components) component.materialConfirmed = false;
  // A reimport of this browser's own project keeps the confirmations whose checked values are unchanged.
  const carried = options.carry ? currentConfirmations(options.carry.confirmations, obj.components) : new Map<string, CheckConfirmation>();
  // A fixed id (built-in examples) replaces that project's earlier model and task state.
  const id = options.id ?? "PRJ-" + crypto.randomUUID(),
    createdAt = new Date().toISOString();
  if (options.id) {
    localStorage.removeItem(sessionKey(id));
    localStorage.removeItem(taskKey(id));
  }
  const bridge = bridgeSchema.parse({
    ...seed[1],
    id,
    name: name.trim() || "未命名分析项目",
    coordinates: [0, 0],
    model: obj.structure || "concrete",
    type: obj.structure === "arch" ? "用户参数拱桥" : obj.structure === "suspension" ? "用户参数悬索桥" : "用户参数模型",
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
  const carriedSource = options.carry ? "沿用 " + options.carry.from + " 中的材料核对（核对的数值未变）" : "";
  const session = sessionSchema.parse({
    ...base,
    history: [
      ...obj.components.filter((c) => carried.has(c.id)).map((c) => ({
        id: crypto.randomUUID(), time: createdAt, title: "材料信息已确认 · " + c.id, detail: carriedSource,
        action: "confirm_material" as const, componentId: c.id, componentName: c.name, actor: "human" as const, actorLabel: "你（此前的核对）",
        source: carriedSource, changes: [], revisionBefore: 0, revisionAfter: 0, materialConfirmedBefore: false, materialConfirmedAfter: true,
      })),
      ...base.history,
    ],
    components: obj.components.map((c) => carried.has(c.id) ? { ...c, materialConfirmed: true } : c),
    selected: obj.components[0].id,
    checkpointConfirmed: !obj.components.some((c) => c.id === "B2"),
  });
  const p = projectSchema.parse({
    id,
    goal: options.goal,
    origin: options.origin,
    name: bridge.name,
    bridge,
    createdAt,
    sourceName,
    inputs: obj.components,
    reviewItems,
    intake,
  });
  // Save the model first: an inventory row is only written after its model is durable.
  try {
    localStorage.setItem(sessionKey(id), JSON.stringify(session));
    if (intake || reviewAnswers?.length || carried.size) {
      const state = readTaskState(id);
      if (reviewAnswers?.length) state.reviewAnswers = reviewAnswers;
      if (carried.size) state.checkConfirmations = [...carried.values()].map((record) => ({ ...record, source: carriedSource.slice(0, 500) }));
      const parts = new Map(intake?.parts.map(part => [part.id, part]));
      for (const c of obj.components) {
        const part = parts.get(c.id);
        if (!part) continue;
        // Capture the input value once. Editing the model leaves this evidence visibly stale.
        for (const field of Object.keys(c.parameters) as EvidenceRecord["field"][]) {
          if (field === "offsetX" || field === "offsetZ") continue;
          const edited = part.edited.includes(field);
          state.evidence.push({
            componentId: c.id, field, source: "import", valueSnapshot: String(c.parameters[field]),
            reference: (part.source || sourceName).slice(0, 500), updatedAt: createdAt,
            note: edited ? "初模核对时人工填写，需另附依据。" : intake?.model ? "AI 核对流程中的导入读数，尚未核验。" : "构件表导入值，尚未核验。",
          });
        }
      }
      saveTaskState(state);
    }
    saveProject(p);
  } catch (error) {
    localStorage.removeItem(sessionKey(id));
    localStorage.removeItem(taskKey(id));
    throw error;
  }
  return p;
}
/** Reading task (its project id, fem-<12 hex>) -> the latest project imported from it and the plugin result it was imported from. */
export const femImportsKey = "smartbridge.fem-imports.v1";
const femImportSchema = z.object({ projectId: z.string(), fingerprint: z.string(), importedAt: z.string() });
export type FemImport = z.infer<typeof femImportSchema>;
export function readFemImports(): Record<string, FemImport> {
  try {
    const all = z.record(z.string(), z.unknown()).parse(JSON.parse(localStorage.getItem(femImportsKey) || "{}"));
    return Object.fromEntries(Object.entries(all).flatMap(([task, value]) => {
      const record = femImportSchema.safeParse(value);
      return record.success ? [[task, record.data]] : [];
    }));
  } catch {
    return {};
  }
}
/** The latest import of a reading task, while that project still exists in this browser. */
export function femImportOf(taskProject: string): FemImport | undefined {
  const record = readFemImports()[taskProject];
  return record && findProject(record.projectId) ? record : undefined;
}
export function saveFemImport(taskProject: string, record: FemImport) {
  try {
    localStorage.setItem(femImportsKey, JSON.stringify({ ...readFemImports(), [taskProject]: femImportSchema.parse(record) }));
  } catch { /* the project itself is saved; the next click imports again */ }
}

const femTaskLinkSchema = z.object({
  projectId: z.string().min(1),
  task: z.string().min(1),
  name: z.string().max(100),
  pdfName: z.string().optional(),
  goal: z.enum(["model", "calibrate"]),
  started: z.string(),
  archived: z.boolean().optional(),
});
export type FemTaskLink = z.infer<typeof femTaskLinkSchema>;
/** Lightweight plugin-task records created the moment the user starts a task, before any sheet exists. */
export function readFemTaskLinks(): FemTaskLink[] {
  const out = new Map<string, FemTaskLink>();
  try {
    const list = JSON.parse(localStorage.getItem(femTasksKey) || "[]");
    if (Array.isArray(list)) {
      for (const item of list) {
        const parsed = femTaskLinkSchema.safeParse(item);
        if (parsed.success) out.set(parsed.data.projectId, parsed.data);
      }
    }
  } catch { /* ignore corrupt store */ }
  // Also include the legacy single active-task pointer if not already tracked.
  try {
    const legacy = JSON.parse(localStorage.getItem(femTaskKey) || "null");
    const parsed = femTaskLinkSchema.safeParse(legacy);
    if (parsed.success && !out.has(parsed.data.projectId)) out.set(parsed.data.projectId, parsed.data);
  } catch { /* ignore */ }
  return [...out.values()];
}
export function saveFemTaskLink(record: FemTaskLink) {
  const valid = femTaskLinkSchema.parse(record);
  const rest = readFemTaskLinks().filter((item) => item.projectId !== valid.projectId);
  try {
    localStorage.setItem(femTasksKey, JSON.stringify([...rest, valid]));
  } catch { /* storage may be full */ }
}
export function removeFemTaskLink(projectId: string) {
  const next = readFemTaskLinks().filter((item) => item.projectId !== projectId);
  try {
    localStorage.setItem(femTasksKey, JSON.stringify(next));
  } catch { /* ignore */ }
  try {
    const current = JSON.parse(localStorage.getItem(femTaskKey) || "null");
    if (current?.projectId === projectId) localStorage.removeItem(femTaskKey);
  } catch { /* ignore */ }
}
export function setProjectGroupArchived(projectIds: string[], taskProjectId: string | undefined, archived: boolean) {
  if (projectIds.length) {
    const idSet = new Set(projectIds);
    const next = readProjects().map((p) => idSet.has(p.id) ? { ...p, archived: archived || undefined } : p);
    localStorage.setItem(projectsKey, JSON.stringify(next));
  }
  if (taskProjectId) {
    const link = readFemTaskLinks().find((t) => t.projectId === taskProjectId);
    if (link) saveFemTaskLink({ ...link, archived: archived || undefined });
  }
}
export function readDismissedFemTasks(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(femDismissedKey) || "[]");
    return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}
export function dismissFemTask(taskProjectId: string) {
  const next = readDismissedFemTasks();
  next.add(taskProjectId);
  try { localStorage.setItem(femDismissedKey, JSON.stringify([...next])); } catch { /* ignore */ }
}
export function undismissFemTask(taskProjectId: string) {
  const next = readDismissedFemTasks();
  if (!next.delete(taskProjectId)) return;
  try { localStorage.setItem(femDismissedKey, JSON.stringify([...next])); } catch { /* ignore */ }
}
export function deleteProjectGroup(projectIds: string[], taskProjectId?: string) {
  if (projectIds.length) {
    const idSet = new Set(projectIds);
    const remaining = readProjects().filter((p) => !idSet.has(p.id));
    localStorage.setItem(projectsKey, JSON.stringify(remaining));
    for (const id of idSet) {
      localStorage.removeItem(sessionKey(id));
      localStorage.removeItem(taskKey(id));
    }
  }
  if (taskProjectId) {
    const imports = readFemImports();
    if (imports[taskProjectId]) {
      delete imports[taskProjectId];
      try { localStorage.setItem(femImportsKey, JSON.stringify(imports)); } catch { /* ignore */ }
    }
    removeFemTaskLink(taskProjectId);
    dismissFemTask(taskProjectId);
  }
}
/** The material checks a project currently has confirmed: from its saved model, else from its task record. */
export function projectConfirmations(id: string): CheckConfirmation[] {
  const recorded = readTaskState(id).checkConfirmations ?? [];
  try {
    const session = sessionSchema.parse(JSON.parse(localStorage.getItem(sessionKey(id)) || "null"));
    const valid = currentConfirmations(recorded, session.components);
    return session.components.filter((c) => c.materialConfirmed).map((c) => valid.get(c.id)
      ?? { checkId: materialCheckId(c.id), componentId: c.id, fingerprint: materialFingerprint(c), at: new Date().toISOString(), source: "工程师核对材料及材料参数" });
  } catch {
    return recorded;
  }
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
    !report.analysis?.findings.some(f => f.actual !== null)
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
