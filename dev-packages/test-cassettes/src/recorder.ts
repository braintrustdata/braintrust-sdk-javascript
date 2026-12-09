import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  request as httpRequest,
  type Server,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as http2Connect } from "node:http2";
import type { Duplex, Readable } from "node:stream";
import type { AddressInfo } from "node:net";
import { setImmediate } from "node:timers/promises";
import type {
  BodyPayload,
  CassetteFile,
  CassetteEntry,
  CassetteMode,
  RecordedRequest,
  RecordedResponse,
  WebSocketMessage,
} from "./cassette";
import { trackConnectRequest } from "./internal/connect-request";
import { AggregateCassetteMissError, CassetteMissError } from "./errors";
import { applyFilters } from "./normalizer";
import type { FilterSpec } from "./normalizer";
import { asNormalized } from "./matcher";
import type { MatchCandidate, Matcher } from "./matcher";
import { createDefaultMatcher } from "./matcher/default";
import { applyRequestRedaction, applyResponseRedaction } from "./redactor";
import type { RedactionSpec } from "./redactor";
import type {
  BodyOrDraft,
  RecordedRequestOrDraft,
  RecordedResponseOrDraft,
} from "./http";
import {
  buildResponse,
  recordRequest,
  recordRequestDraft,
  recordResponseDraft,
} from "./http";
import { decodeBody, encodeBinaryDraft } from "./serializer";
import type { CassetteStore } from "./store";
import type { WebSocket } from "ws";
import {
  proxyWebSocket,
  rejectUpgrade,
  replayWebSocket,
  toWebSocketUrl,
} from "./websocket";

const DEFAULT_EXTERNAL_BLOB_THRESHOLD = 65536;

export type RequestUrlMatcher = string | RegExp;
export type IgnoredRequestMatcher = RequestUrlMatcher;
export type StreamingRequestMatcher =
  | RequestUrlMatcher
  | {
      url: RequestUrlMatcher;
      httpVersion?: "1.1" | "2";
      requestFraming?: "connect";
    };

// ---- Internal draft types ------------------------------------------------

type CassetteEntryDraft = Omit<CassetteEntry, "request" | "response"> & {
  request: RecordedRequestOrDraft;
  response: RecordedResponseOrDraft;
};

// ---- Per-cassette server context -----------------------------------------

interface CassetteContext {
  // Static config (set at server creation time, never mutated)
  name: string;
  mode: CassetteMode;
  store: CassetteStore;
  matcher: Matcher;
  filters: FilterSpec | undefined;
  redact: RedactionSpec;
  ignoredRequests: IgnoredRequestMatcher[] | undefined;
  streamingRequests: StreamingRequestMatcher[] | undefined;
  threshold: number | false;
  inlineRequestBodies: boolean;
  onMiss: ((req: RecordedRequest) => void) | undefined;

  // Per-run mutable state (reset on each start)
  candidates: MatchCandidate[];
  callCounts: Map<string, number>;
  // A slot stays undefined while its WebSocket session is open, and when the
  // session fails before it has a response.
  newEntries: Array<CassetteEntryDraft | undefined>;
  misses: CassetteMissError[];
}

function matchesUrlMatcher(url: string, matcher: RequestUrlMatcher): boolean {
  return typeof matcher === "string" ? url === matcher : matcher.test(url);
}

function isIgnoredRequest(
  url: string,
  ignoredRequests: IgnoredRequestMatcher[] | undefined,
): boolean {
  if (!ignoredRequests || ignoredRequests.length === 0) return false;
  return ignoredRequests.some((matcher) => matchesUrlMatcher(url, matcher));
}

// ---- Per-request handlers -------------------------------------------------

async function handleCassetteRequest(
  ctx: CassetteContext,
  request: Request,
  getRealResponse: () => Promise<Response>,
): Promise<Response> {
  if (isIgnoredRequest(request.url, ctx.ignoredRequests)) {
    return new Response(null, { status: 204 });
  }

  switch (ctx.mode) {
    case "replay": {
      const recorded = await recordRequest(
        request,
        ctx.inlineRequestBodies ? false : ctx.threshold,
      );
      return handleReplay(ctx, recorded);
    }
    case "record": {
      const draft = await recordRequestDraft(
        request,
        ctx.inlineRequestBodies ? false : ctx.threshold,
      );
      return handleRecord(ctx, getRealResponse, draft);
    }
    case "passthrough":
      return getRealResponse();
  }
}

