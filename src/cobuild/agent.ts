import { paramNames } from "./parameters";
import { simulate, type Proposal, type ModalFiles } from "./iteration";
import type { OfflineState } from "./offline";
import {
  answerQuestion,
  applyTool,
  confirmComponent,
  describeComponent,
  logEvent,
  newSession,
  skipTool,
  type Block,
  type Message,
  type Session,
  type ToolResultBlock,
  type ToolUseBlock,
} from "./session";

// The loop that drives a co-build session. The model proposes tool calls; the browser runs
// them one at a time with a short pause so the engineer can watch, stop, answer or redirect.

export interface Transport {
  readonly kind: "offline" | "claude" | "local-claude";
  checkpoint?(): OfflineState;
  next(transcript: Message[], session: Session): Promise<Message>;
}

export const kickoff = (locale: "zh-CN" | "en") =>
  locale === "en"
    ? "Build the analysis model of the pedestrian suspension bridge in the drawings, stage by stage, then run the analysis. Ask me when the drawings are unclear."
    : "请根据图纸逐步建立这座人行悬索桥的分析模型，然后运行分析。图纸不清楚的地方先问我。";

type AgentOptions = { locale: "zh-CN" | "en"; stepDelayMs?: number; sleep?: (ms: number) => Promise<void> };
export type AgentCheckpoint = {
  state: Session;
  transcript: Message[];
  queue: ToolUseBlock[];
  outbox: Block[];
  scope?: string;
  manualContext: string;
  offline?: OfflineState;
};

type Listener = () => void;

export class CoBuildAgent {
  private state: Session;
  private listeners = new Set<Listener>();
  private transcript: Message[] = [];
  private queue: ToolUseBlock[] = [];
  private outbox: Block[] = [];
  private looping = false;
  private interrupt = false;

  constructor(
    private transport: Transport,
    private options: AgentOptions,
  ) {
    this.state = newSession();
  }

  private T(zh: string, en: string) {
    return this.options.locale === "en" ? en : zh;
  }
  private scope?: string;
  private inFlight?: Block[];
  private manualContext = "";
  private keyName(key: string) {
    return paramNames[key] ? this.T(...paramNames[key]) : key;
  }
  private busy() {
    if (!this.inFlight) return false;
    this.set({
      ...this.state,
      notice: this.T("请等待本次 AI 响应返回后再编辑。", "Wait for the current AI response before editing."),
    });
    return true;
  }

  // Save execution state separately from the transport, which can hold a PDF or credentials.
  checkpoint(): AgentCheckpoint {
    return {
      state: this.state,
      transcript: this.inFlight ? this.transcript.slice(0, -1) : [...this.transcript],
      queue: [...this.queue],
      outbox: [...(this.inFlight ?? []), ...this.outbox],
      offline: this.transport.checkpoint?.(),
      scope: this.scope,
      manualContext: this.manualContext,
    };
  }

  static reopen(transport: Transport, options: AgentOptions, saved: AgentCheckpoint) {
    const a = new CoBuildAgent(transport, options);
    a.state = { ...saved.state, status: saved.state.status === "running" ? "paused" : saved.state.status };
    a.transcript = [...saved.transcript];
    a.queue = [...saved.queue];
    a.outbox = [...saved.outbox];
    a.scope = saved.scope;
    a.manualContext = saved.manualContext;
    return a;
  }

  private present(proposal: Proposal) {
    const s = this.state;
    try {
      const { changes } = simulate(s, proposal);
      if (!changes.length) throw Error(this.T("没有参数变化", "No changes"));
      this.set(logEvent({ ...s, proposal, notice: undefined, status: "reviewing" }, "proposal", { proposal, changes }));
    } catch (e) {
      const notice =
        this.T("未修改模型，请检查目标和参数。", "No changes applied. Check scope and parameters. ") + String(e);
      if (proposal.source === "agent") {
        for (const b of proposal.blocks)
          this.outbox.push({ type: "tool_result", tool_use_id: b.id, is_error: true, content: notice });
        const next =
          this.transport.kind === "offline" && !s.runs.length
            ? s
            : this.dropQueue(s, "outside scope or invalid changes");
        this.set(logEvent({ ...next, status: s.summary ? "done" : "paused", notice }, "blocked", { notice }));
      } else this.set({ ...s, notice });
    }
  }

