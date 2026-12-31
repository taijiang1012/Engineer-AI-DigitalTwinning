import type { FemCodeSystem, FemStartScope } from "../setup/connector";

export type SourcesCompleteChoice = "undecided" | "yes" | "no";
export type CodeSystemChoice = "undecided" | FemCodeSystem;

export type FemRunState =
  | "running"
  | "pause_requested"
  | "paused"
  | "resuming"
  | "waiting"
  | "completed"
  | "failed"
  | "stopped"
  | "done";

/** Build the start options sent to /fem/tasks/start without fabricating engineer commitments. */
export function buildFemStartOptions(input: {
  goal: "model" | "calibrate";
  scope?: FemStartScope;
  sourcesComplete: SourcesCompleteChoice;
  codeSystem: CodeSystemChoice;
}): {
  scope: FemStartScope;
  sources_complete?: boolean;
  code_system?: FemCodeSystem;
} {
  const out: {
    scope: FemStartScope;
    sources_complete?: boolean;
    code_system?: FemCodeSystem;
  } = {
    scope: input.scope ?? (input.goal === "calibrate" ? "full" : "model"),
  };
  if (input.sourcesComplete === "yes") out.sources_complete = true;
  else if (input.sourcesComplete === "no") out.sources_complete = false;
  if (input.codeSystem !== "undecided") out.code_system = input.codeSystem;
  return out;
}

/** Whether buttons that trigger new jobs or advance the run must be disabled in this state. */
export function isRunPausedOrPausing(state: string | undefined | null): boolean {
  return state === "paused" || state === "pause_requested";
}

export function canPauseRun(state: string | undefined | null): boolean {
  return state === "running" || state === "waiting" || state === "resuming";
}

export function canResumeRun(state: string | undefined | null): boolean {
  return state === "paused";
}

export function canStopRun(state: string | undefined | null): boolean {
  return state === "running" || state === "waiting" || state === "resuming" || state === "pause_requested" || state === "paused";
}

export function formatRunStateLabel(state: string | undefined | null, en: boolean): string {
  switch (state) {
    case "running":
      return en ? "Running" : "运行中";
    case "pause_requested":
      return en ? "Pause requested" : "已请求暂停";
    case "paused":
      return en ? "Paused" : "已暂停";
    case "resuming":
      return en ? "Resuming" : "正在恢复";
    case "waiting":
      return en ? "Waiting for engineer" : "等待工程师";
    case "completed":
    case "done":
      return en ? "Completed" : "已完成";
    case "failed":
      return en ? "Failed" : "失败";
    case "stopped":
      return en ? "Stopped" : "已停止";
    default:
      return en ? "Unknown" : "未知状态";
  }
}

export function formatCodeSystemLabel(codeSystem: string | null | undefined, en: boolean): string {
  if (!codeSystem) return en ? "Undecided" : "未定";
  if (codeSystem === "US" || codeSystem === "CN" || codeSystem === "US+CN") return codeSystem;
  return codeSystem;
}
