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
import {
  _internalExportParentSynchronously,
  _internalGetGlobalState,
  Attachment,
  currentSpan,
  initLogger,
  NOOP_SPAN,
  startSpan,
  withCurrent,
} from "../../logger/core";
import { configureNode } from "../../node/config";
import { wrapAISDK } from "../../wrappers/ai-sdk";
import { braintrustAISDKTelemetry } from "../../wrappers/ai-sdk/telemetry";
import {
  runWithHarnessTurnParent,
  settleHarnessTurn,
} from "../../wrappers/ai-sdk/harness-agent-context";
import {
  registerWorkflowAgentWrapperSpan,
  unregisterWorkflowAgentWrapperSpan,
} from "../../wrappers/ai-sdk/workflow-agent-context";
import { BRAINTRUST_AI_SDK_V7_OPERATION_KEY as AI_SDK_V7_OPERATION_KEY } from "../../vendor-sdk-types/ai-sdk-v7-telemetry";
import { runWithAutoInstrumentationSuppressed } from "../auto-instrumentation-suppression";
import {
  processAISDKCallInput,
  processAISDKDecisionInput,
} from "./ai-sdk-instrumentation";

try {
  configureNode();
} catch {
  // Best-effort initialization for test environments.
}

describe("braintrustAISDKTelemetry", () => {
  let backgroundLogger: ReturnType<
    typeof _exportsForTestingOnly.useTestBackgroundLogger
  >;

  beforeAll(async () => {
    await _exportsForTestingOnly.simulateLoginForTests();
  });

  beforeEach(() => {
    backgroundLogger = _exportsForTestingOnly.useTestBackgroundLogger();
    initLogger({
      projectName: "ai-sdk-v7-telemetry.test.ts",
      projectId: "test-project-id",
    });
  });

  afterEach(() => {
    _exportsForTestingOnly.clearTestBackgroundLogger();
    vi.unstubAllEnvs();
  });

  it.each(["generateSpeech", "transcribe"])(
    "does not duplicate %s spans inside a wrapped media call",
    async (operation) => {
      const telemetry = braintrustAISDKTelemetry();
      const event = {
        callId: "audio-call",
        operationId: `ai.${operation}`,
        provider: "openai",
        modelId: "audio-model",
      };
      await runWithAutoInstrumentationSuppressed(async () => {
        telemetry.onStart(event);
        await Promise.resolve();
        telemetry.onEnd(event);
      });
      expect(await backgroundLogger.drain()).toEqual([]);
      telemetry.onStart(event);
      telemetry.onEnd(event);
      expect(await backgroundLogger.drain()).toHaveLength(1);
    },
  );

  it.each(["generateText", "streamText"])(
    "logs one model span when %s calls a wrapped model",
    async (operation) => {
      const telemetry = braintrustAISDKTelemetry();
      const usage = { inputTokens: 3, outputTokens: 1, totalTokens: 4 };
      const model = wrapAISDK({
        specificationVersion: "v3",
        provider: "openai.responses",
        modelId: "test-model",
        async doGenerate() {
          return { content: [{ type: "text", text: "OK" }], usage };
        },
        async doStream() {
          return { stream: new ReadableStream({ start: (c) => c.close() }) };
        },
      } as any);
      const event = {
        callId: `wrapped-model-${operation}`,
        provider: "openai.responses",
        modelId: "test-model",
      };
      telemetry.onStart({ ...event, operationId: `ai.${operation}` });
      telemetry.onLanguageModelCallStart(event);
      await telemetry.executeLanguageModelCall({
        ...event,
        execute: () =>
          operation === "streamText"
            ? model.doStream!({ prompt: [] } as any)
            : model.doGenerate({ prompt: [] } as any),
      });
      telemetry.onLanguageModelCallEnd({ ...event, text: "OK", usage });
      telemetry.onEnd({ ...event, operationId: `ai.${operation}`, usage });

      const spans = (await backgroundLogger.drain()) as Array<
        Record<string, any>
      >;
      const modelSpans = spans.filter(
        (span) => span.span_attributes?.type === "llm",
      );
      expect(modelSpans).toHaveLength(1);
      expect(modelSpans[0]).toMatchObject({
        metrics: { prompt_tokens: 3, completion_tokens: 1 },
        span_parents: [
          spans.find((span) => span.span_attributes?.name === operation)
            ?.span_id,
        ],
      });

      // Outside an AI SDK model call, the wrapped model still logs its span.
      await model.doGenerate({ prompt: [] } as any);
      expect(await backgroundLogger.drain()).toMatchObject([
        { span_attributes: { name: "doGenerate", type: "llm" } },
      ]);
    },
  );

  it("traces wrapped models after a telemetry model call ran without a logger", async () => {
    const usage = { inputTokens: 3, outputTokens: 1, totalTokens: 4 };
    const model = wrapAISDK({
      specificationVersion: "v3",
      provider: "openai.responses",
      modelId: "test-model",
      async doGenerate() {
        return { content: [{ type: "text", text: "OK" }], usage };
      },
    } as any);
    const event = {
      callId: "before-init",
      provider: "openai.responses",
      modelId: "test-model",
    };
    const state = _internalGetGlobalState();
    const logger = state.currentLogger;
    state.currentLogger = undefined;
    try {
      // Without a logger, the telemetry model span is the shared no-op span.
      const telemetry = braintrustAISDKTelemetry();
      telemetry.onStart({ ...event, operationId: "ai.generateText" });
      telemetry.onLanguageModelCallStart(event);
      await telemetry.executeLanguageModelCall({
        ...event,
        execute: () => model.doGenerate({ prompt: [] } as any),
      });
      telemetry.onLanguageModelCallEnd({ ...event, text: "OK", usage });
      telemetry.onEnd({ ...event, operationId: "ai.generateText", usage });
    } finally {
      state.currentLogger = logger;
    }
    expect(currentSpan()).toBe(NOOP_SPAN);

    await model.doGenerate({ prompt: [] } as any);
    expect(await backgroundLogger.drain()).toMatchObject([
      {
        span_attributes: { name: "doGenerate", type: "llm" },
        metrics: { prompt_tokens: 3, completion_tokens: 1 },
      },
    ]);
  });

  it("does not duplicate model and tool spans inside a wrapped stream", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const event = {
      callId: "wrapped-stream",
      operationId: "ai.streamText",
      provider: "openai",
      modelId: "test-model",
    };
    const toolCall = { toolCallId: "tool-1", toolName: "lookup", input: {} };
    await runWithAutoInstrumentationSuppressed(async () => {
      telemetry.onStart(event);
      telemetry.onStepStart({ ...event, stepNumber: 0 });
      telemetry.onLanguageModelCallStart(event);
      await Promise.resolve();
      telemetry.onLanguageModelCallEnd({ ...event, text: "Hello" });
      telemetry.onToolExecutionStart({ ...event, toolCall });
      telemetry.onToolExecutionEnd({ ...event, toolCall, output: "done" });
      telemetry.onEnd(event);
    });
    expect(await backgroundLogger.drain()).toEqual([]);
  });

  it.each(["generateText", "streamText", "generateObject"])(
    "captures %s tiers with content capture disabled and resets them between steps",
    async (operation) => {
      const telemetry = braintrustAISDKTelemetry();
      const event = {
        callId: "tiers",
        operationId: `ai.${operation}`,
        provider: "openai.responses",
        modelId: "test-model",
        recordInputs: false,
        recordOutputs: false,
      };
      telemetry.onStart({
        ...event,
        providerOptions: { openai: { serviceTier: "flex" } },
      });
      for (const [index, requested] of ["priority", undefined].entries()) {
        telemetry.onStepStart({
          ...event,
          providerOptions: requested
            ? { openai: { serviceTier: requested } }
            : undefined,
        });
        if (operation === "generateObject") telemetry.onObjectStepStart(event);
        else telemetry.onLanguageModelCallStart(event);
        const end = {
          ...event,
          providerMetadata:
            index === 0 ? { openai: { serviceTier: " DEFAULT " } } : undefined,
        };
        if (operation === "generateObject") telemetry.onObjectStepEnd(end);
        else telemetry.onLanguageModelCallEnd(end);
      }
      telemetry.onEnd(event);
      const rows = (await backgroundLogger.drain()) as Array<
        Record<string, any>
      >;
      const models = rows.filter((row) => row.span_attributes?.type === "llm");
      expect(models).toHaveLength(2);
      expect(models[0].metadata).toMatchObject({
        requested_service_tier: "priority",
        served_service_tier: "default",
      });
      expect(models[1].metadata).not.toHaveProperty("requested_service_tier");
      expect(models[1].metadata).not.toHaveProperty("served_service_tier");
      for (const model of models) {
        expect(model).not.toHaveProperty("input");
        expect(model).not.toHaveProperty("output");
      }
    },
  );

  it.each(["onAbort", "onError"])(
    "retains observed stream tiers on %s",
    async (ending) => {
      const telemetry = braintrustAISDKTelemetry();
      const event = {
        callId: "tiers",
        operationId: "ai.streamText",
        provider: "gateway",
        modelId: "openai/test-model",
      };
      telemetry.onStart({
        ...event,
        providerOptions: { gateway: { serviceTier: "flex" } },
      });
      telemetry.onLanguageModelCallStart(event);
      for (const serviceTier of ["auto", "priority", null]) {
        telemetry.onChunk({
          chunk: {
            callId: event.callId,
            providerMetadata: { openai: { serviceTier } },
          },
        });
      }
      telemetry[ending]({ ...event, error: new Error("interrupted") });
      const rows = (await backgroundLogger.drain()) as Array<
        Record<string, any>
      >;
      const model = rows.find((row) => row.span_attributes?.type === "llm");
      expect(model?.metadata).toMatchObject({
        requested_service_tier: "flex",
        served_service_tier: "priority",
      });
    },
  );

  it.each(["Decide", "Evaluate"])(
    "captures %s telemetry as one question span",
    async (api) => {
      const telemetry = braintrustAISDKTelemetry();
      const parent = startSpan({ name: "parent" });
      const event = {
        callId: "decision",
        operationId: api === "Decide" ? "ai.decide" : "ai.evaluate",
        provider: "typesafe",
        modelId: "jev-latest",
        state: [{ type: "json", value: { message: "Charged twice" } }],
        questions: {
          category: {
            type: "choice",
            instructions: "Route",
            criteria: { billing: null },
          },
        },
      };
      withCurrent(parent, () => telemetry[`experimental_on${api}Start`](event));
      telemetry[`experimental_on${api}End`]({
        ...event,
        answers: {
          category: {
            type: "choice",
            choice: "billing",
            probabilities: { billing: 1 },
          },
        },
        usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 },
        providerMetadata: {
          typesafe: { confidence: { category: 0.9 } },
          private: { secret: "hidden" },
        },
        response: { modelId: "jev-resolved" },
      });
      parent.end();
      const spans = await backgroundLogger.drain();
      expect(spans).toHaveLength(2);
      expect(
        spans.find(
          (span) =>
            "span_attributes" in span &&
            span.span_attributes?.type === "question",
        ),
      ).toMatchObject({
        span_attributes: { name: "evaluate", type: "question" },
        span_parents: [parent.spanId],
        input: {
          state: event.state,
          questions: [{ id: "category", ...event.questions.category }],
        },
        output: {
          answers: [
            {
              id: "category",
              type: "choice",
              choice: "billing",
              probabilities: { billing: 1 },
              confidence: 0.9,
            },
          ],
        },
        metrics: { prompt_tokens: 2, completion_tokens: 1, tokens: 3 },
        metadata: {
          model: "jev-resolved",
          provider: "typesafe",
          providerMetadata: { typesafe: { confidence: { category: 0.9 } } },
        },
      });
    },
  );

  it("honors decision capture flags, suppression, and refusal errors", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const event = {
      callId: "decision",
      operationId: "ai.decide",
      provider: "typesafe",
      modelId: "jev",
      state: "private",
      questions: {},
    };
    runWithAutoInstrumentationSuppressed(() =>
      telemetry.experimental_onDecideStart(event),
    );
    expect(await backgroundLogger.drain()).toHaveLength(0);
    telemetry.experimental_onDecideStart({
      ...event,
      recordInputs: false,
      recordOutputs: false,
    });
    telemetry.experimental_onDecideEnd({
      ...event,
      answers: {},
      usage: { inputTokens: 2, outputTokens: 1 },
    });
    const [success] = await backgroundLogger.drain();
    expect(success).not.toHaveProperty("input");
    expect(success).not.toHaveProperty("output");
    expect(success).toMatchObject({ metrics: { tokens: 3 } });
    telemetry.experimental_onDecideStart(event);
    telemetry.onError({
      callId: event.callId,
      error: new Error("Decision refused"),
    });
    // A subsequent terminal callback must not log a successful result after the error.
    telemetry.experimental_onDecideEnd({ ...event, answers: {} });
    const [failure] = await backgroundLogger.drain();
    expect(failure).toMatchObject({
      error: expect.stringContaining("Decision refused"),
      metrics: { end: expect.any(Number) },
    });
    expect(failure).not.toHaveProperty("output");
  });

  it.each([false, true])(
    "applies the capture policy to tagged file data (%s)",
    (captureAttachments) => {
      vi.stubEnv(
        "BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS",
        String(captureAttachments),
      );
      const file = {
        type: "file",
        mediaType: "image/png",
        data: { type: "data", data: new Uint8Array([1, 2]) },
      };
      const references = [
        {
          ...file,
          data: { type: "url", url: "https://example.com/image.png" },
        },
        { ...file, data: { type: "file-id", fileId: "file-123" } },
      ];
      const result = processAISDKCallInput({
        messages: [{ role: "user", content: [file, ...references] }],
      });
      expect(result.input).toHaveProperty("messages.0.content", [
        {
          type: "file",
          mediaType: "image/png",
          ...(captureAttachments
            ? { data: { type: "data", data: expect.any(Attachment) } }
            : {}),
        },
        ...references,
      ]);
      expect(file.data.data).toEqual(new Uint8Array([1, 2]));
    },
  );

  it("omits decision file bytes by default and preserves remote references", () => {
    vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "false");
    const input = processAISDKDecisionInput({
      questions: {},
      state: [
        { type: "text", text: "What is this?" },
        { type: "file", data: new Uint8Array([1, 2]), mediaType: "image/png" },
        {
          type: "file",
          data: new URL("https://example.com/image.png"),
          mediaType: "image/png",
        },
      ],
    });
    expect(input.state).toEqual([
      { type: "text", text: "What is this?" },
      { type: "file", data: "<omitted>", mediaType: "image/png" },
      {
        type: "file",
        data: "https://example.com/image.png",
        mediaType: "image/png",
      },
    ]);
  });

  it("snapshots decision bytes and defers attachments until export", () => {
    vi.stubEnv("BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS", "true");
    const state = [
      {
        type: "file",
        data: new Uint8Array([1, 2]),
        mediaType: "image/png",
        filename: "image.png",
      },
    ];
    const input = processAISDKDecisionInput({ state, questions: {} });
    expect(input.state).toEqual([{ ...state[0], data: "AQI=" }]);
    expect(state[0].data).toEqual(new Uint8Array([1, 2]));
  });

  it.each([false, true])(
    "keeps the owning media policy in delayed telemetry callbacks (%s)",
    async (captureAttachments) => {
      initLogger({
        projectName: "tmp-luca-telemetry-capture",
        projectId: "test-project-id",
        autoCaptureAttachments: captureAttachments,
      });
      const telemetry = braintrustAISDKTelemetry();
      const callId = "delayed-media";
      telemetry.onStart({ callId, operationId: "ai.generateText" });
      initLogger({
        projectName: "tmp-luca-telemetry-capture",
        projectId: "test-project-id",
        autoCaptureAttachments: !captureAttachments,
      });
      const messages = [
        {
          role: "user",
          content: [{ type: "image", image: "data:image/png;base64,AQID" }],
        },
      ];
      telemetry.onLanguageModelCallStart({ callId, messages });
      const content = [{ type: "file", mediaType: "image/png", data: "AQID" }];
      telemetry.onLanguageModelCallEnd({ callId, content });
      telemetry.onEnd({ callId, operationId: "ai.generateText", content });
      const rows = await backgroundLogger.drain();
      const outputs = rows.filter(
        (row) => "output" in row && row.output !== undefined,
      );
      expect(outputs).toHaveLength(2);
      for (const row of outputs)
        expect(row).toHaveProperty("output.content", [
          {
            type: "file",
            mediaType: "image/png",
            ...(captureAttachments ? { data: expect.any(Attachment) } : {}),
          },
        ]);
      const inputRow = rows.find(
        (row) =>
          "input" in row &&
          row.input &&
          typeof row.input === "object" &&
          "messages" in row.input,
      );
      expect(inputRow).toHaveProperty(
        "input.messages.0.content",
        captureAttachments
          ? [{ type: "image", image: expect.any(Attachment) }]
          : [],
      );
    },
  );

  it.each(["generateText", "streamText"])(
    "captures provider tools in %s alongside local tools",
    async (operation) => {
      const telemetry = braintrustAISDKTelemetry();
      const callId = "provider-tools";
      telemetry.onStart({ callId, operationId: `ai.${operation}` });
      telemetry.onLanguageModelCallStart({ callId });
      const toolCall = {
        type: "tool-call",
        providerExecuted: true,
        toolCallId: "search-1",
        toolName: "exa_search",
        input: { query: "Braintrust" },
      };
      const content = [
        toolCall,
        { ...toolCall, type: "tool-result", output: { results: ["found"] } },
        {
          ...toolCall,
          providerExecuted: false,
          toolCallId: "local-1",
          toolName: "local",
        },
        null,
        { ...toolCall, type: "text" },
        { ...toolCall, toolCallId: 123 },
      ];
      telemetry.onLanguageModelCallEnd({ callId, content });
      telemetry.onLanguageModelCallEnd({ callId, content });
      const localCall = { toolCallId: "local-1", toolName: "local", input: {} };
      telemetry.onToolExecutionStart({ callId, toolCall: localCall });
      telemetry.onToolExecutionEnd({
        callId,
        toolCall: localCall,
        output: "local result",
      });
      telemetry.onEnd({ callId, operationId: `ai.${operation}` });
      telemetry.onLanguageModelCallEnd({ callId, content });
      const spans = (await backgroundLogger.drain()) as Array<
        Record<string, any>
      >;
      const parent = spans.find(
        (span) => span.span_attributes?.name === operation,
      );
      const tools = spans.filter(
        (span) => span.span_attributes?.type === "tool",
      );
      expect(tools).toHaveLength(2);
      const search = tools.find(
        (span) => span.span_attributes?.name === "exa_search",
      );
      expect(search).toMatchObject({
        span_parents: [parent?.span_id],
        input: { query: "Braintrust" },
        output: { results: ["found"] },
        metadata: {
          toolCallId: "search-1",
          toolName: "exa_search",
          providerExecuted: true,
        },
        metrics: { start: expect.any(Number), end: expect.any(Number) },
      });
      expect(search?.metrics).not.toHaveProperty("duration_ms");
    },
  );

  it.each(["before", "after"])(
    "does not duplicate provider tools when model telemetry arrives %s execution end",
    async (order) => {
      const telemetry = braintrustAISDKTelemetry();
      const toolCall = {
        type: "tool-call",
        providerExecuted: true,
        toolCallId: "shared-tool",
        toolName: "bash",
        input: { command: "printf OK" },
      };
      const toolOutput = {
        ...toolCall,
        type: "tool-result",
        output: { exitCode: 0, output: "OK" },
      };
      for (const callId of ["first", "second"]) {
        telemetry.onStart({ callId, operationId: "ai.harness" });
        telemetry.onLanguageModelCallStart({ callId });
        telemetry.onToolExecutionStart({ callId, toolCall });
        if (order === "after") {
          telemetry.onToolExecutionEnd({ callId, toolCall, toolOutput });
        }
        telemetry.onLanguageModelCallEnd({
          callId,
          content: [toolCall, toolOutput],
        });
        if (order === "before") {
          telemetry.onToolExecutionEnd({ callId, toolCall, toolOutput });
        }
        telemetry.onEnd({ callId, operationId: "ai.harness" });
      }
      const spans = (await backgroundLogger.drain()) as Array<
        Record<string, any>
      >;
      const tools = spans.filter(
        (span) => span.span_attributes?.type === "tool",
      );
      expect(tools).toHaveLength(2);
      expect(tools[0].span_parents).not.toEqual(tools[1].span_parents);
      for (const tool of tools) {
        expect(tool).toMatchObject({
          input: toolCall.input,
          output: toolOutput.output,
          metadata: { toolCallId: "shared-tool", toolName: "bash" },
          metrics: { start: expect.any(Number), end: expect.any(Number) },
        });
      }
    },
  );

  it("keeps a provider tool's execution span when it finishes in a continuation", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const toolCall = {
      type: "tool-call",
      providerExecuted: true,
      toolCallId: "continued-tool",
      toolName: "bash",
      input: { command: "printf OK" },
    };
    const toolOutput = {
      ...toolCall,
      type: "tool-result",
      output: { exitCode: 0, output: "OK" },
    };
    telemetry.onStart({ callId: "suspended", operationId: "ai.harness" });
    telemetry.onLanguageModelCallStart({ callId: "suspended" });
    telemetry.onToolExecutionStart({ callId: "suspended", toolCall });
    telemetry.onLanguageModelCallEnd({
      callId: "suspended",
      content: [toolCall],
    });
    telemetry.onEnd({ callId: "suspended", operationId: "ai.harness" });
    telemetry.onStart({ callId: "continued", operationId: "ai.harness" });
    telemetry.onLanguageModelCallStart({ callId: "continued" });
    telemetry.onToolExecutionEnd({ callId: "continued", toolCall, toolOutput });
    telemetry.onLanguageModelCallEnd({
      callId: "continued",
      content: [toolOutput],
    });
    telemetry.onEnd({ callId: "continued", operationId: "ai.harness" });
    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const tools = spans.filter((span) => span.span_attributes?.type === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({
      input: toolCall.input,
      output: toolOutput.output,
      metrics: { start: expect.any(Number), end: expect.any(Number) },
    });
  });

  it("keeps a continuation's tool result after the suspended turn settles", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const turn = startSpan({ name: "HarnessAgent.generate" });
    const toolCall = {
      toolCallId: "settled-tool",
      toolName: "bash",
      input: { command: "printf OK" },
    };
    runWithHarnessTurnParent(turn, () => {
      telemetry.onStart({ callId: "suspended", operationId: "ai.harness" });
      telemetry.onLanguageModelCallStart({ callId: "suspended" });
      telemetry.onToolExecutionStart({ callId: "suspended", toolCall });
      telemetry.onLanguageModelCallEnd({ callId: "suspended", content: [] });
      telemetry.onEnd({ callId: "suspended", operationId: "ai.harness" });
    });
    settleHarnessTurn(turn);
    telemetry.onStart({ callId: "continued", operationId: "ai.harness" });
    telemetry.onToolExecutionEnd({
      callId: "continued",
      toolCall,
      toolOutput: { ...toolCall, type: "tool-result", output: "OK" },
    });
    telemetry.onEnd({ callId: "continued", operationId: "ai.harness" });
    turn.end();

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    expect(
      spans.find((span) => span.span_attributes?.name === "bash"),
    ).toMatchObject({
      output: "OK",
      metrics: { end: expect.any(Number) },
    });
  });

  it("closes tools that suspended Harness turns never report as done", async () => {
    const telemetry = braintrustAISDKTelemetry();
    // Codex reuses tool call IDs across turns.
    const toolCall = {
      toolCallId: "item_1",
      toolName: "bash",
      input: { command: "sleep 5" },
    };
    const turns = ["generate", "stream"].map((name) => {
      const turn = startSpan({ name: `HarnessAgent.${name}` });
      runWithHarnessTurnParent(turn, () => {
        telemetry.onStart({ callId: name, operationId: "ai.harness" });
        telemetry.onLanguageModelCallStart({ callId: name });
        telemetry.onToolExecutionStart({ callId: name, toolCall });
        telemetry.onLanguageModelCallEnd({ callId: name, content: [] });
      });
      return turn;
    });
    for (const turn of turns) {
      settleHarnessTurn(turn);
      turn.end();
    }

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const bashSpans = spans.filter(
      (span) => span.span_attributes?.name === "bash",
    );
    expect(bashSpans).toHaveLength(2);
    for (const span of bashSpans) {
      expect(span.metrics).toMatchObject({ end: expect.any(Number) });
    }
    expect(new Set(bashSpans.map((span) => span.span_parents?.[0]))).toEqual(
      new Set(turns.map((turn) => turn.spanId)),
    );
  });

  it("routes late results of overlapping Harness turns to their own tool span", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const toolCall = (command: string) => ({
      toolCallId: "item_1",
      toolName: "bash",
      input: { command },
    });
    const turns = ["a", "b"].map((name) => {
      const turn = startSpan({ name: `HarnessAgent.${name}` });
      runWithHarnessTurnParent(turn, () => {
        telemetry.onStart({ callId: name, operationId: "ai.harness" });
        telemetry.onLanguageModelCallStart({ callId: name });
        telemetry.onToolExecutionStart({
          callId: name,
          toolCall: toolCall(name),
        });
        telemetry.onLanguageModelCallEnd({ callId: name, content: [] });
      });
      return turn;
    });
    for (const turn of turns) {
      settleHarnessTurn(turn);
    }
    const finish = (callId: string, output: string) => {
      telemetry.onStart({ callId, operationId: "ai.harness" });
      telemetry.onToolExecutionEnd({
        callId,
        toolCall: toolCall(output),
        toolOutput: { ...toolCall(output), type: "tool-result", output },
      });
      telemetry.onEnd({ callId, operationId: "ai.harness" });
    };
    // Without turn context, a result matching both turns is ambiguous.
    finish("unscoped", "unscoped");
    // Continuations refer to their turn by span or by exported parent.
    runWithHarnessTurnParent(_internalExportParentSynchronously(turns[1]), () =>
      finish("continued-b", "b-done"),
    );
    runWithHarnessTurnParent(turns[0], () => finish("continued-a", "a-done"));
    for (const turn of turns) {
      turn.end();
    }

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const bashSpans = spans.filter(
      (span) => span.span_attributes?.name === "bash",
    );
    expect(bashSpans).toHaveLength(2);
    for (const [index, name] of ["a", "b"].entries()) {
      expect(
        bashSpans.find((span) => span.input?.command === name),
      ).toMatchObject({
        output: `${name}-done`,
        span_parents: [turns[index].spanId],
        metrics: { end: expect.any(Number) },
      });
    }
  });

  it("bounds how many settled Harness tools wait for a continuation", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const toolCall = {
      toolCallId: "item_1",
      toolName: "bash",
      input: { command: "sleep 5" },
    };
    const turns = Array.from({ length: 101 }, (_, index) => {
      const turn = startSpan({ name: "HarnessAgent.generate" });
      runWithHarnessTurnParent(turn, () => {
        telemetry.onStart({
          callId: `turn-${index}`,
          operationId: "ai.harness",
        });
        telemetry.onToolExecutionStart({ callId: `turn-${index}`, toolCall });
      });
      settleHarnessTurn(turn);
      return turn;
    });
    for (const index of [0, 100]) {
      runWithHarnessTurnParent(turns[index], () => {
        telemetry.onStart({
          callId: `late-${index}`,
          operationId: "ai.harness",
        });
        telemetry.onToolExecutionEnd({
          callId: `late-${index}`,
          toolCall,
          toolOutput: { ...toolCall, type: "tool-result", output: "OK" },
        });
      });
    }

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const outputs = spans
      .filter((span) => span.span_attributes?.name === "bash")
      .filter((span) => span.output !== undefined);
    // The oldest settled tool was released; the newest still receives it.
    expect(outputs).toHaveLength(1);
    expect(outputs[0].span_parents).toEqual([turns[100].spanId]);
  });

  it("correlates deferred provider results across overlapping operations", async () => {
    const telemetry = braintrustAISDKTelemetry();
    for (const key of ["first", "second"]) {
      const event = { callId: "shared", [AI_SDK_V7_OPERATION_KEY]: key };
      telemetry.onStart({ ...event, operationId: "ai.generateText" });
      telemetry.onLanguageModelCallStart(event);
      telemetry.onLanguageModelCallEnd({
        ...event,
        content: [
          {
            type: "tool-call",
            providerExecuted: true,
            toolCallId: "shared-tool",
            toolName: "exa_search",
            input: { query: key },
          },
        ],
      });
    }
    for (const key of ["second", "first"]) {
      const event = { callId: "shared", [AI_SDK_V7_OPERATION_KEY]: key };
      telemetry.onLanguageModelCallStart(event);
      telemetry.onLanguageModelCallEnd({
        ...event,
        content: [
          {
            type: "tool-result",
            providerExecuted: true,
            toolCallId: "shared-tool",
            toolName: "exa_search",
            output: { result: key },
          },
        ],
      });
      telemetry.onEnd({ ...event, operationId: "ai.generateText" });
    }
    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const tools = spans.filter((span) => span.span_attributes?.type === "tool");
    expect(tools).toHaveLength(2);
    for (const tool of tools) {
      expect(tool.output.result).toBe(tool.input.query);
      expect(tool.metrics.end).toEqual(expect.any(Number));
    }
    expect(tools[0].span_parents).not.toEqual(tools[1].span_parents);
  });

  it.each(["onEnd", "onAbort", "onError"])(
    "closes unresolved provider tools on %s",
    async (end) => {
      const telemetry = braintrustAISDKTelemetry();
      const callId = "unresolved";
      telemetry.onStart({ callId, operationId: "ai.streamText" });
      telemetry.onLanguageModelCallStart({ callId });
      telemetry.onLanguageModelCallEnd({
        callId,
        content: [
          {
            type: "tool-call",
            providerExecuted: true,
            toolCallId: "pending",
            toolName: "exa_search",
            input: { query: "test" },
          },
        ],
      });
      telemetry[end]({
        callId,
        operationId: "ai.streamText",
        error: new Error("interrupted"),
      });
      const spans = (await backgroundLogger.drain()) as Array<
        Record<string, any>
      >;
      const tool = spans.find((span) => span.span_attributes?.type === "tool");
      expect(tool).toMatchObject({
        input: { query: "test" },
        metrics: { end: expect.any(Number) },
      });
      expect(tool).not.toHaveProperty("output");
      if (end !== "onEnd") expect(tool?.error).toContain("interrupted");
      else expect(tool).not.toHaveProperty("error");
    },
  );

  it("records provider errors and result-only parts", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const callId = "errors";
    telemetry.onStart({ callId, operationId: "ai.generateText" });
    telemetry.onLanguageModelCallStart({ callId });
    telemetry.onLanguageModelCallEnd({
      callId,
      content: [
        {
          type: "tool-error",
          providerExecuted: true,
          toolCallId: "failed",
          toolName: "exa_search",
          error: new Error("search failed"),
        },
        {
          type: "tool-result",
          providerExecuted: true,
          toolCallId: "result-only",
          toolName: "exa_search",
          output: "found",
        },
      ],
    });
    telemetry.onEnd({ callId, operationId: "ai.generateText" });
    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const failed = spans.find((span) => span.metadata?.toolCallId === "failed");
    expect(failed?.error).toContain("search failed");
    expect(failed).not.toHaveProperty("output");
    const result = spans.find(
      (span) => span.metadata?.toolCallId === "result-only",
    );
    expect(result?.output).toBe("found");
    expect(result).not.toHaveProperty("input");
  });

  it.each(["operation", "model"])(
    "honors %s recording settings for provider tools",
    async (level) => {
      const telemetry = braintrustAISDKTelemetry();
      const callId = "private-tools";
      const privacy = { recordInputs: false, recordOutputs: false };
      telemetry.onStart({
        callId,
        operationId: "ai.generateText",
        ...(level === "operation" ? privacy : {}),
      });
      telemetry.onLanguageModelCallStart({ callId });
      telemetry.onLanguageModelCallEnd({
        callId,
        ...(level === "model" ? privacy : {}),
        content: [
          {
            type: "tool-result",
            providerExecuted: true,
            toolCallId: "secret",
            toolName: "exa_search",
            input: "secret input",
            output: "secret output",
          },
        ],
      });
      telemetry.onEnd({ callId, operationId: "ai.generateText" });
      const spans = (await backgroundLogger.drain()) as Array<
        Record<string, any>
      >;
      const tool = spans.find((span) => span.span_attributes?.type === "tool");
      expect(tool).toBeDefined();
      expect(tool).not.toHaveProperty("input");
      expect(tool).not.toHaveProperty("output");
    },
  );

  it("logs operations from AI SDK v7 end-family callbacks", async () => {
    const telemetry = braintrustAISDKTelemetry();

    expect(telemetry.onEnd).toEqual(expect.any(Function));
    expect(telemetry.onEmbedEnd).toEqual(expect.any(Function));
    expect(telemetry.onObjectStepEnd).toEqual(expect.any(Function));
    expect(telemetry.onRerankEnd).toEqual(expect.any(Function));

    telemetry.onStart?.({
      callId: "call-v7-end",
      operationId: "ai.streamText",
      provider: "openai",
      modelId: "gpt-4.1-mini",
      messages: [{ role: "user", content: "Reply with OK." }],
    });
    telemetry.onLanguageModelCallStart?.({
      callId: "call-v7-end",
      provider: "openai",
      modelId: "gpt-4.1-mini",
      prompt: [{ role: "user", content: "Reply with OK." }],
    });
    telemetry.onLanguageModelCallEnd?.({
      callId: "call-v7-end",
      performance: {
        timeToFirstOutputMs: 250,
      },
      provider: "openai",
      modelId: "gpt-4.1-mini",
      text: "OK",
      usage: {
        inputTokens: 6,
        outputTokens: 1,
        totalTokens: 7,
      },
    });
    telemetry.onEnd?.({
      callId: "call-v7-end",
      operationId: "ai.streamText",
      text: "OK",
    });

    telemetry.onStart?.({
      callId: "object-v7-end",
      operationId: "ai.generateObject",
      provider: "openai",
      modelId: "gpt-4.1-mini",
    });
    telemetry.onObjectStepStart?.({
      callId: "object-v7-end",
      provider: "openai",
      modelId: "gpt-4.1-mini",
      promptMessages: [{ role: "user", content: "Return JSON." }],
    });
    telemetry.onObjectStepEnd?.({
      callId: "object-v7-end",
      objectText: '{"answer":"OK"}',
      usage: {
        inputTokens: 6,
        outputTokens: 4,
        totalTokens: 10,
      },
    });
    telemetry.onEnd?.({
      callId: "object-v7-end",
      operationId: "ai.generateObject",
      object: { answer: "OK" },
    });

    telemetry.onStart?.({
      callId: "embed-v7-end",
      operationId: "ai.embed",
      provider: "openai",
      modelId: "text-embedding-3-small",
      value: "hello",
    });
    telemetry.onEmbedStart?.({
      callId: "embed-v7-end",
      embedCallId: "embed-child-v7-end",
      operationId: "ai.embed.doEmbed",
      provider: "openai",
      modelId: "text-embedding-3-small",
      values: ["hello"],
    });
    telemetry.onEmbedEnd?.({
      callId: "embed-v7-end",
      embedCallId: "embed-child-v7-end",
      operationId: "ai.embed.doEmbed",
      embeddings: [[0.1, 0.2]],
      usage: { tokens: 3 },
    });
    telemetry.onEnd?.({
      callId: "embed-v7-end",
      operationId: "ai.embed",
      embedding: [0.1, 0.2],
    });

    telemetry.onStart?.({
      callId: "rerank-v7-end",
      operationId: "ai.rerank",
      provider: "cohere",
      modelId: "rerank-v3.5",
      documents: ["alpha", "beta"],
      query: "alpha",
    });
    telemetry.onRerankStart?.({
      callId: "rerank-v7-end",
      provider: "cohere",
      modelId: "rerank-v3.5",
      documents: ["alpha", "beta"],
      query: "alpha",
    });
    telemetry.onRerankEnd?.({
      callId: "rerank-v7-end",
      ranking: [{ index: 0, relevanceScore: 0.9 }],
    });
    telemetry.onEnd?.({
      callId: "rerank-v7-end",
      operationId: "ai.rerank",
      ranking: [{ originalIndex: 0, score: 0.9 }],
    });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;

    expect(
      spans.find((span) => span.span_attributes?.name === "streamText"),
    ).toMatchObject({
      metrics: { time_to_first_token: 0.25 },
      output: { text: "OK" },
    });
    expect(
      spans.find((span) => span.span_attributes?.name === "generateObject"),
    ).toMatchObject({ output: { object: { answer: "OK" } } });
    expect(
      spans.find((span) => span.span_attributes?.name === "embed"),
    ).toMatchObject({ output: { embedding_length: 2 } });
    expect(
      spans.find((span) => span.span_attributes?.name === "rerank"),
    ).toMatchObject({ output: [{ index: 0, relevance_score: 0.9 }] });
    expect(
      spans.find((span) => span.span_attributes?.name === "doStream"),
    ).toMatchObject({
      metrics: { time_to_first_token: 0.25 },
      output: { text: "OK" },
    });
    expect(
      spans.find((span) => span.span_attributes?.name === "doGenerate"),
    ).toMatchObject({ output: { text: '{"answer":"OK"}' } });
    expect(
      spans.find((span) => span.span_attributes?.name === "doGenerate")
        ?.metrics,
    ).not.toHaveProperty("time_to_first_token");
    expect(
      spans.find((span) => span.span_attributes?.name === "doEmbed"),
    ).toMatchObject({ output: { embedding_count: 1, embedding_length: 2 } });
    expect(
      spans.find((span) => span.span_attributes?.name === "doRerank"),
    ).toMatchObject({ output: [{ index: 0, relevance_score: 0.9 }] });
  });

  it("records streamObject first-chunk latency on the operation and model spans", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const event = {
      callId: "stream-object-ttft",
      provider: "openai",
      modelId: "gpt-4.1-mini",
    };
    telemetry.onStart({ ...event, operationId: "ai.streamObject" });
    telemetry.onObjectStepStart({
      ...event,
      promptMessages: [{ role: "user", content: "Return JSON." }],
    });
    telemetry.onObjectStepEnd({
      ...event,
      msToFirstChunk: 150,
      objectText: '{"answer":"OK"}',
      usage: { inputTokens: 6, outputTokens: 4, totalTokens: 10 },
    });
    telemetry.onEnd({
      ...event,
      operationId: "ai.streamObject",
      object: { answer: "OK" },
    });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const operation = spans.find(
      (span) => span.span_attributes?.name === "streamObject",
    );
    const model = spans.find(
      (span) => span.span_attributes?.name === "doStream",
    );
    expect(model).toMatchObject({
      metrics: { completion_tokens: 4, time_to_first_token: 0.15 },
    });
    expect(operation?.metrics?.time_to_first_token).toBeCloseTo(0.15);
  });

  it.each(["generateText", "streamText"])(
    "attributes gateway %s spans to the model provider",
    async (operation) => {
      const telemetry = braintrustAISDKTelemetry();
      const event = {
        callId: "gateway-generation",
        provider: "gateway",
        modelId: "anthropic/claude-3-haiku",
      };
      telemetry.onStart({ ...event, operationId: `ai.${operation}` });
      telemetry.onLanguageModelCallStart(event);
      telemetry.onLanguageModelCallEnd({ ...event, text: "OK" });
      telemetry.onEnd({ ...event, operationId: `ai.${operation}`, text: "OK" });

      const spans = (await backgroundLogger.drain()) as Array<
        Record<string, any>
      >;
      expect(spans).toHaveLength(2);
      for (const name of [
        operation,
        operation === "streamText" ? "doStream" : "doGenerate",
      ]) {
        expect(
          spans.find((span) => span.span_attributes?.name === name),
        ).toMatchObject({
          metadata: { provider: "anthropic", model: "claude-3-haiku" },
        });
      }
    },
  );

  it("resolves each model call separately when a rule switches the target", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const event = {
      callId: "routed",
      operationId: "ai.generateText",
      provider: "gateway",
    };
    telemetry.onStart({ ...event, modelId: "team/alias" });
    for (const [modelId, canonicalSlug, cost] of [
      ["team/alias", "google/first", "0.1"],
      ["vercel/auto", "anthropic/second", "0.2"],
    ]) {
      telemetry.onLanguageModelCallStart({ ...event, modelId });
      telemetry.onLanguageModelCallEnd({
        ...event,
        usage: { inputTokens: 2, outputTokens: 1 },
        providerMetadata: {
          gateway: {
            cost,
            router: { slug: "auto", tier: "standard" },
            routing: { canonicalSlug, clientSessionId: "private-session" },
          },
        },
      });
    }
    telemetry.onEnd(event);
    const rows = (await backgroundLogger.drain()) as Record<string, any>[];
    expect(rows).toHaveLength(3);
    expect(rows[0].metrics?.estimated_cost).toBeUndefined();
    expect(rows.slice(1)).toMatchObject([
      {
        metadata: { model: "google/first", requested_model: "team/alias" },
        metrics: { estimated_cost: 0.1 },
      },
      {
        metadata: { model: "anthropic/second", requested_model: "vercel/auto" },
        metrics: { estimated_cost: 0.2 },
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain("private-session");
  });

  it("keeps the object call's price and target when content recording is disabled", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const event = {
      callId: "private-auto-object",
      operationId: "ai.streamObject",
      provider: "gateway",
      recordInputs: false,
      recordOutputs: false,
    };
    telemetry.onStart({ ...event, modelId: "vercel/auto" });
    telemetry.onObjectStepStart({
      ...event,
      promptMessages: [{ role: "user", content: "private-prompt" }],
    });
    telemetry.onObjectStepEnd({
      ...event,
      objectText: '{"answer":"private-answer"}',
      msToFirstChunk: 150,
      providerMetadata: {
        gateway: {
          cost: "0",
          marketCost: "0.01",
          routing: {
            canonicalSlug: "google/only",
            clientSessionId: "private-session",
          },
        },
      },
    });
    telemetry.onEnd(event);
    const rows = await backgroundLogger.drain();
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      metadata: { model: "google/only", requested_model: "vercel/auto" },
      metrics: { estimated_cost: 0, time_to_first_token: 0.15 },
    });
    for (const row of rows) {
      expect(row).not.toHaveProperty("input");
      expect(row).not.toHaveProperty("output");
    }
    expect(JSON.stringify(rows)).not.toMatch(/private-(session|prompt|answer)/);
  });

  it("shares one parent and one priced child with a wrapped namespace", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const event = {
      callId: "combined",
      operationId: "ai.generateText",
      provider: "gateway",
      modelId: "vercel/auto",
    };
    const model = {
      modelId: event.modelId,
      provider: event.provider,
      async doGenerate() {
        return {
          text: "blue",
          usage: { inputTokens: 3, outputTokens: 1 },
          providerMetadata: {
            gateway: {
              cost: "0.1",
              router: { slug: "auto" },
              routing: { canonicalSlug: "google/served" },
            },
          },
        };
      },
    };
    const sdk = wrapAISDK({
      registerTelemetry: () => {},
      async generateText(params: { model: typeof model }) {
        telemetry.onStart(event);
        telemetry.onLanguageModelCallStart(event);
        const result = await telemetry.executeLanguageModelCall({
          ...event,
          execute: () => params.model.doGenerate(),
        });
        telemetry.onLanguageModelCallEnd({ ...event, ...result });
        telemetry.onEnd({ ...event, ...result });
        return result;
      },
    });
    const result = await sdk.generateText({ model });
    expect(result.providerMetadata.gateway.cost).toBe("0.1");
    const rows = (await backgroundLogger.drain()) as Record<string, any>[];
    expect(rows).toHaveLength(2);
    expect(rows[0].span_attributes.name).toBe("generateText");
    expect(rows[0].metrics?.estimated_cost).toBeUndefined();
    expect(rows[1]).toMatchObject({
      span_parents: [rows[0].span_id],
      metadata: { model: "google/served", requested_model: "vercel/auto" },
      metrics: { estimated_cost: 0.1 },
    });
  });

  it("attributes gateway embedding spans to the model provider", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const event = {
      callId: "gateway-embedding",
      provider: "gateway",
      modelId: "openai/text-embedding-3-small",
    };
    telemetry.onStart({ ...event, operationId: "ai.embed", value: "hello" });
    telemetry.onEmbedStart({
      ...event,
      embedCallId: "gateway-embedding-child",
      values: ["hello"],
    });
    telemetry.onEmbedEnd({
      ...event,
      embedCallId: "gateway-embedding-child",
      embeddings: [[0.1, 0.2]],
    });
    telemetry.onEnd({
      ...event,
      operationId: "ai.embed",
      embedding: [0.1, 0.2],
    });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    expect(spans).toHaveLength(2);
    for (const name of ["embed", "doEmbed"]) {
      expect(
        spans.find((span) => span.span_attributes?.name === name),
      ).toMatchObject({
        metadata: { provider: "openai", model: "text-embedding-3-small" },
      });
    }
  });

  it("logs a generateText operation and model call", async () => {
    const telemetry = braintrustAISDKTelemetry();

    telemetry.onStart?.({
      callId: "call-1",
      instructions: "Be terse.",
      operationId: "ai.generateText",
      provider: "openai",
      modelId: "gpt-4.1-mini",
      messages: [{ role: "user", content: "Reply with OK." }],
      temperature: 0,
    });
    telemetry.onLanguageModelCallStart?.({
      callId: "call-1",
      instructions: "Be terse.",
      provider: "openai",
      modelId: "gpt-4.1-mini",
      messages: [{ role: "user", content: "Reply with OK." }],
    });
    telemetry.onLanguageModelCallEnd?.({
      callId: "call-1",
      provider: "openai",
      modelId: "gpt-4.1-mini",
      text: "OK",
      usage: {
        inputTokens: 6,
        outputTokens: 1,
        totalTokens: 7,
      },
    });
    telemetry.onEnd?.({
      callId: "call-1",
      operationId: "ai.generateText",
      text: "OK",
      usage: {
        inputTokens: 6,
        outputTokens: 1,
        totalTokens: 7,
      },
    });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const operation = spans.find(
      (span) => span.span_attributes?.name === "generateText",
    );
    const modelCall = spans.find(
      (span) => span.span_attributes?.name === "doGenerate",
    );

    expect(operation).toMatchObject({
      span_attributes: {
        type: "function",
        name: "generateText",
      },
      input: {
        instructions: "Be terse.",
        messages: [{ role: "user", content: "Reply with OK." }],
      },
      metadata: {
        provider: "openai",
        model: "gpt-4.1-mini",
      },
    });
    expect(operation?.output).toMatchObject({ text: "OK" });

    expect(modelCall).toMatchObject({
      span_attributes: {
        type: "llm",
        name: "doGenerate",
      },
      metrics: {
        prompt_tokens: 6,
        completion_tokens: 1,
        tokens: 7,
      },
      metadata: {
        provider: "openai",
        model: "gpt-4.1-mini",
      },
    });
    expect(modelCall?.input).toMatchObject({
      instructions: "Be terse.",
      messages: [{ role: "user", content: "Reply with OK." }],
    });
    expect(modelCall?.output).toMatchObject({ text: "OK" });
  });

  // AI SDK names array tools by index, so tool results report toolName "0".
  it.each([
    ["record", "runQuery"],
    ["array", "0"],
  ])(
    "logs toModelOutput results instead of raw tool outputs for %s tool sets",
    async (toolSet, toolName) => {
      const telemetry = braintrustAISDKTelemetry();
      const rawOutput = { rows: [{ email: "user@example.com" }] };
      const modelOutput = { type: "text", value: "Rows hidden from the model" };
      const toModelOutput = vi.fn(async () => modelOutput);
      const toolResult = {
        type: "tool-result",
        toolCallId: "tool-1",
        toolName,
        input: {},
        output: rawOutput,
      };

      telemetry.onStart?.({
        callId: "call-model-output",
        operationId: "ai.generateText",
        tools:
          toolSet === "array"
            ? [{ execute: async () => rawOutput, toModelOutput }]
            : { runQuery: { execute: async () => rawOutput, toModelOutput } },
      });
      telemetry.onToolExecutionStart?.({
        callId: "call-model-output",
        toolCall: { toolCallId: "tool-1", toolName, input: {} },
      });
      await telemetry.onToolExecutionEnd?.({
        callId: "call-model-output",
        toolCall: { toolCallId: "tool-1", toolName, input: {} },
        toolOutput: toolResult,
      });
      // tool-2 has no tool message, so its raw output must be dropped.
      const unmatchedResult = { ...toolResult, toolCallId: "tool-2" };
      telemetry.onEnd?.({
        callId: "call-model-output",
        operationId: "ai.generateText",
        content: [toolResult, unmatchedResult],
        response: {
          messages: [
            { role: "tool", content: [{ ...toolResult, output: modelOutput }] },
          ],
        },
      });

      const spans = (await backgroundLogger.drain()) as Array<
        Record<string, any>
      >;
      const toolSpan = spans.find(
        (span) => span.span_attributes?.name === toolName,
      );
      const operation = spans.find(
        (span) => span.span_attributes?.name === "generateText",
      );

      // The SDK already called toModelOutput; telemetry must not call it again.
      expect(toModelOutput).not.toHaveBeenCalled();
      expect(toolSpan?.output).toEqual(modelOutput);
      expect(operation?.output.content[0].output).toEqual(modelOutput);
      expect(operation?.output.content[1]).not.toHaveProperty("output");
      expect(JSON.stringify(spans)).not.toContain("user@example.com");
    },
  );

  it("parents live durable model calls to the root completed by a separate integration", async () => {
    vi.stubEnv("BRAINTRUST_API_KEY", "unit-test-key");
    const start = {
      callId: "durable-run",
      operationId: "ai.workflowAgent.stream",
      prompt: "Hello",
    };
    const run =
      await braintrustAISDKTelemetry().experimental_durable.captureContext(
        start,
      );
    expect(run).toBeDefined();
    const live = braintrustAISDKTelemetry();
    live.onLanguageModelCallStart({
      ...start,
      durableContext: { run, phase: "live" },
    });
    live.onLanguageModelCallEnd({
      ...start,
      content: [{ type: "text", text: "Hello" }],
    });
    const replay = braintrustAISDKTelemetry();
    replay.onStart({
      ...start,
      timestamp: 10000,
      durableContext: { run, phase: "replay" },
    });
    const toolCall = { toolCallId: "lookup-1", toolName: "lookup", input: {} };
    replay.onToolExecutionStart({ ...start, toolCall, timestamp: 12000 });
    replay.onToolExecutionEnd({
      ...start,
      toolCall,
      output: "done",
      timestamp: 14000,
    });
    replay.onEnd({ ...start, timestamp: 16000 });
    const spans = await backgroundLogger.drain();
    expect(spans).toHaveLength(3);
    expect(spans).toContainEqual(
      expect.objectContaining({
        span_parents: [run.rootSpanId],
        metrics: expect.objectContaining({ start: 12, end: 14 }),
      }),
    );
    expect(
      spans.find(
        (span) => "span_id" in span && span.span_id === run.rootSpanId,
      ),
    ).toMatchObject({ metrics: { start: 10, end: 16 } });
    expect(
      spans.find(
        (span) => "span_id" in span && span.span_id !== run.rootSpanId,
      ),
    ).toMatchObject({
      root_span_id: run.traceId,
      span_parents: [run.rootSpanId],
      metrics: { end: expect.any(Number) },
    });
  });

  it("uses a wrapper-owned WorkflowAgent span as the durable root", async () => {
    vi.stubEnv("BRAINTRUST_API_KEY", "unit-test-key");
    const start = {
      callId: "durable-wrapped-run",
      operationId: "ai.workflowAgent.stream",
      prompt: "Hello",
    };
    const wrapperSpan = startSpan({ name: "WorkflowAgent.stream" });
    registerWorkflowAgentWrapperSpan(wrapperSpan);
    try {
      await withCurrent(wrapperSpan, async () => {
        const telemetry = braintrustAISDKTelemetry();
        const run = await telemetry.experimental_durable.captureContext(start);
        expect(run).toMatchObject({ rootSpanId: wrapperSpan.spanId });
        telemetry.onLanguageModelCallStart({
          ...start,
          durableContext: { run, phase: "live" },
        });
        telemetry.onLanguageModelCallEnd({
          ...start,
          content: [{ type: "text", text: "Hello" }],
        });
        telemetry.onStart({
          ...start,
          timestamp: 10000,
          durableContext: { run, phase: "replay" },
        });
        telemetry.onEnd({ ...start, timestamp: 16000 });
      });
    } finally {
      unregisterWorkflowAgentWrapperSpan(wrapperSpan);
      wrapperSpan.end();
    }
    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    expect(spans).toHaveLength(2);
    expect(
      spans.find((span) => span.span_id !== wrapperSpan.spanId),
    ).toMatchObject({ span_parents: [wrapperSpan.spanId] });
  });

  it("stays a non-durable integration without a signing key", () => {
    const state = _internalGetGlobalState();
    const secret = vi
      .spyOn(state, "_internalGetTraceContextSigningSecret")
      .mockReturnValue(undefined);
    try {
      expect(braintrustAISDKTelemetry().experimental_durable).toBeUndefined();
    } finally {
      secret.mockRestore();
    }
    expect(braintrustAISDKTelemetry().experimental_durable).toBeDefined();
  });

  it("normalizes WorkflowAgent stream operation names", async () => {
    const telemetry = braintrustAISDKTelemetry();

    telemetry.onStart?.({
      callId: "workflow-agent",
      headers: { authorization: "secret" },
      maxOutputTokens: 32,
      operationId: "ai.workflowAgent.stream",
      provider: "openai",
      modelId: "gpt-4.1-mini",
      temperature: 0,
      messages: [{ role: "user", content: "Use the weather tool." }],
      toolChoice: "required",
      tools: {
        get_weather: {
          description: "Get weather for a location",
        },
      },
    });
    telemetry.onLanguageModelCallStart?.({
      callId: "workflow-agent-model-call",
      headers: { authorization: "secret" },
      maxOutputTokens: 32,
      provider: "openai",
      modelId: "gpt-4.1-mini",
      temperature: 0,
      prompt: [{ role: "user", content: "Use the weather tool." }],
      toolChoice: "required",
    });
    telemetry.onLanguageModelCallEnd?.({
      callId: "workflow-agent-model-call",
      provider: "openai",
      modelId: "gpt-4.1-mini",
      text: "It is sunny.",
      usage: {
        inputTokens: 8,
        outputTokens: 4,
        totalTokens: 12,
      },
    });
    telemetry.onToolExecutionStart?.({
      toolCall: {
        toolCallId: "tool-workflow",
        toolName: "get_weather",
        input: { location: "Vienna, Austria" },
      },
    });
    telemetry.onToolExecutionEnd?.({
      durationMs: 12,
      output: {
        condition: "sunny",
        location: "Vienna, Austria",
        temperatureC: 21,
      },
      success: true,
      toolCall: {
        toolCallId: "tool-workflow",
        toolName: "get_weather",
      },
    });
    telemetry.onEnd?.({
      callId: "workflow-agent",
      finishReason: "stop",
      messages: [{ role: "assistant", content: "It is sunny." }],
      operationId: "ai.workflowAgent.stream",
      steps: [],
      text: "It is sunny.",
      totalUsage: {
        inputTokens: 8,
        outputTokens: 4,
        totalTokens: 12,
      },
    });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const operation = spans.find(
      (span) => span.span_attributes?.name === "WorkflowAgent.stream",
    );
    const tool = spans.find(
      (span) => span.span_attributes?.name === "get_weather",
    );
    const model = spans.find(
      (span) => span.span_attributes?.name === "doGenerate",
    );

    expect(operation).toMatchObject({
      span_attributes: {
        type: "function",
        name: "WorkflowAgent.stream",
      },
      input: {
        messages: [{ role: "user", content: "Use the weather tool." }],
      },
      metadata: {
        provider: "openai",
        model: "gpt-4.1-mini",
        options: {
          maxOutputTokens: 32,
          temperature: 0,
          toolChoice: "required",
        },
        tools: {
          get_weather: {
            description: "Get weather for a location",
          },
        },
      },
      output: {
        text: "It is sunny.",
      },
    });
    expect(operation?.input).not.toHaveProperty("headers");
    expect(operation?.input).not.toHaveProperty("maxOutputTokens");
    expect(operation?.metadata?.options).not.toHaveProperty("headers");
    expect(model).toMatchObject({
      span_attributes: {
        type: "llm",
        name: "doGenerate",
      },
      input: {
        messages: [{ role: "user", content: "Use the weather tool." }],
      },
      metadata: {
        provider: "openai",
        model: "gpt-4.1-mini",
        options: {
          maxOutputTokens: 32,
          temperature: 0,
          toolChoice: "required",
        },
      },
      span_parents: [operation?.span_id],
    });
    expect(model?.input).not.toHaveProperty("headers");
    expect(model?.metadata?.options).not.toHaveProperty("headers");
    expect(tool).toMatchObject({
      span_attributes: {
        type: "tool",
        name: "get_weather",
      },
      input: { location: "Vienna, Austria" },
      output: {
        condition: "sunny",
        location: "Vienna, Austria",
        temperatureC: 21,
      },
      metrics: { duration_ms: 12 },
      span_parents: [operation?.span_id],
    });
  });

  it("backfills WorkflowAgent stream input from model call telemetry", async () => {
    const telemetry = braintrustAISDKTelemetry();

    telemetry.onStart?.({
      callId: "workflow-agent",
      operationId: "ai.workflowAgent.stream",
      provider: "openai",
      modelId: "gpt-4.1-mini",
    });
    telemetry.onLanguageModelCallStart?.({
      callId: "workflow-agent-model-call",
      headers: { authorization: "secret" },
      maxOutputTokens: 32,
      provider: "openai",
      modelId: "gpt-4.1-mini",
      messages: [{ role: "user", content: "What's the weather in Paris?" }],
      toolChoice: "required",
    });
    telemetry.onLanguageModelCallEnd?.({
      callId: "workflow-agent-model-call",
      provider: "openai",
      modelId: "gpt-4.1-mini",
      text: "It is sunny.",
      usage: {
        inputTokens: 8,
        outputTokens: 4,
        totalTokens: 12,
      },
    });
    telemetry.onEnd?.({
      callId: "workflow-agent",
      finishReason: "stop",
      operationId: "ai.workflowAgent.stream",
      text: "It is sunny.",
      totalUsage: {
        inputTokens: 8,
        outputTokens: 4,
        totalTokens: 12,
      },
    });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const operation = spans.find(
      (span) => span.span_attributes?.name === "WorkflowAgent.stream",
    );

    expect(operation).toMatchObject({
      input: {
        messages: [{ role: "user", content: "What's the weather in Paris?" }],
      },
      metadata: {
        provider: "openai",
        model: "gpt-4.1-mini",
        options: {
          maxOutputTokens: 32,
          toolChoice: "required",
        },
      },
    });
    expect(operation?.input).not.toHaveProperty("headers");
  });

  it("does not create telemetry child spans for wrapper-owned WorkflowAgent streams", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const wrapperSpan = startSpan({ name: "WorkflowAgent.stream" });
    registerWorkflowAgentWrapperSpan(wrapperSpan);

    try {
      withCurrent(wrapperSpan, () => {
        telemetry.onStart?.({
          callId: "workflow-agent",
          messages: [{ role: "user", content: "Use the weather tool." }],
          operationId: "ai.workflowAgent.stream",
        });
        telemetry.onLanguageModelCallStart?.({
          callId: "workflow-agent",
          prompt: [{ role: "user", content: "Use the weather tool." }],
        });
        telemetry.onLanguageModelCallEnd?.({
          callId: "workflow-agent",
          text: "Calling get_weather.",
        });
        telemetry.onToolExecutionStart?.({
          toolCall: {
            toolCallId: "tool-workflow",
            toolName: "get_weather",
            input: { location: "Vienna, Austria" },
          },
        });
        telemetry.onToolExecutionEnd?.({
          output: { condition: "sunny" },
          success: true,
          toolCall: {
            toolCallId: "tool-workflow",
            toolName: "get_weather",
          },
        });
        telemetry.onEnd?.({
          callId: "workflow-agent",
          operationId: "ai.workflowAgent.stream",
          text: "It is sunny.",
        });
      });
    } finally {
      unregisterWorkflowAgentWrapperSpan(wrapperSpan);
      wrapperSpan.end();
    }

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;

    expect(
      spans.filter((span) => span.span_attributes?.name === "doGenerate"),
    ).toHaveLength(0);
    expect(
      spans.filter((span) => span.span_attributes?.name === "get_weather"),
    ).toHaveLength(0);
  });

  it("keeps concurrent WorkflowAgent streams with shared callIds separate", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const callId = "workflow-agent";
    const runA = "workflow-agent:run-a";
    const runB = "workflow-agent:run-b";

    telemetry.onStart?.({
      [AI_SDK_V7_OPERATION_KEY]: runA,
      callId,
      messages: [{ role: "user", content: "First workflow run" }],
      operationId: "ai.workflowAgent.stream",
    });
    telemetry.onStart?.({
      [AI_SDK_V7_OPERATION_KEY]: runB,
      callId,
      messages: [{ role: "user", content: "Second workflow run" }],
      operationId: "ai.workflowAgent.stream",
    });

    telemetry.onLanguageModelCallStart?.({
      [AI_SDK_V7_OPERATION_KEY]: runA,
      callId,
      prompt: [{ role: "user", content: "First workflow run" }],
    });
    telemetry.onLanguageModelCallEnd?.({
      [AI_SDK_V7_OPERATION_KEY]: runA,
      callId,
      text: "First answer",
    });
    telemetry.onLanguageModelCallStart?.({
      [AI_SDK_V7_OPERATION_KEY]: runB,
      callId,
      prompt: [{ role: "user", content: "Second workflow run" }],
    });
    telemetry.onLanguageModelCallEnd?.({
      [AI_SDK_V7_OPERATION_KEY]: runB,
      callId,
      text: "Calling get_weather.",
    });

    telemetry.onToolExecutionStart?.({
      [AI_SDK_V7_OPERATION_KEY]: runB,
      toolCall: {
        toolCallId: "tool-run-b",
        toolName: "get_weather",
        input: { location: "Vienna, Austria" },
      },
    });
    telemetry.onToolExecutionEnd?.({
      [AI_SDK_V7_OPERATION_KEY]: runB,
      output: { condition: "sunny" },
      success: true,
      toolCall: {
        toolCallId: "tool-run-b",
        toolName: "get_weather",
      },
    });

    telemetry.onEnd?.({
      [AI_SDK_V7_OPERATION_KEY]: runA,
      callId,
      messages: [{ role: "assistant", content: "First answer" }],
      operationId: "ai.workflowAgent.stream",
      text: "First answer",
    });
    telemetry.onEnd?.({
      [AI_SDK_V7_OPERATION_KEY]: runB,
      callId,
      messages: [{ role: "assistant", content: "Second answer" }],
      operationId: "ai.workflowAgent.stream",
      text: "Second answer",
    });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const workflowSpans = spans.filter(
      (span) => span.span_attributes?.name === "WorkflowAgent.stream",
    );
    const firstWorkflow = workflowSpans.find((span) =>
      JSON.stringify(span.input).includes("First workflow run"),
    );
    const secondWorkflow = workflowSpans.find((span) =>
      JSON.stringify(span.input).includes("Second workflow run"),
    );
    const firstModel = spans.find(
      (span) =>
        span.span_attributes?.name === "doGenerate" &&
        JSON.stringify(span.input).includes("First workflow run"),
    );
    const secondModel = spans.find(
      (span) =>
        span.span_attributes?.name === "doGenerate" &&
        JSON.stringify(span.input).includes("Second workflow run"),
    );
    const tool = spans.find(
      (span) => span.span_attributes?.name === "get_weather",
    );

    expect(workflowSpans).toHaveLength(2);
    expect(firstWorkflow?.output).toMatchObject({ text: "First answer" });
    expect(secondWorkflow?.output).toMatchObject({ text: "Second answer" });
    expect(firstModel?.span_parents).toEqual([firstWorkflow?.span_id]);
    expect(secondModel?.span_parents).toEqual([secondWorkflow?.span_id]);
    expect(tool).toMatchObject({
      input: { location: "Vienna, Austria" },
      output: { condition: "sunny" },
      span_parents: [secondWorkflow?.span_id],
    });
  });

  it("keeps concurrent direct WorkflowAgent telemetry separated without dispatcher keys", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const callId = "workflow-agent";
    // Both runs start before either continues; the second then finishes
    // first. Direct telemetry routes by recency, so the order must not depend
    // on timer scheduling.
    let releaseFirst!: () => void;
    const firstMayContinue = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const runWorkflow = async (
      label: "First" | "Second",
      mayContinue: Promise<void>,
    ) => {
      telemetry.onStart?.({
        callId,
        messages: [{ role: "user", content: `${label} workflow run` }],
        operationId: "ai.workflowAgent.stream",
      });

      await mayContinue;

      telemetry.onLanguageModelCallStart?.({
        callId,
        prompt: [{ role: "user", content: `${label} workflow run` }],
      });
      telemetry.onLanguageModelCallEnd?.({
        callId,
        text: `${label} model answer`,
      });
      telemetry.onToolExecutionStart?.({
        toolCall: {
          toolCallId: `tool-${label}`,
          toolName: "get_weather",
          input: { location: label },
        },
      });
      telemetry.onToolExecutionEnd?.({
        output: { condition: label },
        success: true,
        toolCall: {
          toolCallId: `tool-${label}`,
          toolName: "get_weather",
        },
      });
      telemetry.onEnd?.({
        callId,
        messages: [{ role: "assistant", content: `${label} answer` }],
        operationId: "ai.workflowAgent.stream",
        text: `${label} answer`,
      });
    };

    await Promise.all([
      runWorkflow("First", firstMayContinue),
      runWorkflow("Second", Promise.resolve()).then(releaseFirst),
    ]);

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const workflowSpans = spans.filter(
      (span) => span.span_attributes?.name === "WorkflowAgent.stream",
    );
    const firstWorkflow = workflowSpans.find((span) =>
      JSON.stringify(span.input).includes("First workflow run"),
    );
    const secondWorkflow = workflowSpans.find((span) =>
      JSON.stringify(span.input).includes("Second workflow run"),
    );
    const firstModel = spans.find(
      (span) =>
        span.span_attributes?.name === "doGenerate" &&
        JSON.stringify(span.input).includes("First workflow run"),
    );
    const secondModel = spans.find(
      (span) =>
        span.span_attributes?.name === "doGenerate" &&
        JSON.stringify(span.input).includes("Second workflow run"),
    );
    const firstTool = spans.find(
      (span) =>
        span.span_attributes?.name === "get_weather" &&
        span.input?.location === "First",
    );
    const secondTool = spans.find(
      (span) =>
        span.span_attributes?.name === "get_weather" &&
        span.input?.location === "Second",
    );

    expect(workflowSpans).toHaveLength(2);
    expect(firstWorkflow?.output).toMatchObject({ text: "First answer" });
    expect(secondWorkflow?.output).toMatchObject({ text: "Second answer" });
    expect(firstModel?.span_parents).toEqual([firstWorkflow?.span_id]);
    expect(secondModel?.span_parents).toEqual([secondWorkflow?.span_id]);
    expect(firstTool).toMatchObject({
      output: { condition: "First" },
      span_parents: [firstWorkflow?.span_id],
    });
    expect(secondTool).toMatchObject({
      output: { condition: "Second" },
      span_parents: [secondWorkflow?.span_id],
    });
  });

  it("honors recordInputs and recordOutputs", async () => {
    const telemetry = braintrustAISDKTelemetry();

    telemetry.onStart?.({
      callId: "call-2",
      operationId: "ai.generateText",
      recordInputs: false,
      messages: [{ role: "user", content: "hidden" }],
    });
    telemetry.onEnd?.({
      callId: "call-2",
      operationId: "ai.generateText",
      recordOutputs: false,
      text: "hidden",
    });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const operation = spans.find(
      (span) => span.span_attributes?.name === "generateText",
    );

    expect(operation).toBeDefined();
    expect(operation).not.toHaveProperty("input");
    expect(operation).not.toHaveProperty("output");
  });

  it("ends open child spans when an operation errors", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const callId = "call-error";
    const error = new Error("provider exploded");

    telemetry.onStart?.({
      callId,
      operationId: "ai.streamText",
    });
    telemetry.onLanguageModelCallStart?.({
      callId,
      provider: "openai",
      modelId: "gpt-4.1-mini",
      prompt: [{ role: "user", content: "Reply with OK." }],
    });
    telemetry.onObjectStepStart?.({
      callId,
      provider: "openai",
      modelId: "gpt-4.1-mini",
      promptMessages: [{ role: "user", content: "Return an object." }],
    });
    telemetry.onEmbedStart?.({
      callId,
      embedCallId: "embed-error",
      operationId: "ai.embed",
      provider: "openai",
      modelId: "text-embedding-3-small",
      values: ["hello"],
    });
    telemetry.onRerankStart?.({
      callId,
      provider: "cohere",
      modelId: "rerank-v3.5",
      documents: ["alpha", "beta"],
      query: "alpha",
      topN: 1,
    });
    telemetry.onToolExecutionStart?.({
      callId,
      toolCall: {
        toolCallId: "tool-error",
        toolName: "lookupWeather",
        input: { city: "Vienna" },
      },
    });

    telemetry.onError?.({ callId, error });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const errorSpans = spans.filter((span) =>
      String(span.error).includes("provider exploded"),
    );

    expect(errorSpans).toHaveLength(6);
    expect(errorSpans.map((span) => span.span_attributes?.name)).toEqual(
      expect.arrayContaining([
        "streamText",
        "doStream",
        "doGenerate",
        "doEmbed",
        "doRerank",
        "lookupWeather",
      ]),
    );

    telemetry.onLanguageModelCallEnd?.({ callId, text: "late" });
    telemetry.onObjectStepEnd?.({ callId, objectText: "{}" });
    telemetry.onEmbedEnd?.({
      callId,
      embedCallId: "embed-error",
      operationId: "ai.embed",
      embeddings: [[0.1]],
    });
    telemetry.onRerankEnd?.({
      callId,
      ranking: [{ index: 0, relevanceScore: 1 }],
    });
    telemetry.onToolExecutionEnd?.({
      callId,
      toolCall: { toolCallId: "tool-error", toolName: "lookupWeather" },
      toolOutput: { type: "tool-result", output: "late" },
    });
    telemetry.onEnd?.({
      callId,
      operationId: "ai.streamText",
      text: "late",
    });

    expect(await backgroundLogger.drain()).toHaveLength(0);
  });

  it("ends open child spans when an operation aborts", async () => {
    const telemetry = braintrustAISDKTelemetry();
    const callId = "call-abort";
    const reason = new Error("user aborted stream");

    telemetry.onStart?.({
      callId,
      operationId: "ai.streamText",
    });
    telemetry.onLanguageModelCallStart?.({
      callId,
      prompt: [{ role: "user", content: "Reply slowly." }],
    });
    telemetry.onToolExecutionStart?.({
      callId,
      toolCall: {
        toolCallId: "tool-abort",
        toolName: "lookupWeather",
        input: { city: "Vienna" },
      },
    });

    telemetry.onAbort?.({ callId, reason });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const errorSpans = spans.filter((span) =>
      String(span.error).includes("user aborted stream"),
    );

    expect(errorSpans).toHaveLength(3);
    expect(errorSpans.map((span) => span.span_attributes?.name)).toEqual(
      expect.arrayContaining(["streamText", "doStream", "lookupWeather"]),
    );

    telemetry.onLanguageModelCallEnd?.({ callId, text: "late" });
    telemetry.onToolExecutionEnd?.({
      callId,
      toolCall: { toolCallId: "tool-abort", toolName: "lookupWeather" },
      toolOutput: { type: "tool-result", output: "late" },
    });
    telemetry.onEnd?.({
      callId,
      operationId: "ai.streamText",
      text: "late",
    });

    expect(await backgroundLogger.drain()).toHaveLength(0);
  });

  it("ends superseded retry child spans before successful finish", async () => {
    const telemetry = braintrustAISDKTelemetry();

    telemetry.onStart?.({
      callId: "stream-retry",
      operationId: "ai.streamText",
    });
    telemetry.onLanguageModelCallStart?.({
      callId: "stream-retry",
      messages: [{ role: "user", content: "first stream attempt" }],
    });
    telemetry.onLanguageModelCallStart?.({
      callId: "stream-retry",
      messages: [{ role: "user", content: "retry stream attempt" }],
    });
    telemetry.onLanguageModelCallEnd?.({
      callId: "stream-retry",
      text: "OK",
    });
    telemetry.onEnd?.({
      callId: "stream-retry",
      operationId: "ai.streamText",
      text: "OK",
    });

    telemetry.onStart?.({
      callId: "embed-retry",
      operationId: "ai.embed",
    });
    telemetry.onEmbedStart?.({
      callId: "embed-retry",
      embedCallId: "embed-attempt-1",
      operationId: "ai.embed.doEmbed",
      values: ["first embed attempt"],
    });
    telemetry.onEmbedStart?.({
      callId: "embed-retry",
      embedCallId: "embed-attempt-2",
      operationId: "ai.embed.doEmbed",
      values: ["retry embed attempt"],
    });
    telemetry.onEmbedEnd?.({
      callId: "embed-retry",
      embedCallId: "embed-attempt-2",
      operationId: "ai.embed.doEmbed",
      embeddings: [[0.1]],
    });
    telemetry.onEnd?.({
      callId: "embed-retry",
      operationId: "ai.embed",
      embedding: [0.1],
    });

    telemetry.onStart?.({
      callId: "rerank-retry",
      operationId: "ai.rerank",
    });
    telemetry.onRerankStart?.({
      callId: "rerank-retry",
      documents: ["first rerank attempt"],
      query: "first",
    });
    telemetry.onRerankStart?.({
      callId: "rerank-retry",
      documents: ["retry rerank attempt"],
      query: "retry",
    });
    telemetry.onRerankEnd?.({
      callId: "rerank-retry",
      ranking: [{ index: 0, relevanceScore: 1 }],
    });
    telemetry.onEnd?.({
      callId: "rerank-retry",
      operationId: "ai.rerank",
      ranking: [{ originalIndex: 0, score: 1 }],
    });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const streamSpans = spans.filter(
      (span) => span.span_attributes?.name === "doStream",
    );
    const embedSpans = spans.filter(
      (span) => span.span_attributes?.name === "doEmbed",
    );
    const rerankSpans = spans.filter(
      (span) => span.span_attributes?.name === "doRerank",
    );

    expect(streamSpans).toHaveLength(2);
    expect(
      streamSpans.find((span) =>
        JSON.stringify(span.input).includes("first stream attempt"),
      ),
    ).not.toHaveProperty("output");
    expect(
      streamSpans.find((span) =>
        JSON.stringify(span.input).includes("retry stream attempt"),
      )?.output,
    ).toMatchObject({ text: "OK" });

    expect(embedSpans).toHaveLength(2);
    expect(
      embedSpans.find((span) =>
        JSON.stringify(span.input).includes("first embed attempt"),
      ),
    ).not.toHaveProperty("output");
    expect(
      embedSpans.find((span) =>
        JSON.stringify(span.input).includes("retry embed attempt"),
      ),
    ).toHaveProperty("output");

    expect(rerankSpans).toHaveLength(2);
    expect(
      rerankSpans.find((span) =>
        JSON.stringify(span.input).includes("first rerank attempt"),
      ),
    ).not.toHaveProperty("output");
    expect(
      rerankSpans.find((span) =>
        JSON.stringify(span.input).includes("retry rerank attempt"),
      ),
    ).toHaveProperty("output");
  });

  it("runs tool execution under the tool span", async () => {
    const telemetry = braintrustAISDKTelemetry();

    telemetry.onStart?.({
      callId: "call-3",
      operationId: "ai.generateText",
    });
    telemetry.onToolExecutionStart?.({
      callId: "call-3",
      toolCall: {
        toolCallId: "tool-1",
        toolName: "lookupWeather",
        input: { city: "Vienna" },
      },
    });

    let activeToolSpanId: string | undefined;
    await telemetry.executeTool?.({
      callId: "call-3",
      toolCallId: "tool-1",
      execute: async () => {
        activeToolSpanId = currentSpan().spanId;
        return { temperature: 21 };
      },
    });

    telemetry.onToolExecutionEnd?.({
      callId: "call-3",
      durationMs: 12,
      toolCall: {
        toolCallId: "tool-1",
        toolName: "lookupWeather",
      },
      toolOutput: {
        type: "tool-result",
        output: { temperature: 21 },
      },
    });
    telemetry.onEnd?.({
      callId: "call-3",
      operationId: "ai.generateText",
      text: "It is 21 C.",
    });

    const spans = (await backgroundLogger.drain()) as Array<
      Record<string, any>
    >;
    const toolSpan = spans.find(
      (span) => span.span_attributes?.name === "lookupWeather",
    );

    expect(activeToolSpanId).toBe(toolSpan?.span_id);
    expect(toolSpan).toMatchObject({
      span_attributes: {
        type: "tool",
        name: "lookupWeather",
      },
      input: { city: "Vienna" },
      output: { temperature: 21 },
      metrics: { duration_ms: 12 },
    });
  });
});
