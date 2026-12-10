import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { debugLogger } from "../debug-logger";
import { initLogger } from "../logger/core";
import { _exportsForTestingOnly } from "../logger/testing";
import { configureNode } from "../node/config";
import type {
  TanStackAIChatMiddleware,
  TanStackAIChatOptions,
  TanStackAIEmbedOptions,
  TanStackAIStreamChunk,
  TanStackAITool,
} from "../vendor-sdk-types/tanstack-ai";
import { wrapTanStackAI } from "./tanstack-ai";

try {
  configureNode();
} catch {
  // Best-effort initialization for test environments.
}

const ctx = (phase: string) => ({ phase, provider: "openai", model: "gpt-x" });
const usage = (promptTokens: number, completionTokens: number) => ({
  promptTokens,
  completionTokens,
  totalTokens: promptTokens + completionTokens,
});

// Calls the middleware hooks in the order of the TanStack chat engine: one
// model call that requests a tool, the tool execution, and a final answer.
function fakeChat(options: TanStackAIChatOptions) {
  const middleware = (options.middleware ?? []) as TanStackAIChatMiddleware[];
  const run = (hook: keyof TanStackAIChatMiddleware, ...args: unknown[]) => {
    for (const entry of middleware) {
      (entry[hook] as ((...args: unknown[]) => void) | undefined)?.(...args);
    }
  };
  const config = {
    messages: options.messages,
    systemPrompts: options.systemPrompts,
    tools: options.tools,
    modelOptions: options.modelOptions,
    toolChoice: { type: "tool", name: "get_weather" } as const,
  };

  return (async function* (): AsyncGenerator<TanStackAIStreamChunk> {
    const emit = (chunk: TanStackAIStreamChunk) => {
      run("onChunk", ctx("modelStream"), chunk);
      return chunk;
    };
    run("onConfig", ctx("init"), config);
    run("onConfig", ctx("beforeModel"), config);
    yield emit({
      type: "TOOL_CALL_START",
      toolCallId: "call_1",
      toolName: "get_weather",
    });
    yield emit({
      type: "TOOL_CALL_ARGS",
      toolCallId: "call_1",
      delta: '{"city":',
    });
    yield emit({
      type: "TOOL_CALL_ARGS",
      toolCallId: "call_1",
      delta: '"Paris"}',
    });
    yield emit({
      type: "TOOL_CALL_END",
      toolCallId: "call_1",
      input: { city: "Paris" },
    });
    yield emit({
      type: "RUN_FINISHED",
      finishReason: "tool_calls",
      model: "gpt-x-2026",
    });
    run("onUsage", ctx("modelStream"), usage(10, 5));
    run("onBeforeToolCall", ctx("beforeTools"));
    const tool = options.tools?.[0];
    const result = await tool?.execute?.(
      { city: "Paris" },
      { toolCallId: "call_1" },
    );
    run("onConfig", ctx("beforeModel"), {
      ...config,
      messages: [
        ...(options.messages ?? []),
        {
          role: "assistant",
          content: null,
          toolCalls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "get_weather", arguments: '{"city":"Paris"}' },
              metadata: { itemId: "item_1" },
            },
          ],
        },
        { role: "tool", content: JSON.stringify(result), toolCallId: "call_1" },
      ],
    });
    yield emit({ type: "TEXT_MESSAGE_CONTENT", delta: "It is " });
    yield emit({ type: "TEXT_MESSAGE_CONTENT", delta: "sunny." });
    yield emit({ type: "RUN_FINISHED", finishReason: "stop" });
    run("onUsage", ctx("modelStream"), usage(20, 3));
    run("onFinish", ctx("afterModel"));
  })();
}

