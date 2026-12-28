import {
  applyVercelAutoRoutingCost,
  vercelAutoRoutingMetadata,
} from "./vercel-ai-gateway";
import { serviceTierMetadata } from "../core/service-tier";
import type { Span } from "../../logger/core";
import { omitMediaData } from "../../wrappers/attachment-utils";
import { toLoggedError } from "../core";
import { isAsyncIterable, patchStreamIfNeeded } from "../core/stream-patcher";
import {
  _internalCaptureAttachmentsEnabled,
  Attachment,
  startSpan as startBaseSpan,
  withCurrent,
} from "../../logger/core";
import {
  INSTRUMENTATION_NAMES,
  withSpanInstrumentationName,
} from "../../span-origin";

import { traceStreamingCall } from "../core/tracing";
import { observeResult, runInstrumentation } from "../core/observe-result";

import {
  SpanTypeAttribute,
  isObject,
  isPromiseLike,
} from "../../../util/index";
import { debugLogger } from "../../debug-logger";
import { filterFrom, getCurrentUnixTimestamp } from "../../util";
import type {
  AnthropicBase64Source,
  AnthropicCitation,
  AnthropicCreateParams,
  AnthropicInputMessage,
  AnthropicMessage,
  AnthropicMessageStream,
  AnthropicOutputContentBlock,
  AnthropicSessionContentBlock,
  AnthropicSessionEvent,
  AnthropicSessionEventStream,
  AnthropicSessionMessageEvent,
  AnthropicSessionModelRequestEndEvent,
  AnthropicSessionModelUsage,
  AnthropicSessionToolResultEvent,
  AnthropicSessionToolUseEvent,
  AnthropicStreamEvent,
  AnthropicToolRunner,
  AnthropicToolRunnerParams,
  AnthropicToolRunnerTool,
  AnthropicUsage,
} from "../../vendor-sdk-types/anthropic";
import { registerAnthropicSessionStreamCollector } from "../../wrappers/anthropic-session-collector";
import {
  finalizeAnthropicTokens,
  toNumericMetrics,
} from "../../wrappers/anthropic-tokens-util";
import { isAutoInstrumentationSuppressed } from "../auto-instrumentation-suppression";
import type { AsyncEndOf, ChannelMessage } from "../core/tracing-types";
import { anthropicChannels } from "./anthropic-interceptors";

type AnthropicToolRunnerState = {
  aggregatedMetrics: Record<string, number>;
  finalized: boolean;
  firstTokenTime?: number;
  iterationCount: number;
  lastMessage?: AnthropicMessage;
  seenMessages: WeakSet<object>;
  span: Span;
  startTime: number;
};

type AnthropicSessionModelState = {
  firstTokenTime?: number;
  output: AnthropicOutputContentBlock[];
  span: Span;
  startEventId: string;
  startTime: number;
};

type AnthropicSessionToolState = {
  approval?: "approved" | "denied";
  span: Span;
};

type AnthropicSessionTurnState = {
  activeModel?: AnthropicSessionModelState;
  activeTools: Map<string, AnthropicSessionToolState>;
  input: AnthropicInputMessage[];
  lastOutput?: { role: "assistant"; content: AnthropicOutputContentBlock[] };
  metrics: Record<string, number>;
  span: Span;
};

type AnthropicSessionStreamState = {
  activeTurn?: AnthropicSessionTurnState;
  history: AnthropicInputMessage[];
  isThread: boolean;
  pendingInput: AnthropicInputMessage[];
  seenEventIds: Set<string>;
};

const ANTHROPIC_TOOL_RUNNER_TOOL_WRAPPED = Symbol.for(
  "braintrust.anthropic_tool_runner_tool_wrapped",
);

/**
 * Internal auto-instrumentation consumer for the Anthropic SDK.
 *
 * This consumer subscribes to orchestrion channels for Anthropic SDK methods
 * and creates Braintrust spans to track:
 * - messages.create (streaming and non-streaming)
 * - beta.messages.create (streaming and non-streaming)
 *
 * The consumer handles:
 * - Anthropic-specific token metrics (including cache tokens)
 * - Processing message streams
 * - Converting base64 attachments to Attachment objects
 * - Streaming and non-streaming responses
 */
class AnthropicInstrumentationConsumer {
  public register(): void {
    this.subscribeToAnthropicChannels();
    this.subscribeToAnthropicToolRunner();
    this.subscribeToAnthropicSessionStreams();
  }

