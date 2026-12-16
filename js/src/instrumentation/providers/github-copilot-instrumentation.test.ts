import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { initLogger } from "../../logger/core";
import { _exportsForTestingOnly } from "../../logger/testing";
import { configureNode } from "../../node/config";
import type { GitHubCopilotSessionConfig } from "../../vendor-sdk-types/github-copilot";
import { wrapCopilotClient } from "../../wrappers/github-copilot";
import {
  registerGitHubCopilotInstrumentation,
  extractMetricsFromUsage,
} from "./github-copilot-instrumentation";

configureNode();

describe("session-end hooks", () => {
  it.each([false, true])(
    "preserves hook results (async: %s)",
    async (asyncHook) => {
      const result = {
        suppressOutput: true,
        cleanupActions: ["remove temporary files"],
        sessionSummary: "Completed the session",
      };
      const onSessionEnd = vi.fn(() =>
        asyncHook ? Promise.resolve(result) : result,
      );
      const config: GitHubCopilotSessionConfig = {
        onPermissionRequest: () => ({}),
        hooks: { onSessionEnd },
      };
      const unsubscribe = vi.fn();
      const client = wrapCopilotClient({
        createSession: async (_config: GitHubCopilotSessionConfig) => ({
          on: () => unsubscribe,
        }),
        resumeSession: vi.fn(),
      });
      await client.createSession(config);
      const input = { reason: "complete", cwd: "/tmp", timestamp: 0 };
      const invocation = { sessionId: "test-session" };
      expect(await config.hooks?.onSessionEnd?.(input, invocation)).toBe(
        result,
      );
      expect(onSessionEnd).toHaveBeenCalledWith(input, invocation);
      expect(unsubscribe).toHaveBeenCalledOnce();
    },
  );
});

describe("model call spans", () => {
  let backgroundLogger: ReturnType<
    typeof _exportsForTestingOnly.useTestBackgroundLogger
  >;

  beforeAll(async () => {
    await _exportsForTestingOnly.simulateLoginForTests();
  });

  beforeEach(() => {
    backgroundLogger = _exportsForTestingOnly.useTestBackgroundLogger();
    initLogger({
      projectName: "github-copilot-instrumentation.test.ts",
      projectId: "test-project-id",
    });
  });

  afterEach(() => {
    _exportsForTestingOnly.clearTestBackgroundLogger();
  });

  const usage = {
    type: "assistant.usage",
    data: { model: "gpt-4.1", inputTokens: 10, outputTokens: 2 },
  };
  const message = { type: "assistant.message", data: { content: "OK" } };

  it.each([
    ["usage before message", [usage, message]],
    ["message before usage", [message, usage]],
  ])("records the assistant message as output (%s)", async (_, events) => {
    let emit: (event: unknown) => void = () => {};
    const config: GitHubCopilotSessionConfig = {
      onPermissionRequest: () => ({}),
    };
    const client = wrapCopilotClient({
      createSession: async (_config: GitHubCopilotSessionConfig) => ({
        on: (handler: (event: unknown) => void) => {
          emit = handler;
          return () => {};
        },
      }),
      resumeSession: vi.fn(),
    });
    await client.createSession(config);
    for (const event of [
      { type: "user.message", data: { content: "Reply with exactly: OK" } },
      { type: "assistant.turn_start", data: {} },
      ...events,
    ]) {
      emit(event);
    }
    await new Promise((resolve) => setImmediate(resolve));

    // Turn and session cleanup can also end a pending model span.
    const spans = (await backgroundLogger.drain()) as any[];
    const llm = spans.filter(
      (span) => span.span_attributes?.name === "github.copilot.llm",
    );
    expect(llm).toHaveLength(1);
    expect(llm[0].output).toBe("OK");
    expect(llm[0].metrics.end).toBeDefined();
    expect(llm[0].metrics.tokens).toBe(12);

    await config.hooks?.onSessionEnd?.(
      { reason: "complete", cwd: "/tmp", timestamp: 0 },
      { sessionId: "test-session" },
    );
  });
});

