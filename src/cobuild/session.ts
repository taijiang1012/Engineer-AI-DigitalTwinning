import type { Proposal, ModalFiles } from "./iteration";
import { z } from "zod";
import { reference } from "./drawing";
import { runAll, type AnalysisRun, type LoadCaseName } from "./fe";
import { componentKinds, emptyModel, missingForAnalysis, paramSchemas, type BridgeModel, type Component, type ComponentKind } from "./model";

// Session state and the pure tool executor. The agent driver (agent.ts) feeds tool calls
// from either transport into applyTool; the UI renders the resulting state.

// Must match `stages` in worker/agentTools.js (checked in scripts/check-cobuild.ts).
export const stageList = ["read", "cable", "hangers", "deck", "enclosure", "supports_loads", "analysis", "review"] as const;
export type Stage = (typeof stageList)[number];

export type TextBlock = { type: "text"; text: string };
export type ToolUseBlock = { type: "tool_use"; id: string; name: string; input: Record<string, unknown> };
export type ToolResultBlock = { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
export type Block = TextBlock | ToolUseBlock | ToolResultBlock;
export type Message = { role: "user" | "assistant"; content: Block[] };

export type Step = {
  id: string;
  tool: string;
  stage: Stage;
  title: string;
  detail: string;
  sheets: string[];
  componentId?: string;
  status: "done" | "error" | "skipped";
  by: "agent" | "engineer";
};

export type Question = {
  toolUseId: string;
  topic: string;
  question: string;
  why: string;
  options: { id: string; label: string; detail?: string }[];
  componentIds: string[];
  sheets: string[];
  answer?: { optionId?: string; text?: string; at: number };
};

export type ChatEntry = { from: "agent" | "engineer"; text: string; componentId?: string; at: number };
export type LogEvent = { t: number; type: string; data: Record<string, unknown> };

export type Status = "reviewing" | "idle" | "running" | "paused" | "awaiting_answer" | "done" | "error";

export type Session = {
  status: Status;
  stage: Stage;
  model: BridgeModel;
  proposal?: Proposal;
  undoDraft?: BridgeModel;
  modal?: ModalFiles;
  notice?: string;
  steps: Step[];
  questions: Question[];
  findings: { title: string; detail: string; sheets: string[] }[];
  chat: ChatEntry[];
  runs: AnalysisRun[];
  summary?: string;
  error?: string;
  startedAt: number;
  log: LogEvent[];
};

export function newSession(now = Date.now()): Session {
  return { status: "idle", stage: "read", model: emptyModel(), steps: [], questions: [], findings: [], chat: [], runs: [], startedAt: now, log: [] };
}

export const pendingQuestion = (s: Session) => s.questions.find((q) => !q.answer);

export function logEvent(s: Session, type: string, data: Record<string, unknown> = {}, now = Date.now()): Session {
  return { ...s, log: [...s.log, { t: now - s.startedAt, type, data }] };
}

const sheets = z.array(z.string().max(20)).max(8).default([]);
const inputs = {
  set_stage: z.object({ stage: z.enum(stageList), message: z.string().max(600) }),
  log_finding: z.object({ title: z.string().min(1).max(200), detail: z.string().max(1200), sheets }),
  add_component: z.object({
    id: z.string().regex(/^[A-Za-z0-9_.-]{1,24}$/), kind: z.enum(componentKinds), label: z.string().min(1).max(120),
    params: z.record(z.string(), z.unknown()), sheets, note: z.string().max(600).default(""), confidence: z.number().min(0).max(1),
  }),
  update_component: z.object({
    id: z.string(), params: z.record(z.string(), z.unknown()), reason: z.string().max(600),
    sheets: z.array(z.string().max(20)).max(8).optional(), confidence: z.number().min(0).max(1).optional(),
  }),
  remove_component: z.object({ id: z.string(), reason: z.string().max(600) }),
  ask_user: z.object({
    topic: z.string().max(60), question: z.string().min(1).max(600), why: z.string().max(1200),
    options: z.array(z.object({ id: z.string().max(40), label: z.string().min(1).max(200), detail: z.string().max(600).optional() })).min(2).max(4),
    componentIds: z.array(z.string()).max(20).default([]), sheets,
  }),
  run_analysis: z.object({ label: z.string().max(120) }),
  finish: z.object({ summary: z.string().max(4000) }),
};
export type ToolName = keyof typeof inputs;
export const toolNames = Object.keys(inputs) as ToolName[];

export type ToolOutcome = { session: Session; result: ToolResultBlock; asks?: boolean; finished?: boolean };

const fmt = (v: number, d = 1) => Number(v.toFixed(d));

export function summarizeRun(run: AnalysisRun, previous?: AnalysisRun) {
  const out: Record<string, unknown> = { label: run.label };
  for (const lc of ["DL", "SIDL+LL", "TL"] as LoadCaseName[]) {
    const r = run.results[lc];
    const maxT = Math.max(...r.cableTensionK);
    const maxD = Math.max(...r.cableDisplacementIn);
    const refT = Math.max(...reference.tensionK[lc]);
    const refD = Math.max(...reference.displacementIn[lc]);
    out[lc] = {
      maxCableTensionK: fmt(maxT), s104MaxTensionK: refT, maxCableDisplacementIn: fmt(maxD, 2), s104MaxDisplacementIn: refD,
      maxHangerForceK: fmt(Math.max(...r.hangerForceK)), maxGirderMomentKft: fmt(r.maxGirderMomentKft),
      ...(previous ? { previousMaxTensionK: fmt(Math.max(...previous.results[lc].cableTensionK)), previousMaxDisplacementIn: fmt(Math.max(...previous.results[lc].cableDisplacementIn), 2) } : {}),
    };
  }
  return out;
}

function step(s: Session, block: ToolUseBlock, partial: Omit<Step, "id" | "tool" | "stage" | "status" | "by"> & { status?: Step["status"] }): Session {
  return { ...s, steps: [...s.steps, { id: block.id, tool: block.name, stage: s.stage, status: "done", by: "agent", ...partial }] };
}

const err = (s: Session, block: ToolUseBlock, message: string): ToolOutcome => ({
  session: step(logEvent(s, "tool_error", { tool: block.name, message }), block, { title: block.name, detail: message, sheets: [], status: "error" }),
  result: { type: "tool_result", tool_use_id: block.id, content: "Error: " + message, is_error: true },
});
const ok = (session: Session, block: ToolUseBlock, content: string): ToolOutcome => ({ session, result: { type: "tool_result", tool_use_id: block.id, content } });

function issues(e: z.ZodError) {
  return e.issues.slice(0, 5).map((i) => (i.path.join(".") || "input") + ": " + i.message).join("; ");
}

export function applyTool(s: Session, block: ToolUseBlock, now = Date.now()): ToolOutcome {
  if (!Object.hasOwn(inputs,block.name)) return err(s, block, "Unknown tool " + block.name);
  const parsed = inputs[block.name as ToolName].safeParse(block.input);
  if (!parsed.success) return err(s, block, issues(parsed.error));
  const s0 = logEvent(s, "tool", { tool: block.name, input: block.input }, now);
  switch (block.name as ToolName) {
    case "set_stage": {
      const input = parsed.data as z.infer<typeof inputs.set_stage>;
      const next = { ...s0, stage: input.stage };
      return ok(step(next, block, { title: input.message, detail: "", sheets: [] }), block, "Stage set to " + input.stage);
    }
    case "log_finding": {
      const input = parsed.data as z.infer<typeof inputs.log_finding>;
      const next = { ...s0, findings: [...s0.findings, input] };
      return ok(step(next, block, { title: input.title, detail: input.detail, sheets: input.sheets }), block, "Recorded");
    }
    case "add_component": {
      const input = parsed.data as z.infer<typeof inputs.add_component>;
      if (s0.model.components.some((c) => c.id === input.id)) return err(s, block, "Component id " + input.id + " already exists; use update_component");
      const params = paramSchemas[input.kind].safeParse(input.params);
      if (!params.success) return err(s, block, issues(params.error));
      if (input.kind === "cable" && s0.model.components.some((c) => c.kind === "cable")) return err(s, block, "The model already has a cable; update it instead");
      const component: Component = {
        id: input.id, kind: input.kind, label: input.label, params: params.data as Component["params"],
        source: { sheets: input.sheets, note: input.note }, confidence: input.confidence, status: "proposed",
        order: s0.model.components.length,
      };
      const next = { ...s0, model: { components: [...s0.model.components, component], revision: s0.model.revision + 1 } };
      return ok(step(next, block, { title: input.label, detail: input.note, sheets: input.sheets, componentId: input.id }), block, "Added " + input.id);
    }
    case "update_component": {
      const input = parsed.data as z.infer<typeof inputs.update_component>;
      const current = s0.model.components.find((c) => c.id === input.id);
      if (!current) return err(s, block, "No component " + input.id);
      const params = paramSchemas[current.kind as ComponentKind].safeParse({ ...current.params, ...input.params });
      if (!params.success) return err(s, block, issues(params.error));
      const changed = Object.keys(input.params).filter((k) => current.params[k] !== (params.data as Record<string, unknown>)[k] || !(k in current.params));
      const updated: Component = {
        ...current, params: params.data as Component["params"], status: "edited",
        confidence: input.confidence ?? Math.max(current.confidence, 0.9),
        source: { sheets: input.sheets ?? current.source.sheets, note: input.reason },
      };
      const next = { ...s0, model: { components: s0.model.components.map((c) => (c.id === input.id ? updated : c)), revision: s0.model.revision + 1 } };
      const detail = changed.map((k) => k + ": " + String(current.params[k] ?? "—") + " → " + String((params.data as Record<string, unknown>)[k])).join(", ");
      return ok(step(next, block, { title: current.label, detail: detail + (input.reason ? " — " + input.reason : ""), sheets: input.sheets ?? [], componentId: input.id }), block, "Updated " + input.id + (detail ? " (" + detail + ")" : ""));
    }
    case "remove_component": {
      const input = parsed.data as z.infer<typeof inputs.remove_component>;
      const current = s0.model.components.find((c) => c.id === input.id);
      if (!current) return err(s, block, "No component " + input.id);
      const next = { ...s0, model: { components: s0.model.components.filter((c) => c.id !== input.id), revision: s0.model.revision + 1 } };
      return ok(step(next, block, { title: current.label, detail: input.reason, sheets: [] }), block, "Removed " + input.id);
    }
    case "ask_user": {
      const input = parsed.data as z.infer<typeof inputs.ask_user>;
      const q: Question = { toolUseId: block.id, ...input };
      const next = { ...s0, questions: [...s0.questions, q], status: "awaiting_answer" as const };
      return { ...ok(step(next, block, { title: input.question, detail: input.why, sheets: input.sheets }), block, ""), asks: true };
    }
    case "run_analysis": {
      const input = parsed.data as z.infer<typeof inputs.run_analysis>;
      const last = s0.runs.at(-1);
      // The approval path already computed this revision. Return its result to
      // the AI without creating a second version for its queued run_analysis.
      if (last?.revision === s0.model.revision)
        return ok(s, block, JSON.stringify(summarizeRun(last, s.runs.at(-2))));
      const missing = missingForAnalysis(s0.model);
      if (missing.length) return err(s, block, "Cannot analyse yet; missing " + missing.join(", "));
      let run: AnalysisRun;
      try {
        run = runAll(s0.model, input.label);
        for (const r of Object.values(run.results)) {
          if (!r.converged || ![r.maxGirderMomentKft,...r.cableTensionK,...r.hangerForceK,...r.cableDisplacementIn,...r.deckDisplacementIn].every(Number.isFinite))
            throw Error("Analysis did not converge for " + r.loadCase);
        }
      } catch (e) {
        return err(s, block, e instanceof Error ? e.message : "Analysis failed");
      }
      const previous = s0.runs.at(-1);
      const summary = summarizeRun(run, previous);
      const next = logEvent({ ...s0, undoDraft: undefined, runs: [...s0.runs, run] }, "analysis", { label: input.label, summary }, now);
      return ok(step(next, block, { title: input.label, detail: "", sheets: ["S1.04"] }), block, JSON.stringify(summary));
    }
    case "finish": {
      const input = parsed.data as z.infer<typeof inputs.finish>;
      const next = { ...s0, summary: input.summary, status: "done" as const, stage: "review" as Stage };
      return { ...ok(step(next, block, { title: input.summary.split("\n")[0].slice(0, 160), detail: "", sheets: [] }), block, "Done"), finished: true };
    }
  }
}

/** Record that a queued tool call was not executed, so the model can re-plan. */
export function skipTool(s: Session, block: ToolUseBlock, why: string): { session: Session; result: ToolResultBlock } {
  return {
    session: { ...s, steps: [...s.steps, { id: block.id, tool: block.name, stage: s.stage, title: block.name, detail: why, sheets: [], status: "skipped", by: "agent" }] },
    result: { type: "tool_result", tool_use_id: block.id, content: "Skipped: " + why },
  };
}

export function answerQuestion(s: Session, answer: { optionId?: string; text?: string }, now = Date.now()) {
  const q = pendingQuestion(s);
  if (!q) return null;
  const option = q.options.find((o) => o.id === answer.optionId);
  const content = JSON.stringify({ answer: option?.id ?? null, label: option?.label, text: answer.text || undefined });
  const session = logEvent({
    ...s,
    questions: s.questions.map((x) => (x === q ? { ...x, answer: { ...answer, at: now - s.startedAt } } : x)),
    chat: [...s.chat, { from: "engineer" as const, text: option ? option.label + (answer.text ? " — " + answer.text : "") : answer.text ?? "", at: now }],
  }, "answer", { topic: q.topic, option: option?.id, text: answer.text }, now);
  return { session, result: { type: "tool_result", tool_use_id: q.toolUseId, content } as ToolResultBlock };
}

export function confirmComponent(s: Session, id: string, now = Date.now()): Session {
  const component = s.model.components.find((c) => c.id === id);
  if (!component) return s;
  return logEvent({
    ...s,
    model: { ...s.model, components: s.model.components.map((c) => (c.id === id ? { ...c, status: "confirmed" as const } : c)) },
  }, "confirm", { id }, now);
}

export function describeComponent(c: Component) {
  return c.id + " (" + c.kind + ", " + c.label + "): " + Object.entries(c.params).map(([k, v]) => k + "=" + v).join(", ");
}
