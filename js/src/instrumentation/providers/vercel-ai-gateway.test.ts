import { EventEmitter } from "node:events";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vite-plus/test";
import { initLogger, type TestBackgroundLogger } from "../../logger/core";
import { _exportsForTestingOnly } from "../../logger/testing";
import { extractTokenMetrics } from "./ai-sdk-metrics";
import {
  aggregateAnthropicStreamChunks,
  registerAnthropicInstrumentation,
} from "./anthropic-instrumentation";
import { anthropicChannels } from "./anthropic-interceptors";
import {
  aggregateChatCompletionChunks,
  aggregateResponseStreamEvents,
  registerOpenAIInstrumentation,
} from "./openai-instrumentation";
import { openAIChannels } from "./openai-interceptors";
import {
  vercelAutoRoutingMetadata,
  vercelGatewayCost,
} from "./vercel-ai-gateway";

const model = "vercel/auto";
const gateway = {
  router: {
    slug: "auto",
    tier: "light",
    decision: { outcome: "rated" },
    candidates: [{ model: "first-candidate" }],
  },
  routing: {
    clientSessionId: "private-session",
    originalModelId: "google/gemini-helium",
    canonicalSlug: "google/gemini-helium",
    resolvedProvider: "failed-provider",
    finalProvider: "vertex",
    modelAttempts: [
      {
        role: "decision",
        canonicalSlug: "vercel/decision",
        success: true,
        cost: "0.0000379",
      },
      { canonicalSlug: "first-candidate", success: false },
      {
        canonicalSlug: "google/gemini-helium",
        success: true,
        cost: "0.0003015",
      },
    ],
  },
  cost: "0.0003394",
  marketCost: "0.0004",
};
const expected = {
  requested_model: model,
  provider: "vercel_ai_gateway",
  model: "google/gemini-helium",
  gateway: {
    router: "auto",
    final_provider: "vertex",
    tier: "light",
    outcome: "rated",
    decision_cost_usd: 0.0000379,
  },
};

describe("Vercel auto routing", () => {
  it("uses the serving attempt when the slug is missing and a rule rewrites the request", () => {
    const { canonicalSlug: _slug, ...routing } = gateway.routing;
    expect(
      vercelAutoRoutingMetadata({ ...gateway, routing }, "team/model"),
    ).toEqual({
      ...expected,
      requested_model: "team/model",
    });
  });

  it("never infers the target or price from a decision or a candidate", () => {
    const value = {
      router: { slug: "auto", decision: { outcome: "timeout" } },
      routing: {
        modelAttempts: [
          { role: "decision", success: true, canonicalSlug: "vercel/decision" },
        ],
      },
    };
    expect(vercelAutoRoutingMetadata(value, model)).toEqual({
      requested_model: model,
      model,
      provider: "vercel_ai_gateway",
      gateway: { router: "auto", outcome: "timeout" },
    });
    expect(
      extractTokenMetrics({ providerMetadata: { gateway: value } }),
    ).toEqual({});
  });

  it("supports a single eligible target without a decision", () => {
    const routing = {
      canonicalSlug: "provider/only",
      finalProvider: "upstream",
    };
    expect(vercelAutoRoutingMetadata({ routing }, model)).toEqual({
      requested_model: model,
      model: "provider/only",
      provider: "vercel_ai_gateway",
      gateway: { router: "auto", final_provider: "upstream" },
    });
    expect(vercelAutoRoutingMetadata({ routing }, "auto")).toBeUndefined();
    expect(
      vercelAutoRoutingMetadata({ routing }, "provider/only"),
    ).toBeUndefined();
    expect(vercelAutoRoutingMetadata(undefined, model)).toBeUndefined();
  });

  it("keeps the request when several successful attempts have no final slug", () => {
    const routing = {
      modelAttempts: [
        { success: true, canonicalSlug: "provider/first" },
        { success: true, canonicalSlug: "provider/last" },
      ],
    };
    expect(vercelAutoRoutingMetadata({ routing }, model)).toMatchObject({
      requested_model: model,
      model,
    });
    expect(
      vercelAutoRoutingMetadata({ router: { slug: "other" }, routing }, model),
    ).toBeUndefined();
  });

  it.each([
    "",
    "  ",
    "0.5 USD",
    "0x10",
    "Infinity",
    Infinity,
    NaN,
    -1,
    "1e309",
  ])("discards invalid cost %s", (value) => {
    expect(vercelGatewayCost(value)).toBeUndefined();
    expect(vercelGatewayCost(value, "0.5")).toBe(0.5);
  });

  it("keeps a zero price without usage and rejects incomplete step totals", () => {
    const providerMetadata = { gateway: { cost: "0", marketCost: "2" } };
    expect(extractTokenMetrics({ providerMetadata })).toEqual({
      estimated_cost: 0,
    });
    const step = { providerMetadata: { gateway } };
    expect(extractTokenMetrics({ ...step, steps: [step, {}] })).toEqual({});
    expect(
      extractTokenMetrics({ steps: [{ providerMetadata }, step] }),
    ).toEqual({ estimated_cost: 0.0003394 });
  });
});

