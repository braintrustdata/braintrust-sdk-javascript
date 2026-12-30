import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vite-plus/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import iso from "#braintrust-platform";
import {
  Attachment,
  BraintrustState,
  initLogger,
  _internalExportParentSynchronously,
  type InitLoggerOptions,
  _internalStartSpan,
  extractTraceContextFromHeaders,
  type startSpan,
  traced,
  updateSpan,
} from "./logger/core";
import { configureNode } from "./node/config";
import { SpanComponentsV4, SpanObjectTypeV3 } from "../util";

configureNode();

const INGEST_KEY = "https://bt-ik-secret@api.ingest.test/ingest";
// A valid 32x32 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR4nO3NsQ0AAAzCMP5/un0CNkuZ41wybXsHAAAAAAAAAAAAxR4yw/wuPL6QkAAAAABJRU5ErkJggg==";

type CapturedRequest = {
  url: string;
  method: string;
  authorization: string | null;
  headerNames: string[];
  keepalive: boolean | undefined;
  bytes: number;
  body: any;
};

function createFetch(
  respond: (request: CapturedRequest) => Response | Promise<Response> = () =>
    Response.json({ ids: [] }),
) {
  const requests: CapturedRequest[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = {
      url: String(input),
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("Authorization"),
      headerNames: Object.keys(init?.headers ?? {}).map((name) =>
        name.toLowerCase(),
      ),
      keepalive: init?.keepalive,
      bytes: Buffer.byteLength(String(init?.body ?? "")),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    requests.push(request);
    if (request.url.endsWith("/api/apikey/login")) {
      return Response.json({
        org_info: [
          { id: "org-id", name: "org", api_url: "https://api.normal.test" },
        ],
      });
    }
    return respond(request);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, requests };
}

function setup(
  options: Omit<InitLoggerOptions, "state" | "fetch"> = {},
  respond?: (request: CapturedRequest) => Response | Promise<Response>,
) {
  const { fetch, requests } = createFetch(respond);
  const onFlushError = vi.fn();
  const state = new BraintrustState({ fetch, noExitFlush: true, onFlushError });
  state.httpLogger().numTries = 1;
  const logger = initLogger({
    ingestKey: INGEST_KEY,
    ...options,
    state,
    fetch,
  });
  return { state, logger, requests, onFlushError };
}

function loggedRows(requests: CapturedRequest[]) {
  return requests.flatMap((r) =>
    r.url.endsWith("/ingest") ? r.body.rows : [],
  );
}

beforeEach(() => {
  vi.stubEnv("BRAINTRUST_API_KEY", "");
  vi.stubEnv("BRAINTRUST_INGEST_KEY", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("configuration", () => {
  test("ingestKey only sends POST requests to the URL from the key", async () => {
    const { logger, requests } = setup();

    logger.log({ input: "question", output: "answer" });
    await logger.flush();

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "POST https://api.ingest.test/ingest",
    ]);
    expect(requests[0].authorization).toBe("Bearer bt-ik-secret");
    const [row] = loggedRows(requests);
    expect(row).toMatchObject({
      input: "question",
      output: "answer",
      log_id: "g",
    });
    expect(row).not.toHaveProperty("project_id");
  });

  test.each(["/ingest", "/logs3", "/api/ingest", "/v2/other?region=eu"])(
    "apiKey accepts ingest keys and sends logs to their URL ending in %s",
    async (endpoint) => {
      const { logger, requests } = setup({
        apiKey: `https://bt-ik-secret@self-hosted.test${endpoint}`,
      });

      logger.log({ input: "question" });
      await logger.flush();

      expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
        `POST https://self-hosted.test${endpoint}`,
      ]);
      expect(requests[0].authorization).toBe("Bearer bt-ik-secret");
    },
  );

  test("a missing credential error mentions ingest keys", async () => {
    const { logger, onFlushError } = setup({ ingestKey: undefined });

    logger.log({ input: "question" });
    await logger.flush();

    expect(String(onFlushError.mock.calls[0][0])).toContain(
      "BRAINTRUST_INGEST_KEY",
    );
  });

  test("apiKey takes precedence over ingestKey", async () => {
    const { logger, requests } = setup({ apiKey: "sk-normal" });

    logger.log({ input: "question" });
    await logger.flush();

    expect(requests[0].url).toBe("https://www.braintrust.dev/api/apikey/login");
    expect(requests[0].authorization).toBe("Bearer sk-normal");
  });

  test("the ingestKey option takes precedence over BRAINTRUST_API_KEY", async () => {
    vi.stubEnv("BRAINTRUST_API_KEY", "sk-env");
    const { logger, requests } = setup();

    logger.log({ input: "question" });
    await logger.flush();

    expect(requests.map((r) => r.url)).toEqual([
      "https://api.ingest.test/ingest",
    ]);
  });

  test("BRAINTRUST_INGEST_KEY is used after BRAINTRUST_API_KEY", async () => {
    vi.stubEnv("BRAINTRUST_INGEST_KEY", INGEST_KEY);
    const withIngestKey = setup({ ingestKey: undefined });
    withIngestKey.logger.log({ input: "question" });
    await withIngestKey.logger.flush();
    expect(withIngestKey.requests.map((r) => r.url)).toEqual([
      "https://api.ingest.test/ingest",
    ]);

    vi.stubEnv("BRAINTRUST_API_KEY", "sk-env");
    const withApiKey = setup({ ingestKey: undefined });
    withApiKey.logger.log({ input: "question" });
    await withApiKey.logger.flush();
    expect(withApiKey.requests[0].authorization).toBe("Bearer sk-env");
  });

  test("detects ingest keys in .env.braintrust before the login", async () => {
    const originalCwd = process.cwd();
    const dir = await mkdtemp(path.join(tmpdir(), "bt-ingest-key-"));
    try {
      await writeFile(
        path.join(dir, ".env.braintrust"),
        `BRAINTRUST_API_KEY=${INGEST_KEY}\n`,
      );
      process.chdir(dir);
      const { logger, requests, state } = setup({ ingestKey: undefined });

      await traced(() => {}, {
        state,
        parent: extractTraceContextFromHeaders({
          traceparent:
            "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
        }),
      });
      await logger.flush();

      expect(requests.map((r) => r.url)).toEqual([
        "https://api.ingest.test/ingest",
      ]);
      expect(loggedRows(requests)[0].span_parents).toEqual([
        "b7ad6b7169203331",
      ]);
    } finally {
      process.chdir(originalCwd);
      await rm(dir, { force: true, recursive: true });
    }
  });

  test("later loggers reuse the login without reading key files", async () => {
    const { logger, state, requests } = setup({ projectName: "ignored" });
    logger.log({ input: "a" });
    await logger.flush();
    const getApiKeySync = vi.spyOn(iso, "getBraintrustApiKeySync");

    const later = initLogger({ state, projectName: "ignored" });
    const span = later.startSpan();
    const exported = SpanComponentsV4.fromStr(await span.export());
    span.end();
    await later.flush();

    expect(getApiKeySync).not.toHaveBeenCalled();
    expect(exported.data.compute_object_metadata_args).toEqual({
      project_name: null,
      project_id: null,
    });
    expect(span.inject()).not.toHaveProperty("baggage");
    expect(requests.map((r) => r.url)).toEqual([
      "https://api.ingest.test/ingest",
      "https://api.ingest.test/ingest",
    ]);
  });

  test("credentials saved in the state apply before the login", async () => {
    vi.stubEnv("BRAINTRUST_INGEST_KEY", INGEST_KEY);
    const { fetch, requests } = createFetch(() =>
      Response.json({
        project: { id: "production-id", name: "production" },
      }),
    );
    const state = new BraintrustState({
      apiKey: "sk-saved",
      fetch,
      noExitFlush: true,
    });
    const logger = initLogger({ state, projectName: "production" });
    logger.log({ input: "a" });
    await logger.flush();

    expect(
      requests.find((r) => r.url.endsWith("/api/project/register"))?.body,
    ).toMatchObject({ project_name: "production" });
    expect(new Set(requests.map((r) => r.authorization))).toEqual(
      new Set(["Bearer sk-saved"]),
    );
  });

  test("an ingest key saved in the state applies before the login", async () => {
    vi.stubEnv("BRAINTRUST_API_KEY", "sk-env");
    const { fetch, requests } = createFetch();
    const state = new BraintrustState({
      ingestKey: INGEST_KEY,
      fetch,
      noExitFlush: true,
    });
    const logger = initLogger({ state, projectName: "ignored" });
    const span = logger.startSpan();
    const headers = span.inject();
    span.end();
    await logger.flush();

    expect(headers).not.toHaveProperty("baggage");
    expect(requests.map((r) => r.url)).toEqual([
      "https://api.ingest.test/ingest",
    ]);
  });

  test.each([
    ["a bare token", "bt-ik-secret", /full ingest key URL/],
    ["a non-ingest URL", "https://api.ingest.test/ingest", /must be an ingest/],
  ])("ingestKey rejects %s", async (_name, ingestKey, error) => {
    const { logger, requests, onFlushError } = setup({ ingestKey });

    logger.log({ input: "question" });
    await logger.flush();

    expect(requests).toEqual([]);
    expect(onFlushError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(error) }),
    );
  });
});

