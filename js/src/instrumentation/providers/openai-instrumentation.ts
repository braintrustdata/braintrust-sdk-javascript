import {
  applyVercelAutoRoutingCost,
  isVercelAutoRouted,
  vercelAutoRoutingMetadata,
} from "./vercel-ai-gateway";
import { serviceTierMetadata } from "../core/service-tier";
import {
  _internalCaptureAttachmentsEnabled,
  currentSpan,
  NOOP_SPAN,
} from "../../logger/core";
import { processOpenAIInputAttachments } from "./openai-audio";
import { SpanTypeAttribute, isObject } from "../../../util/index";
import {
  BRAINTRUST_CACHED_STREAM_METRIC,
  getCachedMetricFromHeaders,
  parseMetricsFromUsage,
} from "../../openai-utils";
import { INSTRUMENTATION_NAMES } from "../../span-origin";
import { getCurrentUnixTimestamp } from "../../util";
import type {
  OpenAIChatChoice,
  OpenAIChatCompletionChunk,
  OpenAIChatLogprobs,
  OpenAIResponseStreamEvent,
} from "../../vendor-sdk-types/openai";

import {
  traceAsyncCall,
  traceStreamingCall,
  type StreamingChannelSpanConfig,
  traceSyncStreamCall,
} from "../core/tracing";
import {
  interceptOpenAIAgentsTraceCapture,
  interceptOpenAIAgentsTraceFail,
  interceptOpenAIAgentsTraceStart,
} from "./openai-agents-api-instrumentation";
import {
  interceptOpenAIBatchTraceComplete,
  interceptOpenAIBatchesRetrieveTraced,
  interceptOpenAIFilesCreateTraced,
} from "./openai-batch-instrumentation";
import { openAIChannels } from "./openai-interceptors";
import { traceOpenAIDecisions } from "./openai-decisions";
import { traceOpenAIMedia } from "./openai-media";
import {
  extractOpenAIChatInput,
  extractOpenAIResponsesInput,
  extractOpenAIResponsesMetadata,
  openAIResponsesWithTracedUsage,
  processImagesInOutput,
} from "./openai-span-data";

/**
 * Registers OpenAI SDK instrumentation.
 *
 * Handles instrumentation for:
 * - Chat completions (streaming and non-streaming)
 * - Embeddings
 * - Moderations
 * - Beta API (parse, stream)
 * - Responses API (create, stream, parse, compact)
 */