async function handleReplayWithoutRequestBody(
  ctx: CassetteContext,
  req: IncomingMessage,
  res: ServerResponse,
  upstreamUrl: string,
  requestFraming?: "connect",
): Promise<void> {
  // Some duplex APIs keep the request body open while waiting for response
  // messages. For opted-in URLs, replay can respond immediately because the
  // cassette match is configured to ignore the request body.
  const tracker =
    requestFraming === "connect" ? trackConnectRequest(req) : undefined;
  const onClose = () => tracker?.dispose();
  res.on("close", onClose);
  req.resume();
  try {
    const response = await handleReplay(
      ctx,
      {
        method: req.method ?? "GET",
        url: upstreamUrl,
        headers: headersToRecord(req.headers),
        body: { kind: "empty" },
      },
      tracker?.waitFor,
    );
    await writeFetchResponse(res, response);
  } finally {
    res.off("close", onClose);
    tracker?.dispose();
  }
}

async function handleStreamingRecord(
  ctx: CassetteContext,
  req: IncomingMessage,
  res: ServerResponse,
  upstreamUrl: string,
  httpVersion: "1.1" | "2",
  requestFraming?: "connect",
): Promise<void> {
  const upstream = new URL(upstreamUrl);
  const responseChunks: Buffer[] = [];
  const streamChunks: NonNullable<RecordedResponse["streamChunks"]> = [];
  const tracker =
    requestFraming === "connect" ? trackConnectRequest(req) : undefined;
  let lastChunkAt = performance.now();
  let responseHeaders: IncomingHttpHeaders = {};
  let responseStatus = 502;
  let responseStatusText: string | undefined;
  const session =
    httpVersion === "2" ? http2Connect(upstream.origin) : undefined;

  try {
    await new Promise<void>((resolve, reject) => {
      const headers = headersForProxy(req.headers);
      const upstreamReq = session
        ? session.request({
            ...headers,
            ":method": req.method,
            ":path": upstream.pathname + upstream.search,
          })
        : (upstream.protocol === "https:" ? httpsRequest : httpRequest)(
            upstream,
            {
              method: req.method,
              headers,
            },
          );

      let settled = false;
      const settle = (err?: unknown) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      session?.on("error", settle);
      req.on("aborted", () => upstreamReq.destroy());
      req.on("error", (err) => upstreamReq.destroy(err));
      res.on("close", () => {
        if (!res.writableEnded) {
          upstreamReq.destroy();
          settle(new Error("Streaming cassette client disconnected"));
        }
      });
      upstreamReq.on("error", settle);

      const captureResponse = (stream: Readable) => {
        // Forward each chunk immediately: bidirectional providers can wait for
        // tool results before they send the rest of the response.
        res.writeHead(responseStatus, headersForProxy(responseHeaders));
        stream.on("data", (chunk) => {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          const now = performance.now();
          streamChunks.push({
            size: bytes.length,
            delayMs: Math.round(now - lastChunkAt),
            ...(tracker ? { requestFrames: tracker.frames } : {}),
          });
          lastChunkAt = now;
          responseChunks.push(bytes);
        });
        stream.on("end", () => settle());
        stream.on("error", settle);
        stream.pipe(res);
      };

      if ("session" in upstreamReq) {
        upstreamReq.on("response", (headers) => {
          responseStatus = Number(headers[":status"] ?? 502);
          responseHeaders = headersToRecord(headers);
          captureResponse(upstreamReq);
        });
      } else {
        upstreamReq.on("response", (upstreamRes: IncomingMessage) => {
          responseHeaders = upstreamRes.headers;
          responseStatus = upstreamRes.statusCode ?? 502;
          responseStatusText = upstreamRes.statusMessage;
          captureResponse(upstreamRes);
        });
      }
      req.pipe(upstreamReq);
    });

    pushStreamingEntry(ctx, {
      requestHeaders: req.headers,
      requestMethod: req.method ?? "GET",
      responseBody: Buffer.concat(responseChunks),
      streamChunks,
      responseHeaders,
      responseStatus,
      responseStatusText,
      upstreamUrl,
    });
  } finally {
    tracker?.dispose();
    session?.destroy();
  }
}

