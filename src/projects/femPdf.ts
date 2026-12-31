import { ConnectorError, fem, storedKey } from "../setup/connector";
import { readFemImports, readFemTaskLinks, readProjects, type Project } from "./store";

export const FEM_TASK_ID_RE = /^sb-fem-[0-9a-f]{12}$/;
export const FEM_PROJECT_ID_RE = /^fem-[0-9a-f]{12}$/;

/** Matches drawing page references such as p10, P13, p. 5, 图纸 p31, sheet 5, page 12, 第10页. */
export const PAGE_REF_RE = /(图纸\s*[pP]\.?\s*(\d+)|[Ss]heet\s+(\d+)|[Pp]age\s+(\d+)|第\s*(\d+)\s*页|(?<![A-Za-z0-9])[pP]\.?\s*(\d+)(?![A-Za-z0-9]))/g;

export function extractPageNumber(match: RegExpExecArray): string {
  return match[2] || match[3] || match[4] || match[5] || match[6] || "";
}

export type OpenFemPdfFailure = "unpaired" | "offline" | "not_found" | "error";

export type OpenFemPdfResult =
  | { ok: true; file: string; url: string; page: number }
  | { ok: false; reason: OpenFemPdfFailure };

const blobCache = new Map<string, string>();
const inFlight = new Map<string, Promise<string>>();
const fileListCache = new Map<string, string[]>();
let unloadBound = false;

function bindUnloadRevoke() {
  if (unloadBound || typeof window === "undefined") return;
  unloadBound = true;
  const revokeAll = () => {
    for (const url of blobCache.values()) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
    blobCache.clear();
    inFlight.clear();
    fileListCache.clear();
  };
  window.addEventListener("pagehide", revokeAll);
  window.addEventListener("beforeunload", revokeAll);
}