export function registerOpenAIInstrumentation(): void {
  openAIChannels.decisionsCreate.intercept(
    (target, receiver, args, additional) =>
      traceOpenAIDecisions(() => Reflect.apply(target, receiver, args), {
        arguments: args,
        self: receiver,
        additional,
      }),
  );
  openAIChannels.agentsTraceStart.intercept(interceptOpenAIAgentsTraceStart);
  openAIChannels.agentsTraceCapture.intercept(
    interceptOpenAIAgentsTraceCapture,
  );
  openAIChannels.agentsTraceFail.intercept(interceptOpenAIAgentsTraceFail);
  openAIChannels.filesCreateTraced.intercept(interceptOpenAIFilesCreateTraced);
  openAIChannels.batchesRetrieveTraced.intercept(
    interceptOpenAIBatchesRetrieveTraced,
  );
  openAIChannels.batchesCompleteTrace.intercept(
    interceptOpenAIBatchTraceComplete,
  );

  openAIChannels.imagesGenerate.intercept(
    (target, receiver, args, additional) =>
      traceOpenAIMedia(
        () => Reflect.apply(target, receiver, args),
        { arguments: args, self: receiver, additional },
        openAIChannels.imagesGenerate.channelName,
        "generate",
      ),
  );
  openAIChannels.imagesEdit.intercept((target, receiver, args, additional) =>
    traceOpenAIMedia(
      () => Reflect.apply(target, receiver, args),
      { arguments: args, self: receiver, additional },
      openAIChannels.imagesEdit.channelName,
      "edit",
    ),
  );
  openAIChannels.imagesCreateVariation.intercept(
    (target, receiver, args, additional) =>
      traceOpenAIMedia(
        () => Reflect.apply(target, receiver, args),
        { arguments: args, self: receiver, additional },
        openAIChannels.imagesCreateVariation.channelName,
        "variation",
      ),
  );
  openAIChannels.audioSpeechCreate.intercept(
    (target, receiver, args, additional) =>
      traceOpenAIMedia(
        () => Reflect.apply(target, receiver, args),
        { arguments: args, self: receiver, additional },
        openAIChannels.audioSpeechCreate.channelName,
        "speech",
      ),
  );
  openAIChannels.audioTranscriptionsCreate.intercept(
    (target, receiver, args, additional) =>
      traceOpenAIMedia(
        () => Reflect.apply(target, receiver, args),
        { arguments: args, self: receiver, additional },
        openAIChannels.audioTranscriptionsCreate.channelName,
        "transcribe",
      ),
  );
  openAIChannels.audioTranslationsCreate.intercept(
    (target, receiver, args, additional) =>
      traceOpenAIMedia(
        () => Reflect.apply(target, receiver, args),
        { arguments: args, self: receiver, additional },
        openAIChannels.audioTranslationsCreate.channelName,
        "translate",
      ),
  );

  const chatCompletionConfig = {
    name: "Chat Completion",
    type: SpanTypeAttribute.LLM,
    extractInput: ([params]) => extractOpenAIChatInput(params),
    extractChunkMetadata: (chunk) =>
      serviceTierMetadata({
        served: isObject(chunk) ? chunk.service_tier : undefined,
      }),
    extractMetadata: (result, event) => ({
      ...serviceTierMetadata({ served: result?.service_tier }),
      ...vercelAutoRoutingMetadata(
        result?.choices?.[0]?.message?.provider_metadata?.gateway,
        event?.arguments?.[0].model,
      ),
    }),
    extractOutput: (result, event) =>
      processChatCompletionOutput(
        result?.choices,
        event?.arguments?.[0].audio?.format,
        event?.arguments?.[0].model,
      ),
    extractMetrics: (result, startTime, event) => {
      const metrics = withCachedMetric(
        parseMetricsFromUsage(result?.usage),
        result,
        event,
      );
      applyVercelAutoRoutingCost(
        metrics,
        result?.choices?.[0]?.message?.provider_metadata?.gateway,
        event?.arguments?.[0].model,
      );
      if (startTime) {
        metrics.time_to_first_token = getCurrentUnixTimestamp() - startTime;
      }
      return metrics;
    },
    aggregateChunks: (chunks, result, event) =>
      aggregateChatCompletionChunks(
        chunks,
        result,
        event,
        event?.arguments?.[0].model,
      ),
  } satisfies StreamingChannelSpanConfig<
    typeof openAIChannels.chatCompletionsCreate
  >;

  // Chat Completions - supports streaming
  openAIChannels.chatCompletionsCreate.intercept(
    (target, receiver, args, additional) =>
      traceStreamingCall<typeof openAIChannels.chatCompletionsCreate>(
        () => Reflect.apply(target, receiver, args),
        {
          ...additional,
          arguments: args,
          self: receiver,
          get response() {
            return additional.responseInfo?.response ?? additional.response;
          },
        },
        {
          instrumentationName: INSTRUMENTATION_NAMES.OPENAI,
          ...chatCompletionConfig,
        },
      ),
  );

  // Embeddings
  openAIChannels.embeddingsCreate.intercept(
    (target, receiver, args, additional) =>
      traceAsyncCall<typeof openAIChannels.embeddingsCreate>(
        () => Reflect.apply(target, receiver, args),
        {
          ...additional,
          arguments: args,
          self: receiver,
          get response() {
            return additional.responseInfo?.response ?? additional.response;
          },
        },
        {
          instrumentationName: INSTRUMENTATION_NAMES.OPENAI,
          name: "Embedding",
          type: SpanTypeAttribute.LLM,
          extractInput: ([params]) => {
            const { input, ...metadata } = params;
            return {
              input,
              metadata: { ...metadata, provider: "openai" },
            };
          },
          extractOutput: (result) => {
            const embedding = result?.data?.[0]?.embedding;
            return Array.isArray(embedding)
              ? { embedding_length: embedding.length }
              : undefined;
          },
          extractMetrics: (result, _startTime, endEvent) => {
            return withCachedMetric(
              parseMetricsFromUsage(result?.usage),
              result,
              endEvent,
            );
          },
        },
      ),
  );

  // Beta Chat Completions Parse
  openAIChannels.betaChatCompletionsParse.intercept(
    (target, receiver, args, additional) =>
      traceStreamingCall<typeof openAIChannels.betaChatCompletionsParse>(
        () => Reflect.apply(target, receiver, args),
        {
          ...additional,
          arguments: args,
          self: receiver,
          get response() {
            return additional.responseInfo?.response ?? additional.response;
          },
        },
        {
          instrumentationName: INSTRUMENTATION_NAMES.OPENAI,
          ...chatCompletionConfig,
        },
      ),
  );

  // Beta Chat Completions Stream (sync method returning event-based stream)
  openAIChannels.betaChatCompletionsStream.intercept(
    (target, receiver, args, additional) => {
      let routed = false;
      return traceSyncStreamCall<
        typeof openAIChannels.betaChatCompletionsStream
      >(
        () => Reflect.apply(target, receiver, args),
        {
          ...additional,
          arguments: args,
          self: receiver,
          get response() {
            return additional.responseInfo?.response ?? additional.response;
          },
        },
        {
          instrumentationName: INSTRUMENTATION_NAMES.OPENAI,
          name: "Chat Completion",
          type: SpanTypeAttribute.LLM,
          extractInput: ([params]) => extractOpenAIChatInput(params),
          extractFromChunk: (chunk) => {
            const gateway =
              chunk?.choices?.[0]?.delta?.provider_metadata?.gateway;
            const metadata = serviceTierMetadata({
              served: chunk?.service_tier,
            });
            const route =
              gateway && vercelAutoRoutingMetadata(gateway, args[0].model);
            if (route) routed = true;
            // A usage-only chunk can follow the final routing delta.
            if (!route && !(routed && chunk?.usage)) return { metadata };
            const metrics = parseMetricsFromUsage(chunk?.usage);
            applyVercelAutoRoutingCost(metrics, gateway, args[0].model);
            return {
              metadata: { ...metadata, ...route },
              metrics: Object.keys(metrics).length ? metrics : undefined,
            };
          },
          // The SDK can also copy the final delta onto the assembled message.
          extractChatCompletionOutput: (choices) =>
            Array.isArray(choices) &&
            choices.some((choice) =>
              isVercelAutoRouted(
                choice.message?.provider_metadata?.gateway,
                args[0].model,
              ),
            )
              ? processChatCompletionOutput(
                  choices,
                  args[0].audio?.format,
                  args[0].model,
                )
              : choices,
        },
      );
    },
  );

  // Moderations
  openAIChannels.moderationsCreate.intercept(
    (target, receiver, args, additional) =>
      traceAsyncCall<typeof openAIChannels.moderationsCreate>(
        () => Reflect.apply(target, receiver, args),
        {
          ...additional,
          arguments: args,
          self: receiver,
          get response() {
            return additional.responseInfo?.response ?? additional.response;
          },
        },
        {
          instrumentationName: INSTRUMENTATION_NAMES.OPENAI,
          name: "Moderation",
          type: SpanTypeAttribute.LLM,
          extractInput: ([params]) => {
            const { input, ...metadata } = params;
            return {
              input,
              metadata: { ...metadata, provider: "openai" },
            };
          },
          extractOutput: (result) => {
            return result?.results;
          },
          extractMetrics: (result, _startTime, endEvent) => {
            return withCachedMetric(
              parseMetricsFromUsage(result?.usage),
              result,
              endEvent,
            );
          },
        },
      ),
  );

  const responseConfig = {
    name: "openai.responses.create",
    type: SpanTypeAttribute.LLM,
    extractInput: ([params]) => extractOpenAIResponsesInput(params),
    extractChunkMetadata: (chunk) =>
      serviceTierMetadata({ served: chunk?.response?.service_tier }),
    extractOutput: (result) => {
      return processImagesInOutput(result?.output);
    },
    extractMetadata: (result, event) =>
      extractOpenAIResponsesMetadata(result, event?.arguments?.[0].model),
    extractMetrics: (result, startTime, event) => {
      const metrics = withCachedMetric(
        parseMetricsFromUsage(result?.usage),
        result,
        event,
      );
      applyVercelAutoRoutingCost(
        metrics,
        result?.provider_metadata?.gateway,
        event?.arguments?.[0].model,
      );
      if (startTime) {
        metrics.time_to_first_token = getCurrentUnixTimestamp() - startTime;
      }
      return metrics;
    },
    aggregateChunks: (chunks, result, event) =>
      aggregateResponseStreamEvents(
        chunks,
        result,
        event,
        event?.arguments?.[0].model,
      ),
  } satisfies StreamingChannelSpanConfig<typeof openAIChannels.responsesCreate>;
  const responseStreamSpans = new WeakSet();

  // Responses API - create (supports streaming via stream=true param)
  openAIChannels.responsesCreate.intercept(
    (target, receiver, args, additional) =>
      traceStreamingCall<typeof openAIChannels.responsesCreate>(
        () => Reflect.apply(target, receiver, args),
        {
          ...additional,
          arguments: args,
          self: receiver,
          get response() {
            return additional.responseInfo?.response ?? additional.response;
          },
        },
        {
          instrumentationName: INSTRUMENTATION_NAMES.OPENAI,
          ...responseConfig,
          shouldTrace: ([, options]) => {
            // Only skip the helper's own request. User listeners can start
            // other requests in the same async context. OpenAI moved the
            // helper marker from headers to __metadata in v7.
            if (!isObject(options) || !responseStreamSpans.has(currentSpan())) {
              return true;
            }
            return !(
              (isObject(options.headers) &&
                options.headers["X-Stainless-Helper-Method"] === "stream") ||
              (isObject(options.__metadata) &&
                options.__metadata.helperMethod === "stream")
            );
          },
          onComplete: ({ chunks, result, span }) => {
            if (span === NOOP_SPAN) return;
            const responses = chunks
              ? chunks.map((chunk) =>
                  TERMINAL_RESPONSE_EVENT_TYPES.has(chunk?.type)
                    ? chunk.response
                    : undefined,
                )
              : [result];
            for (const response of responses) {
              if (isObject(response) && isObject(response.usage)) {
                openAIResponsesWithTracedUsage.add(response);
              }
            }
          },
        },
      ),
  );

  // Responses API - stream (sync method returning event-based stream)
  openAIChannels.responsesStream.intercept(
    (target, receiver, args, additional) =>
      traceSyncStreamCall<typeof openAIChannels.responsesStream>(
        () => Reflect.apply(target, receiver, args),
        {
          ...additional,
          arguments: args,
          self: receiver,
          get response() {
            return additional.responseInfo?.response ?? additional.response;
          },
        },
        {
          instrumentationName: INSTRUMENTATION_NAMES.OPENAI,
          ...responseConfig,
          extractInput: ([params], _event, span) => {
            if (span !== NOOP_SPAN) responseStreamSpans.add(span);
            return extractOpenAIResponsesInput(params);
          },
          extractFromEvent: (event) =>
            TERMINAL_RESPONSE_EVENT_TYPES.has(event.type)
              ? aggregateResponseStreamEvents(
                  [event],
                  undefined,
                  undefined,
                  args[0].model,
                )
              : {
                  metadata: serviceTierMetadata({
                    served: (event as OpenAIResponseStreamEvent).response
                      ?.service_tier,
                  }),
                },
        },
      ),
  );

  // Responses API - parse
  openAIChannels.responsesParse.intercept(
    (target, receiver, args, additional) =>
      traceStreamingCall<typeof openAIChannels.responsesParse>(
        () => Reflect.apply(target, receiver, args),
        {
          ...additional,
          arguments: args,
          self: receiver,
          get response() {
            return additional.responseInfo?.response ?? additional.response;
          },
        },
        {
          instrumentationName: INSTRUMENTATION_NAMES.OPENAI,
          ...responseConfig,
          name: "openai.responses.parse",
        },
      ),
  );

  // Responses API - compact
  openAIChannels.responsesCompact.intercept(
    (target, receiver, args, additional) =>
      traceAsyncCall<typeof openAIChannels.responsesCompact>(
        () => Reflect.apply(target, receiver, args),
        {
          ...additional,
          arguments: args,
          self: receiver,
          get response() {
            return additional.responseInfo?.response ?? additional.response;
          },
        },
        {
          instrumentationName: INSTRUMENTATION_NAMES.OPENAI,
          name: "openai.responses.compact",
          type: SpanTypeAttribute.LLM,
          extractInput: ([params]) => extractOpenAIResponsesInput(params),
          extractOutput: (result) => {
            return processImagesInOutput(result?.output);
          },
          extractMetadata: (result) => extractOpenAIResponsesMetadata(result),
          extractMetrics: (result, startTime, endEvent) => {
            const metrics = withCachedMetric(
              parseMetricsFromUsage(result?.usage),
              result,
              endEvent,
            );
            if (startTime) {
              metrics.time_to_first_token =
                getCurrentUnixTimestamp() - startTime;
            }
            return metrics;
          },
        },
      ),
  );
}

