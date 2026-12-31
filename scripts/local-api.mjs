import { readFileSync } from "node:fs";
import { apiRoutes } from "../worker/api.js";

// Only implement the D1 methods used by advisorRelay, with one database per server.
function relayDatabase(server) {
  const DatabaseSync = process.getBuiltinModule?.("node:sqlite")?.DatabaseSync;
  if (!DatabaseSync) return undefined; // The worker responds with 503 on Node 20.
  const db = new DatabaseSync(":memory:");
  server.httpServer?.once("close", () => db.close());
  db.exec(readFileSync(new URL("../drizzle/0000_advisor_sessions.sql", import.meta.url), "utf8"));
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        bind: (...args) => ({
          run: () => ({ meta: stmt.run(...args) }),
          first: () => stmt.get(...args),
        }),
      };
    },
    batch: (statements) => statements.map((stmt) => stmt.run()),
  };
}

function install(server) {
  // Explicit server-only environment variables, never injected into the Vite client.
  // A key alone does not enable a trial. The UI still requires an access code.
  const { GEMINI_API_KEY, SMARTBRIDGE_TRIAL_CODE, GEMINI_MODEL } = process.env;
  const env = { DB: relayDatabase(server), GEMINI_API_KEY, SMARTBRIDGE_TRIAL_CODE, GEMINI_MODEL };
  server.middlewares.use(async (req, res, next) => {
    const route = apiRoutes.get(req.url.split("?", 1)[0]);
    if (!route) return next();
    const { host, origin = "", "content-type": type = "" } = req.headers;
    if (!/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(host) ||
        !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const url = new URL(req.url, `${req.socket.encrypted ? "https" : "http"}://${host}`);
      const request = new Request(url, {
        method: req.method,
        headers: { origin, "content-type": type },
        // The worker can stop reading oversized bodies without closing the response socket.
        body: req.method === "POST" ? req.iterator({ destroyOnReturn: false }) : undefined,
        duplex: "half",
      });
      const response = await route(request, env, url);
      if (!req.readableEnded) req.resume();
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      next(error);
    }
  });
}

// Vite merges CLI overrides (including npm run dev's --host) before this hook.
const loopback = (host) => host === "localhost" ? host : "127.0.0.1";
export const localApi = {
  name: "smartbridge-local-api",
  apply: "serve",
  config({ server, preview }) {
    return {
      server: { host: loopback(server?.host) },
      preview: { host: loopback(preview?.host ?? server?.host) },
    };
  },
  configureServer: install,
  configurePreviewServer: install,
};