  private subscribeToAnthropicChannels(): void {
    type MessageEnd = AsyncEndOf<typeof anthropicChannels.messagesCreate>;
    const anthropicConfig = {
      name: "anthropic.messages.create",
      type: SpanTypeAttribute.LLM,
      extractInput: (args: unknown[]) => {
        const params = (args[0] || {}) as AnthropicCreateParams;
        const input = coalesceInput(params.messages || [], params.system);
        const metadata = filterFrom(params, ["messages", "system"]);
        return {
          input: processAttachmentsInInput(input),
          metadata: {
            ...metadata,
            provider: "anthropic",
            ...serviceTierMetadata({ requested: params.service_tier }),
          },
        };
      },
      extractOutput: (message: AnthropicMessage) => {
        return message
          ? { role: message.role, content: message.content }
          : null;
      },
      extractMetrics: (
        message: AnthropicMessage,
        startTime?: number,
        event?: MessageEnd,
      ) => {
        const metrics = parseMetricsFromUsage(message?.usage);
        if (startTime) {
          metrics.time_to_first_token = getCurrentUnixTimestamp() - startTime;
        }
        const finalized = toNumericMetrics(finalizeAnthropicTokens(metrics));
        applyVercelAutoRoutingCost(
          finalized,
          message?.provider_metadata?.gateway,
          event?.arguments?.[0].model,
        );
        return finalized;
      },
      extractChunkMetadata: (event: AnthropicStreamEvent) =>
        serviceTierMetadata({
          served:
            event.type === "message_start"
              ? event.message?.usage?.service_tier
              : event.type === "message_delta"
                ? event.usage?.service_tier
                : undefined,
        }),
      extractMetadata: (message: AnthropicMessage, event?: MessageEnd) => {
        const metadata: Record<string, unknown> = serviceTierMetadata({
          served: message?.usage?.service_tier,
        });
        Object.assign(
          metadata,
          vercelAutoRoutingMetadata(
            message?.provider_metadata?.gateway,
            event?.arguments?.[0].model,
          ),
        );
        const metas = ["stop_reason", "stop_sequence"] as const;
        for (const m of metas) {
          if (message?.[m] !== undefined) {
            metadata[m] = message[m];
          }
        }
        return metadata;
      },
      aggregateChunks: (
        chunks: AnthropicStreamEvent[],
        _result?: unknown,
        event?: MessageEnd,
      ) => aggregateAnthropicStreamChunks(chunks, event?.arguments?.[0].model),
    };

    // Messages API - supports streaming via stream=true parameter
    anthropicChannels.messagesCreate.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof anthropicChannels.messagesCreate>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            ...anthropicConfig,
            instrumentationName: INSTRUMENTATION_NAMES.ANTHROPIC,
          },
        ),
    );

    // Beta Messages API - supports streaming via stream=true parameter
    anthropicChannels.betaMessagesCreate.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof anthropicChannels.betaMessagesCreate>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.ANTHROPIC,
            ...anthropicConfig,
            name: "anthropic.messages.create",
          },
        ),
    );
  }

  private subscribeToAnthropicToolRunner(): void {
    const invocationHook = anthropicChannels.betaMessagesToolRunner;
    const states = new WeakMap<object, AnthropicToolRunnerState>();

    invocationHook.intercept((target, receiver, args, additional) => {
      const event = {
        ...additional,
        arguments: args,
        self: receiver,
      } as ChannelMessage<typeof anthropicChannels.betaMessagesToolRunner>;
      const prepare = (
        event: ChannelMessage<typeof anthropicChannels.betaMessagesToolRunner>,
      ) => {
        if (isAutoInstrumentationSuppressed()) {
          return;
        }

        const params = (event.arguments[0] ?? {}) as AnthropicToolRunnerParams;
        const span = startBaseSpan(
          withSpanInstrumentationName(
            {
              name: "anthropic.beta.messages.toolRunner",
              spanAttributes: {
                type: SpanTypeAttribute.TASK,
              },
            },
            INSTRUMENTATION_NAMES.ANTHROPIC,
          ),
        );

        span.log({
          input: processAttachmentsInInput(
            coalesceInput(params.messages ?? [], params.system),
          ),
          metadata: {
            ...extractAnthropicToolRunnerMetadata(params),
            provider: "anthropic",
          },
        });

        const state = {
          aggregatedMetrics: {},
          finalized: false,
          iterationCount: 0,
          seenMessages: new WeakSet<object>(),
          span,
          startTime: getCurrentUnixTimestamp(),
        } satisfies AnthropicToolRunnerState;

        states.set(event as object, state);
        // SDK v1 exposes runner.params as a copy. Wrap tools before construction.
        event.arguments = [...event.arguments];
        event.arguments[0] = wrapAnthropicToolRunnerTools(params, state);
      };
      const returned = (
        event: ChannelMessage<typeof anthropicChannels.betaMessagesToolRunner>,
      ) => {
        const state = states.get(event as object);
        if (!state) {
          return;
        }

        patchAnthropicToolRunner({
          runner: event.result as unknown as AnthropicToolRunner<unknown>,
          state,
        });
      };
      const failed = (
        event: ChannelMessage<typeof anthropicChannels.betaMessagesToolRunner>,
      ) => {
        const state = states.get(event as object);
        if (!state || !event.error) {
          return;
        }

        finalizeAnthropicToolRunnerError(state, event.error);
        states.delete(event as object);
      };
      runInstrumentation(() => prepare(event));
      let result;
      try {
        result = Reflect.apply(target, receiver, event.arguments);
      } catch (error) {
        Object.assign(event, { error });
        runInstrumentation(() => failed(event));
        throw error;
      }
      Object.assign(event, { result });
      runInstrumentation(() => returned(event));
      return result;
    });
  }

  private subscribeToAnthropicSessionStreams(): void {
    this.subscribeToAnthropicSessionStream(
      anthropicChannels.betaSessionsEventsStream,
      false,
    );
    this.subscribeToAnthropicSessionStream(
      anthropicChannels.betaSessionsThreadsEventsStream,
      true,
    );
  }

  private subscribeToAnthropicSessionStream(
    channel:
      | typeof anthropicChannels.betaSessionsEventsStream
      | typeof anthropicChannels.betaSessionsThreadsEventsStream,
    isThread: boolean,
  ): void {
    type SessionChannelMessage = ChannelMessage<
      typeof anthropicChannels.betaSessionsEventsStream
    >;
    const invocationHook = channel;
    const pending = new WeakSet<object>();

    invocationHook.intercept((target, receiver, args, additional) => {
      const event = {
        ...additional,
        arguments: args,
        self: receiver,
      } as SessionChannelMessage;

      const prepare = (event: SessionChannelMessage) => {
        if (isAutoInstrumentationSuppressed()) {
          return;
        }
        pending.add(event as object);
      };
      const resolved = (event: SessionChannelMessage) => {
        if (!pending.delete(event as object)) {
          return;
        }

        const stream = event.result as AnthropicSessionEventStream;
        if (!isAsyncIterable(stream)) {
          return;
        }
        registerAnthropicSessionStreamCollector(stream, () => {
          wrapAnthropicSessionEventStream(stream, isThread);
        });
      };
      const failed = (event: SessionChannelMessage) => {
        pending.delete(event as object);
      };
      runInstrumentation(() => prepare(event));
      let result;
      try {
        result = Reflect.apply(target, receiver, args);
      } catch (error) {
        Object.assign(event, { error });
        runInstrumentation(() => failed(event));
        throw error;
      }
      return observeResult(
        result,
        (value) => {
          Object.assign(event, { result: value });
          resolved(event);
        },
        (error) => {
          Object.assign(event, { error });
          failed(event);
        },
      );
    });
  }
}

function wrapAnthropicSessionEventStream(
  stream: AnthropicSessionEventStream,
  isThread: boolean,
): AnthropicSessionEventStream {
  const state: AnthropicSessionStreamState = {
    history: [],
    isThread,
    pendingInput: [],
    seenEventIds: new Set(),
  };
  patchStreamIfNeeded<AnthropicSessionEvent>(stream, {
    onChunk: (event) => handleAnthropicSessionEvent(state, event),
    onComplete: () => finalizeAnthropicSessionTurn(state),
    onError: (error) => finalizeAnthropicSessionTurn(state, error),
  });
  return stream;
}