function processChatCompletionOutput(
  choices: OpenAIChatChoice[] | undefined,
  audioFormat: string | undefined,
  requestedModel: unknown,
): unknown {
  const captureAttachments = _internalCaptureAttachmentsEnabled();
  return choices?.map((choice) => {
    const message = { ...choice.message };
    if (
      isVercelAutoRouted(message.provider_metadata?.gateway, requestedModel)
    ) {
      delete message.provider_metadata;
    }
    // Parsed outputs and tool arguments are application JSON, not media parts.
    if (Array.isArray(message.content)) {
      message.content = processOpenAIInputAttachments(
        message.content,
        captureAttachments,
      );
    }
    if (message.audio) {
      const processed = processOpenAIInputAttachments(
        { role: "assistant", audio: message.audio },
        captureAttachments,
        audioFormat,
      );
      if (isObject(processed))
        Object.assign(message, { audio: processed.audio });
    }
    return { ...choice, message };
  });
}

function getCachedMetricFromEndEvent(endEvent: unknown): number | undefined {
  if (!isObject(endEvent)) {
    return undefined;
  }

  const response = (endEvent as Record<string, unknown>).response;
  if (!isObject(response)) {
    return undefined;
  }

  const headers = (response as { headers?: unknown }).headers;
  if (!headers || typeof (headers as Headers).get !== "function") {
    return undefined;
  }

  return getCachedMetricFromHeaders(headers as Headers);
}

