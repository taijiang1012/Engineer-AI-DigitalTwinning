import { agentSystemPrompt, agentTools } from "../../worker/agentTools.js";
import { connectorUrl } from "../setup/connector";
import type { Transport } from "./agent";
import { toolNames, type Block, type Message, type ToolUseBlock } from "./session";

// Co-build through the engineer's own Claude Code, via the local connector. The CLI runs
// with no tools, so it cannot call ours directly: each step it returns the calls it wants
// as JSON, and we turn them into tool_use blocks for the same loop the API path uses.

export const stepSchema = {
  type: "object",
  properties: {
    message: { type: "string", description: "Short note to the engineer; empty if nothing to say." },
    calls: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string", enum: [...toolNames] }, input: { type: "object" } },
        required: ["name", "input"],
      },
    },
  },
  required: ["message", "calls"],
};

export function localSystemPrompt(locale: "zh-CN" | "en") {
  const tools = agentTools.map((t: { name: string; description: string; input_schema: unknown }) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
  return agentSystemPrompt(locale) + "\n\n" + [
    "In this session you cannot call tools directly. Each time, answer with JSON: `calls` is the ordered list of tool calls you make now ({name, input} following the definitions below) and `message` is an optional short note to the engineer.",
    "Make several calls per step where it reads naturally (for example all hangers of a stage). Stop the list right after an ask_user call: the engineer's answer comes back as its result.",
    "Return an empty `calls` list only when you are finished or are waiting for the engineer.",
    "Tool definitions:",
    JSON.stringify(tools),
  ].join("\n");
}

/** The session so far as text: every call carries its id, and every result points back to it. */
export function renderTranscript(transcript: Message[]) {
  const lines: string[] = ["Session so far:"];
  transcript.forEach((m) => {
    for (const block of m.content) {
      if (block.type === "text" && block.text.trim()) lines.push((m.role === "assistant" ? "YOU: " : "ENGINEER: ") + block.text.trim());
      if (block.type === "tool_use") lines.push("CALL " + block.id + " " + block.name + " " + JSON.stringify(block.input));
      if (block.type === "tool_result") lines.push("RESULT " + block.tool_use_id + (block.is_error ? " (error)" : "") + ": " + block.content);
    }
  });
  lines.push("", "Decide your next calls.");
  return lines.join("\n");
}

export function toMessage(result: unknown, step: number): Message {
  const r = (result ?? {}) as { message?: unknown; calls?: unknown };
  const content: Block[] = [];
  if (typeof r.message === "string" && r.message.trim()) content.push({ type: "text", text: r.message.trim() });
  const calls = Array.isArray(r.calls) ? r.calls : [];
  calls.forEach((c, i) => {
    const call = c as { name?: unknown; input?: unknown };
    if (typeof call?.name !== "string") return;
    const input = call.input && typeof call.input === "object" && !Array.isArray(call.input) ? (call.input as Record<string, unknown>) : {};
    content.push({ type: "tool_use", id: "lc" + step + "_" + i, name: call.name, input } satisfies ToolUseBlock);
  });
  if (!content.length) content.push({ type: "text", text: "" });
  return { role: "assistant", content };
}

export function localClaudeTransport(options: { key: string; locale: "zh-CN" | "en"; pdf: { name: string; data: string }; fetcher?: typeof fetch }): Transport {
  let step = 0;
  const system = localSystemPrompt(options.locale);
  return {
    kind: "local-claude",
    async next(transcript) {
      const response = await (options.fetcher ?? fetch)(connectorUrl + "/assistant/claude/turn", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + options.key },
        body: JSON.stringify({
          system,
          schema: stepSchema,
          content: [
            { type: "document", source: { type: "base64", media_type: "application/pdf", data: options.pdf.data } },
            { type: "text", text: renderTranscript(transcript) },
          ],
        }),
        signal: AbortSignal.timeout(320000),
      });
      const data = (await response.json().catch(() => ({}))) as { result?: unknown; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Local connector HTTP " + response.status);
      return toMessage(data.result, ++step);
    },
  };
}