function handleAnthropicSessionEvent(
  state: AnthropicSessionStreamState,
  event: AnthropicSessionEvent,
): void {
  try {
    if (
      typeof event.id === "string" &&
      event.type !== "event_delta" &&
      state.seenEventIds.has(event.id)
    ) {
      return;
    }
    if (typeof event.id === "string" && event.type !== "event_delta") {
      state.seenEventIds.add(event.id);
    }

    switch (event.type) {
      case "user.message":
      case "system.message":
        recordAnthropicSessionInput(
          state,
          event as AnthropicSessionMessageEvent,
        );
        break;
      case "session.status_running":
        if (!state.isThread) {
          ensureAnthropicSessionTurn(state);
        }
        break;
      case "session.thread_status_running":
        if (state.isThread) {
          ensureAnthropicSessionTurn(state);
        }
        break;
      case "span.model_request_start":
        if (typeof event.id === "string") {
          startAnthropicSessionModel(state, event.id);
        }
        break;
      case "event_delta":
        recordAnthropicSessionFirstToken(state, event);
        break;
      case "agent.message":
        recordAnthropicSessionMessage(
          state,
          event as AnthropicSessionMessageEvent,
        );
        break;
      case "agent.custom_tool_use":
      case "agent.mcp_tool_use":
      case "agent.tool_use":
        startAnthropicSessionTool(state, event as AnthropicSessionToolUseEvent);
        break;
      case "user.tool_confirmation":
        recordAnthropicSessionToolConfirmation(state, event);
        break;
      case "agent.mcp_tool_result":
      case "agent.tool_result":
      case "user.custom_tool_result":
      case "user.tool_result":
        finalizeAnthropicSessionTool(
          state,
          event as AnthropicSessionToolResultEvent,
        );
        break;
      case "span.model_request_end":
        finalizeAnthropicSessionModel(
          state,
          event as AnthropicSessionModelRequestEndEvent,
        );
        break;
      case "session.status_idle":
      case "session.thread_status_idle": {
        if (
          (event.type === "session.status_idle" && state.isThread) ||
          (event.type === "session.thread_status_idle" && !state.isThread)
        ) {
          break;
        }
        const stopReason = isObject(event.stop_reason)
          ? event.stop_reason.type
          : undefined;
        if (stopReason === "end_turn") {
          finalizeAnthropicSessionTurn(state);
        } else if (stopReason === "retries_exhausted") {
          finalizeAnthropicSessionTurn(
            state,
            "Anthropic session retries exhausted",
          );
        }
        break;
      }
      case "session.error":
        finalizeAnthropicSessionTurn(state, event.error);
        break;
      case "session.deleted":
      case "session.status_terminated":
      case "session.thread_status_terminated":
        if (
          event.type === "session.deleted" ||
          (event.type === "session.status_terminated" && !state.isThread) ||
          (event.type === "session.thread_status_terminated" && state.isThread)
        ) {
          finalizeAnthropicSessionTurn(state);
        }
        break;
      default:
        break;
    }
  } catch (error) {
    debugLogger.debug("Error processing Anthropic Sessions event:", error);
  }
}

function ensureAnthropicSessionTurn(
  state: AnthropicSessionStreamState,
): AnthropicSessionTurnState {
  if (state.activeTurn) {
    return state.activeTurn;
  }

  const input = state.pendingInput;
  state.pendingInput = [];
  const span = startBaseSpan(
    withSpanInstrumentationName(
      {
        event: {
          ...(input.length > 0 ? { input } : {}),
          metadata: { provider: "anthropic" },
        },
        name: state.isThread
          ? "anthropic.beta.sessions.thread.turn"
          : "anthropic.beta.sessions.turn",
        spanAttributes: { type: SpanTypeAttribute.TASK },
      },
      INSTRUMENTATION_NAMES.ANTHROPIC,
    ),
  );

  state.activeTurn = {
    activeTools: new Map(),
    input: input.slice(),
    metrics: {},
    span,
  };
  return state.activeTurn;
}

function recordAnthropicSessionInput(
  state: AnthropicSessionStreamState,
  event: AnthropicSessionMessageEvent,
): void {
  const content = processAttachmentsInInput(event.content) as
    | string
    | AnthropicSessionContentBlock[];
  const message = {
    role: event.type === "system.message" ? "system" : "user",
    content,
  } as AnthropicInputMessage;

  state.history.push(message);
  if (state.activeTurn) {
    state.activeTurn.input.push(message);
  } else {
    state.pendingInput.push(message);
  }
}

function startAnthropicSessionModel(
  state: AnthropicSessionStreamState,
  startEventId: string,
): void {
  const turn = ensureAnthropicSessionTurn(state);
  if (turn.activeModel) {
    finalizeAnthropicSessionModelState(state, turn);
  }

  const span = withCurrent(turn.span, () =>
    startBaseSpan(
      withSpanInstrumentationName(
        {
          event: {
            ...(state.history.length > 0
              ? { input: state.history.slice() }
              : {}),
            metadata: { provider: "anthropic" },
          },
          name: "anthropic.messages.create",
          spanAttributes: { type: SpanTypeAttribute.LLM },
        },
        INSTRUMENTATION_NAMES.ANTHROPIC,
      ),
    ),
  );

  turn.activeModel = {
    output: [],
    span,
    startEventId,
    startTime: getCurrentUnixTimestamp(),
  };
}

function recordAnthropicSessionFirstToken(
  state: AnthropicSessionStreamState,
  event: AnthropicSessionEvent,
): void {
  const model = state.activeTurn?.activeModel;
  if (
    !model ||
    model.firstTokenTime !== undefined ||
    !isObject(event.delta) ||
    !isObject(event.delta.content) ||
    typeof event.delta.content.text !== "string"
  ) {
    return;
  }
  model.firstTokenTime = getCurrentUnixTimestamp();
}

function recordAnthropicSessionMessage(
  state: AnthropicSessionStreamState,
  event: AnthropicSessionMessageEvent,
): void {
  const turn = ensureAnthropicSessionTurn(state);
  const content = processAttachmentsInInput(
    event.content,
  ) as AnthropicOutputContentBlock[];
  if (turn.activeModel) {
    turn.activeModel.output.push(...content);
  } else {
    const output = { role: "assistant" as const, content };
    turn.lastOutput = output;
    state.history.push(output as AnthropicInputMessage);
  }
}

