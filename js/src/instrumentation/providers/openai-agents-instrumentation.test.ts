import { configureInstrumentation } from "../registry";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { _exportsForTestingOnly } from "../../logger/testing";
import { _internalGetGlobalState, initLogger } from "../../logger/core";
import { configureNode } from "../../node/config";
import type { LoggingEvent } from "../../../util/object";
import type {
  OpenAIAgentsSpan,
  OpenAIAgentsSpanData,
  OpenAIAgentsTrace,
} from "../../vendor-sdk-types/openai-agents";
import { openAIAgentsCoreChannels } from "./openai-agents-interceptors";
import { registerOpenAIAgentsInstrumentation } from "./openai-agents-instrumentation";
import { registerOpenAIInstrumentation } from "./openai-instrumentation";
import { openAIChannels } from "./openai-interceptors";

try {
  configureInstrumentation({ integrations: { openAIAgents: false } });
  configureNode();
} catch {
  // Best-effort initialization for test environments.
}

describe("registerOpenAIAgentsInstrumentation", () => {
  let backgroundLogger: ReturnType<
    typeof _exportsForTestingOnly.useTestBackgroundLogger
  >;

  beforeAll(async () => {
    await _exportsForTestingOnly.simulateLoginForTests();
    registerOpenAIAgentsInstrumentation();
    registerOpenAIInstrumentation();
  });

  beforeEach(() => {
    backgroundLogger = _exportsForTestingOnly.useTestBackgroundLogger();
    initLogger({
      projectName: "openai-agents-instrumentation.test.ts",
      projectId: "test-project-id",
    });
  });

  afterEach(() => {
    _exportsForTestingOnly.clearTestBackgroundLogger();
  });

  it.each([
    { type: "task", name: "Agent workflow" },
    { type: "turn", turn: 2, agent_name: "Weather Agent" },
  ] satisfies OpenAIAgentsSpanData[])(
    "records $type span usage",
    async (spanData) => {
      const trace = {
        type: "trace" as const,
        traceId: "trace-task-turn",
        name: "Trace",
        groupId: null,
      };
      const span: OpenAIAgentsSpan = {
        type: "trace.span",
        traceId: trace.traceId,
        spanId: "span-task-turn",
        parentId: null,
        startedAt: null,
        endedAt: null,
        error: null,
        spanData: {
          ...spanData,
          usage: {
            input_tokens: 20,
            output_tokens: 5,
            cached_input_tokens: 10,
            cache_write_input_tokens: 3,
            ...(spanData.type === "task"
              ? { total_tokens: 25, requests: 2 }
              : {}),
          },
        },
      };
      await openAIAgentsCoreChannels.onTraceStart.invoke(
        async () => undefined,
        undefined,
        [trace],
        {},
      );
      await openAIAgentsCoreChannels.onSpanStart.invoke(
        async () => undefined,
        undefined,
        [span],
        {},
      );
      await openAIAgentsCoreChannels.onSpanEnd.invoke(
        async () => undefined,
        undefined,
        [span],
        {},
      );
      await openAIAgentsCoreChannels.onTraceEnd.invoke(
        async () => undefined,
        undefined,
        [trace],
        {},
      );

      const spans = (await backgroundLogger.drain()) as any[];
      const recorded = spans.find(
        (row) =>
          row.span_attributes?.name ===
          (spanData.type === "task" ? "Agent workflow" : "Turn"),
      );
      expect(recorded?.span_attributes?.type).toBe("task");
      expect(recorded?.metrics).toMatchObject({
        prompt_tokens: 20,
        completion_tokens: 5,
        tokens: 25,
        prompt_cached_tokens: 10,
        prompt_cache_creation_tokens: 3,
      });
      if (spanData.type === "turn") {
        expect(recorded?.metadata).toMatchObject({
          turn: 2,
          agent_name: "Weather Agent",
        });
      }
    },
  );

  it.each([
    {
      spanName: "Generation",
      spanData: {
        type: "generation",
        model: "gpt-4.1-mini",
        input: [{ role: "user", content: "What is 2+2?" }],
        output: [{ role: "assistant", content: "4" }],
        usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
      },
      metrics: { prompt_tokens: 5, completion_tokens: 1, tokens: 6 },
      reasoningTokens: undefined,
    },
    {
      spanName: "Generation",
      spanData: {
        type: "generation",
        model: "gpt-realtime-mini",
        input: [{ role: "user", content: "What is 2+2?" }],
        output: [{ role: "assistant", content: "4" }],
        usage: {
          input_tokens: 12,
          input_tokens_details: { cached_tokens: 2, audio_tokens: 9 },
          output_tokens: 1,
        },
      },
      metrics: {
        prompt_tokens: 12,
        prompt_cached_tokens: 2,
        prompt_audio_tokens: 9,
        completion_tokens: 1,
        tokens: 13,
      },
      reasoningTokens: undefined,
    },
    {
      spanName: "Generation",
      spanData: {
        type: "generation",
        model: "gemini-4-argon",
        model_config: { provider: "google.generative-ai", temperature: 0.5 },
        usage: { input_tokens: 1230, output_tokens: 219 },
      },
      metadata: {
        model: "gemini-4-argon",
        model_config: { provider: "google.generative-ai", temperature: 0.5 },
        provider: "google",
      },
      metrics: { prompt_tokens: 1230, completion_tokens: 219 },
      reasoningTokens: undefined,
    },
    {
      spanName: "Generation",
      spanData: {
        type: "generation",
        model: "google.generative-ai:gemini-4-argon",
        model_config: {
          provider: "google.generative-ai",
          model_impl: "ai-sdk",
        },
        usage: { input_tokens: 1230, output_tokens: 219 },
      },
      metadata: {
        model: "gemini-4-argon",
        provider: "google",
        model_config: {
          provider: "google.generative-ai",
          model_impl: "ai-sdk",
        },
      },
      metrics: { prompt_tokens: 1230, completion_tokens: 219 },
      reasoningTokens: undefined,
    },
    {
      spanName: "Generation",
      spanData: {
        type: "generation",
        model: "ft:gpt-4o:org:custom:id",
        model_config: { provider: "openai.chat" },
        usage: { input_tokens: 10, output_tokens: 2 },
      },
      metadata: { model: "ft:gpt-4o:org:custom:id", provider: "openai" },
      metrics: { prompt_tokens: 10, completion_tokens: 2 },
      reasoningTokens: undefined,
    },
    {
      spanName: "Response",
      spanData: {
        type: "response",
        _input: "What is 2+2?",
        _response: {
          output: [],
          usage: {
            input_tokens: 10,
            input_tokens_details: { cached_tokens: 3 },
            output_tokens: 8,
            output_tokens_details: { reasoning_tokens: 6 },
            total_tokens: 18,
          },
        },
      },
      metrics: {
        prompt_tokens: 10,
        prompt_cached_tokens: 3,
        completion_tokens: 8,
        tokens: 18,
      },
      reasoningTokens: 6,
    },
  ] satisfies {
    spanName: string;
    spanData: OpenAIAgentsSpanData;
    metrics: Record<string, number>;
    metadata?: Record<string, unknown>;
    reasoningTokens: number | undefined;
  }[])(
    "records $spanName spans from OpenAI Agents trace processor lifecycle events",
    async ({ spanName, spanData, metadata, metrics, reasoningTokens }) => {
      const trace: OpenAIAgentsTrace = {
        type: "trace",
        traceId: "trace-openai-agents-auto",
        name: "Agent workflow",
        groupId: "group-openai-agents-auto",
        metadata: { workflow: "test" },
      };
      const span: OpenAIAgentsSpan = {
        type: "trace.span",
        traceId: trace.traceId,
        spanId: "span-model",
        parentId: null,
        startedAt: null,
        endedAt: null,
        error: null,
        spanData,
      };

      await openAIAgentsCoreChannels.onTraceStart.invoke(
        async () => undefined,
        undefined,
        [trace],
        {},
      );
      await openAIAgentsCoreChannels.onSpanStart.invoke(
        async () => undefined,
        undefined,
        [span],
        {},
      );
      await openAIAgentsCoreChannels.onSpanEnd.invoke(
        async () => undefined,
        undefined,
        [span],
        {},
      );
      await openAIAgentsCoreChannels.onTraceEnd.invoke(
        async () => undefined,
        undefined,
        [trace],
        {},
      );

      const spans = (await backgroundLogger.drain()).filter(
        (row): row is LoggingEvent =>
          "log_id" in row && row.log_id === "g" && "span_attributes" in row,
      );
      const taskSpan = spans.find(
        (row) => row.span_attributes?.name === trace.name,
      );
      const modelSpan = spans.find(
        (row) => row.span_attributes?.name === spanName,
      );

      expect(taskSpan?.span_attributes?.type).toBe("task");
      expect(modelSpan?.span_attributes?.type).toBe("llm");
      for (const instrumentedSpan of [taskSpan, modelSpan]) {
        expect(instrumentedSpan?.context?.span_origin).toMatchObject({
          instrumentation: { name: "openai-agents" },
        });
      }
      if (metadata) {
        expect(modelSpan?.metadata).toMatchObject(metadata);
      }
      expect(modelSpan?.metrics).toMatchObject(metrics);
      expect(modelSpan?.metrics?.completion_reasoning_tokens).toBe(
        reasoningTokens,
      );
    },
  );

  it.each([
    { stream: false, traceClient: true },
    { stream: true, traceClient: true },
    { stream: false, traceClient: false },
    { stream: true, traceClient: false },
  ])(
    "records usage once (stream: $stream, trace client: $traceClient)",
    async ({ stream, traceClient }) => {
      const response = {
        id: "resp_shared",
        model: "gpt-4o-mini",
        object: "response",
        output: [],
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
      };
      const trace: OpenAIAgentsTrace = {
        type: "trace",
        traceId: `trace-shared-response-${stream}`,
        name: "Agent workflow",
        groupId: null,
      };
      const span: OpenAIAgentsSpan = {
        type: "trace.span",
        traceId: trace.traceId,
        spanId: "span-shared-response",
        parentId: null,
        startedAt: null,
        endedAt: null,
        error: null,
        spanData: { type: "response", _input: "hi", _response: response },
      };

      await openAIAgentsCoreChannels.onTraceStart.invoke(
        async () => undefined,
        undefined,
        [trace],
        {},
      );
      await openAIAgentsCoreChannels.onSpanStart.invoke(
        async () => undefined,
        undefined,
        [span],
        {},
      );
      // The Agents SDK model calls the instrumented OpenAI client inside its
      // Response span and stores the returned (or terminal streamed) response.
      // The Agents span can have its own logger even when the client has none.
      if (!traceClient) _internalGetGlobalState().currentLogger = undefined;
      const result = await openAIChannels.responsesCreate.invoke(
        async () =>
          stream
            ? (async function* () {
                yield { type: "response.created", response: { id: "x" } };
                yield { type: "response.completed", response };
              })()
            : response,
        undefined,
        [{ input: "hi", model: "gpt-4o-mini", stream }],
        {},
      );
      if (stream) {
        for await (const _event of result as AsyncIterable<unknown>) {
          // Drain the stream so the client span completes.
        }
      }
      await openAIAgentsCoreChannels.onSpanEnd.invoke(
        async () => undefined,
        undefined,
        [span],
        {},
      );
      await openAIAgentsCoreChannels.onTraceEnd.invoke(
        async () => undefined,
        undefined,
        [trace],
        {},
      );

      const spans = (await backgroundLogger.drain()) as any[];
      const llmSpans = spans.filter(
        (row) => row.span_attributes?.type === "llm",
      );
      expect(llmSpans.map((row) => row.span_attributes.name).sort()).toEqual(
        traceClient ? ["Response", "openai.responses.create"] : ["Response"],
      );
      expect(
        llmSpans.reduce((sum, row) => sum + (row.metrics?.tokens ?? 0), 0),
      ).toBe(12);
      const agentsResponse = llmSpans.find(
        (row) => row.span_attributes.name === "Response",
      );
      expect(agentsResponse?.metadata).toMatchObject({
        id: "resp_shared",
        provider: "openai",
      });
      expect(agentsResponse?.metrics?.prompt_tokens).toBe(
        traceClient ? undefined : 10,
      );
      expect(agentsResponse?.metrics?.completion_tokens).toBe(
        traceClient ? undefined : 2,
      );
    },
  );

  it("shares recorded usage with a separately loaded Agents processor", async () => {
    const response = { id: "resp_copy", usage: { total_tokens: 12 } };
    await openAIChannels.responsesCreate.invoke(
      async () => response,
      undefined,
      [{ input: "hi", model: "gpt-4o-mini" }],
      {},
    );
    vi.resetModules();
    const { openAIResponsesWithTracedUsage } =
      await import("./openai-span-data");
    expect(openAIResponsesWithTracedUsage.has(response)).toBe(true);
  });
});