describe("rows", () => {
  test("strips blocked fields and fields that target other objects", async () => {
    const { logger, requests, state } = setup();
    const parent = new SpanComponentsV4({
      object_type: SpanObjectTypeV3.EXPERIMENT,
      object_id: "experiment-id",
      row_id: "row-id",
      span_id: "span-id",
      root_span_id: "root-span-id",
    }).toStr();
    await state.login({ ingestKey: INGEST_KEY });

    const span = _internalStartSpan({ state, parent, name: "child" });
    span.log({ input: "question", user_id: "user" } as Record<string, unknown>);
    span.end();
    await logger.flush();

    const [row] = loggedRows(requests);
    expect(row).toMatchObject({ input: "question", log_id: "g" });
    expect(row.root_span_id).toBe("root-span-id");
    expect(row.span_parents).toEqual(["span-id"]);
    expect(row).not.toHaveProperty("experiment_id");
    expect(row).not.toHaveProperty("user_id");
  });

  test("typed media is replaced with references and not uploaded", async () => {
    const { logger, requests } = setup({ autoCaptureAttachments: true });

    logger.traced((span) =>
      span.log({
        input: {
          state: [{ type: "file", mediaType: "image/png", data: PNG }],
          questions: [],
        },
      }),
    );
    await logger.flush();

    expect(requests.map((r) => r.url)).toEqual([
      "https://api.ingest.test/ingest",
    ]);
    expect(loggedRows(requests)[0].input.state[0].data).toMatchObject({
      type: "braintrust_attachment",
      content_type: "image/png",
    });
  });

  test("logFeedback does nothing, also before the login", async () => {
    const { logger, requests } = setup();
    const id = logger.log({ input: "question" });
    // Not logged in yet, so the SDK doesn't know about the ingest key.
    logger.logFeedback({ id, scores: { good: 1 }, comment: "nice" });
    await logger.flush();

    logger.logFeedback({ id, scores: { good: 1 }, comment: "nice" });
    await logger.flush();

    const rows = loggedRows(requests);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id, input: "question" });
    expect(rows[0]).not.toHaveProperty("scores");
  });
});