function startAnthropicSessionTool(
  state: AnthropicSessionStreamState,
  event: AnthropicSessionToolUseEvent,
): void {
  const turn = ensureAnthropicSessionTurn(state);
  if (turn.activeModel) {
    turn.activeModel.output.push({
      type: "tool_use",
      id: event.id,
      name: event.name,
      input: event.input,
    });
  }

  const existing = turn.activeTools.get(event.id);
  if (existing) {
    existing.span.end();
    turn.activeTools.delete(event.id);
  }

  const span = withCurrent(turn.span, () =>
    startBaseSpan(
      withSpanInstrumentationName(
        {
          event: { input: event.input },
          name: event.name,
          spanAttributes: { type: SpanTypeAttribute.TOOL },
        },
        INSTRUMENTATION_NAMES.ANTHROPIC,
      ),
    ),
  );
  const toolState: AnthropicSessionToolState = {
    approval:
      event.evaluated_permission === "allow"
        ? "approved"
        : event.evaluated_permission === "deny"
          ? "denied"
          : undefined,
    span,
  };
  turn.activeTools.set(event.id, toolState);

  if (toolState.approval === "denied") {
    finalizeAnthropicSessionToolState(toolState);
    turn.activeTools.delete(event.id);
  }
}

function recordAnthropicSessionToolConfirmation(
  state: AnthropicSessionStreamState,
  event: AnthropicSessionEvent,
): void {
  if (
    typeof event.tool_use_id !== "string" ||
    (event.result !== "allow" && event.result !== "deny")
  ) {
    return;
  }
  const turn = state.activeTurn;
  const tool = turn?.activeTools.get(event.tool_use_id);
  if (!turn || !tool) {
    return;
  }
  tool.approval = event.result === "allow" ? "approved" : "denied";
  if (tool.approval === "denied") {
    finalizeAnthropicSessionToolState(tool);
    turn.activeTools.delete(event.tool_use_id);
  }
}

function finalizeAnthropicSessionTool(
  state: AnthropicSessionStreamState,
  event: AnthropicSessionToolResultEvent,
): void {
  const toolUseId =
    event.tool_use_id ?? event.mcp_tool_use_id ?? event.custom_tool_use_id;
  if (!toolUseId) {
    return;
  }
  const content = processAttachmentsInInput(event.content) as
    | AnthropicSessionContentBlock[]
    | undefined;

  const turn = state.activeTurn;
  const tool = turn?.activeTools.get(toolUseId);
  if (turn && tool) {
    finalizeAnthropicSessionToolState(tool, event, content);
    turn.activeTools.delete(toolUseId);
  }

  const toolResult = {
    type: "tool_result",
    tool_use_id: toolUseId,
    ...(content !== undefined ? { content } : {}),
    ...(event.is_error === true ? { is_error: true } : {}),
  };
  state.history.push({
    role: "user",
    content: [toolResult],
  } as AnthropicInputMessage);
}

function finalizeAnthropicSessionToolState(
  state: AnthropicSessionToolState,
  event?: AnthropicSessionToolResultEvent,
  content = event?.content,
): void {
  safeAnthropicSessionLog(state.span, {
    ...(event?.is_error === true
      ? {
          error: content ?? "Anthropic session tool execution failed",
        }
      : {}),
    ...(state.approval ? { metadata: { tool_approval: state.approval } } : {}),
    ...(content !== undefined ? { output: content } : {}),
  });
  state.span.end();
}

function finalizeAnthropicSessionModel(
  state: AnthropicSessionStreamState,
  event: AnthropicSessionModelRequestEndEvent,
): void {
  const turn = state.activeTurn;
  const model = turn?.activeModel;
  if (!turn || !model || model.startEventId !== event.model_request_start_id) {
    return;
  }

  finalizeAnthropicSessionModelState(state, turn, event);
}

function finalizeAnthropicSessionModelState(
  state: AnthropicSessionStreamState,
  turn: AnthropicSessionTurnState,
  event?: AnthropicSessionModelRequestEndEvent,
): void {
  const model = turn.activeModel;
  if (!model) {
    return;
  }
  turn.activeModel = undefined;

  const metrics = event
    ? parseAnthropicSessionModelUsage(event.model_usage)
    : {};
  if (model.firstTokenTime !== undefined) {
    metrics.time_to_first_token = model.firstTokenTime - model.startTime;
  }
  const output =
    model.output.length > 0
      ? { role: "assistant" as const, content: model.output }
      : undefined;

  safeAnthropicSessionLog(model.span, {
    ...(event?.is_error
      ? { error: "Anthropic session model request failed" }
      : {}),
    ...(Object.keys(metrics).length > 0 ? { metrics } : {}),
    ...(output ? { output } : {}),
  });
  model.span.end();

  if (output) {
    turn.lastOutput = output;
    state.history.push(output as AnthropicInputMessage);
  }
  for (const key of [
    "prompt_tokens",
    "completion_tokens",
    "tokens",
    "prompt_cached_tokens",
    "prompt_cache_creation_tokens",
  ]) {
    const value = metrics[key];
    if (typeof value === "number") {
      turn.metrics[key] = (turn.metrics[key] ?? 0) + value;
    }
  }
}

function parseAnthropicSessionModelUsage(
  usage: AnthropicSessionModelUsage,
): Record<string, number> {
  const finalized = finalizeAnthropicTokens({
    completion_tokens: usage.output_tokens,
    prompt_cache_creation_tokens: usage.cache_creation_input_tokens,
    prompt_cached_tokens: usage.cache_read_input_tokens,
    prompt_tokens: usage.input_tokens,
  });
  return Object.fromEntries(
    Object.entries(finalized).filter(
      (entry): entry is [string, number] => entry[1] !== undefined,
    ),
  );
}

function finalizeAnthropicSessionTurn(
  state: AnthropicSessionStreamState,
  error?: unknown,
): void {
  const turn = state.activeTurn;
  if (!turn) {
    return;
  }
  state.activeTurn = undefined;

  finalizeAnthropicSessionModelState(state, turn);
  for (const tool of turn.activeTools.values()) {
    finalizeAnthropicSessionToolState(tool);
  }
  turn.activeTools.clear();

  safeAnthropicSessionLog(turn.span, {
    ...(error !== undefined
      ? { error: error instanceof Error ? error : toLoggedError(error) }
      : {}),
    ...(turn.input.length > 0 ? { input: turn.input } : {}),
    ...(turn.lastOutput ? { output: turn.lastOutput } : {}),
    ...(Object.keys(turn.metrics).length > 0 ? { metrics: turn.metrics } : {}),
  });
  turn.span.end();
}

