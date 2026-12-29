import { beforeAll, describe, expect, test } from "vite-plus/test";
import type { Json } from "../../helpers/normalize";
import type { CapturedLogEvent } from "../../helpers/mock-braintrust-server";
import { resolveFileSnapshotPath } from "../../helpers/file-snapshot";
import {
  withScenarioHarness,
  type ScenarioRunContext,
  effectiveScenarioTimeoutMs,
} from "../../helpers/scenario-harness";
import { matchSpanTreeSnapshot } from "../../helpers/span-tree";
import {
  findAllSpans,
  findChildSpans,
  findLatestSpan,
} from "../../helpers/trace-selectors";

import {
  MODEL_OUTPUT_TOOL_SECRET,
  MODEL_OUTPUT_TOOL_VALUE,
  ROOT_NAME,
  SCENARIO_NAME,
} from "./scenario.impl.mjs";

type AgentSpanName = "Agent" | "ToolLoopAgent";

type RunAISDKScenario = (harness: {
  runNodeScenarioDir: (options: {
    entry: string;
    nodeArgs: string[];
    runContext?: ScenarioRunContext;
    scenarioDir: string;
    timeoutMs: number;
  }) => Promise<unknown>;
  runScenarioDir: (options: {
    entry: string;
    runContext?: ScenarioRunContext;
    scenarioDir: string;
    timeoutMs: number;
  }) => Promise<unknown>;
}) => Promise<void>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function latestEvent<T>(events: T[]): T | undefined {
  return events.at(-1);
}

function collectToolCallNames(output: unknown): string[] {
  if (!isRecord(output)) {
    return [];
  }

  const steps = Array.isArray(output.steps) ? output.steps : [];
  const toolCalls = Array.isArray(output.toolCalls) ? output.toolCalls : [];
  const names = [
    ...toolCalls,
    ...steps.flatMap((step) => (isRecord(step) ? (step.toolCalls ?? []) : [])),
  ]
    .map((call) => (isRecord(call) ? (call.toolName ?? call.name) : undefined))
    .filter((name): name is string => typeof name === "string");

  return [...new Set([...names, ...collectToolPartNames(output, "tool-call")])];
}

function collectToolPartNames(output: unknown, partType: string): string[] {
  const names = new Set<string>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }

    if (!isRecord(value)) {
      return;
    }

    if (value.type === partType) {
      const name = value.toolName ?? value.name;
      if (typeof name === "string") {
        names.add(name);
      }
    }

    Object.values(value).forEach(visit);
  };

  visit(output);
  return [...names];
}

function collectToolResultNames(output: unknown): string[] {
  if (!isRecord(output)) {
    return [];
  }

  const steps = Array.isArray(output.steps) ? output.steps : [];
  const toolResults = Array.isArray(output.toolResults)
    ? output.toolResults
    : [];
  const names = [
    ...toolResults,
    ...steps.flatMap((step) =>
      isRecord(step)
        ? [
            ...(Array.isArray(step.toolResults) ? step.toolResults : []),
            ...(Array.isArray(step.content) ? step.content : []),
          ]
        : [],
    ),
  ]
    .map((result) =>
      isRecord(result) ? (result.toolName ?? result.name) : undefined,
    )
    .filter((name): name is string => typeof name === "string");

  return [
    ...new Set([...names, ...collectToolPartNames(output, "tool-result")]),
  ];
}

function collectMetricValues(
  events: CapturedLogEvent[],
  key: string,
): number[] {
  return events
    .map((event) => event.metrics?.[key])
    .filter((value): value is number => typeof value === "number");
}

function findModelChildren(
  capturedEvents: CapturedLogEvent[],
  parentId: string | undefined,
) {
  return capturedEvents.filter((event) => {
    const name = event.span.name ?? "";
    return (
      event.span.parentIds[0] === parentId &&
      (name === "doGenerate" || name === "doStream")
    );
  });
}

function findSpanDescendants(
  capturedEvents: CapturedLogEvent[],
  parentId: string | undefined,
) {
  if (!parentId) {
    return [];
  }

  const descendantIds = new Set([parentId]);
  for (const event of capturedEvents) {
    if (event.span.parentIds.some((id) => descendantIds.has(id))) {
      descendantIds.add(event.span.id);
    }
  }

  return capturedEvents.filter((event) =>
    event.span.parentIds.some((id) => descendantIds.has(id)),
  );
}

function findParentSpan(
  events: CapturedLogEvent[],
  name: string,
  parentId: string | undefined,
) {
  return findChildSpans(events, name, parentId)[0];
}

function findLatestModelSpan(
  events: CapturedLogEvent[],
  parentId: string | undefined,
  name: "doGenerate" | "doStream",
) {
  return latestEvent(findChildSpans(events, name, parentId));
}

function findGenerateTrace(events: CapturedLogEvent[]) {
  const operation = findLatestSpan(events, "ai-sdk-generate-operation");
  const parent = findParentSpan(events, "generateText", operation?.span.id);
  const child = findLatestModelSpan(events, parent?.span.id, "doGenerate");

  return { child, operation, parent };
}

function findGenerateImageTrace(events: CapturedLogEvent[]) {
  const operation = findLatestSpan(events, "ai-sdk-generate-image-operation");
  const parent = findParentSpan(events, "generateImage", operation?.span.id);

  return { operation, parent };
}

function findAttachmentReferences(value: unknown): Record<string, unknown>[] {
  if (typeof value !== "object" || value === null) {
    return [];
  }

  if (isRecord(value) && value.type === "braintrust_attachment") {
    return [value];
  }

  return Object.values(value).flatMap(findAttachmentReferences);
}

function findGenerateTextTraceForOperation(
  events: CapturedLogEvent[],
  operationSpanName: string,
) {
  const operation = findLatestSpan(events, operationSpanName);
  const parents = findChildSpans(events, "generateText", operation?.span.id);
  const parent = latestEvent(parents);
  const modelChildren = parents.flatMap((candidate) =>
    findChildSpans(events, "doGenerate", candidate.span.id),
  );

  return {
    latestChild: latestEvent(modelChildren),
    modelChildren,
    operation,
    parent,
    parents,
  };
}

function findOpenAICacheTrace(events: CapturedLogEvent[]) {
  return findGenerateTextTraceForOperation(
    events,
    "ai-sdk-openai-cache-operation",
  );
}

function findAnthropicCacheTrace(events: CapturedLogEvent[]) {
  return findGenerateTextTraceForOperation(
    events,
    "ai-sdk-anthropic-cache-operation",
  );
}

function findOutputObjectTrace(events: CapturedLogEvent[]) {
  return findGenerateTextTraceForOperation(
    events,
    "ai-sdk-output-object-operation",
  );
}

function findOutputObjectResponseFormatOperation(events: CapturedLogEvent[]) {
  return findLatestSpan(
    events,
    "ai-sdk-output-object-response-format-operation",
  );
}

function findDenyOutputOverrideTrace(events: CapturedLogEvent[]) {
  return findGenerateTextTraceForOperation(
    events,
    "ai-sdk-deny-output-override-operation",
  );
}

function findStreamTrace(events: CapturedLogEvent[]) {
  const operation = findLatestSpan(events, "ai-sdk-stream-operation");
  const parent = findParentSpan(events, "streamText", operation?.span.id);
  const child = findLatestModelSpan(events, parent?.span.id, "doStream");

  return { child, operation, parent };
}

function findStreamImageFileTrace(events: CapturedLogEvent[]) {
  const operation = findLatestSpan(
    events,
    "ai-sdk-stream-image-file-operation",
  );
  const parent = findParentSpan(events, "streamText", operation?.span.id);
  const child = findLatestModelSpan(events, parent?.span.id, "doStream");

  return { child, operation, parent };
}

function findFileParts(value: unknown, depth = 0): Record<string, unknown>[] {
  if (depth > 32 || typeof value !== "object" || value === null) {
    return [];
  }
  if (isRecord(value) && value.type === "file") {
    return [value];
  }
  return Object.values(value).flatMap((child) =>
    findFileParts(child, depth + 1),
  );
}

function findEmbedTrace(events: CapturedLogEvent[]) {
  const operation = findLatestSpan(events, "ai-sdk-embed-operation");
  const parent = findParentSpan(events, "embed", operation?.span.id);
  const child = findChildSpans(events, "doEmbed", parent?.span.id)[0];

  return { child, operation, parent };
}