describe("propagation", () => {
  test("continues a received trace before the login", async () => {
    const { logger, requests, state } = setup();
    const traceId = "0af7651916cd43dd8448eb211c80319c";
    const parentSpanId = "b7ad6b7169203331";

    await traced(() => {}, {
      state,
      name: "receiver",
      parent: extractTraceContextFromHeaders({
        traceparent: `00-${traceId}-${parentSpanId}-01`,
      }),
    });
    await logger.flush();

    const [row] = loggedRows(requests);
    expect(row.root_span_id).toBe(traceId);
    expect(row.span_parents).toEqual([parentSpanId]);
    expect(row).not.toHaveProperty("project_id");
  });

  test("spans don't point to another project before the login", async () => {
    const { logger, requests } = setup({ projectName: "other-project" });

    const span = logger.startSpan({ name: "before-login" });
    const headers = span.inject();
    const exported = SpanComponentsV4.fromStr(await span.export());
    span.end();
    await logger.flush();

    expect(headers).not.toHaveProperty("baggage");
    expect(exported.data.compute_object_metadata_args).toEqual({
      project_name: null,
      project_id: null,
    });
    expect(loggedRows(requests)[0]).not.toHaveProperty("project_id");
  });

  test.each([
    "project_id:upstream-project",
    "project_name:upstream-project",
    "experiment_id:upstream-experiment",
    "malformed",
  ])("ignores the received destination %s", async (destination) => {
    const { logger, requests, state } = setup();

    const headers = await traced((span) => span.inject(), {
      state,
      parent: extractTraceContextFromHeaders({
        traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
        baggage: `braintrust.parent=${destination}`,
      }),
    });
    await logger.flush();

    expect(headers.traceparent).toContain("0af7651916cd43dd8448eb211c80319c");
    expect(headers).not.toHaveProperty("baggage");
    expect(loggedRows(requests)[0]).not.toHaveProperty("project_id");
    expect(loggedRows(requests)[0]).toMatchObject({
      root_span_id: "0af7651916cd43dd8448eb211c80319c",
      span_parents: ["b7ad6b7169203331"],
    });
  });

  test("inject() only sends the trace context", async () => {
    const { logger } = setup();
    await logger.traced(() => {});
    await logger.flush();

    const headers = logger.startSpan().inject();
    expect(headers.traceparent).toBeDefined();
    expect(headers).not.toHaveProperty("baggage");
  });

  test("exported spans resolve to the ingest key's project", async () => {
    const { logger, requests, state } = setup();
    const span = logger.startSpan({ name: "parent" });
    span.end();
    await logger.flush();

    const child = _internalStartSpan({ state, parent: await span.export() });
    child.end();
    await logger.flush();

    const rows = loggedRows(requests);
    expect(rows).toHaveLength(2);
    expect(rows[1].span_parents).toEqual([span.spanId]);
    expect(rows[1]).not.toHaveProperty("project_id");
  });

  test.each([{ project_name: null, project_id: null }, {}, undefined])(
    "parents with the project %j keep the trace",
    async (compute_object_metadata_args) => {
      const { logger, requests, state } = setup();
      const parent = new SpanComponentsV4({
        object_type: SpanObjectTypeV3.PROJECT_LOGS,
        compute_object_metadata_args,
        row_id: "row",
        span_id: "b7ad6b7169203331",
        root_span_id: "0af7651916cd43dd8448eb211c80319c",
      } as ConstructorParameters<typeof SpanComponentsV4>[0]).toStr();

      _internalStartSpan({ state, parent }).end();
      await logger.flush();

      const [row] = loggedRows(requests);
      expect(row.root_span_id).toBe("0af7651916cd43dd8448eb211c80319c");
      expect(row.span_parents).toEqual(["b7ad6b7169203331"]);
      expect(row).not.toHaveProperty("project_id");
    },
  );

  test.each([
    { projectId: "project-b", expected: "project-b" },
    { projectName: "project-b", expected: "project-b" },
    { expected: "Global" },
  ])(
    "receivers with an API key log to their own project: %j",
    async ({ expected, ...options }) => {
      const parentIds = {
        row_id: "row",
        span_id: "b7ad6b7169203331",
        root_span_id: "0af7651916cd43dd8448eb211c80319c",
      };
      for (const compute_object_metadata_args of [
        { project_name: null, project_id: null },
        {},
        undefined,
      ]) {
        const parent = new SpanComponentsV4({
          object_type: SpanObjectTypeV3.PROJECT_LOGS,
          compute_object_metadata_args,
          ...parentIds,
        } as ConstructorParameters<typeof SpanComponentsV4>[0]).toStr();
        const { logger, requests, state, onFlushError } = setup(
          { apiKey: "sk-normal", ingestKey: undefined, ...options },
          // Creates projects whose ID equals their name.
          ({ url, body }) =>
            Response.json(
              url.endsWith("/api/project/register")
                ? {
                    project: { id: body.project_name, name: body.project_name },
                  }
                : {},
            ),
        );

        const child = _internalStartSpan({ state, parent });
        const childExport = SpanComponentsV4.fromStr(await child.export());
        child.end();
        logger.startSpan({ parent } as object).end();
        updateSpan({ state, exported: parent, output: "answer" });
        await logger.flush();

        expect(onFlushError).not.toHaveBeenCalled();
        const rows = requests.flatMap((r) =>
          r.url.endsWith("/logs3") ? r.body.rows : [],
        );
        expect(rows.map((r) => r.project_id)).toEqual(Array(3).fill(expected));
        expect(rows.map((r) => r.root_span_id)).toEqual(
          Array(3).fill(parentIds.root_span_id),
        );
        expect(rows.map((r) => r.span_parents)).toEqual([
          [parentIds.span_id],
          [parentIds.span_id],
          undefined,
        ]);
        expect(childExport.data.compute_object_metadata_args).toEqual({
          project_name: undefined,
          project_id: undefined,
          ...(options.projectName && { project_name: options.projectName }),
          ...(options.projectId && { project_id: options.projectId }),
        });
      }
    },
  );

  test("receivers keep the project group of a parent without a project", async () => {
    const { logger, requests, state } = setup(
      { apiKey: "sk-normal", ingestKey: undefined, projectId: "project-b" },
      () => Response.json({ project: { id: "group-project", name: "Global" } }),
    );
    // Log in first.
    logger.log({ input: "question" });
    await logger.flush();
    const parent = new SpanComponentsV4({
      object_type: SpanObjectTypeV3.PROJECT_LOGS,
      compute_object_metadata_args: { project_group_name: "group-a" },
    }).toStr();

    _internalStartSpan({ state, parent }).end();
    await logger.flush();

    expect(
      requests.find((r) => r.url.endsWith("/api/project/register"))?.body,
    ).toMatchObject({ project_group_name: "group-a" });
    expect(requests.at(-1)?.body.rows[0].project_id).toBe("group-project");
  });

  test("span permalinks don't use the project of another current logger", async () => {
    const { logger, state } = setup(
      { apiKey: "sk-normal", ingestKey: undefined, setCurrent: false },
      () => Response.json({ project: { id: "global-id", name: "Global" } }),
    );
    initLogger({ state, projectId: "project-b" });

    expect(await logger.startSpan().permalink()).toContain(
      "object_id=global-id",
    );
  });

  test("parents exported synchronously keep the trace without a project", async () => {
    const { logger } = setup();
    const exportData = (parent: typeof logger | ReturnType<typeof startSpan>) =>
      SpanComponentsV4.fromStr(_internalExportParentSynchronously(parent)!)
        .data;
    const noProject = {
      object_type: SpanObjectTypeV3.PROJECT_LOGS,
      compute_object_metadata_args: { project_name: null, project_id: null },
    };

    expect(exportData(logger)).toEqual(noProject);

    const span = logger.startSpan();
    const ids = {
      row_id: span.id,
      span_id: span.spanId,
      root_span_id: span.rootSpanId,
    };
    expect(exportData(span)).toEqual({ ...noProject, ...ids });
    // The flush resolves the placeholder project of the span.
    await logger.flush();
    expect(exportData(span)).toEqual({ ...noProject, ...ids });
  });

  test("links report that ingest keys can't generate them", async () => {
    const { logger } = setup();
    const span = logger.startSpan();
    span.end();
    await logger.flush();

    expect(span.link()).toContain("links-not-supported-with-ingest-keys");
    await expect(span.permalink()).resolves.toContain(
      "links-not-supported-with-ingest-keys",
    );
  });
});