function safeAnthropicSessionLog(
  span: Span,
  event: Parameters<Span["log"]>[0],
): void {
  try {
    span.log(event);
  } catch (error) {
    debugLogger.debug("Error logging Anthropic Sessions span:", error);
  }
}

/**
 * Parse metrics from Anthropic usage object.
 * Maps Anthropic's token names to Braintrust's standard names.
 */
export function parseMetricsFromUsage(
  usage: AnthropicUsage | undefined,
): Record<string, number> {
  if (!usage) {
    return {};
  }

  const metrics: Record<string, number> = {};

  function saveIfExistsTo(source: keyof AnthropicUsage, target: string) {
    const value = usage![source];
    if (value !== undefined && value !== null && typeof value === "number") {
      metrics[target] = value;
    }
  }

  saveIfExistsTo("input_tokens", "prompt_tokens");
  saveIfExistsTo("output_tokens", "completion_tokens");
  saveIfExistsTo("cache_read_input_tokens", "prompt_cached_tokens");
  saveIfExistsTo("cache_creation_input_tokens", "prompt_cache_creation_tokens");

  // The 5m and 1h cache-write tiers are billed at different rates, so surface
  // the per-TTL breakdown whenever the response carries it. It is an
  // alternative representation of `cache_creation_input_tokens` rather than
  // additional tokens. `finalizeAnthropicTokens` retains the aggregate as a
  // fallback if the breakdown is partial.
  if (isObject(usage.cache_creation)) {
    const cacheCreation = usage.cache_creation;
    for (const [source, target] of [
      ["ephemeral_5m_input_tokens", "prompt_cache_creation_5m_tokens"],
      ["ephemeral_1h_input_tokens", "prompt_cache_creation_1h_tokens"],
    ] as const) {
      const value = cacheCreation[source];
      if (typeof value === "number") {
        metrics[target] = value;
      }
    }
  }

  // Thinking tokens are already included in output_tokens.
  if (isObject(usage.output_tokens_details)) {
    const thinkingTokens = usage.output_tokens_details.thinking_tokens;
    if (typeof thinkingTokens === "number") {
      metrics.completion_reasoning_tokens = thinkingTokens;
    }
  }

  if (isObject(usage.server_tool_use)) {
    for (const [name, value] of Object.entries(usage.server_tool_use)) {
      if (typeof value === "number") {
        metrics[`server_tool_use_${name}`] = value;
      }
    }
  }

  return metrics;
}

function extractAnthropicToolRunnerMetadata(
  params: AnthropicToolRunnerParams,
): Record<string, unknown> {
  const metadata = filterFrom(params, ["messages", "system", "tools"]);
  const toolNames = extractAnthropicToolNames(params.tools);

  return {
    ...metadata,
    operation: "toolRunner",
    ...(toolNames.length > 0 ? { tool_names: toolNames } : {}),
  };
}

function extractAnthropicToolNames(tools: unknown[]): string[] {
  const toolNames: string[] = [];

  for (const tool of tools) {
    if (!tool || typeof tool !== "object") {
      continue;
    }

    const toolRecord = tool as {
      mcp_server_name?: unknown;
      name?: unknown;
    };

    if (typeof toolRecord.name === "string") {
      toolNames.push(toolRecord.name);
      continue;
    }

    if (typeof toolRecord.mcp_server_name === "string") {
      toolNames.push(toolRecord.mcp_server_name);
    }
  }

  return toolNames;
}

function getAnthropicToolRunnerInput(args: unknown[]): unknown {
  return args.length > 0 ? args[0] : undefined;
}

function wrapAnthropicToolRunnerTools(
  params: AnthropicToolRunnerParams,
  state: AnthropicToolRunnerState,
): AnthropicToolRunnerParams {
  if (!Array.isArray(params.tools)) {
    return params;
  }

  return {
    ...params,
    tools: params.tools.map((tool, index) =>
      wrapAnthropicToolRunnerTool(tool, index, state),
    ),
  };
}

function wrapAnthropicToolRunnerTool(
  tool: AnthropicToolRunnerTool,
  index: number,
  state: AnthropicToolRunnerState,
): AnthropicToolRunnerTool {
  if (
    !tool ||
    typeof tool !== "object" ||
    typeof tool.run !== "function" ||
    (
      tool as AnthropicToolRunnerTool & {
        [ANTHROPIC_TOOL_RUNNER_TOOL_WRAPPED]?: boolean;
      }
    )[ANTHROPIC_TOOL_RUNNER_TOOL_WRAPPED]
  ) {
    return tool;
  }

  const toolName = typeof tool.name === "string" ? tool.name : `tool[${index}]`;
  const originalRun = tool.run;
  const runDescriptor = Object.getOwnPropertyDescriptor(tool, "run");
  const wrappedTool = Object.create(
    Object.getPrototypeOf(tool),
    Object.getOwnPropertyDescriptors(tool),
  ) as AnthropicToolRunnerTool;

  Object.defineProperty(wrappedTool, "run", {
    configurable: runDescriptor?.configurable ?? true,
    enumerable: runDescriptor?.enumerable ?? true,
    value: function braintrustAnthropicToolRunnerRun(
      this: unknown,
      ...args: unknown[]
    ) {
      return state.span.traced(
        (span) => {
          const finalizeSuccess = (result: unknown) => {
            span.log({ output: result });
            return result;
          };

          const finalizeError = (error: unknown) => {
            span.log({ error: toLoggedError(error) });
            throw error;
          };

          try {
            const result = Reflect.apply(originalRun, this, args);
            if (isPromiseLike(result)) {
              return result.then(finalizeSuccess, finalizeError);
            }
            return finalizeSuccess(result);
          } catch (error) {
            return finalizeError(error);
          }
        },
        withSpanInstrumentationName(
          {
            event: {
              input: getAnthropicToolRunnerInput(args),
              metadata: {
                "gen_ai.tool.name": toolName,
                provider: "anthropic",
              },
            },
            name: `tool: ${toolName}`,
            spanAttributes: {
              type: SpanTypeAttribute.TOOL,
            },
          },
          INSTRUMENTATION_NAMES.ANTHROPIC,
        ),
      );
    },
    writable: runDescriptor?.writable ?? true,
  });
  Object.defineProperty(wrappedTool, ANTHROPIC_TOOL_RUNNER_TOOL_WRAPPED, {
    configurable: false,
    enumerable: false,
    value: true,
    writable: false,
  });

  return wrappedTool;
}

