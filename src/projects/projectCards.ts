import type { FemImport, FemTaskLink, Project } from "./store";
import type { FemSheetData, FemTask } from "../setup/connector";
import type { FemProgressSnapshot } from "./FemProgress";
import { bridgeMetadata, type BridgeType } from "./bridgeMetadata";

/** Tasks of the start page's own flow (task "sb-" + project id "fem-<12 hex>"). */
export const femFlowTaskPattern = /^sb-fem-[0-9a-f]{12}$/;
export const femProjectIdPattern = /^fem-[0-9a-f]{12}$/;

export const FEM_STEP_ORDER = [
  "inputs",
  "read",
  "sheet",
  "check",
  "build",
  "solve",
  "verify",
  "review",
] as const;

export const FEM_STEP_LABELS: Record<(typeof FEM_STEP_ORDER)[number], readonly [string, string]> = {
  inputs: ["接收资料", "Receive source files"],
  read: ["阅读图纸和说明", "Read drawings and description"],
  sheet: ["整理构件与材料", "Compile components and materials"],
  check: ["核查缺项与建模依据", "Check completeness and evidence"],
  build: ["生成和组装有限元模型", "Build FE model"],
  solve: ["运行 Abaqus", "Run Abaqus"],
  verify: ["对照资料检查模型", "Verify model"],
  review: ["工程师审核", "Engineer review"],
};

/** The solve step on a computer without Abaqus: input files are prepared, nothing is solved. */
export const SOLVE_WITHOUT_ABAQUS: readonly [string, string] =
  ["准备求解文件（本机无 Abaqus，不会求解）", "Prepare solve files (no Abaqus here, nothing is solved)"];

export type LiveTaskData = {
  snapshot?: FemProgressSnapshot;
  offline?: boolean;
  sheet?: FemSheetData;
  fingerprint?: string;
};

export type WorkbenchProgress = {
  count: number;
  updatedAt?: string;
};

const stagePriority = { waiting_answers: 0, model_ready: 1, reading: 2, imported: 3 };
export type ProjectCardStage = keyof typeof stagePriority;

export type ProjectCard = {
  /** Stable merge key: "task:<fem-id>" for plugin-linked cards, "project:<id>" otherwise. */
  key: string;
  /** Short project id of the plugin reading task (e.g. "fem-73315393a67f"). */
  taskProjectId?: string;
  /** Full connector task name (e.g. "sb-fem-73315393a67f"). */
  taskName?: string;
  title: string;
  shortId?: string;
  bridgeType?: BridgeType;
  componentCount?: number;
  goal: "model" | "calibrate";
  createdAt: string;
  updatedAt: string;
  /** Latest imported workbench project in this group, if any. */
  currentProject?: Project;
  /** Older imported projects collapsed into this same card (newest first). */
  previousProjects: Project[];
  /** All project IDs belonging to this card (for delete / archive). */
  projectIds: string[];
  femTask?: FemTask;
  femImport?: FemImport;
  trackedLink?: FemTaskLink;
  live?: LiveTaskData;
  stage: ProjectCardStage;
  hasNewVersion: boolean;
  waitingQuestionCount: number;
  readingStep?: { number: number; label: readonly [string, string] };
  archived: boolean;
};

function cleanTitle(value?: string | null) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || /^(?:sb-)?fem-[0-9a-f]{12}$/i.test(text)) return;
  if (["结构分析项目", "未命名分析项目", "本机读图模型", "Model read on this computer", "未命名桥梁", "Untitled bridge"].includes(text)) return;
  return text;
}

/** The task link caches the title sent to smartbridge-task.json. Older imports
 * keep the drawing list in their source name ("Ziluo fem <run> · a.pdf, b.pdf"). */
export function resolveCardTitle(
  { femTask, trackedLink, currentProject, live }: Pick<ProjectCard, "femTask" | "trackedLink" | "currentProject" | "live">,
  sheet = live?.sheet,
) {
  const title = cleanTitle(femTask?.title) ?? cleanTitle(currentProject?.name) ??
    cleanTitle(currentProject?.bridge.name) ?? cleanTitle(trackedLink?.name) ?? cleanTitle(sheet?.build?.title);
  if (title) return title;

  const files = [
    trackedLink?.pdfName,
    ...(sheet?.drawings ?? []),
    ...(live?.snapshot?.steps?.find(step => step.id === "inputs")?.files ?? []),
    ...(currentProject?.sourceName.replace(/^Ziluo fem .*? · /, "").split(", ") ?? []),
  ];
  for (const file of files) {
    if (typeof file !== "string" || !/\.pdf$/i.test(file.trim())) continue;
    const base = file.trim().split(/[/\\]/).pop()!.slice(0, -4);
    const name = cleanTitle(base)?.replace(/[_\s-]+/g, " ").trim();
    if (name) return name;
  }
}

