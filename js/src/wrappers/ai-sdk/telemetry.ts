import { vercelAutoRoutingMetadata } from "../../instrumentation/providers/vercel-ai-gateway";
import { aiSDKServiceTierMetadata } from "../../instrumentation/providers/ai-sdk-service-tier";
import { debugLogger } from "../../debug-logger";
import {
  AI_SDK_TOOL_CALL_ID,
  AI_SDK_TOOL_CAPTURE,
  runAISDKTelemetryModelCall,
  type AISDKToolSpan,
} from "../../instrumentation/providers/ai-sdk-tool-tracing";
import { isAutoInstrumentationSuppressed } from "../../instrumentation/auto-instrumentation-suppression";
import {
  SpanTypeAttribute,
  getCurrentUnixTimestamp,
  isObject,
  isObjectOrArray,
} from "../../util";
import {
  _internalResumeSpan,
  currentSpan,
  logError,
  startSpan,
  withCurrent,
  type Span,
} from "../../logger/core";
import {
  INSTRUMENTATION_NAMES,
  withSpanInstrumentationName,
} from "../../span-origin";
import {
  aiSDKModelOutputToolNames,
  applyAISDKToolModelOutputs,
  collectAISDKToolModelOutputs,
  hasAISDKToolModelOutput,
} from "./tool-model-output";
import {
  createAISDKIntegrationMetadata,
  pendingAISDKWrapperSpans,
  DEFAULT_DENY_OUTPUT_PATHS,
  extractWorkflowMetadataFromCallParams,
  extractTokenMetrics,
  extractionResultMetadata,
  processAISDKCallInput,
  processAISDKExtractionInput,
  processAISDKExtractionOutput,
  processAISDKDecisionInput,
  processAISDKDecisionResult,
  processAISDKEmbeddingOutput,
  processAISDKOutput,
  processAISDKRerankOutput,
  processAISDKWorkflowAgentCallInput,
  processAISDKWorkflowAgentModelCallInput,
  serializeModelWithProvider,
} from "../../instrumentation/providers/ai-sdk-instrumentation";
import type {
  AISDKCallParams,
  AISDKExtractionResult,
  AISDKEvaluationResult,
  AISDKEmbeddingResult,
  AISDKModel,
  AISDKResult,
  AISDKRerankResult,
} from "../../vendor-sdk-types/ai-sdk";
import type {
  AISDKV7LanguageModelCallStartEvent,
  AISDKV7ExtractionStartEvent,
  AISDKV7DecisionStartEvent,
  AISDKV7OperationEvent,
  AISDKV7ProviderToolPart,
  AISDKV7Telemetry,
  AISDKV7TelemetryOptions,
} from "../../vendor-sdk-types/ai-sdk-v7-telemetry";
import {
  BRAINTRUST_AI_SDK_V7_TELEMETRY,
  BRAINTRUST_AI_SDK_V7_OPERATION_KEY as AI_SDK_V7_OPERATION_KEY,
} from "../../vendor-sdk-types/ai-sdk-v7-telemetry";
import { canSignTraceContext } from "./trace-context-signature";
import {
  captureWorkflowContext,
  workflowParentFromContext,
  currentWorkflowAgentWrapperSpan,
} from "./workflow-agent-context";
import {
  currentCloudflareThinkRun,
  type CloudflareThinkRun,
} from "../../instrumentation/providers/cloudflare-think-context";
import {
  currentHarnessTurnParent,
  harnessTurnSpanId,
  onHarnessTurnSettled,
  startHarnessTurnChildSpan,
} from "./harness-agent-context";

// Durable workflows replay recorded callbacks together after the run has finished.
function workflowEventTime(event: unknown): number | undefined {
  return isObject(event) && typeof event.timestamp === "number"
    ? event.timestamp / 1000
    : undefined;
}

type OperationState = {
  callId: string;
  firstChunkTime?: number;
  hadModelChild: boolean;
  durableReplay?: boolean;
  harnessTurnParent?: Span | string;
  loggedInput: boolean;
  operationName: string;
  operationKey: string;
  ownsSpan: boolean;
  thinkRun?: CloudflareThinkRun;
  span: Span;
  startTime: number;
  providerTools: Map<string, { span: Span; ended: boolean }>;
  toolExecutionIds?: Set<string>;
  recordInputs?: boolean;
  recordOutputs?: boolean;
  modelCallProviderOptions?: unknown;
  modelId?: string;
  tools?: unknown;
  // Tool spans that log their toModelOutput result once the SDK reports it.
  modelOutputToolSpans?: Map<string, Span>;
};

type CallSpanState = {
  operationKey: string;
  span: Span;
};

type ToolSpanState = CallSpanState & {
  toolCallId: string;
  ended?: boolean;
  turnSpanId?: string;
};

// Tools closed because their Harness turn settled stay findable for a late
// continuation result. Bound how many are retained when none arrives.
const MAX_SETTLED_HARNESS_TOOLS = 100;

type EmbedSpanState = CallSpanState & {
  values: unknown[];
};

/**
 * Creates a Braintrust telemetry integration for AI SDK v7's
 * `registerTelemetry()` API.
 */
