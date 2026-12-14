import { getLoaderCaches } from "./logger/prompts";
/* eslint-disable @typescript-eslint/consistent-type-assertions */

import {
  vi,
  expect,
  expectTypeOf,
  test,
  describe,
  beforeEach,
  afterEach,
} from "vite-plus/test";
import { _exportsForTestingOnly } from "./logger/testing";
import {
  _internalStartSpan,
  initLogger,
  extractTraceContextFromHeaders,
  BraintrustState,
  FailedHTTPResponse,
  loginToState,
  wrapTraced,
  traced,
  currentSpan,
  withParent,
  startSpan,
  updateSpan,
  Attachment,
  deepCopyEvent,
  flush,
  login,
  type InitLoggerOptions,
} from "./logger/core";
import { init, ReadonlyExperiment } from "./logger/experiments";
import { initDataset } from "./logger/datasets";
import {
  Prompt,
  RemoteEvalParameters,
  loadPrompt,
  loadParameters,
  renderMessageImpl,
} from "./logger/prompts";

import { configureNode } from "./node/config";
import { type GitMetadataSettingsType as GitMetadataSettings } from "./generated_types";
import { rm, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SpanComponentsV4 } from "../util/span_identifier_v4";
import { SpanCache } from "./span-cache";
import {
  PromptCache,
  type PromptDiskCacheEntry,
  type PromptMemoryCacheEntry,
} from "./prompt-cache/prompt-cache";
import {
  ParametersCache,
  type ParametersMemoryCacheEntry,
} from "./prompt-cache/parameters-cache";
import { DiskCache } from "./prompt-cache/disk-cache";
import { LRUCache } from "./lru-cache";

configureNode();

type InitLoggerHasAsyncFlush = "asyncFlush" extends keyof InitLoggerOptions
  ? true
  : false;

expectTypeOf<InitLoggerHasAsyncFlush>().toEqualTypeOf<false>();

test("renderMessage renders templates in structured content parts", () => {
  const message = {
    role: "user" as const,
    content: [
      {
        type: "text" as const,
        text: "Here is a {{item}}:",
      },
      {
        type: "image_url" as const,
        image_url: {
          url: "{{image_url}}",
        },
      },
      {
        type: "input_audio" as const,
        input_audio: {
          data: "{{audio_data}}",
          format: "wav" as const,
        },
      },
      {
        type: "file" as const,
        file: {
          file_data: "{{file_data}}",
          file_id: "{{file_id}}",
          filename: "{{filename}}",
        },
      },
    ],
  };

  const variables = {
    item: "document",
    image_url: "https://example.com/image.png",
    audio_data: "base64audio",
    file_data: "base64data",
    file_id: "file-456",
    filename: "report.pdf",
  };

  const rendered = renderMessageImpl(
    (template) =>
      template
        .replace("{{item}}", "document")
        .replace("{{image_url}}", "https://example.com/image.png")
        .replace("{{audio_data}}", "base64audio")
        .replace("{{file_data}}", "base64data")
        .replace("{{file_id}}", "file-456")
        .replace("{{filename}}", "report.pdf"),
    message,
    variables,
  );

  expect(rendered.content).toEqual([
    {
      type: "text",
      text: "Here is a document:",
    },
    {
      type: "image_url",
      image_url: {
        url: "https://example.com/image.png",
      },
    },
    {
      type: "input_audio",
      input_audio: {
        data: "base64audio",
        format: "wav",
      },
    },
    {
      type: "file",
      file: {
        file_data: "base64data",
        file_id: "file-456",
        filename: "report.pdf",
      },
    },
  ]);
});

test("renderMessage expands attachment array in image_url parts", () => {
  const message = {
    role: "user" as const,
    content: [
      {
        type: "image_url" as const,
        image_url: { url: "{{images}}" },
      },
    ],
  };

  const variables = {
    images: ["https://example.com/img1.jpg", "https://example.com/img2.jpg"],
  };

  const rendered = renderMessageImpl(
    (template) => template, // Template rendering shouldn't happen for attachment arrays
    message,
    variables,
  );

  expect(rendered.content).toEqual([
    {
      type: "image_url",
      image_url: {
        url: "https://example.com/img1.jpg",
      },
    },
    {
      type: "image_url",
      image_url: {
        url: "https://example.com/img2.jpg",
      },
    },
  ]);
});

test("renderMessage expands inline attachment array in image_url parts", () => {
  const message = {
    role: "user" as const,
    content: [
      {
        type: "image_url" as const,
        image_url: { url: "{{images}}" },
      },
    ],
  };

  const variables = {
    images: [
      {
        type: "inline_attachment",
        src: "data:image/png;base64,abc",
        content_type: "image/png",
      },
      {
        type: "inline_attachment",
        src: "data:image/jpeg;base64,def",
        content_type: "image/jpeg",
      },
    ],
  };

  const rendered = renderMessageImpl(
    (template) => template,
    message,
    variables,
  );

  expect(rendered.content).toEqual([
    {
      type: "image_url",
      image_url: {
        url: {
          type: "inline_attachment",
          src: "data:image/png;base64,abc",
          content_type: "image/png",
        },
      },
    },
    {
      type: "image_url",
      image_url: {
        url: {
          type: "inline_attachment",
          src: "data:image/jpeg;base64,def",
          content_type: "image/jpeg",
        },
      },
    },
  ]);
});

test("renderMessage does NOT expand mixed content (text + variable)", () => {
  const message = {
    role: "user" as const,
    content: "Look at {{images}}",
  };

  const variables = {
    images: ["https://example.com/img1.jpg", "https://example.com/img2.jpg"],
  };

  const rendered = renderMessageImpl(
    (template) => template.replace("{{images}}", "[array]"),
    message,
    variables,
  );

  // Mixed content is not expanded - just rendered normally
  expect(rendered.content).toBe("Look at [array]");
});

test("renderMessage expands nested attachment arrays in image_url parts", () => {
  const message = {
    role: "user" as const,
    content: [
      {
        type: "image_url" as const,
        image_url: { url: "{{data.images}}" },
      },
    ],
  };

  const variables = {
    data: {
      images: ["https://example.com/img1.jpg", "https://example.com/img2.jpg"],
    },
  };

  const rendered = renderMessageImpl(
    (template) => template, // Template rendering shouldn't happen
    message,
    variables,
  );

  expect(rendered.content).toEqual([
    {
      type: "image_url",
      image_url: {
        url: "https://example.com/img1.jpg",
      },
    },
    {
      type: "image_url",
      image_url: {
        url: "https://example.com/img2.jpg",
      },
    },
  ]);
});

test("renderMessage expands deeply nested attachment arrays in image_url parts", () => {
  const message = {
    role: "user" as const,
    content: [
      {
        type: "image_url" as const,
        image_url: { url: "{{user.profile.images}}" },
      },
    ],
  };

  const variables = {
    user: {
      profile: {
        images: [
          {
            type: "inline_attachment",
            src: "data:image/png;base64,abc",
            content_type: "image/png",
          },
          {
            type: "inline_attachment",
            src: "data:image/jpeg;base64,def",
            content_type: "image/jpeg",
          },
        ],
      },
    },
  };

  const rendered = renderMessageImpl(
    (template) => template,
    message,
    variables,
  );

  expect(rendered.content).toEqual([
    {
      type: "image_url",
      image_url: {
        url: {
          type: "inline_attachment",
          src: "data:image/png;base64,abc",
          content_type: "image/png",
        },
      },
    },
    {
      type: "image_url",
      image_url: {
        url: {
          type: "inline_attachment",
          src: "data:image/jpeg;base64,def",
          content_type: "image/jpeg",
        },
      },
    },
  ]);
});

test("renderMessage handles single image_url (no array)", () => {
  const message = {
    role: "user" as const,
    content: [
      {
        type: "image_url" as const,
        image_url: {
          url: "{{image}}",
        },
      },
    ],
  };

  const variables = {
    image: "https://example.com/single.jpg",
  };

  const rendered = renderMessageImpl(
    (template) =>
      template.replace("{{image}}", "https://example.com/single.jpg"),
    message,
    variables,
  );

  expect(rendered.content).toEqual([
    {
      type: "image_url",
      image_url: {
        url: "https://example.com/single.jpg",
      },
    },
  ]);
});

test("renderMessage expands attachment arrays in structured content", () => {
  // This tests the case where content is already an array with structured parts,
  // and one part has a template variable for an attachment array
  const message = {
    role: "user" as const,
    content: [
      { type: "text" as const, text: "Describe these images" },
      { type: "image_url" as const, image_url: { url: "{{attachments}}" } },
    ],
  };

  const variables = {
    attachments: [
      "https://example.com/img1.jpg",
      "https://example.com/img2.jpg",
    ],
  };

  const rendered = renderMessageImpl(
    (template) => template,
    message,
    variables,
  );

  // Should expand {{attachments}} into multiple image_url parts
  expect(rendered.content).toEqual([
    {
      type: "text",
      text: "Describe these images",
    },
    {
      type: "image_url",
      image_url: { url: "https://example.com/img1.jpg" },
    },
    {
      type: "image_url",
      image_url: { url: "https://example.com/img2.jpg" },
    },
  ]);
});

test("verify MemoryBackgroundLogger intercepts logs", async () => {
  // Log to memory for the tests.
  _exportsForTestingOnly.simulateLoginForTests();

  const memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();

  const logger = initLogger({
    projectName: "test",
    projectId: "test-project-id",
  });

  await memoryLogger.flush();
  expect(await memoryLogger.drain()).length(0);

  // make some spans
  const span = logger.startSpan({ name: "test-name-a" });
  span.log({ metrics: { v: 1 } });
  span.end();

  const span2 = logger.startSpan({ name: "test-name-b" });
  span2.log({ metrics: { v: 2 } });
  span2.end();

  await memoryLogger.flush();

  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions, @typescript-eslint/no-explicit-any
  const events = (await memoryLogger.drain()) as any[]; // FIXME[matt] what type should this be?
  expect(events).toHaveLength(2);

  events.sort((a, b) => a["metrics"]["v"] - b["metrics"]["v"]);

  // just check a couple of things, we're mostly looking to make sure the
  expect(events[0]["span_attributes"]["name"]).toEqual("test-name-a");
  expect(events[1]["span_attributes"]["name"]).toEqual("test-name-b");

  // and now it's empty
  expect(await memoryLogger.drain()).length(0);

  _exportsForTestingOnly.clearTestBackgroundLogger(); // can go back to normal
});

test("logger and tracing APIs preserve return shapes without implicit flushing", async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  const backgroundLogger = _exportsForTestingOnly.useTestBackgroundLogger();
  const flushSpy = vi.spyOn(backgroundLogger, "flush");

  try {
    const logger = initLogger({
      projectName: "test",
      projectId: "test-project-id",
    });

    const id = logger.log({ input: "input" });
    expectTypeOf(id).toEqualTypeOf<string>();

    const loggerSyncResult = logger.traced(() => 42 as const);
    expectTypeOf(loggerSyncResult).toEqualTypeOf<42>();
    expect(loggerSyncResult).toBe(42);

    const loggerAsyncResult = logger.traced(async () => 43);
    expectTypeOf(loggerAsyncResult).toEqualTypeOf<Promise<number>>();
    await expect(loggerAsyncResult).resolves.toBe(43);

    const tracedSyncResult = traced(() => "sync" as const);
    expectTypeOf(tracedSyncResult).toEqualTypeOf<"sync">();
    expect(tracedSyncResult).toBe("sync");

    const syncFunction = (value: number) => value + 1;
    const wrappedSyncFunction = wrapTraced(syncFunction);
    expectTypeOf(wrappedSyncFunction).toEqualTypeOf<typeof syncFunction>();
    expect(wrappedSyncFunction(1)).toBe(2);

    const asyncFunction = async (value: number) => value + 1;
    const wrappedAsyncFunction = wrapTraced(asyncFunction);
    expectTypeOf(wrappedAsyncFunction).toEqualTypeOf<typeof asyncFunction>();
    await expect(wrappedAsyncFunction(2)).resolves.toBe(3);

    expect(flushSpy).not.toHaveBeenCalled();

    await logger.flush();
    const span = logger.startSpan({ name: "explicit-flush" });
    span.end();
    await span.flush();
    await flush();

    expect(flushSpy).toHaveBeenCalledTimes(3);
  } finally {
    _exportsForTestingOnly.clearTestBackgroundLogger();
    _exportsForTestingOnly.simulateLogoutForTests();
  }
});

test("login mismatch error does not include API keys", async () => {
  try {
    await _exportsForTestingOnly.simulateLoginForTests();

    await expect(login({ apiKey: "different-api-key" })).rejects.toThrow(
      new Error(
        "Re-logging in with different apiKey than original. To force re-login, pass `forceLogin: true`",
      ),
    );
  } finally {
    _exportsForTestingOnly.simulateLogoutForTests();
  }
});

test.each([
  ["single chunk", false],
  ["split bytes", true],
])(
  "logs a Unicode byte stream without changing its text: %s",
  async (_, split) => {
    await _exportsForTestingOnly.simulateLoginForTests();
    const memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();
    const logger = initLogger({
      projectName: "test",
      projectId: "test-project-id",
    });

    const text = "Пам’ять 🧠 漢字";
    const bytes = new TextEncoder().encode(text);
    const output = new ReadableStream<Uint8Array>({
      start(controller) {
        if (split) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        } else {
          controller.enqueue(bytes);
        }
        controller.close();
      },
    });
    const span = logger.startSpan({ name: "byte-stream" });
    span.log({ output });
    span.end();
    await memoryLogger.flush();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const events = (await memoryLogger.drain()) as any[];
    expect(events).toHaveLength(1);
    expect(events[0].output).toBe(text);

    _exportsForTestingOnly.clearTestBackgroundLogger();
  },
);

test("init validation", () => {
  expect(() => init({})).toThrow(
    "Must specify at least one of project or projectId",
  );
  expect(() => init({ project: "project", open: true, update: true })).toThrow(
    "Cannot open and update an experiment at the same time",
  );
  expect(() => init({ project: "project", open: true })).toThrow(
    "Cannot open an experiment without specifying its name",
  );
});

