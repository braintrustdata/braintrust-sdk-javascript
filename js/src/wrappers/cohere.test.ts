import { debugLogger } from "../debug-logger";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vite-plus/test";
import { configureNode } from "../node/config";
import { _exportsForTestingOnly } from "../logger/testing";
import { initLogger } from "../logger/core";
import { wrapCohere } from "./cohere";

try {
  configureNode();
} catch {
  // Best-effort initialization for test environments.
}

describe("cohere wrapper", () => {
  let backgroundLogger: ReturnType<
    typeof _exportsForTestingOnly.useTestBackgroundLogger
  >;

  beforeAll(async () => {
    await _exportsForTestingOnly.simulateLoginForTests();
  });

  beforeEach(() => {
    backgroundLogger = _exportsForTestingOnly.useTestBackgroundLogger();
    initLogger({
      projectName: "cohere.test.ts",
      projectId: "test-project-id",
    });
  });

  afterEach(() => {
    _exportsForTestingOnly.clearTestBackgroundLogger();
    vi.restoreAllMocks();
  });

  test("returns original object for unsupported clients", () => {
    const warnSpy = vi
      .spyOn(debugLogger.notice, "warn")
      .mockImplementation(() => true);
    const invalid = { foo: "bar" };

    expect(wrapCohere(invalid)).toBe(invalid);
    expect(warnSpy).toHaveBeenCalledWith(
      "Unsupported Cohere library. Not wrapping.",
    );
  });

  test("wraps chat and emits a span", async () => {
    const client = wrapCohere({
      chat: vi.fn(async () => ({
        finishReason: "COMPLETE",
        id: "resp_chat",
        meta: {
          tokens: {
            inputTokens: 8,
            outputTokens: 2,
          },
        },
        text: "OK",
      })),
    } as any) as any;

    await client.chat({
      message: "Reply with exactly OK.",
      model: "command-r",
      temperature: 0,
    });

    const spans = await backgroundLogger.drain();
    expect(spans).toHaveLength(1);
    const span = spans[0] as Record<string, any>;
    expect(span.span_attributes).toMatchObject({
      name: "cohere.chat",
      type: "llm",
    });
    expect(span.metadata).toMatchObject({
      provider: "cohere",
      model: "command-r",
      temperature: 0,
    });
    expect(span.output).toBe("OK");
    expect(span.metrics).toMatchObject({
      completion_tokens: 2,
      prompt_tokens: 8,
      tokens: 10,
      time_to_first_token: expect.any(Number),
    });
  });

  test("wraps chatStream and aggregates chunks", async () => {
    async function* stream() {
      yield {
        eventType: "text-generation",
        text: "Hello",
      };
      yield {
        eventType: "stream-end",
        response: {
          finishReason: "COMPLETE",
          id: "resp_stream",
          meta: {
            tokens: {
              inputTokens: 7,
              outputTokens: 3,
            },
          },
          text: "Hello world",
        },
      };
    }

    const client = wrapCohere({
      chatStream: vi.fn(async () => stream()),
    } as any) as any;

    const chunks: unknown[] = [];
    const result = await client.chatStream({
      message: "Say hello",
      model: "command-r",
    });

    for await (const chunk of result) {
      chunks.push(chunk);
    }
    expect(chunks).toHaveLength(2);

    const spans = await backgroundLogger.drain();
    expect(spans).toHaveLength(1);
    const span = spans[0] as Record<string, any>;
    expect(span.span_attributes).toMatchObject({
      name: "cohere.chatStream",
      type: "llm",
    });
    expect(span.output).toBe("Hello world");
    expect(span.metrics).toMatchObject({
      completion_tokens: 3,
      prompt_tokens: 7,
      tokens: 10,
    });
  });

  test("preserves chatStream promise subclass helpers", async () => {
    class MockResponsePromise<T> extends Promise<T> {
      withRawResponse() {
        return "raw";
      }
    }

    async function* stream() {
      yield {
        eventType: "stream-end",
        response: {
          finishReason: "COMPLETE",
          id: "resp_stream",
          meta: {
            tokens: {
              inputTokens: 1,
              outputTokens: 1,
            },
          },
          text: "OK",
        },
      };
    }

    const rawPromise = new MockResponsePromise<AsyncIterable<unknown>>(
      (resolve) => {
        resolve(stream());
      },
    );
    const client = wrapCohere({
      chatStream: vi.fn(() => rawPromise),
    } as any) as any;

    const resultPromise = client.chatStream({
      message: "Say OK",
      model: "command-r",
    });

    expect((resultPromise as any).withRawResponse()).toBe("raw");
    const result = await resultPromise;
    const chunks: unknown[] = [];
    for await (const chunk of result) {
      chunks.push(chunk);
    }
    expect(chunks).toHaveLength(1);

    const spans = await backgroundLogger.drain();
    expect(spans).toHaveLength(1);
  });

  test("wraps embed and rerank", async () => {
    const client = wrapCohere({
      embed: vi.fn(async () => ({
        embeddings: {
          float: [[0.1, 0.2, 0.3]],
        },
        id: "embed_1",
        meta: {
          tokens: {
            inputTokens: 4,
          },
        },
      })),
      rerank: vi.fn(async () => ({
        id: "rerank_1",
        meta: {
          billedUnits: {
            searchUnits: 1,
          },
        },
        results: [
          {
            index: 0,
            relevanceScore: 0.99,
          },
        ],
      })),
    } as any) as any;

    await client.embed({
      inputType: "search_document",
      model: "embed-v4.0",
      texts: ["braintrust tracing"],
    });

    await client.rerank({
      documents: ["Paris is in France", "Vienna is in Austria"],
      model: "rerank-v3.5",
      query: "capital of france",
      topN: 1,
    });

    const spans = await backgroundLogger.drain();
    expect(spans).toHaveLength(2);

    const embedSpan = spans.find(
      (span: any) => span.span_attributes?.name === "cohere.embed",
    ) as Record<string, any> | undefined;
    const rerankSpan = spans.find(
      (span: any) => span.span_attributes?.name === "cohere.rerank",
    ) as Record<string, any> | undefined;

    expect(embedSpan).toBeDefined();
    expect(embedSpan?.metadata).toMatchObject({
      provider: "cohere",
      model: "embed-v4.0",
      inputType: "search_document",
    });
    expect(embedSpan?.output).toEqual({
      embedding_length: 3,
    });

    expect(rerankSpan).toBeDefined();
    expect(rerankSpan?.metadata).toMatchObject({
      provider: "cohere",
      model: "rerank-v3.5",
      topN: 1,
      document_count: 2,
    });
    expect(rerankSpan?.output).toEqual([
      {
        index: 0,
        relevance_score: 0.99,
      },
    ]);
  });

  test("wraps methods on v2 namespace clients", async () => {
    const rawV2Client = {
      chat: vi.fn(async () => ({
        finishReason: "COMPLETE",
        id: "resp_v2_chat",
        meta: {
          tokens: {
            inputTokens: 6,
            outputTokens: 2,
          },
        },
        message: {
          content: "OK",
          role: "assistant",
        },
      })),
    };
    const client = wrapCohere({
      chat: vi.fn(),
      v2: rawV2Client,
    } as any) as any;

    expect(client.v2).toBe(client.v2);

    await client.v2.chat({
      messages: [{ content: "Reply with exactly OK.", role: "user" }],
      model: "command-a-03-2025",
      temperature: 0,
    });

    expect(rawV2Client.chat).toHaveBeenCalledTimes(1);

    const spans = await backgroundLogger.drain();
    expect(spans).toHaveLength(1);
    const span = spans[0] as Record<string, any>;
    expect(span.span_attributes).toMatchObject({
      name: "cohere.chat",
      type: "llm",
    });
    expect(span.metadata).toMatchObject({
      provider: "cohere",
      model: "command-a-03-2025",
      temperature: 0,
    });
  });

  test("traces lazily cached v2 namespace calls once", async () => {
    // Mirrors cohere-ai v7, whose `v2` getter caches the namespace on `this`.
    class V2Client {
      chat = vi.fn(async (_request: unknown) => ({
        finishReason: "COMPLETE",
        id: "resp_v2",
      }));
      chatStream = vi.fn(async (_request: unknown) =>
        (async function* () {
          yield { type: "content-delta", delta: { message: { content: {} } } };
        })(),
      );
    }
    class CohereClient {
      _v2?: V2Client;
      chat() {}
      get v2() {
        return (this._v2 ??= new V2Client());
      }
    }
    const client = wrapCohere(new CohereClient());

    expect(client.v2).toBe(client.v2);
    const v2 = client.v2;
    await v2.chat({ message: "hi", model: "command-a-03-2025" });
    for await (const _chunk of await v2.chatStream({
      message: "hi",
      model: "command-a-03-2025",
    })) {
      // Consume the stream so the span finalizes.
    }

    const spans = (await backgroundLogger.drain()) as Record<string, any>[];
    const names = spans.map((span) => span.span_attributes?.name);
    expect(names.filter((name) => name === "cohere.chat")).toHaveLength(1);
    expect(names.filter((name) => name === "cohere.chatStream")).toHaveLength(
      1,
    );
    expect(
      spans.find((span) => span.span_attributes?.name === "cohere.chatStream")
        ?.metrics?.end,
    ).toEqual(expect.any(Number));
  });
});
