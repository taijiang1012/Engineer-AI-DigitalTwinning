import { z } from "zod";
import {
  fields,
  parameterSchema,
  type ModelComponent,
  type ModelSession,
  type Parameters,
} from "../modeling/engine";
import {
  modelFingerprint,
  reportFreshness,
  reportSchema,
  resolveFinding,
  type AnalysisReport,
} from "../modeling/analysis";

export const evidenceSources = {
  import: "导入文件",
  drawing: "图纸",
  measurement: "测量记录",
  assumption: "暂定假设",
  engineer: "人工核对",
} as const;

const parameterKeys = parameterSchema.keyof();
const evidenceSchema = z.object({
  componentId: z.string().min(1),
  field: parameterKeys,
  source: z.enum(["import", "drawing", "measurement", "assumption", "engineer"]),
  reference: z.string(),
  note: z.string(),
  valueSnapshot: z.string(),
  updatedAt: z.iso.datetime(),
});
const decisionSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["model", "results"]),
  fingerprint: z.string().min(1),
  revision: z.number().int().nonnegative(),
  contextSignature: z.string().optional(),
  reportSignature: z.string().optional(),
  at: z.iso.datetime(),
  note: z.string(),
});
// A model-check item the engineer confirmed, bound to what was checked. It stays valid while
// the fingerprint matches and re-opens once a change that affects that check alters it.
const checkConfirmationSchema = z.object({
  checkId: z.string().min(1),
  componentId: z.string().min(1),
  fingerprint: z.string().min(1),
  at: z.iso.datetime(),
  source: z.string().max(500),
});
const stateSchema = z.object({
  schema: z.literal(1),
  projectId: z.string().min(1),
  purpose: z.string(),
  evidence: z.array(evidenceSchema),
  decisions: z.array(decisionSchema),
  reviewAnswers: z.array(z.string().max(500)).optional(),
  checkConfirmations: z.array(checkConfirmationSchema).optional(),
});
export type CheckConfirmation = z.infer<typeof checkConfirmationSchema>;

export type EvidenceRecord = z.infer<typeof evidenceSchema>;
/** A browser user's acknowledgement, not a certified engineering identity. */
export type TaskDecision = z.infer<typeof decisionSchema>;
export type TaskState = z.infer<typeof stateSchema>;
export type CheckItem = {
  id: string;
  title: string;
  detail: string;
  status: "pass" | "warning" | "error";
  componentId?: string;
  field?: keyof Parameters;
};

/** The material check of one part ("材料来源待核对"): its id and the values it covers. */
export const materialCheckId = (componentId: string) => "material:" + componentId;
export function materialFingerprint(c: Pick<ModelComponent, "id" | "kind" | "parameters">): string {
  const { material, elasticModulus, density, poisson } = c.parameters;
  return canonical({ id: c.id, kind: c.kind, material, elasticModulus, density, poisson });
}
/** Confirmations the session's current values still satisfy, by component id. */
export function currentConfirmations(records: CheckConfirmation[] | undefined, components: ModelComponent[]): Map<string, CheckConfirmation> {
  const byId = new Map(components.map((c) => [c.id, c]));
  const valid = new Map<string, CheckConfirmation>();
  for (const record of records ?? []) {
    const c = byId.get(record.componentId);
    if (c && record.checkId === materialCheckId(c.id) && record.fingerprint === materialFingerprint(c)) valid.set(c.id, record);
  }
  return valid;
}
/** Marks parts confirmed when a stored confirmation matches their current values (e.g. a model reset to its import). */
export function applyConfirmations(session: ModelSession, records: CheckConfirmation[] | undefined): ModelSession {
  const valid = currentConfirmations(records, session.components);
  if (!session.components.some((c) => !c.materialConfirmed && valid.has(c.id))) return session;
  return { ...session, components: session.components.map((c) => !c.materialConfirmed && valid.has(c.id) ? { ...c, materialConfirmed: true } : c) };
}
/** Mirrors the session's confirmed material checks into the task record; returns the same state when nothing changed. */
export function syncConfirmations(state: TaskState, session: ModelSession, source = "工程师核对材料及材料参数"): TaskState {
  const before = state.checkConfirmations ?? [];
  const valid = currentConfirmations(before, session.components);
  const at = new Date().toISOString();
  const next = session.components.filter((c) => c.materialConfirmed).map((c) => valid.get(c.id)
    ?? { checkId: materialCheckId(c.id), componentId: c.id, fingerprint: materialFingerprint(c), at, source });
  if (next.length === before.length && next.every((r, i) => r === before[i])) return state;
  return { ...state, checkConfirmations: next };
}