function pushStreamingEntry(
  ctx: CassetteContext,
  args: {
    requestHeaders: Record<string, number | string | string[] | undefined>;
    requestMethod: string;
    responseBody: Uint8Array;
    streamChunks: NonNullable<RecordedResponse["streamChunks"]>;
    responseHeaders: Record<string, number | string | string[] | undefined>;
    responseStatus: number;
    responseStatusText?: string;
    upstreamUrl: string;
  },
): RecordedResponseOrDraft {
  const recorded: RecordedRequestOrDraft = {
    method: args.requestMethod,
    url: args.upstreamUrl,
    headers: headersToRecord(args.requestHeaders),
    body: { kind: "empty" },
  };
  const captured: RecordedResponseOrDraft = {
    streamChunks: args.streamChunks,
    status: args.responseStatus,
    ...(args.responseStatusText ? { statusText: args.responseStatusText } : {}),
    headers: headersToRecord(args.responseHeaders),
    // Preserve wire bytes. Some Connect endpoints label binary protobuf
    // streams as text/event-stream, which cannot be decoded as UTF-8 SSE.
    body: args.responseBody.length
      ? encodeBinaryDraft(
          args.responseBody,
          headerValue(args.responseHeaders["content-type"]),
        )
      : { kind: "empty" },
  };

  reserveRecordEntry(ctx, recorded)(captured);
  return captured;
}

/** Find the recorded entry for a request, or record a miss for `stop()`. */
function findReplayMatch(
  ctx: CassetteContext,
  recorded: RecordedRequest,
): CassetteEntry | CassetteMissError {
  const filtered = asNormalized(applyFilters(recorded, ctx.filters));
  const matchKey = filtered.matchKey;
  const callIndex = bumpCallCount(ctx, matchKey);

  const sameKey = ctx.candidates.filter(
    (c) => c.filtered.matchKey === matchKey,
  );
  const match = ctx.matcher.findMatch(filtered, sameKey, callIndex);
  if (match) return match;

  ctx.onMiss?.(recorded);
  const error = new CassetteMissError({
    request: recorded,
    cassetteName: ctx.name,
    matchKey,
  });
  ctx.misses.push(error);
  return error;
}

/**
 * Redact and filter a WebSocket message the way recorded entries and HTTP
 * request bodies are, so replay can compare it with the recorded message.
 */
function normalizeWebSocketMessage(
  ctx: CassetteContext,
  request: RecordedRequest,
  message: WebSocketMessage,
): string {
  const [redacted] = applyResponseRedaction(
    {
      status: 101,
      headers: {},
      body: { kind: "empty" },
      websocket: {
        messages: [message],
        close: { from: "client", code: 1000, reason: "" },
      },
    },
    ctx.redact,
  ).websocket!.messages;
  if (!redacted || !("text" in redacted)) return JSON.stringify(redacted);
  let value: unknown;
  try {
    value = JSON.parse(redacted.text);
  } catch {
    return JSON.stringify(redacted);
  }
  const { body } = applyFilters(
    { ...request, body: { kind: "json", value } },
    ctx.filters,
  );
  return JSON.stringify(body);
}

function handleReplay(
  ctx: CassetteContext,
  recorded: RecordedRequest,
  waitForRequestFrames?: (count: number) => Promise<void>,
): Promise<Response> {
  const match = findReplayMatch(ctx, recorded);
  if (match instanceof CassetteMissError) {
    return Promise.resolve(
      new Response(JSON.stringify({ error: match.message }), {
        status: 599,
        headers: { "content-type": "application/json" },
      }),
    );
  }

  return buildResponse(match.response, {
    store: ctx.store,
    name: ctx.name,
    waitForRequestFrames,
  });
}

async function handleRecord(
  ctx: CassetteContext,
  getRealResponse: () => Promise<Response>,
  recorded: RecordedRequestOrDraft,
): Promise<Response> {
  const realResponse = await getRealResponse();
  const captured: RecordedResponseOrDraft = await recordResponseDraft(
    realResponse,
    ctx.threshold,
  );

  reserveRecordEntry(ctx, recorded)(captured);
  return buildResponse(captured, {
    store: ctx.store,
    name: ctx.name,
  });
}

