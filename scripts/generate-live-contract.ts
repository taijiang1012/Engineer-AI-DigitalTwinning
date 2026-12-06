import fs from "node:fs";
import { z } from "zod";
import { eventSchema } from "../src/live/protocol";
const path = "openapi/openapi.json",
  spec = JSON.parse(fs.readFileSync(path, "utf8"));
const schema = z.toJSONSchema(eventSchema);
delete schema.$schema;
spec.components.schemas.ProgressEvent = schema;
spec.components.schemas.LiveJobRequest = {
  type: "object",
  additionalProperties: false,
  required: ["bridgeId", "engine"],
  properties: {
    bridgeId: { type: "string" },
    engine: { type: "string", enum: ["stub"] },
    length: {
      type: "number",
      exclusiveMinimum: 10,
      maximum: 1000,
      default: 151,
    },
    structure: {
      type: "string",
      enum: ["arch", "girder", "concrete", "truss"],
      default: "arch",
    },
    failureMode: { type: "boolean", default: false },
  },
};
spec.components.schemas.LiveJob = {
  type: "object",
  required: ["id", "bridgeId", "createdAt", "status", "engine"],
  properties: {
    id: { type: "string" },
    bridgeId: { type: "string" },
    createdAt: { type: "string", format: "date-time" },
    status: {
      type: "string",
      enum: ["running", "done", "failed", "cancelled"],
    },
    engine: { type: "string", enum: ["stub"] },
    sequence: { type: "integer" },
    progress: { type: "number", minimum: 0, maximum: 1 },
  },
};
const error = {
  description: "Request could not be completed",
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/Error" } },
  },
};
spec.paths["/api/v1/analyses/{jobId}/events"] = {
  get: {
    operationId: "streamAnalysisEvents",
    summary: "Stream persisted modeling and solver events",
    description:
      "Authenticated text/event-stream. Each progress frame has id equal to sequence. Reconnect with Last-Event-ID (or after) to receive only greater sequence numbers. Durable terminal events close the stream after backlog. A disconnected client does not pause the job. The supplied sidecar implements only the stub engine.",
    parameters: [
      { name: "jobId", in: "path", required: true, schema: { type: "string" } },
      {
        name: "Last-Event-ID",
        in: "header",
        schema: { type: "string", pattern: "^[0-9]+$" },
      },
      {
        name: "after",
        in: "query",
        schema: { type: "integer", minimum: 0, default: 0 },
      },
    ],
    responses: {
      200: {
        description:
          "SSE progress events. data contains a ProgressEvent JSON object; comments are heartbeat frames.",
        content: {
          "text/event-stream": {
            schema: { type: "string" },
            example:
              'id: 1\nevent: progress\ndata: {"jobId":"job-1","sequence":1,"step":"geometry","progress":0,"timestamp":"2026-11-15T12:00:00.000Z","type":"job.status","message":"Started","payload":{"status":"running"}}\n\n',
          },
        },
      },
      401: error,
      403: error,
      404: error,
      409: error,
      422: error,
    },
  },
};
const create = spec.paths["/api/v1/analyses"].post;
create.requestBody.content["application/json"].schema = {
  oneOf: [
    { $ref: "#/components/schemas/AnalysisRequest" },
    { $ref: "#/components/schemas/LiveJobRequest" },
  ],
};
create.responses["202"].content["application/json"].schema = {
  oneOf: [
    { $ref: "#/components/schemas/AnalysisJob" },
    { $ref: "#/components/schemas/LiveJob" },
  ],
};
create.description =
  "The independent SSE sidecar implements the LiveJobRequest/stub branch. Other solver engines and the analysis wizard remain reserved.";
spec.components.schemas.LiveServiceError = {
  type: "object",
  required: ["detail"],
  properties: {
    detail: {
      oneOf: [
        { type: "string" },
        {
          type: "array",
          items: { type: "object", additionalProperties: true },
        },
      ],
    },
  },
};
for (const status of [401, 403, 404, 409, 422])
  spec.paths["/api/v1/analyses/{jobId}/events"].get.responses[status].content[
    "application/json"
  ].schema = { $ref: "#/components/schemas/LiveServiceError" };
spec.paths["/api/v1/analyses/{jobId}"].get.responses["200"].content[
  "application/json"
].schema = {
  anyOf: [
    { $ref: "#/components/schemas/AnalysisJob" },
    { $ref: "#/components/schemas/LiveJob" },
  ],
};
spec.paths["/api/v1/analyses/{jobId}/cancel"].post.responses["200"].content[
  "application/json"
].schema = {
  anyOf: [
    { $ref: "#/components/schemas/AnalysisJob" },
    {
      type: "object",
      required: ["status"],
      properties: {
        status: { type: "string", enum: ["done", "failed", "cancelled"] },
      },
    },
  ],
};
spec.info.version = "1.1.0-live-events";
spec.info.description =
  "Bridge/review mock API plus live event contract. Separate FastAPI sidecar provides durable authenticated stub jobs and SSE. Browser mock uses the same event schema/wire format. Simulated results are never finite-element results.";
fs.writeFileSync(path, JSON.stringify(spec, null, 2) + "\n");