describe("Vercel Gateway compatibility APIs", () => {
  let logger: TestBackgroundLogger;

  beforeAll(async () => {
    await _exportsForTestingOnly.simulateLoginForTests();
    registerOpenAIInstrumentation();
    registerAnthropicInstrumentation();
  });

  beforeEach(() => {
    logger = _exportsForTestingOnly.useTestBackgroundLogger();
    initLogger({
      projectName: "vercel-ai-gateway.test.ts",
      projectId: "test-project-id",
    });
  });

  afterEach(() => {
    _exportsForTestingOnly.clearTestBackgroundLogger();
  });

  const provider_metadata = { gateway };
  const usage = { input_tokens: 41, output_tokens: 32, total_tokens: 73 };

  it("records the same metadata on Chat Completions, Responses and Messages", async () => {
    const chat = {
      choices: [{ index: 0, message: { content: "blue", provider_metadata } }],
      usage,
    };
    const response = { model, output: [], provider_metadata, usage };
    const message = {
      role: "assistant",
      content: [],
      provider_metadata,
      usage,
    };
    expect(
      await openAIChannels.chatCompletionsCreate.invoke(
        async () => chat,
        undefined,
        [{ model, messages: [] }],
        {},
      ),
    ).toBe(chat);
    expect(
      await openAIChannels.responsesCreate.invoke(
        async () => response,
        undefined,
        [{ model, input: "test" }],
        {},
      ),
    ).toBe(response);
    expect(
      await anthropicChannels.messagesCreate.invoke(
        async () => message,
        undefined,
        [{ model, messages: [] }],
        {},
      ),
    ).toBe(message);
    const rows = await logger.drain();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toMatchObject({
        metadata: expected,
        metrics: { estimated_cost: 0.0003394, tokens: 73 },
      });
      expect(JSON.stringify(row)).not.toContain("private-session");
    }
    expect(chat.choices[0].message.provider_metadata).toBe(provider_metadata);
    expect(response.provider_metadata).toBe(provider_metadata);
  });

  it("retains a terminal chat delta when usage arrives in a later chunk", () => {
    const result = aggregateChatCompletionChunks(
      [
        { choices: [{ index: 0, delta: { content: "blue" } }] },
        {
          choices: [
            { index: 0, finish_reason: "stop", delta: { provider_metadata } },
          ],
        },
        { choices: [], usage },
      ],
      undefined,
      undefined,
      model,
    );
    expect(result.metadata).toEqual(expected);
    expect(result.metrics).toMatchObject({
      estimated_cost: 0.0003394,
      tokens: 73,
    });
  });

  it.each(["response.completed", "response.incomplete", "response.failed"])(
    "extracts the Gateway from %s without copying provider metadata",
    (type) => {
      const result = aggregateResponseStreamEvents(
        [{ type, response: { model, provider_metadata, usage } }],
        undefined,
        undefined,
        model,
      );
      expect(result.metadata).toEqual(expected);
      expect(result.metrics).toMatchObject({
        estimated_cost: 0.0003394,
        tokens: 73,
      });
    },
  );

  it("reads the extension on an Anthropic message_delta event", () => {
    const result = aggregateAnthropicStreamChunks(
      [
        {
          type: "message_start",
          message: {
            role: "assistant",
            content: [],
            usage: { input_tokens: 41, output_tokens: 1 },
          },
        },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          provider_metadata,
          usage: { input_tokens: 41, output_tokens: 32 },
        },
      ],
      model,
    );
    expect(result.metadata).toEqual({ ...expected, stop_reason: "end_turn" });
    expect(result.metrics).toMatchObject({
      estimated_cost: 0.0003394,
      tokens: 73,
    });
  });

  it("attributes OpenAI stream helpers to the requested alias and the served model", async () => {
    const chat = new EventEmitter();
    openAIChannels.betaChatCompletionsStream.invoke(
      () => chat,
      undefined,
      [{ model, messages: [] }],
      {},
    );
    chat.emit("chunk", {
      choices: [{ index: 0, delta: { provider_metadata } }],
    });
    chat.emit("chunk", { choices: [], usage });
    const message = { content: "blue", provider_metadata };
    chat.emit("chatCompletion", { choices: [{ index: 0, message }] });
    chat.emit("end");
    const responses = new EventEmitter();
    openAIChannels.responsesStream.invoke(
      () => responses,
      undefined,
      [{ model, input: "test" }],
      {},
    );
    responses.emit("event", {
      type: "response.completed",
      response: { model, provider_metadata, usage },
    });
    responses.emit("end");
    const rows = await logger.drain();
    expect(rows).toHaveLength(2);
    expect(message.provider_metadata).toBe(provider_metadata);
    expect(rows[0]).toMatchObject({
      output: [{ message: { content: "blue" } }],
    });
    expect(JSON.stringify(rows)).not.toContain("private-session");
    for (const row of rows) {
      expect(row).toMatchObject({
        metadata: expected,
        metrics: { estimated_cost: 0.0003394, tokens: 73 },
      });
    }
  });
});
