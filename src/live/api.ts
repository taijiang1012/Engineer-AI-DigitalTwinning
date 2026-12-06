import { z } from "zod";
import { config } from "../api/client";
import { createMockJob, cancelMockJob, mockStreamFetch } from "./mockServer";
import type { Bridge } from "../api/schema";
const env = z
  .object({
    VITE_LIVE_MOCK_MODE: z.enum(["true", "false"]).optional(),
    VITE_ANALYSIS_API_BASE_URL: z.string().optional(),
  })
  .parse(import.meta.env);
export const liveConfig = {
  mock: env.VITE_LIVE_MOCK_MODE
    ? env.VITE_LIVE_MOCK_MODE === "true"
    : config.mock,
  baseUrl: (env.VITE_ANALYSIS_API_BASE_URL || config.baseUrl).replace(
    /\/$/,
    "",
  ),
};
export function liveToken() {
  return liveConfig.mock
    ? "mock-research-session"
    : sessionStorage.getItem("smartbridge.access-token") || "";
}
export function eventURL(id: string) {
  return new URL(
    liveConfig.baseUrl + "/analyses/" + encodeURIComponent(id) + "/events",
    location.origin,
  ).href;
}
export const streamFetcher: typeof fetch = liveConfig.mock
  ? mockStreamFetch
  : (input, init) => fetch(input, init);
export async function createJob(bridge: Bridge, fail = false) {
  if (liveConfig.mock) return createMockJob(bridge, fail);
  const r = await fetch(liveConfig.baseUrl + "/analyses", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + liveToken(),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      bridgeId: bridge.id,
      length: bridge.length,
      structure: bridge.model,
      engine: "stub",
      failureMode: fail,
    }),
  });
  if (!r.ok) throw new Error(`无法创建任务：HTTP ${r.status}`);
  return z
    .object({
      id: z.string(),
      bridgeId: z.string(),
      createdAt: z.string().datetime(),
    })
    .parse(await r.json());
}
export async function cancelJob(id: string) {
  if (liveConfig.mock) return cancelMockJob(id);
  const r = await fetch(
    liveConfig.baseUrl + "/analyses/" + encodeURIComponent(id) + "/cancel",
    { method: "POST", headers: { Authorization: "Bearer " + liveToken() } },
  );
  if (!r.ok) throw new Error(`取消失败：HTTP ${r.status}`);
}