// The public return type is intentionally `any` because AI SDK telemetry event
// types vary between versions and are invariant under `strictFunctionTypes`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function braintrustAISDKTelemetry(): any {
  const operations = new Map<string, OperationState>();
  const operationKeysByCallId = new Map<string, string[]>();
  const modelSpans = new Map<string, Span[]>();
  const objectSpans = new Map<string, Span>();
  const embedSpans = new Map<string, EmbedSpanState>();
  const rerankSpans = new Map<string, Span>();
  // Harness can reuse tool call IDs across turns (e.g. Codex `item_1`), so
  // several spans may share an ID.
  const toolSpans = new Map<string, ToolSpanState[]>();
  const settledHarnessTools = new Set<ToolSpanState>();

  const removeToolSpan = (toolState: ToolSpanState) => {
    settledHarnessTools.delete(toolState);
    const { toolCallId } = toolState;
    const states = toolSpans.get(toolCallId)?.filter((s) => s !== toolState);
    if (states?.length) {
      toolSpans.set(toolCallId, states);
    } else {
      toolSpans.delete(toolCallId);
    }
  };

  // Harness reports no end for a tool interrupted by suspendTurn(). Close it
  // with its turn call, but keep it so a continuation can still report the
  // result.
  const settleHarnessTool = (toolState: ToolSpanState) => {
    if (toolState.ended) {
      return;
    }
    toolState.span.end();
    toolState.ended = true;
    settledHarnessTools.add(toolState);
    if (settledHarnessTools.size > MAX_SETTLED_HARNESS_TOOLS) {
      const [oldest] = settledHarnessTools;
      removeToolSpan(oldest);
    }
  };

  // Prefer the span started by the same operation. A suspended Harness tool
  // can finish in a continuation operation of the same turn. Without turn
  // context, only an unambiguous span from a finished operation qualifies.
  const findToolSpan = (
    toolCallId: string,
    operationKey: string | undefined,
  ): ToolSpanState | undefined => {
    const states = toolSpans.get(toolCallId);
    if (!states) {
      return undefined;
    }
    const sameOperation = states.filter((s) => s.operationKey === operationKey);
    if (sameOperation.length) {
      return sameOperation[sameOperation.length - 1];
    }
    const turnSpanId = harnessTurnSpanId(
      operationKey
        ? operations.get(operationKey)?.harnessTurnParent
        : undefined,
    );
    const candidates = states.filter((s) =>
      turnSpanId
        ? s.turnSpanId === turnSpanId
        : !operations.has(s.operationKey),
    );
    return candidates.length === 1 ? candidates[0] : undefined;
  };
  let workflowAgentOperationCounter = 0;

  // Calls that a Braintrust wrapper already traces run with auto-instrumentation
  // suppressed. Their telemetry events would only duplicate the wrapper spans.
  const runSafely = (name: string, callback: () => void) => {
    if (isAutoInstrumentationSuppressed()) return;
    try {
      callback();
    } catch (error) {
      debugLogger.error(`Error in Braintrust AI SDK telemetry ${name}:`, error);
    }
  };

  const startChildSpan = (
    operationKey: string,
    name: string,
    type: SpanTypeAttribute,
    event?: { input?: unknown; metadata?: Record<string, unknown> },
    parentOverride?: Span | string,
    startTime?: number,
  ) => {
    const parent = operations.get(operationKey)?.span;
    const spanArgs = withSpanInstrumentationName(
      {
        name,
        startTime,
        spanAttributes: { type },
        ...(event ? { event } : {}),
      },
      INSTRUMENTATION_NAMES.AI_SDK,
    );
    const span = parentOverride
      ? startHarnessTurnChildSpan(parentOverride, spanArgs)
      : parent
        ? parent.startSpan(spanArgs)
        : startSpan(spanArgs);
    const state = operations.get(operationKey);
    if (state && type === SpanTypeAttribute.LLM) {
      state.hadModelChild = true;
    }
    return span;
  };

  const registerOperation = (state: OperationState): void => {
    operations.set(state.operationKey, state);
    const keys = operationKeysByCallId.get(state.callId) ?? [];
    keys.push(state.operationKey);
    operationKeysByCallId.set(state.callId, keys);
  };

  const deleteOperation = (operationKey: string): void => {
    const state = operations.get(operationKey);
    if (!state) {
      return;
    }

    for (const tool of state.providerTools.values()) {
      if (!tool.ended) {
        tool.span.end();
      }
    }
    operations.delete(operationKey);
    const keys = operationKeysByCallId.get(state.callId);
    if (!keys) {
      return;
    }

    const index = keys.indexOf(operationKey);
    if (index >= 0) {
      keys.splice(index, 1);
    }
    if (keys.length === 0) {
      operationKeysByCallId.delete(state.callId);
    }
  };

  const explicitOperationKey = (event: unknown): string | undefined => {
    if (!isObject(event)) {
      return undefined;
    }

    const key = (event as { [AI_SDK_V7_OPERATION_KEY]?: unknown })[
      AI_SDK_V7_OPERATION_KEY
    ];
    return typeof key === "string" ? key : undefined;
  };

  const createOperationKey = (
    event: AISDKV7OperationEvent,
    operationName: string,
  ): string => {
    const explicit = explicitOperationKey(event);
    if (explicit) {
      return explicit;
    }

    if (operationName === "WorkflowAgent.stream") {
      workflowAgentOperationCounter += 1;
      return `${event.callId}:${workflowAgentOperationCounter}`;
    }

    return event.callId;
  };

  const operationKeyForCallId = (
    callId: string,
    mode: "active" | "finish" = "active",
  ): string | undefined => {
    const keys = operationKeysByCallId.get(callId);
    if (!keys || keys.length === 0) {
      return operations.has(callId) ? callId : undefined;
    }

    if (keys.length === 1) {
      return keys[0];
    }

    const wrapperSpan = currentWorkflowAgentWrapperSpan();
    if (wrapperSpan?.spanId) {
      const key = keys.find(
        (candidate) =>
          operations.get(candidate)?.span.spanId === wrapperSpan.spanId,
      );
      if (key) {
        return key;
      }
    }

    // Dispatcher instrumentation stamps an explicit key on every callback.
    // Direct registerTelemetry() usage has no callback boundary to carry one,
    // so overlapping operations with the same callId are best-effort.
    return callId === "workflow-agent" || mode === "active"
      ? keys[keys.length - 1]
      : keys[0];
  };

  const operationKeyFromEvent = (
    event: { callId?: unknown } | unknown,
    mode: "active" | "finish" = "active",
  ): string | undefined => {
    const explicit = explicitOperationKey(event);
    if (explicit && operations.has(explicit)) {
      return explicit;
    }

    if (isObject(event)) {
      const callId = (event as { callId?: unknown }).callId;
      if (typeof callId === "string") {
        const operationKey = operationKeyForCallId(callId, mode);
        if (operationKey) {
          return operationKey;
        }

        // Some direct WorkflowAgent telemetry callbacks use a child callId
        // instead of the operation's shared `workflow-agent` callId. Without
        // a dispatcher key, route these to the newest active workflow as a
        // deterministic best-effort fallback.
        const workflowAgentKeys = operationKeysByCallId.get("workflow-agent");
        if (workflowAgentKeys?.length) {
          return workflowAgentKeys[workflowAgentKeys.length - 1];
        }

        return callId === "workflow-agent" ? undefined : callId;
      }
    }

    const wrapperSpan = currentWorkflowAgentWrapperSpan();
    if (wrapperSpan?.spanId) {
      for (const [operationKey, state] of operations) {
        if (
          state.operationName === "WorkflowAgent.stream" &&
          state.span.spanId === wrapperSpan.spanId
        ) {
          return operationKey;
        }
      }
    }

    // WorkflowAgent uses this callId on the operation, but omits it from
    // tool start/end callbacks in @ai-sdk/workflow@1.0.x.
    const workflowAgentKeys = operationKeysByCallId.get("workflow-agent");
    if (workflowAgentKeys?.length) {
      return workflowAgentKeys[workflowAgentKeys.length - 1];
    }

    if (operations.size === 1) {
      return operations.keys().next().value;
    }

    return undefined;
  };

  const closeOpenChildSpans = (operationKey: string, error?: unknown): void => {
    for (const tool of operations.get(operationKey)?.providerTools.values() ??
      []) {
      if (!tool.ended) {
        if (error !== undefined) {
          tool.span.log({ error });
        }
        tool.span.end();
        tool.ended = true;
      }
    }
    const openModelSpans = modelSpans.get(operationKey);
    if (openModelSpans) {
      for (const span of openModelSpans) {
        if (error !== undefined) {
          logError(span, error);
        }
        span.end();
      }
      modelSpans.delete(operationKey);
    }

    const openObjectSpan = objectSpans.get(operationKey);
    if (openObjectSpan) {
      if (error !== undefined) {
        logError(openObjectSpan, error);
      }
      openObjectSpan.end();
      objectSpans.delete(operationKey);
    }

    for (const [embedCallId, embedState] of embedSpans) {
      if (embedState.operationKey === operationKey) {
        if (error !== undefined) {
          logError(embedState.span, error);
        }
        embedState.span.end();
        embedSpans.delete(embedCallId);
      }
    }

    const openRerankSpan = rerankSpans.get(operationKey);
    if (openRerankSpan) {
      if (error !== undefined) {
        logError(openRerankSpan, error);
      }
      openRerankSpan.end();
      rerankSpans.delete(operationKey);
    }

    for (const states of toolSpans.values()) {
      for (const toolState of states) {
        if (toolState.operationKey !== operationKey) {
          continue;
        }
        if (error === undefined && toolState.turnSpanId) {
          settleHarnessTool(toolState);
          continue;
        }
        if (error !== undefined) {
          logError(toolState.span, error);
        }
        if (!toolState.ended) {
          toolState.span.end();
          toolState.ended = true;
        }
        removeToolSpan(toolState);
      }
    }
  };

  const abortReasonFromEvent = (event: unknown): unknown => {
    if (isObject(event)) {
      const abortEvent = event as { error?: unknown; reason?: unknown };
      if (abortEvent.error !== undefined) {
        return abortEvent.error;
      }
      if (abortEvent.reason !== undefined) {
        return abortEvent.reason;
      }
    }

    return new Error("AI SDK operation aborted");
  };

  const shouldSkipTelemetryChildren = (state?: OperationState): boolean =>
    state?.operationName === "WorkflowAgent.stream" && !state.ownsSpan;

  const onObjectStepEnd = (
    event: Parameters<NonNullable<AISDKV7Telemetry["onObjectStepEnd"]>>[0],
  ) => {
    runSafely("onObjectStepEnd", () => {
      const operationKey = operationKeyFromEvent(event);
      const span = operationKey ? objectSpans.get(operationKey) : undefined;
      if (!operationKey || !span) {
        return;
      }

      // streamObject reports first-chunk latency from the model call start.
      const msToFirstChunk = event.msToFirstChunk;
      const state = operations.get(operationKey);
      if (
        state?.operationName === "streamObject" &&
        state.firstChunkTime === undefined &&
        typeof msToFirstChunk === "number"
      ) {
        state.firstChunkTime = state.startTime + msToFirstChunk / 1000;
      }

      const result = {
        ...event,
        text: event.objectText,
      } as AISDKResult;
      const metrics = extractTokenMetrics(result);
      if (typeof msToFirstChunk === "number") {
        metrics.time_to_first_token = msToFirstChunk / 1000;
      }
      span.log({
        ...(shouldRecordOutputs(event)
          ? {
              output: withCurrent(span, () =>
                processAISDKOutput(
                  result,
                  DEFAULT_DENY_OUTPUT_PATHS,
                  undefined,
                  state?.modelId ?? event.modelId,
                ),
              ),
            }
          : {}),
        metrics,
        metadata: {
          ...aiSDKServiceTierMetadata(event.providerMetadata, "served"),
          ...vercelAutoRoutingMetadata(
            event.providerMetadata?.gateway,
            state?.modelId ?? event.modelId,
          ),
        },
      });
      span.end();
      objectSpans.delete(operationKey);
    });
  };

  const onEmbedEnd = (
    event: Parameters<NonNullable<AISDKV7Telemetry["onEmbedEnd"]>>[0],
  ) => {
    runSafely("onEmbedEnd", () => {
      const state = embedSpans.get(event.embedCallId);
      if (!state) {
        return;
      }

      const result = {
        ...event,
        embeddings: event.embeddings,
      } as AISDKEmbeddingResult;
      state.span.log({
        ...(shouldRecordOutputs(event)
          ? {
              output: processAISDKEmbeddingOutput(
                result,
                DEFAULT_DENY_OUTPUT_PATHS,
              ),
            }
          : {}),
        metrics: extractTokenMetrics(result),
      });
      state.span.end();
      embedSpans.delete(event.embedCallId);
    });
  };

  const onRerankEnd = (
    event: Parameters<NonNullable<AISDKV7Telemetry["onRerankEnd"]>>[0],
  ) => {
    runSafely("onRerankEnd", () => {
      const operationKey = operationKeyFromEvent(event);
      const span = operationKey ? rerankSpans.get(operationKey) : undefined;
      if (!operationKey || !span) {
        return;
      }

      const result = {
        ranking: event.ranking?.map((entry) => ({
          originalIndex: entry.index,
          score: entry.relevanceScore,
        })),
      } as AISDKRerankResult;
      span.log({
        ...(shouldRecordOutputs(event)
          ? {
              output: processAISDKRerankOutput(
                result,
                DEFAULT_DENY_OUTPUT_PATHS,
              ),
            }
          : {}),
      });
      span.end();
      rerankSpans.delete(operationKey);
    });
  };

  const onEnd = (
    event: Parameters<NonNullable<AISDKV7Telemetry["onEnd"]>>[0],
  ) => {
    runSafely("onEnd", () => {
      const operationKey = operationKeyFromEvent(event, "finish");
      const state = operationKey ? operations.get(operationKey) : undefined;
      if (!state) {
        return;
      }
      logToolModelOutputs(state, event);
      if (!state.ownsSpan && !state.thinkRun) {
        deleteOperation(state.operationKey);
        return;
      }

      if (state.operationName === "extract") {
        const result = event as AISDKV7OperationEvent & AISDKExtractionResult;
        state.span.log({
          ...(state.recordOutputs !== false && shouldRecordOutputs(event)
            ? {
                output: processAISDKExtractionOutput(
                  result,
                  DEFAULT_DENY_OUTPUT_PATHS,
                ),
              }
            : {}),
          metrics: extractTokenMetrics(result),
          metadata: extractionResultMetadata(result),
        });
        state.span.end();
        deleteOperation(state.operationKey);
        return;
      }

      if (state.operationName === "evaluate") {
        const { output, ...resultLog } = processAISDKDecisionResult(
          event as AISDKV7OperationEvent & AISDKEvaluationResult,
          { modelId: event.modelId ?? "", provider: event.provider ?? "" },
          DEFAULT_DENY_OUTPUT_PATHS,
        );
        state.span.log({
          ...resultLog,
          ...(state.recordOutputs !== false && shouldRecordOutputs(event)
            ? { output }
            : {}),
        });
        state.span.end();
        deleteOperation(state.operationKey);
        return;
      }

      const result = finishResult(event, state.operationName);
      const metrics: Record<string, number> =
        state.hadModelChild && !state.thinkRun
          ? {}
          : extractTokenMetrics(result);
      const timeToFirstToken =
        state.operationName === "WorkflowAgent.stream"
          ? undefined
          : extractTimeToFirstToken(result, state);
      if (timeToFirstToken !== undefined) {
        metrics.time_to_first_token = timeToFirstToken;
      }

      if (state.thinkRun) {
        state.thinkRun.finishTelemetry(
          state.recordOutputs !== false && shouldRecordOutputs(event)
            ? result
            : undefined,
          metrics,
        );
        deleteOperation(state.operationKey);
        return;
      }

      state.span.log({
        ...(shouldRecordOutputs(event)
          ? {
              output: withCurrent(state.span, () =>
                applyAISDKToolModelOutputs(
                  finishOutput(result, state.operationName, state.modelId),
                  aiSDKModelOutputToolNames(state.tools),
                ),
              ),
            }
          : {}),
        metrics,
      });
      state.span.end({
        endTime: state.durableReplay ? workflowEventTime(event) : undefined,
      });
      deleteOperation(state.operationKey);
    });
  };

  const onTypedStart = (
    event: AISDKV7OperationEvent,
    operationName: "extract" | "evaluate",
    input: () => unknown,
  ) => {
    runSafely(operationName, () => {
      const operationKey = createOperationKey(event, operationName);
      const span = startSpan(
        withSpanInstrumentationName(
          {
            name: operationName,
            spanAttributes: {
              type:
                operationName === "extract"
                  ? SpanTypeAttribute.EXTRACTION
                  : "question",
            },
            event: {
              ...(shouldRecordInputs(event) ? { input: input() } : {}),
              metadata: {
                ...createAISDKIntegrationMetadata(),
                ...(operationName === "extract"
                  ? serializeModelWithProvider({
                      modelId: event.modelId,
                      provider: event.provider,
                    })
                  : { model: event.modelId, provider: event.provider }),
              },
            },
          },
          INSTRUMENTATION_NAMES.AI_SDK,
        ),
      );
      registerOperation({
        callId: event.callId,
        operationKey,
        operationName,
        ownsSpan: true,
        span,
        hadModelChild: false,
        loggedInput: shouldRecordInputs(event),
        startTime: getCurrentUnixTimestamp(),
        providerTools: new Map(),
        recordInputs: event.recordInputs,
        recordOutputs: event.recordOutputs,
      });
    });
  };

  // Keep question span names stable across the evaluate -> decide rename.
  const onDecisionStart = (event: AISDKV7DecisionStartEvent) =>
    onTypedStart(event, "evaluate", () => processAISDKDecisionInput(event));

  return {
    // Without a signing key, stay a non-durable integration. The workflow then
    // reports the whole run to it, instead of only separate model calls.
    get experimental_durable() {
      return canSignTraceContext()
        ? {
            captureContext: (event: AISDKV7OperationEvent) =>
              captureWorkflowContext(
                event,
                operationNameFromId(event.operationId),
              ),
          }
        : undefined;
    },
    experimental_onExtractStart: (event: AISDKV7ExtractionStartEvent) =>
      onTypedStart(event, "extract", () => processAISDKExtractionInput(event)),
    experimental_onExtractEnd: onEnd,
    [BRAINTRUST_AI_SDK_V7_TELEMETRY]: true,
    experimental_onEvaluateStart: onDecisionStart,
    experimental_onEvaluateEnd: onEnd,
    experimental_onDecideStart: onDecisionStart,
    experimental_onDecideEnd: onEnd,
    onStart(event) {
      runSafely("onStart", () => {
        const operationName = operationNameFromId(event.operationId);
        const workflowAgent = operationName === "WorkflowAgent.stream";
        let thinkRun =
          operationName === "streamText"
            ? currentCloudflareThinkRun()
            : undefined;
        if (
          thinkRun &&
          !thinkRun.startTelemetry(
            shouldRecordInputs(event)
              ? processAISDKCallInput(operationInput(event, operationName))
                  .input
              : undefined,
            metadataFromEvent(event),
          )
        ) {
          thinkRun = undefined;
        }
        const parent = currentSpan();
        const wrapperSpan = workflowAgent
          ? currentWorkflowAgentWrapperSpan()
          : (thinkRun?.span ??
            (pendingAISDKWrapperSpans.delete(parent) ? parent : undefined));
        const ownsSpan = !wrapperSpan;
        const harnessTurnParent = currentHarnessTurnParent();
        const durableParent =
          ownsSpan && event.durableContext?.phase === "replay"
            ? workflowParentFromContext(event.durableContext.run, event.callId)
            : undefined;
        const span = durableParent
          ? _internalResumeSpan({ exported: durableParent })
          : ownsSpan
            ? harnessTurnParent
              ? startHarnessTurnChildSpan(
                  harnessTurnParent,
                  withSpanInstrumentationName(
                    {
                      name: operationName,
                      spanAttributes: { type: SpanTypeAttribute.FUNCTION },
                    },
                    INSTRUMENTATION_NAMES.AI_SDK,
                  ),
                )
              : startSpan(
                  withSpanInstrumentationName(
                    {
                      name: operationName,
                      spanAttributes: { type: SpanTypeAttribute.FUNCTION },
                    },
                    INSTRUMENTATION_NAMES.AI_SDK,
                  ),
                )
            : wrapperSpan;
        const operationKey = createOperationKey(event, operationName);

        registerOperation({
          callId: event.callId,
          hadModelChild: !!durableParent,
          durableReplay: !!durableParent,
          harnessTurnParent,
          loggedInput: false,
          operationName,
          operationKey,
          ownsSpan,
          thinkRun,
          span,
          startTime: getCurrentUnixTimestamp(),
          providerTools: new Map(),
          recordInputs: event.recordInputs,
          recordOutputs: event.recordOutputs,
          modelCallProviderOptions: event.providerOptions,
          modelId: event.modelId,
          tools: (event as { tools?: unknown }).tools,
        });

        if (!ownsSpan) {
          return;
        }

        if (harnessTurnParent) {
          const state = operations.get(operationKey);
          // Close work that a suspended Harness turn never reports as done.
          onHarnessTurnSettled(harnessTurnParent, () => {
            if (!state || operations.get(operationKey) !== state) {
              return;
            }
            closeOpenChildSpans(operationKey);
            span.end();
            deleteOperation(operationKey);
          });
        }

        const replayStart = durableParent
          ? workflowEventTime(event)
          : undefined;
        if (replayStart !== undefined)
          span.log({ metrics: { start: replayStart } });
        let metadata = metadataFromEvent(event);
        const logPayload: {
          input?: unknown;
          metadata: Record<string, unknown>;
        } = { metadata };

        const workflowAgentCallInput = workflowAgent
          ? operationInput(event, operationName)
          : undefined;
        if (workflowAgentCallInput) {
          metadata = {
            ...metadata,
            ...extractWorkflowMetadataFromCallParams(workflowAgentCallInput),
          };
          logPayload.metadata = metadata;
        }

        if (shouldRecordInputs(event)) {
          const callInput =
            workflowAgentCallInput ?? operationInput(event, operationName);
          const { input, outputPromise } = withCurrent(span, () =>
            workflowAgent
              ? processAISDKWorkflowAgentCallInput(callInput)
              : processAISDKCallInput(callInput),
          );
          logPayload.input = input;
          const state = operations.get(operationKey);
          if (state) {
            state.loggedInput = hasPromptLikeInput(input);
          }
          if (
            outputPromise &&
            !workflowAgent &&
            input &&
            typeof input === "object"
          ) {
            outputPromise
              .then((resolvedData) => {
                span.log({
                  input: {
                    ...(input as Record<string, unknown>),
                    ...resolvedData,
                  },
                });
              })
              .catch(() => {
                // Keep the placeholder response_format if async resolution fails.
              });
          }
        }

        span.log(logPayload);
      });
    },

    onStepStart(event) {
      runSafely("onStepStart", () => {
        const operationKey = operationKeyFromEvent(event);
        const state = operationKey ? operations.get(operationKey) : undefined;
        if (state) state.modelCallProviderOptions = event.providerOptions;
      });
    },

    onStepError(event) {
      runSafely("onStepError", () => {
        const key = operationKeyFromEvent(event);
        const span = key ? shiftModelSpan(modelSpans, key) : undefined;
        if (span) {
          logError(span, event.error);
          span.end();
        }
      });
    },

    onLanguageModelCallStart(event) {
      runSafely("onLanguageModelCallStart", () => {
        const operationKey = operationKeyFromEvent(event);
        const state = operationKey ? operations.get(operationKey) : undefined;
        if (shouldSkipTelemetryChildren(state)) {
          return;
        }
        if (state && event.modelId) state.modelId = event.modelId;
        const operationName = state?.operationName ?? "generateText";
        const callInput = operationInput(event, operationName);
        const workflowAgent = operationName === "WorkflowAgent.stream";
        const processInput = () =>
          shouldRecordInputs(event) && workflowAgent
            ? processAISDKWorkflowAgentModelCallInput(callInput).input
            : shouldRecordInputs(event)
              ? processAISDKCallInput(callInput).input
              : undefined;
        const processedInput = state
          ? withCurrent(state.span, processInput)
          : processInput();
        if (
          workflowAgent &&
          state?.ownsSpan &&
          !state.loggedInput &&
          hasPromptLikeInput(processedInput)
        ) {
          state.span.log({
            input: processedInput,
            metadata: {
              ...metadataFromEvent(event),
              ...extractWorkflowMetadataFromCallParams(callInput),
            },
          });
          state.loggedInput = true;
        }
        const openSpans = operationKey
          ? modelSpans.get(operationKey)
          : undefined;
        if (operationKey && openSpans) {
          for (const span of openSpans) {
            span.end();
          }
          modelSpans.delete(operationKey);
        }

        const durableParent =
          event.durableContext?.phase === "live"
            ? workflowParentFromContext(event.durableContext.run, event.callId)
            : undefined;
        const span = startChildSpan(
          operationKey ?? event.callId,
          operationName === "streamText" ? "doStream" : "doGenerate",
          SpanTypeAttribute.LLM,
          {
            ...(shouldRecordInputs(event)
              ? {
                  input: processedInput,
                }
              : {}),
            metadata: {
              ...(workflowAgent
                ? {
                    ...metadataFromEvent(event),
                    ...extractWorkflowMetadataFromCallParams(callInput),
                  }
                : metadataFromEvent(event)),
              ...aiSDKServiceTierMetadata(
                event.providerOptions ?? state?.modelCallProviderOptions,
                "requested",
                event.provider,
                event.modelId,
              ),
            },
          },
          durableParent,
        );
        const spanKey = operationKey ?? event.callId;
        const spans = modelSpans.get(spanKey) ?? [];
        spans.push(span);
        modelSpans.set(spanKey, spans);
      });
    },

    onLanguageModelCallEnd(event) {
      runSafely("onLanguageModelCallEnd", () => {
        const operationKey = operationKeyFromEvent(event);
        const state = operationKey ? operations.get(operationKey) : undefined;
        if (shouldSkipTelemetryChildren(state)) {
          return;
        }
        // Capture provider tools that have no execution callbacks. Newer
        // Harness releases report them through both callbacks and model parts.
        // Timestamps describe when we observe these parts, not server runtime.
        if (state && Array.isArray(event.content)) {
          for (const part of event.content) {
            if (
              !isObject(part) ||
              part.providerExecuted !== true ||
              typeof part.toolCallId !== "string" ||
              typeof part.toolName !== "string" ||
              typeof part.type !== "string" ||
              !["tool-call", "tool-result", "tool-error"].includes(part.type)
            ) {
              continue;
            }
            const toolPart = part as AISDKV7ProviderToolPart;
            if (state.toolExecutionIds?.has(toolPart.toolCallId)) {
              continue;
            }
            let tool = state.providerTools.get(toolPart.toolCallId);
            if (tool?.ended) {
              continue;
            }
            if (!tool) {
              tool = {
                span: startChildSpan(
                  state.operationKey,
                  toolPart.toolName,
                  SpanTypeAttribute.TOOL,
                  {
                    metadata: {
                      ...createAISDKIntegrationMetadata(),
                      toolCallId: toolPart.toolCallId,
                      toolName: toolPart.toolName,
                      providerExecuted: true,
                    },
                  },
                  state.harnessTurnParent,
                ),
                ended: false,
              };
              state.providerTools.set(toolPart.toolCallId, tool);
            }
            if (
              state.recordInputs !== false &&
              shouldRecordInputs(event) &&
              toolPart.input !== undefined
            ) {
              tool.span.log({ input: toolPart.input });
            }
            if (toolPart.type === "tool-call") {
              continue;
            }
            if (toolPart.type === "tool-error") {
              tool.span.log({ error: toolPart.error });
            } else if (
              state.recordOutputs !== false &&
              shouldRecordOutputs(event)
            ) {
              tool.span.log({ output: toolPart.output });
            }
            tool.span.end();
            tool.ended = true;
          }
        }
        const span = operationKey
          ? shiftModelSpan(modelSpans, operationKey)
          : undefined;
        if (!span) {
          return;
        }

        // Measured by the AI SDK from the start of this model call, so it
        // stays accurate when durable workflows replay callbacks later.
        const timeToFirstOutputMs = safePerformance(event)?.timeToFirstOutputMs;
        if (
          state?.operationName === "streamText" &&
          state.firstChunkTime === undefined &&
          typeof timeToFirstOutputMs === "number"
        ) {
          state.firstChunkTime = state.startTime + timeToFirstOutputMs / 1000;
        }

        const result = {
          ...event,
          response: event.responseId ? { id: event.responseId } : undefined,
        } as AISDKResult;
        const metrics = extractTokenMetrics(result);
        if (typeof timeToFirstOutputMs === "number") {
          metrics.time_to_first_token = timeToFirstOutputMs / 1000;
        }
        span.log({
          ...(shouldRecordOutputs(event)
            ? {
                output: withCurrent(span, () =>
                  processAISDKOutput(
                    result,
                    DEFAULT_DENY_OUTPUT_PATHS,
                    undefined,
                    state?.modelId ?? event.modelId,
                  ),
                ),
              }
            : {}),
          metrics,
          metadata: {
            ...aiSDKServiceTierMetadata(event.providerMetadata, "served"),
            ...vercelAutoRoutingMetadata(
              event.providerMetadata?.gateway,
              state?.modelId ?? event.modelId,
            ),
          },
        });
        span.end();
      });
    },

    onObjectStepStart(event) {
      runSafely("onObjectStepStart", () => {
        const operationKey = operationKeyFromEvent(event);
        const state = operationKey ? operations.get(operationKey) : undefined;
        if (shouldSkipTelemetryChildren(state)) {
          return;
        }
        if (state && event.modelId) state.modelId = event.modelId;
        const openSpan = operationKey
          ? objectSpans.get(operationKey)
          : undefined;
        if (operationKey && openSpan) {
          openSpan.end();
          objectSpans.delete(operationKey);
        }

        const span = startChildSpan(
          operationKey ?? event.callId,
          state?.operationName === "streamObject" ? "doStream" : "doGenerate",
          SpanTypeAttribute.LLM,
          {
            ...(shouldRecordInputs(event)
              ? {
                  input: {
                    prompt: event.promptMessages,
                  },
                }
              : {}),
            metadata: {
              ...metadataFromEvent(event),
              ...aiSDKServiceTierMetadata(
                event.providerOptions ?? state?.modelCallProviderOptions,
                "requested",
                event.provider,
                event.modelId,
              ),
            },
          },
        );
        objectSpans.set(operationKey ?? event.callId, span);
      });
    },

    onObjectStepEnd,

    onEmbedStart(event) {
      runSafely("onEmbedStart", () => {
        const operationKey = operationKeyFromEvent(event);
        const state = operationKey ? operations.get(operationKey) : undefined;
        if (shouldSkipTelemetryChildren(state)) {
          return;
        }
        for (const [embedCallId, embedState] of embedSpans) {
          if (
            embedState.operationKey === operationKey &&
            (state?.operationName === "embed" ||
              embedState.values === event.values)
          ) {
            embedState.span.end();
            embedSpans.delete(embedCallId);
          }
        }

        const span = startChildSpan(
          operationKey ?? event.callId,
          "doEmbed",
          SpanTypeAttribute.LLM,
          {
            ...(shouldRecordInputs(event)
              ? {
                  input: {
                    values: event.values,
                  },
                }
              : {}),
            metadata: metadataFromEvent(event),
          },
        );
        embedSpans.set(event.embedCallId, {
          operationKey: operationKey ?? event.callId,
          span,
          values: event.values,
        });
      });
    },

    onEmbedEnd,

    onRerankStart(event) {
      runSafely("onRerankStart", () => {
        const operationKey = operationKeyFromEvent(event);
        const state = operationKey ? operations.get(operationKey) : undefined;
        if (shouldSkipTelemetryChildren(state)) {
          return;
        }
        const openSpan = operationKey
          ? rerankSpans.get(operationKey)
          : undefined;
        if (operationKey && openSpan) {
          openSpan.end();
          rerankSpans.delete(operationKey);
        }

        const span = startChildSpan(
          operationKey ?? event.callId,
          "doRerank",
          SpanTypeAttribute.LLM,
          {
            ...(shouldRecordInputs(event)
              ? {
                  input: {
                    documents: event.documents,
                    query: event.query,
                    topN: event.topN,
                  },
                }
              : {}),
            metadata: metadataFromEvent(event),
          },
        );
        rerankSpans.set(operationKey ?? event.callId, span);
      });
    },

    onRerankEnd,

    onToolExecutionStart(event) {
      runSafely("onToolExecutionStart", () => {
        const operationKey = operationKeyFromEvent(event);
        const state = operationKey ? operations.get(operationKey) : undefined;
        if (shouldSkipTelemetryChildren(state)) {
          return;
        }
        const toolCallId = event.toolCall.toolCallId;
        if (!operationKey || !toolCallId) {
          return;
        }
        if (state) {
          (state.toolExecutionIds ??= new Set()).add(toolCallId);
        }

        const span = startChildSpan(
          operationKey,
          event.toolCall.toolName || "tool",
          SpanTypeAttribute.TOOL,
          {
            ...(shouldRecordInputs(event)
              ? {
                  input: event.toolCall.input,
                }
              : {}),
            metadata: {
              ...createAISDKIntegrationMetadata(),
              toolCallId,
              ...(typeof event.toolCall.toolName === "string"
                ? { toolName: event.toolCall.toolName }
                : {}),
            },
          },
          state?.harnessTurnParent,
          state?.durableReplay ? workflowEventTime(event) : undefined,
        );
        (span as AISDKToolSpan)[AI_SDK_TOOL_CALL_ID] = toolCallId;
        (span as AISDKToolSpan)[AI_SDK_TOOL_CAPTURE] = {
          recordInputs: shouldRecordInputs(event),
          recordOutputs: shouldRecordOutputs(event),
        };
        const toolState: ToolSpanState = {
          operationKey,
          span,
          toolCallId,
          turnSpanId: harnessTurnSpanId(state?.harnessTurnParent),
        };
        toolSpans.set(toolCallId, [
          ...(toolSpans.get(toolCallId) ?? []),
          toolState,
        ]);
        if (state?.harnessTurnParent) {
          onHarnessTurnSettled(state.harnessTurnParent, () =>
            settleHarnessTool(toolState),
          );
        }
      });
    },

    onToolExecutionEnd(event) {
      runSafely("onToolExecutionEnd", () => {
        const toolCallId = event.toolCall.toolCallId;
        // A suspended Harness tool can finish in a continuation operation.
        const operationKey = operationKeyFromEvent(event);
        const state = toolCallId
          ? findToolSpan(toolCallId, operationKey)
          : undefined;
        if (!toolCallId || !state) {
          return;
        }
        const operation = operationKey
          ? operations.get(operationKey)
          : undefined;
        if (operation) {
          (operation.toolExecutionIds ??= new Set()).add(toolCallId);
        }

        const toolOutput = event.toolOutput;
        const workflowToolError =
          (event as { success?: unknown }).success === false && "error" in event
            ? (event as { error?: unknown }).error
            : undefined;

        if (
          toolOutput?.type === "tool-error" ||
          workflowToolError !== undefined
        ) {
          const error = toolOutput?.error ?? workflowToolError;
          state.span.log({
            error: error instanceof Error ? error.message : String(error),
            metrics:
              typeof event.durationMs === "number"
                ? { duration_ms: event.durationMs }
                : {},
          });
        } else {
          const output =
            toolOutput && "output" in toolOutput
              ? toolOutput.output
              : (event as { output?: unknown }).output;
          const metrics =
            typeof event.durationMs === "number"
              ? { duration_ms: event.durationMs }
              : {};
          const operation = operations.get(state.operationKey);
          const tool = toolFromTools(operation?.tools, event.toolCall.toolName);
          // The model only sees the toModelOutput result. Log it from the
          // SDK's tool messages when the operation ends instead of logging
          // the raw result or invoking user code again.
          const deferOutput =
            shouldRecordOutputs(event) &&
            operation !== undefined &&
            hasAISDKToolModelOutput(tool);
          if (deferOutput) {
            (operation.modelOutputToolSpans ??= new Map()).set(
              toolCallId,
              state.span,
            );
          }
          state.span.log({
            ...(shouldRecordOutputs(event) && !deferOutput ? { output } : {}),
            metrics,
          });
        }
        if (state.ended) {
          // Closed when its suspended turn settled. Span.end() keeps the first
          // timestamp, so extend the end metric explicitly.
          state.span.log({ metrics: { end: getCurrentUnixTimestamp() } });
        } else {
          state.span.end({
            endTime: operation?.durableReplay
              ? workflowEventTime(event)
              : undefined,
          });
          state.ended = true;
        }
        removeToolSpan(state);
      });
    },

    onChunk(event) {
      runSafely("onChunk", () => {
        const callId = event.chunk?.callId;
        if (!callId) {
          return;
        }
        const operationKey = operationKeyForCallId(callId);
        const state = operationKey ? operations.get(operationKey) : undefined;
        if (operationKey) {
          const spans = modelSpans.get(operationKey);
          const span =
            spans?.[spans.length - 1] ?? objectSpans.get(operationKey);
          const metadata = aiSDKServiceTierMetadata(
            event.chunk?.providerMetadata,
            "served",
          );
          if (span && Object.keys(metadata).length) span.log({ metadata });
        }
        if (!state || state.firstChunkTime !== undefined) {
          return;
        }
        state.firstChunkTime = getCurrentUnixTimestamp();
      });
    },

    onEnd,

    onAbort(event) {
      runSafely("onAbort", () => {
        const operationKey = operationKeyFromEvent(event, "finish");
        const state = operationKey ? operations.get(operationKey) : undefined;
        const error = abortReasonFromEvent(event);
        if (!operationKey || !state) {
          if (operationKey) closeOpenChildSpans(operationKey, error);
          currentCloudflareThinkRun()?.finishTelemetry(undefined, {}, error);
          return;
        }

        closeOpenChildSpans(operationKey, error);
        if (state.ownsSpan) {
          logError(state.span, error);
          state.span.end({
            endTime: state.durableReplay ? workflowEventTime(event) : undefined,
          });
        }
        state.thinkRun?.finishTelemetry(undefined, {}, error);
        deleteOperation(operationKey);
      });
    },

    onError(event) {
      runSafely("onError", () => {
        const errorEvent = isObject(event)
          ? (event as { callId?: unknown; error?: unknown })
          : {};
        const operationKey = operationKeyFromEvent(errorEvent, "finish");
        const state = operationKey ? operations.get(operationKey) : undefined;
        const error = errorEvent.error ?? event;
        if (!operationKey || !state) {
          if (operationKey) closeOpenChildSpans(operationKey, error);
          // Prompt validation can fail before streamText emits onStart.
          currentCloudflareThinkRun()?.finishTelemetry(undefined, {}, error);
          return;
        }

        closeOpenChildSpans(operationKey, error);
        if (state.ownsSpan) {
          logError(state.span, error);
          state.span.end({
            endTime: state.durableReplay ? workflowEventTime(event) : undefined,
          });
        }
        state.thinkRun?.finishTelemetry(undefined, {}, error);
        deleteOperation(operationKey);
      });
    },

    // Run the provider call inside its model span, so a Braintrust-wrapped
    // model reuses that span instead of logging the same call again.
    executeLanguageModelCall({ execute, ...event }) {
      const operationKey = operationKeyFromEvent(event);
      const spans = operationKey ? modelSpans.get(operationKey) : undefined;
      const span = spans?.[spans.length - 1];
      return span ? runAISDKTelemetryModelCall(span, execute) : execute();
    },

    executeTool({ toolCallId, execute, ...event }) {
      const state = findToolSpan(toolCallId, operationKeyFromEvent(event));
      return state ? withCurrent(state.span, () => execute()) : execute();
    },
  } satisfies AISDKV7Telemetry & { [BRAINTRUST_AI_SDK_V7_TELEMETRY]: true };
}