function withCachedMetric(
  metrics: Record<string, number>,
  result: unknown,
  endEvent?: unknown,
): Record<string, number> {
  if (metrics.cached !== undefined) {
    return metrics;
  }

  const cachedFromEvent = getCachedMetricFromEndEvent(endEvent);
  if (cachedFromEvent !== undefined) {
    return {
      ...metrics,
      cached: cachedFromEvent,
    };
  }

  if (!isObject(result)) {
    return metrics;
  }

  const cached = (result as Record<string, unknown>)[
    BRAINTRUST_CACHED_STREAM_METRIC
  ];

  if (typeof cached !== "number") {
    return metrics;
  }

  return {
    ...metrics,
    cached,
  };
}

function mergeLogprobTokens(
  existing: OpenAIChatLogprobs["content"] | OpenAIChatLogprobs["refusal"],
  incoming: OpenAIChatLogprobs["content"] | OpenAIChatLogprobs["refusal"],
): OpenAIChatLogprobs["content"] | OpenAIChatLogprobs["refusal"] {
  if (incoming === undefined) {
    return existing;
  }

  if (incoming === null) {
    return existing ?? null;
  }

  if (Array.isArray(existing)) {
    return [...existing, ...incoming];
  }

  return [...incoming];
}

function aggregateChatLogprobs(
  existing: OpenAIChatLogprobs | null | undefined,
  incoming: OpenAIChatLogprobs | null | undefined,
): OpenAIChatLogprobs | null | undefined {
  if (incoming === undefined) {
    return existing;
  }

  if (incoming === null) {
    return existing ?? null;
  }

  const aggregated: OpenAIChatLogprobs =
    existing && existing !== null
      ? { ...existing, ...incoming }
      : { ...incoming };

  const content = mergeLogprobTokens(existing?.content, incoming.content);
  if (content !== undefined) {
    aggregated.content = content;
  }

  const refusal = mergeLogprobTokens(existing?.refusal, incoming.refusal);
  if (refusal !== undefined) {
    aggregated.refusal = refusal;
  }

  return aggregated;
}