function cardStatus(project: Project | undefined, task: FemTask | undefined, live: LiveTaskData | undefined, imported: FemImport | undefined) {
  const snapshot = live?.snapshot;
  const busy = snapshot?.busy || snapshot?.host?.busy;
  const hasQuestions = (snapshot?.questions?.length ?? 0) > 0;
  // A run in state "waiting"/atReview with zero questions is NOT waiting for answers (e.g. waiting for Abaqus).
  const waiting = snapshot ? snapshot.atReview && !busy && hasQuestions : task?.atReview;
  // Neither an initial import nor an update should offer an unfinished draft.
  const running = busy || snapshot?.steps?.some(step => step.running);
  const hasSheet = live?.sheet ? Boolean(live.sheet.sheet) : task?.sheet;
  let stage: ProjectCardStage;
  if (waiting) stage = "waiting_answers";
  else if (project) stage = "imported";
  else if (hasSheet && !running) stage = "model_ready";
  else stage = "reading";
  return {
    stage,
    hasNewVersion: Boolean(stage === "imported" && !running && imported && live?.fingerprint && live.fingerprint !== imported.fingerprint),
    waitingQuestionCount: snapshot?.questions?.length ?? live?.sheet?.openQuestions?.length ?? 0,
    readingStep: deriveReadingStep(snapshot, task),
  };
}