describe("TanStack AI wrapper", () => {
  let backgroundLogger: ReturnType<
    typeof _exportsForTestingOnly.useTestBackgroundLogger
  >;

  beforeAll(async () => {
    await _exportsForTestingOnly.simulateLoginForTests();
  });

  beforeEach(() => {
    backgroundLogger = _exportsForTestingOnly.useTestBackgroundLogger();
    initLogger({
      projectName: "tanstack-ai.test.ts",
      projectId: "test-project-id",
    });
  });

  afterEach(() => {
    _exportsForTestingOnly.clearTestBackgroundLogger();
    vi.restoreAllMocks();
  });

  const weatherTool = (): TanStackAITool & { needsApproval: boolean } => ({
    name: "get_weather",
    description: "Get the weather.",
    inputSchema: { type: "object", properties: { city: { type: "string" } } },
    needsApproval: false,
    execute: vi.fn(async ({ city }: any) => ({ city, forecast: "sunny" })),
  });

  async function drainSpans() {
    return (await backgroundLogger.drain()) as Array<Record<string, any>>;
  }

  it("returns unsupported values unchanged", () => {
    const warn = vi
      .spyOn(debugLogger.notice, "warn")
      .mockImplementation(() => true);
    const unsupported = { embed: () => undefined };
    expect(wrapTanStackAI(unsupported)).toBe(unsupported);
    expect(warn).toHaveBeenCalledWith(
      "Unsupported TanStack AI module. Not wrapping.",
    );
  });

  it("traces the agent loop, model calls, and tools", async () => {
    const tool = weatherTool();
    const tools = [tool];
    const ai = wrapTanStackAI({ chat: fakeChat, version: "1.0.0" });
    expect(ai.version).toBe("1.0.0");

    const stream = ai.chat({
      adapter: { name: "openai", model: "gpt-x" },
      systemPrompts: ["Be terse."],
      messages: [{ role: "user", content: "Weather in Paris?" }],
      tools,
      modelOptions: {
        temperature: 0.2,
        max_output_tokens: 100,
        service_tier: "Flex",
        user: "secret-user-id",
      },
    }) as AsyncIterable<TanStackAIStreamChunk>;
    const chunks: TanStackAIStreamChunk[] = [];
    for await (const chunk of stream) chunks.push(chunk);

    expect(chunks).toHaveLength(8);
    expect(tools[0]).toBe(tool);
    expect(tool.execute).toHaveBeenCalledWith(
      { city: "Paris" },
      { toolCallId: "call_1" },
    );

    const spans = await drainSpans();
    const chat = spans.find((span) => span.span_attributes.name === "chat");
    const models = spans.filter(
      (span) => span.span_attributes.name === "chatStream",
    );
    const toolSpan = spans.find(
      (span) => span.span_attributes.name === "get_weather",
    );

    expect(chat).toMatchObject({
      span_attributes: { type: "task" },
      input: [
        { role: "system", content: "Be terse." },
        { role: "user", content: "Weather in Paris?" },
      ],
      output: "It is sunny.",
      metadata: { model: "gpt-x", provider: "openai" },
      metrics: { prompt_tokens: 30, completion_tokens: 8, tokens: 38 },
    });

    expect(models).toHaveLength(2);
    const expectedMetadata = {
      model: "gpt-x",
      provider: "openai",
      temperature: 0.2,
      max_tokens: 100,
      requested_service_tier: "flex",
      tool_choice: { type: "function", function: { name: "get_weather" } },
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Get the weather.",
            parameters: tool.inputSchema,
          },
        },
      ],
    };
    expect(models[0]).toMatchObject({
      span_attributes: { type: "llm" },
      span_parents: [chat?.span_id],
      metadata: { ...expectedMetadata, model: "gpt-x-2026" },
      output: [
        {
          index: 0,
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "get_weather",
                  arguments: '{"city":"Paris"}',
                },
              },
            ],
          },
        },
      ],
      metrics: {
        prompt_tokens: 10,
        completion_tokens: 5,
        tokens: 15,
        time_to_first_token: expect.any(Number),
      },
    });
    expect(models[0]?.metadata).not.toHaveProperty("user");
    expect(models[1]).toMatchObject({
      metadata: expectedMetadata,
      output: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: "It is sunny." },
        },
      ],
      metrics: { prompt_tokens: 20, completion_tokens: 3, tokens: 23 },
    });
    expect(models[1]?.input[2]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city":"Paris"}' },
        },
      ],
    });

    expect(toolSpan).toMatchObject({
      span_attributes: { type: "tool" },
      span_parents: [chat?.span_id],
      input: { city: "Paris" },
      output: { city: "Paris", forecast: "sunny" },
      metadata: { tool_call_id: "call_1" },
    });
  });

  it("keeps every tool property visible to the engine", () => {
    const tool = weatherTool();
    const brand = Symbol.for("tanstack.tool");
    Object.assign(tool, { [brand]: true });
    let received: TanStackAITool | undefined;
    const ai = wrapTanStackAI({
      chat: (options: TanStackAIChatOptions) => {
        received = options.tools?.[0];
        return Promise.resolve("ok");
      },
    });

    void ai.chat({ messages: [], tools: [tool] });

    expect(received).not.toBe(tool);
    expect({ ...received }).toMatchObject({
      name: "get_weather",
      needsApproval: false,
    });
    expect(Reflect.get(received!, brand)).toBe(true);
    expect(received?.execute).not.toBe(tool.execute);
  });

  it("wraps frozen tools", async () => {
    const tool = Object.freeze(weatherTool());
    let received: TanStackAITool | undefined;
    const ai = wrapTanStackAI({
      chat: (options: TanStackAIChatOptions) => {
        received = options.tools?.[0];
        return Promise.resolve("ok");
      },
    });

    await ai.chat({ messages: [], tools: [tool] });

    expect({ ...received }).toMatchObject({ name: "get_weather" });
    await expect(received?.execute?.({ city: "Paris" })).resolves.toEqual({
      city: "Paris",
      forecast: "sunny",
    });
    expect(tool.execute).toHaveBeenCalledOnce();
  });

  it("sends tool changes made between chat calls", async () => {
    const tool = weatherTool();
    const received: Array<TanStackAITool | undefined> = [];
    const ai = wrapTanStackAI({
      chat: (options: TanStackAIChatOptions) => {
        received.push(options.tools?.[0]);
        return Promise.resolve("ok");
      },
    });

    await ai.chat({ messages: [], tools: [tool] });
    tool.description = "Get the forecast.";
    await ai.chat({ messages: [], tools: [tool] });

    expect(received.map((entry) => ({ ...entry }).description)).toEqual([
      "Get the weather.",
      "Get the forecast.",
    ]);
  });

  it("keeps module namespace exports enumerable", () => {
    const helper = () => undefined;
    // Module namespaces have non-configurable, read-only exports.
    const namespace = Object.freeze(
      Object.defineProperty({ chat: fakeChat, helper }, Symbol.toStringTag, {
        value: "Module",
      }),
    );

    const ai = wrapTanStackAI(namespace);

    expect(Object.keys(ai).sort()).toEqual(["chat", "helper"]);
    expect({ ...ai }.helper).toBe(helper);
    expect({ ...ai }.chat).not.toBe(fakeChat);
  });

  it("names the separate structured output call", async () => {
    const ai = wrapTanStackAI({
      chat: async (options: TanStackAIChatOptions) => {
        const [middleware] = options.middleware as TanStackAIChatMiddleware[];
        middleware?.onConfig?.(ctx("structuredOutput"), {
          messages: options.messages,
          tools: [weatherTool()],
        });
        middleware?.onChunk?.(ctx("structuredOutput"), {
          type: "TEXT_MESSAGE_CONTENT",
          delta: '{"capital":"Paris"}',
        });
        middleware?.onChunk?.(ctx("structuredOutput"), {
          type: "RUN_FINISHED",
          finishReason: "stop",
        });
        middleware?.onUsage?.(ctx("structuredOutput"), usage(4, 2));
        return { capital: "Paris" };
      },
    });

    await expect(
      ai.chat({ messages: [{ role: "user", content: "Capital?" }] }),
    ).resolves.toEqual({ capital: "Paris" });

    const spans = await drainSpans();
    const structured = spans.find(
      (span) => span.span_attributes.name === "structuredOutput",
    );
    expect(structured).toMatchObject({
      span_attributes: { type: "llm" },
      output: [{ message: { content: '{"capital":"Paris"}' } }],
    });
    expect(structured?.metadata).not.toHaveProperty("tools");
    expect(
      spans.find((span) => span.span_attributes.name === "chat")?.output,
    ).toEqual({ capital: "Paris" });
  });

  it("returns the text of non-streaming 1.x results", async () => {
    const ai = wrapTanStackAI({
      chat: async (_options: TanStackAIChatOptions) => ({
        text: "Hello there",
        chunks: [],
      }),
    });
    await ai.chat({ stream: false, messages: [] });
    const spans = await drainSpans();
    expect(spans[0]).toMatchObject({ output: "Hello there" });
  });

  it("logs structured results with text and chunks fields", async () => {
    const result = { text: "Hello there", chunks: ["a"], extra: true };
    const ai = wrapTanStackAI({
      chat: async (_options: TanStackAIChatOptions) => result,
    });
    await ai.chat({ messages: [], outputSchema: {} });
    const spans = await drainSpans();
    expect(spans[0]).toMatchObject({ output: result });
  });

  it("does not trace a call twice", async () => {
    const ai = wrapTanStackAI(wrapTanStackAI({ chat: fakeChat }));
    for await (const _chunk of ai.chat({
      messages: [],
      tools: [weatherTool()],
    }) as AsyncIterable<unknown>) {
      // Drain the stream.
    }
    const spans = await drainSpans();
    expect(
      spans.filter((span) => span.span_attributes.name === "chat"),
    ).toHaveLength(1);
    expect(
      spans.filter((span) => span.span_attributes.name === "get_weather"),
    ).toHaveLength(1);
  });

  it("propagates errors and logs them on the chat span", async () => {
    const error = new Error("boom");
    const ai = wrapTanStackAI({
      chat: (_options: TanStackAIChatOptions) => {
        throw error;
      },
    });
    expect(() => ai.chat({ messages: [] })).toThrow(error);
    const spans = await drainSpans();
    expect(spans[0]).toMatchObject({
      span_attributes: { name: "chat" },
      error: expect.stringContaining("boom"),
    });
  });

  it("traces embeddings without vectors", async () => {
    const ai = wrapTanStackAI({
      chat: fakeChat,
      embed: async (_options: TanStackAIEmbedOptions) => ({
        model: "text-embedding-3-small",
        embeddings: [
          { vector: [0.1, 0.2], index: 0 },
          { vector: [0.3, 0.4], index: 1 },
        ],
        usage: { promptTokens: 6, totalTokens: 6 },
      }),
    });

    await ai.embed?.({
      adapter: { name: "openai", model: "text-embedding-3-small" },
      input: ["first", { type: "text", content: "second" }],
      dimensions: 2,
    });

    const spans = await drainSpans();
    expect(spans[0]).toMatchObject({
      span_attributes: { name: "embed", type: "llm" },
      input: {
        inputs: [{ content: "first" }, { content: "second" }],
        output_dimensions: 2,
      },
      output: { count: 2 },
      metadata: { model: "text-embedding-3-small", provider: "openai" },
      metrics: { prompt_tokens: 6, tokens: 6 },
    });
    expect(spans[0]?.metrics).not.toHaveProperty("completion_tokens");
  });
});