function wrapAnthropicToolRunnerSetMessagesParams(
  runner: AnthropicToolRunner<unknown>,
  state: AnthropicToolRunnerState,
): void {
  const setMessagesParams = runner.setMessagesParams;
  if (typeof setMessagesParams !== "function") {
    return;
  }

  runner.setMessagesParams = function (paramsOrMutator) {
    return setMessagesParams.call(
      this,
      typeof paramsOrMutator === "function"
        ? (params) =>
            wrapAnthropicToolRunnerTools(paramsOrMutator(params), state)
        : wrapAnthropicToolRunnerTools(paramsOrMutator, state),
    );
  };
}

function isAnthropicMessage(value: unknown): value is AnthropicMessage {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as { role?: unknown }).role === "string" &&
    Array.isArray((value as { content?: unknown }).content)
  );
}

function isAnthropicMessageStream(
  value: unknown,
): value is AnthropicMessageStream & Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    isAsyncIterable(value) &&
    "finalMessage" in value &&
    typeof (value as { finalMessage?: unknown }).finalMessage === "function"
  );
}

function recordAnthropicToolRunnerMessage(
  state: AnthropicToolRunnerState,
  message: AnthropicMessage,
): void {
  if (typeof message !== "object" || message === null) {
    return;
  }

  if (state.seenMessages.has(message as object)) {
    state.lastMessage = message;
    return;
  }

  state.seenMessages.add(message as object);
  state.lastMessage = message;

  const parsedMetrics = parseMetricsFromUsage(message.usage);
  for (const [key, value] of Object.entries(parsedMetrics)) {
    if (typeof value === "number") {
      state.aggregatedMetrics[key] =
        (state.aggregatedMetrics[key] ?? 0) + value;
    }
  }
}

function instrumentAnthropicMessageStream(
  stream: AnthropicMessageStream & Record<string, unknown>,
  state: AnthropicToolRunnerState,
): void {
  if ("__braintrust_tool_runner_stream_patched" in stream) {
    return;
  }

  if (!Object.isFrozen(stream) && !Object.isSealed(stream)) {
    patchStreamIfNeeded<AnthropicStreamEvent>(stream, {
      onChunk: () => {
        if (state.firstTokenTime === undefined) {
          state.firstTokenTime = getCurrentUnixTimestamp();
        }
      },
      onComplete: () => undefined,
    });
  }

  if (typeof stream.finalMessage === "function") {
    const originalFinalMessage = stream.finalMessage.bind(stream);
    stream.finalMessage = async () => {
      const message = await originalFinalMessage();
      recordAnthropicToolRunnerMessage(state, message);
      return message;
    };
  }

  Object.defineProperty(stream, "__braintrust_tool_runner_stream_patched", {
    value: true,
  });
}

async function finalizeAnthropicToolRunner(
  state: AnthropicToolRunnerState,
  finalMessage?: AnthropicMessage,
): Promise<void> {
  if (state.finalized) {
    return;
  }
  state.finalized = true;

  const message = finalMessage ?? state.lastMessage;
  if (message) {
    recordAnthropicToolRunnerMessage(state, message);
  }

  const metrics = finalizeAnthropicTokens({
    ...state.aggregatedMetrics,
  });
  if (state.firstTokenTime !== undefined) {
    metrics.time_to_first_token = state.firstTokenTime - state.startTime;
  }

  const metadata: Record<string, unknown> = {
    anthropic_tool_runner_iterations: state.iterationCount,
  };
  if (message?.stop_reason !== undefined) {
    metadata.stop_reason = message.stop_reason;
  }
  if (message?.stop_sequence !== undefined) {
    metadata.stop_sequence = message.stop_sequence;
  }

  state.span.log({
    ...(message
      ? { output: { role: message.role, content: message.content } }
      : {}),
    metadata,
    metrics: Object.fromEntries(
      Object.entries(metrics).filter(
        (entry): entry is [string, number] => entry[1] !== undefined,
      ),
    ),
  });
  state.span.end();
}

function finalizeAnthropicToolRunnerError(
  state: AnthropicToolRunnerState,
  error: unknown,
): void {
  if (state.finalized) {
    return;
  }
  state.finalized = true;
  state.span.log({
    error: toLoggedError(error),
  });
  state.span.end();
}

async function resolveAnthropicToolRunnerFinalMessage(
  runner: AnthropicToolRunner<unknown>,
): Promise<AnthropicMessage | undefined> {
  if (typeof runner.done === "function") {
    return await runner.done();
  }

  if (typeof runner.runUntilDone === "function") {
    return await runner.runUntilDone();
  }

  return undefined;
}

function wrapAnthropicToolRunnerPromiseMethod(
  runnerRecord: Record<string, unknown>,
  methodName: "done" | "runUntilDone",
  state: AnthropicToolRunnerState,
): void {
  const method = runnerRecord[methodName];
  if (typeof method !== "function") {
    return;
  }

  runnerRecord[methodName] = async (...args: unknown[]) => {
    return await withCurrent(state.span, async () => {
      try {
        const message = (await (
          method as (...args: unknown[]) => unknown
        ).apply(runnerRecord, args)) as AnthropicMessage;
        recordAnthropicToolRunnerMessage(state, message);
        await finalizeAnthropicToolRunner(state, message);
        return message;
      } catch (error) {
        finalizeAnthropicToolRunnerError(state, error);
        throw error;
      }
    });
  };
}