function findEmbedManyTrace(events: CapturedLogEvent[]) {
  const operation = findLatestSpan(events, "ai-sdk-embed-many-operation");
  const parent = findParentSpan(events, "embedMany", operation?.span.id);
  const child = findChildSpans(events, "doEmbed", parent?.span.id)[0];

  return { child, operation, parent };
}

function findRerankTrace(events: CapturedLogEvent[]) {
  const operation = findLatestSpan(events, "ai-sdk-rerank-operation");
  const parent = findParentSpan(events, "rerank", operation?.span.id);

  return { operation, parent };
}

function findToolTrace(events: CapturedLogEvent[]) {
  const operation = findLatestSpan(events, "ai-sdk-tool-operation");
  const parent = findParentSpan(events, "generateText", operation?.span.id);
  const toolSpans = findChildSpans(events, "get_weather", parent?.span.id);
  const modelChildren = [
    ...findChildSpans(events, "doGenerate", parent?.span.id),
    ...findChildSpans(events, "doStream", parent?.span.id),
  ];

  return {
    modelChildren,
    operation,
    parent,
    toolSpans,
  };
}

function findGenerateObjectTrace(events: CapturedLogEvent[]) {
  const operation = findLatestSpan(events, "ai-sdk-generate-object-operation");
  const parent = findParentSpan(events, "generateObject", operation?.span.id);
  const child = findLatestModelSpan(events, parent?.span.id, "doGenerate");

  return { child, operation, parent };
}

function findStreamObjectTrace(events: CapturedLogEvent[]) {
  const operation = findLatestSpan(events, "ai-sdk-stream-object-operation");
  const parent = findParentSpan(events, "streamObject", operation?.span.id);
  const child = findLatestModelSpan(events, parent?.span.id, "doStream");

  return { child, operation, parent };
}

function findAgentGenerateTrace(
  events: CapturedLogEvent[],
  agentSpanName: AgentSpanName,
) {
  const operation = findLatestSpan(events, "ai-sdk-agent-generate-operation");
  const parent = findParentSpan(
    events,
    `${agentSpanName}.generate`,
    operation?.span.id,
  );
  const modelChildren = findSpanDescendants(events, parent?.span.id).filter(
    (event) =>
      event.span.name === "doGenerate" || event.span.name === "doStream",
  );

  return {
    latestChild: latestEvent(modelChildren),
    modelChildren,
    operation,
    parent,
  };
}

function findAgentStreamTrace(
  events: CapturedLogEvent[],
  agentSpanName: AgentSpanName,
) {
  const operation = findLatestSpan(events, "ai-sdk-agent-stream-operation");
  const parent = findParentSpan(
    events,
    `${agentSpanName}.stream`,
    operation?.span.id,
  );
  const modelChildren = findSpanDescendants(events, parent?.span.id).filter(
    (event) =>
      event.span.name === "doGenerate" || event.span.name === "doStream",
  );

  return {
    latestChild: latestEvent(modelChildren),
    modelChildren,
    operation,
    parent,
  };
}

function findAgentToolLoopTrace(
  events: CapturedLogEvent[],
  agentSpanName: AgentSpanName | undefined,
) {
  const operation = findLatestSpan(events, "ai-sdk-agent-tool-loop-operation");
  const parent =
    (agentSpanName
      ? findParentSpan(events, `${agentSpanName}.generate`, operation?.span.id)
      : undefined) ??
    findParentSpan(events, "generateText", operation?.span.id);
  const rootEvents = events.filter(
    (event) => event.span.rootId === operation?.span.rootId,
  );
  const modelChildren = rootEvents.filter((event) => {
    const name = event.span.name ?? "";
    return name === "doGenerate" || name === "doStream";
  });
  const toolSpans = rootEvents.filter((event) =>
    ["apply_discount", "get_store_price"].includes(event.span.name ?? ""),
  );

  return {
    modelChildren,
    operation,
    parent,
    toolSpans,
  };
}

function operationName(
  event: CapturedLogEvent | undefined,
): string | undefined {
  const metadata = event?.row.metadata;
  if (!isRecord(metadata)) {
    return undefined;
  }

  return typeof metadata.operation === "string"
    ? metadata.operation
    : undefined;
}

function hasPromptLikeInput(input: unknown): boolean {
  if (!isRecord(input)) {
    return false;
  }

  return input.prompt !== undefined || input.messages !== undefined;
}

function hasSemanticOutput(
  output: unknown,
  keys: string[],
  allowNonEmptyString = true,
): boolean {
  if (allowNonEmptyString && typeof output === "string") {
    return output.length > 0;
  }

  if (!isRecord(output)) {
    return false;
  }

  return keys.some((key) => key in output);
}

function toolNamesFromInput(input: unknown): string[] {
  if (!isRecord(input)) {
    return [];
  }

  const tools = input.tools;
  if (isRecord(tools)) {
    return Object.keys(tools);
  }

  if (!Array.isArray(tools)) {
    return [];
  }

  return tools
    .map((tool) => {
      if (!isRecord(tool)) {
        return undefined;
      }

      const maybeName = tool.name ?? tool.toolName;
      return typeof maybeName === "string" ? maybeName : undefined;
    })
    .filter((name): name is string => typeof name === "string");
}

function extractOutputRecord(
  event: CapturedLogEvent | undefined,
): Record<string, unknown> | undefined {
  return isRecord(event?.output) ? event.output : undefined;
}

function extractFinishReason(
  event: CapturedLogEvent | undefined,
): string | undefined {
  const output = extractOutputRecord(event);
  const outputFinishReason = output?.finishReason;
  if (typeof outputFinishReason === "string") {
    return outputFinishReason;
  }

  const metadata = event?.row.metadata;
  if (!isRecord(metadata)) {
    return undefined;
  }

  return typeof metadata.finish_reason === "string"
    ? metadata.finish_reason
    : undefined;
}

function normalizeAISDKContext(value: unknown): Json {
  const context = isRecord(value) ? value : {};
  return {
    ...Object.fromEntries(
      Object.entries(context).filter(([key]) => !key.startsWith("caller_")),
    ),
    caller_filename: "<caller>",
    caller_functionname: "<caller>",
    caller_lineno: 0,
  } satisfies Json;
}

function normalizeAISDKSnapshotValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeAISDKSnapshotValue(entry));
  }

  if (!isRecord(value)) {
    return value;
  }

  const normalized: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(value)) {
    if (key === "context") {
      normalized[key] = normalizeAISDKContext(entry);
      continue;
    }

    if (key === "aiSdkVersion") {
      normalized[key] = "<ai-sdk-version>";
      continue;
    }

    if (key === "callId" && typeof entry === "string") {
      normalized[key] = "<callId>";
      continue;
    }

    if (
      (key === "completionTokens" ||
        key === "completion_tokens" ||
        key === "inputTokens" ||
        key === "outputTokens" ||
        key === "prompt_tokens" ||
        key === "promptTokens" ||
        key === "reasoningTokens" ||
        key === "textTokens" ||
        key === "tokens" ||
        key === "totalTokens") &&
      typeof entry === "number"
    ) {
      normalized[key] = 0;
      continue;
    }

    if (
      (key === "estimated_cost" || key === "relevance_score") &&
      typeof entry === "number"
    ) {
      normalized[key] = 0;
      continue;
    }

    if ((key === "_output" || key === "text") && typeof entry === "string") {
      normalized[key] = "<llm-response>";
      continue;
    }

    if (
      key === "user-agent" &&
      typeof entry === "string" &&
      entry.startsWith("ai/")
    ) {
      normalized[key] = "ai/<version>";
      continue;
    }

    if (key === "performance" || key === "stepNumber") {
      continue;
    }

    if (
      key === "model" &&
      isRecord(entry) &&
      typeof entry.modelId === "string" &&
      typeof entry.provider === "string"
    ) {
      continue;
    }

    normalized[key] = normalizeAISDKSnapshotValue(entry);
  }

  return normalized;
}

function expectOperationParentedByRoot(
  operation: CapturedLogEvent | undefined,
  root: CapturedLogEvent | undefined,
) {
  expect(operation).toBeDefined();
  expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
}