/**
 * Reserve the next cassette entry for `recorded` and return a function that
 * fills it with the response. WebSocket sessions reserve their entry at the
 * upgrade, so overlapping sessions keep the order in which they opened, which
 * is the order that replay matches them in.
 */
function reserveRecordEntry(
  ctx: CassetteContext,
  recorded: RecordedRequestOrDraft,
): (captured: RecordedResponseOrDraft) => void {
  const filtered = asNormalized(applyFilters(recorded, ctx.filters));
  const matchKey = filtered.matchKey;
  const callIndex = bumpCallCount(ctx, matchKey);
  const id = makeEntryId(matchKey, callIndex, filtered.body);
  const recordedAt = new Date().toISOString();
  const request = applyRequestRedaction(recorded, ctx.redact);
  const slot = ctx.newEntries.push(undefined) - 1;

  return (captured) => {
    ctx.newEntries[slot] = {
      id,
      matchKey,
      callIndex,
      recordedAt,
      request,
      response: applyResponseRedaction(
        captured,
        ctx.redact,
      ) as RecordedResponseOrDraft,
    };
  };
}

// ---- Per-run state helpers -----------------------------------------------

function resetContext(ctx: CassetteContext): void {
  ctx.candidates = [];
  ctx.callCounts.clear();
  ctx.newEntries.length = 0;
  ctx.misses.length = 0;
}

async function loadCandidates(ctx: CassetteContext): Promise<void> {
  const cassette = await ctx.store.load(ctx.name);
  if (!cassette) {
    ctx.candidates = [];
    return;
  }
  ctx.candidates = cassette.entries.map((entry) => {
    const filtered = applyFilters(entry.request, ctx.filters);
    return { entry, filtered: asNormalized(filtered) };
  });
}

async function persistIfRecord(ctx: CassetteContext): Promise<void> {
  if (ctx.mode !== "record") return;
  const flushedEntries = await Promise.all(
    ctx.newEntries
      .filter((e) => e !== undefined)
      .map((e) => flushEntry(e, ctx.store, ctx.name)),
  );
  // Preserve the original createdAt when re-recording an existing cassette.
  let createdAt = new Date().toISOString();
  try {
    const existing = await ctx.store.load(ctx.name);
    if (existing?.meta?.createdAt) createdAt = existing.meta.createdAt;
  } catch {
    // Ignore load errors (corrupt file, version mismatch) — stamp fresh.
  }
  const cassette: CassetteFile = {
    meta: { createdAt },
    entries: flushedEntries,
  };
  await ctx.store.save(ctx.name, cassette);
}

function throwFirstMiss(ctx: CassetteContext): void {
  if (ctx.misses.length > 1) {
    throw new AggregateCassetteMissError([...ctx.misses]);
  }
  const miss = ctx.misses[0];
  if (miss !== undefined) throw miss;
}

function bumpCallCount(ctx: CassetteContext, matchKey: string): number {
  const current = ctx.callCounts.get(matchKey) ?? 0;
  ctx.callCounts.set(matchKey, current + 1);
  return current;
}

// ---- Blob flush helpers --------------------------------------------------

async function flushBody(
  body: BodyOrDraft,
  store: CassetteStore,
  name: string,
): Promise<BodyPayload> {
  if (body.kind !== "binary-draft") return body;
  if (!store.saveBlob) {
    throw new Error(
      "Cannot record external binary blobs: the store does not implement saveBlob. " +
        "Use createJsonFileStore.",
    );
  }
  const path = await store.saveBlob(name, body.bytes);
  const result: BodyPayload = { kind: "binary", path, sha256: body.sha256 };
  if (body.contentType) result.contentType = body.contentType;
  return result;
}

async function flushEntry(
  draft: CassetteEntryDraft,
  store: CassetteStore,
  name: string,
): Promise<CassetteEntry> {
  const [reqBody, resBody] = await Promise.all([
    flushBody(draft.request.body, store, name),
    flushBody(draft.response.body, store, name),
  ]);
  return {
    ...draft,
    request: { ...draft.request, body: reqBody },
    response: { ...draft.response, body: resBody },
  };
}