function toolFromTools(tools: unknown, toolName: unknown): unknown {
  return isObjectOrArray(tools) && typeof toolName === "string"
    ? Object.getOwnPropertyDescriptor(tools, toolName)?.value
    : undefined;
}

function logToolModelOutputs(state: OperationState, result: unknown): void {
  if (!state.modelOutputToolSpans) {
    return;
  }
  const modelOutputs = collectAISDKToolModelOutputs(
    result,
    aiSDKModelOutputToolNames(state.tools),
  );
  for (const [toolCallId, span] of state.modelOutputToolSpans) {
    if (modelOutputs.has(toolCallId)) {
      span.log({ output: modelOutputs.get(toolCallId) });
    }
  }
  state.modelOutputToolSpans = undefined;
}

function shouldRecordInputs(event: AISDKV7TelemetryOptions): boolean {
  return event.recordInputs !== false;
}

function shouldRecordOutputs(event: AISDKV7TelemetryOptions): boolean {
  return event.recordOutputs !== false;
}

function hasPromptLikeInput(input: unknown): boolean {
  if (!isObject(input)) {
    return false;
  }

  return input.prompt !== undefined || input.messages !== undefined;
}

function operationNameFromId(operationId: string | undefined): string {
  if (operationId === "ai.workflowAgent.stream") {
    return "WorkflowAgent.stream";
  }

  return operationId?.startsWith("ai.")
    ? operationId.slice("ai.".length)
    : operationId || "ai-sdk";
}

