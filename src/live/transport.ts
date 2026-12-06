import { SSEDecoder, eventSchema, type ProgressEvent } from "./protocol";
export type Connection =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "closed"
  | "error";
export async function followEvents(options: {
  jobId: string;
  url: string;
  token: string;
  fetcher: typeof fetch;
  lastSequence: () => number;
  terminal: () => boolean;
  onEvent: (e: ProgressEvent) => void;
  onState: (state: Connection, message?: string) => void;
  signal: AbortSignal;
  onReconnectControl: (fn: () => void) => void;
}) {
  let failures = 0,
    forceDrop = false;
  let inner: AbortController | undefined;
  options.onReconnectControl(() => {
    forceDrop = true;
    inner?.abort();
  });
  while (!options.signal.aborted && !options.terminal()) {
    inner = new AbortController();
    const abort = () => inner?.abort();
    options.signal.addEventListener("abort", abort, { once: true });
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      options.onState(failures ? "reconnecting" : "connecting");
      const last = options.lastSequence();
      const response = await options.fetcher(options.url, {
        headers: {
          Accept: "text/event-stream",
          Authorization: "Bearer " + options.token,
          "Last-Event-ID": String(last),
        },
        signal: inner.signal,
      });
      if (!response.ok) {
        if ([400, 401, 403, 404, 409, 422].includes(response.status)) {
          options.onState(
            "error",
            `事件服务返回 ${response.status}。检查任务、权限或 API 设置。`,
          );
          return;
        }
        throw new Error(`HTTP ${response.status}`);
      }
      if (
        !response.headers.get("Content-Type")?.includes("text/event-stream") ||
        !response.body
      )
        throw new Error("Expected a text/event-stream response");
      options.onState("connected");
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      const parser = new SSEDecoder((raw, id) => {
        const e = eventSchema.parse(raw);
        if (id !== String(e.sequence))
          throw new Error("SSE id does not match event sequence");
        options.onEvent(e);
        failures = 0;
      });
      while (!options.signal.aborted && !options.terminal()) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const chunk = await Promise.race([
            reader.read(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                inner?.abort();
                reject(new Error("事件流超时，正在恢复连接"));
              }, 30000);
            }),
          ]);
          if (chunk.done) break;
          parser.push(decoder.decode(chunk.value, { stream: true }));
        } finally {
          clearTimeout(timer);
        }
      }
      if (options.terminal()) {
        options.onState("closed");
        return;
      }
      throw new Error("事件连接已中断");
    } catch (error) {
      if (options.signal.aborted) return;
      failures++;
      options.onState(
        "reconnecting",
        forceDrop
          ? "模拟断线：将从最后已存序号续传。"
          : error instanceof Error
            ? error.message
            : "连接中断",
      );
      forceDrop = false;
    } finally {
      options.signal.removeEventListener("abort", abort);
      try {
        await reader?.cancel();
      } catch {}
    }
    if (options.signal.aborted) return;
    await new Promise<void>((resolve) => {
      const abort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(
        () => {
          options.signal.removeEventListener("abort", abort);
          resolve();
        },
        Math.min(500 * 2 ** Math.min(failures, 4), 8000),
      );
      options.signal.addEventListener("abort", abort, { once: true });
    });
  }
}