  proposeEdit(id: string, params: Record<string, number | string>) {
    const s = this.state;
    if (s.proposal || s.status === "running" || this.busy() || !s.model.components.some((c) => c.id === id)) return;
    const block: ToolUseBlock = {
      id: "manual-" + s.log.length,
      type: "tool_use",
      name: "update_component",
      input: { id, params, reason: this.T("工程师编辑", "Engineer edit") },
    };
    this.present({ source: "manual", revision: s.model.revision, scope: id, previous: s.status, blocks: [block] });
  }

  proposeRestore(index?: number) {
    const s = this.state;
    if (s.proposal || s.status === "running" || this.busy()) return;
    this.present({
      source: index === undefined ? "undo" : "restore",
      restoreIndex: index,
      revision: s.model.revision,
      previous: s.status,
      blocks: [],
    });
  }

  amend(blocks: ToolUseBlock[]) {
    const p = this.state.proposal;
    if (p) this.set({ ...this.state, proposal: { ...p, amended: blocks, error: undefined } });
  }

  decide(accept: boolean, batchConfirmed = false) {
    const s = this.state,
      p = s.proposal;
    if (!p || s.status !== "reviewing") return;
    if (!accept) {
      let next = logEvent(
        {
          ...s,
          proposal: undefined,
          status: p.previous,
          notice: this.T("已拒绝，模型未变。", "Rejected. Model unchanged."),
        },
        "rejected",
        { proposal: p },
      );
      if (p.source === "agent") {
        for (const b of p.blocks)
          this.outbox.push({
            type: "tool_result",
            tool_use_id: b.id,
            content: "Rejected by engineer. Model unchanged.",
          });
        if (s.runs.length || this.transport.kind !== "offline") next = this.dropQueue(next, "rejected by engineer");
        // Finish the offline assembly if interrupted before its first analysis.
        next = { ...next, status: s.runs.length ? "done" : "paused" };
      }
      this.set(next);
      return;
    }
    try {
      const edited = p.amended;
      const blocks = p.blocks.map((b, i) => {
        if (b.name !== "update_component" || !edited) return b;
        const changes = edited[i]?.input.params as Record<string, unknown>;
        const params = Object.fromEntries(Object.keys(b.input.params as object).map((k) => [k, changes?.[k]]));
        return {
          ...b,
          input: { ...b.input, params, reason: this.T("工程师调整并批准", "Adjusted and approved by engineer") },
        };
      });
      const { next: preview, results, changes } = simulate(s, { ...p, blocks });
      if (!changes.length) throw Error(this.T("没有参数变化", "No changes"));
      const ids = [...new Set(changes.map((c) => c.id))];
      if (ids.length > 1 && !batchConfirmed) throw Error(this.T("请先确认批量修改", "Confirm batch scope first"));
      const label =
        p.source === "restore"
          ? this.T("恢复自 ", "Restored from ") + "V" + (p.restoreIndex! + 1)
          : p.source === "undo"
            ? this.T("撤销修改", "Undo edit")
            : ids.length === 1
              ? ids[0] + " · " + this.keyName(changes[0].key)
              : ids.length + this.T(" 个构件", " components");
      let next: Session = logEvent(
        { ...preview, notice: undefined, undoDraft: p.source === "undo" ? undefined : s.model },
        "approved",
        { source: p.source, revision: preview.model.revision, changes, restoreIndex: p.restoreIndex, blocks },
      );
      if (p.source !== "agent") {
        const step = {
          id: "decision-" + s.log.length,
          tool: "decision",
          stage: s.stage,
          title: label,
          detail: changes
            .map((row) => row.id + " " + this.keyName(row.key) + " " + (row.before ?? "—") + " → " + (row.after ?? "—"))
            .join(", "),
          sheets: [],
          by: "engineer" as const,
          status: "done" as const,
        };
        next = { ...next, steps: [...s.steps, step] };
      }
      if (s.runs.length) {
        const run = applyTool(next, {
          id: "review-run-" + s.log.length,
          type: "tool_use",
          name: "run_analysis",
          input: { label },
        });
        if (run.result.is_error) throw Error(run.result.content);
        next = run.session;
        if (p.source === "restore") next.runs.at(-1)!.restoredFrom = p.restoreIndex! + 1;
        next = {
          ...next,
          notice: this.T("已复算三个工况", "All three cases recalculated") + " · V" + next.runs.length,
          summary: this.T("当前版本", "Current version") + " V" + next.runs.length + " · " + label,
        };
      }
      // Commit the entire atomic batch only after all three solves succeed.
      if (p.source === "agent") this.outbox.push(...results);
      else if (this.transport.kind !== "offline")
        this.manualContext += "\nEngineer approved " + JSON.stringify(changes);
      this.set(next);
      if (next.status === "running") return this.loop();
    } catch (e) {
      this.set({ ...s, proposal: { ...p, error: String(e) } });
    }
  }