function modelFromEvent(event: {
  modelId?: string;
  provider?: string;
}): AISDKModel | undefined {
  return event.modelId
    ? {
        modelId: event.modelId,
        ...(event.provider ? { provider: event.provider } : {}),
      }
    : undefined;
}

function metadataFromEvent(
  event: AISDKV7TelemetryOptions & { modelId?: string; provider?: string },
): Record<string, unknown> {
  const metadata = createAISDKIntegrationMetadata();
  const { model, provider } = serializeModelWithProvider(modelFromEvent(event));
  if (model) {
    metadata.model = model;
  }
  if (provider) {
    metadata.provider = provider;
  }
  if (typeof event.functionId === "string") {
    metadata.functionId = event.functionId;
  }
  return metadata;
}

function operationInput(
  event: AISDKV7OperationEvent | AISDKV7LanguageModelCallStartEvent,
  operationName: string,
): AISDKCallParams {
  if (operationName === "embed") {
    return {
      model: modelFromEvent(event),
      value: (event as { value?: unknown }).value,
    };
  }

  if (operationName === "embedMany") {
    return {
      model: modelFromEvent(event),
      values: Array.isArray((event as { value?: unknown }).value)
        ? ((event as { value?: unknown[] }).value ?? [])
        : undefined,
    };
  }

  if (operationName === "rerank") {
    return {
      model: modelFromEvent(event),
      documents: (event as { documents?: unknown[] }).documents,
      query: (event as { query?: string }).query,
      topN: (event as { topN?: number }).topN,
    };
  }

  return {
    model: modelFromEvent(event),
    instructions: event.instructions,
    system: event.system,
    prompt: event.prompt,
    messages: event.messages,
    tools: event.tools,
    toolChoice: event.toolChoice,
    activeTools: event.activeTools,
    output: event.output,
    schema: event.schema,
    schemaName: event.schemaName,
    schemaDescription: event.schemaDescription,
    maxOutputTokens: event.maxOutputTokens,
    temperature: event.temperature,
    topP: event.topP,
    topK: event.topK,
    presencePenalty: event.presencePenalty,
    frequencyPenalty: event.frequencyPenalty,
    seed: event.seed,
    maxRetries: event.maxRetries,
    headers: event.headers,
    providerOptions: event.providerOptions,
  } as AISDKCallParams;
}