test("initDataset supports dataset IDs without a project", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    const postJson = vi.spyOn(state.appConn(), "post_json").mockResolvedValue([
      {
        object_id: "00000000-0000-0000-0000-000000000002",
        object_name: "test-dataset",
        parent_cols: {
          project: {
            id: "00000000-0000-0000-0000-000000000001",
            name: "test-project",
          },
        },
      },
    ]);

    const datasetById = initDataset({
      datasetId: "00000000-0000-0000-0000-000000000002",
      state,
    });
    await expect(datasetById.id).resolves.toBe(
      "00000000-0000-0000-0000-000000000002",
    );
    await expect(datasetById.name).resolves.toBe("test-dataset");
    await expect(datasetById.project).resolves.toMatchObject({
      id: "00000000-0000-0000-0000-000000000001",
      name: "test-project",
    });

    expect(postJson).toHaveBeenCalledOnce();
    expect(postJson).toHaveBeenCalledWith("api/self/get_object_info", {
      object_type: "dataset",
      object_ids: ["00000000-0000-0000-0000-000000000002"],
    });
  } finally {
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("initDataset gives dataset IDs precedence over names", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    const postJson = vi.spyOn(state.appConn(), "post_json").mockResolvedValue([
      {
        object_id: "00000000-0000-0000-0000-000000000002",
        object_name: "test-dataset",
        parent_cols: {
          project: {
            id: "00000000-0000-0000-0000-000000000001",
            name: "test-project",
          },
        },
      },
    ]);

    const datasetByIdAndName = initDataset({
      project: "ignored-project",
      dataset: "ignored-dataset",
      datasetId: "00000000-0000-0000-0000-000000000002",
      state,
    });
    await datasetByIdAndName.id;

    expect(postJson).toHaveBeenCalledOnce();
    expect(postJson).toHaveBeenCalledWith("api/self/get_object_info", {
      object_type: "dataset",
      object_ids: ["00000000-0000-0000-0000-000000000002"],
    });
    expect(postJson).not.toHaveBeenCalledWith(
      "api/dataset/register",
      expect.anything(),
    );
  } finally {
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("initDataset keeps the existing name-based registration path", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    const postJson = vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    });

    const datasetByName = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      state,
    });
    await datasetByName.id;

    expect(postJson).toHaveBeenCalledOnce();
    expect(postJson).toHaveBeenCalledWith(
      "api/dataset/register",
      expect.objectContaining({
        project_name: "test-project",
        dataset_name: "test-dataset",
      }),
    );
  } finally {
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("initDataset reports an unknown dataset ID", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    const postJson = vi
      .spyOn(state.appConn(), "post_json")
      .mockResolvedValue([]);

    const dataset = initDataset({
      datasetId: "00000000-0000-0000-0000-000000000099",
      state,
    });

    await expect(dataset.id).rejects.toThrow(
      "Dataset with ID 00000000-0000-0000-0000-000000000099 not found",
    );
    expect(postJson).toHaveBeenCalledOnce();
    expect(postJson).toHaveBeenCalledWith("api/self/get_object_info", {
      object_type: "dataset",
      object_ids: ["00000000-0000-0000-0000-000000000099"],
    });
    expect(postJson).not.toHaveBeenCalledWith(
      "api/dataset/register",
      expect.anything(),
    );
  } finally {
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("initDataset rejects dataset ID updates", () => {
  const optionsWithDescription = {
    datasetId: "00000000-0000-0000-0000-000000000002",
    description: "unsupported update",
  };
  const optionsWithMetadata = {
    datasetId: "00000000-0000-0000-0000-000000000002",
    metadata: { unsupported: "update" },
  };

  expect(() => {
    initDataset(optionsWithDescription);
  }).toThrow(
    "Cannot specify description or metadata when datasetId is provided",
  );
  expect(() => {
    initDataset(optionsWithMetadata);
  }).toThrow(
    "Cannot specify description or metadata when datasetId is provided",
  );
});

test("init accepts dataset with id only", () => {
  // Test that the type system accepts {id: string}
  const datasetIdOnly = { id: "dataset-id-123" };

  // This should compile without type errors
  // We're testing the type system, not the runtime behavior
  expect(datasetIdOnly.id).toBe("dataset-id-123");
  expect("version" in datasetIdOnly).toBe(false);
});

test("init accepts dataset with id and version", () => {
  // Test that the type system accepts {id: string, version?: string}
  const datasetWithVersion = { id: "dataset-id-123", version: "v2" };

  // This should compile without type errors
  expect(datasetWithVersion.id).toBe("dataset-id-123");
  expect(datasetWithVersion.version).toBe("v2");
});

test("init accepts dataset with id and environment", () => {
  const datasetWithEnvironment = {
    id: "dataset-id-123",
    environment: "production",
  };

  expect(datasetWithEnvironment.id).toBe("dataset-id-123");
  expect(datasetWithEnvironment.environment).toBe("production");
});

test("init accepts dataset with id and snapshotName", () => {
  const datasetWithSnapshot = {
    id: "dataset-id-123",
    snapshotName: "123",
  };

  expect(datasetWithSnapshot.id).toBe("dataset-id-123");
  expect(datasetWithSnapshot.snapshotName).toBe("123");
});

function mockInitGitMetadata() {
  vi.spyOn(_exportsForTestingOnly.isomorph, "getRepoInfo").mockResolvedValue(
    undefined,
  );
  vi.spyOn(
    _exportsForTestingOnly.isomorph,
    "getPastNAncestors",
  ).mockResolvedValue([]);
}

const initGitMetadataSettingsCases: Array<{
  name: string;
  orgSettings?: GitMetadataSettings;
  initSettings?: GitMetadataSettings;
  expected: GitMetadataSettings;
}> = [
  {
    name: "uses organization settings by default",
    orgSettings: { collect: "some", fields: ["commit", "branch"] },
    expected: { collect: "some", fields: ["commit", "branch"] },
  },
  {
    name: "does not collect by default when organization settings are absent",
    expected: { collect: "none" },
  },
  {
    name: "preserves explicit opt-in when organization settings are absent",
    initSettings: { collect: "all" },
    expected: { collect: "all" },
  },
  {
    name: "intersects explicit settings with organization settings",
    orgSettings: { collect: "some", fields: ["commit", "branch"] },
    initSettings: { collect: "some", fields: ["branch", "git_diff"] },
    expected: { collect: "some", fields: ["branch"] },
  },
  {
    name: "lets organization settings constrain explicit all",
    orgSettings: { collect: "some", fields: ["commit"] },
    initSettings: { collect: "all" },
    expected: { collect: "some", fields: ["commit"] },
  },
];

test.each(initGitMetadataSettingsCases)(
  "init applies git metadata settings: $name",
  async ({ orgSettings, initSettings, expected }) => {
    const state = await _exportsForTestingOnly.simulateLoginForTests();

    try {
      state.gitMetadataSettings = orgSettings;
      vi.spyOn(state, "login").mockResolvedValue(state as any);
      const getRepoInfo = vi
        .spyOn(_exportsForTestingOnly.isomorph, "getRepoInfo")
        .mockResolvedValue(undefined);
      vi.spyOn(
        _exportsForTestingOnly.isomorph,
        "getPastNAncestors",
      ).mockResolvedValue([]);
      vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
        project: {
          id: "00000000-0000-0000-0000-000000000001",
          name: "test-project",
        },
        experiment: {
          id: "00000000-0000-0000-0000-000000000003",
          project_id: "00000000-0000-0000-0000-000000000001",
          name: "test-experiment",
          public: false,
        },
      });

      const experiment = init({
        project: "test-project",
        experiment: "test-experiment",
        gitMetadataSettings: initSettings,
        setCurrent: false,
        state,
      });

      await experiment.id;

      expect(getRepoInfo).toHaveBeenCalledWith(expected);
    } finally {
      _exportsForTestingOnly.simulateLogoutForTests();
      vi.restoreAllMocks();
    }
  },
);

test("init forwards dataset _internal_btql to experiment register", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    mockInitGitMetadata();

    const datasetFilter = {
      filter: [
        {
          op: "eq",
          left: { op: "ident", name: ["metadata", "model"] },
          right: { op: "literal", value: "gpt-5-mini" },
        },
        {
          op: "isnotnull",
          expr: { op: "ident", name: ["expected"] },
        },
      ],
    };

    let experimentRegisterBody: unknown;
    vi.spyOn(state.appConn(), "post_json")
      .mockResolvedValueOnce({
        project: {
          id: "00000000-0000-0000-0000-000000000001",
          name: "test-project",
        },
        dataset: {
          id: "00000000-0000-0000-0000-000000000002",
          name: "test-dataset",
        },
      })
      .mockImplementationOnce(async (_path, body) => {
        experimentRegisterBody = body;
        return {
          project: {
            id: "00000000-0000-0000-0000-000000000001",
            name: "test-project",
          },
          experiment: {
            id: "00000000-0000-0000-0000-000000000003",
            project_id: "00000000-0000-0000-0000-000000000001",
            name: "test-experiment",
            public: false,
          },
        };
      });

    const dataset = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      version: "123",
      _internal_btql: datasetFilter,
      state,
    });

    const experiment = init({
      project: "test-project",
      experiment: "test-experiment",
      dataset,
      setCurrent: false,
      state,
    });

    await experiment.id;

    expect(experimentRegisterBody).toEqual(
      expect.objectContaining({
        internal_metadata: {
          dataset_filter: datasetFilter,
        },
      }),
    );
  } finally {
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("dataset fetch forwards _internal_btql filter arrays to btql", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);

    const datasetFilter = {
      filter: [
        {
          op: "eq",
          left: { op: "ident", name: ["metadata", "model"] },
          right: { op: "literal", value: "gpt-5-mini" },
        },
        {
          op: "isnotnull",
          expr: { op: "ident", name: ["expected"] },
        },
      ],
      limit: 5,
    };

    vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    });

    let btqlBody: unknown;
    vi.spyOn(state.apiConn(), "post").mockImplementation(
      async (_path, body) => {
        btqlBody = body;
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    );

    const dataset = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      _internal_btql: datasetFilter,
      state,
    });

    const rows: unknown[] = [];
    for await (const row of dataset) {
      rows.push(row);
    }

    expect(rows).toEqual([]);
    expect(btqlBody).toEqual(
      expect.objectContaining({
        query: expect.objectContaining({
          filter: datasetFilter.filter,
          limit: 5,
        }),
      }),
    );
  } finally {
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("dataset fetch retries an internally generated BTQL request after a transient 500", async () => {
  vi.useFakeTimers();
  const state = await _exportsForTestingOnly.simulateLoginForTests();

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("Internal server error", {
          status: 500,
          statusText: "Internal Server Error",
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    state.setFetch(fetchMock as unknown as typeof globalThis.fetch);

    const dataset = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      state,
    });

    const fetchedData = dataset.fetchedData();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_200);
    await expect(fetchedData).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/\/btql$/),
      expect.objectContaining({ method: "POST" }),
    );
  } finally {
    vi.useRealTimers();
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("initDataset applies bt eval internal BTQL runtime value to eval data", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  const previousInternalBtql = globalThis.__bt_eval_internal_btql;
  globalThis.__bt_eval_internal_btql = { sample: 5 };

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    });

    const dataset = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      state,
    });

    await expect(dataset.toEvalData()).resolves.toEqual({
      dataset_id: "00000000-0000-0000-0000-000000000002",
      _internal_btql: {
        sample: 5,
      },
    });
  } finally {
    globalThis.__bt_eval_internal_btql = previousInternalBtql;
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("legacy initDataset applies bt eval internal BTQL runtime value", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  const previousInternalBtql = globalThis.__bt_eval_internal_btql;
  globalThis.__bt_eval_internal_btql = { sample: 5 };

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    });

    const dataset = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      state,
    });

    await expect(dataset.toEvalData()).resolves.toEqual({
      dataset_id: "00000000-0000-0000-0000-000000000002",
      _internal_btql: {
        sample: 5,
      },
    });
  } finally {
    globalThis.__bt_eval_internal_btql = previousInternalBtql;
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("initDataset merges bt eval internal BTQL with existing _internal_btql", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  const previousInternalBtql = globalThis.__bt_eval_internal_btql;
  globalThis.__bt_eval_internal_btql = {
    sample: 5,
    limit: 7,
  };

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    });

    const dataset = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      _internal_btql: {
        filter: "metadata.kind = 'synthetic'",
      },
      state,
    });

    await expect(dataset.toEvalData()).resolves.toEqual({
      dataset_id: "00000000-0000-0000-0000-000000000002",
      _internal_btql: {
        filter: "metadata.kind = 'synthetic'",
        limit: 7,
        sample: 5,
      },
    });
  } finally {
    globalThis.__bt_eval_internal_btql = previousInternalBtql;
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("initDataset preserves explicit _internal_btql sample", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  const previousInternalBtql = globalThis.__bt_eval_internal_btql;
  globalThis.__bt_eval_internal_btql = {
    sample: 5,
    limit: 7,
  };

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    });

    const dataset = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      _internal_btql: {
        filter: "metadata.kind = 'synthetic'",
        sample: 2,
      },
      state,
    });

    await expect(dataset.toEvalData()).resolves.toEqual({
      dataset_id: "00000000-0000-0000-0000-000000000002",
      _internal_btql: {
        filter: "metadata.kind = 'synthetic'",
        limit: 7,
        sample: 2,
      },
    });
  } finally {
    globalThis.__bt_eval_internal_btql = previousInternalBtql;
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("initDataset keeps eval data unchanged without bt eval internal BTQL runtime value", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  const previousInternalBtql = globalThis.__bt_eval_internal_btql;
  globalThis.__bt_eval_internal_btql = undefined;

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    });

    const dataset = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      state,
    });

    await expect(dataset.toEvalData()).resolves.toEqual({
      dataset_id: "00000000-0000-0000-0000-000000000002",
    });
  } finally {
    globalThis.__bt_eval_internal_btql = previousInternalBtql;
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("dataset fetch forwards bt eval internal BTQL runtime value to btql", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  const previousInternalBtql = globalThis.__bt_eval_internal_btql;
  globalThis.__bt_eval_internal_btql = { sample: 5 };

  try {
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    });

    let btqlBody: unknown;
    vi.spyOn(state.apiConn(), "post").mockImplementation(
      async (_path, body) => {
        btqlBody = body;
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    );

    const dataset = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      state,
    });

    const rows: unknown[] = [];
    for await (const row of dataset) {
      rows.push(row);
    }

    expect(rows).toEqual([]);
    expect(btqlBody).toEqual(
      expect.objectContaining({
        query: expect.objectContaining({
          sample: 5,
        }),
      }),
    );
  } finally {
    globalThis.__bt_eval_internal_btql = previousInternalBtql;
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("initDataset prefers version over environment in eval data", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
    project: {
      id: "00000000-0000-0000-0000-000000000001",
      name: "test-project",
    },
    dataset: {
      id: "00000000-0000-0000-0000-000000000002",
      name: "test-dataset",
    },
  });

  const dataset = initDataset({
    project: "test-project",
    dataset: "test-dataset",
    version: "123",
    environment: "production",
    state,
  });

  await expect(dataset.toEvalData()).resolves.toEqual({
    dataset_id: "00000000-0000-0000-0000-000000000002",
    dataset_version: "123",
  });

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("dataset.toEvalData preserves dataset_environment", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  vi.spyOn(state.apiConn(), "get_json").mockResolvedValue({
    object_version: "123",
  });
  vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
    project: {
      id: "00000000-0000-0000-0000-000000000001",
      name: "test-project",
    },
    dataset: {
      id: "00000000-0000-0000-0000-000000000002",
      name: "test-dataset",
    },
  });

  const dataset = initDataset({
    project: "test-project",
    dataset: "test-dataset",
    environment: "production",
    state,
  });

  await expect(dataset.version()).resolves.toBe("123");
  await expect(dataset.toEvalData()).resolves.toEqual({
    dataset_id: "00000000-0000-0000-0000-000000000002",
    dataset_environment: "production",
  });

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("dataset.toEvalData preserves dataset_snapshot_name", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  const postJson = vi
    .spyOn(state.appConn(), "post_json")
    .mockResolvedValueOnce({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    })
    .mockResolvedValueOnce([
      {
        id: "00000000-0000-0000-0000-000000000004",
        dataset_id: "00000000-0000-0000-0000-000000000002",
        name: "123",
        description: null,
        xact_id: "456",
        created: "2026-03-31T00:00:00.000Z",
      },
    ]);

  const dataset = initDataset({
    project: "test-project",
    dataset: "test-dataset",
    snapshotName: "123",
    state,
  });

  await expect(dataset.version()).resolves.toBe("456");
  await expect(dataset.toEvalData()).resolves.toEqual({
    dataset_id: "00000000-0000-0000-0000-000000000002",
    dataset_snapshot_name: "123",
  });
  expect(postJson).toHaveBeenNthCalledWith(2, "api/dataset_snapshot/get", {
    dataset_id: "00000000-0000-0000-0000-000000000002",
    name: "123",
  });

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("experiment.summarize resolves explicit comparison experiment name", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  const memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();
  const experiment = _exportsForTestingOnly.initTestExperiment(
    "test-evaluator",
    "test-project",
  );

  try {
    const getJson = vi
      .spyOn(state.apiConn(), "get_json")
      .mockImplementation(async (path, args) => {
        if (path === "v1/experiment/base-exp-id") {
          return { name: "base-exp" };
        }
        if (path === "/experiment-comparison2") {
          expect(args).toEqual({
            experiment_id: "test-evaluator",
            base_experiment_id: "base-exp-id",
          });
          return { scores: {}, metrics: {} };
        }
        throw new Error(`Unexpected get_json call: ${path}`);
      });

    const summary = await experiment.summarize({
      comparisonExperimentId: "base-exp-id",
    });

    expect(summary.comparisonExperimentName).toBe("base-exp");
    expect(getJson).toHaveBeenCalledWith("v1/experiment/base-exp-id");
    expect(getJson).toHaveBeenCalledWith(
      "/experiment-comparison2",
      {
        experiment_id: "test-evaluator",
        base_experiment_id: "base-exp-id",
      },
      3,
    );
  } finally {
    await memoryLogger.flush();
    _exportsForTestingOnly.clearTestBackgroundLogger();
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  }
});