describe("requests", () => {
  test("only send headers that data planes allow in CORS preflights", async () => {
    const { logger, requests } = setup();
    logger.log({ input: "a" });
    await logger.flush();

    expect(requests[0].headerNames.sort()).toEqual([
      "accept", // Doesn't need to be allowed.
      "authorization",
      "content-type",
    ]);
  });

  test("measure the size limit in bytes", async () => {
    const { logger, requests, onFlushError } = setup();
    for (let i = 0; i < 40; i++) {
      logger.log({ input: "漢".repeat(120_000) });
    }
    await logger.flush();

    expect(loggedRows(requests)).toHaveLength(40);
    expect(Math.max(...requests.map((r) => r.bytes))).toBeLessThanOrEqual(
      5 * 1024 * 1024,
    );
    expect(onFlushError).not.toHaveBeenCalled();
  });

  test("omit rows that exceed the size limit", async () => {
    const { logger, requests, onFlushError } = setup();
    logger.log({ input: "small" });
    logger.log({ input: "漢".repeat(2 * 1024 * 1024) });
    await logger.flush();

    expect(loggedRows(requests).map((row) => row.input)).toEqual(["small"]);
    expect(onFlushError).toHaveBeenCalledTimes(1);
  });

  test("contain at most 1,000 rows", async () => {
    vi.stubEnv("BRAINTRUST_DEFAULT_BATCH_SIZE", "5000");
    const { logger, requests } = setup();
    for (let i = 0; i < 2500; i++) {
      logger.log({ input: i });
    }
    await logger.flush();

    expect(new Set(loggedRows(requests).map((row) => row.id)).size).toBe(2500);
    expect(Math.max(...requests.map((r) => r.body.rows.length))).toBe(1000);
  });

  test("keep keepalive bodies below the browser limit", async () => {
    let keepaliveBytes = 0;
    let maxKeepaliveBytes = 0;
    const { logger, requests, state } = setup({}, async (request) => {
      if (request.keepalive) {
        keepaliveBytes += request.bytes;
        maxKeepaliveBytes = Math.max(maxKeepaliveBytes, keepaliveBytes);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (request.keepalive) {
        keepaliveBytes -= request.bytes;
      }
      return Response.json({ ids: [] });
    });

    for (const input of ["a", "b", "c".repeat(80 * 1024)]) {
      logger.log({ input: input.padEnd(40 * 1024) });
    }
    // Send all rows at the same time.
    state.httpLogger().defaultBatchSize = 1;
    await logger.flush();
    logger.log({ input: "d" });
    await logger.flush();

    expect(maxKeepaliveBytes).toBeGreaterThan(0);
    expect(maxKeepaliveBytes).toBeLessThanOrEqual(64 * 1024);
    expect(requests.map((r) => r.keepalive)).toContain(false);
    expect(requests.at(-1)?.keepalive).toBe(true);
  });

  test("share the keepalive limit across states", async () => {
    const respond = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return Response.json({ ids: [] });
    };
    const setups = [setup({}, respond), setup({}, respond)];

    for (const { logger } of setups) {
      logger.log({ input: "a".repeat(40 * 1024) });
    }
    await Promise.all(setups.map(({ logger }) => logger.flush()));

    expect(
      setups.flatMap(({ requests }) =>
        requests.filter((r) => r.bytes > 1024).map((r) => r.keepalive),
      ),
    ).toEqual([true, false]);
  });
});