function expectAISDKParentSpan(
  span: CapturedLogEvent | undefined,
  providerPrefix = "openai",
  spanType = "function",
) {
  expect(span).toBeDefined();
  expect(span?.span.type).toBe(spanType);
  expect(span?.row.metadata).toMatchObject({
    braintrust: {
      integration_name: "ai-sdk",
      sdk_language: "typescript",
    },
  });
  expect(
    String(
      (span?.row.metadata as { provider?: unknown } | undefined)?.provider ??
        "",
    ).startsWith(providerPrefix),
  ).toBe(true);
  expect(
    typeof (span?.row.metadata as { model?: unknown } | undefined)?.model,
  ).toBe("string");
}

function expectAISDKModelChildSpan(span: CapturedLogEvent | undefined) {
  expect(span).toBeDefined();
  expect(span?.span.type).toBe("llm");
  expect(["doGenerate", "doStream"]).toContain(span?.span.name);
}

function expectEmbeddingTokenMetrics(
  span: CapturedLogEvent | undefined,
  options: { required?: boolean } = {},
) {
  expect(span).toBeDefined();
  const metrics = span?.metrics as Record<string, unknown> | undefined;
  const totalTokens = metrics?.tokens;
  const promptTokens = metrics?.prompt_tokens;
  const required = options.required ?? true;

  const tokenMetric =
    typeof totalTokens === "number"
      ? totalTokens
      : typeof promptTokens === "number"
        ? promptTokens
        : undefined;

  if (tokenMetric === undefined && !required) {
    return;
  }

  expect(tokenMetric).toEqual(expect.any(Number));
  if (typeof tokenMetric === "number") {
    expect(tokenMetric).toBeGreaterThan(0);
  }
}

function expectMetricGreaterThanZero(
  span: CapturedLogEvent | undefined,
  key: string,
) {
  const metric = span?.metrics?.[key];

  expect(metric).toEqual(expect.any(Number));
  if (typeof metric === "number") {
    expect(metric).toBeGreaterThan(0);
  }
}

function expectAnyMetricGreaterThanZero(
  events: CapturedLogEvent[],
  key: string,
) {
  const metrics = collectMetricValues(events, key);

  expect(metrics).not.toHaveLength(0);
  expect(metrics.some((metric) => metric > 0)).toBe(true);
}