test("dataset.version preserves pinned-version fast path", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  const login = vi.spyOn(state, "login").mockResolvedValue(state as any);
  const postJson = vi.spyOn(state.appConn(), "post_json");

  const dataset = initDataset({
    project: "test-project",
    dataset: "test-dataset",
    version: "123",
    state,
  });

  await expect(dataset.version()).resolves.toBe("123");
  expect(login).not.toHaveBeenCalled();
  expect(postJson).not.toHaveBeenCalled();

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test.each([
  ["surviving rows", false, false],
  ["all rows deleted", true, false],
  ["cached rows", true, true],
])(
  "dataset.createSnapshot uses a server transaction after deletes (%s)",
  async (_name, allDeleted, cacheRows) => {
    const state = await _exportsForTestingOnly.simulateLoginForTests();
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    const postJson = vi
      .spyOn(state.appConn(), "post_json")
      .mockResolvedValueOnce({
        project: { id: "project-id", name: "test-project" },
        dataset: { id: "dataset-id", name: "test-dataset" },
      })
      .mockResolvedValueOnce({
        dataset_snapshot: {
          id: "00000000-0000-0000-0000-000000000004",
          dataset_id: "00000000-0000-0000-0000-000000000002",
          name: "after-delete",
          description: null,
          xact_id: "1000197874946873171",
          created: "2026-03-31T00:00:00.000Z",
        },
        found_existing: false,
      });
    vi.spyOn(state.apiConn(), "post").mockResolvedValue(
      new Response(
        JSON.stringify({
          data:
            allDeleted && !cacheRows
              ? []
              : [{ id: "a", input: "a", _xact_id: "100" }],
        }),
      ),
    );
    const get = vi
      .spyOn(state.apiConn(), "get")
      .mockResolvedValue(new Response("1000197874946873171"));
    const dataset = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      state,
    });
    const flush = vi.spyOn(dataset, "flush").mockResolvedValue();
    const version = vi.spyOn(dataset, "version");

    try {
      if (cacheRows) {
        await dataset.fetchedData();
      }
      await dataset.createSnapshot({ name: "after-delete" });
      expect(version).not.toHaveBeenCalled();
      expect(get).toHaveBeenCalledWith("xact-id");
      expect(flush.mock.invocationCallOrder[0]).toBeLessThan(
        get.mock.invocationCallOrder[0],
      );
      expect(postJson).toHaveBeenLastCalledWith(
        "api/dataset_snapshot/register",
        expect.objectContaining({ xact_id: "1000197874946873171" }),
      );
    } finally {
      _exportsForTestingOnly.simulateLogoutForTests();
      vi.restoreAllMocks();
    }
  },
);

test.each([
  { version: "123" },
  { snapshotName: "saved" },
  { environment: "production" },
])(
  "dataset.createSnapshot preserves pins and forwards update (%j)",
  async (pin) => {
    const state = await _exportsForTestingOnly.simulateLoginForTests();
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    const postJson = vi
      .spyOn(state.appConn(), "post_json")
      .mockResolvedValueOnce({
        project: {
          id: "00000000-0000-0000-0000-000000000001",
          name: "test-project",
        },
        dataset: {
          id: "00000000-0000-0000-0000-000000000002",
          name: "test-dataset",
        },
      });
    const snapshot = {
      dataset_snapshot: {
        id: "00000000-0000-0000-0000-000000000004",
        dataset_id: "00000000-0000-0000-0000-000000000002",
        name: "snapshot",
        description: "updated description",
        xact_id: "123",
        created: "2026-03-31T00:00:00.000Z",
      },
      found_existing: true,
    };
    if (pin.snapshotName) {
      postJson.mockResolvedValueOnce([snapshot.dataset_snapshot]);
    }
    postJson.mockResolvedValueOnce(snapshot);
    vi.spyOn(state.apiConn(), "get_json").mockResolvedValue({
      object_version: "123",
    });
    const get = vi
      .spyOn(state.apiConn(), "get")
      .mockRejectedValue(new Error("Unexpected transaction request"));

    const dataset = initDataset({
      project: "test-project",
      dataset: "test-dataset",
      ...pin,
      state,
    });

    await expect(
      dataset.createSnapshot({
        name: "snapshot",
        description: "updated description",
        update: true,
      }),
    ).resolves.toMatchObject({
      id: "00000000-0000-0000-0000-000000000004",
      xact_id: "123",
    });

    expect(get).not.toHaveBeenCalled();
    expect(postJson).toHaveBeenLastCalledWith("api/dataset_snapshot/register", {
      dataset_id: "00000000-0000-0000-0000-000000000002",
      dataset_snapshot_name: "snapshot",
      description: "updated description",
      xact_id: "123",
      update: true,
    });

    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  },
);