  setModal(modal: ModalFiles, file: string, version?: number) {
    this.set(logEvent({ ...this.state, modal }, "modal_data", { file, version }));
  }

  isObserved = () => this.listeners.size > 0;
  getState = () => this.state;
  getTranscript = () => this.transcript;
  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(next: Session) {
    this.state = next;
    this.listeners.forEach((l) => l());
  }

  start() {
    if (this.state.status !== "idle") return;
    this.outbox = [{ type: "text", text: kickoff(this.options.locale) }];
    this.set(logEvent({ ...this.state, status: "running" }, "start", { transport: this.transport.kind }));
    return this.loop();
  }

  pause() {
    if (this.state.status !== "running") return;
    this.set(logEvent({ ...this.state, status: "paused" }, "pause", { queued: this.queue.length }));
  }

  resume() {
    if (this.state.status !== "paused" && this.state.status !== "error") return;
    this.set(logEvent({ ...this.state, status: "running", error: undefined }, "resume"));
    return this.loop();
  }

  answer(answer: { optionId?: string; text?: string }) {
    if (this.state.status !== "awaiting_answer") return;
    const out = answerQuestion(this.state, answer);
    if (!out) return;
    // A clarification while editing a solved model must not lift the
    // engineer's single-component restriction.
    if (!this.state.runs.length) this.scope = undefined;
    this.outbox.push(out.result);
    this.set({ ...out.session, status: "running" });
    return this.loop();
  }

  /** An instruction from the engineer. Queued steps the model planned before it are dropped so it re-plans. */
  instruct(text: string, componentId?: string) {
    const clean = text.trim();
    if (!clean || this.state.proposal) return;
    if (componentId && !this.state.model.components.some((c) => c.id === componentId)) {
      this.set({ ...this.state, notice: this.T("构件已不存在，未修改。", "Selected part no longer exists.") });
      return;
    }
    this.scope = componentId;
    let s: Session = { ...this.state, notice: undefined };
    const component = componentId ? s.model.components.find((c) => c.id === componentId) : undefined;
    s = logEvent(
      { ...s, chat: [...s.chat, { from: "engineer", text: clean, componentId: component?.id, at: Date.now() }] },
      "instruction",
      { text: clean, componentId: component?.id, status: s.status },
    );
    const pending = s.questions.find((q) => !q.answer);
    if (pending) {
      s = {
        ...s,
        questions: s.questions.map((q) =>
          q === pending ? { ...q, answer: { text: clean, at: Date.now() - s.startedAt } } : q,
        ),
      };
      this.outbox.push({
        type: "tool_result",
        tool_use_id: pending.toolUseId,
        content: JSON.stringify({
          answer: null,
          note: "The engineer did not pick an option and sent the instruction below instead.",
        }),
      });
    }
    s = this.dropQueue(s, "the engineer sent a new instruction");
    this.outbox.push({
      type: "text",
      text: "[Engineer]" + (component ? " Selected component: " + describeComponent(component) + "\n" : " ") + clean,
    });
    if (this.looping) this.interrupt = true;
    this.set({ ...s, status: "running", error: undefined });
    return this.loop();
  }

  confirm(id: string) {
    if (!this.state.proposal) this.set(confirmComponent(this.state, id));
  }

  note(type: string, data: Record<string, unknown>) {
    this.set(logEvent(this.state, type, data));
  }

  exportLog() {
    const s = this.state;
    return {
      format: "smartbridge-cobuild-log/1",
      transport: this.transport.kind,
      startedAt: new Date(s.startedAt).toISOString(),
      status: s.status,
      events: s.log,
      questions: s.questions,
      finalModel: s.model,
      runs: s.runs.map((r, i) => ({ ...r, version: i + 1, fingerprint: r.results.TL.fingerprint })),
      modal: s.modal,
      proposal: s.proposal,
      transcript: this.transcript,
    };
  }

  private dropQueue(s: Session, why: string) {
    for (const block of this.queue.splice(0)) {
      const out = skipTool(s, block, why);
      s = out.session;
      this.outbox.push(out.result);
    }
    return s;
  }