/** Pick the best matching PDF from a task's input file list using optional question/source text as a hint. */
export function pickPdfFile(files: string[], hint?: string): string | undefined {
  const pdfs = files.filter((f) => /\.pdf$/i.test(f));
  if (!pdfs.length) return undefined;
  if (pdfs.length === 1 || !hint?.trim()) return pdfs[0];

  const lowerHint = hint.toLowerCase();
  const normHint = lowerHint.replace(/[\s_\-.,()（）]+/g, " ");

  // 1. Exact filename mention
  const exact = pdfs.find((f) => lowerHint.includes(f.toLowerCase()));
  if (exact) return exact;

  // 2. Filename stem mention (without .pdf)
  const stems = pdfs.map((file) => {
    const stem = file.replace(/\.pdf$/i, "");
    const normStem = stem.toLowerCase().replace(/[\s_\-.,()（）]+/g, " ").trim();
    const tokens = normStem.split(" ").filter((t) => t.length >= 2);
    return { file, stem: stem.toLowerCase(), normStem, tokens };
  });

  const stemMatch = stems.find((s) => s.stem.length >= 3 && lowerHint.includes(s.stem))
    ?? stems.find((s) => s.normStem.length >= 3 && normHint.includes(s.normStem));
  if (stemMatch) return stemMatch.file;

  // 3. Token overlap score (drawing codes / sheet names / distinctive words)
  let best: { file: string; score: number } | undefined;
  for (const s of stems) {
    let score = 0;
    for (const token of s.tokens) {
      if (token.length >= 2 && normHint.includes(token)) {
        score += token.length;
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { file: s.file, score };
    }
  }
  return best?.file ?? pdfs[0];
}

async function listTaskFiles(taskName: string, key: string): Promise<string[]> {
  const cached = fileListCache.get(taskName);
  if (cached?.length) return cached;
  const reply = await fem.files(key, taskName);
  const files = Array.isArray(reply.files) ? reply.files.filter((f): f is string => typeof f === "string") : [];
  if (files.length) fileListCache.set(taskName, files);
  return files;
}

export async function getFemPdfBlobUrl(taskName: string, fileName: string, key: string): Promise<string> {
  bindUnloadRevoke();
  const cacheKey = `${taskName}\0${fileName}`;
  const cached = blobCache.get(cacheKey);
  if (cached) return cached;
  const pending = inFlight.get(cacheKey);
  if (pending) return pending;

  const task = fem.fileBlob(key, taskName, fileName).then((blob) => {
    const typed = blob.type === "application/pdf" ? blob : new Blob([blob], { type: "application/pdf" });
    const url = URL.createObjectURL(typed);
    blobCache.set(cacheKey, url);
    return url;
  }).finally(() => {
    inFlight.delete(cacheKey);
  });

  inFlight.set(cacheKey, task);
  return task;
}

function classifyError(cause: unknown): OpenFemPdfFailure {
  if (cause instanceof ConnectorError) {
    if (cause.status === 401 || cause.status === 403) return "unpaired";
    if (cause.status === 404) return "not_found";
    return "error";
  }
  return "offline";
}

export async function openFemPdfPage(options: {
  taskName?: string;
  page: number;
  hint?: string;
  key?: string;
  knownFiles?: string[];
}): Promise<OpenFemPdfResult> {
  const { taskName, page, hint, key, knownFiles } = options;
  if (!taskName || !FEM_TASK_ID_RE.test(taskName)) {
    return { ok: false, reason: "not_found" };
  }
  const activeKey = key || storedKey();
  if (!activeKey) {
    return { ok: false, reason: "unpaired" };
  }
  try {
    const hasKnownPdf = Boolean(knownFiles?.some((f) => /\.pdf$/i.test(f)));
    const files = hasKnownPdf ? knownFiles! : await listTaskFiles(taskName, activeKey);
    const file = pickPdfFile(files, hint);
    if (!file) {
      return { ok: false, reason: "not_found" };
    }
    const blobUrl = await getFemPdfBlobUrl(taskName, file, activeKey);
    const targetUrl = `${blobUrl}#page=${page}`;
    window.open(targetUrl, "_blank", "noopener,noreferrer");
    return { ok: true, file, url: targetUrl, page };
  } catch (cause) {
    return { ok: false, reason: classifyError(cause) };
  }
}

export function femPdfErrorText(reason: OpenFemPdfFailure, en: boolean): string {
  switch (reason) {
    case "unpaired":
      return en ? "Pair the local connector to open drawings." : "请先配对本机助手后再打开图纸。";
    case "offline":
      return en ? "Local connector is unavailable." : "本机助手未连接，暂无法打开图纸。";
    case "not_found":
      return en ? "Uploaded PDF was not found for this task." : "未找到该任务的 PDF 图纸文件。";
    default:
      return en ? "Could not open the PDF drawing." : "无法打开 PDF 图纸。";
  }
}

/** Resolve the connector task ID (sb-fem-<12hex>) for a workbench project ID, if it came from a fem task. */
export function resolveProjectTaskNameById(projectId?: string | null): string | undefined {
  if (!projectId) return undefined;
  if (FEM_TASK_ID_RE.test(projectId)) return projectId;
  if (FEM_PROJECT_ID_RE.test(projectId)) return "sb-" + projectId;

  const imports = readFemImports();
  const links = readFemTaskLinks();
  const projects = readProjects();
  const byId = new Map<string, Project>(projects.map((p) => [p.id, p]));
  const linkByProject = new Map(links.map((l) => [l.projectId, l]));

  const importTaskByProject = new Map<string, string>();
  for (const [taskProjectId, rec] of Object.entries(imports)) {
    importTaskByProject.set(rec.projectId, taskProjectId);
  }

  let cursorId: string | undefined = projectId;
  const seen = new Set<string>();
  while (cursorId && !seen.has(cursorId)) {
    seen.add(cursorId);
    if (FEM_TASK_ID_RE.test(cursorId)) return cursorId;
    if (FEM_PROJECT_ID_RE.test(cursorId)) return "sb-" + cursorId;

    const fromImport = importTaskByProject.get(cursorId);
    if (fromImport) {
      const link = linkByProject.get(fromImport);
      if (link && FEM_TASK_ID_RE.test(link.task)) return link.task;
      if (FEM_PROJECT_ID_RE.test(fromImport)) return "sb-" + fromImport;
    }

    const directLink = linkByProject.get(cursorId);
    if (directLink && FEM_TASK_ID_RE.test(directLink.task)) return directLink.task;

    cursorId = byId.get(cursorId)?.origin;
  }
  return undefined;
}