function makeEntryId(
  matchKey: string,
  callIndex: number,
  body: BodyPayload,
): string {
  const raw = `${matchKey}\n${callIndex}\n${JSON.stringify(body)}`;
  return createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

// ---- Public API -----------------------------------------------------------

export interface CassetteServerRoute {
  /**
   * Local path prefix that maps to `upstreamOrigin`.
   * Example: `{ prefix: "/openai", upstreamOrigin: "https://api.openai.com" }`
   * maps `/openai/v1/chat/completions` to
   * `https://api.openai.com/v1/chat/completions` for matching and recording.
   */
  prefix: string;
  /** Original provider origin to record in the cassette and proxy to in record mode. */
  upstreamOrigin: string;
}

export interface CassetteServerOptions {
  /** Logical cassette name. Maps to a path under the store's root directory. */
  name: string;
  /** Execution mode. Defaults to `'replay'`. */
  mode?: CassetteMode;
  /** Storage backend for cassette JSON and binary sidecars. */
  store: CassetteStore;
  /** Filter spec (matching-only normalization). */
  filters?: FilterSpec;
  /** Keep large request bodies inline so matching filters can normalize their bytes. */
  inlineRequestBodies?: boolean;
  /** Redaction spec for what gets persisted to disk. Defaults to paranoid. */
  redact?: RedactionSpec;
  /**
   * Full request URLs or URL regexes whose request body should not be consumed
   * before recording/replay. This is intended for duplex streaming APIs where
   * the request body can stay open while the client waits for a response.
   *
   * Matching requests are recorded with an empty request body. Pair this with
   * a filter that normalizes the same request body to `{ kind: "empty" }`.
   */
  streamingRequests?: StreamingRequestMatcher[];
  /**
   * Full request URLs to answer with an empty 204 and exclude from recording
   * and replay matching. This is intended for background telemetry endpoints
   * that are nondeterministic and irrelevant to the scenario under test.
   */
  ignoredRequests?: IgnoredRequestMatcher[];
  /** Hook fired when `replay` mode encounters a miss. Called before the error throws. */
  onMiss?: (req: RecordedRequest) => void;
  /** Routes served by the local cassette server. */
  routes: CassetteServerRoute[];
  /** Host for the local server. Defaults to 127.0.0.1. */
  host?: string;
  /** Port for the local server. Defaults to an ephemeral port. */
  port?: number;
}

export interface CassetteServer {
  readonly name: string;
  readonly mode: CassetteMode;
  /** Local server URL after `start()` has completed. */
  readonly url: string;
  start(): Promise<void>;
  stop(): Promise<void>;
}

function createContext(options: CassetteServerOptions): CassetteContext {
  return {
    name: options.name,
    mode: options.mode ?? "replay",
    store: options.store,
    matcher: createDefaultMatcher(),
    filters: options.filters,
    redact: options.redact ?? "paranoid",
    ignoredRequests: options.ignoredRequests,
    streamingRequests: options.streamingRequests,
    threshold: DEFAULT_EXTERNAL_BLOB_THRESHOLD,
    inlineRequestBodies: options.inlineRequestBodies ?? false,
    onMiss: options.onMiss,
    candidates: [],
    callCounts: new Map(),
    newEntries: [],
    misses: [],
  };
}

/**
 * Create a local HTTP cassette server. Callers point SDK/provider base URLs at
 * route prefixes on `server.url`; requests are matched and persisted using the
 * original provider URL reconstructed from the configured route. WebSocket
 * upgrades on a route are recorded with their messages and replayed in order.
 */
export function createCassetteServer(
  options: CassetteServerOptions,
): CassetteServer {
  const ctx = createContext(options);
  const routes = normalizeRoutes(options.routes);
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;

  let server: Server | undefined;
  let serverUrl: string | undefined;
  let started = false;
  const pendingRequests = new Set<Promise<void>>();
  const sockets = new Set<WebSocket>();

  async function handleIncoming(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const upstreamUrl = resolveUpstreamUrl(req, routes);
    if (!upstreamUrl) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "No cassette route matched request" }));
      return;
    }

    const streamingRequest = ctx.streamingRequests?.find((matcher) =>
      matchesUrlMatcher(
        upstreamUrl,
        typeof matcher === "object" && "url" in matcher ? matcher.url : matcher,
      ),
    );
    if (streamingRequest) {
      const options =
        typeof streamingRequest === "object" && "url" in streamingRequest
          ? streamingRequest
          : undefined;
      if (ctx.mode === "replay") {
        await handleReplayWithoutRequestBody(
          ctx,
          req,
          res,
          upstreamUrl,
          options?.requestFraming,
        );
        return;
      }
      if (ctx.mode === "record") {
        await handleStreamingRecord(
          ctx,
          req,
          res,
          upstreamUrl,
          options?.httpVersion ?? "1.1",
          options?.requestFraming,
        );
        return;
      }
    }

    const request = await incomingMessageToRequest(req, upstreamUrl);
    const response = await handleCassetteRequest(ctx, request, () => {
      return globalThis.fetch(request);
    });
    await writeFetchResponse(res, response);
  }

  async function handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    const upstreamUrl = resolveUpstreamUrl(req, routes);
    if (!upstreamUrl) {
      rejectUpgrade(
        socket,
        404,
        { "content-type": "application/json" },
        Buffer.from(
          JSON.stringify({ error: "No cassette route matched request" }),
        ),
      );
      return;
    }
    const recorded: RecordedRequest = {
      method: "GET",
      url: toWebSocketUrl(upstreamUrl),
      headers: headersToRecord(req.headers),
      body: { kind: "empty" },
    };

    if (ctx.mode === "replay") {
      const match = findReplayMatch(ctx, recorded);
      if (match instanceof CassetteMissError) {
        rejectUpgrade(
          socket,
          599,
          { "content-type": "application/json" },
          Buffer.from(JSON.stringify({ error: match.message })),
        );
        return;
      }
      if (!match.response.websocket) {
        rejectUpgrade(
          socket,
          match.response.status,
          match.response.headers,
          await decodeBody(match.response.body, ctx),
        );
        return;
      }
      await replayWebSocket(
        req,
        socket,
        head,
        match.response,
        sockets,
        (message) => normalizeWebSocketMessage(ctx, recorded, message),
        (reason) =>
          ctx.misses.push(
            new CassetteMissError({
              request: recorded,
              cassetteName: ctx.name,
              matchKey: match.matchKey,
              message:
                `WebSocket ${match.matchKey} in cassette "${ctx.name}" ${reason}. ` +
                `Re-run with mode='record' to capture this interaction.`,
            }),
          ),
      );
      return;
    }

    const record =
      ctx.mode === "record" ? reserveRecordEntry(ctx, recorded) : undefined;
    const response = await proxyWebSocket(
      req,
      socket,
      head,
      recorded.url,
      sockets,
    );
    record?.(response);
  }

  function track(work: Promise<void>): void {
    pendingRequests.add(work);
    work.finally(() => pendingRequests.delete(work));
  }

  async function closeServer(): Promise<void> {
    const activeServer = server;
    if (!activeServer) return;
    await new Promise<void>((resolve, reject) => {
      activeServer.close((err) => (err ? reject(err) : resolve()));
    });
    server = undefined;
    serverUrl = undefined;
  }

  return {
    get name() {
      return ctx.name;
    },
    get mode() {
      return ctx.mode;
    },
    get url() {
      if (!serverUrl) {
        throw new Error(
          `Cassette server "${ctx.name}" has not been started yet.`,
        );
      }
      return serverUrl;
    },

    async start() {
      if (started) {
        throw new Error(
          `Cassette server "${ctx.name}" is already started. Call stop() before starting again.`,
        );
      }

      resetContext(ctx);
      await loadCandidates(ctx);

      server = createServer((req, res) => {
        const work = handleIncoming(req, res).catch((err: unknown) => {
          if (!res.headersSent) {
            res.writeHead(500, { "content-type": "application/json" });
          }
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        });
        track(work);
      });
      server.on("upgrade", (req: IncomingMessage, socket: Duplex, head) => {
        socket.on("error", () => {});
        track(
          handleUpgrade(req, socket, head).catch((err: unknown) =>
            rejectUpgrade(
              socket,
              500,
              { "content-type": "application/json" },
              Buffer.from(
                JSON.stringify({
                  error: err instanceof Error ? err.message : String(err),
                }),
              ),
            ),
          ),
        );
      });

      await new Promise<void>((resolve, reject) => {
        server!.once("error", reject);
        server!.listen(port, host, () => {
          server!.off("error", reject);
          resolve();
        });
      });

      const address = server.address() as AddressInfo;
      serverUrl = `http://${host}:${address.port}`;
      started = true;
    },

    async stop() {
      if (!started) return;
      started = false;
      try {
        // Open WebSockets keep the server from closing.
        for (const socket of sockets) socket.terminate();
        await closeServer();
        await Promise.all([...pendingRequests]);
        await persistIfRecord(ctx);
        throwFirstMiss(ctx);
      } finally {
        await closeServer();
      }
    },
  };
}