export function defineAISDKInstrumentationAssertions(options: {
  agentSpanName?: AgentSpanName;
  /** True when the scenario runs under the auto-instrumentation hook. */
  autoHook: boolean;
  codeModeModes: string[];
  name: string;
  runScenario: RunAISDKScenario;
  sdkMajorVersion: number;
  snapshotName: string;
  supportsAgentToolLoop: boolean;
  supportsOpenAICacheAssertions: boolean;
  supportsProviderCacheAssertions: boolean;
  supportsDenyOutputOverrideScenario: boolean;
  supportsEmbedMany: boolean;
  supportsEvaluate?: boolean;
  supportsEvaluateStringModel?: boolean;
  supportsGenerateObject: boolean;
  supportsGenerateImage: boolean;
  supportsOutputObjectScenario: boolean;
  supportsRerank: boolean;
  supportsStreamObject: boolean;
  supportsToolExecution: boolean;
  supportsWorkflowAgent?: boolean;
  supportsWorkflowAgentV2?: boolean;
  testFileUrl: string;
  timeoutMs: number;
}): void {
  const spanSnapshotPath = resolveFileSnapshotPath(
    options.testFileUrl,
    `${options.snapshotName}.span-tree.json`,
  );
  const testConfig = {
    timeout: options.timeoutMs,
  };

  describe(options.name, () => {
    let events: CapturedLogEvent[] = [];

    beforeAll(async () => {
      await withScenarioHarness(async (harness) => {
        await options.runScenario(harness);
        events = harness.events();
      });
    }, effectiveScenarioTimeoutMs(options.timeoutMs));

    test("captures the root trace for the scenario", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);

      expect(root).toBeDefined();
      expect(root?.row.metadata).toMatchObject({
        scenario: SCENARIO_NAME,
      });
      expect(
        typeof (root?.row.metadata as { aiSdkVersion?: unknown } | undefined)
          ?.aiSdkVersion,
      ).toBe("string");
    });

    if (options.sdkMajorVersion >= 6) {
      test(
        "attributes vercel/auto to the served model once",
        testConfig,
        () => {
          const operation = findLatestSpan(
            events,
            "ai-sdk-auto-routing-operation",
          );
          expectOperationParentedByRoot(
            operation,
            findLatestSpan(events, ROOT_NAME),
          );
          const parents = findChildSpans(
            events,
            "generateText",
            operation?.span.id,
          );
          expect(parents).toHaveLength(1);
          const children = findChildSpans(
            events,
            "doGenerate",
            parents[0].span.id,
          );
          expect(children).toHaveLength(1);
          expectAISDKModelChildSpan(children[0]);
          const recorded = operation?.row.metadata;
          if (!isRecord(recorded)) throw new Error("Missing Gateway response");
          expect(children[0].row.metadata).toMatchObject({
            requested_model: "vercel/auto",
            model: recorded.servedModel,
            provider: "vercel_ai_gateway",
            gateway: { router: "auto", final_provider: recorded.finalProvider },
          });
          expect(children[0].metrics?.estimated_cost).toBe(
            Number(recorded.gatewayCost),
          );
          expect(parents[0].metrics?.estimated_cost).toBeUndefined();
          for (const span of [parents[0], children[0]]) {
            expect(JSON.stringify(span.row)).not.toMatch(
              /clientSessionId|modelAttempts|continuationToken/,
            );
          }
        },
      );
    }

    test("captures trace for generateText()", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const trace = findGenerateTrace(events);

      expectOperationParentedByRoot(trace.operation, root);
      expectAISDKParentSpan(trace.parent);
      expect(trace.child).toBeDefined();
      expectAISDKModelChildSpan(trace.child);
      if (options.sdkMajorVersion >= 7) {
        expect(trace.child?.row.metadata).toMatchObject({
          served_service_tier: "default",
        });
      }
      expect(trace.child?.metrics).toMatchObject({
        completion_tokens: expect.any(Number),
        prompt_tokens: expect.any(Number),
      });
      expect(trace.parent?.metrics?.completion_tokens).toBeUndefined();
      expect(trace.parent?.metrics?.prompt_tokens).toBeUndefined();
      expect(trace.parent?.metrics?.tokens).toBeUndefined();
      expect(operationName(trace.operation)).toBe("generate");
      expect(hasPromptLikeInput(trace.parent?.input)).toBe(true);
      expect(
        hasSemanticOutput(trace.parent?.output, [
          "_output",
          "text",
          "steps",
          "toolCalls",
        ]),
      ).toBe(true);
    });

    if (
      options.sdkMajorVersion >= 7 ||
      (!options.autoHook && options.sdkMajorVersion >= 5)
    ) {
      test(
        "logs one model span for a wrapped model in generateText()",
        testConfig,
        () => {
          const operation = findLatestSpan(
            events,
            "ai-sdk-wrapped-model-generate-operation",
          );
          const parents = findChildSpans(
            events,
            "generateText",
            operation?.span.id,
          );
          expect(parents).toHaveLength(1);
          expect(
            findChildSpans(events, "doGenerate", operation?.span.id),
          ).toEqual([]);
          const children = findChildSpans(
            events,
            "doGenerate",
            parents[0]?.span.id,
          );
          expect(children).toHaveLength(1);
          expect(children[0]?.metrics).toMatchObject({
            completion_tokens: expect.any(Number),
            prompt_tokens: expect.any(Number),
          });
        },
      );
    }

    if (options.supportsGenerateImage) {
      test("captures trace for generateImage()", testConfig, () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const trace = findGenerateImageTrace(events);

        expectOperationParentedByRoot(trace.operation, root);
        expectAISDKParentSpan(trace.parent, "openai.image", "llm");
        expect(operationName(trace.operation)).toBe("generate-image");
        expect(trace.parent?.input).toMatchObject({
          prompt: "Generate an image of a Yoggie",
        });
        expect(trace.parent?.row.metadata).toMatchObject({
          model: "gpt-image-1-mini",
        });
        const attachments = findAttachmentReferences(trace.parent?.output);
        expect(attachments).toHaveLength(1);
        expect(attachments[0]).toMatchObject({
          type: "braintrust_attachment",
          filename: "generated_image_0.png",
          content_type: "image/png",
        });
        if (options.sdkMajorVersion >= 6) {
          expectMetricGreaterThanZero(trace.parent, "prompt_tokens");
          expectMetricGreaterThanZero(trace.parent, "completion_tokens");
          expectMetricGreaterThanZero(trace.parent, "tokens");
        } else {
          expect(trace.parent?.metrics?.prompt_tokens).toBeUndefined();
          expect(trace.parent?.metrics?.completion_tokens).toBeUndefined();
          expect(trace.parent?.metrics?.tokens).toBeUndefined();
        }
      });
    }

    if (options.supportsOpenAICacheAssertions) {
      test(
        "captures cache metrics for OpenAI generateText()",
        testConfig,
        () => {
          const root = findLatestSpan(events, ROOT_NAME);
          const trace = findOpenAICacheTrace(events);

          expectOperationParentedByRoot(trace.operation, root);
          expect(trace.parents.length).toBeGreaterThanOrEqual(2);
          trace.parents.forEach((parent) => expectAISDKParentSpan(parent));
          expect(trace.modelChildren.length).toBeGreaterThanOrEqual(2);
          trace.modelChildren.forEach(expectAISDKModelChildSpan);
          expectAnyMetricGreaterThanZero(
            trace.modelChildren,
            "prompt_cached_tokens",
          );
        },
      );
    }

    if (options.supportsProviderCacheAssertions) {
      test(
        "captures cache metrics for Anthropic generateText()",
        testConfig,
        () => {
          const root = findLatestSpan(events, ROOT_NAME);
          const trace = findAnthropicCacheTrace(events);

          expectOperationParentedByRoot(trace.operation, root);
          expect(trace.parents.length).toBeGreaterThanOrEqual(2);
          trace.parents.forEach((parent) =>
            expectAISDKParentSpan(parent, "anthropic"),
          );
          expect(trace.modelChildren.length).toBeGreaterThanOrEqual(2);
          trace.modelChildren.forEach(expectAISDKModelChildSpan);
          expectAnyMetricGreaterThanZero(
            trace.modelChildren,
            "prompt_cached_tokens",
          );
          expect(
            collectMetricValues(
              trace.modelChildren,
              "prompt_cache_creation_tokens",
            ),
          ).not.toHaveLength(0);
        },
      );
    }

    if (options.sdkMajorVersion >= 5) {
      test(
        "logs inline file bytes as attachments for streamText()",
        testConfig,
        () => {
          const root = findLatestSpan(events, ROOT_NAME);
          const trace = findStreamImageFileTrace(events);

          expectOperationParentedByRoot(trace.operation, root);
          expectAISDKParentSpan(trace.parent);
          expectAISDKModelChildSpan(trace.child);
          expect(operationName(trace.operation)).toBe("stream-image-file");

          const attachment = {
            type: "braintrust_attachment",
            content_type: "image/png",
            filename: "red.png",
            key: expect.any(String),
          };
          for (const span of [trace.parent, trace.child]) {
            const attachments = findAttachmentReferences(span?.input);
            expect(attachments).toHaveLength(1);
            expect(attachments[0]).toEqual(attachment);

            // Raw bytes must never be copied into the span, e.g. as an
            // object with one key per byte.
            const fileParts = findFileParts(span?.input);
            expect(fileParts).toHaveLength(1);
            // The v7 scenario passes the tagged `{ type: "data", data }`
            // shape (`SharedV4FileData`); older versions pass raw bytes.
            expect(fileParts[0].data).toEqual(
              options.sdkMajorVersion >= 7
                ? { type: "data", data: attachment }
                : attachment,
            );
          }
        },
      );
    }

    test("captures trace for streamText()", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const trace = findStreamTrace(events);

      expectOperationParentedByRoot(trace.operation, root);
      expectAISDKParentSpan(trace.parent);
      expectAISDKModelChildSpan(trace.child);
      expect(trace.parent?.metrics?.time_to_first_token).toEqual(
        expect.any(Number),
      );
      expect(trace.child?.metrics?.time_to_first_token).toEqual(
        expect.any(Number),
      );
      expect(trace.child?.output).toBeDefined();
      expect(
        trace.child?.metrics?.completion_tokens === null ||
          typeof trace.child?.metrics?.completion_tokens === "number",
      ).toBe(true);
      expect(
        trace.child?.metrics?.prompt_tokens === null ||
          typeof trace.child?.metrics?.prompt_tokens === "number",
      ).toBe(true);
      expect(trace.parent?.metrics?.completion_tokens).toBeUndefined();
      expect(trace.parent?.metrics?.prompt_tokens).toBeUndefined();
      expect(trace.parent?.metrics?.tokens).toBeUndefined();
      expect(operationName(trace.operation)).toBe("stream");
      expect(hasPromptLikeInput(trace.parent?.input)).toBe(true);
      expect(
        hasSemanticOutput(trace.parent?.output, [
          "_output",
          "text",
          "steps",
          "toolCalls",
        ]),
      ).toBe(true);
      expect(extractFinishReason(trace.parent)).toEqual(expect.any(String));
      const output = extractOutputRecord(trace.parent);
      expect(output).toBeDefined();
      if (output) {
        const finalText = output.text ?? output._output;
        expect(typeof finalText).toBe("string");
        expect(String(finalText).length).toBeGreaterThan(0);
      }
    });

    test("captures trace for embed()", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const trace = findEmbedTrace(events);

      expectOperationParentedByRoot(trace.operation, root);
      expectAISDKParentSpan(trace.parent);
      expect(operationName(trace.operation)).toBe("embed");
      expectEmbeddingTokenMetrics(trace.child ?? trace.parent);
      const input = isRecord(trace.parent?.input) ? trace.parent.input : null;
      expect(typeof input?.value).toBe("string");
      const output = extractOutputRecord(trace.parent);
      expect(output).toBeDefined();
      if (output) {
        expect(output.embedding).toBeUndefined();
        expect(output.embedding_length).toEqual(expect.any(Number));
        expect(output.embedding_length).toBeGreaterThan(0);
      }
    });

    if (options.supportsEmbedMany) {
      test("captures trace for embedMany()", testConfig, () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const trace = findEmbedManyTrace(events);

        expectOperationParentedByRoot(trace.operation, root);
        expectAISDKParentSpan(trace.parent);
        expect(operationName(trace.operation)).toBe("embed-many");
        expectEmbeddingTokenMetrics(trace.parent, { required: false });
        const input = isRecord(trace.parent?.input) ? trace.parent.input : null;
        expect(Array.isArray(input?.values)).toBe(true);
        if (Array.isArray(input?.values)) {
          expect(input.values.length).toBeGreaterThanOrEqual(2);
        }
        const output = extractOutputRecord(trace.parent);
        if (output) {
          expect(output.embeddings).toBeUndefined();
          expect(output.responses).toBeUndefined();
          expect(output.embedding_count).toEqual(expect.any(Number));
          expect(output.embedding_count).toBeGreaterThanOrEqual(2);
          expect(output.embedding_length).toEqual(expect.any(Number));
          expect(output.embedding_length).toBeGreaterThan(0);
        }
      });
    }

    if (options.sdkMajorVersion === 7) {
      test("captures one extraction span per invoice", testConfig, () => {
        const operations = events.filter((event) =>
          [
            "ai-sdk-extract-operation",
            "ai-sdk-wrapped-extract-operation",
          ].includes(event.span.name ?? ""),
        );
        expect(operations.length).toBeGreaterThan(0);
        for (const operation of operations) {
          expectOperationParentedByRoot(
            operation,
            findLatestSpan(events, ROOT_NAME),
          );
          const spans = findChildSpans(events, "extract", operation.span.id);
          expect(spans).toHaveLength(1);
          expect(spans[0].span.type).toBe("extraction");
          expect(spans[0].input).toMatchObject({
            fields: [{ id: "invoice", type: "text" }],
          });
          expect(spans[0].output).toMatchObject({
            answers: [
              {
                id: "invoice",
                value: "INV-2041",
                confidence: expect.any(Number),
              },
            ],
          });
        }
      });

      // Without the hook, only wrapped AI SDK 7.1 calls are traced.
      const tracedBy71Operation = (operation: CapturedLogEvent) =>
        options.autoHook || operation.span.name?.startsWith("ai-sdk-wrapped-");

      test("captures low-memory streams with steering", testConfig, () => {
        const operations = [
          "ai-sdk-stream-text-low-memory-operation",
          "ai-sdk-wrapped-stream-text-low-memory-operation",
        ].flatMap((name) => findAllSpans(events, name));
        expect(operations.length).toBeGreaterThan(0);
        for (const operation of operations) {
          expectOperationParentedByRoot(
            operation,
            findLatestSpan(events, ROOT_NAME),
          );
          const streams = findChildSpans(
            events,
            "streamText",
            operation.span.id,
          );
          expect(streams).toHaveLength(1);
          expect(streams[0].span.type).toBe("function");
          expect(streams[0].span.ended).toBe(true);
          const calls = findChildSpans(events, "doStream", streams[0].span.id);
          expect(calls).toHaveLength(2);
          for (const call of calls) {
            expect(call.metrics?.estimated_cost).toEqual(expect.any(Number));
          }
          for (const name of ["Steering.steer", "Steering.queue"]) {
            expect(
              findChildSpans(events, name, operation.span.id),
              name,
            ).toHaveLength(tracedBy71Operation(operation) ? 1 : 0);
          }
        }
      });

      test("captures video generation and video jobs", testConfig, () => {
        const job = findLatestSpan(events, "ai-sdk-video-job-operation");
        expectOperationParentedByRoot(job, findLatestSpan(events, ROOT_NAME));
        const pending = findChildSpans(events, "generateVideo", job?.span.id);
        expect(pending).toHaveLength(1);
        expect(pending[0].span.ended).toBe(false);
        const operations = [
          "ai-sdk-generate-video-operation",
          "ai-sdk-wrapped-generate-video-operation",
        ].flatMap((name) => findAllSpans(events, name));
        expect(operations.length).toBeGreaterThan(0);
        for (const operation of operations) {
          const spans = findChildSpans(
            events,
            "generateVideo",
            operation.span.id,
          );
          expect(spans).toHaveLength(tracedBy71Operation(operation) ? 1 : 0);
          for (const span of spans) {
            expect(span.span.ended).toBe(true);
            expect(span.output).toMatchObject({
              content: [{ type: "file", file: { filename: "file.mp4" } }],
            });
          }
        }
      });
    }

    if (options.supportsEvaluate) {
      test(
        "captures native evaluation answers and confidence",
        testConfig,
        () => {
          const operation = findLatestSpan(events, "ai-sdk-evaluate-operation");
          expectOperationParentedByRoot(
            operation,
            findLatestSpan(events, ROOT_NAME),
          );
          const spans = findChildSpans(events, "evaluate", operation?.span.id);
          expect(spans).toHaveLength(1);
          const [span] = spans;
          expect(span.span.type).toBe("question");
          expect(span.input).toMatchObject({
            state: { message: expect.any(String) },
            questions: expect.arrayContaining([
              expect.objectContaining({ id: "category", type: "choice" }),
              expect.objectContaining({ id: "urgency", type: "score" }),
              expect.objectContaining({ id: "duplicate", type: "boolean" }),
            ]),
          });
          expect(span.output).toMatchObject({
            answers: expect.arrayContaining([
              expect.objectContaining({
                id: "category",
                type: "choice",
                choice: expect.any(String),
                confidence: expect.any(Number),
                probabilities: expect.any(Object),
              }),
              expect.objectContaining({
                id: "urgency",
                type: "score",
                score: expect.any(Number),
                confidence: expect.any(Number),
                probabilities: expect.any(Object),
              }),
              expect.objectContaining({
                id: "duplicate",
                type: "boolean",
                probability: expect.any(Number),
              }),
            ]),
          });
          expect(span.row.metadata).toMatchObject({
            model: expect.stringMatching(/^jev-/),
            provider: "typesafe",
            providerMetadata: { typesafe: { confidence: expect.any(Object) } },
          });
          expect(span.metrics).toMatchObject({
            prompt_tokens: expect.any(Number),
            completion_tokens: expect.any(Number),
            tokens: expect.any(Number),
          });

          if (options.supportsEvaluateStringModel !== false) {
            const stringOperation = findLatestSpan(
              events,
              "ai-sdk-evaluate-string-operation",
            );
            const stringSpans = findChildSpans(
              events,
              "evaluate",
              stringOperation?.span.id,
            );
            expect(stringSpans).toHaveLength(1);
            expect(stringSpans[0].input).toMatchObject({
              state: "The package arrived intact and on time.",
              questions: [
                expect.objectContaining({ id: "positive", type: "boolean" }),
              ],
            });
            expect(stringSpans[0].output).toMatchObject({
              answers: [
                {
                  id: "positive",
                  type: "boolean",
                  probability: expect.any(Number),
                },
              ],
            });
            expect(stringSpans[0].row.metadata).toMatchObject({
              model: expect.stringMatching(/^jev-/),
              provider: "typesafe",
            });
          }
        },
      );
    }

    if (options.snapshotName.startsWith("ai-sdk-v7-latest")) {
      test(
        "captures multiple decision images for both API names",
        testConfig,
        () => {
          for (const method of [
            "experimental_decide",
            "experimental_evaluate",
          ]) {
            const operation = findLatestSpan(
              events,
              `ai-sdk-${method}-images-operation`,
            );
            const spans = findChildSpans(
              events,
              "evaluate",
              operation?.span.id,
            );
            expect(spans).toHaveLength(1);
            const [span] = spans;
            expect(span.span.type).toBe("question");
            const ref = {
              type: "braintrust_attachment",
              content_type: "image/png",
              key: expect.any(String),
            };
            expect(span.input).toEqual({
              state: [
                { type: "text", text: "Compare these two pixels." },
                {
                  type: "file",
                  mediaType: "image/png",
                  filename: "first.png",
                  data: { ...ref, filename: "first.png" },
                },
                { type: "json", value: { label: "two pixels" } },
                {
                  type: "file",
                  mediaType: "image/png",
                  filename: "second.png",
                  data: {
                    type: "data",
                    data: { ...ref, filename: "second.png" },
                  },
                },
              ],
              questions: [
                {
                  id: "same",
                  type: "boolean",
                  instructions: "Do both images show the same color?",
                },
              ],
            });
            expect(span.output).toEqual({
              answers: [
                {
                  id: "same",
                  type: "boolean",
                  probability: expect.any(Number),
                },
              ],
            });
          }
        },
      );
    }

    if (options.supportsRerank) {
      test("captures trace for rerank()", testConfig, () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const trace = findRerankTrace(events);

        expectOperationParentedByRoot(trace.operation, root);
        expectAISDKParentSpan(trace.parent, "cohere");
        expect(operationName(trace.operation)).toBe("rerank");
        const input = isRecord(trace.parent?.input) ? trace.parent.input : null;
        expect(typeof input?.query).toBe("string");
        expect(Array.isArray(input?.documents)).toBe(true);
        if (Array.isArray(input?.documents)) {
          expect(input.documents.length).toBeGreaterThanOrEqual(2);
        }
        if (options.sdkMajorVersion >= 7) {
          expect(input?.topN).toBe(2);
        } else {
          expect(trace.parent?.row.metadata).toMatchObject({
            document_count: expect.any(Number),
            topN: 2,
          });
        }
        expect(Array.isArray(trace.parent?.output)).toBe(true);
        expect(
          (trace.parent?.output as Array<Record<string, unknown>>)?.[0],
        ).toMatchObject({
          index: expect.any(Number),
          relevance_score: expect.any(Number),
        });
      });
    }

    if (options.supportsOutputObjectScenario) {
      if (options.sdkMajorVersion >= 5) {
        test(
          "checks Output.object responseFormat API shape",
          testConfig,
          () => {
            const root = findLatestSpan(events, ROOT_NAME);
            const operation = findOutputObjectResponseFormatOperation(events);

            expectOperationParentedByRoot(operation, root);
            expect(operationName(operation)).toBe(
              "output-object-response-format",
            );
          },
        );
      }

      test(
        "captures Output.object schema on generateText()",
        testConfig,
        () => {
          const root = findLatestSpan(events, ROOT_NAME);
          const trace = findOutputObjectTrace(events);

          expectOperationParentedByRoot(trace.operation, root);
          expectAISDKParentSpan(trace.parent);
          expect(operationName(trace.operation)).toBe("output-object");
          const input = isRecord(trace.parent?.input)
            ? trace.parent.input
            : null;
          expect(input).toBeTruthy();
          expect(isRecord(input?.output)).toBe(true);

          const outputInput = isRecord(input?.output) ? input.output : null;
          expect(outputInput).toBeTruthy();
          expect("response_format" in (outputInput ?? {})).toBe(true);
          if (isRecord(outputInput?.response_format)) {
            expect(typeof outputInput.response_format.type).toBe("string");
            expect(outputInput.response_format.schema).toBeDefined();
          }
        },
      );
    }

    if (options.sdkMajorVersion >= 7) {
      for (const operationName of ["generateText", "streamText"]) {
        test(
          `captures provider-executed tools in ${operationName}`,
          testConfig,
          () => {
            const operation = findLatestSpan(
              events,
              `ai-sdk-provider-tool-${operationName}-operation`,
            );
            const parent = latestEvent(
              findChildSpans(events, operationName, operation?.span.id),
            );
            expect(parent).toBeDefined();
            const tools = findChildSpans(events, "web_search", parent?.span.id);
            expect(tools).toHaveLength(1);
            const tool = tools[0];
            expect(tool.span.type).toBe("tool");
            expect(tool.input).toBeDefined();
            expect(tool.output).toBeDefined();
            expect(tool.row.error).toBeUndefined();
            expect(tool.metadata).toMatchObject({
              providerExecuted: true,
              toolCallId: expect.any(String),
            });
            expect(collectToolCallNames(parent?.output)).toContain(
              "web_search",
            );
            expect(collectToolResultNames(parent?.output)).toContain(
              "web_search",
            );
            expect(parent?.output).toMatchObject({
              steps: expect.arrayContaining([
                expect.objectContaining({
                  content: expect.arrayContaining([
                    expect.objectContaining({
                      type: "tool-call",
                      toolCallId: tool.metadata?.toolCallId,
                      input: tool.input,
                    }),
                    expect.objectContaining({
                      type: "tool-result",
                      toolCallId: tool.metadata?.toolCallId,
                      output: tool.output,
                    }),
                  ]),
                }),
              ]),
            });
          },
        );
      }
    }

    test("captures trace for generateText() with tools", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const trace = findToolTrace(events);

      expectOperationParentedByRoot(trace.operation, root);
      expectAISDKParentSpan(trace.parent);
      expect(trace.parent?.input).toBeDefined();
      expect(trace.parent?.output).toBeDefined();
      expect(operationName(trace.operation)).toBe("tool");
      expect(toolNamesFromInput(trace.parent?.input)).toContain("get_weather");

      if (options.supportsToolExecution) {
        expect(trace.modelChildren.length).toBeGreaterThanOrEqual(2);
        trace.modelChildren.forEach(expectAISDKModelChildSpan);
        expect(trace.toolSpans.length).toBeGreaterThanOrEqual(1);
        expect(trace.toolSpans[0]?.input).toBeDefined();
        expect(trace.toolSpans[0]?.output).toBeDefined();
        if (options.sdkMajorVersion >= 6) {
          for (const toolSpan of trace.toolSpans) {
            const toolCallId = toolSpan.metadata?.toolCallId;
            expect(toolCallId).toEqual(expect.any(String));
            const messages = expect.arrayContaining([
              expect.objectContaining({
                role: "tool",
                content: expect.arrayContaining([
                  expect.objectContaining({
                    type: "tool-result",
                    toolName: toolSpan.span.name,
                    toolCallId,
                  }),
                ]),
              }),
            ]);
            expect(trace.parent?.output).toMatchObject({
              steps: expect.arrayContaining([
                expect.objectContaining({
                  response: expect.objectContaining({ messages }),
                }),
              ]),
            });
          }
        }
        expect(collectToolCallNames(trace.parent?.output)).toContain(
          "get_weather",
        );
        expect(collectToolResultNames(trace.parent?.output)).toContain(
          "get_weather",
        );
        expect(
          collectMetricValues(trace.modelChildren, "prompt_cached_tokens"),
        ).not.toHaveLength(0);
      } else {
        expect(trace.modelChildren.length).toBeGreaterThanOrEqual(1);
        trace.modelChildren.forEach(expectAISDKModelChildSpan);
        expect(collectToolCallNames(trace.parent?.output)).toContain(
          "get_weather",
        );
      }
    });

    if (options.supportsToolExecution && options.sdkMajorVersion >= 5) {
      for (const [operation, parentName] of [
        ["ai-sdk-tool-model-output-operation", "generateText"],
        ["ai-sdk-tool-model-output-stream-operation", "streamText"],
      ] as const) {
        test(
          `logs toModelOutput results for ${parentName}() tools`,
          testConfig,
          () => {
            const operationSpan = findLatestSpan(events, operation);
            const parent = findParentSpan(
              events,
              parentName,
              operationSpan?.span.id,
            );
            const toolSpans = findChildSpans(
              events,
              "lookup_signups",
              parent?.span.id,
            );

            expect(parent?.output).toMatchObject({
              text: "1",
              finishReason: "stop",
            });
            expect(toolSpans).toHaveLength(1);
            expect(toolSpans[0].output).toEqual({
              type: "text",
              value: MODEL_OUTPUT_TOOL_VALUE,
            });
            // Before v7, streamText parents log only text and finishReason.
            if (parentName === "generateText" || options.sdkMajorVersion >= 7) {
              expect(collectToolResultNames(parent?.output)).toContain(
                "lookup_signups",
              );
              expect(JSON.stringify(parent?.output)).toContain(
                MODEL_OUTPUT_TOOL_VALUE,
              );
            }
            for (const event of [
              parent,
              ...findSpanDescendants(events, parent?.span.id),
            ]) {
              expect(JSON.stringify(event?.row)).not.toContain(
                MODEL_OUTPUT_TOOL_SECRET,
              );
            }
          },
        );
      }
    }

    if (options.supportsGenerateObject) {
      test("captures trace for generateObject()", testConfig, () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const trace = findGenerateObjectTrace(events);

        expectOperationParentedByRoot(trace.operation, root);
        expectAISDKParentSpan(trace.parent);
        expect(operationName(trace.operation)).toBe("generate-object");
        expect(hasPromptLikeInput(trace.parent?.input)).toBe(true);
        const generateObjectInput = isRecord(trace.parent?.input)
          ? trace.parent.input
          : undefined;
        expect(isRecord(generateObjectInput?.schema)).toBe(true);
        if (isRecord(generateObjectInput?.schema)) {
          expect(generateObjectInput.schema.type).toBe("object");
        }
        expect(trace.parent?.output).toMatchObject({
          object: { city: "Paris" },
        });
        if (trace.child) {
          expectAISDKModelChildSpan(trace.child);
          expect(trace.child.output).toBeDefined();
        }
      });
    }

    if (options.supportsStreamObject) {
      test("captures trace for streamObject()", testConfig, () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const trace = findStreamObjectTrace(events);

        expectOperationParentedByRoot(trace.operation, root);
        expectAISDKParentSpan(trace.parent);
        expect(operationName(trace.operation)).toBe("stream-object");
        expect(hasPromptLikeInput(trace.parent?.input)).toBe(true);
        const streamObjectInput = isRecord(trace.parent?.input)
          ? trace.parent.input
          : undefined;
        expect(isRecord(streamObjectInput?.schema)).toBe(true);
        if (isRecord(streamObjectInput?.schema)) {
          expect(streamObjectInput.schema.type).toBe("object");
        }
        if (trace.parent?.metrics?.time_to_first_token !== undefined) {
          expect(trace.parent.metrics.time_to_first_token).toEqual(
            expect.any(Number),
          );
        }
        if (
          (trace.parent?.output as { object?: unknown } | undefined)?.object !==
          undefined
        ) {
          expect(trace.parent?.output).toMatchObject({
            object: { city: "Paris" },
          });
        } else {
          expect(trace.parent?.output).toBeDefined();
        }
        if (trace.child) {
          expectAISDKModelChildSpan(trace.child);
          expect(trace.child.output).toBeDefined();
          expect(trace.child.metrics?.time_to_first_token).toEqual(
            expect.any(Number),
          );
        }
      });
    }

    if (options.sdkMajorVersion >= 4) {
      test(
        "captures sync streamText()/streamObject() paths in v4+",
        testConfig,
        () => {
          const root = findLatestSpan(events, ROOT_NAME);
          const streamTrace = findStreamTrace(events);

          expectOperationParentedByRoot(streamTrace.operation, root);
          expectAISDKParentSpan(streamTrace.parent);
          expect(operationName(streamTrace.operation)).toBe("stream");
          expect(streamTrace.parent?.span.name).toBe("streamText");

          if (options.supportsStreamObject) {
            const streamObjectTrace = findStreamObjectTrace(events);
            expectOperationParentedByRoot(streamObjectTrace.operation, root);
            expectAISDKParentSpan(streamObjectTrace.parent);
            expect(operationName(streamObjectTrace.operation)).toBe(
              "stream-object",
            );
            expect(streamObjectTrace.parent?.span.name).toBe("streamObject");
          }
        },
      );
    }

    if (options.agentSpanName) {
      test("captures trace for agent.generate()", testConfig, () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const trace = findAgentGenerateTrace(events, options.agentSpanName!);

        expectOperationParentedByRoot(trace.operation, root);
        expectAISDKParentSpan(trace.parent);
        expect(operationName(trace.operation)).toBe("agent-generate");
        expect(hasPromptLikeInput(trace.parent?.input)).toBe(true);
        expect(trace.parent?.output).toBeDefined();
        expect(trace.modelChildren.length).toBeGreaterThanOrEqual(1);
        trace.modelChildren.forEach(expectAISDKModelChildSpan);
        expect(trace.latestChild?.output).toBeDefined();
      });

      test("captures trace for agent.stream()", testConfig, () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const trace = findAgentStreamTrace(events, options.agentSpanName!);

        expectOperationParentedByRoot(trace.operation, root);
        expectAISDKParentSpan(trace.parent);
        expect(operationName(trace.operation)).toBe("agent-stream");
        expect(hasPromptLikeInput(trace.parent?.input)).toBe(true);
        expect(trace.parent?.metrics?.time_to_first_token).toEqual(
          expect.any(Number),
        );
        expect(trace.modelChildren.length).toBeGreaterThanOrEqual(1);
        trace.modelChildren.forEach(expectAISDKModelChildSpan);
        expect(trace.latestChild?.output).toBeDefined();
      });

      if (options.sdkMajorVersion === 5 && options.agentSpanName === "Agent") {
        test("captures Agent.stream() path in v5", testConfig, () => {
          const root = findLatestSpan(events, ROOT_NAME);
          const trace = findAgentStreamTrace(events, "Agent");

          expectOperationParentedByRoot(trace.operation, root);
          expectAISDKParentSpan(trace.parent);
          expect(operationName(trace.operation)).toBe("agent-stream");
          expect(trace.parent?.span.name).toBe("Agent.stream");
        });
      }
    }

    if (options.supportsWorkflowAgent) {
      test(
        "captures trace for WorkflowAgent.stream() with messages",
        testConfig,
        () => {
          const root = findLatestSpan(events, ROOT_NAME);
          const trace = findWorkflowAgentTrace(
            events,
            "ai-sdk-workflow-agent-stream-operation",
          );

          expectOperationParentedByRoot(trace.operation, root);
          expect(operationName(trace.operation)).toBe("workflow-agent-stream");
          expect(findAllSpans(events, "WorkflowAgent.stream")).toHaveLength(
            options.supportsWorkflowAgentV2 ? 3 : 2,
          );
          expect(trace.workflowSpans).toHaveLength(1);
          expectAISDKParentSpan(trace.parent);
          expect(hasPromptLikeInput(trace.parent?.input)).toBe(true);
          expect(
            hasSemanticOutput(trace.parent?.output, [
              "messages",
              "steps",
              "text",
              "toolCalls",
              "toolResults",
            ]),
          ).toBe(true);
          expect(trace.modelChildren.length).toBeGreaterThanOrEqual(1);
          trace.modelChildren.forEach(expectAISDKModelChildSpan);
          expect(trace.toolSpans.length).toBeGreaterThanOrEqual(1);
          expect(trace.toolSpans[0]?.input).toMatchObject({
            location: expect.any(String),
          });
          expect(trace.toolSpans[0]?.output).toBeDefined();
          expect(collectToolCallNames(trace.parent?.output)).toContain(
            "get_weather",
          );
          expect(collectToolResultNames(trace.parent?.output)).toContain(
            "get_weather",
          );
          expect(trace.parent?.span.ended).toBe(true);
          expect(trace.modelChildren.every((child) => child.span.ended)).toBe(
            true,
          );
        },
      );

      test(
        "captures trace for WorkflowAgent.stream() with system and prompt",
        testConfig,
        () => {
          const root = findLatestSpan(events, ROOT_NAME);
          const trace = findWorkflowAgentTrace(
            events,
            "ai-sdk-workflow-agent-stream-prompt-operation",
          );

          expectOperationParentedByRoot(trace.operation, root);
          expect(operationName(trace.operation)).toBe(
            "workflow-agent-stream-prompt",
          );
          expect(trace.workflowSpans).toHaveLength(1);
          expectAISDKParentSpan(trace.parent);
          const input = isRecord(trace.parent?.input)
            ? trace.parent.input
            : null;
          expect(hasPromptLikeInput(input)).toBe(true);
          expect(JSON.stringify(input)).toContain("weather in Paris");
          expect(
            hasSemanticOutput(trace.parent?.output, [
              "messages",
              "steps",
              "text",
              "toolCalls",
              "toolResults",
            ]),
          ).toBe(true);
          expect(trace.modelChildren.length).toBeGreaterThanOrEqual(1);
          trace.modelChildren.forEach(expectAISDKModelChildSpan);
          expect(trace.toolSpans.length).toBeGreaterThanOrEqual(1);
          expect(trace.toolSpans[0]?.input).toMatchObject({
            location: expect.any(String),
          });
          expect(trace.parent?.span.ended).toBe(true);
        },
      );
    }

    if (options.supportsWorkflowAgentV2) {
      for (const method of ["generate", "stream"]) {
        test(
          `captures trace for WorkflowAgent 2.x ${method}()`,
          testConfig,
          () => {
            const trace = findWorkflowAgentTrace(
              events,
              `ai-sdk-workflow-v2-agent-${method}-operation`,
              `WorkflowAgent.${method}`,
            );

            expectOperationParentedByRoot(
              trace.operation,
              findLatestSpan(events, ROOT_NAME),
            );
            expect(trace.workflowSpans).toHaveLength(1);
            expectAISDKParentSpan(trace.parent);
            expect(JSON.stringify(trace.parent?.input)).toContain(
              "Paris, France",
            );
            expect(collectToolCallNames(trace.parent?.output)).toContain(
              "get_weather",
            );
            expect(trace.modelChildren.length).toBeGreaterThanOrEqual(2);
            trace.modelChildren.forEach(expectAISDKModelChildSpan);
            for (const child of trace.modelChildren) {
              if (child.span.name === "doStream") {
                expect(child.metrics?.time_to_first_token).toEqual(
                  expect.any(Number),
                );
              }
            }
            expect(trace.toolSpans).toHaveLength(1);
            expect(trace.toolSpans[0]?.input).toMatchObject({
              location: expect.any(String),
            });
            expect(trace.parent?.span.ended).toBe(true);
            expect(trace.modelChildren.every((child) => child.span.ended)).toBe(
              true,
            );
          },
        );
      }
    }

    if (options.supportsAgentToolLoop) {
      test("captures trace for ToolLoopAgent tool loop", testConfig, () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const trace = findAgentToolLoopTrace(events, options.agentSpanName);

        expectOperationParentedByRoot(trace.operation, root);
        expectAISDKParentSpan(trace.parent);
        expect(operationName(trace.operation)).toBe("agent-tool-loop");
        expect(hasPromptLikeInput(trace.parent?.input)).toBe(true);
        expect(trace.parent?.output).toBeDefined();
        expect(trace.modelChildren.length).toBeGreaterThanOrEqual(2);
        trace.modelChildren.forEach(expectAISDKModelChildSpan);

        const toolNames = trace.toolSpans.map((event) => event.span.name);
        expect(toolNames).toContain("get_store_price");
        expect(toolNames).toContain("apply_discount");
        expect(
          trace.toolSpans.map((toolSpan) => ({
            input: toolSpan.input,
            name: toolSpan.span.name,
          })),
        ).toEqual(
          expect.arrayContaining([
            {
              input: { item: "laptop", store: "StoreA" },
              name: "get_store_price",
            },
            {
              input: { item: "laptop", store: "StoreB" },
              name: "get_store_price",
            },
            {
              input: { discountCode: "SAVE20", total: 999 },
              name: "apply_discount",
            },
          ]),
        );
        trace.toolSpans.forEach((toolSpan) => {
          expect(toolSpan.input).toBeDefined();
          expect(toolSpan.output).toBeDefined();
        });

        const toolCallNames = [
          ...collectToolCallNames(trace.parent?.output),
          ...trace.modelChildren.flatMap((event) =>
            collectToolCallNames(event.output),
          ),
        ];
        const toolResultNames = [
          ...collectToolResultNames(trace.parent?.output),
          ...trace.modelChildren.flatMap((event) =>
            collectToolResultNames(event.output),
          ),
        ];

        expect(toolCallNames).toEqual(
          expect.arrayContaining(["apply_discount", "get_store_price"]),
        );
        expect(toolResultNames).toEqual(
          expect.arrayContaining(["apply_discount", "get_store_price"]),
        );
      });
    }

    if (options.supportsDenyOutputOverrideScenario) {
      test(
        "captures denyOutputPaths override on instrumentation events",
        testConfig,
        () => {
          const root = findLatestSpan(events, ROOT_NAME);
          const trace = findDenyOutputOverrideTrace(events);

          expectOperationParentedByRoot(trace.operation, root);
          expectAISDKParentSpan(trace.parent);
          expect(operationName(trace.operation)).toBe("deny-output-override");

          const output = extractOutputRecord(trace.parent);
          expect(output).toBeDefined();
          if (output) {
            expect([undefined, "<omitted>"]).toContain(output.text);
            expect([undefined, "<omitted>"]).toContain(output._output);
          }
        },
      );
    }

    for (const mode of options.codeModeModes) {
      test(`captures code-mode ${mode} execution`, testConfig, () => {
        assertAISDKCodeModeInstrumentation(events, mode);
      });
    }

    test(
      "matches the shared span tree snapshot",
      testConfig,
      async ({ expect }) => {
        await matchSpanTreeSnapshot(events, spanSnapshotPath, {
          snapshotExpect: expect,
          normalize: {
            additionalProviderIdKeys: ["callId"],
            omittedKeys: [
              "id",
              "performance",
              "prompt_cache_key",
              ...(options.sdkMajorVersion < 6 ? ["toolCallId"] : []),
            ],
          },
        });
      },
    );
  });
}

