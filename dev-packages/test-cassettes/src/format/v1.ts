import { z } from "zod";
import type { CassetteFile } from "../cassette";

const bodyPayloadSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("empty") }),
  z.object({ kind: z.literal("json"), value: z.unknown().optional() }),
  z.object({ kind: z.literal("text"), value: z.string() }),
  z.object({
    kind: z.literal("base64"),
    value: z.string(),
    contentType: z.string().optional(),
  }),
  z.object({
    kind: z.literal("sse"),
    chunks: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("binary"),
    path: z.string().min(1),
    contentType: z.string().optional(),
    sha256: z.string().length(64),
  }),
]);

const recordedRequestSchema = z.object({
  method: z.string().min(1),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()),
  body: bodyPayloadSchema,
});

const webSocketSideSchema = z.enum(["client", "server"]);

const recordedWebSocketSchema = z.object({
  messages: z.array(
    z.union([
      z.object({ from: webSocketSideSchema, text: z.string() }),
      z.object({ from: webSocketSideSchema, base64: z.string() }),
    ]),
  ),
  close: z.object({
    from: webSocketSideSchema,
    code: z.number().int(),
    reason: z.string(),
  }),
});

const recordedResponseSchema = z.object({
  websocket: recordedWebSocketSchema.optional(),
  streamChunks: z
    .array(
      z.object({
        size: z.number().int().positive(),
        delayMs: z.number().nonnegative(),
        requestFrames: z.number().int().nonnegative().optional(),
      }),
    )
    .optional(),
  status: z.number().int().min(100).max(599),
  statusText: z.string().optional(),
  headers: z.record(z.string(), z.string()),
  body: bodyPayloadSchema,
});

const cassetteEntrySchema = z
  .object({
    id: z.string().min(1),
    matchKey: z.string().min(1),
    callIndex: z.number().int().min(0),
    recordedAt: z.string(),
    request: recordedRequestSchema,
    response: recordedResponseSchema,
  })
  .passthrough();

const cassetteMetaSchema = z
  .object({
    createdAt: z.string(),
  })
  .passthrough();

export const cassetteSchema: z.ZodType<CassetteFile> = z.object({
  version: z.any().optional(), // TODO(luca): Remove after cassettes no longer have this field
  meta: cassetteMetaSchema.optional(),
  entries: z.array(cassetteEntrySchema),
});