function normalizeRoutes(
  routes: CassetteServerRoute[],
): Array<{ prefix: string; upstreamOrigin: string }> {
  return routes
    .map((route) => ({
      prefix: normalizePrefix(route.prefix),
      upstreamOrigin: route.upstreamOrigin.replace(/\/+$/, ""),
    }))
    .sort((a, b) => b.prefix.length - a.prefix.length);
}

function normalizePrefix(prefix: string): string {
  const normalized = `/${prefix.replace(/^\/+/, "").replace(/\/+$/, "")}`;
  return normalized === "/" ? "" : normalized;
}

function resolveUpstreamUrl(
  req: IncomingMessage,
  routes: Array<{ prefix: string; upstreamOrigin: string }>,
): string | null {
  const localUrl = new URL(
    req.url ?? "/",
    `http://${req.headers.host ?? "127.0.0.1"}`,
  );

  for (const route of routes) {
    if (
      localUrl.pathname === route.prefix ||
      localUrl.pathname.startsWith(`${route.prefix}/`)
    ) {
      const suffix = localUrl.pathname.slice(route.prefix.length) || "/";
      return `${route.upstreamOrigin}${suffix}${localUrl.search}`;
    }
  }

  return null;
}

async function incomingMessageToRequest(
  req: IncomingMessage,
  upstreamUrl: string,
): Promise<Request> {
  const method = req.method ?? "GET";
  const init: RequestInit = {
    method,
    headers: sanitizeIncomingHeaders(req.headers),
  };
  if (method !== "GET" && method !== "HEAD") {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    init.body = Buffer.concat(chunks);
  }
  return new Request(upstreamUrl, init);
}