function patchAnthropicToolRunner(args: {
  runner: AnthropicToolRunner<unknown>;
  state: AnthropicToolRunnerState;
}): void {
  const { runner, state } = args;
  if (!runner || typeof runner !== "object") {
    void finalizeAnthropicToolRunner(state);
    return;
  }

  const runnerRecord = runner as AnthropicToolRunner<unknown> &
    Record<string, unknown>;
  if ("__braintrust_tool_runner_patched" in runnerRecord) {
    return;
  }

  wrapAnthropicToolRunnerSetMessagesParams(runnerRecord, state);
  wrapAnthropicToolRunnerPromiseMethod(runnerRecord, "done", state);
  wrapAnthropicToolRunnerPromiseMethod(runnerRecord, "runUntilDone", state);

  if (!isAsyncIterable(runnerRecord)) {
    Object.defineProperty(runnerRecord, "__braintrust_tool_runner_patched", {
      value: true,
    });
    return;
  }

  const originalIterator =
    runnerRecord[Symbol.asyncIterator].bind(runnerRecord);
  runnerRecord[Symbol.asyncIterator] = function () {
    const iterator = originalIterator() as AsyncIterator<unknown>;

    return {
      async next(value?: unknown) {
        try {
          const result = await withCurrent(state.span, () =>
            value === undefined
              ? iterator.next()
              : (
                  iterator.next as (
                    value: unknown,
                  ) => Promise<IteratorResult<unknown>>
                )(value),
          );

          if (result.done) {
            const finalMessage =
              await resolveAnthropicToolRunnerFinalMessage(runner);
            await finalizeAnthropicToolRunner(state, finalMessage);
            return result;
          }

          state.iterationCount += 1;
          if (isAnthropicMessage(result.value)) {
            if (state.firstTokenTime === undefined) {
              state.firstTokenTime = getCurrentUnixTimestamp();
            }
            recordAnthropicToolRunnerMessage(state, result.value);
          } else if (isAnthropicMessageStream(result.value)) {
            instrumentAnthropicMessageStream(result.value, state);
          }

          return result;
        } catch (error) {
          finalizeAnthropicToolRunnerError(state, error);
          throw error;
        }
      },

      async return(value?: unknown) {
        try {
          const result =
            typeof iterator.return === "function"
              ? await withCurrent(state.span, () => iterator.return!(value))
              : ({ done: true, value } as IteratorResult<unknown>);
          const finalMessage = await resolveAnthropicToolRunnerFinalMessage(
            runner,
          ).catch(() => undefined);
          await finalizeAnthropicToolRunner(state, finalMessage);
          return result;
        } catch (error) {
          finalizeAnthropicToolRunnerError(state, error);
          throw error;
        }
      },

      async throw(error?: unknown) {
        finalizeAnthropicToolRunnerError(state, error);
        if (typeof iterator.throw === "function") {
          return await withCurrent(state.span, () => iterator.throw!(error));
        }
        throw error;
      },

      [Symbol.asyncIterator]() {
        return this;
      },
    };
  };

  Object.defineProperty(runnerRecord, "__braintrust_tool_runner_patched", {
    value: true,
  });
}

/**
 * Aggregate Anthropic stream chunks into a single response.
 *
 * Anthropic stream format:
 * - message_start: Contains initial message with usage stats
 * - content_block_start: Start of a content block (text, image, etc.)
 * - content_block_delta: Text deltas to concatenate
 * - message_delta: Final usage stats and metadata
 * - message_stop: End of stream
 */
type ContentBlockAccumulator = {
  textDeltas: string[];
  citations: AnthropicCitation[];
};

type ToolUseLikeContentBlock = {
  type: "tool_use" | "server_tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
};

export function aggregateAnthropicStreamChunks(
  chunks: AnthropicStreamEvent[],
  requestedModel?: unknown,
): {
  output: unknown;
  metrics: Record<string, number>;
  metadata: Record<string, unknown>;
} {
  const fallbackTextDeltas: string[] = [];
  const contentBlocks: Record<number, AnthropicOutputContentBlock> = {};
  const contentBlockDeltas: Record<number, ContentBlockAccumulator> = {};
  let metrics: Record<string, number> = {};
  let metadata: Record<string, unknown> = {};
  let role: string | undefined;

  for (const event of chunks) {
    Object.assign(
      metadata,
      serviceTierMetadata({
        served:
          event.type === "message_start"
            ? event.message?.usage?.service_tier
            : event.type === "message_delta"
              ? event.usage?.service_tier
              : undefined,
      }),
    );
    switch (event?.type) {
      case "message_start":
        // Collect initial metrics from message
        if (event.message?.usage) {
          const initialMetrics = parseMetricsFromUsage(event.message.usage);
          metrics = { ...metrics, ...initialMetrics };
        }
        if (typeof event.message?.role === "string") {
          role = event.message.role;
        }
        break;

      case "content_block_start":
        if (event.content_block) {
          contentBlocks[event.index] = event.content_block;
          contentBlockDeltas[event.index] = { textDeltas: [], citations: [] };
        }
        break;

      case "content_block_delta": {
        const acc = contentBlockDeltas[event.index];
        const delta = event.delta;
        if (!delta) break;
        if (delta.type === "text_delta" && "text" in delta) {
          const text = (delta as { type: string; text: string }).text;
          if (text) {
            if (acc !== undefined) {
              acc.textDeltas.push(text);
            } else {
              fallbackTextDeltas.push(text);
            }
          }
        } else if (
          delta.type === "input_json_delta" &&
          "partial_json" in delta
        ) {
          const partialJson = (delta as { type: string; partial_json: string })
            .partial_json;
          if (partialJson && acc !== undefined) {
            acc.textDeltas.push(partialJson);
          }
        } else if (delta.type === "thinking_delta" && "thinking" in delta) {
          const thinking = (delta as { type: string; thinking: string })
            .thinking;
          if (thinking && acc !== undefined) {
            acc.textDeltas.push(thinking);
          }
        } else if (delta.type === "citations_delta" && "citation" in delta) {
          const citation = (
            delta as { type: string; citation: AnthropicCitation }
          ).citation;
          if (citation && acc !== undefined) {
            acc.citations.push(citation);
          }
        }
        // signature_delta and unknown future delta types: ignored
        break;
      }

      case "content_block_stop":
        finalizeContentBlock(
          event.index,
          contentBlocks,
          contentBlockDeltas,
          fallbackTextDeltas,
        );
        break;

      case "message_delta":
        // Collect final usage stats and metadata
        if (event.usage) {
          const finalMetrics = parseMetricsFromUsage(event.usage);
          metrics = { ...metrics, ...finalMetrics };
        }
        if (event.delta) {
          // stop_reason, stop_sequence, etc.
          metadata = { ...metadata, ...event.delta };
        }
        if (event.provider_metadata?.gateway) {
          const gateway = event.provider_metadata.gateway;
          Object.assign(
            metadata,
            vercelAutoRoutingMetadata(gateway, requestedModel),
          );
          applyVercelAutoRoutingCost(metrics, gateway, requestedModel);
        }
        break;
    }
  }

  const orderedContent = Object.entries(contentBlocks)
    .map(([index, block]) => ({
      block,
      index: Number(index),
    }))
    .filter(({ block }) => block !== undefined)
    .sort((left, right) => left.index - right.index)
    .map(({ block }) => block);

  let output: unknown = fallbackTextDeltas.join("");
  if (orderedContent.length > 0) {
    if (
      orderedContent.every(isTextContentBlock) &&
      orderedContent.every((block) => !block.citations?.length)
    ) {
      output = orderedContent.map((block) => block.text).join("");
    } else {
      output = {
        ...(role ? { role } : {}),
        content: orderedContent,
      };
    }
  }

  const filteredMetrics = toNumericMetrics(finalizeAnthropicTokens(metrics));

  return {
    output,
    metrics: filteredMetrics,
    metadata,
  };
}