type AggregatedChatChoice = {
  index: number;
  role: string | undefined;
  content: string | undefined;
  reasoning_content: string | null | undefined;
  refusal: string | undefined;
  audio: NonNullable<OpenAIChatChoice["message"]["audio"]> | undefined;
  toolCallsByIndex: Map<
    number,
    NonNullable<OpenAIChatChoice["message"]["tool_calls"]>[number]
  >;
  logprobs: OpenAIChatLogprobs | null | undefined;
  finish_reason: string | null | undefined;
};

function createAggregatedChatChoice(index: number): AggregatedChatChoice {
  return {
    index,
    role: undefined,
    content: undefined,
    reasoning_content: undefined,
    refusal: undefined,
    audio: undefined,
    toolCallsByIndex: new Map(),
    logprobs: undefined,
    finish_reason: undefined,
  };
}

function toChatChoice(choice: AggregatedChatChoice): OpenAIChatChoice {
  const toolCalls = Array.from(choice.toolCallsByIndex.entries())
    .sort(([left], [right]) => left - right)
    .map(([, toolCall]) => toolCall);

  return {
    index: choice.index,
    message: {
      role: choice.role,
      content: choice.content,
      ...(choice.reasoning_content !== undefined
        ? { reasoning_content: choice.reasoning_content }
        : {}),
      ...(choice.refusal !== undefined ? { refusal: choice.refusal } : {}),
      ...(choice.audio !== undefined ? { audio: choice.audio } : {}),
      tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
    },
    logprobs: choice.logprobs ?? null,
    finish_reason: choice.finish_reason,
  };
}

