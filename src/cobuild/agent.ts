import {
  answerQuestion, applyTool, confirmComponent, describeComponent, logEvent, newSession, skipTool,
  type Block, type Message, type Session, type ToolResultBlock, type ToolUseBlock,
} from "./session";

// The loop that drives a co-build session. The model proposes tool calls; the browser runs
// them one at a time with a short pause so the engineer can watch, stop, answer or redirect.

export interface Transport {
  readonly kind: "offline" | "claude" | "local-claude";
  next(transcript: Message[], session: Session): Promise<Message>;
}

export const kickoff = (locale: "zh-CN" | "en") =>
  locale === "en"
    ? "Build the analysis model of the pedestrian suspension bridge in the drawings, stage by stage, then run the analysis. Ask me when the drawings are unclear."
    : "请根据图纸逐步建立这座人行悬索桥的分析模型，然后运行分析。图纸不清楚的地方先问我。";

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
    private options: { locale: "zh-CN" | "en"; stepDelayMs?: number; sleep?: (ms: number) => Promise<void> },
  ) {
    this.state = newSession();
  }

  getState = () => this.state;
  getTranscript = () => this.transcript;
  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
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
    const out = answerQuestion(this.state, answer);
    if (!out) return;
    this.outbox.push(out.result);
    this.set({ ...out.session, status: "running" });
    return this.loop();
  }

  /** An instruction from the engineer. Queued steps the model planned before it are dropped so it re-plans. */
  instruct(text: string, componentId?: string) {
    const clean = text.trim();
    if (!clean) return;
    let s = this.state;
    const component = componentId ? s.model.components.find((c) => c.id === componentId) : undefined;
    s = logEvent({ ...s, chat: [...s.chat, { from: "engineer", text: clean, componentId: component?.id, at: Date.now() }] }, "instruction", { text: clean, componentId: component?.id, status: s.status });
    const pending = s.questions.find((q) => !q.answer);
    if (pending) {
      s = { ...s, questions: s.questions.map((q) => (q === pending ? { ...q, answer: { text: clean, at: Date.now() - s.startedAt } } : q)) };
      this.outbox.push({ type: "tool_result", tool_use_id: pending.toolUseId, content: JSON.stringify({ answer: null, note: "The engineer did not pick an option and sent the instruction below instead." }) });
    }
    s = this.dropQueue(s, "the engineer sent a new instruction");
    this.outbox.push({ type: "text", text: "[Engineer]" + (component ? " Selected component: " + describeComponent(component) + "\n" : " ") + clean });
    if (this.looping) this.interrupt = true;
    this.set({ ...s, status: "running", error: undefined });
    return this.loop();
  }

  confirm(id: string) {
    this.set(confirmComponent(this.state, id));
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
      runs: s.runs.map((r) => ({ label: r.label, revision: r.revision, fingerprint: r.results.TL.fingerprint, results: r.results })),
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
          const content = [...this.outbox.filter((b) => b.type === "tool_result"), ...this.outbox.filter((b) => b.type !== "tool_result")];
          this.outbox = [];
          this.transcript.push({ role: "user", content });
          let reply: Message;
          try {
            reply = await this.transport.next(this.transcript, this.state);
          } catch (e) {
            this.transcript.pop();
            this.outbox = content;
            this.set(logEvent({ ...this.state, status: "error", error: e instanceof Error ? e.message : String(e) }, "transport_error", { message: String(e) }));
            break;
          }
          this.transcript.push(reply);
          const texts = reply.content.filter((b): b is { type: "text"; text: string } => b.type === "text" && !!b.text.trim());
          if (texts.length) this.set({ ...this.state, chat: [...this.state.chat, ...texts.map((t) => ({ from: "agent" as const, text: t.text.trim(), at: Date.now() }))] });
          const tools = reply.content.filter((b): b is ToolUseBlock => b.type === "tool_use");
          if (!tools.length) {
            if (this.state.status === "running") this.set({ ...this.state, status: this.state.summary ? "done" : "paused" });
            break;
          }
          this.queue.push(...tools);
          continue;
        }
        await this.sleep(this.options.stepDelayMs ?? 450);
        if (this.state.status !== "running" || this.interrupt) continue;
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
        this.set(out.session);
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
        body: JSON.stringify({ mode: options.mode, credential: options.credential, locale: options.locale === "en" ? "en" : "zh-CN", pdf: options.pdf, messages: transcript }),
      });
      const data = (await response.json().catch(() => ({}))) as { message?: Message; error?: string };
      if (!response.ok || !data.message) throw new Error(data.error ?? "HTTP " + response.status);
      return data.message;
    },
  };
}