export function taskKey(id: string): string {
  return "smartbridge.task.v1." + id;
}

function initialTaskState(projectId: string): TaskState {
  return {
    schema: 1,
    projectId,
    purpose: "核对构件参数，比较静力响应",
    evidence: [],
    decisions: [],
  };
}

export function readTaskState(id: string): TaskState {
  try {
    const parsed = stateSchema.safeParse(
      JSON.parse(localStorage.getItem(taskKey(id)) || "null"),
    );
    if (parsed.success && parsed.data.projectId === id) return parsed.data;
  } catch {
    // Unavailable or malformed storage must still leave the workbench usable.
  }
  return initialTaskState(id);
}

export function saveTaskState(state: TaskState): void {
  const valid = stateSchema.parse(state);
  // Let validation, quota and storage errors reach the UI; never claim a save.
  localStorage.setItem(taskKey(valid.projectId), JSON.stringify(valid));
}

const fieldLabel = (field: keyof Parameters) =>
  fields.find((item) => item.key === field)?.label || "材料";

/** Checks data we can actually inspect, without inferring structural behaviour. */
export function assessModel(session: ModelSession): CheckItem[] {
  const checks: CheckItem[] = [];
  if (!session.components.length) {
    return [{
      id: "components-empty",
      title: "尚无构件",
      detail: "请导入至少一个构件后再核对模型。",
      status: "error",
    }];
  }
  const seen = new Set<string>();
  const abaqusIds = new Set<string>();
  session.components.forEach((component, index) => {
    const prefix = "component-" + index;
    const componentId = component.id;
    if (!componentId.trim() || seen.has(componentId)) {
      checks.push({
        id: prefix + "-id",
        title: !componentId.trim() ? "构件编号为空" : "构件编号重复",
        detail: !componentId.trim()
          ? "每个构件都需要明确、唯一的编号。"
          : "编号「" + componentId + "」出现多次，无法唯一关联参数和结果。",
        status: "error",
        componentId,
      });
    }
    seen.add(componentId);
    const parsed = parameterSchema.safeParse(component.parameters);
    if (!parsed.success) {
      parsed.error.issues.forEach((issue, issueIndex) => {
        const key = parameterKeys.safeParse(issue.path[0]);
        const field = key.success ? key.data : undefined;
        const definition = fields.find((item) => item.key === field);
        checks.push({
          id: prefix + "-parameter-" + issueIndex,
          title: field ? fieldLabel(field) + "输入无效" : "构件参数不完整",
          detail: definition
            ? definition.label + "应在 " + definition.min + "–" + definition.max + " " + definition.unit + " 之间，并使用有效数值。"
            : field === "material"
              ? "请选择支持的材料标签，并核对材料参数来源。"
              : "请补齐构件尺寸、材料和偏移参数。",
          status: "error",
          componentId,
          ...(field ? { field } : {}),
        });
      });
    }
    if (![component.x, component.y ?? 0, component.z].every(Number.isFinite)) {
      checks.push({
        id: prefix + "-position",
        title: "构件坐标无效",
        detail: "构件坐标需要有效有限数值；此项仅检查数值格式。",
        status: "error",
        componentId,
      });
    }
    if (!Number.isInteger(component.stage) || component.stage < 0 || component.stage > 6) {
      checks.push({
        id: prefix + "-stage",
        title: "构件装配分组无效",
        detail: "请重新导入符合参数模板的构件分组（stage 0–6）。",
        status: "error",
        componentId,
      });
    }
    if (!component.materialConfirmed) {
      checks.push({
        id: prefix + "-material",
        title: "材料来源待核对",
        detail: "请按图纸、测量或材料资料核对材料、弹性模量、密度与泊松比。材料标签本身不能证明这些数值。",
        status: "warning",
        componentId,
        field: "material",
      });
    }
    const abaqusId = componentId.toLowerCase().replaceAll("-", "_");
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,15}$/.test(componentId) || abaqusIds.has(abaqusId)) {
      checks.push({
        id: prefix + "-abaqus-id",
        title: "编号与当前 Abaqus 运行器不兼容",
        detail: "本地运行器支持以英文字母开头的字母、数字、连字符和下划线，最多 16 位。转换为小写并将连字符替换成下划线后，编号必须唯一。",
        status: "warning",
        componentId,
      });
    }
    abaqusIds.add(abaqusId);
  });
  if (!checks.some((check) => check.status === "error")) {
    checks.unshift({
      id: "parameters-valid",
      title: "参数格式与范围检查通过",
      detail: "构件编号唯一，坐标为有限数值，尺寸、材料与偏移输入处于支持范围。此检查不验证结构连接、支承、材料真实性或承载能力。",
      status: "pass",
    });
  }
  const beamCount = session.components.filter((component) =>
    component.kind === "deck" || component.kind === "girder",
  ).length;
  checks.push({
    id: "beam-availability",
    title: beamCount ? "可选择等效梁分析构件" : "没有等效梁分析构件",
    detail: beamCount
      ? "发现 " + beamCount + " 个桥面或主梁构件；是否适用单根矩形等效梁假设仍需人工判断。"
      : "浏览器梁求解仅支持桥面与主梁构件。其他结构可准备本地 Abaqus 模板后分析。",
    status: beamCount ? "pass" : "warning",
  });
  return checks;
}

