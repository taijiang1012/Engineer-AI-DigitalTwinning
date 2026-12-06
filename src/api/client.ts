import {findProject} from "../projects/store";
import createClient from "openapi-fetch";
import { z } from "zod";
import type { paths } from "./generated";
import {
  bridgeListSchema,
  bridgeSchema,
  twinSchema,
  findingSchema,
  activitySchema,
  type BridgeFilter,
  decisionSchema,
} from "./schema";
import { mockFetch } from "./mock";
const env = z
  .object({
    VITE_MOCK_MODE: z.enum(["true", "false"]).default("true"),
    VITE_API_BASE_URL: z.string().default("/api/v1"),
  })
  .parse(import.meta.env);
export const config = {
  mock: env.VITE_MOCK_MODE === "true",
  baseUrl: env.VITE_API_BASE_URL.replace(/\/$/, ""),
};
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = "request_failed",
  ) {
    super(message);
    this.name = "ApiError";
  }
}
export function getAccessToken() {
  return config.mock
    ? "mock-research-session"
    : sessionStorage.getItem("smartbridge.access-token");
}
export function setAccessToken(token: string) {
  if (token.trim())
    sessionStorage.setItem("smartbridge.access-token", token.trim());
  else sessionStorage.removeItem("smartbridge.access-token");
}
const origin =
  typeof location === "undefined" ? "http://localhost" : location.origin;
// Contract paths include /api/v1; a middleware allows a configurable API mount and attaches runtime auth.
export const client = createClient<paths>({
  baseUrl: origin,
  fetch: config.mock ? mockFetch : fetch,
});
client.use({
  async onRequest({ request }) {
    const token = getAccessToken();
    if (!token)
      throw new ApiError(
        401,
        "Set a research API access token in Connection settings.",
        "authentication_required",
      );
    const path = new URL(request.url);
    const endpoint =
      config.baseUrl + path.pathname.replace(/^\/api\/v1/, "") + path.search;
    const url = new URL(endpoint, origin);
    const headers = new Headers(request.headers);
    headers.set("Authorization", "Bearer " + token);
    return new Request(url, {
      method: request.method,
      headers,
      body:
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : request.body,
      signal: request.signal,
      ...(request.body ? { duplex: "half" } : {}),
    } as RequestInit);
  },
  onError({ error }) {
    if (error instanceof ApiError) return error;
    if (error instanceof DOMException && error.name === "AbortError")
      return error;
    return new ApiError(
      0,
      "Cannot reach the service. Check your connection and retry.",
      "network_error",
    );
  },
});
function result<T>(response: {
  data?: T;
  error?: unknown;
  response: Response;
}): T {
  if (response.error || !response.data) {
    const error = z
      .object({ message: z.string(), code: z.string() })
      .safeParse(response.error);
    throw new ApiError(
      response.response.status,
      error.success
        ? error.data.message
        : "The server response could not be loaded.",
      error.success ? error.data.code : "invalid_response",
    );
  }
  return response.data;
}
function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new ApiError(
      502,
      "The service returned data that does not match the API contract.",
      "invalid_response",
    );
  return parsed.data;
}
export const api = {
  async bridges(filters: BridgeFilter, signal?: AbortSignal) {
    const r = await client.GET("/api/v1/bridges", {
      params: { query: filters },
      signal,
    });
    return validate(bridgeListSchema, result(r));
  },
  async bridge(id: string, signal?: AbortSignal) {
    const project=findProject(id);if(project)return bridgeSchema.parse(project.bridge);
    return validate(
      bridgeSchema,
      result(
        await client.GET("/api/v1/bridges/{id}", {
          params: { path: { id } },
          signal,
        }),
      ),
    );
  },
  async twin(id: string, signal?: AbortSignal) {
    return validate(
      twinSchema,
      result(
        await client.GET("/api/v1/bridges/{id}/twin", {
          params: { path: { id } },
          signal,
        }),
      ),
    );
  },
  async findings(status?: "pending", signal?: AbortSignal) {
    return validate(
      findingSchema.array(),
      result(
        await client.GET("/api/v1/findings", {
          params: { query: { status } },
          signal,
        }),
      ),
    );
  },
  async decide(id: string, body: z.infer<typeof decisionSchema>) {
    return validate(findingSchema,result(await client.POST("/api/v1/findings/{id}/decision",{params:{path:{id}},body})));
  },
  async activity(signal?: AbortSignal) {
    return validate(
      activitySchema.array(),
      result(await client.GET("/api/v1/activity", { signal })),
    );
  },
};