describe("extractMetricsFromUsage", () => {
  it("maps input/output tokens to standard metric keys", () => {
    const result = extractMetricsFromUsage({
      model: "gpt-4.1",
      inputTokens: 100,
      outputTokens: 50,
    });

    expect(result.metrics.prompt_tokens).toBe(100);
    expect(result.metrics.completion_tokens).toBe(50);
    expect(result.metrics.tokens).toBe(150);
  });

  it("maps cache tokens via Anthropic-style helpers", () => {
    const result = extractMetricsFromUsage({
      model: "gpt-4.1",
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 20,
      cacheWriteTokens: 10,
    });

    expect(result.metrics.prompt_cached_tokens).toBe(20);
    expect(result.metrics.prompt_cache_creation_tokens).toBe(10);
    // finalizeAnthropicTokens includes cache tokens in prompt_tokens
    expect(result.metrics.prompt_tokens).toBe(130); // 100 + 20 + 10
    expect(result.metrics.tokens).toBe(180); // 130 + 50
  });

  it("maps reasoning tokens to both completion_reasoning_tokens and reasoning_tokens", () => {
    const result = extractMetricsFromUsage({
      model: "o4-mini",
      inputTokens: 50,
      outputTokens: 30,
      reasoningTokens: 15,
    });

    expect(result.metrics.completion_reasoning_tokens).toBe(15);
    expect(result.metrics.reasoning_tokens).toBe(15);
  });

  it("puts billing/perf fields in metadata, not metrics", () => {
    const result = extractMetricsFromUsage({
      model: "gpt-4.1",
      cost: 0.42,
      duration: 1234,
      ttftMs: 100,
      interTokenLatencyMs: 50,
      apiCallId: "chatcmpl-abc",
      providerCallId: "gh-req-id",
      interactionId: "capi-id",
      initiator: "sub-agent",
      reasoningEffort: "high",
    });

    expect(result.metadata["model"]).toBe("gpt-4.1");
    expect(result.metadata["github_copilot.cost"]).toBe(0.42);
    expect(result.metadata["github_copilot.duration_ms"]).toBe(1234);
    expect(result.metadata["github_copilot.time_to_first_token_ms"]).toBe(100);
    expect(result.metadata["github_copilot.intertoken_latency_ms"]).toBe(50);
    expect(result.metadata["github_copilot.api_call_id"]).toBe("chatcmpl-abc");
    expect(result.metadata["github_copilot.provider_call_id"]).toBe(
      "gh-req-id",
    );
    expect(result.metadata["github_copilot.interaction_id"]).toBe("capi-id");
    expect(result.metadata["github_copilot.initiator"]).toBe("sub-agent");
    expect(result.metadata["github_copilot.reasoning_effort"]).toBe("high");
  });

  it("includes copilotUsage and quotaSnapshots as raw metadata passthrough", () => {
    const copilotUsage = {
      tokenDetails: [
        { batchSize: 1, costPerBatch: 0.1, tokenCount: 10, tokenType: "input" },
      ],
      totalNanoAiu: 1000,
    };
    const quotaSnapshots = {
      "premium-requests": {
        entitlementRequests: 300,
        isUnlimitedEntitlement: false,
        overage: 0,
        usedRequests: 42,
        remainingPercentage: 0.86,
      },
    };

    const result = extractMetricsFromUsage({
      model: "gpt-4.1",
      copilotUsage,
      quotaSnapshots,
    });

    expect(result.metadata["github_copilot.copilot_usage"]).toBe(copilotUsage);
    expect(result.metadata["github_copilot.quota_snapshots"]).toBe(
      quotaSnapshots,
    );
  });

  it("omits undefined optional metadata fields", () => {
    const result = extractMetricsFromUsage({ model: "gpt-4.1" });

    expect(result.metadata["github_copilot.cost"]).toBeUndefined();
    expect(result.metadata["github_copilot.duration_ms"]).toBeUndefined();
    expect(result.metadata["github_copilot.copilot_usage"]).toBeUndefined();
  });

  it("handles missing token counts without throwing", () => {
    const result = extractMetricsFromUsage({ model: "gpt-4.1" });

    expect(result.metrics.prompt_tokens).toBe(0);
    expect(result.metrics.completion_tokens).toBeUndefined();
    expect(result.metrics.tokens).toBe(0);
  });
});

describe("registerGitHubCopilotInstrumentation", () => {
  it("registers without throwing", () => {
    expect(() => registerGitHubCopilotInstrumentation()).not.toThrow();
  });
});
