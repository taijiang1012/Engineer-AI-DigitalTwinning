import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync } from "node:fs";
import { advisorRelay } from "../worker/advisorRelay.js";
import type { Transport } from "../src/calibration/relay";

// Exercise the worker's actual SQL statements with an isolated database.
export function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("drizzle/0000_advisor_sessions.sql", "utf8"));
  const d1 = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      return {
        bind: (...args: SQLInputValue[]) => ({
          run: () => ({ meta: stmt.run(...args) }),
          first: () => stmt.get(...args),
        }),
      };
    },
    batch(stmts: { run(): unknown }[]) {
      return stmts.map((s) => s.run());
    },
  };
  const messages: Record<string, string>[] = [];
  const origin = "https://bridge.invalid";
  async function handle(body: Record<string, string>, source = origin) {
    const r = new Request(origin + "/api/calibration/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json", origin: source },
      body: JSON.stringify(body),
    });
    return advisorRelay(r, d1, (req: Request) => req.json());
  }
  const send: Transport = async (body, signal) => {
    signal.throwIfAborted();
    messages.push(body);
    const res = await handle(body);
    if (!res.ok) throw Error("relay " + res.status);
    return res.json();
  };
  return { db, send, handle, messages, interval: 5 };
}