// Some OpenAI-compatible providers omit `index` on streamed tool call deltas.
// Match existing ids before starting a new call; a delta without an id
// continues the latest one.
function resolveToolCallIndex(
  toolCallsByIndex: AggregatedChatChoice["toolCallsByIndex"],
  toolDelta: { index?: number | null; id?: string },
): number {
  if (typeof toolDelta.index === "number") {
    return toolDelta.index;
  }
  if (toolDelta.id) {
    for (const [index, toolCall] of toolCallsByIndex) {
      if (toolCall.id === toolDelta.id) {
        return index;
      }
    }
  }
  if (toolCallsByIndex.size === 0) {
    return 0;
  }
  const lastIndex = Math.max(...toolCallsByIndex.keys());
  const lastId = toolCallsByIndex.get(lastIndex)?.id;
  return toolDelta.id && lastId && lastId !== toolDelta.id
    ? lastIndex + 1
    : lastIndex;
}

/**
 * Aggregate chat completion chunks into a single response.
 * Combines role (first), content, reasoning_content and audio transcripts (concatenated),
 * tool_calls (by index), finish_reason (last), and usage (last chunk).
 */
export function aggregateChatCompletionChunks(
  chunks: OpenAIChatCompletionChunk[],
  streamResult?: unknown,
  endEvent?: unknown,
  requestedModel?: unknown,
): {
  output: OpenAIChatChoice[];
  metrics: Record<string, number>;
  metadata?: Record<string, unknown>;
} {
  const metadata: Record<string, unknown> = {};
  const choicesByIndex = new Map<number, AggregatedChatChoice>();
  let metrics: Record<string, number> = {};

  for (const chunk of chunks) {
    Object.assign(
      metadata,
      serviceTierMetadata({ served: chunk.service_tier }),
    );
    if (chunk.usage) {
      metrics = {
        ...metrics,
        ...parseMetricsFromUsage(chunk.usage),
      };
    }

    const choices = chunk.choices;
    if (!choices?.length) {
      continue;
    }

    for (const choice of choices) {
      const choiceIndex = choice.index;
      let aggregatedChoice = choicesByIndex.get(choiceIndex);
      if (!aggregatedChoice) {
        aggregatedChoice = createAggregatedChatChoice(choiceIndex);
        choicesByIndex.set(choiceIndex, aggregatedChoice);
      }

      if (choice.finish_reason) {
        aggregatedChoice.finish_reason = choice.finish_reason;
      }

      aggregatedChoice.logprobs = aggregateChatLogprobs(
        aggregatedChoice.logprobs,
        choice.logprobs,
      );

      const delta = choice.delta;
      if (!delta) {
        continue;
      }

      if (delta.finish_reason) {
        aggregatedChoice.finish_reason = delta.finish_reason;
      }

      const gateway = delta.provider_metadata?.gateway;
      if (gateway) {
        Object.assign(
          metadata,
          vercelAutoRoutingMetadata(gateway, requestedModel),
        );
        applyVercelAutoRoutingCost(metrics, gateway, requestedModel);
      }

      if (!aggregatedChoice.role && delta.role) {
        aggregatedChoice.role = delta.role;
      }

      if (delta.content) {
        aggregatedChoice.content =
          (aggregatedChoice.content || "") + delta.content;
      }

      if (typeof delta.reasoning_content === "string") {
        aggregatedChoice.reasoning_content =
          (aggregatedChoice.reasoning_content ?? "") + delta.reasoning_content;
      } else if (delta.reasoning_content === null) {
        // Retain explicit nulls, but never discard text from earlier chunks.
        aggregatedChoice.reasoning_content ??= null;
      }

      if (delta.refusal) {
        aggregatedChoice.refusal =
          (aggregatedChoice.refusal || "") + delta.refusal;
      }

      if (delta.audio) {
        const { id, expires_at: expiresAt, transcript } = delta.audio;
        if (
          id !== undefined ||
          expiresAt !== undefined ||
          transcript !== undefined
        ) {
          aggregatedChoice.audio ??= {};
          if (id !== undefined) {
            aggregatedChoice.audio.id = id;
          }
          if (expiresAt !== undefined) {
            aggregatedChoice.audio.expires_at = expiresAt;
          }
          if (transcript !== undefined) {
            aggregatedChoice.audio.transcript =
              (aggregatedChoice.audio.transcript || "") + transcript;
          }
        }
      }

      if (delta.tool_calls) {
        for (const toolDelta of delta.tool_calls) {
          const toolIndex = resolveToolCallIndex(
            aggregatedChoice.toolCallsByIndex,
            toolDelta,
          );
          let aggregatedToolCall =
            aggregatedChoice.toolCallsByIndex.get(toolIndex);
          if (!aggregatedToolCall) {
            aggregatedToolCall = {
              function: { arguments: "" },
            };
            aggregatedChoice.toolCallsByIndex.set(
              toolIndex,
              aggregatedToolCall,
            );
          }

          if (toolDelta.id !== undefined) {
            aggregatedToolCall.id = toolDelta.id;
          }
          if (toolDelta.type !== undefined) {
            aggregatedToolCall.type = toolDelta.type;
          }
          if (toolDelta.function?.name !== undefined) {
            aggregatedToolCall.function.name = toolDelta.function.name;
          }
          if (toolDelta.function?.arguments !== undefined) {
            aggregatedToolCall.function.arguments +=
              toolDelta.function.arguments;
          }
        }
      }
    }
  }

  metrics = withCachedMetric(metrics, streamResult, endEvent);
  const output = Array.from(choicesByIndex.values())
    .sort((left, right) => left.index - right.index)
    .map(toChatChoice);

  return {
    metrics,
    ...(Object.keys(metadata).length ? { metadata } : {}),
    output:
      output.length > 0
        ? output
        : [toChatChoice(createAggregatedChatChoice(0))],
  };
}

