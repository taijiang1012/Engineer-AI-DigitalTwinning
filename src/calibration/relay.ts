import { z } from "zod";
import { adviceSchema, type Advice, type Advisor, type adviceContext } from "./engine";

type Agent = Exclude<Advisor, "numeric">;
type Evidence = ReturnType<typeof adviceContext>;
export interface RemoteAdvisor {
  agent: Agent;
  expires: number;
  ask: (evidence: Evidence, signal: AbortSignal) => Promise<Advice>;
  close: () => void;
}
type Consult = (agent: Agent, data: Evidence, signal: AbortSignal) => Promise<unknown>;
export type Transport = (message: Record<string, string>, signal: AbortSignal) => Promise<unknown>;
export type HostState = { phase: "waiting" | "ready" | "thinking" | "error"; expires: number; uses: number };
type Options = { send?: Transport; interval?: number };
const factor = z.number().min(0.799999).max(1.200001);
const evidenceSchema = z
  .object({
    language: z.enum(["en", "zh-CN"]),
    synthetic: z.boolean(),
    base: z.number().int().nonnegative(),
    candidates: z.array(factor).min(1).max(3),
    rounds: z
      .array(
        z
          .object({
            factor,
            modes: z.array(z.tuple([z.number().min(-1e7).max(1e7), z.number().min(0).max(1)])).length(6),
          })
          .strict(),
      )
      .min(1)
      .max(8),
  })
  .strict()
  .refine((x) => x.base < x.rounds.length);
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
const stateSchema = z.object({
  phase: z.enum(["waiting", "joining", "question", "working", "answered"]),
  ticket: idSchema.nullable(),
  packet: z.string().max(11600).nullable(),
  expires: z.number().int(),
  uses: z.number().int().min(0).max(8),
});
const helloSchema = z.object({ agent: z.enum(["codex", "claude"]) }).strict();
const encode = (u: Uint8Array) =>
  btoa(String.fromCharCode(...u))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const decode = (s: string) =>
  Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const random = () => encode(crypto.getRandomValues(new Uint8Array(16)));
const utf8 = new TextEncoder();

const post: Transport = async (message, signal) => {
  const res = await fetch("/api/calibration/relay", {
    method: "POST",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(message),
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    keepalive: message.action === "close" || message.action === "clear",
  });
  if (!res.ok) throw Error("relay");
  return res.json();
};

async function channel(code: string, { send = post, interval = 2000 }: Options) {
  const [room, password, ...rest] = code.trim().split(".");
  if (
    rest.length ||
    !idSchema.safeParse(room).success ||
    !idSchema.safeParse(password).success ||
    encode(decode(room)) !== room ||
    encode(decode(password)) !== password
  )
    throw Error("relay");
  // Only the first half of the pairing code is sent to the relay. The second
  // half is a fresh AES key, held in these closures until the page closes.
  const key = await crypto.subtle.importKey("raw", decode(password), "AES-GCM", false, ["encrypt", "decrypt"]);
  const token = random();
  const aad = (direction: string, ticket: string) => utf8.encode("advisor-v1/" + room + "/" + ticket + "/" + direction);
  async function seal(direction: string, ticket: string, x: unknown) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad(direction, ticket) },
      key,
      utf8.encode(JSON.stringify(x)),
    );
    return encode(iv) + encode(new Uint8Array(cipher));
  }
  async function unseal(direction: string, ticket: string, encoded: string) {
    const data = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: decode(encoded.slice(0, 16)), additionalData: aad(direction, ticket) },
      key,
      decode(encoded.slice(16)),
    );
    return JSON.parse(new TextDecoder().decode(data)) as unknown;
  }
  const call = (action: string, signal: AbortSignal, extra: Record<string, string> = {}) =>
    send({ room, token, action, ...extra }, signal);
  const poll = async (signal: AbortSignal) => stateSchema.parse(await call("poll", signal));
  const cleanup = (ticket?: string) =>
    call(ticket ? "clear" : "close", AbortSignal.timeout(8000), ticket ? { ticket } : {}).catch(() => {});
  async function wait(signal: AbortSignal) {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      }, interval);
      signal.addEventListener("abort", abort, { once: true });
    });
  }
  return { call, poll, wait, cleanup, seal, unseal };
}