function findWorkflowAgentTrace(
  events: CapturedLogEvent[],
  operationSpanName: string,
  workflowSpanName = "WorkflowAgent.stream",
) {
  const operation = findLatestSpan(events, operationSpanName);
  const workflowSpans = findChildSpans(
    events,
    workflowSpanName,
    operation?.span.id,
  );
  const parent = latestEvent(workflowSpans);
  const modelChildren = [
    ...findChildSpans(events, "doGenerate", parent?.span.id),
    ...findChildSpans(events, "doStream", parent?.span.id),
  ];
  const toolSpans = findChildSpans(events, "get_weather", parent?.span.id);

  return {
    modelChildren,
    operation,
    parent,
    toolSpans,
    workflowSpans,
  };
}

export function assertAISDKCodeModeInstrumentation(
  events: CapturedLogEvent[],
  mode: string,
  rootName = ROOT_NAME,
) {
  const roots = [
    "sequential",
    "parallel",
    "nested",
    "host-error",
    "code-error",
    "caught-error",
    "stream-output",
    "concurrent",
    "direct",
    ...(mode === "wrapped" ? [] : ["factory", "generation"]),
  ];
  const root = (name: string) =>
    findAllSpans(events, `ai-sdk-code-mode-${mode}-${name}-operation`)[0]!;
  for (const name of roots) {
    expect(root(name)).toBeDefined();
    expect(root(name).span.parentIds).toEqual([
      findLatestSpan(events, rootName)!.span.id,
    ]);
  }
  const spans = (name: string, rootName: string) =>
    findAllSpans(findSpanDescendants(events, root(rootName).span.id), name);
  for (const name of roots.filter((n) => n !== "generation")) {
    const outer = spans("codeMode", name);
    expect(outer).toHaveLength(name === "concurrent" ? 2 : 1);
    for (const span of outer) {
      expect(span.span.type).toBe("tool");
      expect(span.span.parentIds).toEqual([root(name).span.id]);
      expect(span.span.ended).toBe(true);
      for (const child of events.filter((event) =>
        event.span.parentIds.includes(span.span.id),
      )) {
        expect(child.span.type).toBe("function");
      }
    }
  }
  expect(findAllSpans(events, "unused")).toHaveLength(0);
  for (const name of ["sequential", "concurrent"]) {
    const host = spans("host", name);
    const outer = spans("codeMode", name);
    expect(host).toHaveLength(2);
    for (const span of host) {
      expect(span.span.type).toBe("function");
      expect(span.output).toEqual({
        value: (span.input as { value: number }).value * 2,
      });
      const parent = outer.find((s) => s.span.id === span.span.parentIds[0])!;
      expect(parent).toBeDefined();
      expect(span.metrics!.start).toBeGreaterThanOrEqual(
        parent.metrics!.start as number,
      );
      expect(span.metrics!.end).toBeLessThanOrEqual(
        parent.metrics!.end as number,
      );
    }
    if (name === "sequential")
      expect(host[1]!.metrics!.start).toBeGreaterThanOrEqual(
        host[0]!.metrics!.end as number,
      );
    else expect(new Set(host.map((s) => s.span.parentIds[0])).size).toBe(2);
  }
  const parallel = spans("parallel", "parallel").filter(
    (s) => s.span.type === "function",
  );
  expect(parallel).toHaveLength(2);
  expect(
    Math.max(...parallel.map((s) => s.metrics!.start as number)),
  ).toBeLessThan(Math.min(...parallel.map((s) => s.metrics!.end as number)));
  for (const span of parallel)
    expect(span.span.parentIds).toEqual([
      spans("codeMode", "parallel")[0]!.span.id,
    ]);
  const nested = spans("nested", "nested").find(
    (s) => s.span.type === "function",
  )!;
  expect(nested.span.parentIds).toEqual([
    spans("codeMode", "nested")[0]!.span.id,
  ]);
  expect(spans("host", "nested")).toHaveLength(1);
  expect(spans("host", "nested")[0]!.span.type).toBe("function");
  expect(spans("host", "nested")[0]!.span.parentIds).toEqual([nested.span.id]);
  for (const name of ["host-error", "code-error"])
    expect(spans("codeMode", name)[0]!.row.error).toBeTruthy();
  expect(spans("fail", "host-error")[0]!.row.error).toContain("host failure");
  expect(spans("fail", "caught-error")[0]!.row.error).toContain("host failure");
  expect(spans("codeMode", "caught-error")[0]!.row.error).toBeUndefined();
  expect(spans("codeMode", "caught-error")[0]!.output).toBe("recovered");
  expect(spans("stream", "stream-output")[0]!.output).toEqual({
    value: 9,
  });
  expect(spans("codeMode", "direct")[0]!.output).toBe(42);
  if (mode !== "wrapped") {
    const code = spans("code", "generation");
    const host = spans("host", "generation");
    expect(code).toHaveLength(1);
    expect(code[0]!.span.type).toBe("tool");
    expect(code[0]!.output).toEqual({ value: 12 });
    expect(spans("codeMode", "generation")).toHaveLength(0);
    expect(host).toHaveLength(2);
    expect(
      host.find((s) => (s.input as { value: number }).value === 6)!.span.type,
    ).toBe("function");
    expect(
      host.find((s) => (s.input as { value: number }).value === 8)!.span.type,
    ).toBe("tool");
    expect(
      host.find((s) => (s.input as { value: number }).value === 6)!.span
        .parentIds,
    ).toEqual([code[0]!.span.id]);
    expect(
      host.find((s) => (s.input as { value: number }).value === 8)!.span
        .parentIds,
    ).not.toEqual([code[0]!.span.id]);
  }
}