test("dataset.getSnapshot looks up snapshots by name", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  const postJson = vi
    .spyOn(state.appConn(), "post_json")
    .mockResolvedValueOnce({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    })
    .mockResolvedValueOnce([
      {
        id: "00000000-0000-0000-0000-000000000004",
        dataset_id: "00000000-0000-0000-0000-000000000002",
        name: "snapshot",
        description: null,
        xact_id: "123",
        created: "2026-03-31T00:00:00.000Z",
      },
    ]);

  const dataset = initDataset({
    project: "test-project",
    dataset: "test-dataset",
    state,
  });

  await expect(
    dataset.getSnapshot({
      snapshotName: "snapshot",
    }),
  ).resolves.toMatchObject({
    id: "00000000-0000-0000-0000-000000000004",
    name: "snapshot",
    xact_id: "123",
  });

  expect(postJson).toHaveBeenNthCalledWith(2, "api/dataset_snapshot/get", {
    dataset_id: "00000000-0000-0000-0000-000000000002",
    name: "snapshot",
  });

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("dataset.getSnapshot looks up snapshots by xact id", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  const postJson = vi
    .spyOn(state.appConn(), "post_json")
    .mockResolvedValueOnce({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    })
    .mockResolvedValueOnce([
      {
        id: "00000000-0000-0000-0000-000000000004",
        dataset_id: "00000000-0000-0000-0000-000000000002",
        name: "snapshot",
        description: null,
        xact_id: "123",
        created: "2026-03-31T00:00:00.000Z",
      },
    ]);

  const dataset = initDataset({
    project: "test-project",
    dataset: "test-dataset",
    state,
  });

  await expect(
    dataset.getSnapshot({
      xactId: "123",
    }),
  ).resolves.toMatchObject({
    id: "00000000-0000-0000-0000-000000000004",
    name: "snapshot",
    xact_id: "123",
  });

  expect(postJson).toHaveBeenNthCalledWith(2, "api/dataset_snapshot/get", {
    dataset_id: "00000000-0000-0000-0000-000000000002",
    xact_id: "123",
  });

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("dataset.updateSnapshot patches snapshot metadata by id", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  const postJson = vi
    .spyOn(state.appConn(), "post_json")
    .mockResolvedValueOnce({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    })
    .mockResolvedValueOnce({
      id: "00000000-0000-0000-0000-000000000004",
      dataset_id: "00000000-0000-0000-0000-000000000002",
      name: "renamed snapshot",
      description: null,
      xact_id: "123",
      created: "2026-03-31T00:00:00.000Z",
    });

  const dataset = initDataset({
    project: "test-project",
    dataset: "test-dataset",
    state,
  });

  await expect(
    dataset.updateSnapshot("00000000-0000-0000-0000-000000000004", {
      name: "renamed snapshot",
      description: null,
    }),
  ).resolves.toMatchObject({
    id: "00000000-0000-0000-0000-000000000004",
    name: "renamed snapshot",
    description: null,
  });

  expect(postJson).toHaveBeenNthCalledWith(2, "api/dataset_snapshot/patch_id", {
    id: "00000000-0000-0000-0000-000000000004",
    name: "renamed snapshot",
    description: null,
  });

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("dataset.restorePreview posts restore preview request", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  vi.spyOn(state.appConn(), "post_json").mockResolvedValueOnce({
    project: {
      id: "00000000-0000-0000-0000-000000000001",
      name: "test-project",
    },
    dataset: {
      id: "00000000-0000-0000-0000-000000000002",
      name: "test-dataset",
    },
  });
  const postJson = vi
    .spyOn(state.apiConn(), "post_json")
    .mockResolvedValueOnce({
      rows_to_restore: 3,
      rows_to_delete: 1,
    });

  const dataset = initDataset({
    project: "test-project",
    dataset: "test-dataset",
    state,
  });

  await expect(
    dataset.restorePreview({
      version: "123",
    }),
  ).resolves.toEqual({
    rows_to_restore: 3,
    rows_to_delete: 1,
  });

  expect(postJson).toHaveBeenNthCalledWith(
    1,
    "v1/dataset/00000000-0000-0000-0000-000000000002/restore/preview",
    {
      version: "123",
    },
  );

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("dataset.restore posts restore request", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  vi.spyOn(state.appConn(), "post_json").mockResolvedValueOnce({
    project: {
      id: "00000000-0000-0000-0000-000000000001",
      name: "test-project",
    },
    dataset: {
      id: "00000000-0000-0000-0000-000000000002",
      name: "test-dataset",
    },
  });
  const postJson = vi
    .spyOn(state.apiConn(), "post_json")
    .mockResolvedValueOnce({
      xact_id: "456",
      rows_restored: 3,
      rows_deleted: 1,
    });

  const dataset = initDataset({
    project: "test-project",
    dataset: "test-dataset",
    state,
  });

  await expect(
    dataset.restore({
      version: "123",
    }),
  ).resolves.toEqual({
    xact_id: "456",
    rows_restored: 3,
    rows_deleted: 1,
  });

  expect(postJson).toHaveBeenNthCalledWith(
    1,
    "v1/dataset/00000000-0000-0000-0000-000000000002/restore",
    {
      version: "123",
    },
  );

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("init keeps plain dataset refs attached to the experiment", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  mockInitGitMetadata();
  vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
    project: {
      id: "00000000-0000-0000-0000-000000000001",
      name: "test-project",
    },
    experiment: {
      id: "00000000-0000-0000-0000-000000000003",
      project_id: "00000000-0000-0000-0000-000000000001",
      name: "test-experiment",
      public: false,
    },
  });

  const experiment = init({
    project: "test-project",
    experiment: "test-experiment",
    dataset: {
      id: "00000000-0000-0000-0000-000000000002",
    },
    setCurrent: false,
    state,
  });

  await experiment.id;
  expect(experiment.dataset).toMatchObject({
    id: "00000000-0000-0000-0000-000000000002",
  });

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("init resolves dataset version from Dataset instances before experiment registration", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  mockInitGitMetadata();
  const postJson = vi
    .spyOn(state.appConn(), "post_json")
    .mockResolvedValueOnce({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      dataset: {
        id: "00000000-0000-0000-0000-000000000002",
        name: "test-dataset",
      },
    })
    .mockResolvedValueOnce({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      experiment: {
        id: "00000000-0000-0000-0000-000000000003",
        project_id: "00000000-0000-0000-0000-000000000001",
        name: "test-experiment",
        public: false,
      },
    });

  const dataset = initDataset({
    project: "test-project",
    dataset: "test-dataset",
    state,
  });
  const version = vi.spyOn(dataset, "version").mockResolvedValue("123");

  const experiment = init({
    project: "test-project",
    experiment: "test-experiment",
    dataset,
    setCurrent: false,
    state,
  });

  await experiment.id;

  expect(version).toHaveBeenCalled();
  expect(postJson).toHaveBeenNthCalledWith(
    2,
    "api/experiment/register",
    expect.objectContaining({
      dataset_id: "00000000-0000-0000-0000-000000000002",
      dataset_version: "123",
    }),
  );

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("init resolves dataset environment before experiment registration", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  mockInitGitMetadata();
  const getJson = vi.spyOn(state.apiConn(), "get_json").mockResolvedValue({
    object_version: "123",
  });
  const postJson = vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
    project: {
      id: "00000000-0000-0000-0000-000000000001",
      name: "test-project",
    },
    experiment: {
      id: "00000000-0000-0000-0000-000000000003",
      project_id: "00000000-0000-0000-0000-000000000001",
      name: "test-experiment",
      public: false,
    },
  });

  const experiment = init({
    project: "test-project",
    experiment: "test-experiment",
    dataset: {
      id: "00000000-0000-0000-0000-000000000002",
      environment: "production",
    },
    setCurrent: false,
    state,
  });

  await experiment.id;

  expect(getJson).toHaveBeenCalledWith(
    "environment-object/dataset/00000000-0000-0000-0000-000000000002/production",
    {
      org_name: "test-org-name",
    },
  );
  expect(experiment.dataset).toMatchObject({
    id: "00000000-0000-0000-0000-000000000002",
    environment: "production",
  });
  expect(postJson).toHaveBeenCalledWith(
    "api/experiment/register",
    expect.objectContaining({
      dataset_id: "00000000-0000-0000-0000-000000000002",
      dataset_version: "123",
    }),
  );

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("init resolves dataset environment without org_name when orgName is unset", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  state.orgName = null;
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  mockInitGitMetadata();
  const getJson = vi.spyOn(state.apiConn(), "get_json").mockResolvedValue({
    object_version: "123",
  });
  const postJson = vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
    project: {
      id: "00000000-0000-0000-0000-000000000001",
      name: "test-project",
    },
    experiment: {
      id: "00000000-0000-0000-0000-000000000003",
      project_id: "00000000-0000-0000-0000-000000000001",
      name: "test-experiment",
      public: false,
    },
  });

  const experiment = init({
    project: "test-project",
    experiment: "test-experiment",
    dataset: {
      id: "00000000-0000-0000-0000-000000000002",
      environment: "production",
    },
    setCurrent: false,
    state,
  });

  await experiment.id;

  expect(getJson).toHaveBeenCalledWith(
    "environment-object/dataset/00000000-0000-0000-0000-000000000002/production",
  );
  expect(postJson).toHaveBeenCalledWith(
    "api/experiment/register",
    expect.objectContaining({
      dataset_id: "00000000-0000-0000-0000-000000000002",
      dataset_version: "123",
    }),
  );

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("init prefers dataset version over environment before experiment registration", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  mockInitGitMetadata();
  const getJson = vi.spyOn(state.apiConn(), "get_json");
  const postJson = vi.spyOn(state.appConn(), "post_json").mockResolvedValue({
    project: {
      id: "00000000-0000-0000-0000-000000000001",
      name: "test-project",
    },
    experiment: {
      id: "00000000-0000-0000-0000-000000000003",
      project_id: "00000000-0000-0000-0000-000000000001",
      name: "test-experiment",
      public: false,
    },
  });

  const experiment = init({
    project: "test-project",
    experiment: "test-experiment",
    dataset: {
      id: "00000000-0000-0000-0000-000000000002",
      version: "123",
      environment: "production",
    },
    setCurrent: false,
    state,
  });

  await experiment.id;

  expect(getJson).not.toHaveBeenCalled();
  expect(postJson).toHaveBeenCalledWith(
    "api/experiment/register",
    expect.objectContaining({
      dataset_id: "00000000-0000-0000-0000-000000000002",
      dataset_version: "123",
    }),
  );

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("init resolves dataset snapshots before experiment registration", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  mockInitGitMetadata();
  const postJson = vi
    .spyOn(state.appConn(), "post_json")
    .mockResolvedValueOnce([
      {
        id: "00000000-0000-0000-0000-000000000004",
        dataset_id: "00000000-0000-0000-0000-000000000002",
        name: "123",
        description: null,
        xact_id: "456",
        created: "2026-03-31T00:00:00.000Z",
      },
    ])
    .mockResolvedValueOnce({
      project: {
        id: "00000000-0000-0000-0000-000000000001",
        name: "test-project",
      },
      experiment: {
        id: "00000000-0000-0000-0000-000000000003",
        project_id: "00000000-0000-0000-0000-000000000001",
        name: "test-experiment",
        public: false,
      },
    });

  const experiment = init({
    project: "test-project",
    experiment: "test-experiment",
    dataset: {
      id: "00000000-0000-0000-0000-000000000002",
      snapshotName: "123",
    },
    setCurrent: false,
    state,
  });

  await experiment.id;

  expect(postJson).toHaveBeenNthCalledWith(1, "api/dataset_snapshot/get", {
    dataset_id: "00000000-0000-0000-0000-000000000002",
    name: "123",
  });
  expect(postJson).toHaveBeenNthCalledWith(
    2,
    "api/experiment/register",
    expect.objectContaining({
      dataset_id: "00000000-0000-0000-0000-000000000002",
      dataset_version: "456",
    }),
  );

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

test("init surfaces dataset environment lookup errors instead of falling back to latest", async () => {
  const state = await _exportsForTestingOnly.simulateLoginForTests();
  vi.spyOn(state, "login").mockResolvedValue(state as any);
  mockInitGitMetadata();
  vi.spyOn(state.apiConn(), "get_json").mockRejectedValue(
    new Error("environment lookup failed"),
  );
  const postJson = vi.spyOn(state.appConn(), "post_json");

  const experiment = init({
    project: "test-project",
    experiment: "test-experiment",
    dataset: {
      id: "00000000-0000-0000-0000-000000000002",
      environment: "production",
    },
    setCurrent: false,
    state,
  });

  await expect(experiment.id).rejects.toThrow("environment lookup failed");
  expect(postJson).not.toHaveBeenCalled();

  _exportsForTestingOnly.simulateLogoutForTests();
  vi.restoreAllMocks();
});

describe("prompt and parameters loaders", () => {
  let state: BraintrustState;
  let getJson: ReturnType<typeof vi.spyOn>;
  const promptRow = {
    id: "11111111-1111-4111-8111-111111111111",
    _xact_id: "v1",
    project_id: "22222222-2222-4222-8222-222222222222",
    log_id: "p",
    org_id: "33333333-3333-4333-8333-333333333333",
    name: "Saved prompt",
    slug: "saved-prompt",
    description: null,
    tags: null,
    prompt_data: {
      prompt: {
        type: "chat",
        messages: [{ role: "user", content: "Hello" }],
      },
      options: { model: "gpt-5-mini" },
    },
  } satisfies {
    id: string;
    _xact_id: string;
    project_id: string;
    log_id: "p";
    org_id: string;
    name: string;
    slug: string;
    description: null;
    tags: null;
    prompt_data: {
      prompt: {
        type: "chat";
        messages: Array<{ role: "user"; content: string }>;
      };
      options: { model: string };
    };
  };
  const parametersRow = {
    id: "44444444-4444-4444-8444-444444444444",
    _xact_id: "v1",
    project_id: "55555555-5555-4555-8555-555555555555",
    name: "Saved parameters",
    slug: "saved-parameters",
    description: null,
    function_type: "parameters",
    function_data: {
      type: "parameters",
      data: { prefix: "hello" },
      __schema: {
        type: "object",
        properties: {
          prefix: { type: "string", default: "hello" },
        },
        additionalProperties: true,
      },
    },
  } satisfies {
    id: string;
    _xact_id: string;
    project_id: string;
    name: string;
    slug: string;
    description: null;
    function_type: "parameters";
    function_data: {
      type: "parameters";
      data: { prefix: string };
      __schema: {
        type: string;
        properties: { prefix: { type: string; default: string } };
        additionalProperties: boolean;
      };
    };
  };

  function jsonResponse(data: unknown): Response {
    return new Response(JSON.stringify(data), {
      headers: { "Content-Type": "application/json" },
    });
  }

  function loginResponse(
    ...organizations: Array<{
      id: string;
      name: string;
      apiUrl: string;
    }>
  ): Response {
    return jsonResponse({
      org_info: organizations.map(({ id, name, apiUrl }) => ({
        id,
        name,
        api_url: apiUrl,
        proxy_url: apiUrl,
      })),
    });
  }

  function serverErrorResponse(): Response {
    return new Response("Server error", {
      status: 500,
      statusText: "Internal Server Error",
    });
  }

  function unreadableResponse(init?: ResponseInit): Response {
    const body = new ReadableStream({
      start(controller) {
        controller.error(new TypeError("Response body disconnected"));
      },
    });
    return new Response(body, init);
  }

  beforeEach(async () => {
    state = await _exportsForTestingOnly.simulateLoginForTests();
    vi.spyOn(state, "login").mockResolvedValue(state as any);
    getJson = vi.spyOn(state.apiConn(), "get_json");
  });

  afterEach(() => {
    _exportsForTestingOnly.simulateLogoutForTests();
    vi.restoreAllMocks();
  });

  test("loadPrompt prefers version over environment for project lookup", async () => {
    getJson.mockResolvedValue({ objects: [promptRow] });

    await loadPrompt({
      projectName: "test-project",
      slug: "saved-prompt",
      version: "v1",
      environment: "production",
      state,
    });

    expect(getJson).toHaveBeenCalledWith(
      "v1/prompt",
      expect.objectContaining({
        project_name: "test-project",
        slug: "saved-prompt",
        version: "v1",
      }),
    );
    expect(getJson.mock.calls[0][1]).not.toHaveProperty("environment");
  });

  test("loadPrompt prefers version over environment for id lookup", async () => {
    getJson.mockResolvedValue(promptRow);

    await loadPrompt({
      id: promptRow.id,
      version: "v1",
      environment: "production",
      state,
    });

    expect(getJson).toHaveBeenCalledWith(`v1/prompt/${promptRow.id}`, {
      version: "v1",
    });
  });

  describe("credential and cache isolation", () => {
    test("loadPrompt uses an explicit API key without changing the existing login", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          loginResponse({
            id: "prompt-org-id",
            name: "test-org-name",
            apiUrl: "https://prompt-api.test",
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ objects: [promptRow] }))
        .mockResolvedValueOnce(serverErrorResponse());
      const globalCacheGet = vi.spyOn(
        getLoaderCaches(state).promptCache,
        "get",
      );
      const globalCacheSet = vi.spyOn(
        getLoaderCaches(state).promptCache,
        "set",
      );

      const options = {
        projectName: "test-project",
        slug: "saved-prompt",
        apiKey: "prompt-api-key",
        fetch: fetchMock,
      };

      await loadPrompt(options);
      const cachedPrompt = await loadPrompt(options);

      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        "https://braintrust.dev/api/apikey/login",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer prompt-api-key",
          }),
        }),
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        expect.stringMatching(/^https:\/\/prompt-api\.test\/v1\/prompt\?/),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer prompt-api-key",
          }),
        }),
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        expect.stringMatching(/^https:\/\/prompt-api\.test\/v1\/prompt\?/),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer prompt-api-key",
          }),
        }),
      );
      expect(
        fetchMock.mock.calls.filter(([url]) =>
          String(url).endsWith("/api/apikey/login"),
        ),
      ).toHaveLength(1);
      expect(cachedPrompt.id).toBe(promptRow.id);
      expect(getJson).not.toHaveBeenCalled();
      expect(globalCacheGet).not.toHaveBeenCalled();
      expect(globalCacheSet).not.toHaveBeenCalled();
      expect(state.loginToken).toBe("___TEST_API_KEY__THIS_IS_NOT_REAL___");
    });

    test("loadPrompt falls back when the response body stream fails", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          loginResponse({
            id: "prompt-org-id",
            name: "test-org-name",
            apiUrl: "https://prompt-api.test",
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ objects: [promptRow] }))
        .mockResolvedValueOnce(
          unreadableResponse({
            headers: { "Content-Type": "application/json" },
          }),
        )
        .mockResolvedValueOnce(
          new Response("not JSON", {
            headers: { "Content-Type": "application/json" },
          }),
        );
      const options = {
        projectName: "test-project",
        slug: "saved-prompt",
        apiKey: "prompt-api-key",
        fetch: fetchMock,
        state,
      };

      await loadPrompt(options);

      expect((await loadPrompt(options)).id).toBe(promptRow.id);
      await expect(loadPrompt(options)).rejects.toBeInstanceOf(SyntaxError);
    });

    test("logged-in loadPrompt falls back on transport failures", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ objects: [promptRow] }))
        .mockRejectedValueOnce(new TypeError("Network unavailable"))
        .mockResolvedValueOnce(
          unreadableResponse({
            headers: { "Content-Type": "application/json" },
          }),
        );
      state.setFetch(fetchMock as unknown as typeof globalThis.fetch);
      const options = {
        projectName: "test-project",
        slug: "saved-prompt",
        state,
      };

      await loadPrompt(options);

      expect((await loadPrompt(options)).id).toBe(promptRow.id);
      expect((await loadPrompt(options)).id).toBe(promptRow.id);
    });

    test("loadPrompt preserves authentication failures when the error body stream fails", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          loginResponse({
            id: "prompt-org-id",
            name: "test-org-name",
            apiUrl: "https://prompt-api.test",
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ objects: [promptRow] }))
        .mockResolvedValueOnce(
          unreadableResponse({
            status: 401,
            statusText: "Unauthorized",
          }),
        );
      const options = {
        projectName: "test-project",
        slug: "saved-prompt",
        apiKey: "prompt-api-key",
        fetch: fetchMock,
        state,
      };

      await loadPrompt(options);

      await expect(loadPrompt(options)).rejects.toMatchObject({
        status: 401,
        text: "Unauthorized",
        data: "Unable to read response body",
        cause: expect.any(TypeError),
      });
    });

    test("loader credential sessions only retain the authenticated connection", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        loginResponse({
          id: "prompt-org-id",
          name: "test-org-name",
          apiUrl: "https://prompt-api.test",
        }),
      );
      const options = await state._internalResolveLoaderLoginOptions({
        apiKey: "prompt-api-key",
        fetch: fetchMock as unknown as typeof globalThis.fetch,
      });

      const requestState = await state._internalGetLoaderState(options);

      expect(requestState).not.toBeInstanceOf(BraintrustState);
      expect(requestState).toEqual(
        expect.objectContaining({
          appUrl: "https://braintrust.dev",
          orgId: "prompt-org-id",
          apiConn: expect.any(Function),
        }),
      );
      expect(requestState).not.toHaveProperty("promptCache");
      expect(requestState).not.toHaveProperty("spanCache");
    });

    test("loadPrompt keeps explicit API key caches isolated", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          loginResponse({
            id: "prompt-org-id",
            name: "test-org-name",
            apiUrl: "https://prompt-api.test",
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ objects: [promptRow] }))
        .mockResolvedValueOnce(
          loginResponse({
            id: "prompt-org-id",
            name: "test-org-name",
            apiUrl: "https://prompt-api.test",
          }),
        )
        .mockResolvedValueOnce(serverErrorResponse());

      await loadPrompt({
        projectName: "test-project",
        slug: "saved-prompt",
        apiKey: "first-prompt-api-key",
        fetch: fetchMock,
      });

      await expect(
        loadPrompt({
          projectName: "test-project",
          slug: "saved-prompt",
          apiKey: "second-prompt-api-key",
          fetch: fetchMock,
        }),
      ).rejects.toThrow("not found on server or in local cache");
    });

    test("loadPrompt resolves explicit credentials against state login defaults", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          loginResponse(
            {
              id: "other-org-id",
              name: "other-org",
              apiUrl: "https://other-api.test",
            },
            {
              id: "self-hosted-org-id",
              name: "self-hosted-org",
              apiUrl: "https://api.self-hosted.test",
            },
          ),
        )
        .mockResolvedValueOnce(jsonResponse({ objects: [promptRow] }));
      const selfHostedState = new BraintrustState({
        appUrl: "https://app.self-hosted.test",
        orgName: "self-hosted-org",
        fetch: fetchMock as unknown as typeof globalThis.fetch,
        noExitFlush: true,
      });

      expect(selfHostedState.appUrl).toBeNull();
      await loadPrompt({
        projectName: "test-project",
        slug: "saved-prompt",
        apiKey: "self-hosted-api-key",
        state: selfHostedState,
      });

      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        "https://app.self-hosted.test/api/apikey/login",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer self-hosted-api-key",
          }),
        }),
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        expect.stringMatching(
          /^https:\/\/api\.self-hosted\.test\/v1\/prompt\?/,
        ),
        expect.any(Object),
      );
    });

    test("loader credential overrides reuse connection defaults without inheriting the active organization", async () => {
      const activeFetch = vi.fn();
      const loggedInState = BraintrustState.deserialize(
        {
          appUrl: "https://active-app.test",
          appPublicUrl: "https://active-app.test",
          orgName: "active-org",
          orgId: "active-org-id",
          apiUrl: "https://active-api.test",
          proxyUrl: "https://active-api.test",
          loginToken: "active-api-key",
        },
        {
          fetch: activeFetch as unknown as typeof globalThis.fetch,
          noExitFlush: true,
        },
      );

      const apiKeyOverride =
        await loggedInState._internalResolveLoaderLoginOptions({
          apiKey: "request-api-key",
        });
      expect(apiKeyOverride).toEqual(
        expect.objectContaining({
          apiKey: "request-api-key",
          appUrl: "https://active-app.test",
          fetch: activeFetch,
        }),
      );
      expect(apiKeyOverride.orgName).toBeUndefined();
      expect(apiKeyOverride.existingState).toBeUndefined();

      activeFetch
        .mockResolvedValueOnce(
          loginResponse({
            id: "request-org-id",
            name: "request-org",
            apiUrl: "https://request-api.test",
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ objects: [promptRow] }));
      await loadPrompt({
        projectName: "test-project",
        slug: "saved-prompt",
        apiKey: "request-api-key",
        state: loggedInState,
      });

      const appUrlOverride =
        await loggedInState._internalResolveLoaderLoginOptions({
          appUrl: "https://request-app.test",
        });
      expect(appUrlOverride).toEqual(
        expect.objectContaining({
          apiKey: "active-api-key",
          appUrl: "https://request-app.test",
          orgName: "active-org",
          fetch: activeFetch,
        }),
      );
      expect(appUrlOverride.existingState).toBeUndefined();

      const replacementFetch = vi.fn().mockResolvedValue(
        loginResponse({
          id: "replacement-org-id",
          name: "replacement-org",
          apiUrl: "https://replacement-api.test",
        }),
      );
      await loggedInState.login({
        apiKey: "replacement-api-key",
        fetch: replacementFetch as unknown as typeof globalThis.fetch,
        forceLogin: true,
      });

      const overrideAfterRelogin =
        await loggedInState._internalResolveLoaderLoginOptions({
          apiKey: "another-request-api-key",
        });
      expect(overrideAfterRelogin.fetch).toBe(replacementFetch);
    });

    test("loader cache namespaces follow the active login organization selector", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        loginResponse({
          id: "second-org-id",
          name: "second-org",
          apiUrl: "https://second-api.test",
        }),
      );
      const switchingState = new BraintrustState({
        apiKey: "shared-api-key",
        orgName: "first-org",
        fetch: fetchMock as unknown as typeof globalThis.fetch,
        noExitFlush: true,
      });

      await switchingState.login({
        orgName: "second-org",
        forceLogin: true,
      });
      const options = await switchingState._internalResolveLoaderLoginOptions(
        {},
      );

      expect(options.orgName).toBe("second-org");
      expect(options.credentialCacheNamespace).toBe(
        JSON.stringify([
          "loader-credential",
          "https://www.braintrust.dev",
          "second-org",
          "shared-api-key",
        ]),
      );
    });

    test("loadPrompt uses the persistent credential cache after a transient login failure", async () => {
      const cacheDir = join(
        tmpdir(),
        `load-prompt-login-fallback-${Date.now()}-${Math.random()}`,
      );
      const onlineFetch = vi
        .fn()
        .mockResolvedValueOnce(
          loginResponse({
            id: "prompt-org-id",
            name: "prompt-org-name",
            apiUrl: "https://prompt-api.test",
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ objects: [promptRow] }));

      try {
        const onlineState = new BraintrustState({
          appUrl: "https://braintrust.test",
          apiKey: "prompt-api-key",
          fetch: onlineFetch as unknown as typeof globalThis.fetch,
          noExitFlush: true,
        });
        const onlineDiskCache = new DiskCache<PromptDiskCacheEntry>({
          cacheDir,
          logWarnings: false,
        });
        const diskCacheSet = vi.spyOn(onlineDiskCache, "set");
        getLoaderCaches(onlineState).promptCache = new PromptCache({
          diskCache: onlineDiskCache,
        });
        await onlineState.login({});
        await loadPrompt({
          projectName: "test-project",
          slug: "saved-prompt",
          state: onlineState,
        });
        expect(diskCacheSet).toHaveBeenCalledOnce();
        expect(diskCacheSet.mock.calls[0][1].resolvedOrgIdentity).toBe(
          JSON.stringify([
            "loader-org",
            "https://braintrust.test",
            "prompt-org-id",
          ]),
        );
        expect(diskCacheSet.mock.calls[0][1].resolvedOrgIdentity).not.toContain(
          "prompt-api-key",
        );

        const offlineFetch = vi
          .fn()
          .mockRejectedValue(new TypeError("Network unavailable"));
        const offlineState = new BraintrustState({
          appUrl: "https://braintrust.test",
          fetch: offlineFetch as unknown as typeof globalThis.fetch,
          noExitFlush: true,
        });
        getLoaderCaches(offlineState).promptCache = new PromptCache({
          diskCache: new DiskCache({ cacheDir, logWarnings: false }),
        });

        const cachedPrompt = await loadPrompt({
          projectName: "test-project",
          slug: "saved-prompt",
          apiKey: "prompt-api-key",
          state: offlineState,
        });

        expect(cachedPrompt.id).toBe(promptRow.id);
        expect(offlineFetch).toHaveBeenCalledOnce();

        const rejectedFetch = vi.fn().mockResolvedValue(
          new Response("Invalid API key", {
            status: 401,
            statusText: "Unauthorized",
          }),
        );
        const rejectedState = new BraintrustState({
          appUrl: "https://braintrust.test",
          fetch: rejectedFetch as unknown as typeof globalThis.fetch,
          noExitFlush: true,
        });
        getLoaderCaches(rejectedState).promptCache = new PromptCache({
          diskCache: new DiskCache({ cacheDir, logWarnings: false }),
        });

        await expect(
          loadPrompt({
            projectName: "test-project",
            slug: "saved-prompt",
            apiKey: "prompt-api-key",
            state: rejectedState,
          }),
        ).rejects.toThrow("401: Unauthorized");
      } finally {
        await rm(cacheDir, { recursive: true, force: true });
      }
    });

    test("loadPrompt isolates ambient caches after forceLogin switches organizations", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          loginResponse({
            id: "first-org-id",
            name: "first-org",
            apiUrl: "https://first-api.test",
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ objects: [promptRow] }))
        .mockResolvedValueOnce(
          loginResponse({
            id: "second-org-id",
            name: "second-org",
            apiUrl: "https://second-api.test",
          }),
        )
        .mockResolvedValueOnce(serverErrorResponse());
      const switchingState = new BraintrustState({
        apiKey: "first-api-key",
        fetch: fetchMock as unknown as typeof globalThis.fetch,
        noExitFlush: true,
      });
      getLoaderCaches(switchingState).promptCache = new PromptCache({
        memoryCache: new LRUCache<string, PromptMemoryCacheEntry>({ max: 10 }),
      });

      await switchingState.login({});
      await loadPrompt({
        projectName: "test-project",
        slug: "saved-prompt",
        state: switchingState,
      });
      await switchingState.login({
        apiKey: "second-api-key",
        forceLogin: true,
      });

      await expect(
        loadPrompt({
          projectName: "test-project",
          slug: "saved-prompt",
          state: switchingState,
        }),
      ).rejects.toThrow("not found on server or in local cache");
    });

    test("loadPrompt does not read legacy unnamespaced cache entries", async () => {
      getLoaderCaches(state).promptCache = new PromptCache({
        memoryCache: new LRUCache<string, PromptMemoryCacheEntry>({ max: 10 }),
      });
      await getLoaderCaches(state).promptCache.set(
        {
          projectName: "test-project",
          slug: "saved-prompt",
          version: "latest",
        },
        new Prompt(promptRow, {}, false),
      );
      getJson.mockRejectedValue(
        new FailedHTTPResponse(500, "Internal Server Error", "Unavailable"),
      );

      await expect(
        loadPrompt({
          projectName: "test-project",
          slug: "saved-prompt",
          state,
        }),
      ).rejects.toThrow("not found on server or in local cache");
    });

    test("loadPrompt never falls back on ambient authentication rejection", async () => {
      getJson
        .mockResolvedValueOnce({ objects: [promptRow] })
        .mockRejectedValueOnce(
          Object.assign(new Error("401: Unauthorized (Invalid API key)"), {
            status: 401,
          }),
        );

      await loadPrompt({
        projectName: "test-project",
        slug: "saved-prompt",
        state,
      });

      await expect(
        loadPrompt({
          projectName: "test-project",
          slug: "saved-prompt",
          state,
        }),
      ).rejects.toThrow("401: Unauthorized");
    });

    test("loadPrompt never falls back when the requested organization is unavailable", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          loginResponse({
            id: "prompt-org-id",
            name: "prompt-org-name",
            apiUrl: "https://prompt-api.test",
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ objects: [promptRow] }))
        .mockResolvedValueOnce(
          loginResponse({
            id: "other-org-id",
            name: "other-org-name",
            apiUrl: "https://other-api.test",
          }),
        );
      const scopedState = new BraintrustState({
        apiKey: "prompt-api-key",
        orgName: "prompt-org-name",
        fetch: fetchMock as unknown as typeof globalThis.fetch,
        noExitFlush: true,
      });

      await loadPrompt({
        projectName: "test-project",
        slug: "saved-prompt",
        state: scopedState,
      });

      await expect(
        loadPrompt({
          projectName: "test-project",
          slug: "saved-prompt",
          forceLogin: true,
          state: scopedState,
        }),
      ).rejects.toThrow(
        "Organization prompt-org-name not found. Must be one of other-org-name",
      );
    });

    test("loadParameters uses request-local credentials and isolated caches", async () => {
      getLoaderCaches(state).parametersCache = new ParametersCache({
        memoryCache: new LRUCache<string, ParametersMemoryCacheEntry>({
          max: 10,
        }),
      });
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          loginResponse({
            id: "parameters-org-id",
            name: "test-org-name",
            apiUrl: "https://parameters-api.test",
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ objects: [parametersRow] }))
        .mockResolvedValueOnce(
          loginResponse({
            id: "parameters-org-id",
            name: "test-org-name",
            apiUrl: "https://parameters-api.test",
          }),
        )
        .mockResolvedValueOnce(serverErrorResponse());

      await loadParameters({
        projectName: "test-project",
        slug: "saved-parameters",
        apiKey: "first-parameters-api-key",
        fetch: fetchMock,
        state,
      });

      await expect(
        loadParameters({
          projectName: "test-project",
          slug: "saved-parameters",
          apiKey: "second-parameters-api-key",
          fetch: fetchMock,
          state,
        }),
      ).rejects.toThrow("not found on server or in local cache");
      expect(state.loginToken).toBe("___TEST_API_KEY__THIS_IS_NOT_REAL___");
    });

    test("loadParameters never falls back on ambient authentication rejection", async () => {
      getJson
        .mockResolvedValueOnce({ objects: [parametersRow] })
        .mockRejectedValueOnce(
          new FailedHTTPResponse(403, "Forbidden", "Revoked API key"),
        );

      await loadParameters({
        projectName: "test-project",
        slug: "saved-parameters",
        state,
      });

      await expect(
        loadParameters({
          projectName: "test-project",
          slug: "saved-parameters",
          state,
        }),
      ).rejects.toThrow("403: Forbidden");
    });

    test("resolved parameter caches validate the organization identity", async () => {
      const cache = new ParametersCache({
        memoryCache: new LRUCache<string, ParametersMemoryCacheEntry>({
          max: 10,
        }),
      });
      const parameters = new RemoteEvalParameters(parametersRow);
      const key = {
        projectName: "test-project",
        slug: "saved-parameters",
        version: "latest",
      };

      await cache.withNamespace("credential", "first-org").set(key, parameters);

      expect(
        await cache.withNamespace("credential", "first-org").get(key),
      ).toBe(parameters);
      expect(await cache.withNamespace("credential").get(key)).toBe(parameters);
      expect(
        await cache.withNamespace("credential", "second-org").get(key),
      ).toBeUndefined();
    });
  });

  test("loadParameters prefers version over environment for project lookup", async () => {
    getJson.mockResolvedValue({ objects: [parametersRow] });

    await loadParameters({
      projectName: "test-project",
      slug: "saved-parameters",
      version: "v1",
      environment: "production",
      state,
    });

    expect(getJson).toHaveBeenCalledWith(
      "v1/function",
      expect.objectContaining({
        project_name: "test-project",
        slug: "saved-parameters",
        version: "v1",
        function_type: "parameters",
      }),
    );
    expect(getJson.mock.calls[0][1]).not.toHaveProperty("environment");
  });

  test("loadParameters prefers version over environment for id lookup", async () => {
    getJson.mockResolvedValue(parametersRow);

    await loadParameters({
      id: parametersRow.id,
      version: "v1",
      environment: "production",
      state,
    });

    expect(getJson).toHaveBeenCalledWith(`v1/function/${parametersRow.id}`, {
      version: "v1",
    });
  });
});