function shiftModelSpan(
  modelSpans: Map<string, Span[]>,
  callId: string,
): Span | undefined {
  const spans = modelSpans.get(callId);
  const span = spans?.shift();
  if (spans && spans.length === 0) {
    modelSpans.delete(callId);
  }
  return span;
}

function finishResult(
  event: AISDKV7OperationEvent,
  operationName: string,
): AISDKResult | AISDKEmbeddingResult | AISDKRerankResult {
  if (operationName === "embed") {
    return {
      ...event,
      embedding: (event as { embedding?: unknown }).embedding,
    } as AISDKEmbeddingResult;
  }

  if (operationName === "embedMany") {
    return {
      ...event,
      embeddings: (event as { embedding?: unknown }).embedding,
    } as AISDKEmbeddingResult;
  }

  if (operationName === "rerank") {
    return event as AISDKRerankResult;
  }

  return event as AISDKResult;
}

function extractTimeToFirstToken(
  result: AISDKResult | AISDKEmbeddingResult | AISDKRerankResult,
  state: OperationState,
): number | undefined {
  if (state.firstChunkTime !== undefined) {
    return state.firstChunkTime - state.startTime;
  }

  const performanceCandidates = [
    safePerformance(result),
    safePerformance((result as { finalStep?: unknown }).finalStep),
    ...(Array.isArray((result as { steps?: unknown }).steps)
      ? ((result as { steps: unknown[] }).steps ?? []).map(safePerformance)
      : []),
  ];

  for (const performance of performanceCandidates) {
    const timeToFirstOutputMs = performance?.timeToFirstOutputMs;
    if (typeof timeToFirstOutputMs === "number") {
      return timeToFirstOutputMs / 1000;
    }
  }

  return undefined;
}

function safePerformance(
  value: unknown,
): { timeToFirstOutputMs?: unknown } | undefined {
  if (!isObject(value)) {
    return undefined;
  }

  const performance = (value as { performance?: unknown }).performance;
  return isObject(performance)
    ? (performance as { timeToFirstOutputMs?: unknown })
    : undefined;
}

function finishOutput(
  result: AISDKResult | AISDKEmbeddingResult | AISDKRerankResult,
  operationName: string,
  requestedModel?: string,
): unknown {
  if (operationName === "embed" || operationName === "embedMany") {
    return processAISDKEmbeddingOutput(
      result as AISDKEmbeddingResult,
      DEFAULT_DENY_OUTPUT_PATHS,
    );
  }

  if (operationName === "rerank") {
    return processAISDKRerankOutput(
      result as AISDKRerankResult,
      DEFAULT_DENY_OUTPUT_PATHS,
    );
  }

  return processAISDKOutput(
    result,
    DEFAULT_DENY_OUTPUT_PATHS,
    undefined,
    requestedModel,
  );
}