// A Responses API stream ends with one of these events. Streams that hit
// `max_output_tokens` or a content filter end with `response.incomplete`, and
// streams that error server-side end with `response.failed`. All of them carry
// the final `response` object with output and usage.
const TERMINAL_RESPONSE_EVENT_TYPES = new Set([
  "response.completed",
  "response.incomplete",
  "response.failed",
]);

export function aggregateResponseStreamEvents(
  chunks: OpenAIResponseStreamEvent[],
  _streamResult?: unknown,
  endEvent?: unknown,
  requestedModel?: unknown,
): {
  output: any;
  metrics: Record<string, number>;
  metadata?: Record<string, any>;
  error?: string;
} {
  let output: any = undefined;
  let metrics: Record<string, number> = {};
  let metadata: Record<string, any> | undefined = undefined;
  let error: string | undefined = undefined;

  for (const chunk of chunks) {
    const tier = serviceTierMetadata({ served: chunk?.response?.service_tier });
    if (Object.keys(tier).length) metadata = Object.assign({}, metadata, tier);
    if (!chunk?.response || !TERMINAL_RESPONSE_EVENT_TYPES.has(chunk.type)) {
      continue;
    }

    const response = chunk.response;
    if (response.output !== undefined) {
      output = processImagesInOutput(response.output);
    }

    const rest = extractOpenAIResponsesMetadata(response, requestedModel);
    if (rest) metadata = { ...(metadata ?? {}), ...rest };

    metrics = parseMetricsFromUsage(response.usage);
    applyVercelAutoRoutingCost(
      metrics,
      response.provider_metadata?.gateway,
      requestedModel,
    );
    if (chunk.type === "response.failed" && response.error) {
      error = `${response.error.code}: ${response.error.message}`;
    }
  }

  return {
    output,
    metrics: withCachedMetric(metrics, undefined, endEvent),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(error !== undefined ? { error } : {}),
  };
}

export { parseMetricsFromUsage };