// This side has no generic RPC entry point. The local page fixes the agent and
// calls only the numeric calibration advisor after validating the entire input.
export async function hostAdvisor(
  agent: Agent,
  consult: Consult,
  signal: AbortSignal,
  update: (s: HostState, code?: string) => void,
  options: Options = {},
) {
  const code = random() + "." + random();
  const c = await channel(code, options);
  const accepted = new Set<string>();
  let paired = false,
    uses = 0;
  try {
    const opened = z.object({ expires: z.number() }).parse(await c.call("open", signal));
    update({ phase: "waiting", expires: opened.expires, uses }, code);
    for (;;) {
      await c.wait(signal);
      const { phase, ticket, packet, expires } = await c.poll(signal);
      if (!ticket || !packet) continue;
      if (phase === "joining" && !paired) {
        if ((await c.unseal("join", ticket, packet)) !== "connect") throw Error("relay");
        await c.call("answer", signal, { ticket, packet: await c.seal("hello", ticket, { agent }) });
        paired = true;
        update({ phase: "ready", expires, uses });
      } else if (phase === "question" && paired && uses < 8) {
        if (accepted.has(ticket)) throw Error("relay");
        const data = evidenceSchema.parse(await c.unseal("ask", ticket, packet));
        try {
          await c.call("claim", signal, { ticket });
        } catch (error) {
          const now = await c.poll(signal);
          if (now.ticket !== ticket || now.phase === "answered") continue;
          throw error;
        }
        accepted.add(ticket);
        signal.throwIfAborted();
        update({ phase: "thinking", expires, uses: ++uses });
        let answer: Advice | null = null;
        try {
          answer = adviceSchema.parse(await consult(agent, data, signal));
        } catch {
          signal.throwIfAborted();
          // Never forward error text from the CLI (it could contain paths).
        }
        const encrypted = await c.seal("result", ticket, answer);
        try {
          await c.call("answer", signal, { ticket, packet: encrypted });
        } catch (e) {
          // The solver may have paused and cleared this specific request.
          const now = await c.poll(signal);
          if (now.ticket === ticket && now.phase !== "answered") throw e;
        }
        update({ phase: answer ? "ready" : "error", expires, uses });
      } else throw Error("relay");
    }
  } finally {
    await c.cleanup();
  }
}

export async function joinAdvisor(code: string, signal: AbortSignal, options: Options = {}): Promise<RemoteAdvisor> {
  const c = await channel(code, options);
  const lifetime = new AbortController();
  const close = () => {
    lifetime.abort();
    void c.cleanup();
  };
  async function exchange(action: "join" | "ask", data: unknown, outer: AbortSignal) {
    const ticket = random(),
      started = Date.now();
    const sig = AbortSignal.any([outer, lifetime.signal, AbortSignal.timeout(action === "join" ? 35000 : 360000)]);
    try {
      await c.call(action, sig, { ticket, packet: await c.seal(action, ticket, data) });
      for (;;) {
        await c.wait(sig);
        const state = await c.poll(sig);
        if (state.ticket !== ticket) throw Error("relay");
        if (state.phase === "answered" && state.packet) {
          const x = await c.unseal(action === "join" ? "hello" : "result", ticket, state.packet);
          sig.throwIfAborted();
          return { x, expires: state.expires };
        }
        if (state.phase !== "working" && Date.now() - started > 30000) throw Error("relay");
      }
    } finally {
      await c.cleanup(ticket);
    }
  }
  try {
    const { x, expires } = await exchange("join", "connect", signal);
    signal.throwIfAborted();
    const { agent } = helloSchema.parse(x);
    return {
      agent,
      expires,
      close,
      async ask(data, signal) {
        try {
          const { x } = await exchange("ask", evidenceSchema.parse(data), signal);
          if (x === null) throw Error("advisor-failed");
          return adviceSchema.parse(x);
        } catch (e) {
          signal.throwIfAborted();
          if (e instanceof Error && e.message === "advisor-failed") throw e;
          throw Error("relay");
        }
      },
    };
  } catch {
    close();
    throw Error("relay");
  }
}