function sanitizeIncomingHeaders(headers: IncomingHttpHeaders): Headers {
  const result = new Headers();
  const skipped = new Set([
    "connection",
    "content-length",
    "host",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
  ]);

  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || skipped.has(key.toLowerCase())) continue;
    if (Array.isArray(value)) {
      for (const item of value) result.append(key, item);
    } else {
      result.set(key, value);
    }
  }
  return result;
}

function headersForProxy(
  headers: IncomingHttpHeaders,
): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  const skipped = new Set([
    "accept-encoding",
    "connection",
    "content-length",
    "host",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
  ]);

  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || skipped.has(key.toLowerCase())) continue;
    result[key] = value;
  }
  return result;
}

function headersToRecord(
  headers: Record<string, number | string | string[] | undefined>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined || key.startsWith(":")) continue;
    if (Array.isArray(value)) {
      result[key] =
        key.toLowerCase() === "set-cookie"
          ? value.join("\n")
          : value.join(", ");
    } else {
      result[key] = String(value);
    }
  }
  return result;
}

function headerValue(
  value: number | string | string[] | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value[0] : String(value);
}

async function writeFetchResponse(
  res: ServerResponse,
  response: Response,
): Promise<void> {
  res.statusCode = response.status;
  if (response.statusText) res.statusMessage = response.statusText;

  response.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  const setCookies = (
    response.headers as Headers & { getSetCookie?(): string[] }
  ).getSetCookie?.();
  if (setCookies && setCookies.length > 0) {
    res.setHeader("set-cookie", setCookies);
  }

  if (!response.body) {
    res.end();
    return;
  }

  const reader = response.body.getReader();
  try {
    while (!res.destroyed) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) {
        // A client that disconnects mid-stream never drains.
        await new Promise<void>((resolve) => {
          const resume = () => {
            res.off("drain", resume);
            res.off("close", resume);
            resolve();
          };
          res.on("drain", resume);
          res.on("close", resume);
        });
      }
      // Node coalesces same-tick writes into one packet; flush each chunk separately.
      await setImmediate();
    }
  } finally {
    res.end();
    if (res.destroyed) await reader.cancel();
    else reader.releaseLock();
  }
}