describe("prompt.build structured output templating", () => {
  test("applies nunjucks templating inside schema", () => {
    const prompt = new Prompt<false, false>(
      {
        name: "Greeter",
        slug: "greeter",
        project_id: "p",
        prompt_data: {
          prompt: {
            type: "chat",
            messages: [
              {
                role: "system",
                content: "Greet the user.",
              },
            ],
          },
          options: {
            model: "gpt-4o",
            params: {
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: "schema",
                  schema: {
                    type: "object",
                    properties: {
                      greeting: {
                        type: "string",
                        description: "Hello {{ user.name | upper }}",
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      {},
      false,
    );

    expect(() =>
      prompt.build(
        {
          user: { name: "ada" },
        },
        { templateFormat: "nunjucks" },
      ),
    ).toThrow(
      "Nunjucks templating requires @braintrust/template-nunjucks. Install and import it to enable templateFormat: 'nunjucks'.",
    );
  });

  test("prompt.build with structured output templating", () => {
    const prompt = new Prompt<false, false>(
      {
        name: "Calculator",
        slug: "calculator",
        project_id: "p",
        prompt_data: {
          prompt: {
            type: "chat",
            messages: [
              {
                role: "system",
                content:
                  "Please compute {{input.expression}} and return the result in JSON.",
              },
            ],
          },
          options: {
            model: "gpt-4o",
            params: {
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: "schema",
                  schema: "{{input.schema}}",
                  strict: true,
                },
              },
            },
          },
        },
      },
      {},
      false,
    );

    const result = prompt.build({
      input: {
        expression: "2 + 3",
        schema: {
          type: "object",
          properties: {
            final_answer: {
              type: "string",
            },
          },
          required: ["final_answer"],
          additionalProperties: false,
        },
      },
    });
    expect(result).toMatchObject({
      model: "gpt-4o",
      messages: [
        {
          role: "system",
          content: "Please compute 2 + 3 and return the result in JSON.",
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "schema",
          schema: {
            type: "object",
            properties: {
              final_answer: { type: "string" },
            },
          },
        },
      },
    });
  });
});

test("simulateLoginForTests and simulateLogoutForTests", async () => {
  for (let i = 0; i < 6; i++) {
    // First login
    const state = await _exportsForTestingOnly.simulateLoginForTests();
    // Verify the login state - now we're logged in
    expect(state.loggedIn).toBe(true);
    expect(state.loginToken).toBe("___TEST_API_KEY__THIS_IS_NOT_REAL___");
    expect(state.orgId).toBe("test-org-id");
    expect(state.orgName).toBe("test-org-name");
    expect(state.apiUrl).toBe("https://braintrust.dev/fake-api-url");

    // Now logout
    const logoutState = _exportsForTestingOnly.simulateLogoutForTests();

    // Verify the logout state - everything should be null or false
    expect(logoutState.loggedIn).toBe(false);
    expect(logoutState.loginToken).toBe(null);
    expect(logoutState.orgId).toBe(null);
    expect(logoutState.orgName).toBe(null);
    expect(logoutState.apiUrl).toBe(null);
    expect(logoutState.appUrl).toBe("https://www.braintrust.dev");
  }
});

describe("login with empty URL environment variables", () => {
  const orgInfo = {
    id: "org-id",
    name: "org-name",
    api_url: "https://api.test",
    proxy_url: "https://proxy.test",
  };

  afterEach(() => {
    vi.unstubAllEnvs();
    _exportsForTestingOnly.simulateLogoutForTests();
  });

  test("loginToState uses the organization URLs when BRAINTRUST_API_URL and BRAINTRUST_PROXY_URL are empty", async () => {
    vi.stubEnv("BRAINTRUST_API_URL", "");
    vi.stubEnv("BRAINTRUST_PROXY_URL", "");
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ org_info: [orgInfo] }),
    );

    const state = await loginToState({
      apiKey: "test-credential",
      appUrl: "https://app.test",
      fetch,
    });

    expect(state.apiUrl).toBe("https://api.test");
    expect(state.proxyUrl).toBe("https://proxy.test");
  });

  test("loadPrompt with an explicit API key uses the organization API URL when BRAINTRUST_API_URL is empty", async () => {
    vi.stubEnv("BRAINTRUST_API_URL", "");
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ org_info: [orgInfo] }))
      .mockResolvedValueOnce(
        Response.json({
          objects: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              _xact_id: "v1",
              project_id: "22222222-2222-4222-8222-222222222222",
              log_id: "p",
              org_id: "33333333-3333-4333-8333-333333333333",
              name: "Saved prompt",
              slug: "saved-prompt",
              prompt_data: {
                prompt: {
                  type: "chat",
                  messages: [{ role: "user", content: "Hello" }],
                },
                options: { model: "gpt-5-mini" },
              },
            },
          ],
        }),
      );

    await loadPrompt({
      projectName: "test-project",
      slug: "saved-prompt",
      apiKey: "test-credential",
      appUrl: "https://app.test",
      fetch,
      noTrace: true,
    });

    expect(fetch).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(/^https:\/\/api\.test\/v1\/prompt\?/),
      expect.anything(),
    );
  });
});