// Canonical full-report text binds every result, target, case and provenance
// field exactly. This is an equality marker, not an authenticity signature.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).filter((key) => record[key] !== undefined)
      .sort().map((key) => JSON.stringify(key) + ":" + canonical(record[key])).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

function contextSignature(state: TaskState): string {
  return canonical({
    purpose: state.purpose,
    reviewAnswers: state.reviewAnswers,
    // Evidence list order is presentation state, not an engineering change.
    evidence: state.evidence.map((record) => canonical(record)).sort(),
  });
}

export function usableResults(session: ModelSession, report?: AnalysisReport): boolean {
  if (!report || !reportSchema.safeParse(report).success) return false;
  return session.status === "completed"
    && report.status === "completed"
    && !!report.analysis
    && report.analysis.source !== "demonstration"
    && report.analysis.findings.some((finding) => finding.actual !== null && resolveFinding(finding, session).component)
    && reportFreshness(report, session).state === "current";
}

export function isDecisionCurrent(
  state: TaskState,
  session: ModelSession,
  kind: TaskDecision["kind"],
  report?: AnalysisReport,
): boolean {
  if (session.status !== "completed" || state.projectId !== session.bridgeId || assessModel(session).some((item) => item.status === "error")) return false;
  const decision = [...state.decisions].reverse().find((item) => item.kind === kind);
  if (!decision || decision.revision !== session.revision || decision.fingerprint !== modelFingerprint(session)
    || decision.contextSignature !== contextSignature(state)) return false;
  return kind === "model" || (usableResults(session, report) && decision.reportSignature === canonical(report));
}

export function addDecision(
  state: TaskState,
  session: ModelSession,
  kind: TaskDecision["kind"],
  note: string,
  report?: AnalysisReport,
): TaskState {
  const valid = stateSchema.parse(state);
  if (valid.projectId !== session.bridgeId) throw new Error("此任务与当前模型不对应。");
  if (session.status !== "completed") throw new Error("请先完成模型参数检查与装配，再记录确认。");
  if (assessModel(session).some((item) => item.status === "error")) throw new Error("请先修复模型检查中的错误，再记录确认。");
  if (!note.trim()) throw new Error("请填写核对或查阅意见。");
  if (kind === "results" && !isDecisionCurrent(valid, session, "model")) throw new Error("请先核对当前模型。");
  if (kind === "results" && !usableResults(session, report)) throw new Error("请先完成与当前模型一致的真实分析，并提供有效结果；演示数据不能用于结果确认。");
  const decision: TaskDecision = {
    id: crypto.randomUUID(),
    kind,
    fingerprint: modelFingerprint(session),
    revision: session.revision,
    contextSignature: contextSignature(valid),
    ...(kind === "results" ? { reportSignature: canonical(report) } : {}),
    at: new Date().toISOString(),
    note,
  };
  return { ...valid, decisions: [...valid.decisions, decision] };
}

export function setEvidence(state: TaskState, record: EvidenceRecord): TaskState {
  const valid = stateSchema.parse(state);
  const evidence = evidenceSchema.parse(record);
  return {
    ...valid,
    evidence: [
      ...valid.evidence.filter((item) => item.componentId !== evidence.componentId || item.field !== evidence.field),
      evidence,
    ],
  };
}

export function getEvidence(
  state: TaskState,
  componentId: string,
  field: keyof Parameters,
): EvidenceRecord | undefined {
  return [...state.evidence].reverse().find((item) => item.componentId === componentId && item.field === field);
}