function finalizeContentBlock(
  index: number,
  contentBlocks: Record<number, AnthropicOutputContentBlock>,
  contentBlockDeltas: Record<number, ContentBlockAccumulator>,
  fallbackTextDeltas: string[],
): void {
  const contentBlock = contentBlocks[index];
  if (!contentBlock) {
    return;
  }

  const acc = contentBlockDeltas[index];
  const text = acc?.textDeltas.join("") ?? "";

  if (isToolUseLikeContentBlock(contentBlock)) {
    if (!text) {
      return;
    }

    try {
      const parsedInput = JSON.parse(text) as unknown;
      if (!isObject(parsedInput)) {
        fallbackTextDeltas.push(text);
        delete contentBlocks[index];
        return;
      }

      const parsedToolUseBlock: ToolUseLikeContentBlock = {
        type: contentBlock.type,
        id: contentBlock.id,
        name: contentBlock.name,
        input: parsedInput,
      };
      contentBlocks[index] = parsedToolUseBlock;
    } catch {
      fallbackTextDeltas.push(text);
      delete contentBlocks[index];
    }
    return;
  }

  if (isTextContentBlock(contentBlock)) {
    if (!text) {
      delete contentBlocks[index];
      return;
    }

    const updated: AnthropicOutputContentBlock = { ...contentBlock, text };
    if (acc?.citations.length) {
      (
        updated as {
          type: "text";
          text: string;
          citations?: AnthropicCitation[];
        }
      ).citations = acc.citations;
    }
    contentBlocks[index] = updated;
    return;
  }

  if (isThinkingContentBlock(contentBlock)) {
    if (!text) {
      delete contentBlocks[index];
      return;
    }

    contentBlocks[index] = {
      ...contentBlock,
      thinking: text,
    };
    return;
  }

  // Forward-compatible default: preserve unrecognized blocks as-is rather than deleting.
  // This ensures future Anthropic content block types (server_tool_use, web_search_tool_result, etc.)
  // are not silently dropped from traces.
}

function isTextContentBlock(
  contentBlock: AnthropicOutputContentBlock,
): contentBlock is Extract<AnthropicOutputContentBlock, { type: "text" }> {
  return contentBlock.type === "text";
}

function isToolUseLikeContentBlock(
  contentBlock: AnthropicOutputContentBlock,
): contentBlock is ToolUseLikeContentBlock {
  return (
    (contentBlock.type === "tool_use" ||
      contentBlock.type === "server_tool_use") &&
    typeof (contentBlock as { id?: unknown }).id === "string" &&
    typeof (contentBlock as { name?: unknown }).name === "string" &&
    isObject((contentBlock as { input?: unknown }).input)
  );
}

function isThinkingContentBlock(
  contentBlock: AnthropicOutputContentBlock,
): contentBlock is Extract<AnthropicOutputContentBlock, { type: "thinking" }> {
  return contentBlock.type === "thinking";
}

function isAnthropicBase64ContentBlock(
  input: Record<string, unknown>,
): input is Record<string, unknown> & {
  source: AnthropicBase64Source;
  type: "image" | "document";
} {
  return (
    (input.type === "image" || input.type === "document") &&
    isObject(input.source) &&
    input.source.type === "base64"
  );
}

/**
 * Helper function to convert base64 content to an Attachment.
 */
function convertBase64ToAttachment(
  source: AnthropicBase64Source,
  contentType: "image" | "document",
): Record<string, unknown> {
  const mediaType =
    typeof source.media_type === "string" ? source.media_type : "image/png";
  const base64Data = source.data;

  if (base64Data && typeof base64Data === "string") {
    // Convert base64 string to Blob
    const binaryString = atob(base64Data);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mediaType });

    // Determine file extension from media type
    const extension = mediaType.split("/")[1] || "bin";
    // Use a descriptive prefix based on content type
    const prefix = contentType === "document" ? "document" : "image";
    const filename = `${prefix}.${extension}`;

    const attachment = new Attachment({
      data: blob,
      filename: filename,
      contentType: mediaType,
    });

    return {
      ...source,
      data: attachment,
    };
  }

  return { ...source };
}

/**
 * Process input to convert base64 attachments (images, PDFs, etc.) to Attachment objects.
 */
export function processAttachmentsInInput(
  input: unknown,
  captureAttachments = _internalCaptureAttachmentsEnabled(),
): unknown {
  if (Array.isArray(input)) {
    return input
      .map((value) => processAttachmentsInInput(value, captureAttachments))
      .filter((value) => value !== undefined);
  }

  if (isObject(input)) {
    // Check for Anthropic's content blocks with base64 data
    // Supports both "image" and "document" types (for PDFs, etc.)
    if (isAnthropicBase64ContentBlock(input)) {
      if (!captureAttachments)
        return omitMediaData({
          ...input,
          source: omitMediaData(input.source, "data"),
        });
      return {
        ...input,
        source: convertBase64ToAttachment(input.source, input.type),
      };
    }

    // Recursively process nested objects
    const processed: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      const result = processAttachmentsInInput(value, captureAttachments);
      if (result !== undefined) processed[key] = result;
    }
    return processed;
  }

  return input;
}

/**
 * Convert Anthropic args to the single "input" field Braintrust expects.
 * Combines messages array with system message if present. The system message
 * is placed first to match the order the model sees and the chat-message
 * convention used elsewhere (e.g. the playground).
 */
export function coalesceInput(
  messages: AnthropicInputMessage[],
  system: AnthropicCreateParams["system"],
): AnthropicInputMessage[] {
  // Make a copy because we're going to mutate it
  const input = (messages || []).slice();
  if (system) {
    input.unshift({ role: "system", content: system });
  }
  return input;
}

let anthropicInstrumentationConsumer:
  | AnthropicInstrumentationConsumer
  | undefined;

export function registerAnthropicInstrumentation(): void {
  anthropicInstrumentationConsumer ??= new AnthropicInstrumentationConsumer();
  anthropicInstrumentationConsumer.register();
}
