/**
 * Core cassette types.
 *
 * A cassette captures a series of HTTP request/response pairs and WebSocket
 * connections that can be replayed later. The data structures here are pure and serializable — they
 * carry no behavior, so they round-trip cleanly through the file store.
 */

/**
 * Body discriminated union. Different `kind` values map to different on-disk
 * encodings.
 *
 * Note: `value` on the `json` variant is typed as optional because `unknown`
 * includes `undefined`. In practice a JSON body always has a serialized value
 * (even if that value is `null`). The optional `?` exists only for type
 * compatibility with zod's `z.unknown()` output.
 */
export type BodyPayload =
  | { kind: "empty" }
  | { kind: "json"; value?: unknown }
  | { kind: "text"; value: string }
  | { kind: "base64"; value: string; contentType?: string }
  | { kind: "sse"; chunks: string[] }
  | { kind: "binary"; path: string; contentType?: string; sha256: string };

/**
 * Transient type produced during recording when a body exceeds the external
 * blob threshold. Holds the raw bytes until `stop()` flushes them via the
 * store. Never serialized to disk — the schema does not know about this kind.
 */
export type BinaryDraft = {
  kind: "binary-draft";
  bytes: Uint8Array;
  sha256: string;
  contentType?: string;
};

/** A single recorded request, as it appeared on the wire. */
export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: BodyPayload;
}

/** One WebSocket message, in the order it crossed the cassette server. */
export type WebSocketMessage =
  | { from: "client" | "server"; text: string }
  | { from: "client" | "server"; base64: string };

/** The messages of a WebSocket connection and the side that closed it first. */
export interface RecordedWebSocket {
  messages: WebSocketMessage[];
  close: { from: "client" | "server"; code: number; reason: string };
}

/** A single recorded response, as it appeared on the wire. */
export interface RecordedResponse {
  /** Messages of an accepted WebSocket upgrade (status 101). */
  websocket?: RecordedWebSocket;
  /** Original wire chunk sizes and inter-chunk delays for interactive streams. */
  streamChunks?: Array<{
    size: number;
    delayMs: number;
    /** Complete Connect request frames received before this response chunk. */
    requestFrames?: number;
  }>;
  status: number;
  statusText?: string;
  headers: Record<string, string>;
  body: BodyPayload;
}

/** A normalized request representation used internally for matching. */
export interface NormalizedRequest extends RecordedRequest {
  /** Match key derived from the normalized request (METHOD host/path). */
  matchKey: string;
}

/** One entry in a cassette: a request/response pair plus matching metadata. */
export interface CassetteEntry {
  /** Stable hash-based ID, derived from the normalized request. Useful for diffs. */
  id: string;
  /** The match key (METHOD host/path) used by the default matcher. */
  matchKey: string;
  /** 0-based counter for repeated calls to the same match key. */
  callIndex: number;
  /** ISO-8601 timestamp recorded for human reference; not used for matching. */
  recordedAt: string;
  request: RecordedRequest;
  response: RecordedResponse;
}

/** Optional metadata attached to a cassette file. */
export interface CassetteMeta {
  /** ISO-8601 timestamp when the cassette was first created. */
  createdAt: string;
}

/**
 * The full cassette file shape.
 *
 * The `version` field is required and stamps the on-disk format. Increment it
 * (and add a migration in src/format/migrate.ts) when the schema changes
 * incompatibly.
 */
export interface CassetteFile {
  meta?: CassetteMeta;
  entries: CassetteEntry[];
}

/** The three execution modes used by the cassette server. */
export type CassetteMode = "replay" | "record" | "passthrough";