describe("errors", () => {
  test.each([403, 413, 429, 500])(
    "%s responses aren't retried and don't pause sending",
    async (status) => {
      const { logger, requests, onFlushError, state } = setup({}, () =>
        requests.length === 1
          ? Response.json({ reason: "error" }, { status })
          : Response.json({ ids: [] }),
      );
      state.httpLogger().numTries = 3;

      logger.log({ input: "a" });
      logger.log({ input: "b" });
      await logger.flush();
      logger.log({ input: "c" });
      await logger.flush();

      expect(
        requests.map((r) => r.body.rows.map((row: any) => row.input).sort()),
      ).toEqual([["a", "b"], ["c"]]);
      expect(onFlushError).toHaveBeenCalledTimes(1);
    },
  );

  test.each([
    ["invalid ingest keys", 401, "invalid_ingest_key", {}],
    ["origins that aren't allowed", 403, "origin_not_allowed", {}],
    [
      "unreadable Retry-After headers of rejected keys",
      401,
      "invalid_ingest_key",
      { "Retry-After": "soon" },
    ],
  ])(
    "%s pause sending for 60 seconds",
    async (_name, status, reason, headers) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { logger, requests, onFlushError, state } = setup({}, () =>
          Response.json({ Code: "HTTPError", reason }, { status, headers }),
        );
        state.httpLogger().numTries = 3;

        logger.log({ input: "a" });
        await logger.flush();
        expect(requests).toHaveLength(1);

        logger.log({ input: "b" });
        await logger.flush();
        expect(requests).toHaveLength(1);
        expect(onFlushError).toHaveBeenCalledTimes(2);

        vi.advanceTimersByTime(60_000);
        logger.log({ input: "c" });
        await logger.flush();
        expect(requests).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test("a new ingest key is not paused", async () => {
    const { logger, requests, state } = setup({}, (request) =>
      request.authorization === "Bearer bt-ik-secret"
        ? new Response("Invalid ingest key", { status: 401 })
        : Response.json({ ids: [] }),
    );

    logger.log({ input: "a" });
    await logger.flush();
    await state.login({
      ingestKey: "https://bt-ik-replacement@api.ingest.test/ingest",
      forceLogin: true,
    });
    logger.log({ input: "b" });
    await logger.flush();

    expect(requests.map((r) => r.authorization)).toEqual([
      "Bearer bt-ik-secret",
      "Bearer bt-ik-replacement",
    ]);
  });

  test.each([
    ["seconds", () => "30"],
    ["an HTTP date", () => new Date(Date.now() + 30_000).toUTCString()],
  ])("Retry-After in %s pauses sending", async (_name, retryAfter) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const { logger, requests, onFlushError, state } = setup({}, () =>
        requests.length === 1
          ? Response.json(
              { reason: "request_rate" },
              { status: 429, headers: { "Retry-After": retryAfter() } },
            )
          : Response.json({ ids: [] }),
      );
      state.httpLogger().numTries = 3;

      logger.log({ input: "a" });
      await logger.flush();
      vi.advanceTimersByTime(29_000);
      logger.log({ input: "b" });
      await logger.flush();
      expect(requests).toHaveLength(1);
      expect(onFlushError).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(1_000);
      logger.log({ input: "c" });
      await logger.flush();
      expect(requests.map((r) => r.body.rows[0].input)).toEqual(["a", "c"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a shorter Retry-After doesn't end a longer pause", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const { logger, requests, state } = setup({}, async (request) => {
        const input = request.body.rows[0].input;
        if (input === "c") {
          return Response.json({ ids: [] });
        }
        // The longer deadline arrives first.
        await new Promise((resolve) =>
          setTimeout(resolve, input === "a" ? 5 : 20),
        );
        return Response.json(
          { reason: "request_rate" },
          {
            status: 429,
            headers: { "Retry-After": input === "a" ? "60" : "10" },
          },
        );
      });
      logger.log({ input: "a" });
      logger.log({ input: "b" });
      // Send both rows at the same time.
      state.httpLogger().defaultBatchSize = 1;
      await logger.flush();
      state.httpLogger().defaultBatchSize = 100;
      expect(requests).toHaveLength(2);

      vi.advanceTimersByTime(30_000);
      logger.log({ input: "c" });
      await logger.flush();
      expect(requests).toHaveLength(2);

      vi.advanceTimersByTime(30_000);
      logger.log({ input: "c" });
      await logger.flush();
      expect(requests).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("attachments", () => {
  test("typed media is not uploaded when the login fails", async () => {
    vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
    const { fetch, requests } = createFetch();
    const onFlushError = vi.fn();
    const state = new BraintrustState({
      fetch,
      noExitFlush: true,
      onFlushError,
    });
    state.httpLogger().numTries = 1;
    const upload = vi.spyOn(Attachment.prototype, "upload");
    const parent = new SpanComponentsV4({
      object_type: SpanObjectTypeV3.PROJECT_LOGS,
      object_id: "project-id",
      row_id: "row-id",
      span_id: "span-id",
      root_span_id: "root-span-id",
    }).toStr();

    const span = _internalStartSpan({ state, parent });
    span.log({
      input: {
        state: [{ type: "file", mediaType: "image/png", data: PNG }],
        questions: [],
      },
    });
    span.end();
    await state.httpLogger().flush();

    expect(upload).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    expect(onFlushError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/API key/) }),
    );
  });
});

describe("unsupported APIs", () => {
  test("the logger's project is not available", async () => {
    const { logger, state } = setup();
    logger.log({ input: "a" });
    await logger.flush();

    await expect(logger.project).rejects.toThrow(/not supported with ingest/);
    expect(() => state.appConn()).toThrow(/not supported with ingest/);
    await expect(state.apiConn().get_json("version")).rejects.toThrow(
      /not supported with ingest/,
    );
  });
});