function timeMs(value: string | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

/** Follows `origin` links (with cycle protection) to find the root project id. */
function resolveOriginRoot(project: Project, byId: Map<string, Project>): string {
  let cursor = project;
  const seen = new Set<string>([cursor.id]);
  while (cursor.origin) {
    if (seen.has(cursor.origin)) break;
    seen.add(cursor.origin);
    const parent = byId.get(cursor.origin);
    if (!parent) return cursor.origin;
    cursor = parent;
  }
  return cursor.id;
}

export function deriveReadingStep(
  snapshot: FemProgressSnapshot | undefined,
  femTask: FemTask | undefined,
): { number: number; label: readonly [string, string] } | undefined {
  if (snapshot?.steps?.length) {
    const active =
      snapshot.steps.find((s) => s.running) ??
      snapshot.steps.find((s) => s.status === "ask") ??
      snapshot.steps.find((s) => s.status === "todo");
    if (active) {
      const idx = FEM_STEP_ORDER.indexOf(active.id);
      return {
        number: idx >= 0 ? idx + 1 : 1,
        label: FEM_STEP_LABELS[active.id],
      };
    }
  }
  if (typeof femTask?.stage === "number" && femTask.stage >= 1) {
    const idx = Math.min(Math.max(femTask.stage - 1, 0), FEM_STEP_ORDER.length - 1);
    const stepId = FEM_STEP_ORDER[idx];
    return { number: idx + 1, label: FEM_STEP_LABELS[stepId] };
  }
  return undefined;
}

export function mergeProjectCards(input: {
  projects: Project[];
  femTasks: FemTask[];
  femImports: Record<string, FemImport>;
  trackedTasks: FemTaskLink[];
  paired: boolean;
  liveByTask?: Record<string, LiveTaskData>;
  workbenchOf?: (project: Project) => WorkbenchProgress | null;
}): { inProgress: ProjectCard[]; completed: ProjectCard[] } {
  const {
    projects,
    femTasks,
    femImports,
    trackedTasks,
    paired,
    liveByTask = {},
    workbenchOf = () => null,
  } = input;

  const projectById = new Map(projects.map((p) => [p.id, p]));
  const flowFemTasks = femTasks.filter((t) => femFlowTaskPattern.test(t.name));
  const femTaskByProjectId = new Map(flowFemTasks.map((t) => [t.name.slice(3), t]));
  const trackedByProjectId = new Map(trackedTasks.map((t) => [t.projectId, t]));

  // Reverse index: projectId -> taskProjectId from femImports
  const importTaskByProjectId = new Map<string, string>();
  for (const [taskProjectId, rec] of Object.entries(femImports)) {
    if (projectById.has(rec.projectId)) importTaskByProjectId.set(rec.projectId, taskProjectId);
  }

  const knownTaskIds = new Set<string>([
    ...femTaskByProjectId.keys(),
    ...trackedByProjectId.keys(),
    ...Object.keys(femImports),
  ]);

  const taskIdOfProject = (p: Project): string | undefined => {
    const direct = importTaskByProjectId.get(p.id);
    if (direct) return direct;
    const root = resolveOriginRoot(p, projectById);
    if (knownTaskIds.has(root) || femProjectIdPattern.test(root)) return root;
    if (p.origin && (knownTaskIds.has(p.origin) || femProjectIdPattern.test(p.origin))) return p.origin;
    if (knownTaskIds.has(p.id) || femProjectIdPattern.test(p.id)) return p.id;
    return undefined;
  };

  // Group projects by merge key
  type Bucket = {
    key: string;
    taskProjectId?: string;
    projects: Project[];
  };
  const buckets = new Map<string, Bucket>();
  const ensureBucket = (key: string, taskProjectId?: string) => {
    let b = buckets.get(key);
    if (!b) {
      b = { key, taskProjectId, projects: [] };
      buckets.set(key, b);
    }
    return b;
  };

  for (const p of projects) {
    const taskId = taskIdOfProject(p);
    if (taskId) {
      ensureBucket("task:" + taskId, taskId).projects.push(p);
    } else {
      ensureBucket("project:" + p.id).projects.push(p);
    }
  }

  // Ensure tracked local fem tasks (created on start, before any sheet exists) have a card immediately.
  for (const link of trackedTasks) {
    ensureBucket("task:" + link.projectId, link.projectId);
  }

  // Ensure paired connector tasks (including tasks started in another browser) have a card.
  if (paired) {
    for (const task of flowFemTasks) {
      const taskProjectId = task.name.slice(3);
      ensureBucket("task:" + taskProjectId, taskProjectId);
    }
  }

  const cards: ProjectCard[] = [];
  for (const bucket of buckets.values()) {
    const sorted = [...bucket.projects].sort((a, b) => timeMs(b.createdAt) - timeMs(a.createdAt));
    const currentProject = sorted[0];
    const previousProjects = sorted.slice(1);
    const taskProjectId = bucket.taskProjectId;
    const femTask = taskProjectId && paired ? femTaskByProjectId.get(taskProjectId) : undefined;
    const trackedLink = taskProjectId ? trackedByProjectId.get(taskProjectId) : undefined;
    const taskName = taskProjectId ? (femTask?.name ?? trackedLink?.task ?? "sb-" + taskProjectId) : undefined;
    const rawImport = taskProjectId ? femImports[taskProjectId] : undefined;
    const femImport = rawImport && projectById.has(rawImport.projectId) ? rawImport : undefined;
    const live = taskName && paired ? liveByTask[taskName] : undefined;
    const workbench = currentProject ? workbenchOf(currentProject) : null;

    const title = resolveCardTitle({ femTask, trackedLink, currentProject, live });
    const metadata = bridgeMetadata(currentProject, live?.sheet);

    const goal: "model" | "calibrate" =
      currentProject?.goal ??
      (trackedLink?.goal === "calibrate" || femTask?.goal === "calibrate" ? "calibrate" : "model");

    const createdAt =
      sorted.at(-1)?.createdAt ||
      trackedLink?.started ||
      femTask?.created ||
      "";
    const updatedAt = [
      currentProject?.createdAt,
      currentProject?.bridge.updatedAt,
      workbench?.updatedAt,
      femImport?.importedAt,
      trackedLink?.started,
      femTask?.created,
    ]
      .filter((v): v is string => Boolean(v))
      .sort((a, b) => timeMs(b) - timeMs(a))[0] || createdAt;

    const archived = currentProject
      ? Boolean(currentProject.archived)
      : Boolean(trackedLink?.archived);

    cards.push({
      key: bucket.key,
      taskProjectId,
      taskName,
      title: title ?? "未命名桥梁",
      shortId: title ? undefined : (taskProjectId ?? currentProject.id).slice(-6),
      bridgeType: metadata.bridgeType,
      componentCount: workbench?.count ?? metadata.componentCount,
      goal,
      createdAt,
      updatedAt,
      currentProject,
      previousProjects,
      projectIds: sorted.map((p) => p.id),
      femTask,
      femImport,
      trackedLink,
      live,
      ...cardStatus(currentProject, femTask, live, femImport),
      archived,
    });
  }

  const latestFirst = (a: ProjectCard, b: ProjectCard) => timeMs(b.updatedAt) - timeMs(a.updatedAt);
  return {
    inProgress: cards.filter(c => !c.archived).sort((a, b) =>
      stagePriority[a.stage] - stagePriority[b.stage] || latestFirst(a, b)),
    completed: cards.filter(c => c.archived).sort(latestFirst),
  };
}