  private sleep(ms: number) {
    return this.options.sleep ? this.options.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms));
  }

  private async loop() {
    if (this.looping) return;
    this.looping = true;
    try {
      while (this.state.status === "running") {
        if (this.interrupt) {
          this.interrupt = false;
          this.set(this.dropQueue(this.state, "the engineer sent a new instruction"));
        }
        if (!this.queue.length) {
          if (!this.outbox.length) {
            this.set({ ...this.state, status: this.state.summary ? "done" : "paused" });
            break;
          }
          // Tool results must lead the user message; instructions follow them.
          const content = [
            ...this.outbox.filter((b) => b.type === "tool_result"),
            ...this.outbox.filter((b) => b.type !== "tool_result"),
          ];
          if (this.manualContext) {
            content.push({ type: "text", text: this.manualContext });
            this.manualContext = "";
          }
          this.inFlight = content;
          this.outbox = [];
          this.transcript.push({ role: "user", content });
          let reply: Message;
          try {
            reply = await this.transport.next(this.transcript, this.state);
          } catch (e) {
            this.transcript.pop();
            this.inFlight = undefined;
            this.outbox = [...content, ...this.outbox];
            this.set(
              logEvent(
                { ...this.state, status: "error", error: e instanceof Error ? e.message : String(e) },
                "transport_error",
                { message: String(e) },
              ),
            );
            break;
          }
          this.inFlight = undefined;
          this.transcript.push(reply);
          const tools = reply.content.filter((b): b is ToolUseBlock => b.type === "tool_use");
          this.queue.push(...tools);
          const texts = reply.content.filter(
            (b): b is { type: "text"; text: string } => b.type === "text" && !!b.text.trim(),
          );
          if (texts.length)
            this.set({
              ...this.state,
              chat: [
                ...this.state.chat,
                ...texts.map((t) => ({ from: "agent" as const, text: t.text.trim(), at: Date.now() })),
              ],
            });
          if (!tools.length && !this.interrupt) {
            if (this.state.status === "running")
              this.set({ ...this.state, status: this.state.summary ? "done" : "paused" });
            break;
          }
          this.set({ ...this.state });
          continue;
        }
        await this.sleep(this.options.stepDelayMs ?? 450);
        if (this.state.status !== "running" || this.interrupt) continue;
        const mutates = (block: ToolUseBlock) =>
          block.name === "update_component" ||
          block.name === "remove_component" ||
          (block.name === "add_component" && this.state.runs.length > 0);
        if (mutates(this.queue[0])) {
          if (this.scope && this.queue.some((b) => mutates(b) && b.input.id !== this.scope)) {
            const notice = this.T(
              "建议超出了选中的构件范围。已拦截整组修改。",
              "Proposal exceeds the selected part. Entire batch blocked.",
            );
            const blocked = this.dropQueue(this.state, "outside scope");
            this.set(
              logEvent({ ...blocked, status: blocked.runs.length ? "done" : "paused", notice }, "blocked", {
                scope: this.scope,
              }),
            );
            break;
          }
          const blocks: ToolUseBlock[] = [];
          while (this.queue.length && mutates(this.queue[0])) blocks.push(this.queue.shift()!);
          this.present({
            source: "agent",
            revision: this.state.model.revision,
            blocks,
            scope: this.scope,
            previous: "running",
          });
          break;
        }
        const block = this.queue.shift()!;
        const out = applyTool(this.state, block);
        if (out.asks) {
          this.set(this.dropQueue(out.session, "waiting for the engineer's answer"));
          break;
        }
        this.outbox.push(out.result as ToolResultBlock);
        if (out.finished) {
          this.set(this.dropQueue(out.session, "the model finished"));
          break;
        }
        if (out.result.is_error && block.name === "run_analysis") {
          this.set({ ...this.dropQueue(out.session, "failed analysis"), status: "error", error: out.result.content });
          break;
        }
        this.set(block.name === "add_component" ? { ...out.session, undoDraft: undefined } : out.session);
      }
    } finally {
      this.looping = false;
    }
  }
}

export function claudeTransport(options: {
  mode: "personal" | "trial";
  credential: string;
  locale: "zh-CN" | "en";
  pdf: { name: string; data: string };
  fetcher?: typeof fetch;
}): Transport {
  return {
    kind: "claude",
    async next(transcript) {
      const response = await (options.fetcher ?? fetch)("/api/agent/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: options.mode,
          credential: options.credential,
          locale: options.locale === "en" ? "en" : "zh-CN",
          pdf: options.pdf,
          messages: transcript,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { message?: Message; error?: string };
      if (!response.ok || !data.message) throw new Error(data.error ?? "HTTP " + response.status);
      return data.message;
    },
  };
}