describe("HTTPConnection POST retries", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    _exportsForTestingOnly.simulateLogoutForTests();
  });

  test("does not retry ordinary POST requests", async () => {
    const state = await _exportsForTestingOnly.simulateLoginForTests();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("Internal server error", {
          status: 500,
          statusText: "Internal Server Error",
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    state.setFetch(fetchMock as unknown as typeof globalThis.fetch);

    await expect(state.apiConn().post("write", {})).rejects.toThrow(
      "500: Internal Server Error",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("does not retry a non-transient response", async () => {
    const state = await _exportsForTestingOnly.simulateLoginForTests();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("Invalid query", {
          status: 400,
          statusText: "Bad Request",
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    state.setFetch(fetchMock as unknown as typeof globalThis.fetch);

    await expect(
      state.apiConn().post("btql", {}, undefined, 3),
    ).rejects.toThrow("400: Bad Request");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("does not retry an aborted POST request", async () => {
    const state = await _exportsForTestingOnly.simulateLoginForTests();
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn().mockRejectedValue(controller.signal.reason);
    state.setFetch(fetchMock as unknown as typeof globalThis.fetch);

    await expect(
      state.apiConn().post("btql", {}, { signal: controller.signal }, 3),
    ).rejects.toBe(controller.signal.reason);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("preserves POST transport failures", async () => {
    const state = await _exportsForTestingOnly.simulateLoginForTests();
    const transportError = new TypeError("Network unavailable");
    const fetchMock = vi.fn().mockRejectedValue(transportError);
    state.setFetch(fetchMock as unknown as typeof globalThis.fetch);

    await expect(state.apiConn().post("write", {})).rejects.toBe(
      transportError,
    );
  });
});

describe("HTTPConnection get_json retries", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    _exportsForTestingOnly.simulateLogoutForTests();
  });

  test("backs off before retrying", async () => {
    vi.useFakeTimers();

    const state = await _exportsForTestingOnly.simulateLoginForTests();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("timeout", {
          status: 504,
          statusText: "Gateway Timeout",
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    state.setFetch(fetchMock as unknown as typeof globalThis.fetch);

    const resultPromise = state.apiConn().get_json("/retry-me", undefined, 1);

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await expect(resultPromise).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("throws after retry exhaustion", async () => {
    vi.useFakeTimers();

    const state = await _exportsForTestingOnly.simulateLoginForTests();
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response("timeout", {
          status: 504,
          statusText: "Gateway Timeout",
        }),
      ),
    );
    state.setFetch(fetchMock as unknown as typeof globalThis.fetch);

    const resultPromise = state.apiConn().get_json("/retry-me", undefined, 2);
    const expectedFailure = expect(resultPromise).rejects.toThrow(
      "504: Gateway Timeout",
    );

    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(2000);

    await expectedFailure;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

test("span.export handles unauthenticated state", async () => {
  // Create a span without logging in
  const logger = initLogger({});
  const span = logger.startSpan({ name: "test-span" });
  span.end();

  // Export should still work and return a valid string
  let exported: string | undefined = undefined;
  let error;
  try {
    exported = await span.export();
  } catch (e) {
    error = e;
  }
  expect(error).toBeUndefined();
  expect(exported).toBeDefined();
  expect(typeof exported).toBe("string");
  expect((exported as string).length).toBeGreaterThan(0);
});

test("span.export disables cache", async () => {
  const logger = initLogger({});
  const span = logger.startSpan({ name: "test-span" });

  await span.export();
  expect(span.state().spanCache.disabled).toBe(true);
});

test("span.export handles unresolved parent object ID", async () => {
  // Create a span with a parent object ID that hasn't been resolved
  const logger = initLogger({});
  const span = logger.startSpan({
    name: "test-span",
    event: {
      metadata: {
        project_id: "test-project-id",
      },
    },
  });
  span.end();

  // Export should still work and return a valid string
  let exported: string | undefined = undefined;
  let error;
  try {
    exported = await span.export();
  } catch (e) {
    error = e;
  }
  expect(error).toBeUndefined();
  expect(exported).toBeDefined();
  expect(typeof exported).toBe("string");
  expect((exported as string).length).toBeGreaterThan(0);
});

test("updateSpan includes span_id and root_span_id from exported span", async () => {
  await _exportsForTestingOnly.simulateLoginForTests();
  const memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();

  try {
    const logger = initLogger({
      projectName: "test",
      projectId: "test-project-id",
    });
    const span = logger.startSpan({ name: "test-span" });
    const exported = await span.export();
    const spanId = span.spanId;
    const rootSpanId = span.rootSpanId;
    span.end();

    await memoryLogger.flush();
    await memoryLogger.drain();

    updateSpan({ exported, output: "updated output" });

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toContainEqual(
      expect.objectContaining({
        output: "updated output",
        span_id: spanId,
        root_span_id: rootSpanId,
      }),
    );
  } finally {
    _exportsForTestingOnly.clearTestBackgroundLogger();
    _exportsForTestingOnly.simulateLogoutForTests();
  }
});

test("startSpan support ids with parent", () => {
  const logger = initLogger({});
  const span = logger.startSpan({
    name: "test-span",
    spanId: "123",
    parentSpanIds: { spanId: "456", rootSpanId: "789" },
  });
  expect(span.spanId).toBe("123");
  expect(span.rootSpanId).toBe("789");
  expect(span.spanParents).toEqual(["456"]);
  span.end();
});

test("startSpan support ids without parent", () => {
  const logger = initLogger({});
  const span = logger.startSpan({ name: "test-span", spanId: "123" });
  expect(span.spanId).toBe("123");
  // With the default hex (OTEL-compatible) ids, a root span gets a distinct
  // trace id rather than reusing its span id, so root_span_id !== span_id.
  expect(span.rootSpanId).not.toBe("123");
  expect(span.rootSpanId.length).toBe(32); // 16-byte hex trace id
  expect(span.spanParents).toEqual([]);
  span.end();
});

test("startSpan support ids with nested parent chain", () => {
  const logger = initLogger({});
  const span = logger.startSpan({
    name: "test-span",
    spanId: "123",
    parentSpanIds: {
      spanId: "456",
      rootSpanId: "789",
      parentSpanIds: ["111", "222", "456"],
    },
  });
  expect(span.spanId).toBe("123");
  expect(span.rootSpanId).toBe("789");
  expect(span.spanParents).toEqual(["111", "222", "456"]);
  span.end();
});

describe("isGeneratorFunction and isAsyncGeneratorFunction utilities", () => {
  const { isGeneratorFunction, isAsyncGeneratorFunction } =
    _exportsForTestingOnly;

  test("isGeneratorFunction correctly identifies sync generators", () => {
    // Positive cases
    expect(isGeneratorFunction(function* () {})).toBe(true);
    expect(
      isGeneratorFunction(function* gen() {
        yield 1;
      }),
    ).toBe(true);

    // Negative cases
    expect(isGeneratorFunction(function () {})).toBe(false);
    expect(isGeneratorFunction(() => {})).toBe(false);
    expect(isGeneratorFunction(async function () {})).toBe(false);
    expect(isGeneratorFunction(async function* () {})).toBe(false);

    // Edge cases
    expect(isGeneratorFunction(null)).toBe(false);
    expect(isGeneratorFunction(undefined)).toBe(false);
    expect(isGeneratorFunction(123)).toBe(false);
    expect(isGeneratorFunction("function*() {}")).toBe(false);
    expect(isGeneratorFunction({})).toBe(false);
    expect(isGeneratorFunction([])).toBe(false);
  });

  test("isAsyncGeneratorFunction correctly identifies async generators", () => {
    // Positive cases
    expect(isAsyncGeneratorFunction(async function* () {})).toBe(true);
    expect(
      isAsyncGeneratorFunction(async function* gen() {
        yield 1;
      }),
    ).toBe(true);

    // Negative cases
    expect(isAsyncGeneratorFunction(function () {})).toBe(false);
    expect(isAsyncGeneratorFunction(() => {})).toBe(false);
    expect(isAsyncGeneratorFunction(async function () {})).toBe(false);
    expect(isAsyncGeneratorFunction(function* () {})).toBe(false);

    // Edge cases
    expect(isAsyncGeneratorFunction(null)).toBe(false);
    expect(isAsyncGeneratorFunction(undefined)).toBe(false);
    expect(isAsyncGeneratorFunction(123)).toBe(false);
    expect(isAsyncGeneratorFunction("async function*() {}")).toBe(false);
    expect(isAsyncGeneratorFunction({})).toBe(false);
    expect(isAsyncGeneratorFunction([])).toBe(false);
  });

  test("generator detection works with various declaration styles", () => {
    // Named generators
    function* namedGen() {
      yield 1;
    }
    expect(isGeneratorFunction(namedGen)).toBe(true);

    // Anonymous generators
    const anonGen = function* () {
      yield 2;
    };
    expect(isGeneratorFunction(anonGen)).toBe(true);

    // Async named generators
    async function* namedAsyncGen() {
      yield 1;
    }
    expect(isAsyncGeneratorFunction(namedAsyncGen)).toBe(true);

    // Anonymous async generators
    const anonAsyncGen = async function* () {
      yield 2;
    };
    expect(isAsyncGeneratorFunction(anonAsyncGen)).toBe(true);
  });
});

describe("wrapTraced noTraceIO", () => {
  let memoryLogger: any;

  beforeEach(async () => {
    await _exportsForTestingOnly.simulateLoginForTests();
    memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();
  });

  afterEach(() => {
    _exportsForTestingOnly.clearTestBackgroundLogger();
    _exportsForTestingOnly.simulateLogoutForTests();
  });

  test("preserves manually logged input and output for async functions", async () => {
    initLogger({ projectName: "test", projectId: "test-project-id" });

    const callModel = wrapTraced(
      async (request: { input: string }) => {
        const response = { output: "manual output", metadata: "extra" };
        currentSpan().log({
          input: request.input,
          output: response.output,
        });
        return response;
      },
      { noTraceIO: true },
    );

    await callModel({ input: "manual input" });

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);
    expect(logs[0].input).toBe("manual input");
    expect(logs[0].output).toBe("manual output");
  });

  test("preserves manually logged input and output for synchronous functions", async () => {
    initLogger({ projectName: "test", projectId: "test-project-id" });

    const callModel = wrapTraced(
      (request: { input: string }) => {
        const response = { output: "manual output", metadata: "extra" };
        currentSpan().log({
          input: request.input,
          output: response.output,
        });
        return response;
      },
      { noTraceIO: true },
    );

    expect(callModel({ input: "manual input" })).toEqual({
      output: "manual output",
      metadata: "extra",
    });

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);
    expect(logs[0].input).toBe("manual input");
    expect(logs[0].output).toBe("manual output");
  });
});

describe("wrapTraced generator support", () => {
  let memoryLogger: any;
  let originalEnv: string | undefined;

  beforeEach(async () => {
    await _exportsForTestingOnly.simulateLoginForTests();
    memoryLogger = _exportsForTestingOnly.useTestBackgroundLogger();
    originalEnv = process.env.BRAINTRUST_MAX_GENERATOR_ITEMS;
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.BRAINTRUST_MAX_GENERATOR_ITEMS = originalEnv;
    } else {
      delete process.env.BRAINTRUST_MAX_GENERATOR_ITEMS;
    }
    _exportsForTestingOnly.clearTestBackgroundLogger();
    _exportsForTestingOnly.simulateLogoutForTests();
  });

  test("traced sync generator", async () => {
    initLogger({ projectName: "test", projectId: "test-project-id" });

    const tracedSyncGen = wrapTraced(function* syncNumberGenerator(n: number) {
      for (let i = 0; i < n; i++) {
        yield i * 2;
      }
    });

    const results: number[] = [];
    for (const value of tracedSyncGen(3)) {
      results.push(value);
    }

    expect(results).toEqual([0, 2, 4]);

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    expect(log.input).toEqual([3]);
    expect(log.output).toEqual([0, 2, 4]);
    expect(log.span_attributes?.name).toBe("syncNumberGenerator");
    expect(log.span_attributes?.type).toBe("function");
  });

  test("traced sync generator with exception", async () => {
    initLogger({ projectName: "test", projectId: "test-project-id" });

    const failingGenerator = wrapTraced(function* failingGenerator() {
      yield "first";
      yield "second";
      throw new Error("Generator failed");
    });

    const results: string[] = [];
    expect(() => {
      for (const value of failingGenerator()) {
        results.push(value);
      }
    }).toThrow("Generator failed");

    expect(results).toEqual(["first", "second"]);

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    expect(log.output).toEqual(["first", "second"]);
    expect(log.error).toContain("Generator failed");
  });

  test("traced async generator", async () => {
    initLogger({ projectName: "test", projectId: "test-project-id" });

    const tracedAsyncGen = wrapTraced(async function* asyncNumberGenerator(
      n: number,
    ) {
      for (let i = 0; i < n; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        yield i * 2;
      }
    });

    const results: number[] = [];
    for await (const value of tracedAsyncGen(3)) {
      results.push(value);
    }

    expect(results).toEqual([0, 2, 4]);

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    expect(log.input).toEqual([3]);
    expect(log.output).toEqual([0, 2, 4]);
    expect(log.span_attributes?.name).toBe("asyncNumberGenerator");
  });

  test("traced async generator with exception", async () => {
    initLogger({ projectName: "test", projectId: "test-project-id" });

    const failingAsyncGenerator = wrapTraced(
      async function* failingAsyncGenerator() {
        yield 1;
        yield 2;
        throw new Error("Something went wrong");
      },
    );

    const results: number[] = [];
    await expect(async () => {
      for await (const value of failingAsyncGenerator()) {
        results.push(value);
      }
    }).rejects.toThrow("Something went wrong");

    expect(results).toEqual([1, 2]);

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    expect(log.output).toEqual([1, 2]);
    expect(log.error).toContain("Something went wrong");
  });

  test("traced sync generator truncation", async () => {
    process.env.BRAINTRUST_MAX_GENERATOR_ITEMS = "3";
    initLogger({
      projectName: "test",
      projectId: "test-project-id",
      debugLogLevel: "info",
    });

    const consoleWarnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation(() => {});

    const largeGenerator = wrapTraced(function* largeGenerator() {
      for (let i = 0; i < 10; i++) {
        yield i;
      }
    });

    const results = [];
    for (const value of largeGenerator()) {
      results.push(value);
    }

    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      "[braintrust]",
      "Generator output exceeded limit of 3 items, output not logged. " +
        "Increase BRAINTRUST_MAX_GENERATOR_ITEMS or set to -1 to disable limit.",
    );

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    expect(log.output).toBeUndefined();
    expect(log.input).toEqual([]);

    consoleWarnSpy.mockRestore();
  });

  test("traced async generator truncation", async () => {
    process.env.BRAINTRUST_MAX_GENERATOR_ITEMS = "3";
    initLogger({
      projectName: "test",
      projectId: "test-project-id",
      debugLogLevel: "info",
    });

    const consoleWarnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation(() => {});

    const largeAsyncGenerator = wrapTraced(
      async function* largeAsyncGenerator() {
        for (let i = 0; i < 10; i++) {
          await new Promise((resolve) => setTimeout(resolve, 1));
          yield i;
        }
      },
    );

    const results = [];
    for await (const value of largeAsyncGenerator()) {
      results.push(value);
    }

    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      "[braintrust]",
      "Generator output exceeded limit of 3 items, output not logged. " +
        "Increase BRAINTRUST_MAX_GENERATOR_ITEMS or set to -1 to disable limit.",
    );

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    expect(log.output).toBeUndefined();

    consoleWarnSpy.mockRestore();
  });

  test("traced sync generator with zero limit drops all output", async () => {
    process.env.BRAINTRUST_MAX_GENERATOR_ITEMS = "0";
    initLogger({ projectName: "test", projectId: "test-project-id" });

    const noOutputLoggedGen = wrapTraced(function* noOutputLoggedGenerator() {
      for (let i = 0; i < 10; i++) {
        yield i;
      }
    });

    const results = [];
    for (const value of noOutputLoggedGen()) {
      results.push(value);
    }

    // Generator still yields all values
    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    expect(log.output).toBeUndefined(); // Output is not logged when limit is 0
  });

  test("traced sync generator with -1 limit buffers all output", async () => {
    process.env.BRAINTRUST_MAX_GENERATOR_ITEMS = "-1";
    initLogger({ projectName: "test", projectId: "test-project-id" });

    const unlimitedBufferGen = wrapTraced(function* unlimitedBufferGenerator() {
      for (let i = 0; i < 3; i++) {
        yield i * 2;
      }
    });

    const results = [];
    for (const value of unlimitedBufferGen()) {
      results.push(value);
    }

    expect(results).toEqual([0, 2, 4]);

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    expect(log.output).toEqual([0, 2, 4]); // All output is logged when limit is -1
  });

  test("traced sync generator with subtasks", async () => {
    initLogger({ projectName: "test", projectId: "test-project-id" });

    // Test that sync generators can perform work and use currentSpan
    const tracedAsyncGenWithSubtasks = wrapTraced(
      function* main(numLoops: number) {
        yield 1;
        currentSpan().log({ metadata: { a: "b" } });

        const tasks = [];
        for (let i = 0; i < numLoops; i++) {
          tasks.push(i * 2);
        }

        const total = tasks.reduce((sum, val) => sum + val, 0);

        currentSpan().log({
          metadata: { total },
          output: "testing",
        });
        yield total;
      },
      { name: "main", noTraceIO: true },
    );

    const results = [];
    for (const value of tracedAsyncGenWithSubtasks(3)) {
      results.push(value);
    }

    expect(results).toEqual([1, 6]);

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    //expect(log.output).toEqual("testing");
    expect(log.input).toBeUndefined(); // no input because noTraceIO
    expect(log.span_attributes?.name).toBe("main");
    expect(log.metadata).toEqual({ a: "b", total: 6 });
  });

  test("traced async generator with zero limit drops all output", async () => {
    process.env.BRAINTRUST_MAX_GENERATOR_ITEMS = "0";
    initLogger({ projectName: "test", projectId: "test-project-id" });

    const noOutputLoggedAsyncGen = wrapTraced(
      async function* noOutputLoggedAsyncGenerator() {
        for (let i = 0; i < 10; i++) {
          await new Promise((resolve) => setTimeout(resolve, 1));
          yield i;
        }
      },
    );

    const results = [];
    for await (const value of noOutputLoggedAsyncGen()) {
      results.push(value);
    }

    // Generator still yields all values
    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    expect(log.output).toBeUndefined(); // Output is not logged when limit is 0
  });

  test("traced async generator with -1 limit buffers all output", async () => {
    process.env.BRAINTRUST_MAX_GENERATOR_ITEMS = "-1";
    initLogger({ projectName: "test", projectId: "test-project-id" });

    const unlimitedBufferAsyncGen = wrapTraced(
      async function* unlimitedBufferAsyncGenerator() {
        for (let i = 0; i < 3; i++) {
          await new Promise((resolve) => setTimeout(resolve, 1));
          yield i * 2;
        }
      },
    );

    const results = [];
    for await (const value of unlimitedBufferAsyncGen()) {
      results.push(value);
    }

    expect(results).toEqual([0, 2, 4]);

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    expect(log.output).toEqual([0, 2, 4]); // All output is logged when limit is -1
  });

  test("traced async generator with subtasks", async () => {
    initLogger({ projectName: "test", projectId: "test-project-id" });

    // Test that async generators can perform async work and use currentSpan
    const tracedAsyncGenWithSubtasks = wrapTraced(
      async function* main(numLoops: number) {
        yield 1;
        currentSpan().log({ metadata: { a: "b" } });

        const tasks = [];
        for (let i = 0; i < numLoops; i++) {
          tasks.push(
            new Promise<number>((resolve) => {
              setTimeout(() => resolve(i * 2), 1);
            }),
          );
        }

        const results = await Promise.all(tasks);
        const total = results.reduce((sum, val) => sum + val, 0);

        currentSpan().log({
          metadata: { total },
          output: "testing",
        });
        yield total;
      },
      { name: "main", noTraceIO: true },
    );

    const results = [];
    for await (const value of tracedAsyncGenWithSubtasks(3)) {
      results.push(value);
    }

    expect(results).toEqual([1, 6]);

    await memoryLogger.flush();
    const logs = await memoryLogger.drain();
    expect(logs).toHaveLength(1);

    const log = logs[0];
    expect(log.output).toEqual("testing");
    expect(log.input).toBeUndefined(); // no input because noTraceIO
    expect(log.span_attributes?.name).toBe("main");
    expect(log.metadata).toEqual({ a: "b", total: 6 });
  });
});

describe("parent precedence", () => {
  let memory: any;

  beforeEach(async () => {
    await _exportsForTestingOnly.simulateLoginForTests();
    memory = _exportsForTestingOnly.useTestBackgroundLogger();
  });

  afterEach(() => {
    _exportsForTestingOnly.clearTestBackgroundLogger();
    _exportsForTestingOnly.simulateLogoutForTests();
  });

  test("withParent + wrapTraced: child spans attach to current span (not directly to withParent)", async () => {
    const logger = initLogger({ projectName: "test", projectId: "pid" });
    const outer = logger.startSpan({ name: "outer" });
    const parentContext = extractTraceContextFromHeaders(outer.inject())!;
    outer.end();

    const inner = wrapTraced(
      async function inner() {
        startSpan({ name: "child" }).end();
      },
      { name: "inner" },
    );

    await withParent(parentContext, () => inner());

    await memory.flush();
    const events = await memory.drain();
    const byName: any = Object.fromEntries(
      events.map((e: any) => [e.span_attributes?.name, e]),
    );

    expect(byName.outer).toBeTruthy();
    expect(byName.inner).toBeTruthy();
    expect(byName.child).toBeTruthy();

    expect(byName.child.span_parents || []).toContain(byName.inner.span_id);
    expect(byName.child.root_span_id).toBe(byName.outer.root_span_id);
  });

  test("wrapTraced baseline: child spans attach to current span", async () => {
    initLogger({ projectName: "test", projectId: "pid" });

    const top = wrapTraced(
      async function top() {
        startSpan({ name: "child" }).end();
      },
      { name: "top" },
    );

    await top();

    await memory.flush();
    const events = await memory.drain();
    const byName: any = Object.fromEntries(
      events.map((e: any) => [e.span_attributes?.name, e]),
    );
    expect(byName.child.span_parents).toContain(byName.top.span_id);
  });

  test("explicit parent overrides current span", async () => {
    const logger = initLogger({ projectName: "test", projectId: "pid" });
    const outer = logger.startSpan({ name: "outer" });
    const parentStr = await outer.export();
    outer.end();

    const inner = wrapTraced(
      async function inner() {
        _internalStartSpan({ name: "forced", parent: parentStr }).end();
      },
      { name: "inner" },
    );

    await inner();

    await memory.flush();
    const events = await memory.drain();
    const byName: any = Object.fromEntries(
      events.map((e: any) => [e.span_attributes?.name, e]),
    );
    expect(byName.forced.span_parents).toContain(byName.outer.span_id);
    expect(byName.forced.span_parents).not.toContain(byName.inner.span_id);
  });

  test("logger.startSpan with exported parent uses receiver project", async () => {
    const primaryLogger = initLogger({
      projectName: "primary",
      projectId: "project-a",
    });
    const secondaryLogger = initLogger({
      projectName: "secondary",
      projectId: "project-b",
    });

    const root = primaryLogger.startSpan({ name: "root" });
    const parentStr = await root.export();
    root.end();

    const child = secondaryLogger.startSpan({
      name: "child",
      parent: parentStr as never,
    });
    child.end();

    await memory.flush();
    const events = await memory.drain();
    const byName: any = Object.fromEntries(
      events.map((e: any) => [e.span_attributes?.name, e]),
    );

    expect(byName.child.project_id).toBe("project-b");
    expect(byName.child.root_span_id).toBe(byName.root.root_span_id);
    expect(byName.child.span_parents).toContain(byName.root.span_id);
  });

  test("experiment.startSpan with exported parent uses receiver experiment", async () => {
    const primaryExperiment = _exportsForTestingOnly.initTestExperiment(
      "experiment-a",
      "project-a",
    );
    const secondaryExperiment = _exportsForTestingOnly.initTestExperiment(
      "experiment-b",
      "project-b",
    );

    const root = primaryExperiment.startSpan({ name: "root" });
    const parentStr = await root.export();
    root.end();

    const child = secondaryExperiment.startSpan({
      name: "child",
      parent: parentStr as never,
    });
    child.end();

    await memory.flush();
    const events = await memory.drain();
    const byName: any = Object.fromEntries(
      events.map((e: any) => [e.span_attributes?.name, e]),
    );

    expect(byName.child.experiment_id).toBe("experiment-b");
    expect(byName.child.root_span_id).toBe(byName.root.root_span_id);
    expect(byName.child.span_parents).toContain(byName.root.span_id);
  });

  test("ReadonlyExperiment.asDataset keeps root rows when trace id differs from span id", async () => {
    const experiment = Object.create(ReadonlyExperiment.prototype) as any;
    experiment.fetch = async function* () {
      yield {
        root_span_id: "trace-id",
        span_id: "root-span-id",
        is_root: true,
        input: "root-input",
        output: "root-output",
      };
      yield {
        root_span_id: "trace-id",
        span_id: "child-span-id",
        is_root: false,
        input: "child-input",
        output: "child-output",
      };
      yield {
        root_span_id: "legacy-root-id",
        span_id: "legacy-root-id",
        input: "legacy-input",
        output: "legacy-output",
      };
    };

    const rows = [];
    for await (const row of experiment.asDataset()) {
      rows.push(row);
    }

    expect(rows).toEqual([
      {
        input: "root-input",
        expected: "root-output",
        metadata: undefined,
        tags: undefined,
      },
      {
        input: "legacy-input",
        expected: "legacy-output",
        metadata: undefined,
        tags: undefined,
      },
    ]);
  });

  test("span cache marks root spans by parent list", () => {
    const experiment = _exportsForTestingOnly.initTestExperiment(
      "cache-root",
      "project",
    );
    const state = experiment.loggingState;
    const previousSpanCache = state.spanCache;
    state.spanCache = new SpanCache();
    state.spanCache.start();
    try {
      const root = experiment.startSpan({ name: "root" });
      const child = root.startSpan({ name: "child" });
      child.end();
      root.end();

      const rows = state.spanCache.getByRootSpanId(root.rootSpanId) ?? [];
      const rootRow = rows.find((row) => row.span_id === root.spanId);
      const childRow = rows.find((row) => row.span_id === child.spanId);

      expect(root.spanId).not.toBe(root.rootSpanId);
      expect(rootRow?.is_root).toBe(true);
      expect(childRow?.is_root).toBe(false);
    } finally {
      state.spanCache.stop();
      state.spanCache.clearAll();
      state.spanCache = previousSpanCache;
    }
  });
});

test("attachment with unreadable path logs warning", () => {
  _exportsForTestingOnly.simulateLogoutForTests().setDebugLogLevel("info");
  const consoleWarnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

  new Attachment({
    data: "unreadable.txt",
    filename: "unreadable.txt",
    contentType: "text/plain",
  });

  expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
  expect(consoleWarnSpy).toHaveBeenCalledWith(
    "[braintrust]",
    expect.stringMatching(/Failed to read file:/),
  );

  consoleWarnSpy.mockRestore();
});

test("attachment with readable path returns data", async () => {
  const tmpFile = join(
    tmpdir(),
    `bt-attach-${Date.now()}-${Math.random()}.txt`,
  );
  await writeFile(tmpFile, "hello world", "utf8");
  try {
    const a = new Attachment({
      data: tmpFile,
      filename: "file.txt",
      contentType: "text/plain",
    });
    const blob = await a.data();
    const text = await blob.text();
    expect(text).toBe("hello world");
  } finally {
    await unlink(tmpFile).catch(() => {});
  }
});

describe("sensitive data redaction", () => {
  let logger: any;
  let state: BraintrustState;

  beforeEach(async () => {
    state = await _exportsForTestingOnly.simulateLoginForTests();
    _exportsForTestingOnly.useTestBackgroundLogger();
    logger = initLogger({ projectName: "test", projectId: "test-id" });
  });

  afterEach(() => {
    _exportsForTestingOnly.clearTestBackgroundLogger();
    _exportsForTestingOnly.simulateLogoutForTests();
  });

  test("SpanImpl redacts sensitive data in console.log", () => {
    const span = logger.startSpan({ name: "test-span" });

    // Test custom inspect method (used by console.log in Node.js)
    const inspectResult = (span as any)[
      Symbol.for("nodejs.util.inspect.custom")
    ]();
    expect(inspectResult).toContain("SpanImpl");
    expect(inspectResult).toContain("kind:");
    expect(inspectResult).toContain("id:");
    expect(inspectResult).toContain("spanId:");
    expect(inspectResult).toContain("rootSpanId:");
    // Should NOT contain sensitive data
    expect(inspectResult).not.toContain("_state");
    expect(inspectResult).not.toContain("loginToken");
    expect(inspectResult).not.toContain("_apiConn");

    span.end();
  });

  test("SpanImpl toString provides minimal info", () => {
    const span = logger.startSpan({ name: "test-span" });

    const str = span.toString();
    expect(str).toContain("SpanImpl");
    expect(str).toContain(span.id);
    expect(str).toContain(span.spanId);
    // Should be concise
    expect(str.length).toBeLessThan(200);

    span.end();
  });

  test("BraintrustState redacts loginToken and connections", () => {
    // Test custom inspect method
    const inspectResult = (state as any)[
      Symbol.for("nodejs.util.inspect.custom")
    ]();
    expect(inspectResult).toContain("BraintrustState");
    expect(inspectResult).toContain("orgId:");
    expect(inspectResult).toContain("orgName:");
    expect(inspectResult).toContain("loginToken: '[REDACTED]'");
    // Should NOT contain actual token
    expect(inspectResult).not.toContain("___TEST_API_KEY__THIS_IS_NOT_REAL___");
    expect(inspectResult).not.toContain("_apiConn");
    expect(inspectResult).not.toContain("_appConn");
    expect(inspectResult).not.toContain("_proxyConn");
  });

  test("BraintrustState toJSON excludes sensitive data", () => {
    const json = state.toJSON();
    expect(json).toHaveProperty("id");
    expect(json).toHaveProperty("orgId", "test-org-id");
    expect(json).toHaveProperty("orgName", "test-org-name");
    expect(json).toHaveProperty("loggedIn", true);
    // Should NOT have sensitive properties
    expect(json).not.toHaveProperty("loginToken");
    expect(json).not.toHaveProperty("_apiConn");
    expect(json).not.toHaveProperty("_appConn");
    expect(json).not.toHaveProperty("_proxyConn");
    expect(json).not.toHaveProperty("_bgLogger");
  });

  test("BraintrustState toString provides minimal info", () => {
    const str = state.toString();
    expect(str).toContain("BraintrustState");
    expect(str).toContain("test-org-name");
    expect(str).toContain("loggedIn=true");
    // Should NOT contain token
    expect(str).not.toContain("___TEST_API_KEY__THIS_IS_NOT_REAL___");
    expect(str.length).toBeLessThan(150);
  });

  test("proxyConn strips the /v1/proxy suffix for EU/self-hosted proxy URLs", () => {
    const euState = new BraintrustState({});
    euState.proxyUrl = "https://api-eu.braintrust.dev/v1/proxy";
    expect(euState.proxyConn().base_url).toBe("https://api-eu.braintrust.dev");
  });

  test("proxyConn leaves a bare proxy host unchanged", () => {
    const usState = new BraintrustState({});
    usState.proxyUrl = "https://api.braintrust.dev";
    expect(usState.proxyConn().base_url).toBe("https://api.braintrust.dev");
  });

  test("redaction works in nested objects and JSON.stringify", () => {
    const span = logger.startSpan({ name: "test-span" });

    // Create a nested object containing sensitive objects
    const nestedObj = {
      message: "test",
      span: span,
      state: state,
      connection: state.apiConn(),
      timestamp: new Date().toISOString(),
    };

    // JSON.stringify should use toJSON methods
    const jsonStr = JSON.stringify(nestedObj, null, 2);
    expect(jsonStr).toContain('"message": "test"');
    expect(jsonStr).toContain('"kind": "span"');
    expect(jsonStr).toContain('"orgName": "test-org-name"');
    // Should NOT contain sensitive data
    expect(jsonStr).not.toContain("loginToken");
    expect(jsonStr).not.toContain("___TEST_API_KEY__THIS_IS_NOT_REAL___");
    expect(jsonStr).not.toContain("_apiConn");
    expect(jsonStr).not.toContain("Authorization");

    span.end();
  });

  test("redaction works with util.inspect", async () => {
    const util = await import("util");
    const span = logger.startSpan({ name: "test-span" });

    // util.inspect should use Symbol.for("nodejs.util.inspect.custom")
    const inspected = util.inspect(span);
    expect(inspected).toContain("SpanImpl");
    expect(inspected).toContain("kind:");
    expect(inspected).not.toContain("_state");
    expect(inspected).not.toContain("loginToken");

    span.end();
  });

  test("export() still returns proper serialization for spans", async () => {
    const span = logger.startSpan({ name: "test-span" });

    // export() should still work and return a string
    const exported = await span.export();
    expect(typeof exported).toBe("string");
    expect(exported.length).toBeGreaterThan(0);

    // The default export is now V4 (OTEL-compatible hex ids).
    const components = SpanComponentsV4.fromStr(exported);
    expect(components.data.row_id).toBe(span.id);
    expect(components.data.span_id).toBe(span.spanId);
    expect(components.data.root_span_id).toBe(span.rootSpanId);

    span.end();
  });

  test("exported span can be used as parent", async () => {
    const parentSpan = logger.startSpan({ name: "parent-span" });
    const exported = await parentSpan.export();
    parentSpan.end();

    // Should be able to use exported string as parent
    const childSpan = logger.startSpan({
      name: "child-span",
      parent: exported,
    });

    expect(childSpan.rootSpanId).toBe(parentSpan.rootSpanId);
    childSpan.end();
  });

  test("copied span values are stripped", async () => {
    const span = logger.startSpan({ name: "parent-span" });
    // I'm not entirely sure why a span may be inside of a background event, but just in case
    const copy = deepCopyEvent({ input: span });
    expect(copy.input).toBe("<span>");
  });

  test("copying an event whose toJSON returns undefined throws a syntax error", () => {
    const event = { input: "value", toJSON: () => undefined };

    expect(() => deepCopyEvent(event)).toThrow(SyntaxError);
  });
});
