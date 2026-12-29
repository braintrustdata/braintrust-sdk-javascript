import { DEFAULT_STREAMING_ATTACHMENT_BUFFER_BYTES } from "../config";
import { pickExtractionProperties } from "./extraction-properties";
import { serviceTierMetadata } from "../core/service-tier";
import type { VercelGatewayMetadata } from "../../vendor-sdk-types/vercel-ai-gateway";
import {
  isVercelAutoRouted,
  vercelAutoRoutingMetadata,
} from "./vercel-ai-gateway";
import { aiSDKServiceTierMetadata } from "./ai-sdk-service-tier";
import { traceAISDKCodeMode } from "./ai-sdk-code-mode";
import {
  currentAISDKToolSpan,
  isAISDKTelemetryModelCall,
  traceAISDKTool,
} from "./ai-sdk-tool-tracing";
import { prepareTypedAttachments } from "../../typed-attachments";
import { aiSDKBatchChannels } from "./ai-sdk-batch-interceptors";
import {
  captureAISDKBatchStart,
  captureAISDKBatchCompletion,
} from "./ai-sdk-batch-instrumentation";
import type { ReturnOf } from "../core/interceptor-definitions";
import { debugLogger } from "../../debug-logger";
import { toLoggedError } from "../core";
import {
  traceAsyncCall,
  traceStreamingCall,
  traceSyncStreamCall,
} from "../core/tracing";
import { observeResult, runInstrumentation } from "../core/observe-result";

import {
  SpanTypeAttribute,
  isObject,
  isPromiseLike,
} from "../../../util/index";
import {
  _internalCaptureAttachmentsEnabled,
  _internalStartSpanWithInitialMerge,
  Attachment,
  BaseAttachment,
  CAPTURE_ATTACHMENTS,
  currentSpan,
  deepCopyEvent,
  startSpan,
  withCurrent,
  type Span,
} from "../../logger/core";
import {
  INSTRUMENTATION_NAMES,
  withSpanInstrumentationName,
} from "../../span-origin";
import {
  convertDataToBlob,
  getExtensionFromMediaType,
  isEnvFlagEnabled,
  omitMediaData,
  processInputAttachments,
} from "../../wrappers/attachment-utils";
import { normalizeAISDKLoggedOutput } from "../../wrappers/ai-sdk/normalize-logged-output";
import { serializeAISDKToolsForLogging } from "../../wrappers/ai-sdk/tool-serialization";
import { braintrustAISDKTelemetry } from "../../wrappers/ai-sdk/telemetry";
import {
  runWithHarnessTurnParent,
  startHarnessTurnChildSpan,
  captureHarnessCreateSessionParent,
  endHarnessTurn,
  harnessContinuationParent,
  registerHarnessSessionParent,
  registerHarnessTurnSpan,
  settleHarnessTurn,
  updateHarnessTurn,
  type HarnessTurnParent,
} from "../../wrappers/ai-sdk/harness-agent-context";
import {
  currentWorkflowAgentWrapperSpan,
  registerWorkflowAgentWrapperSpan,
  unregisterWorkflowAgentWrapperSpan,
} from "../../wrappers/ai-sdk/workflow-agent-context";
import { zodToJsonSchema } from "../../zod/utils";
import {
  aiSDKChannels,
  type AISDKChannelContext,
  BRAINTRUST_WRAPPED_AI_SDK_MODEL,
  harnessAgentChannels,
  workflowAgentChannels,
} from "./ai-sdk-interceptors";
import type {
  AISDKSpeechStreamPart,
  AISDKStreamAudioParams,
  AISDKStreamAudioResult,
} from "../../vendor-sdk-types/ai-sdk-common";
import { interceptAISDKRealtimeSession } from "./ai-sdk-realtime-instrumentation";
import { aiSDKVideoChannels } from "./ai-sdk-video-interceptors";
import {
  captureAISDKVideoCompletion,
  captureAISDKVideoStart,
  prepareAISDKVideoInput,
  videoMediaPart,
} from "./ai-sdk-video-instrumentation";
import { extractTokenMetrics } from "./ai-sdk-metrics";
import {
  isAutoInstrumentationSuppressed,
  runWithAutoInstrumentationSuppressed,
} from "../auto-instrumentation-suppression";
import { getCurrentUnixTimestamp } from "../../util";
import type {
  AISDK,
  AISDKCallParams,
  AISDKEmbedParams,
  AISDKExtractionInput,
  AISDKExtractionResult,
  AISDKEvaluateParams,
  AISDKEvaluationResult,
  AISDKEmbeddingResult,
  AISDKGenerateImageParams,
  AISDKGeneratedFile,
  AISDKGenerateSpeechParams,
  AISDKTranscribeParams,
  AISDKHarnessAgentCallParams,
  AISDKHarnessAgentSettings,
  AISDKLanguageModel,
  AISDKModel,
  AISDKModelStreamChunk,
  AISDKOutputObject,
  AISDKOutputResponseFormat,
  AISDKRerankParams,
  AISDKRerankResult,
  AISDKResult,
  AISDKTool,
  AISDKTools,
  AISDKUsage,
} from "../../vendor-sdk-types/ai-sdk";
import type {
  AISDKV7CreateTelemetryDispatcherArgs,
  AISDKV7Telemetry,
  AISDKV7TelemetryGlobal,
  AISDKV7TelemetryOptions,
} from "../../vendor-sdk-types/ai-sdk-v7-telemetry";
import {
  BRAINTRUST_AI_SDK_V7_TELEMETRY,
  BRAINTRUST_AI_SDK_V7_OPERATION_KEY as AI_SDK_V7_OPERATION_KEY,
} from "../../vendor-sdk-types/ai-sdk-v7-telemetry";

import {
  aiSDKModelOutputToolNames,
  applyAISDKToolModelOutputs,
  hasAISDKToolModelOutput,
} from "../../wrappers/ai-sdk/tool-model-output";

import {
  isAsyncIterable,
  observeByteStream,
  patchStreamIfNeeded,
} from "../core/stream-patcher";
import type { ChannelMessage } from "../core/tracing-types";
import { codeModeChannels } from "./ai-sdk-interceptors";

import {
  currentCloudflareThinkRun,
  cloudflareThinkHarnessRun,
} from "./cloudflare-think-context";

interface AISDKInstrumentationConfig {
  /**
   * List of JSON paths to remove from output field.
   * Uses dot notation with array wildcards: "steps[].request.body"
   */
  denyOutputPaths?: string[];
  streamingAttachmentBufferBytes?: number;
}

/**
 * Default paths to omit from AI SDK output logging.
 * These contain redundant or verbose data that's not useful for tracing.
 */
export const DEFAULT_DENY_OUTPUT_PATHS: string[] = [
  "rawResponse.headers",
  "responseMessages",
  // v5
  "request.body",
  "request.headers",
  "responses[].headers",
  "response.body",
  "response.headers",
  "steps[].request.body",
  "steps[].request.headers",
  "steps[].responses[].headers",
  "steps[].response.body",
  "steps[].response.headers",
];

const AUTO_PATCHED_MODEL = Symbol.for("braintrust.ai-sdk.auto-patched-model");
const AUTO_PATCHED_TOOL = Symbol.for("braintrust.ai-sdk.auto-patched-tool");
const AUTO_PATCHED_V7_TELEMETRY_DISPATCHER = Symbol.for(
  "braintrust.ai-sdk.v7.auto-patched-telemetry-dispatcher",
);
const RUNTIME_DENY_OUTPUT_PATHS = Symbol.for(
  "braintrust.ai-sdk.deny-output-paths",
);
let aiSDKV7TelemetryOperationCounter = 0;
const TRANSPORT_PAYLOAD_ROOT_PATHS = [
  "rawResponse",
  "request",
  "response",
  "responses[]",
  "steps[].request",
  "steps[].response",
  "steps[].responses[]",
];

const AI_SDK_V7_TELEMETRY_CALLBACKS = [
  "onStart",
  "onStepStart",
  "onStepError",
  "onLanguageModelCallStart",
  "onLanguageModelCallEnd",
  "onToolExecutionStart",
  "onToolExecutionEnd",
  "onChunk",
  "onStepEnd",
  "onStepFinish",
  "onObjectStepStart",
  "onObjectStepEnd",
  "onEmbedStart",
  "onEmbedEnd",
  "onRerankStart",
  "onRerankEnd",
  "experimental_onExtractStart",
  "experimental_onExtractEnd",
  "experimental_onEvaluateStart",
  "experimental_onEvaluateEnd",
  "experimental_onDecideStart",
  "experimental_onDecideEnd",
  "onEnd",
  "onAbort",
  "onError",
] as const;

/**
 * Internal AI SDK consumer that subscribes to instrumentation channels
 * and creates Braintrust spans.
 *
 * This consumer handles:
 * - generateText (async function)
 * - streamText (function returning stream)
 * - generateObject (async function)
 * - streamObject (function returning stream)
 * - embed (async function)
 * - embedMany (async function)
 * - rerank (async function)
 * - Agent.generate (async method)
 * - Agent.stream (async method returning stream)
 * - ToolLoopAgent.generate (async method)
 * - ToolLoopAgent.stream (async method returning stream)
 * - WorkflowAgent.stream (async method returning stream)
 *
 * The consumer automatically extracts:
 * - Model and provider information
 * - Token usage metrics
 * - Tool calls and structured outputs
 * - Streaming responses with time-to-first-token
 */
class AISDKInstrumentationConsumer {
  private config: AISDKInstrumentationConfig;

  constructor(config: AISDKInstrumentationConfig = {}) {
    this.config = config;
  }

  public register(): void {
    this.subscribeToAISDK();
  }

  private subscribeToAISDK(): void {
    const denyOutputPaths =
      this.config.denyOutputPaths || DEFAULT_DENY_OUTPUT_PATHS;

    aiSDKBatchChannels.start.intercept(async (target, receiver, args) => {
      await Reflect.apply(target, receiver, args);
      return captureAISDKBatchStart(args[0]);
    });
    aiSDKBatchChannels.complete.intercept(async (target, receiver, args) => {
      await Reflect.apply(target, receiver, args);
      await captureAISDKBatchCompletion(args[0], denyOutputPaths);
    });
    aiSDKVideoChannels.start.intercept(async (target, receiver, args) => {
      await Reflect.apply(target, receiver, args);
      return captureAISDKVideoStart(args[0]);
    });
    aiSDKVideoChannels.complete.intercept(async (target, receiver, args) => {
      await Reflect.apply(target, receiver, args);
      captureAISDKVideoCompletion(args[0], denyOutputPaths);
    });

    codeModeChannels.run.intercept((target, receiver, [input]) =>
      traceAISDKCodeMode(
        (params) => Reflect.apply(target, receiver, [params]),
        input,
      ),
    );
    interceptAISDKV7TelemetryDispatcher();
    interceptAISDKEvaluate(denyOutputPaths);
    aiSDKChannels.extract.intercept((target, receiver, args, additional) =>
      traceAsyncCall<typeof aiSDKChannels.extract>(
        () =>
          runWithAutoInstrumentationSuppressed(() =>
            Reflect.apply(target, receiver, args),
          ),
        { ...additional, arguments: args, self: receiver },
        {
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          name: "extract",
          type: SpanTypeAttribute.EXTRACTION,
          shouldTrace: () => args[0].telemetry?.isEnabled !== false,
          extractInput: ([params]) => ({
            input:
              params.telemetry?.recordInputs === false
                ? undefined
                : processAISDKExtractionInput(params),
            metadata: extractBaseMetadata(params.model),
          }),
          extractOutput: (result, event) =>
            args[0].telemetry?.recordOutputs === false
              ? undefined
              : processAISDKExtractionOutput(
                  result,
                  resolveDenyOutputPaths(event, denyOutputPaths),
                ),
          extractMetrics: (result) => extractTokenMetrics(result),
          extractMetadata: extractionResultMetadata,
        },
      ),
    );
    aiSDKChannels.resolveLanguageModel.intercept((target, receiver, args) => {
      const model = Reflect.apply(target, receiver, args);
      if (typeof args[0] !== "string") return model;
      const patch = pendingGatewayModels.get(currentSpan());
      if (!patch) return model;
      return (
        runInstrumentation(() =>
          model.provider === "gateway" ? patch(model) : model,
        ) ?? model
      );
    });
    interceptAISDKModelGenerate(denyOutputPaths);
    interceptAISDKModelStream(denyOutputPaths);
    interceptAISDKRealtimeSession(denyOutputPaths);
    interceptAISDKSteering();
    subscribeToHarnessAgentCreateSession();
    interceptHarnessAgentSteer();
    harnessAgentChannels.continueGenerate.intercept(
      (target, receiver, args, additional) =>
        traceHarnessContinuation(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          denyOutputPaths,
        ),
    );
    harnessAgentChannels.continueStream.intercept(
      (target, receiver, args, additional) =>
        traceHarnessContinuation(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          denyOutputPaths,
        ),
    );

    interceptAISDKStreamTextLowMemory(denyOutputPaths);
    // generateText - async function that may return streams
    aiSDKChannels.generateText.intercept((target, receiver, args, additional) =>
      traceStreamingCall<typeof aiSDKChannels.generateText>(
        () => Reflect.apply(target, receiver, args),
        { ...additional, arguments: args, self: receiver },
        {
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          name: "generateText",
          type: SpanTypeAttribute.FUNCTION,
          extractInput: ([params], event, span) =>
            prepareAISDKCallInput(params, event, span, denyOutputPaths),
          extractOutput: (result, endEvent) => {
            finalizeAISDKChildTracing(endEvent as { [key: string]: unknown });
            return processAISDKCallOutput(result, endEvent, denyOutputPaths);
          },
          extractMetrics: (result, _startTime, endEvent) =>
            extractTopLevelAISDKMetrics(result, endEvent),
          aggregateChunks: aggregateAISDKChunks,
        },
      ),
    );

    interceptAISDKGenerateVideo(denyOutputPaths);
    interceptAISDKStreamAudio(
      denyOutputPaths,
      // Encoded audio cannot be split into valid files, so bound the buffer
      // like other streaming audio providers do.
      Math.max(
        32 * 1024 * 1024,
        2 *
          (this.config.streamingAttachmentBufferBytes ??
            DEFAULT_STREAMING_ATTACHMENT_BUFFER_BYTES),
      ),
    );
    aiSDKChannels.generateSpeech.intercept(
      (target, receiver, args, additional) =>
        traceAsyncCall<typeof aiSDKChannels.generateSpeech>(
          () =>
            runWithAutoInstrumentationSuppressed(() =>
              Reflect.apply(target, receiver, args),
            ),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "generateSpeech",
            type: SpanTypeAttribute.LLM,
            shouldTrace: () => shouldTraceAISDKAudio(args[0]),
            extractInput: ([params]) => prepareAISDKAudioInput(params),
            extractOutput: (result, event) => {
              const audio = result.audio;
              const reportedType = audio.mediaType ?? audio.mimeType;
              // AI SDK v4 reports MP3 audio using this non-IANA alias.
              const mediaType =
                reportedType === "audio/mp3" ? "audio/mpeg" : reportedType;
              const filename = `audio.${getExtensionFromMediaType(mediaType ?? "")}`;
              const output = {
                content: [
                  {
                    type: "file",
                    file: {
                      filename,
                      file_data:
                        mediaType &&
                        _internalCaptureAttachmentsEnabled() &&
                        isEnvFlagEnabled(
                          "BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS",
                        )
                          ? serializeAISDKAudio(
                              audio.uint8Array ?? audio.base64,
                              mediaType,
                            )
                          : "<omitted>",
                    },
                  },
                ],
              };
              for (const path of resolveDenyOutputPaths(
                event,
                denyOutputPaths,
              )) {
                omitAtPath(output, parsePath(path), false);
              }
              return output;
            },
            extractMetrics: () => ({}),
          },
        ),
    );
    aiSDKChannels.transcribe.intercept((target, receiver, args, additional) =>
      traceAsyncCall<typeof aiSDKChannels.transcribe>(
        () =>
          runWithAutoInstrumentationSuppressed(() =>
            Reflect.apply(target, receiver, args),
          ),
        { ...additional, arguments: args, self: receiver },
        {
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          name: "transcribe",
          shouldTrace: () => shouldTraceAISDKAudio(args[0]),
          type: SpanTypeAttribute.LLM,
          extractInput: ([params]) => prepareAISDKAudioInput(params),
          extractOutput: (result, event) =>
            omit(
              {
                content: [{ type: "text", text: result.text }],
                annotations: {
                  segments: result.segments,
                  words: result.words,
                  language: result.language,
                  duration: result.durationInSeconds,
                },
              },
              resolveDenyOutputPaths(event, denyOutputPaths),
            ),
          extractMetrics: () => ({}),
        },
      ),
    );

    // generateImage - async image generation function (v5 experimental, v6+ stable)
    aiSDKChannels.generateImage.intercept(
      (target, receiver, args, additional) =>
        traceAsyncCall<typeof aiSDKChannels.generateImage>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "generateImage",
            type: SpanTypeAttribute.LLM,
            extractInput: ([params], event) =>
              prepareAISDKGenerateImageInput(params, event.self),
            extractOutput: (result, endEvent) =>
              processAISDKGenerateImageOutput(
                result,
                resolveDenyOutputPaths(endEvent, denyOutputPaths),
              ),
            extractMetrics: (result) => extractTokenMetrics(result),
          },
        ),
    );

    // streamText - function returning stream
    aiSDKChannels.streamText.intercept((target, receiver, args, additional) =>
      traceStreamingCall<typeof aiSDKChannels.streamText>(
        () => Reflect.apply(target, receiver, args),
        { ...additional, arguments: args, self: receiver },
        {
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          name: "streamText",
          type: SpanTypeAttribute.FUNCTION,
          shouldTrace: () =>
            !currentCloudflareThinkRun() && !cloudflareThinkHarnessRun(args[0]),
          extractInput: ([params], event, span) =>
            prepareAISDKCallInput(params, event, span, denyOutputPaths),
          extractOutput: (result, endEvent) =>
            processAISDKCallOutput(result, endEvent, denyOutputPaths),
          extractMetrics: (result, startTime, endEvent) =>
            extractTopLevelAISDKMetrics(result, endEvent, startTime),
          aggregateChunks: aggregateAISDKChunks,
          patchResult: ({ endEvent, result, span, startTime }) =>
            patchAISDKStreamingResult({
              defaultDenyOutputPaths: denyOutputPaths,
              endEvent,
              result,
              span,
              startTime,
            }),
        },
      ),
    );

    // streamText - sync function returning stream (v4+, used by auto-hook)
    aiSDKChannels.streamTextSync.intercept(
      (target, receiver, args, additional) =>
        traceSyncStreamCall<typeof aiSDKChannels.streamTextSync>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "streamText",
            type: SpanTypeAttribute.FUNCTION,
            shouldTrace: () => currentCloudflareThinkRun() === undefined,
            extractInput: ([params], event, span) =>
              prepareAISDKCallInput(params, event, span, denyOutputPaths),
            patchResult: ({ endEvent, result, span, startTime }) =>
              patchAISDKStreamingResult({
                defaultDenyOutputPaths: denyOutputPaths,
                endEvent,
                result,
                span,
                startTime,
              }),
          },
        ),
    );

    // generateObject - async function that may return streams
    aiSDKChannels.generateObject.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof aiSDKChannels.generateObject>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "generateObject",
            type: SpanTypeAttribute.FUNCTION,
            extractInput: ([params], event, span) =>
              prepareAISDKCallInput(params, event, span, denyOutputPaths),
            extractOutput: (result, endEvent) => {
              finalizeAISDKChildTracing(endEvent as { [key: string]: unknown });
              return processAISDKCallOutput(result, endEvent, denyOutputPaths);
            },
            extractMetrics: (result, _startTime, endEvent) =>
              extractTopLevelAISDKMetrics(result, endEvent),
            aggregateChunks: aggregateAISDKChunks,
          },
        ),
    );

    // streamObject - function returning stream
    aiSDKChannels.streamObject.intercept((target, receiver, args, additional) =>
      traceStreamingCall<typeof aiSDKChannels.streamObject>(
        () => Reflect.apply(target, receiver, args),
        { ...additional, arguments: args, self: receiver },
        {
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          name: "streamObject",
          type: SpanTypeAttribute.FUNCTION,
          extractInput: ([params], event, span) =>
            prepareAISDKCallInput(params, event, span, denyOutputPaths),
          extractOutput: (result, endEvent) =>
            processAISDKCallOutput(result, endEvent, denyOutputPaths),
          extractMetrics: (result, startTime, endEvent) =>
            extractTopLevelAISDKMetrics(result, endEvent, startTime),
          aggregateChunks: aggregateAISDKChunks,
          patchResult: ({ endEvent, result, span, startTime }) =>
            patchAISDKStreamingResult({
              defaultDenyOutputPaths: denyOutputPaths,
              endEvent,
              result,
              span,
              startTime,
            }),
        },
      ),
    );

    // streamObject - sync function returning stream (v4+, used by auto-hook)
    aiSDKChannels.streamObjectSync.intercept(
      (target, receiver, args, additional) =>
        traceSyncStreamCall<typeof aiSDKChannels.streamObjectSync>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "streamObject",
            type: SpanTypeAttribute.FUNCTION,
            extractInput: ([params], event, span) =>
              prepareAISDKCallInput(params, event, span, denyOutputPaths),
            patchResult: ({ endEvent, result, span, startTime }) =>
              patchAISDKStreamingResult({
                defaultDenyOutputPaths: denyOutputPaths,
                endEvent,
                result,
                span,
                startTime,
              }),
          },
        ),
    );

    // embed - async embedding function
    aiSDKChannels.embed.intercept((target, receiver, args, additional) =>
      traceAsyncCall<typeof aiSDKChannels.embed>(
        () => Reflect.apply(target, receiver, args),
        { ...additional, arguments: args, self: receiver },
        {
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          name: "embed",
          type: SpanTypeAttribute.FUNCTION,
          extractInput: ([params], event) =>
            prepareAISDKEmbedInput(params, event.self),
          extractOutput: (result, endEvent) =>
            processAISDKEmbeddingOutput(
              result,
              resolveDenyOutputPaths(endEvent, denyOutputPaths),
            ),
          extractMetrics: (result, _startTime, endEvent) =>
            extractTopLevelAISDKMetrics(result, endEvent),
        },
      ),
    );

    // embedMany - async embedding batch function
    aiSDKChannels.embedMany.intercept((target, receiver, args, additional) =>
      traceAsyncCall<typeof aiSDKChannels.embedMany>(
        () => Reflect.apply(target, receiver, args),
        { ...additional, arguments: args, self: receiver },
        {
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          name: "embedMany",
          type: SpanTypeAttribute.FUNCTION,
          extractInput: ([params], event) =>
            prepareAISDKEmbedInput(params, event.self),
          extractOutput: (result, endEvent) =>
            processAISDKEmbeddingOutput(
              result,
              resolveDenyOutputPaths(endEvent, denyOutputPaths),
            ),
          extractMetrics: (result, _startTime, endEvent) =>
            extractTopLevelAISDKMetrics(result, endEvent),
        },
      ),
    );

    // rerank - async reranking function
    aiSDKChannels.rerank.intercept((target, receiver, args, additional) =>
      traceAsyncCall<typeof aiSDKChannels.rerank>(
        () => Reflect.apply(target, receiver, args),
        { ...additional, arguments: args, self: receiver },
        {
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          name: "rerank",
          type: SpanTypeAttribute.FUNCTION,
          extractInput: ([params], event) =>
            prepareAISDKRerankInput(params, event.self),
          extractOutput: (result, endEvent) =>
            processAISDKRerankOutput(
              result,
              resolveDenyOutputPaths(endEvent, denyOutputPaths),
            ),
          extractMetrics: (result, _startTime, endEvent) =>
            extractTopLevelAISDKMetrics(result, endEvent),
        },
      ),
    );

    // Agent.generate - async method
    aiSDKChannels.agentGenerate.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof aiSDKChannels.agentGenerate>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "Agent.generate",
            type: SpanTypeAttribute.FUNCTION,
            extractInput: ([params], event, span) =>
              prepareAISDKCallInput(params, event, span, denyOutputPaths, {
                agentOwner: true,
              }),
            extractOutput: (result, endEvent) => {
              finalizeAISDKChildTracing(endEvent as { [key: string]: unknown });
              return processAISDKCallOutput(result, endEvent, denyOutputPaths);
            },
            extractMetrics: (result, _startTime, endEvent) =>
              extractTopLevelAISDKMetrics(result, endEvent),
            aggregateChunks: aggregateAISDKChunks,
          },
        ),
    );

    // Agent.stream - async method returning stream (v5, used by wrapAISDK)
    aiSDKChannels.agentStream.intercept((target, receiver, args, additional) =>
      traceStreamingCall<typeof aiSDKChannels.agentStream>(
        () => Reflect.apply(target, receiver, args),
        { ...additional, arguments: args, self: receiver },
        {
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          name: "Agent.stream",
          type: SpanTypeAttribute.FUNCTION,
          extractInput: ([params], event, span) =>
            prepareAISDKCallInput(params, event, span, denyOutputPaths, {
              agentOwner: true,
            }),
          extractOutput: (result, endEvent) =>
            processAISDKCallOutput(result, endEvent, denyOutputPaths),
          extractMetrics: (result, startTime, endEvent) =>
            extractTopLevelAISDKMetrics(result, endEvent, startTime),
          aggregateChunks: aggregateAISDKChunks,
          patchResult: ({ endEvent, result, span, startTime }) =>
            patchAISDKStreamingResult({
              defaultDenyOutputPaths: denyOutputPaths,
              endEvent,
              result,
              span,
              startTime,
            }),
        },
      ),
    );

    // Agent.stream - sync method returning stream (v5, used by auto-hook)
    aiSDKChannels.agentStreamSync.intercept(
      (target, receiver, args, additional) =>
        traceSyncStreamCall<typeof aiSDKChannels.agentStreamSync>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "Agent.stream",
            type: SpanTypeAttribute.FUNCTION,
            extractInput: ([params], event, span) =>
              prepareAISDKCallInput(params, event, span, denyOutputPaths, {
                agentOwner: true,
              }),
            patchResult: ({ endEvent, result, span, startTime }) =>
              patchAISDKStreamingResult({
                defaultDenyOutputPaths: denyOutputPaths,
                endEvent,
                result,
                span,
                startTime,
              }),
          },
        ),
    );

    // HarnessAgent.generate - one task span per agent turn
    harnessAgentChannels.generate.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof harnessAgentChannels.generate>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "HarnessAgent.generate",
            startSpan: _internalStartSpanWithInitialMerge,
            type: SpanTypeAttribute.TASK,
            extractInput: ([params], event, span) =>
              prepareAISDKHarnessAgentInput(params, event.self, span),
            extractOutput: (result, endEvent) =>
              processAISDKCallOutput(result, endEvent, denyOutputPaths),
            extractMetrics: (result) => extractTokenMetrics(result),
            aggregateChunks: aggregateAISDKChunks,
            onComplete: ({ span }) => settleHarnessTurn(span),
            onError: ({ span }) => settleHarnessTurn(span),
          },
        ),
    );

    // HarnessAgent.stream - async method returning an AI SDK stream result
    harnessAgentChannels.stream.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof harnessAgentChannels.stream>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "HarnessAgent.stream",
            startSpan: _internalStartSpanWithInitialMerge,
            type: SpanTypeAttribute.TASK,
            extractInput: ([params], event, span) =>
              prepareAISDKHarnessAgentInput(params, event.self, span),
            extractOutput: (result, endEvent) =>
              processAISDKCallOutput(result, endEvent, denyOutputPaths),
            extractMetrics: (result, startTime) => ({
              ...extractTokenMetrics(result),
              ...(startTime === undefined
                ? {}
                : {
                    time_to_first_token: getCurrentUnixTimestamp() - startTime,
                  }),
            }),
            aggregateChunks: aggregateAISDKChunks,
            onComplete: ({ span }) => settleHarnessTurn(span),
            onError: ({ span }) => settleHarnessTurn(span),
            patchResult: ({ endEvent, result, span, startTime }) =>
              patchAISDKStreamingResult({
                defaultDenyOutputPaths: denyOutputPaths,
                endEvent,
                onCancel: () => settleHarnessTurn(span),
                onComplete: () => settleHarnessTurn(span),
                onError: () => settleHarnessTurn(span),
                result,
                resolvePromiseUsage: true,
                span,
                startTime,
              }),
          },
        ),
    );

    // Trace a continuation as its own task only when its original turn cannot
    // be recovered. Known continuations extend the original Harness task.
    harnessAgentChannels.continueGenerate.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof harnessAgentChannels.continueGenerate>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "HarnessAgent.continueGenerate",
            shouldTrace: (args) =>
              !harnessContinuationParent(harnessSessionFromArguments(args)),
            startSpan: _internalStartSpanWithInitialMerge,
            type: SpanTypeAttribute.TASK,
            extractInput: ([params], event, span) =>
              prepareAISDKHarnessAgentInput(params, event.self, span),
            extractOutput: (result, endEvent) =>
              processAISDKCallOutput(result, endEvent, denyOutputPaths),
            extractMetrics: (result) => extractTokenMetrics(result),
            aggregateChunks: aggregateAISDKChunks,
          },
        ),
    );

    harnessAgentChannels.continueStream.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof harnessAgentChannels.continueStream>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "HarnessAgent.continueStream",
            shouldTrace: (args) =>
              !harnessContinuationParent(harnessSessionFromArguments(args)),
            startSpan: _internalStartSpanWithInitialMerge,
            type: SpanTypeAttribute.TASK,
            extractInput: ([params], event, span) =>
              prepareAISDKHarnessAgentInput(params, event.self, span),
            extractOutput: (result, endEvent) =>
              processAISDKCallOutput(result, endEvent, denyOutputPaths),
            extractMetrics: (result, startTime) => ({
              ...extractTokenMetrics(result),
              ...(startTime === undefined
                ? {}
                : {
                    time_to_first_token: getCurrentUnixTimestamp() - startTime,
                  }),
            }),
            aggregateChunks: aggregateAISDKChunks,
            patchResult: ({ endEvent, result, span, startTime }) =>
              patchAISDKStreamingResult({
                defaultDenyOutputPaths: denyOutputPaths,
                endEvent,
                result,
                resolvePromiseUsage: true,
                span,
                startTime,
              }),
          },
        ),
    );

    // ToolLoopAgent.generate - async method
    aiSDKChannels.toolLoopAgentGenerate.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof aiSDKChannels.toolLoopAgentGenerate>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "ToolLoopAgent.generate",
            type: SpanTypeAttribute.FUNCTION,
            extractInput: ([params], event, span) =>
              prepareAISDKCallInput(params, event, span, denyOutputPaths, {
                agentOwner: true,
              }),
            extractOutput: (result, endEvent) => {
              finalizeAISDKChildTracing(endEvent as { [key: string]: unknown });
              return processAISDKCallOutput(result, endEvent, denyOutputPaths);
            },
            extractMetrics: (result, _startTime, endEvent) =>
              extractTopLevelAISDKMetrics(result, endEvent),
            aggregateChunks: aggregateAISDKChunks,
          },
        ),
    );

    // ToolLoopAgent.stream - async method returning stream
    aiSDKChannels.toolLoopAgentStream.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof aiSDKChannels.toolLoopAgentStream>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "ToolLoopAgent.stream",
            type: SpanTypeAttribute.FUNCTION,
            extractInput: ([params], event, span) =>
              prepareAISDKCallInput(params, event, span, denyOutputPaths, {
                agentOwner: true,
              }),
            extractOutput: (result, endEvent) =>
              processAISDKCallOutput(result, endEvent, denyOutputPaths),
            extractMetrics: (result, startTime, endEvent) =>
              extractTopLevelAISDKMetrics(result, endEvent, startTime),
            aggregateChunks: aggregateAISDKChunks,
            patchResult: ({ endEvent, result, span, startTime }) =>
              patchAISDKStreamingResult({
                defaultDenyOutputPaths: denyOutputPaths,
                endEvent,
                result,
                span,
                startTime,
              }),
          },
        ),
    );

    workflowAgentChannels.generate.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof workflowAgentChannels.generate>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "WorkflowAgent.generate",
            type: SpanTypeAttribute.FUNCTION,
            shouldTrace: () => !currentWorkflowAgentWrapperSpan(),
            extractInput: ([params], event, span) =>
              prepareAISDKWorkflowAgentInput(
                params,
                event,
                span,
                denyOutputPaths,
              ),
            extractOutput: (result, event) =>
              processAISDKCallOutput(result, event, denyOutputPaths),
            extractMetrics: (result, _startTime, event) =>
              extractTopLevelAISDKMetrics(result, event),
            aggregateChunks: aggregateAISDKChunks,
            onComplete: ({ endEvent, span }) => {
              finalizeAISDKChildTracing(endEvent);
              unregisterWorkflowAgentWrapperSpan(span);
            },
            onError: ({ event, span }) => {
              finalizeAISDKChildTracing(event);
              unregisterWorkflowAgentWrapperSpan(span);
            },
          },
        ),
    );
    // WorkflowAgent.stream - async method returning stream
    workflowAgentChannels.stream.intercept(
      (target, receiver, args, additional) =>
        traceStreamingCall<typeof workflowAgentChannels.stream>(
          () => Reflect.apply(target, receiver, args),
          { ...additional, arguments: args, self: receiver },
          {
            instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
            name: "WorkflowAgent.stream",
            type: SpanTypeAttribute.FUNCTION,
            shouldTrace: () => !currentWorkflowAgentWrapperSpan(),
            extractInput: ([params], event, span) =>
              prepareAISDKWorkflowAgentInput(
                params,
                event,
                span,
                denyOutputPaths,
              ),
            extractOutput: (result, endEvent) => {
              finalizeAISDKChildTracing(endEvent as { [key: string]: unknown });
              return processAISDKCallOutput(result, endEvent, denyOutputPaths);
            },
            extractMetrics: (result, _startTime, endEvent) =>
              extractTopLevelAISDKMetrics(result, endEvent),
            aggregateChunks: aggregateAISDKChunks,
            onComplete: ({ span }) => {
              unregisterWorkflowAgentWrapperSpan(span);
            },
            onError: ({ event, span }) => {
              finalizeAISDKChildTracing(event as { [key: string]: unknown });
              unregisterWorkflowAgentWrapperSpan(span);
            },
            patchResult: ({ endEvent, result, span, startTime }) =>
              patchAISDKStreamingResult({
                defaultDenyOutputPaths: denyOutputPaths,
                endEvent,
                onComplete: () => unregisterWorkflowAgentWrapperSpan(span),
                onCancel: () => unregisterWorkflowAgentWrapperSpan(span),
                onError: () => unregisterWorkflowAgentWrapperSpan(span),
                result,
                span,
                startTime,
              }),
          },
        ),
    );
  }
}

function interceptAISDKEvaluate(defaultDenyOutputPaths: string[]): () => void {
  return aiSDKChannels.evaluate.intercept(
    (target, thisArg, args, additional) => {
      if (
        isAutoInstrumentationSuppressed() ||
        args[0].telemetry?.isEnabled === false
      ) {
        return Reflect.apply(target, thisArg, args);
      }

      let span: Span;
      let denyOutputPaths: string[];
      try {
        const params = args[0];
        const spanInfo = additional.span_info;
        denyOutputPaths = resolveDenyOutputPaths(
          { ...additional, arguments: args },
          defaultDenyOutputPaths,
        );
        span = startSpan(
          withSpanInstrumentationName(
            {
              name: spanInfo?.name ?? "evaluate",
              spanAttributes: {
                type: "question",
                ...spanInfo?.spanAttributes,
              },
              event: {
                ...(params.telemetry?.recordInputs !== false
                  ? { input: processAISDKDecisionInput(params) }
                  : {}),
                metadata: {
                  ...extractBaseMetadata(params.model),
                  ...spanInfo?.metadata,
                },
              },
            },
            INSTRUMENTATION_NAMES.AI_SDK,
          ),
        );
      } catch (error) {
        debugLogger.error("Error starting span for evaluate:", error);
        return Reflect.apply(target, thisArg, args);
      }

      const finish = (log: () => void) => {
        try {
          log();
        } catch (error) {
          debugLogger.error("Error logging span for evaluate:", error);
        }
        span.end();
      };

      try {
        const result = withCurrent(span, () =>
          runWithAutoInstrumentationSuppressed(() =>
            Reflect.apply(target, thisArg, args),
          ),
        );
        void Promise.resolve(result).then(
          (value) =>
            finish(() => {
              const { output, ...resultLog } = processAISDKDecisionResult(
                value,
                args[0].model,
                denyOutputPaths,
              );
              span.log({
                ...resultLog,
                ...(args[0].telemetry?.recordOutputs !== false
                  ? { output }
                  : {}),
              });
            }),
          (error) => finish(() => span.log({ error })),
        );
        return result;
      } catch (error) {
        finish(() => span.log({ error }));
        throw error;
      }
    },
  );
}

export function processAISDKExtractionInput(params: AISDKExtractionInput) {
  return prepareTypedAttachments({
    state: params.state,
    fields: Object.entries(params.fields).map(([id, field]) => ({
      id,
      ...pickExtractionProperties(field, [
        "type",
        "instructions",
        "unit",
        "integer",
        "decimals",
        "items",
      ]),
    })),
    ...(params.referenceDate !== undefined
      ? { reference_date: params.referenceDate }
      : {}),
  });
}

export function processAISDKExtractionOutput(
  result: AISDKExtractionResult,
  denyOutputPaths: string[],
) {
  const answers = Object.entries(result.answers).map(([id, answer]) => {
    const properties = pickExtractionProperties(answer, [
      "type",
      "value",
      "confidence",
    ]);
    if (!isObject(answer)) return { id, ...properties };
    if (answer.pNull !== undefined) properties.p_null = answer.pNull;
    if (answer.type === "list") {
      if (answer.items !== undefined) {
        properties.items = Array.isArray(answer.items)
          ? answer.items.map((item) => {
              if (!isObject(item)) return item;
              return {
                ...pickExtractionProperties(item, ["confidence"]),
                ...(item.source !== undefined
                  ? { source: extractionSource(item.source) }
                  : {}),
              };
            })
          : answer.items;
      }
    } else {
      if (answer.guess !== undefined) properties.guess = answer.guess;
      if (answer.source !== undefined)
        properties.source = extractionSource(answer.source);
    }
    return { id, ...properties };
  });
  return omit({ answers }, denyOutputPaths);
}

function extractionSource(source: unknown): unknown {
  if (!isObject(source)) return source;
  return pickExtractionProperties(
    source,
    source.type === "file"
      ? ["type", "part"]
      : ["type", "part", "start", "end"],
  );
}

export function extractionResultMetadata(result: AISDKExtractionResult) {
  const routing = extractGatewayRoutingInfo(result);
  const modelId = routing?.model ?? result.response?.modelId;
  return {
    ...(typeof modelId === "string"
      ? { model: serializeModelWithProvider(modelId).model }
      : {}),
    ...(routing?.provider ? { provider: routing.provider } : {}),
  };
}

/** Keep the decision envelope intact; automatic uploads run after customizers. */
export function processAISDKDecisionInput(
  params: Pick<AISDKEvaluateParams, "state" | "questions">,
) {
  return prepareTypedAttachments({
    state: params.state,
    questions: addEvaluationIds(params.questions),
  }) as { state: unknown; questions: unknown };
}

export function processAISDKDecisionResult(
  value: AISDKEvaluationResult,
  model: AISDKEvaluateParams["model"],
  denyOutputPaths: string[],
) {
  const confidence = value.providerMetadata?.typesafe?.confidence;
  const gatewayRouting = extractGatewayRoutingInfo(value);
  const requestMetadata = serializeModelWithProvider(model);
  const providerMetadataKeys = Object.keys(value.providerMetadata ?? {}).filter(
    (key) => key !== "gateway",
  );
  const resolvedModel = serializeModelWithProvider(
    gatewayRouting?.model ?? value.response?.modelId,
  );
  const resolvedProvider =
    gatewayRouting?.provider ??
    (providerMetadataKeys.length === 1
      ? providerMetadataKeys[0]
      : (resolvedModel.provider ?? requestMetadata.provider));
  return {
    output: prepareTypedAttachments(
      omit(
        { answers: addEvaluationIds(value.answers, confidence) },
        denyOutputPaths,
      ),
    ),
    metrics: extractTokenMetrics(value),
    metadata: {
      ...(resolvedModel.model ? { model: resolvedModel.model } : {}),
      ...(resolvedProvider ? { provider: resolvedProvider } : {}),
      ...(confidence ? { providerMetadata: { typesafe: { confidence } } } : {}),
    },
  };
}

function addEvaluationIds(
  value: unknown,
  confidence: unknown = undefined,
): unknown {
  if (!isObject(value)) {
    return value;
  }

  return Object.entries(value).map(([id, entry]) => {
    if (!isObject(entry)) {
      return { id, value: entry };
    }

    const answerConfidence = isObject(confidence) ? confidence[id] : undefined;
    return {
      ...entry,
      ...(typeof answerConfidence === "number" &&
      (entry.type === "choice" || entry.type === "score")
        ? { confidence: answerConfidence }
        : {}),
      id,
    };
  });
}

function subscribeToHarnessAgentCreateSession(): () => void {
  const channel = harnessAgentChannels.createSession;
  const parents = new WeakMap<object, HarnessTurnParent>();

  return channel.intercept((target, receiver, args, additional) => {
    const event = {
      ...additional,
      arguments: args,
      self: receiver,
    } as ChannelMessage<typeof harnessAgentChannels.createSession>;
    const prepare = (
      event: ChannelMessage<typeof harnessAgentChannels.createSession>,
    ) => {
      const parent = captureHarnessCreateSessionParent(event.arguments?.[0]);
      if (parent) {
        parents.set(event, parent);
      }
    };
    const resolved = (
      event: ChannelMessage<typeof harnessAgentChannels.createSession>,
    ) => {
      registerHarnessSessionParent(event.result, parents.get(event));
      parents.delete(event);
    };
    const failed = (
      event: ChannelMessage<typeof harnessAgentChannels.createSession>,
    ) => {
      parents.delete(event);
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

type HarnessContinuationChannel = typeof harnessAgentChannels.continueGenerate;

function harnessContinuationParentFromEvent(
  event: ChannelMessage<HarnessContinuationChannel>,
): HarnessTurnParent | undefined {
  try {
    return harnessContinuationParent(event.arguments?.[0]?.session);
  } catch {
    return undefined;
  }
}

function traceHarnessContinuation(
  call: () => ReturnOf<HarnessContinuationChannel>,
  event: ChannelMessage<HarnessContinuationChannel>,
  defaultDenyOutputPaths: string[],
): ReturnOf<HarnessContinuationChannel> {
  const parents = new WeakMap<object, HarnessTurnParent>();
  const startTimes = new WeakMap<object, number>();
  const prepare = (event: ChannelMessage<HarnessContinuationChannel>) => {
    const parent = harnessContinuationParentFromEvent(event);
    if (!parent) {
      return;
    }

    parents.set(event, parent);
    startTimes.set(event, getCurrentUnixTimestamp());
    try {
      const params = event.arguments?.[0];
      if (params) {
        // Harness reads telemetry from its settings after this event starts.
        // The original task already contains the turn input, so only install
        // telemetry here; continuation work is logged onto that task.
        prepareAISDKHarnessAgentInput(params, event.self);
      }
    } catch (error) {
      debugLogger.error(
        "Error preparing Harness continuation telemetry:",
        error,
      );
    }
  };
  const resolved = (event: ChannelMessage<HarnessContinuationChannel>) => {
    const parent = parents.get(event);
    const startTime = startTimes.get(event) ?? getCurrentUnixTimestamp();
    parents.delete(event);
    startTimes.delete(event);
    if (!parent) {
      return;
    }

    const endEvent = event as ChannelMessage<HarnessContinuationChannel> & {
      result: AISDKResult | AsyncIterable<unknown>;
    };
    const span = {
      [CAPTURE_ATTACHMENTS]: _internalCaptureAttachmentsEnabled(
        typeof parent === "string" ? undefined : parent,
      ),
      end: () => endHarnessTurn(parent),
      log: (update: Parameters<Span["log"]>[0]) =>
        updateHarnessTurn(
          parent,
          Object.prototype.hasOwnProperty.call(update, "error") &&
            !Object.prototype.hasOwnProperty.call(update, "output")
            ? { ...update, output: null }
            : update,
        ),
    };

    try {
      if (isAsyncIterable(endEvent.result)) {
        patchStreamIfNeeded(endEvent.result, {
          onComplete: (chunks) => {
            try {
              const { metadata, metrics, output } = aggregateAISDKChunks(
                chunks,
                endEvent.result,
                endEvent,
              );
              span.log({
                ...(metadata ? { metadata } : {}),
                metrics,
                output,
              });
            } catch (error) {
              debugLogger.error(
                "Error aggregating Harness continuation stream:",
                error,
              );
            } finally {
              span.end();
            }
          },
          onError: (error) => {
            span.log({ error: toLoggedError(error), output: null });
            span.end();
          },
        });
        return;
      }

      if (
        patchAISDKStreamingResult({
          defaultDenyOutputPaths,
          endEvent,
          result: endEvent.result,
          resolvePromiseUsage: true,
          span,
          startTime,
        })
      ) {
        return;
      }

      finalizeAISDKChildTracing(endEvent);
      span.log({
        metrics: extractTokenMetrics(endEvent.result),
        output: processAISDKCallOutput(
          endEvent.result,
          endEvent,
          defaultDenyOutputPaths,
        ),
      });
      span.end();
    } catch (error) {
      debugLogger.error("Error tracing Harness continuation:", error);
      span.end();
    }
  };
  const failed = (event: ChannelMessage<HarnessContinuationChannel>) => {
    const parent = parents.get(event);
    parents.delete(event);
    startTimes.delete(event);
    if (!parent) {
      return;
    }
    updateHarnessTurn(parent, {
      error: toLoggedError(event.error),
      output: null,
    });
    endHarnessTurn(parent);
  };
  const invoke = () => {
    runInstrumentation(() => prepare(event));
    let result;
    try {
      result = call();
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
  };
  return runWithHarnessTurnParent(
    harnessContinuationParentFromEvent(event),
    invoke,
  );
}

// steer() and queue() resolve only after delivery or when the run ends, which
// may never happen. The span records the message when it is accepted.
function interceptAISDKSteering(): void {
  for (const method of ["steer", "queue"] as const) {
    const channel = aiSDKChannels[method];
    channel.intercept((target, receiver, args, additional) =>
      traceSyncStreamCall<typeof channel>(
        () =>
          runWithAutoInstrumentationSuppressed(() =>
            Reflect.apply(target, receiver, args),
          ),
        { ...additional, arguments: args, self: receiver },
        {
          name: channel.channelName,
          type: SpanTypeAttribute.FUNCTION,
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          extractInput: ([message, options]) => ({
            input: processAISDKCallInput(
              typeof message === "string"
                ? { prompt: message }
                : { messages: [message] },
            ).input,
            metadata: { id: options?.id, interrupt: options?.interrupt },
          }),
        },
      ),
    );
  }
}

function interceptHarnessAgentSteer(): void {
  harnessAgentChannels.steer.intercept((target, receiver, args, additional) =>
    traceAsyncCall<typeof harnessAgentChannels.steer>(
      () =>
        runWithAutoInstrumentationSuppressed(() =>
          Reflect.apply(target, receiver, args),
        ),
      { ...additional, arguments: args, self: receiver },
      {
        instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
        name: "HarnessAgent.steer",
        type: SpanTypeAttribute.FUNCTION,
        startSpan: (options) => {
          const parent = harnessContinuationParent(args[0].session);
          return parent
            ? startHarnessTurnChildSpan(parent, options)
            : startSpan(options);
        },
        extractInput: ([params]) => ({
          input: params.text,
          metadata: { sessionId: params.session.sessionId },
        }),
        extractOutput: () => undefined,
        extractMetrics: () => ({}),
      },
    ),
  );
}

// Only wrapAISDK uses this channel. In auto mode the patched v7 telemetry
// dispatcher already traces streamTextLowMemory as a streamText operation.
function interceptAISDKStreamTextLowMemory(denyOutputPaths: string[]): void {
  aiSDKChannels.streamTextLowMemory.intercept(
    (target, receiver, args, additional) =>
      traceSyncStreamCall<typeof aiSDKChannels.streamTextLowMemory>(
        () =>
          runWithAutoInstrumentationSuppressed(() =>
            Reflect.apply(target, receiver, args),
          ),
        { ...additional, arguments: args, self: receiver },
        {
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          name: "streamText",
          type: SpanTypeAttribute.FUNCTION,
          extractInput: ([params], event, span) =>
            prepareAISDKCallInput(params, event, span, denyOutputPaths),
          patchResult: ({ endEvent, result, span }) => {
            // In single-consumer mode these promises do not drain the stream.
            observeResult(
              Promise.all([result.totalUsage, result.finishReason]),
              ([usage, finishReason]) => {
                finalizeAISDKChildTracing(endEvent);
                span.log({
                  metrics: hasModelChildTracing(endEvent)
                    ? {}
                    : extractTokenMetrics({ usage }),
                  metadata: { finish_reason: finishReason },
                });
                span.end();
              },
              (error) => {
                finalizeAISDKChildTracing(endEvent);
                span.log({ error });
                span.end();
              },
            );
            return true;
          },
        },
      ),
  );
}

function interceptAISDKGenerateVideo(denyOutputPaths: string[]): void {
  aiSDKChannels.generateVideo.intercept((target, receiver, args, additional) =>
    traceAsyncCall<typeof aiSDKChannels.generateVideo>(
      () =>
        runWithAutoInstrumentationSuppressed(() =>
          Reflect.apply(target, receiver, args),
        ),
      { ...additional, arguments: args, self: receiver },
      {
        instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
        name: "generateVideo",
        type: SpanTypeAttribute.LLM,
        extractInput: ([params]) => prepareAISDKVideoInput(params),
        extractOutput: (result, event) =>
          omit(
            {
              content: result.videos.map((video) =>
                videoMediaPart(
                  "AGENT",
                  video.mediaType,
                  () => video.uint8Array,
                ),
              ),
            },
            resolveDenyOutputPaths(event, denyOutputPaths),
          ),
        extractMetrics: () => ({}),
      },
    ),
  );
}

type StreamAudioOperation =
  | "streamSpeech"
  | "streamTranscription"
  | "streamSpeechTranslation";

const audioFilePart = (mediaType: string | undefined, fileData: unknown) => ({
  type: "file",
  file: {
    filename: `audio.${getExtensionFromMediaType(mediaType ?? "")}`,
    file_data: fileData,
  },
});

type CollectedAudio = { mediaType?: string; fileData: unknown };

/**
 * Collects audio only through the application's read path. Resolves with the
 * attachment once the stream completes, or with a placeholder when the stream
 * is cancelled, fails, exceeds `maxBytes`, or its media type is unknown.
 */
function collectAudio(
  stream: unknown,
  mediaType: string | undefined,
  { parts, maxBytes }: { parts: boolean; maxBytes: number },
): Promise<CollectedAudio> {
  return new Promise((resolve) => {
    let chunks: Uint8Array[] = [];
    let bytes = 0;
    let omitted = false;
    let resolvedType = mediaType;
    observeByteStream(stream, {
      onChunk: (chunk) => {
        // fullStream parts carry the audio and the format the provider reported.
        const part: AISDKSpeechStreamPart = parts
          ? (chunk as unknown as AISDKSpeechStreamPart)
          : { type: "audio", audio: chunk };
        if (omitted || part.type !== "audio" || !part.audio) return;
        resolvedType = part.audioFormat?.type ?? resolvedType;
        bytes += part.audio.byteLength;
        if (bytes > maxBytes) {
          omitted = true;
          chunks = [];
          return;
        }
        chunks.push(new Uint8Array(part.audio));
      },
      onComplete: () =>
        resolve({
          mediaType: resolvedType,
          fileData:
            resolvedType && !omitted
              ? new Attachment({
                  data: new Blob(chunks as BlobPart[], { type: resolvedType }),
                  contentType: resolvedType,
                  filename: `audio.${getExtensionFromMediaType(resolvedType)}`,
                })
              : "<omitted>",
        }),
      onCancel: () =>
        resolve({ mediaType: resolvedType, fileData: "<omitted>" }),
      debugLabel: "AI SDK streaming audio",
    });
  });
}

function prepareAISDKStreamAudioInput(
  operation: StreamAudioOperation,
  params: AISDKStreamAudioParams,
  span: Span,
  maxAudioBytes: number,
): { input: unknown; metadata: Record<string, unknown> } {
  const metadata = extractBaseMetadata(params.model);
  if (operation === "streamSpeech") {
    return {
      input: {
        operation: "speech",
        prompt: typeof params.text === "string" ? params.text : undefined,
        parameters: {
          voice: params.voice,
          format: params.outputFormat,
          speed: params.speed,
          language: params.language,
        },
      },
      metadata,
    };
  }
  const mediaType = params.inputAudioFormat?.type;
  const input = (fileData: unknown) => ({
    operation: operation === "streamTranscription" ? "transcribe" : "translate",
    content: [audioFilePart(mediaType, fileData)],
    parameters: { language: params.sourceLanguage },
  });
  // The provider reads the input audio while the call streams.
  if (
    _internalCaptureAttachmentsEnabled(span) &&
    isEnvFlagEnabled("BRAINTRUST_CAPTURE_USER_AUDIO_ATTACHMENTS")
  )
    void collectAudio(params.audio, mediaType, {
      parts: false,
      maxBytes: maxAudioBytes,
    }).then(({ fileData }) => {
      if (fileData !== "<omitted>") span.log({ input: input(fileData) });
    });
  return { input: input("<omitted>"), metadata };
}

async function logAISDKStreamAudioResult(
  operation: StreamAudioOperation,
  params: AISDKStreamAudioParams,
  result: AISDKStreamAudioResult,
  span: Span,
  denyOutputPaths: string[],
  audio: Promise<CollectedAudio> | undefined,
) {
  try {
    const [usage, text, language, segments, duration, sourceText, output] =
      await Promise.all([
        result.usage,
        result.text ?? result.translationText,
        result.language,
        result.segments,
        result.durationInSeconds,
        result.sourceText,
        audio,
      ]);
    span.log({
      metrics: extractTokenMetrics({ usage }),
      output: omit(
        operation === "streamSpeech"
          ? { content: [audioFilePart(output?.mediaType, output?.fileData)] }
          : {
              content: [{ type: "text", text }],
              annotations: {
                language:
                  operation === "streamTranscription"
                    ? language
                    : params.targetLanguage,
                duration,
                segments,
                source_text: sourceText,
              },
            },
        denyOutputPaths,
      ),
    });
  } catch (error) {
    span.log({ error });
  } finally {
    span.end();
  }
}

function interceptAISDKStreamAudio(
  defaultDenyOutputPaths: string[],
  maxAudioBytes: number,
): void {
  for (const operation of [
    "streamSpeech",
    "streamTranscription",
    "streamSpeechTranslation",
  ] as const) {
    const channel = aiSDKChannels[operation];
    channel.intercept((target, receiver, args, additional) =>
      traceSyncStreamCall<typeof channel>(
        () =>
          runWithAutoInstrumentationSuppressed(() =>
            Reflect.apply(target, receiver, args),
          ),
        { ...additional, arguments: args, self: receiver },
        {
          instrumentationName: INSTRUMENTATION_NAMES.AI_SDK,
          name: operation,
          type: SpanTypeAttribute.LLM,
          shouldTrace: () => args[0].telemetry?.isEnabled !== false,
          extractInput: ([params], _event, span) =>
            prepareAISDKStreamAudioInput(
              operation,
              params,
              span,
              maxAudioBytes,
            ),
          patchResult: ({ result, endEvent, span }) => {
            const [params] = args;
            // Each result getter claims the single-consumer stream. Observe
            // completion only after the application has chosen its consumer.
            let observed = false;
            for (const [key, descriptor] of Object.entries(
              Object.getOwnPropertyDescriptors(result),
            )) {
              const get = descriptor.get;
              if (!get || !descriptor.configurable) continue;
              Object.defineProperty(result, key, {
                ...descriptor,
                get() {
                  const value = get.call(this);
                  if (!observed) {
                    observed = true;
                    const mediaType =
                      typeof params.outputFormat === "object"
                        ? params.outputFormat.type
                        : undefined;
                    const audio =
                      operation !== "streamSpeech"
                        ? undefined
                        : _internalCaptureAttachmentsEnabled(span) &&
                            isEnvFlagEnabled(
                              "BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS",
                            ) &&
                            (key === "audioStream" || key === "fullStream")
                          ? collectAudio(value, mediaType, {
                              parts: key === "fullStream",
                              maxBytes: maxAudioBytes,
                            })
                          : Promise.resolve({
                              mediaType,
                              fileData: "<omitted>",
                            });
                    void logAISDKStreamAudioResult(
                      operation,
                      params,
                      result,
                      span,
                      resolveDenyOutputPaths(endEvent, defaultDenyOutputPaths),
                      audio,
                    );
                  }
                  return value;
                },
              });
            }
            return true;
          },
        },
      ),
    );
  }
}

function interceptAISDKV7TelemetryDispatcher(): void {
  const telemetry = braintrustAISDKTelemetry();
  aiSDKChannels.v7CreateTelemetryDispatcher.intercept(
    (target, thisArg, args) => {
      const dispatcher = Reflect.apply(target, thisArg, args);
      const telemetryOptions = args[0]?.telemetry;
      if (telemetryOptions?.isEnabled !== false) {
        try {
          patchAISDKV7TelemetryDispatcher(
            dispatcher,
            telemetry,
            telemetryOptions,
          );
        } catch (error) {
          debugLogger.error(
            "Error instrumenting AI SDK v7 telemetry dispatcher:",
            error,
          );
        }
      }
      return dispatcher;
    },
  );
}

function buildAISDKModelSpanArgs(
  name: "doGenerate" | "doStream",
  params: AISDKCallParams,
  model: AISDKLanguageModel,
) {
  return withSpanInstrumentationName(
    {
      name,
      spanAttributes: { type: SpanTypeAttribute.LLM },
      event: buildAISDKModelStartEvent(params, model, {}),
    },
    INSTRUMENTATION_NAMES.AI_SDK,
  );
}

function interceptAISDKModelGenerate(
  defaultDenyOutputPaths: string[],
): () => void {
  return aiSDKChannels.modelGenerate.intercept(
    async (target, thisArg, [params], additional) => {
      // AI SDK v7 telemetry already records calls run in its model span.
      if (isAISDKTelemetryModelCall()) {
        return Reflect.apply(target, thisArg, [params]);
      }
      const span = _internalStartSpanWithInitialMerge(
        buildAISDKModelSpanArgs("doGenerate", params, additional.model),
      );
      try {
        const result = await withCurrent(span, () =>
          Reflect.apply(target, thisArg, [params]),
        );
        const metrics = extractTokenMetrics(result);
        span.log({
          output: processAISDKOutput(
            result,
            additional.denyOutputPaths ?? defaultDenyOutputPaths,
            undefined,
            additional.model.modelId,
          ),
          metrics,
          ...mergeMetadataPayload(
            buildResolvedMetadataPayload(result, additional.model.modelId),
            buildMissingUsageMetadata(
              result,
              metrics,
              "ai_sdk_result_missing_usage",
            ),
          ),
        });
        return result;
      } catch (error) {
        span.log({ error: toLoggedError(error) });
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

function interceptAISDKModelStream(
  defaultDenyOutputPaths: string[],
): () => void {
  return aiSDKChannels.modelStream.intercept(
    async (target, thisArg, [params], additional) => {
      // AI SDK v7 telemetry already records calls run in its model span.
      if (isAISDKTelemetryModelCall()) {
        return Reflect.apply(target, thisArg, [params]);
      }
      const span = _internalStartSpanWithInitialMerge(
        buildAISDKModelSpanArgs("doStream", params, additional.model),
      );
      const startTime = getCurrentUnixTimestamp();
      let result: AISDKResult & {
        stream: ReadableStream<AISDKModelStreamChunk>;
      };
      try {
        result = await withCurrent(span, () =>
          Reflect.apply(target, thisArg, [params]),
        );
      } catch (error) {
        span.log({ error: toLoggedError(error) });
        span.end();
        throw error;
      }

      const reader = result.stream.getReader();
      const output: Record<string, unknown> = {};
      const textParts: string[] = [];
      const reasoningParts: string[] = [];
      const toolCalls: unknown[] = [];
      let firstChunkTime: number | undefined;
      let ended = false;

      const logAndEnd = (usageUnavailableReason?: string) => {
        if (ended) {
          return;
        }
        ended = true;
        output.text = textParts.join("");
        output.reasoning = reasoningParts.join("");
        output.toolCalls = toolCalls;
        const aggregatedResult = output as AISDKResult;
        const metrics = extractTokenMetrics(aggregatedResult);
        if (firstChunkTime !== undefined) {
          metrics.time_to_first_token = Math.max(
            firstChunkTime - startTime,
            1e-6,
          );
        }
        const missingUsageMetadata = usageUnavailableReason
          ? { usage_unavailable_reason: usageUnavailableReason }
          : buildMissingUsageMetadata(
              aggregatedResult,
              metrics,
              "ai_sdk_result_missing_usage",
            );
        span.log({
          output: processAISDKOutput(
            aggregatedResult,
            additional.denyOutputPaths ?? defaultDenyOutputPaths,
            undefined,
            additional.model.modelId,
          ),
          metrics,
          ...mergeMetadataPayload(
            buildResolvedMetadataPayload(
              aggregatedResult,
              additional.model.modelId,
            ),
            missingUsageMetadata,
          ),
        });
        span.end();
      };

      const processChunk = (chunk: AISDKModelStreamChunk) => {
        const tier = aiSDKServiceTierMetadata(chunk.providerMetadata, "served");
        if (Object.keys(tier).length) span.log({ metadata: tier });
        if (firstChunkTime === undefined && isAISDKContentStreamChunk(chunk)) {
          firstChunkTime = getCurrentUnixTimestamp();
        }
        switch (chunk.type) {
          case "text-delta":
            textParts.push(extractTextDelta(chunk));
            break;
          case "reasoning-delta":
            reasoningParts.push(chunk.delta ?? chunk.text ?? "");
            break;
          case "tool-call":
            toolCalls.push(chunk);
            break;
          case "object":
            output.object = chunk.object;
            break;
          case "finish":
            output.finishReason = chunk.finishReason;
            output.usage = chunk.usage;
            if (chunk.providerMetadata !== undefined) {
              output.providerMetadata = chunk.providerMetadata;
            }
            logAndEnd();
            break;
        }
      };

      return {
        ...result,
        stream: new ReadableStream<AISDKModelStreamChunk>({
          async pull(controller) {
            try {
              const next = await withCurrent(span, () => reader.read());
              if (next.done) {
                logAndEnd("ai_sdk_stream_finished_without_usage");
                controller.close();
                return;
              }
              processChunk(next.value);
              controller.enqueue(next.value);
            } catch (error) {
              span.log({ error: toLoggedError(error) });
              logAndEnd("ai_sdk_stream_errored_without_usage");
              controller.error(error);
            }
          },
          async cancel(reason) {
            try {
              await reader.cancel(reason);
            } finally {
              logAndEnd("ai_sdk_stream_cancelled_without_usage");
            }
          },
        }),
      };
    },
  );
}

export function patchAISDKV7TelemetryDispatcher(
  dispatcher: unknown,
  telemetry: AISDKV7Telemetry,
  telemetryOptions?: AISDKV7CreateTelemetryDispatcherArgs["telemetry"],
): void {
  if (!isObject(dispatcher)) {
    return;
  }

  // Per-call integrations replace the global registry in AI SDK. Let an
  // explicitly registered Braintrust integration own the whole lifecycle,
  // including dispatchers patched by the Think integration.
  const integrations =
    telemetryOptions?.integrations ??
    (globalThis as AISDKV7TelemetryGlobal).AI_SDK_TELEMETRY_INTEGRATIONS;
  const hasBraintrust = (
    Array.isArray(integrations) ? integrations : [integrations]
  ).some(
    (integration) =>
      isObject(integration) &&
      Reflect.get(integration, BRAINTRUST_AI_SDK_V7_TELEMETRY) === true,
  );
  if (hasBraintrust) {
    return;
  }

  const dispatcherRecord = dispatcher as Record<PropertyKey, unknown>;
  if (dispatcherRecord[AUTO_PATCHED_V7_TELEMETRY_DISPATCHER]) {
    return;
  }
  dispatcherRecord[AUTO_PATCHED_V7_TELEMETRY_DISPATCHER] = true;
  let operationKey: string | undefined;
  const telemetryEventFields: AISDKV7TelemetryOptions = {};
  if (typeof telemetryOptions?.recordInputs === "boolean") {
    telemetryEventFields.recordInputs = telemetryOptions.recordInputs;
  }
  if (typeof telemetryOptions?.recordOutputs === "boolean") {
    telemetryEventFields.recordOutputs = telemetryOptions.recordOutputs;
  }
  if (typeof telemetryOptions?.functionId === "string") {
    telemetryEventFields.functionId = telemetryOptions.functionId;
  }
  const eventWithOperationKey = (event: unknown): unknown => {
    if (!isObject(event)) {
      return event;
    }

    const eventRecord = event as Record<PropertyKey, unknown>;
    const callId =
      typeof eventRecord.callId === "string" ? eventRecord.callId : "unknown";
    operationKey ??= `${callId}:${++aiSDKV7TelemetryOperationCounter}`;

    if (Object.keys(telemetryEventFields).length > 0) {
      const augmentedEvent = {
        ...telemetryEventFields,
        ...(event as Record<string, unknown>),
      };
      try {
        Object.defineProperty(augmentedEvent, AI_SDK_V7_OPERATION_KEY, {
          configurable: true,
          enumerable: false,
          value: operationKey,
        });
      } catch {
        (augmentedEvent as Record<PropertyKey, unknown>)[
          AI_SDK_V7_OPERATION_KEY
        ] = operationKey;
      }
      return augmentedEvent;
    }

    try {
      Object.defineProperty(eventRecord, AI_SDK_V7_OPERATION_KEY, {
        configurable: true,
        enumerable: false,
        value: operationKey,
      });
      return event;
    } catch {
      return {
        ...(event as Record<string, unknown>),
        [AI_SDK_V7_OPERATION_KEY]: operationKey,
      };
    }
  };

  for (const key of AI_SDK_V7_TELEMETRY_CALLBACKS) {
    const braintrustCallback = telemetry[key];
    if (typeof braintrustCallback !== "function") {
      continue;
    }

    const existingCallback = dispatcherRecord[key];
    dispatcherRecord[key] = (event: unknown) => {
      const existingResult =
        typeof existingCallback === "function"
          ? existingCallback.call(dispatcher, event)
          : undefined;
      try {
        const braintrustResult = braintrustCallback.call(
          telemetry,
          eventWithOperationKey(event) as any,
        );
        if (isPromiseLike(braintrustResult)) {
          void Promise.resolve(braintrustResult).catch(() => undefined);
        }
      } catch {
        // Keep Braintrust telemetry isolated from the user's callback path.
      }
      return existingResult;
    };
  }

  const braintrustExecuteLanguageModelCall = telemetry.executeLanguageModelCall;
  if (typeof braintrustExecuteLanguageModelCall === "function") {
    const existingExecuteLanguageModelCall =
      dispatcherRecord.executeLanguageModelCall;
    dispatcherRecord.executeLanguageModelCall = (args: {
      callId: string;
      execute: () => PromiseLike<unknown>;
    }) =>
      braintrustExecuteLanguageModelCall.call(telemetry, {
        ...args,
        ...(operationKey ? { [AI_SDK_V7_OPERATION_KEY]: operationKey } : {}),
        execute: () =>
          typeof existingExecuteLanguageModelCall === "function"
            ? existingExecuteLanguageModelCall.call(dispatcher, args)
            : args.execute(),
      });
  }

  const braintrustExecuteTool = telemetry.executeTool;
  if (typeof braintrustExecuteTool !== "function") {
    return;
  }

  const existingExecuteTool = dispatcherRecord.executeTool;
  dispatcherRecord.executeTool = (args: {
    callId: string;
    toolCallId: string;
    execute: () => PromiseLike<unknown>;
  }) =>
    braintrustExecuteTool.call(telemetry, {
      ...args,
      ...(operationKey ? { [AI_SDK_V7_OPERATION_KEY]: operationKey } : {}),
      execute: () =>
        typeof existingExecuteTool === "function"
          ? existingExecuteTool.call(dispatcher, args)
          : args.execute(),
    });
}

function processAISDKCallOutput(
  result: AISDKResult,
  event: Parameters<typeof resolveDenyOutputPaths>[0],
  defaultDenyOutputPaths: string[],
): Record<string, unknown> | AISDKResult {
  const params = event?.arguments?.[0];
  const model = isObject(params) ? params.model : undefined;
  return applyAISDKToolModelOutputs(
    processAISDKOutput(
      result,
      resolveDenyOutputPaths(event, defaultDenyOutputPaths),
      undefined,
      isObject(model) ? model.modelId : model,
    ),
    aiSDKModelOutputToolNamesFromEvent(event),
  );
}

function aiSDKModelOutputToolNamesFromEvent(event: unknown): Set<string> {
  const params = isObject(event)
    ? (event.arguments as unknown[])?.[0]
    : undefined;
  const self = isObject(event) ? event.self : undefined;
  return aiSDKModelOutputToolNames(
    isObject(params) ? params.tools : undefined,
    isObject(self) ? self.tools : undefined,
    isObject(self) && isObject(self.settings) ? self.settings.tools : undefined,
  );
}

function resolveDenyOutputPaths(
  event:
    | {
        arguments?: ArrayLike<unknown>;
        denyOutputPaths?: string[];
      }
    | undefined,
  defaultDenyOutputPaths: string[],
): string[] {
  if (Array.isArray(event?.denyOutputPaths)) {
    return event.denyOutputPaths;
  }

  const firstArgument =
    event?.arguments && event.arguments.length > 0
      ? event.arguments[0]
      : undefined;
  if (!firstArgument || typeof firstArgument !== "object") {
    return defaultDenyOutputPaths;
  }

  const runtimeDenyOutputPaths = (
    firstArgument as Record<string | symbol, unknown>
  )[RUNTIME_DENY_OUTPUT_PATHS];
  if (
    Array.isArray(runtimeDenyOutputPaths) &&
    runtimeDenyOutputPaths.every((path) => typeof path === "string")
  ) {
    return runtimeDenyOutputPaths;
  }

  return defaultDenyOutputPaths;
}

interface ProcessCallInputSyncResult {
  input: AISDKCallParams;
  outputPromise?: Promise<{
    output: {
      response_format: AISDKOutputResponseFormat;
    };
  }>;
}

const isZodSchema = (value: any): boolean => {
  return (
    value != null &&
    typeof value === "object" &&
    "_def" in value &&
    typeof value._def === "object"
  );
};

const serializeZodSchema = (schema: unknown): AISDKOutputResponseFormat => {
  try {
    return zodToJsonSchema(schema as any) as AISDKOutputResponseFormat;
  } catch {
    return {
      type: "object",
      description: "Zod schema (conversion failed)",
    };
  }
};

const isOutputObject = (value: unknown): value is AISDKOutputObject => {
  if (value == null || typeof value !== "object") {
    return false;
  }

  const output = value as AISDKOutputObject;
  if (!("responseFormat" in output)) {
    return false;
  }

  if (output.type === "object" || output.type === "text") {
    return true;
  }

  if (
    typeof output.responseFormat === "function" ||
    typeof output.responseFormat === "object"
  ) {
    return true;
  }

  return false;
};

const serializeOutputObject = (
  output: AISDKOutputObject,
  model: AISDKModel | undefined,
): {
  type?: string;
  response_format:
    | AISDKOutputResponseFormat
    | Promise<AISDKOutputResponseFormat>
    | null;
} => {
  try {
    const result: {
      type?: string;
      response_format:
        | AISDKOutputResponseFormat
        | Promise<AISDKOutputResponseFormat>
        | null;
    } = {
      response_format: null,
    };

    if (output.type) {
      result.type = output.type;
    }

    let responseFormat:
      | AISDKOutputResponseFormat
      | Promise<AISDKOutputResponseFormat>
      | undefined;

    if (typeof output.responseFormat === "function") {
      const mockModelForSchema = {
        supportsStructuredOutputs: true,
        ...(model && typeof model === "object" ? model : {}),
      };
      responseFormat = output.responseFormat({ model: mockModelForSchema });
    } else if (
      output.responseFormat != null &&
      typeof output.responseFormat === "object"
    ) {
      responseFormat = output.responseFormat;
    }

    if (responseFormat) {
      if (typeof responseFormat.then === "function") {
        result.response_format = Promise.resolve(responseFormat).then(
          (resolved) => {
            if (resolved.schema && isZodSchema(resolved.schema)) {
              return {
                ...resolved,
                schema: serializeZodSchema(resolved.schema),
              };
            }
            return resolved;
          },
        );
      } else {
        const syncResponseFormat = responseFormat as AISDKOutputResponseFormat;
        if (
          syncResponseFormat.schema &&
          isZodSchema(syncResponseFormat.schema)
        ) {
          responseFormat = {
            ...syncResponseFormat,
            schema: serializeZodSchema(syncResponseFormat.schema),
          };
        }
        result.response_format = responseFormat;
      }
    }

    return result;
  } catch {
    return {
      response_format: null,
    };
  }
};

const processInputAttachmentsSync = (
  input: AISDKCallParams,
): ProcessCallInputSyncResult => {
  if (!input) return { input };

  const processed: AISDKCallParams = { ...input };
  delete processed.headers;
  delete processed.experimental_output;
  // Steering spans and model call prompts record the steering messages.
  delete processed.experimental_steering;

  if (input.messages && Array.isArray(input.messages)) {
    processed.messages = input.messages.map(processMessage);
  }

  if (input.prompt && typeof input.prompt === "object") {
    if (Array.isArray(input.prompt)) {
      processed.prompt = input.prompt.map(processMessage);
    } else {
      processed.prompt = processPromptContent(input.prompt);
    }
  }

  if (input.schema && isZodSchema(input.schema)) {
    processed.schema = serializeZodSchema(input.schema);
  }

  if (input.callOptionsSchema && isZodSchema(input.callOptionsSchema)) {
    processed.callOptionsSchema = serializeZodSchema(input.callOptionsSchema);
  }

  if (input.tools) {
    processed.tools = serializeAISDKToolsForLogging(input.tools);
  }

  let outputPromise:
    | Promise<{
        output: {
          response_format: AISDKOutputResponseFormat;
        };
      }>
    | undefined;

  if (input.output && isOutputObject(input.output)) {
    const serialized = serializeOutputObject(input.output, input.model);

    if (
      serialized.response_format &&
      typeof serialized.response_format.then === "function"
    ) {
      processed.output = { ...serialized, response_format: {} };
      outputPromise = serialized.response_format.then(
        (resolvedFormat: AISDKOutputResponseFormat) => ({
          output: { ...serialized, response_format: resolvedFormat },
        }),
      );
    } else {
      processed.output = serialized;
    }
  }

  return {
    input: sanitizeAISDKCallInputValue(processed) as AISDKCallParams,
    outputPromise,
  };
};

const processMessage = (message: any): any => {
  if (!message || typeof message !== "object") return message;

  if (Array.isArray(message.content)) {
    return {
      ...message,
      content: message.content
        .map(processContentPart)
        .filter((part: unknown) => part !== undefined),
    };
  }

  if (typeof message.content === "object" && message.content !== null) {
    return {
      ...message,
      content: processContentPart(message.content),
    };
  }

  return message;
};

const processPromptContent = (prompt: any): any => {
  if (Array.isArray(prompt)) {
    return prompt
      .map(processContentPart)
      .filter((part: unknown) => part !== undefined);
  }

  if (prompt.content) {
    if (Array.isArray(prompt.content)) {
      return {
        ...prompt,
        content: prompt.content
          .map(processContentPart)
          .filter((part: unknown) => part !== undefined),
      };
    } else if (typeof prompt.content === "object") {
      return {
        ...prompt,
        content: processContentPart(prompt.content),
      };
    }
  }

  return prompt;
};

const processContentPart = (part: any): any => {
  if (!part || typeof part !== "object") return part;

  try {
    if (part.type === "tool-result") return processInputAttachments(part);
    const captureAttachments = _internalCaptureAttachmentsEnabled();

    if (part.type === "image" && part.image) {
      if (!captureAttachments)
        return isInlineMedia(part.image) ? omitMediaData(part, "image") : part;
      const imageAttachment = convertImageToAttachment(
        part.image,
        part.mimeType || part.mediaType,
      );
      if (imageAttachment) {
        return {
          ...part,
          image: imageAttachment,
        };
      }
    }

    if (part.type === "file" && part.data) {
      if (!captureAttachments) {
        if (isAISDKInlineFileData(part.data))
          return isInlineMedia(part.data.data)
            ? omitMediaData({ ...part, data: omitMediaData(part.data, "data") })
            : part;
        if (
          isObject(part.data) &&
          (part.data.type === "url" || part.data.type === "file-id")
        )
          return part;
        return isInlineMedia(part.data) ? omitMediaData(part, "data") : part;
      }
      const taggedData = isAISDKInlineFileData(part.data) ? part.data : null;
      const fileAttachment = convertDataToAttachment(
        taggedData ? taggedData.data : part.data,
        part.mimeType || part.mediaType,
        part.name || part.filename,
      );
      if (fileAttachment) {
        return {
          ...part,
          data: taggedData
            ? { ...taggedData, data: fileAttachment }
            : fileAttachment,
        };
      }
    }

    if (part.type === "image_url" && part.image_url) {
      if (typeof part.image_url === "object" && part.image_url.url) {
        if (!captureAttachments)
          return isInlineMedia(part.image_url.url)
            ? omitMediaData({
                ...part,
                image_url: omitMediaData(part.image_url, "url"),
              })
            : part;
        const imageAttachment = convertImageToAttachment(part.image_url.url);
        if (imageAttachment) {
          return {
            ...part,
            image_url: {
              ...part.image_url,
              url: imageAttachment,
            },
          };
        }
      }
    }
  } catch (error) {
    debugLogger.warn("Error processing content part:", error);
  }

  return part;
};

// Explicit attachments and remote URLs are references, not inline media.
const isInlineMedia = (value: unknown): boolean =>
  !(value instanceof BaseAttachment) &&
  !(value instanceof URL && value.protocol !== "data:") &&
  !(typeof value === "string" && /^https?:/i.test(value));
const isAISDKInlineFileData = (
  data: unknown,
): data is { type: "data"; data: unknown } =>
  isObject(data) && data.type === "data" && "data" in data;

const convertImageToAttachment = (
  image: any,
  explicitMimeType?: string,
): Attachment | null => {
  try {
    if (image instanceof URL) {
      if (image.protocol !== "data:") return null;
      image = image.href;
    }
    if (typeof image === "string" && image.startsWith("data:")) {
      const [mimeTypeSection, base64Data] = image.split(",");
      const mimeType = mimeTypeSection.match(/data:(.*?);/)?.[1];
      if (mimeType && base64Data) {
        const blob = convertDataToBlob(base64Data, mimeType);
        if (blob) {
          return new Attachment({
            data: blob,
            filename: `image.${getExtensionFromMediaType(mimeType)}`,
            contentType: mimeType,
          });
        }
      }
    }

    if (explicitMimeType) {
      const blob = convertDataToBlob(image, explicitMimeType);
      if (blob) {
        return new Attachment({
          data: blob,
          filename: `image.${getExtensionFromMediaType(explicitMimeType)}`,
          contentType: explicitMimeType,
        });
      }
    }

    if (image instanceof Blob && image.type) {
      return new Attachment({
        data: image,
        filename: `image.${getExtensionFromMediaType(image.type)}`,
        contentType: image.type,
      });
    }

    if (image instanceof Attachment) {
      return image;
    }
  } catch (error) {
    debugLogger.warn("Error converting image to attachment:", error);
  }

  return null;
};

export const convertDataToAttachment = (
  data: any,
  mimeType: string,
  filename?: string,
): Attachment | null => {
  if (!mimeType) return null;

  try {
    if (data instanceof URL) {
      if (data.protocol !== "data:") return null;
      data = data.href;
    }
    let blob: Blob | null = null;

    if (typeof data === "string" && data.startsWith("data:")) {
      const [, base64Data] = data.split(",");
      if (base64Data) {
        blob = convertDataToBlob(base64Data, mimeType);
      }
    } else if (typeof data === "string" && data.length > 0) {
      blob = convertDataToBlob(data, mimeType);
    } else if (data instanceof Uint8Array) {
      blob = new Blob([Uint8Array.from(data)], { type: mimeType });
    } else if (typeof Buffer !== "undefined" && Buffer.isBuffer(data)) {
      blob = new Blob([Uint8Array.from(data)], { type: mimeType });
    } else if (data instanceof Blob) {
      blob = data;
    }

    if (blob) {
      return new Attachment({
        data: blob,
        filename: filename || `file.${getExtensionFromMediaType(mimeType)}`,
        contentType: mimeType,
      });
    }
  } catch (error) {
    debugLogger.warn("Error converting data to attachment:", error);
  }

  return null;
};

/**
 * Process AI SDK input parameters, converting attachments as needed.
 */
export function processAISDKCallInput(
  params: AISDKCallParams,
): ProcessCallInputSyncResult {
  return processInputAttachmentsSync(params);
}

export function processAISDKGenerateImageInput(
  params: AISDKGenerateImageParams,
): ProcessCallInputSyncResult {
  const prompt = params.prompt;
  if (!isObject(prompt) || Array.isArray(prompt)) {
    return processAISDKCallInput(params);
  }

  const processedPrompt = { ...prompt };
  const captureAttachments = _internalCaptureAttachmentsEnabled();
  if (Array.isArray(prompt.images)) {
    processedPrompt.images = captureAttachments
      ? prompt.images.map(
          (image) => convertImageToAttachment(image, "image/png") ?? image,
        )
      : prompt.images.filter((image) => !isInlineMedia(image));
  }
  if (prompt.mask !== undefined) {
    if (captureAttachments)
      processedPrompt.mask =
        convertImageToAttachment(prompt.mask, "image/png") ?? prompt.mask;
    else if (isInlineMedia(prompt.mask)) delete processedPrompt.mask;
  }

  return processAISDKCallInput({
    ...params,
    prompt: processedPrompt,
  });
}

export function processAISDKWorkflowAgentCallInput(
  params: AISDKCallParams,
): ProcessCallInputSyncResult {
  const processed = processAISDKCallInput(params);
  return {
    ...processed,
    input: extractWorkflowAgentInput(processed.input),
  };
}

export function processAISDKWorkflowAgentModelCallInput(
  params: AISDKCallParams,
): ProcessCallInputSyncResult {
  const processed = processAISDKCallInput(params);
  return {
    ...processed,
    input: extractWorkflowAgentModelInput(processed.input),
  };
}

// Only the active call may claim a model resolved by the v6 hook. Reuse
// the same patch and cleanup as when the caller supplied a model object.
type GatewayModelPatch = (model: AISDKLanguageModel) => AISDKLanguageModel;
const gatewayModelsKey = Symbol.for("braintrust.ai-sdk.pending-gateway-models");
const wrapperSpansKey = Symbol.for("braintrust.ai-sdk.pending-wrapper-spans");
const shared: typeof globalThis & {
  [gatewayModelsKey]?: WeakMap<Span, GatewayModelPatch>;
  [wrapperSpansKey]?: WeakSet<Span>;
} = globalThis;
const pendingGatewayModels = (shared[gatewayModelsKey] ??= new WeakMap<
  Span,
  GatewayModelPatch
>());

// A v7 wrapper and telemetry can come from different copies of the SDK.
// The wrapper owns the parent and telemetry owns its model calls.
export const pendingAISDKWrapperSpans = (shared[wrapperSpansKey] ??=
  new WeakSet<Span>());

function prepareAISDKCallInput(
  params: AISDKCallParams,
  event: {
    aiSDK?: AISDK;
    denyOutputPaths?: string[];
    self?: unknown;
    [key: string]: unknown;
  },
  span: Span,
  defaultDenyOutputPaths: string[],
  childTracingOptions: AISDKChildTracingOptions = {},
): {
  input: unknown;
  metadata: Record<string, unknown>;
} {
  const { input, outputPromise } = processAISDKCallInput(params);
  if (outputPromise && input && typeof input === "object") {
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
        // Use the placeholder response_format if async resolution fails.
      });
  }

  const metadata = extractMetadataFromCallParams(params, event.self);
  const childTracing = prepareAISDKChildTracing(
    params,
    event,
    span,
    defaultDenyOutputPaths,
    childTracingOptions,
  );
  if (
    event.aiSDK &&
    "registerTelemetry" in event.aiSDK &&
    !childTracingOptions.agentOwner &&
    span.spanId
  ) {
    pendingAISDKWrapperSpans.add(span);
  }
  event.modelWrapped = childTracing.modelWrapped;
  if (childTracing.cleanup) {
    event.__braintrust_ai_sdk_cleanup = childTracing.cleanup;
  }

  return {
    input,
    metadata,
  };
}

function prepareAISDKHarnessAgentInput(
  params: AISDKHarnessAgentCallParams,
  self?: unknown,
  span?: Span,
): {
  input: unknown;
  metadata: Record<string, unknown>;
} {
  if (span) {
    registerHarnessTurnSpan({
      session: params.session,
      span,
    });
  }
  if (isObject(self)) {
    try {
      if (isObject(self.settings)) {
        const settings = self.settings as AISDKHarnessAgentSettings;
        if (settings.telemetry === undefined) {
          // HarnessAgent reads telemetry from its constructor settings after
          // this channel starts. Replace the settings object so instrumentation
          // does not mutate the configuration object supplied by the caller.
          Reflect.set(self, "settings", { ...settings, telemetry: {} });
        }
      }
    } catch {
      // A frozen or custom HarnessAgent may not allow settings replacement.
      // Root turn tracing still works; only its optional lifecycle spans are
      // unavailable in that case.
    }
  }

  const selectedInput: AISDKHarnessAgentCallParams = {};
  if (params.prompt !== undefined) {
    selectedInput.prompt = params.prompt;
  }
  if (params.messages !== undefined) {
    selectedInput.messages = params.messages;
  }
  if (params.toolApprovalContinuations !== undefined) {
    selectedInput.toolApprovalContinuations = params.toolApprovalContinuations;
  }

  const metadata = extractMetadataFromCallParams({}, self);
  if (
    isObject(params.session) &&
    typeof params.session.sessionId === "string"
  ) {
    metadata.sessionId = params.session.sessionId;
  }
  if (isObject(self)) {
    if (typeof self.harnessId === "string") {
      metadata.harnessId = self.harnessId;
    }
    if (typeof self.permissionMode === "string") {
      metadata.permissionMode = self.permissionMode;
    }
  }

  return {
    input: processAISDKCallInput(selectedInput).input,
    metadata,
  };
}

function harnessSessionFromArguments(args: unknown[]): unknown {
  const params = args[0];
  return isObject(params) ? params.session : undefined;
}

function prepareAISDKWorkflowAgentInput(
  params: AISDKCallParams,
  event: {
    aiSDK?: AISDK;
    denyOutputPaths?: string[];
    self?: unknown;
    [key: string]: unknown;
  },
  span: Span,
  defaultDenyOutputPaths: string[],
): {
  input: unknown;
  metadata: Record<string, unknown>;
} {
  registerWorkflowAgentWrapperSpan(span);
  const { input } = processAISDKWorkflowAgentCallInput(params);
  const metadata = extractWorkflowMetadataFromCallParams(params, event.self);
  const childTracing = prepareAISDKChildTracing(
    params,
    event,
    span,
    defaultDenyOutputPaths,
    { agentOwner: true, workflowAgent: true },
  );
  event.modelWrapped = childTracing.modelWrapped;
  if (childTracing.cleanup) {
    event.__braintrust_ai_sdk_cleanup = childTracing.cleanup;
  }

  return {
    input,
    metadata,
  };
}

/**
 * Prepares an AI SDK stream owned by an outer agent framework span.
 * The framework owns the parent span lifecycle while AI SDK model and tool
 * calls are attached directly beneath it.
 */
export function prepareAISDKAgentCallInput(
  params: AISDKCallParams,
  event: {
    aiSDK?: AISDK;
    denyOutputPaths?: string[];
    self?: unknown;
    [key: string]: unknown;
  },
  span: Span,
  defaultDenyOutputPaths: string[] = DEFAULT_DENY_OUTPUT_PATHS,
): {
  input: unknown;
  metadata: Record<string, unknown>;
} {
  const { input } = processAISDKWorkflowAgentCallInput(params);
  const metadata = extractMetadataFromCallParams(params, event.self);
  const childTracing = prepareAISDKChildTracing(
    params,
    event,
    span,
    defaultDenyOutputPaths,
    { agentOwner: true },
  );
  event.modelWrapped = childTracing.modelWrapped;
  if (childTracing.cleanup) {
    event.__braintrust_ai_sdk_cleanup = childTracing.cleanup;
  }

  return { input, metadata };
}

function prepareAISDKEmbedInput(
  params: AISDKEmbedParams,
  self?: unknown,
): {
  input: unknown;
  metadata: Record<string, unknown>;
} {
  return {
    input: { ...params },
    metadata: extractMetadataFromEmbedParams(params, self),
  };
}

function shouldTraceAISDKAudio(
  params: AISDKGenerateSpeechParams | AISDKTranscribeParams,
): boolean {
  // Older Deepgram speech adapters also forward callback to /v1/speak;
  // newer releases reject it. Neither callback operation delivers audio/text inline.
  const deepgram = params.providerOptions?.deepgram;
  return !(isObject(deepgram) && deepgram.callback != null);
}

function prepareAISDKAudioInput(
  params: AISDKGenerateSpeechParams | AISDKTranscribeParams,
): { input: unknown; metadata: Record<string, unknown> } {
  const model = params.model;
  const metadata = {
    model: typeof model === "string" ? model : model.modelId,
    provider:
      typeof model === "string"
        ? model.includes("/")
          ? model.split("/")[0]
          : undefined
        : model.provider?.replace(/\.(speech|transcription)$/, ""),
  };
  if ("audio" in params) {
    const audio = params.audio;
    return {
      metadata,
      input: {
        operation: "transcribe",
        content: [
          {
            type: "file",
            file: {
              filename: "audio.bin",
              file_data:
                audio instanceof URL &&
                ["http:", "https:"].includes(audio.protocol)
                  ? audio.href
                  : _internalCaptureAttachmentsEnabled() &&
                      isEnvFlagEnabled(
                        "BRAINTRUST_CAPTURE_USER_AUDIO_ATTACHMENTS",
                      )
                    ? // The API accepts bytes without a media type. Do not guess a codec.
                      serializeAISDKAudio(
                        audio instanceof URL ? audio.href : audio,
                        "application/octet-stream",
                      )
                    : "<omitted>",
            },
          },
        ],
        parameters: { timestamp_granularities: params.timestampGranularities },
      },
    };
  }
  return {
    metadata,
    input: {
      operation: "speech",
      prompt: params.text,
      parameters: {
        voice: params.voice,
        format: params.outputFormat,
        speed: params.speed,
        language: params.language,
      },
    },
  };
}

function serializeAISDKAudio(data: unknown, mediaType: string): unknown {
  const blob = convertDataToBlob(data, mediaType);
  if (!blob) return "<omitted>";
  return new Attachment({
    data: blob,
    contentType: mediaType,
    filename: `audio.${getExtensionFromMediaType(mediaType)}`,
  });
}

function prepareAISDKGenerateImageInput(
  params: AISDKGenerateImageParams,
  self?: unknown,
): {
  input: unknown;
  metadata: Record<string, unknown>;
} {
  return {
    input: processAISDKGenerateImageInput(params).input,
    metadata: extractMetadataFromCallParams(params as AISDKCallParams, self),
  };
}

function prepareAISDKRerankInput(
  params: AISDKRerankParams,
  self?: unknown,
): {
  input: unknown;
  metadata: Record<string, unknown>;
} {
  const { documents, query } = params;

  return {
    input: {
      documents,
      query,
    },
    metadata: extractMetadataFromRerankParams(params, self),
  };
}

function extractTopLevelAISDKMetrics(
  result: AISDKResult,
  event?: { [key: string]: unknown },
  startTime?: number,
): Record<string, number> {
  const metrics = hasModelChildTracing(event)
    ? {}
    : extractTokenMetrics(result);

  if (startTime) {
    metrics.time_to_first_token = getCurrentUnixTimestamp() - startTime;
  }

  return metrics;
}

async function extractResolvedAISDKTokenMetrics(
  result: AISDKResult,
): Promise<Record<string, number>> {
  for (const field of ["totalUsage", "usage"] as const) {
    try {
      const usage = await Promise.resolve(result[field]);
      if (usage !== undefined) {
        return extractTokenMetrics({ [field]: usage } as AISDKResult);
      }
    } catch {
      // Fall back to the next usage field or the synchronous extractor.
    }
  }
  return extractTokenMetrics(result);
}

function hasModelChildTracing(event?: { [key: string]: unknown }): boolean {
  return (
    event?.modelWrapped === true ||
    event?.__braintrust_ai_sdk_model_wrapped === true
  );
}

function serializeToolExecutionInput(args: unknown[]): unknown {
  return args.length > 0 ? args[0] : args;
}

export function createAISDKIntegrationMetadata(): Record<string, unknown> {
  return {
    braintrust: {
      integration_name: "ai-sdk",
      sdk_language: "typescript",
    },
  };
}

function resolveModelFromSelf(self?: unknown): AISDKModel | undefined {
  return self &&
    typeof self === "object" &&
    "model" in self &&
    (self as { model?: AISDKModel }).model
    ? (self as { model?: AISDKModel }).model
    : self &&
        typeof self === "object" &&
        "settings" in self &&
        (self as { settings?: { model?: AISDKModel } }).settings?.model
      ? (self as { settings?: { model?: AISDKModel } }).settings?.model
      : undefined;
}

function resolveToolsFromSelf(self?: unknown): AISDKTools | undefined {
  if (!self || typeof self !== "object") {
    return undefined;
  }

  const selfRecord = self as {
    settings?: { tools?: AISDKTools };
    tools?: AISDKTools;
  };

  return selfRecord.tools ?? selfRecord.settings?.tools;
}

export function extractBaseMetadata(
  model: AISDKModel | undefined,
  self?: unknown,
): Record<string, unknown> {
  const metadata: Record<string, unknown> = createAISDKIntegrationMetadata();
  const { model: modelId, provider } = serializeModelWithProvider(
    model ?? resolveModelFromSelf(self),
  );
  if (modelId) {
    metadata.model = modelId;
  }
  if (provider) {
    metadata.provider = provider;
  }
  return metadata;
}

function extractMetadataFromCallParams(
  params: AISDKCallParams,
  self?: unknown,
): Record<string, unknown> {
  const model = params.model ?? resolveModelFromSelf(self);
  const metadata = extractBaseMetadata(model);
  Object.assign(
    metadata,
    aiSDKServiceTierMetadata(
      params.providerOptions ?? params.experimental_providerMetadata,
      "requested",
      typeof model === "string" ? "gateway" : model?.provider,
      typeof model === "string" ? model : model?.modelId,
    ),
  );
  const tools = serializeAISDKToolsForLogging(
    params.tools ?? resolveToolsFromSelf(self),
  );
  if (tools) {
    metadata.tools = tools;
  }
  return metadata;
}

export function extractWorkflowMetadataFromCallParams(
  params: AISDKCallParams,
  self?: unknown,
): Record<string, unknown> {
  const metadata = extractMetadataFromCallParams(params, self);
  const options = extractAISDKCallOptionsForMetadata(params);
  if (Object.keys(options).length > 0) {
    metadata.options = options;
  }
  return metadata;
}

function extractWorkflowAgentInput(params: AISDKCallParams): AISDKCallParams {
  const input: AISDKCallParams = {};
  if (params.instructions !== undefined) {
    input.instructions = params.instructions;
  }
  if (params.system !== undefined) {
    input.system = params.system;
  }

  if (Array.isArray(params.messages)) {
    return { ...input, messages: params.messages };
  }

  if (typeof params.prompt === "string") {
    return { ...input, prompt: params.prompt };
  }

  if (Array.isArray(params.prompt)) {
    return { ...input, prompt: params.prompt };
  }

  return input;
}

function extractWorkflowAgentModelInput(
  params: AISDKCallParams,
): AISDKCallParams {
  const input: AISDKCallParams = {};
  if (params.instructions !== undefined) {
    input.instructions = params.instructions;
  }
  if (params.system !== undefined) {
    input.system = params.system;
  }

  if (Array.isArray(params.messages)) {
    return { ...input, messages: params.messages };
  }

  if (typeof params.prompt === "string") {
    return { ...input, prompt: params.prompt };
  }

  if (Array.isArray(params.prompt)) {
    return { ...input, messages: params.prompt };
  }

  return input;
}

function sanitizeAISDKCallInputValue(value: unknown, depth = 0): unknown {
  if (value === undefined || typeof value === "function") {
    return undefined;
  }

  if (
    value === null ||
    typeof value !== "object" ||
    value instanceof BaseAttachment
  ) {
    return value;
  }

  if (isPromiseLike(value)) {
    return "[Promise]";
  }

  if (typeof AbortSignal !== "undefined" && value instanceof AbortSignal) {
    return "[AbortSignal]";
  }

  if (depth >= 8) {
    return "[Object]";
  }

  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeAISDKCallInputValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }

  if (!isObject(value)) {
    return value;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      key.toLowerCase() === "headers"
    ) {
      continue;
    }

    const sanitizedNested = sanitizeAISDKCallInputValue(nested, depth + 1);
    if (sanitizedNested !== undefined) {
      sanitized[key] = sanitizedNested;
    }
  }

  return sanitized;
}

function extractAISDKCallOptionsForMetadata(
  params: AISDKCallParams,
): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  const inputOrTopLevelKeys = new Set([
    "model",
    "instructions",
    "messages",
    "prompt",
    "system",
    "tools",
    "headers",
    "abortSignal",
    "signal",
    "experimental_output",
  ]);

  for (const [key, value] of Object.entries(params)) {
    if (
      inputOrTopLevelKeys.has(key) ||
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      (/^on[A-Z]/.test(key) && typeof value === "function")
    ) {
      continue;
    }

    const sanitized = sanitizeAISDKMetadataValue(value);
    if (sanitized !== undefined) {
      options[key] = sanitized;
    }
  }

  return options;
}

function sanitizeAISDKMetadataValue(value: unknown, depth = 0): unknown {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value === "function") {
    return "[Function]";
  }

  if (
    value === null ||
    typeof value !== "object" ||
    value instanceof BaseAttachment
  ) {
    return value;
  }

  if (isPromiseLike(value)) {
    return "[Promise]";
  }

  if (typeof AbortSignal !== "undefined" && value instanceof AbortSignal) {
    return "[AbortSignal]";
  }

  if (depth >= 8) {
    return "[Object]";
  }

  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeAISDKMetadataValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }

  if (!isObject(value)) {
    return value;
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      key.toLowerCase() === "headers"
    ) {
      continue;
    }

    const sanitizedNested = sanitizeAISDKMetadataValue(nested, depth + 1);
    if (sanitizedNested !== undefined) {
      sanitized[key] = sanitizedNested;
    }
  }

  return sanitized;
}

function buildAISDKModelStartEvent(
  callOptions: AISDKCallParams,
  model: AISDKModel | undefined,
  options: { workflowAgent?: boolean },
): {
  input: unknown;
  metadata: Record<string, unknown>;
} {
  const baseMetadata = buildAISDKChildMetadata(model);
  if (!options.workflowAgent) {
    return {
      input: processAISDKCallInput(callOptions).input,
      metadata: {
        ...baseMetadata,
        ...aiSDKServiceTierMetadata(
          callOptions.providerOptions ??
            callOptions.experimental_providerMetadata,
          "requested",
          typeof model === "string" ? "gateway" : model?.provider,
          typeof model === "string" ? model : model?.modelId,
        ),
      },
    };
  }

  return {
    input: processAISDKWorkflowAgentModelCallInput(callOptions).input,
    metadata: {
      ...baseMetadata,
      ...extractWorkflowMetadataFromCallParams({ ...callOptions, model }),
    },
  };
}

function extractMetadataFromEmbedParams(
  params: AISDKEmbedParams,
  self?: unknown,
): Record<string, unknown> {
  return extractBaseMetadata(params.model, self);
}

function extractMetadataFromRerankParams(
  params: AISDKRerankParams,
  self?: unknown,
): Record<string, unknown> {
  const metadata = extractBaseMetadata(params.model, self);

  if (typeof params.topN === "number") {
    metadata.topN = params.topN;
  }
  if (Array.isArray(params.documents)) {
    metadata.document_count = params.documents.length;
  }

  return metadata;
}

type AISDKChildTracingOptions = {
  agentOwner?: boolean;
  workflowAgent?: boolean;
};

type AISDKModelPatchEntry = {
  activeSpanIds: Set<string>;
  model: AISDKLanguageModel;
  childTracingOptions: AISDKChildTracingOptions;
  denyOutputPaths: string[];
  openSpans: Set<Span>;
  parentSpan: Span;
};

type AISDKModelPatchState = {
  entries: AISDKModelPatchEntry[];
  originalDoGenerate: NonNullable<AISDKLanguageModel["doGenerate"]>;
  originalDoStream?: AISDKLanguageModel["doStream"];
};

type AISDKToolPatchEntry = {
  activeSpanIds: Set<string>;
  childTracingOptions: AISDKChildTracingOptions;
  name: string;
  parentSpan: Span;
};

type AISDKToolPatchState = {
  entries: AISDKToolPatchEntry[];
  originalExecute: (...args: unknown[]) => unknown;
  originalToModelOutput?: (...args: unknown[]) => unknown;
  // Tool spans waiting for the SDK to convert their result with toModelOutput.
  pendingModelOutputs: AISDKPendingToolModelOutput[];
};

type AISDKPendingToolModelOutput = {
  output: unknown;
  span: Span;
  toolCallId?: string;
};

function takePendingAISDKToolModelOutput(
  pending: AISDKPendingToolModelOutput[],
  options: unknown,
): AISDKPendingToolModelOutput | undefined {
  // AI SDK v6+ passes { toolCallId, input, output }; v5 passes the output.
  const index = pending.findIndex(
    (entry) =>
      (entry.toolCallId !== undefined &&
        isObject(options) &&
        options.toolCallId === entry.toolCallId) ||
      Object.is(entry.output, options),
  );
  return index >= 0 ? pending.splice(index, 1)[0] : undefined;
}

function activeAISDKChildPatchEntry<
  TEntry extends { activeSpanIds: Set<string>; parentSpan: Span },
>(entries: TEntry[]): TEntry | undefined {
  const activeSpan = currentSpan();
  const activeSpanId = activeSpan.spanId;
  if (activeSpanId) {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry?.activeSpanIds.has(activeSpanId)) {
        return entry;
      }
    }
  }

  const activeParentSpanIds = activeSpan.spanParents ?? [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (
      entry?.parentSpan.spanId &&
      activeParentSpanIds.includes(entry.parentSpan.spanId)
    ) {
      return entry;
    }
  }

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.parentSpan.spanId === activeSpanId) {
      return entry;
    }
  }

  return entries[entries.length - 1];
}

function attachNestedAISDKChildPatchEntry<
  TEntry extends { activeSpanIds: Set<string>; parentSpan: Span },
>(entries: TEntry[], nestedSpan: Span, cleanup: Array<() => void>): boolean {
  const activeSpanId = currentSpan().spanId;
  if (!activeSpanId || activeSpanId === nestedSpan.spanId) {
    return false;
  }

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (
      entry?.parentSpan.spanId === activeSpanId ||
      entry?.activeSpanIds.has(activeSpanId)
    ) {
      entry.activeSpanIds.add(nestedSpan.spanId);
      cleanup.push(() => {
        entry.activeSpanIds.delete(nestedSpan.spanId);
      });
      return true;
    }
  }

  return false;
}

function shadowActiveAISDKChildPatchEntry<
  TEntry extends { activeSpanIds: Set<string>; parentSpan: Span },
>(
  entries: TEntry[],
  entry: TEntry,
  nestedSpan: Span,
  cleanup: Array<() => void>,
) {
  const activeSpanId = currentSpan().spanId;
  if (!activeSpanId || activeSpanId === nestedSpan.spanId) {
    return;
  }

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const existingEntry = entries[index];
    if (
      existingEntry?.parentSpan.spanId === activeSpanId ||
      existingEntry?.activeSpanIds.has(activeSpanId)
    ) {
      entry.activeSpanIds.add(activeSpanId);
      cleanup.push(() => {
        entry.activeSpanIds.delete(activeSpanId);
      });
      return;
    }
  }
}

function closeOpenAISDKModelPatchSpans(entry: AISDKModelPatchEntry): void {
  for (const span of entry.openSpans) {
    span.end();
  }
  entry.openSpans.clear();
}

function prepareAISDKChildTracing(
  params: AISDKCallParams,
  event: AISDKChannelContext & { modelWrapped?: boolean },
  parentSpan: Span,
  denyOutputPaths: string[],
  childTracingOptions: AISDKChildTracingOptions = {},
): {
  cleanup?: () => void;
  modelWrapped: boolean;
} {
  const { self, aiSDK } = event;
  const cleanup: Array<() => void> = [];
  const patchedModels = new WeakMap<object, AISDKModel>();
  const patchedTools = new WeakSet<object>();
  let modelWrapped = false;

  const patchModel = (
    model: AISDKModel | undefined,
  ): AISDKModel | undefined => {
    const resolvedModel = resolveAISDKModel(model, aiSDK);
    if (
      !resolvedModel ||
      typeof resolvedModel !== "object" ||
      typeof resolvedModel.doGenerate !== "function"
    ) {
      return resolvedModel;
    }

    if (
      (resolvedModel as Record<PropertyKey, unknown>)[
        BRAINTRUST_WRAPPED_AI_SDK_MODEL
      ]
    ) {
      modelWrapped = true;
      return resolvedModel;
    }

    const existingWrappedModel = patchedModels.get(resolvedModel);
    if (existingWrappedModel) {
      modelWrapped = true;
      return existingWrappedModel;
    }

    modelWrapped = true;

    const modelRecord = resolvedModel as AISDKLanguageModel & {
      [AUTO_PATCHED_MODEL]?: AISDKModelPatchState;
    };
    const entry: AISDKModelPatchEntry = {
      activeSpanIds: new Set([parentSpan.spanId]),
      model: resolvedModel,
      childTracingOptions,
      denyOutputPaths,
      openSpans: new Set(),
      parentSpan,
    };
    const cleanupModelEntry = (
      state: AISDKModelPatchState,
      patchedModel: AISDKLanguageModel & {
        [AUTO_PATCHED_MODEL]?: AISDKModelPatchState;
      },
    ) => {
      closeOpenAISDKModelPatchSpans(entry);
      const index = state.entries.indexOf(entry);
      if (index >= 0) {
        state.entries.splice(index, 1);
      }
      if (state.entries.length > 0) {
        return;
      }
      patchedModel.doGenerate = state.originalDoGenerate;
      patchedModel.doStream = state.originalDoStream;
      delete patchedModel[AUTO_PATCHED_MODEL];
    };
    const existingState = modelRecord[AUTO_PATCHED_MODEL];
    if (existingState) {
      patchedModels.set(resolvedModel, resolvedModel);
      if (
        childTracingOptions.agentOwner &&
        attachNestedAISDKChildPatchEntry(
          existingState.entries,
          parentSpan,
          cleanup,
        )
      ) {
        return resolvedModel;
      }

      if (!childTracingOptions.agentOwner) {
        shadowActiveAISDKChildPatchEntry(
          existingState.entries,
          entry,
          parentSpan,
          cleanup,
        );
      }

      existingState.entries.push(entry);
      cleanup.push(() => {
        cleanupModelEntry(existingState, modelRecord);
      });
      return resolvedModel;
    }

    const originalDoGenerate = resolvedModel.doGenerate;
    const originalDoStream = resolvedModel.doStream;
    const wrappedModel = Object.create(
      Object.getPrototypeOf(resolvedModel),
    ) as AISDKLanguageModel;
    Object.defineProperties(
      wrappedModel,
      Object.getOwnPropertyDescriptors(resolvedModel),
    );
    const wrappedModelRecord = wrappedModel as AISDKLanguageModel & {
      [AUTO_PATCHED_MODEL]?: AISDKModelPatchState;
    };
    const state: AISDKModelPatchState = {
      entries: [entry],
      originalDoGenerate,
      originalDoStream,
    };
    Object.defineProperty(wrappedModel, AUTO_PATCHED_MODEL, {
      configurable: true,
      value: state,
    });

    wrappedModel.doGenerate = async function doGeneratePatched(
      callOptions: AISDKCallParams,
    ) {
      const activeEntry = activeAISDKChildPatchEntry(state.entries);
      if (!activeEntry || isAISDKTelemetryModelCall()) {
        return Reflect.apply(originalDoGenerate, resolvedModel, [callOptions]);
      }

      closeOpenAISDKModelPatchSpans(activeEntry);
      return activeEntry.parentSpan.traced(
        async (span) => {
          activeEntry.openSpans.add(span);
          try {
            const result = await Reflect.apply(
              originalDoGenerate,
              resolvedModel,
              [callOptions],
            );

            const output = processAISDKOutput(
              result,
              activeEntry.denyOutputPaths,
              undefined,
              activeEntry.model.modelId,
            );
            const metrics = extractTokenMetrics(result);
            const metadataPayload = buildResolvedMetadataPayload(
              result,
              activeEntry.model.modelId,
            );
            const missingUsageMetadata = buildMissingUsageMetadata(
              output,
              metrics,
              "ai_sdk_result_missing_usage",
            );

            span.log({
              output,
              metrics,
              ...mergeMetadataPayload(metadataPayload, missingUsageMetadata),
            });

            return result;
          } finally {
            activeEntry.openSpans.delete(span);
          }
        },
        withSpanInstrumentationName(
          {
            name: "doGenerate",
            spanAttributes: {
              type: SpanTypeAttribute.LLM,
            },
            event: buildAISDKModelStartEvent(callOptions, activeEntry.model, {
              workflowAgent: activeEntry.childTracingOptions.workflowAgent,
            }),
          },
          INSTRUMENTATION_NAMES.AI_SDK,
        ),
      );
    };

    if (originalDoStream) {
      wrappedModel.doStream = async function doStreamPatched(
        callOptions: AISDKCallParams,
      ) {
        const activeEntry = activeAISDKChildPatchEntry(state.entries);
        if (!activeEntry || isAISDKTelemetryModelCall()) {
          return Reflect.apply(originalDoStream, resolvedModel, [callOptions]);
        }

        closeOpenAISDKModelPatchSpans(activeEntry);
        const span = activeEntry.parentSpan.startSpan(
          withSpanInstrumentationName(
            {
              name: "doStream",
              spanAttributes: {
                type: SpanTypeAttribute.LLM,
              },
              event: buildAISDKModelStartEvent(callOptions, activeEntry.model, {
                workflowAgent: activeEntry.childTracingOptions.workflowAgent,
              }),
            },
            INSTRUMENTATION_NAMES.AI_SDK,
          ),
        );
        activeEntry.openSpans.add(span);

        const streamStartTime = getCurrentUnixTimestamp();
        const result = await withCurrent(span, () =>
          Reflect.apply(originalDoStream, resolvedModel, [callOptions]),
        );
        // firstChunkTime !== streamStartTime because the first few chunks may be actual bookkeeping stuff for the SDK
        // instead of actual LLM output that can be streamed to users.
        let firstChunkTime: number | undefined;
        const output: Record<string, unknown> = {};
        let text = "";
        let reasoning = "";
        const toolCalls: unknown[] = [];
        let object: unknown = undefined;
        let streamSpanEnded = false;

        const logAndEndStreamSpan = (
          usageUnavailableReason?: string,
          providerMetadata?: AISDKModelStreamChunk["providerMetadata"],
        ): void => {
          if (streamSpanEnded) {
            return;
          }

          output.text = text;
          output.reasoning = reasoning;
          output.toolCalls = toolCalls;

          if (object !== undefined) {
            output.object = object;
          }

          // A finish event carries the Gateway price separately from usage.
          // Keep the raw routing data out of output and preserve fixed-model labels.
          const gateway = providerMetadata?.gateway;
          const metrics = extractTokenMetrics(
            gateway ? { ...output, providerMetadata: { gateway } } : output,
          );
          // Durable replays reuse recorded step results instead of calling
          // doStream again, so this local measurement is also valid for
          // WorkflowAgent model calls.
          if (firstChunkTime !== undefined) {
            metrics.time_to_first_token = Math.max(
              firstChunkTime - streamStartTime,
              1e-6,
            );
          }

          const metadataPayload = buildResolvedMetadataPayload(
            output,
            activeEntry.model.modelId,
            gateway,
          );
          const missingUsageMetadata = usageUnavailableReason
            ? { usage_unavailable_reason: usageUnavailableReason }
            : buildMissingUsageMetadata(
                output,
                metrics,
                "ai_sdk_result_missing_usage",
              );

          span.log({
            output: processAISDKOutput(
              output as AISDKResult,
              activeEntry.denyOutputPaths,
              _internalCaptureAttachmentsEnabled(span),
            ),
            metrics,
            ...mergeMetadataPayload(metadataPayload, missingUsageMetadata),
          });
          activeEntry.openSpans.delete(span);
          span.end();
          streamSpanEnded = true;
        };

        const transformStream = new TransformStream({
          transform(chunk: AISDKModelStreamChunk, controller) {
            const tier = aiSDKServiceTierMetadata(
              chunk.providerMetadata,
              "served",
            );
            if (Object.keys(tier).length) span.log({ metadata: tier });
            if (
              firstChunkTime === undefined &&
              isAISDKContentStreamChunk(chunk)
            ) {
              firstChunkTime = getCurrentUnixTimestamp();
            }

            switch (chunk.type) {
              case "text-delta":
                text += extractTextDelta(chunk);
                break;
              case "reasoning-delta":
                if (chunk.delta) {
                  reasoning += chunk.delta;
                } else if (chunk.text) {
                  reasoning += chunk.text;
                }
                break;
              case "tool-call":
                toolCalls.push(chunk);
                break;
              case "object":
                object = chunk.object;
                break;
              case "raw":
                if (chunk.rawValue) {
                  const rawVal = chunk.rawValue as {
                    choices?: Array<{ delta?: { content?: string } }>;
                    content?: string;
                    delta?: { content?: string };
                    text?: string;
                  };
                  if (rawVal.delta?.content) {
                    text += rawVal.delta.content;
                  } else if (rawVal.choices?.[0]?.delta?.content) {
                    text += rawVal.choices[0].delta.content;
                  } else if (typeof rawVal.text === "string") {
                    text += rawVal.text;
                  } else if (typeof rawVal.content === "string") {
                    text += rawVal.content;
                  }
                }
                break;
              case "finish":
                output.finishReason = chunk.finishReason;
                output.usage = chunk.usage;

                logAndEndStreamSpan(undefined, chunk.providerMetadata);
                break;
            }
            controller.enqueue(chunk);
          },
          flush() {
            logAndEndStreamSpan("ai_sdk_stream_finished_without_usage");
          },
        });

        return {
          ...result,
          stream: result.stream.pipeThrough(transformStream),
        };
      };
    }

    cleanup.push(() => {
      cleanupModelEntry(state, wrappedModelRecord);
    });

    patchedModels.set(resolvedModel, wrappedModel);
    patchedModels.set(wrappedModel, wrappedModel);
    return wrappedModel;
  };

  const patchTool = (tool: AISDKTool, name: string): void => {
    if (
      tool == null ||
      typeof tool !== "object" ||
      !("execute" in tool) ||
      typeof tool.execute !== "function" ||
      patchedTools.has(tool)
    ) {
      return;
    }

    patchedTools.add(tool);
    const toolRecord = tool as AISDKTool & {
      [AUTO_PATCHED_TOOL]?: AISDKToolPatchState;
      execute: (...args: unknown[]) => unknown;
    };
    const entry: AISDKToolPatchEntry = {
      activeSpanIds: new Set([parentSpan.spanId]),
      childTracingOptions,
      name,
      parentSpan,
    };
    const cleanupToolEntry = (state: AISDKToolPatchState) => {
      const index = state.entries.indexOf(entry);
      if (index >= 0) {
        state.entries.splice(index, 1);
      }
      if (state.entries.length > 0) {
        return;
      }
      tool.execute = state.originalExecute;
      if (state.originalToModelOutput) {
        tool.toModelOutput = state.originalToModelOutput;
      }
      state.pendingModelOutputs.length = 0;
      delete toolRecord[AUTO_PATCHED_TOOL];
    };
    const existingState = toolRecord[AUTO_PATCHED_TOOL];
    if (existingState) {
      if (
        childTracingOptions.agentOwner &&
        attachNestedAISDKChildPatchEntry(
          existingState.entries,
          parentSpan,
          cleanup,
        )
      ) {
        return;
      }

      if (!childTracingOptions.agentOwner) {
        shadowActiveAISDKChildPatchEntry(
          existingState.entries,
          entry,
          parentSpan,
          cleanup,
        );
      }

      existingState.entries.push(entry);
      cleanup.push(() => {
        cleanupToolEntry(existingState);
      });
      return;
    }

    const originalExecute = toolRecord.execute;
    const originalToModelOutput = hasAISDKToolModelOutput(tool)
      ? tool.toModelOutput
      : undefined;
    const state: AISDKToolPatchState = {
      entries: [entry],
      originalExecute,
      originalToModelOutput,
      pendingModelOutputs: [],
    };
    toolRecord[AUTO_PATCHED_TOOL] = state;
    // The model only sees the toModelOutput result, so tool spans log the value
    // the SDK produced rather than the raw execute result.
    const logModelOutput = originalToModelOutput
      ? (toolCallId: string | undefined) => (span: Span, output: unknown) => {
          state.pendingModelOutputs.push({ output, span, toolCallId });
        }
      : undefined;
    if (originalToModelOutput) {
      tool.toModelOutput = function toModelOutputPatched(...args: unknown[]) {
        const result = Reflect.apply(originalToModelOutput, this, args);
        const pending = takePendingAISDKToolModelOutput(
          state.pendingModelOutputs,
          args[0],
        );
        if (pending) {
          observeResult(
            result,
            (output) => pending.span.log({ output }),
            () => {},
          );
        }
        return result;
      };
    }
    tool.execute = function executePatched(...args: unknown[]) {
      const executionOptions = args[1];
      const toolCallId =
        isObject(executionOptions) &&
        typeof executionOptions.toolCallId === "string"
          ? executionOptions.toolCallId
          : undefined;
      if (currentAISDKToolSpan(toolCallId)) {
        return Reflect.apply(originalExecute, this, args);
      }
      const activeEntry = activeAISDKChildPatchEntry(state.entries);
      if (!activeEntry) return Reflect.apply(originalExecute, this, args);
      return traceAISDKTool(() => Reflect.apply(originalExecute, this, args), {
        name: activeEntry.name,
        input: serializeToolExecutionInput(args),
        toolCallId,
        parent: activeEntry.parentSpan,
        ...(logModelOutput ? { logOutput: logModelOutput(toolCallId) } : {}),
      });
    };

    cleanup.push(() => {
      cleanupToolEntry(state);
    });
  };

  const patchTools = (tools: AISDKTools | undefined): void => {
    if (!tools) {
      return;
    }

    const inferName = (tool: AISDKTool, fallback: string) =>
      (tool && (tool.name || tool.toolName || tool.id)) || fallback;

    if (Array.isArray(tools)) {
      tools.forEach((tool, index) =>
        patchTool(tool, inferName(tool, `tool[${index}]`)),
      );
      return;
    }

    for (const [key, tool] of Object.entries(tools)) {
      patchTool(tool, key);
    }
  };

  if (params && typeof params === "object") {
    const originalParamModel = params.model;
    const patchedParamModel = patchModel(originalParamModel);
    if (patchedParamModel && patchedParamModel !== originalParamModel) {
      params.model = patchedParamModel;
      cleanup.push(() => {
        params.model = originalParamModel;
      });
    }
    if (
      !modelWrapped &&
      typeof originalParamModel === "string" &&
      parentSpan.spanId
    ) {
      pendingGatewayModels.set(parentSpan, (model) => {
        const patched = patchModel(model);
        event.modelWrapped = modelWrapped;
        return typeof patched === "object" ? patched : model;
      });
      cleanup.push(() => pendingGatewayModels.delete(parentSpan));
    }
    patchTools(params.tools);
  }

  if (self && typeof self === "object") {
    const selfRecord = self as {
      model?: AISDKModel;
      tools?: AISDKTools;
      settings?: { model?: AISDKModel; tools?: AISDKTools };
    };

    if (selfRecord.model !== undefined) {
      const originalSelfModel = selfRecord.model;
      const patchedSelfModel = patchModel(originalSelfModel);
      if (patchedSelfModel && patchedSelfModel !== originalSelfModel) {
        selfRecord.model = patchedSelfModel;
        cleanup.push(() => {
          selfRecord.model = originalSelfModel;
        });
      }
    }

    if (selfRecord.tools !== undefined) {
      patchTools(selfRecord.tools);
    }

    if (selfRecord.settings && typeof selfRecord.settings === "object") {
      if (selfRecord.settings.model !== undefined) {
        const originalSettingsModel = selfRecord.settings.model;
        const patchedSettingsModel = patchModel(originalSettingsModel);
        if (
          patchedSettingsModel &&
          patchedSettingsModel !== originalSettingsModel
        ) {
          selfRecord.settings.model = patchedSettingsModel;
          cleanup.push(() => {
            if (selfRecord.settings) {
              selfRecord.settings.model = originalSettingsModel;
            }
          });
        }
      }
      if (selfRecord.settings.tools !== undefined) {
        patchTools(selfRecord.settings.tools);
      }
    }
  }

  return {
    cleanup:
      cleanup.length > 0
        ? () => {
            while (cleanup.length > 0) {
              cleanup.pop()?.();
            }
          }
        : undefined,
    modelWrapped,
  };
}

export function finalizeAISDKChildTracing(event?: {
  [key: string]: unknown;
}): void {
  const cleanup = event?.__braintrust_ai_sdk_cleanup;
  if (event && typeof cleanup === "function") {
    cleanup();
    delete event.__braintrust_ai_sdk_cleanup;
  }
}

function extractAISDKStreamPart(chunk: unknown): unknown {
  if (!isObject(chunk) || !isObject(chunk.part)) {
    return chunk;
  }

  return chunk.part;
}

function stringContent(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function rawValueHasAISDKContent(value: unknown): boolean {
  if (value === undefined || value === null) {
    return false;
  }

  if (typeof value === "string") {
    return value.length > 0;
  }

  if (!isObject(value)) {
    return true;
  }

  // Raw streams also include provider lifecycle events; only content shapes count.
  const delta = value.delta;
  if (
    stringContent(value.content) ||
    stringContent(value.text) ||
    stringContent(value.delta) ||
    stringContent(value.arguments) ||
    stringContent(value.partial_json) ||
    (isObject(delta) &&
      (stringContent(delta.content) ||
        stringContent(delta.text) ||
        stringContent(delta.arguments) ||
        stringContent(delta.partial_json) ||
        stringContent(delta.thinking))) ||
    (Array.isArray(value.choices) &&
      value.choices.some((choice) => {
        if (!isObject(choice) || !isObject(choice.delta)) {
          return false;
        }

        const choiceDelta = choice.delta;
        if (
          stringContent(choiceDelta.content) ||
          stringContent(choiceDelta.text)
        ) {
          return true;
        }

        if (
          isObject(choiceDelta.function_call) &&
          stringContent(choiceDelta.function_call.arguments)
        ) {
          return true;
        }

        return (
          Array.isArray(choiceDelta.tool_calls) &&
          choiceDelta.tool_calls.some(
            (toolCall) =>
              isObject(toolCall) &&
              isObject(toolCall.function) &&
              stringContent(toolCall.function.arguments),
          )
        );
      }))
  ) {
    return true;
  }

  return false;
}

function isAISDKContentStreamChunk(chunk: unknown): boolean {
  const part = extractAISDKStreamPart(chunk);
  if (typeof part === "string") {
    return part.length > 0;
  }

  if (!isObject(part) || typeof part.type !== "string") {
    return false;
  }

  // TTFT should ignore framing like stream-start, metadata, and text/tool starts.
  switch (part.type) {
    case "text-delta":
      return (
        stringContent(part.textDelta) !== undefined ||
        stringContent(part.delta) !== undefined ||
        stringContent(part.text) !== undefined ||
        stringContent(part.content) !== undefined
      );
    case "reasoning-delta":
      return (
        stringContent(part.delta) !== undefined ||
        stringContent(part.text) !== undefined ||
        stringContent(part.content) !== undefined
      );
    case "tool-call":
    case "object":
    case "file":
      return true;
    case "tool-input-delta":
    case "tool-call-delta":
      return (
        stringContent(part.argsTextDelta) !== undefined ||
        stringContent(part.inputTextDelta) !== undefined ||
        stringContent(part.delta) !== undefined ||
        stringContent(part.text) !== undefined ||
        stringContent(part.content) !== undefined
      );
    case "raw":
      return rawValueHasAISDKContent(part.rawValue);
    default:
      return false;
  }
}

function isAISDKContentAsyncIterableChunk(chunk: unknown): boolean {
  if (isAISDKContentStreamChunk(chunk)) {
    return true;
  }

  const part = extractAISDKStreamPart(chunk);
  return isObject(part) && typeof part.type !== "string";
}

export function patchAISDKStreamingResult(args: {
  defaultDenyOutputPaths: string[];
  endEvent: { denyOutputPaths?: string[]; [key: string]: unknown };
  forceTopLevelMetrics?: boolean;
  onComplete?: (result: {
    metrics: Record<string, number>;
    output: unknown;
  }) => void;
  onCancel?: () => void;
  onError?: (error: Error) => void;
  result: AISDKResult;
  resolvePromiseUsage?: boolean;
  span: Pick<Span, "end" | "log">;
  startTime: number;
  transformOutput?: (output: unknown) => unknown;
}): boolean {
  const {
    defaultDenyOutputPaths,
    endEvent,
    forceTopLevelMetrics,
    onComplete,
    onCancel,
    onError,
    result,
    resolvePromiseUsage,
    span,
    startTime,
    transformOutput,
  } = args;

  if (!result || typeof result !== "object") {
    return false;
  }

  const resultRecord = result as Record<string, unknown>;
  const captureAttachments = _internalCaptureAttachmentsEnabled(span);
  attachKnownResultPromiseHandlers(resultRecord);
  let finalized = false;
  const finalize = (
    outcome?:
      | { error: Error }
      | { metrics: Record<string, number>; output: unknown },
  ) => {
    if (finalized) {
      return;
    }
    finalized = true;
    try {
      finalizeAISDKChildTracing(endEvent);
    } catch (error) {
      debugLogger.error("Error finalizing AI SDK child tracing:", error);
    }
    try {
      span.end();
    } catch (error) {
      debugLogger.error("Error ending AI SDK streaming span:", error);
    }
    if (outcome && "error" in outcome) {
      try {
        onError?.(outcome.error);
      } catch (error) {
        debugLogger.error("Error in AI SDK streaming error hook:", error);
      }
    } else if (outcome) {
      try {
        onComplete?.(outcome);
      } catch (error) {
        debugLogger.error("Error in AI SDK streaming completion hook:", error);
      }
    } else {
      try {
        onCancel?.();
      } catch (error) {
        debugLogger.error(
          "Error in AI SDK streaming cancellation hook:",
          error,
        );
      }
    }
  };
  let outputLogged = false;
  const logStreamingOutput = async (firstChunkTime?: number) => {
    if (outputLogged) {
      return;
    }
    outputLogged = true;

    try {
      const metrics = forceTopLevelMetrics
        ? await extractResolvedAISDKTokenMetrics(result)
        : extractTopLevelAISDKMetrics(result, endEvent);
      if (resolvePromiseUsage && !forceTopLevelMetrics) {
        try {
          const resultRecord = result as Record<string, unknown>;
          const pendingUsage = resultRecord.totalUsage ?? resultRecord.usage;
          if (isPromiseLike(pendingUsage)) {
            const usage = await Promise.resolve(pendingUsage);
            if (isObject(usage)) {
              Object.assign(
                metrics,
                extractTokenMetrics({ usage: usage as AISDKUsage }),
              );
            }
          }
        } catch {
          // Keep any eagerly available metrics if a usage getter rejects.
        }
      }
      if (
        metrics.time_to_first_token === undefined &&
        firstChunkTime !== undefined
      ) {
        metrics.time_to_first_token = firstChunkTime - startTime;
      }

      const processedOutput = applyAISDKToolModelOutputs(
        await processAISDKStreamingOutput(
          result,
          resolveDenyOutputPaths(endEvent, defaultDenyOutputPaths),
          captureAttachments,
        ),
        aiSDKModelOutputToolNamesFromEvent(endEvent),
      );
      const output = transformOutput
        ? transformOutput(processedOutput)
        : processedOutput;
      const metadata = buildResolvedMetadataPayload(result).metadata;

      try {
        span.log({
          output,
          ...(metadata ? { metadata } : {}),
          metrics,
        });
      } catch (error) {
        debugLogger.error("Error logging AI SDK streaming output:", error);
      }
      finalize({ metrics, output });
    } catch (error) {
      const loggedError = toLoggedError(error);
      try {
        span.log({ error: loggedError });
      } catch (loggingError) {
        debugLogger.error(
          "Error logging AI SDK streaming failure:",
          loggingError,
        );
      }
      finalize({
        error: error instanceof Error ? error : new Error(String(loggedError)),
      });
    }
  };
  const createAsyncIterableHooks = () => {
    let firstChunkTime: number | undefined;

    return {
      onChunk: (chunk: unknown) => {
        if (
          firstChunkTime === undefined &&
          isAISDKContentAsyncIterableChunk(chunk)
        ) {
          firstChunkTime = getCurrentUnixTimestamp();
        }
      },
      onComplete: async () => {
        await logStreamingOutput(firstChunkTime);
      },
      onError: (error: Error) => {
        if (!outputLogged) {
          outputLogged = true;
          try {
            span.log({ error });
          } catch (loggingError) {
            debugLogger.error(
              "Error logging AI SDK stream failure:",
              loggingError,
            );
          }
        }
        finalize({ error });
      },
      onCancel: finalize,
    };
  };
  const patchAsyncIterable = (stream: AsyncIterable<unknown>) =>
    isReadableStreamLike(stream)
      ? createPatchedReadableStream(stream, createAsyncIterableHooks())
      : createPatchedAsyncIterable(stream, createAsyncIterableHooks());
  const patchAsyncIterableField = (field: string): boolean => {
    let descriptorOwner: object | null = resultRecord;
    let descriptor: PropertyDescriptor | undefined;
    while (descriptorOwner) {
      descriptor = Object.getOwnPropertyDescriptor(descriptorOwner, field);
      if (descriptor) {
        break;
      }
      descriptorOwner = Object.getPrototypeOf(descriptorOwner);
    }

    if (
      !descriptor ||
      (descriptorOwner === resultRecord && !descriptor.configurable)
    ) {
      return false;
    }

    if ("value" in descriptor) {
      if (!isAsyncIterable(descriptor.value)) {
        return false;
      }

      try {
        Object.defineProperty(resultRecord, field, {
          configurable:
            descriptorOwner === resultRecord ? descriptor.configurable : true,
          enumerable: descriptor.enumerable,
          value: patchAsyncIterable(descriptor.value),
          writable: descriptor.writable,
        });
        return true;
      } catch {
        return false;
      }
    }

    if (typeof descriptor.get !== "function") {
      return false;
    }

    const originalGet = descriptor.get;
    const originalSet = descriptor.set;
    try {
      Object.defineProperty(resultRecord, field, {
        configurable:
          descriptorOwner === resultRecord ? descriptor.configurable : true,
        enumerable: descriptor.enumerable,
        get() {
          const stream = originalGet.call(this);
          return isAsyncIterable(stream) ? patchAsyncIterable(stream) : stream;
        },
        ...(originalSet
          ? {
              set(value: unknown) {
                originalSet.call(this, value);
              },
            }
          : {}),
      });
      return true;
    } catch {
      return false;
    }
  };
  let patched = false;

  if (isReadableStreamLike(resultRecord.baseStream)) {
    let firstChunkTime: number | undefined;

    const transformedBaseStream = resultRecord.baseStream.pipeThrough(
      new TransformStream({
        transform(chunk, controller) {
          if (
            firstChunkTime === undefined &&
            isAISDKContentStreamChunk(chunk)
          ) {
            firstChunkTime = getCurrentUnixTimestamp();
          }
          controller.enqueue(chunk);
        },
        async flush() {
          await logStreamingOutput(firstChunkTime);
        },
      }),
    );
    const reader = transformedBaseStream.getReader();
    const wrappedBaseStream = new ReadableStream({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }

          controller.enqueue(value);
        } catch (error) {
          const loggedError = toLoggedError(error);
          try {
            span.log({ error: loggedError });
          } catch (loggingError) {
            debugLogger.error(
              "Error logging AI SDK base stream failure:",
              loggingError,
            );
          }
          finalize({
            error:
              error instanceof Error ? error : new Error(String(loggedError)),
          });
          controller.error(error);
        }
      },
      async cancel(reason) {
        try {
          finalize();
        } finally {
          await reader.cancel(reason);
        }
      },
    });

    Object.defineProperty(resultRecord, "baseStream", {
      configurable: true,
      enumerable: true,
      value: wrappedBaseStream,
      writable: true,
    });

    patched = true;
  }

  for (const field of [
    "partialObjectStream",
    "textStream",
    "fullStream",
    "stream",
  ]) {
    patched = patchAsyncIterableField(field) || patched;
  }

  return patched;
}

function attachKnownResultPromiseHandlers(
  result: Record<string, unknown>,
): void {
  const promiseLikeFields = [
    "content",
    "text",
    "object",
    "value",
    "values",
    "finishReason",
    "embedding",
    "embeddings",
    "usage",
    "totalUsage",
    "responses",
    "steps",
  ];

  for (const field of promiseLikeFields) {
    try {
      if (!(field in result)) {
        continue;
      }
      const value = result[field];
      if (isPromiseLike(value)) {
        void Promise.resolve(value).catch(() => {});
      }
    } catch {
      // Ignore getter failures while attaching safeguards.
    }
  }
}

type ReadableStreamLike = {
  cancel?: (reason?: unknown) => Promise<void>;
  getReader(): ReadableStreamDefaultReader<unknown>;
  pipeThrough<T>(transform: TransformStream<unknown, T>): ReadableStream<T>;
};

function isReadableStreamLike(value: unknown): value is ReadableStreamLike {
  return (
    value != null &&
    typeof value === "object" &&
    typeof (value as { getReader?: unknown }).getReader === "function" &&
    typeof (value as { pipeThrough?: unknown }).pipeThrough === "function"
  );
}

function createPatchedReadableStream(
  stream: ReadableStreamLike,
  hooks: {
    onCancel?: () => void | Promise<void>;
    onChunk: (chunk: unknown) => void;
    onComplete: () => Promise<void>;
    onError: (error: Error) => void;
  },
): ReadableStream<unknown> {
  let reader: ReadableStreamDefaultReader<unknown> | undefined;
  let completed = false;

  return new ReadableStream({
    async pull(controller) {
      reader ??= stream.getReader();

      try {
        const { done, value } = await reader.read();
        if (done) {
          completed = true;
          await hooks.onComplete();
          controller.close();
          return;
        }

        hooks.onChunk(value);
        controller.enqueue(value);
      } catch (error) {
        completed = true;
        hooks.onError(
          error instanceof Error ? error : new Error(String(error)),
        );
        controller.error(error);
      }
    },
    async cancel(reason) {
      if (!completed) {
        completed = true;
        try {
          await hooks.onCancel?.();
        } catch {
          // Ignore cleanup errors so stream cancellation keeps its behavior.
        }
      }

      if (reader) {
        await reader.cancel(reason);
      } else if (stream.cancel) {
        await stream.cancel(reason);
      }
    },
  });
}

function createPatchedAsyncIterable(
  stream: AsyncIterable<unknown>,
  hooks: {
    onCancel?: () => void | Promise<void>;
    onChunk: (chunk: unknown) => void;
    onComplete: () => Promise<void>;
    onError: (error: Error) => void;
  },
): AsyncIterable<unknown> {
  return {
    async *[Symbol.asyncIterator]() {
      let completed = false;
      try {
        for await (const chunk of stream) {
          hooks.onChunk(chunk);
          yield chunk;
        }
        completed = true;
        await hooks.onComplete();
      } catch (error) {
        completed = true;
        hooks.onError(
          error instanceof Error ? error : new Error(String(error)),
        );
        throw error;
      } finally {
        if (!completed) {
          try {
            await hooks.onCancel?.();
          } catch {
            // Ignore cleanup errors so stream cancellation keeps its behavior.
          }
        }
      }
    },
  };
}

async function processAISDKStreamingOutput(
  result: AISDKResult,
  denyOutputPaths: string[],
  captureAttachments: boolean,
): Promise<Record<string, unknown> | AISDKResult> {
  const output = processAISDKOutput(
    result,
    denyOutputPaths,
    captureAttachments,
  );

  if (!output || typeof output !== "object") {
    return output;
  }

  const outputRecord = output as Record<string, unknown>;
  const isObjectStreamingResult =
    result != null &&
    typeof result === "object" &&
    "partialObjectStream" in result;

  try {
    // Object-stream results can expose a text getter that rejects when no text
    // output exists. Skip probing text for those streams.
    if (!isObjectStreamingResult && "text" in result) {
      const resolvedText = await Promise.resolve(result.text);
      if (typeof resolvedText === "string") {
        outputRecord.text = resolvedText;
      }
    }
  } catch {
    // Ignore getter failures
  }

  try {
    if ("object" in result) {
      const resolvedObject = await Promise.resolve(result.object);
      if (resolvedObject !== undefined) {
        outputRecord.object = resolvedObject;
      }
    }
  } catch {
    // Ignore getter/promise failures
  }

  try {
    if ("finishReason" in result) {
      const resolvedFinishReason = await Promise.resolve(result.finishReason);
      if (resolvedFinishReason !== undefined) {
        outputRecord.finishReason = resolvedFinishReason;
      }
    }
  } catch {
    // Ignore getter/promise failures
  }

  return outputRecord;
}

function buildAISDKChildMetadata(
  model: AISDKModel | undefined,
): Record<string, unknown> {
  const { model: modelId, provider } = serializeModelWithProvider(model);

  return {
    ...(modelId ? { model: modelId } : {}),
    ...(provider ? { provider } : {}),
    braintrust: {
      integration_name: "ai-sdk",
      sdk_language: "typescript",
    },
  };
}

function buildResolvedMetadataPayload(
  result: AISDKResult,
  requestedModel?: string,
  streamGateway?: VercelGatewayMetadata,
): {
  metadata?: Record<string, unknown>;
} {
  const providerMetadata =
    safeSerializableFieldRead(result, "providerMetadata") ??
    safeSerializableFieldRead(result, "experimental_providerMetadata");
  const metadata: Record<string, unknown> = aiSDKServiceTierMetadata(
    providerMetadata,
    "served",
  );
  const routed = vercelAutoRoutingMetadata(
    streamGateway ??
      (isObject(providerMetadata) && isObject(providerMetadata.gateway)
        ? providerMetadata.gateway
        : undefined),
    requestedModel,
  );

  // Older providers keep the served tier only in the raw response body.
  if (!metadata.served_service_tier) {
    const response = safeSerializableFieldRead(result, "response");
    const body = isObject(response) ? response.body : undefined;
    if (isObject(body)) {
      Object.assign(
        metadata,
        serviceTierMetadata({
          served:
            body.service_tier ??
            (isObject(body.usage) ? body.usage.service_tier : undefined) ??
            (isObject(body.usageMetadata)
              ? body.usageMetadata.serviceTier
              : undefined) ??
            (isObject(body.serviceTier) ? body.serviceTier.type : undefined),
        }),
      );
    }
  }

  if (routed) {
    Object.assign(metadata, routed);
  } else {
    const gatewayInfo = extractGatewayRoutingInfo(result);
    if (gatewayInfo?.provider) metadata.provider = gatewayInfo.provider;
    if (gatewayInfo?.model) metadata.model = gatewayInfo.model;
  }

  let finishReason: unknown;
  try {
    finishReason = result.finishReason;
  } catch {
    finishReason = undefined;
  }

  if (isPromiseLike(finishReason)) {
    void Promise.resolve(finishReason).catch(() => {});
  } else if (finishReason !== undefined) {
    metadata.finish_reason = finishReason;
  }

  return Object.keys(metadata).length > 0 ? { metadata } : {};
}

function mergeMetadataPayload(
  metadataPayload: { metadata?: Record<string, unknown> },
  extraMetadata?: Record<string, unknown>,
): { metadata?: Record<string, unknown> } {
  if (!extraMetadata || Object.keys(extraMetadata).length === 0) {
    return metadataPayload;
  }

  return {
    metadata: {
      ...(metadataPayload.metadata ?? {}),
      ...extraMetadata,
    },
  };
}

function buildMissingUsageMetadata(
  output: unknown,
  metrics: Record<string, number>,
  reason: string,
): Record<string, unknown> | undefined {
  if (!hasLoggedOutput(output) || hasTokenUsageMetrics(metrics)) {
    return undefined;
  }

  return { usage_unavailable_reason: reason };
}

function hasLoggedOutput(output: unknown): boolean {
  if (output === null || output === undefined) {
    return false;
  }

  if (Array.isArray(output)) {
    return output.length > 0;
  }

  if (typeof output === "object") {
    return Object.keys(output as Record<string, unknown>).length > 0;
  }

  return true;
}

function hasTokenUsageMetrics(metrics: Record<string, number>): boolean {
  return Object.keys(metrics).some(
    (key) => key !== "estimated_cost" && key !== "time_to_first_token",
  );
}

function resolveAISDKModel(
  model: AISDKModel | undefined,
  aiSDK?: AISDK,
): AISDKModel | undefined {
  if (typeof model !== "string") {
    return model;
  }

  const provider =
    (
      globalThis as typeof globalThis & {
        AI_SDK_DEFAULT_PROVIDER?: {
          languageModel?: (modelId: string) => AISDKLanguageModel;
        };
      }
    ).AI_SDK_DEFAULT_PROVIDER ??
    aiSDK?.gateway ??
    null;

  if (provider && typeof provider.languageModel === "function") {
    return provider.languageModel(model);
  }

  return model;
}

function extractTextDelta(chunk: AISDKModelStreamChunk): string {
  if (typeof chunk.textDelta === "string") return chunk.textDelta;
  if (typeof chunk.delta === "string") return chunk.delta;
  if (typeof chunk.text === "string") return chunk.text;
  if (typeof chunk.content === "string") return chunk.content;
  return "";
}

/**
 * Process AI SDK output, omitting specified paths.
 */
export function processAISDKOutput(
  output: AISDKResult,
  denyOutputPaths: string[],
  captureAttachments = _internalCaptureAttachmentsEnabled(),
  requestedModel?: unknown,
): Record<string, unknown> | AISDKResult {
  if (!output) return output;

  const merged = extractSerializableOutputFields(output);
  // Only provider content containers contain media. Structured outputs, tool
  // arguments, and metadata can use the same field names for ordinary JSON.
  const processMediaContainers = (
    container: Record<string, unknown>,
  ): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(container).map(([key, value]) => {
        if (
          ["content", "messages", "responseMessages", "toolResults"].includes(
            key,
          ) &&
          Array.isArray(value)
        ) {
          return [key, processInputAttachments(value, captureAttachments)];
        }
        // The router can include client session IDs, provider errors and a
        // full ranked lineup. Its useful fields are recorded on the LLM span.
        if (
          (key === "providerMetadata" ||
            key === "experimental_providerMetadata") &&
          isObject(value) &&
          isObject(value.gateway) &&
          isVercelAutoRouted(
            value.gateway,
            (isObject(container.model)
              ? container.model.modelId
              : container.model) ?? requestedModel,
          )
        ) {
          const { gateway: _gateway, ...rest } = value;
          if (isObject(rest.vertex)) {
            const { continuationToken: _token, ...vertex } = rest.vertex;
            rest.vertex = vertex;
          }
          return [key, rest];
        }
        if (key === "steps" && Array.isArray(value)) {
          return [
            key,
            value.map((step) =>
              isObject(step) ? processMediaContainers(step) : step,
            ),
          ];
        }
        if (key === "response" && isObject(value)) {
          return [key, processMediaContainers(value)];
        }
        return [key, value];
      }),
    );
  const deleteOutputPaths = denyOutputPaths.filter((path) =>
    path.toLowerCase().endsWith("headers"),
  );
  const sanitized = omit(
    processMediaContainers(merged),
    denyOutputPaths,
    deleteOutputPaths,
  );

  // Transport payloads can contain nested provider request/response headers; keep
  // user/model/tool payload fields named "headers" outside these roots intact.
  for (const path of TRANSPORT_PAYLOAD_ROOT_PATHS) {
    const stack: Array<{
      obj: Record<string, unknown> | unknown[] | undefined;
      keys: (string | number)[];
    }> = [{ obj: sanitized, keys: parsePath(path) }];

    while (stack.length > 0) {
      const entry = stack.pop();
      if (!entry || entry.keys.length === 0) {
        continue;
      }

      const firstKey = entry.keys[0];
      const remainingKeys = entry.keys.slice(1);

      if (firstKey === "[]") {
        if (Array.isArray(entry.obj)) {
          for (const item of entry.obj) {
            stack.push({
              obj: item as Record<string, unknown> | unknown[] | undefined,
              keys: remainingKeys,
            });
          }
        }
        continue;
      }

      if (
        !entry.obj ||
        typeof entry.obj !== "object" ||
        !(firstKey in entry.obj)
      ) {
        continue;
      }

      const record = entry.obj as Record<string | number, unknown>;
      if (remainingKeys.length === 0) {
        record[firstKey] = sanitizeAISDKMetadataValue(record[firstKey]);
        continue;
      }

      stack.push({
        obj: record[firstKey] as
          | Record<string, unknown>
          | unknown[]
          | undefined,
        keys: remainingKeys,
      });
    }
  }

  return normalizeAISDKLoggedOutput(sanitized);
}

export function processAISDKGenerateImageOutput(
  output: AISDKResult,
  denyOutputPaths: string[],
  captureAttachments = _internalCaptureAttachmentsEnabled(),
): Record<string, unknown> | AISDKResult {
  if (!output || typeof output !== "object") {
    return output;
  }

  const summarized: Record<string, unknown> = {};
  for (const field of [
    "usage",
    "warnings",
    "providerMetadata",
    "experimental_providerMetadata",
    "responses",
  ] as const) {
    const value = safeSerializableFieldRead(output, field);
    if (value !== undefined && isSerializableOutputValue(value)) {
      summarized[field] = value;
    }
  }

  const images = safeSerializableFieldRead(output, "images");
  const image = safeSerializableFieldRead(output, "image");
  const generatedFiles =
    Array.isArray(images) && images.length > 0
      ? images
      : image !== undefined
        ? [image]
        : [];

  const loggedOutput = normalizeAISDKLoggedOutput(
    omit(summarized, denyOutputPaths),
  ) as Record<string, unknown>;
  if (generatedFiles.length > 0) {
    const images = generatedFiles
      .map((file, index) =>
        convertAISDKGeneratedFileToAttachment(file, index, captureAttachments),
      )
      .filter((image) => image !== undefined);
    if (images.length) {
      // `omit` deep-copies, so only copy the images when a deny path targets
      // them. Otherwise unconverted provider files keep their identity.
      loggedOutput.images = denyOutputPaths.some(
        (path) => parsePath(path)[0] === "images",
      )
        ? omit({ images }, denyOutputPaths).images
        : images;
    }
  }

  return loggedOutput;
}

function convertAISDKGeneratedFileToAttachment(
  file: unknown,
  index: number,
  captureAttachments: boolean,
): unknown {
  if (!file || typeof file !== "object") {
    return file;
  }

  if (!captureAttachments) return undefined;

  const generatedFile = file as AISDKGeneratedFile & Record<string, unknown>;
  const generatedMediaType = safeSerializableFieldRead(
    generatedFile,
    "mediaType",
  );
  const mediaType =
    typeof generatedMediaType === "string"
      ? generatedMediaType
      : "application/octet-stream";
  const data =
    safeSerializableFieldRead(generatedFile, "base64") ??
    safeSerializableFieldRead(generatedFile, "uint8Array");
  const blob = convertDataToBlob(data, mediaType);

  if (blob) {
    return new Attachment({
      data: blob,
      filename: `generated_image_${index}.${getExtensionFromMediaType(mediaType)}`,
      contentType: mediaType,
    });
  }

  return file;
}

export function processAISDKEmbeddingOutput(
  output: AISDKEmbeddingResult,
  denyOutputPaths: string[],
): Record<string, unknown> | AISDKEmbeddingResult {
  if (!output || typeof output !== "object") {
    return output;
  }

  const summarized: Record<string, unknown> = {};
  const whitelistedFields = [
    "usage",
    "totalUsage",
    "warnings",
    "providerMetadata",
    "experimental_providerMetadata",
  ] as const;

  for (const field of whitelistedFields) {
    const value = safeSerializableFieldRead(output, field);
    if (value !== undefined && isSerializableOutputValue(value)) {
      summarized[field] = value;
    }
  }

  const embedding = safeSerializableFieldRead(output, "embedding");
  if (Array.isArray(embedding)) {
    summarized.embedding_length = embedding.length;
  }

  const embeddings = safeSerializableFieldRead(output, "embeddings");
  if (Array.isArray(embeddings)) {
    summarized.embedding_count = embeddings.length;

    const firstEmbedding = embeddings.find((item) => Array.isArray(item));
    if (Array.isArray(firstEmbedding)) {
      summarized.embedding_length = firstEmbedding.length;
    }
  }

  return normalizeAISDKLoggedOutput(omit(summarized, denyOutputPaths));
}

export function processAISDKRerankOutput(
  output: AISDKRerankResult,
  _denyOutputPaths: string[],
): unknown {
  if (!output || typeof output !== "object") {
    return output;
  }

  const ranking = safeSerializableFieldRead(output, "ranking");
  if (Array.isArray(ranking)) {
    return ranking.slice(0, 100).map((item) => {
      const entry =
        item && typeof item === "object"
          ? (item as Record<string, unknown>)
          : undefined;
      return {
        index:
          typeof entry?.originalIndex === "number"
            ? entry.originalIndex
            : undefined,
        relevance_score:
          typeof entry?.score === "number" ? entry.score : undefined,
      };
    });
  }

  return undefined;
}

export { extractTokenMetrics };

function safeSerializableFieldRead(
  obj: Record<string, unknown> | AISDKResult,
  field: string,
): unknown {
  try {
    const value = obj?.[field as keyof typeof obj];
    if (isPromiseLike(value)) {
      void Promise.resolve(value).catch(() => {});
      return undefined;
    }
    return value;
  } catch {
    return undefined;
  }
}

/**
 * Aggregate AI SDK streaming chunks into a single response.
 */
function aggregateAISDKChunks(
  chunks: unknown[],
  _result?: AISDKResult | AsyncIterable<unknown>,
  endEvent?: { [key: string]: unknown },
): {
  output: Record<string, unknown>;
  metrics: Record<string, number>;
  metadata?: Record<string, unknown>;
} {
  // For AI SDK streams, the chunks are typically delta objects
  // We'll return the last chunk which usually contains the final state
  const lastChunk = chunks[chunks.length - 1] as AISDKResult | undefined;

  const output: Record<string, unknown> = {};
  let metrics: Record<string, number> = {};
  let metadata: Record<string, unknown> | undefined;

  // Extract usage from last chunk
  if (lastChunk) {
    metrics = hasModelChildTracing(endEvent)
      ? {}
      : extractTokenMetrics(lastChunk);
    metadata = buildResolvedMetadataPayload(lastChunk).metadata;

    // Extract common output fields
    const text = safeSerializableFieldRead(lastChunk, "text");
    if (text !== undefined) {
      output.text = text;
    }
    const objectValue = safeSerializableFieldRead(lastChunk, "object");
    if (objectValue !== undefined) {
      output.object = objectValue;
    }
    const finishReason = safeSerializableFieldRead(lastChunk, "finishReason");
    if (finishReason !== undefined) {
      output.finishReason = finishReason;
    }
    const toolCalls = safeSerializableFieldRead(lastChunk, "toolCalls");
    if (toolCalls !== undefined) {
      output.toolCalls = toolCalls;
    }
  }

  finalizeAISDKChildTracing(endEvent);

  return { output, metrics, metadata };
}

/**
 * Extract getter values from AI SDK result objects.
 */
function extractGetterValues(
  obj: AISDKResult,
): Partial<Record<string, unknown>> {
  const getterValues: Record<string, unknown> = {};

  const getterNames = [
    "content",
    "messages",
    "text",
    "output",
    "object",
    "value",
    "values",
    "embedding",
    "embeddings",
    "finishReason",
    "usage",
    "totalUsage",
    "toolCalls",
    "toolResults",
    "warnings",
    "responses",
    "experimental_providerMetadata",
    "providerMetadata",
    "rawResponse",
    "response",
  ];

  for (const name of getterNames) {
    try {
      if (!obj || !(name in obj)) {
        continue;
      }

      const value = obj[name];
      if (isPromiseLike(value)) {
        // Some AI SDK getters return promises that may reject when no output
        // was generated. Consume rejections for values we are not logging.
        void Promise.resolve(value).catch(() => {});
        continue;
      }

      if (isSerializableOutputValue(value)) {
        getterValues[name] = value;
      }
    } catch {
      // Ignore errors accessing getters
    }
  }

  return getterValues;
}

function extractSerializableOutputFields(
  output: AISDKResult,
): Record<string, unknown> {
  const serialized: Record<string, unknown> = {};
  const directFieldNames = [
    "messages",
    "steps",
    "output",
    "request",
    "responseMessages",
    "warnings",
    "rawResponse",
    "response",
    "providerMetadata",
    "experimental_providerMetadata",
  ] as const;

  for (const name of directFieldNames) {
    try {
      const value = output?.[name];
      if (isPromiseLike(value)) {
        void Promise.resolve(value).catch(() => {});
        continue;
      }
      if (isSerializableOutputValue(value)) {
        serialized[name] = value;
      }
    } catch {
      // Ignore errors accessing getters
    }
  }

  return {
    ...serialized,
    ...extractGetterValues(output),
  };
}

function isSerializableOutputValue(value: unknown): boolean {
  if (typeof value === "function") {
    return false;
  }

  if (isPromiseLike(value)) {
    return false;
  }

  if (
    value &&
    typeof value === "object" &&
    typeof (value as { getReader?: unknown }).getReader === "function"
  ) {
    return false;
  }

  if (
    value &&
    typeof value === "object" &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[
      Symbol.asyncIterator
    ] === "function"
  ) {
    return false;
  }

  return true;
}

/**
 * Extracts model ID and provider from a model object or string.
 */
export function serializeModelWithProvider(model: AISDKModel | undefined): {
  model: string | undefined;
  provider?: string;
} {
  const modelId = typeof model === "string" ? model : model?.modelId;
  const explicitProvider =
    typeof model === "object" ? model?.provider : undefined;

  if (!modelId) {
    return { model: modelId, provider: explicitProvider };
  }

  // Parse gateway-style model strings like "openai/gpt-4"
  const parsed = parseGatewayModelString(modelId);
  return {
    model: parsed.model,
    provider:
      explicitProvider === "gateway"
        ? parsed.provider || explicitProvider
        : explicitProvider || parsed.provider,
  };
}

/**
 * Parse gateway model string like "openai/gpt-4" into provider and model.
 */
function parseGatewayModelString(modelString: string): {
  model: string;
  provider?: string;
} {
  if (!modelString || typeof modelString !== "string") {
    return { model: modelString };
  }
  const slashIndex = modelString.indexOf("/");
  if (slashIndex > 0 && slashIndex < modelString.length - 1) {
    return {
      provider: modelString.substring(0, slashIndex),
      model: modelString.substring(slashIndex + 1),
    };
  }
  return { model: modelString };
}

function extractGatewayRoutingInfo(result: AISDKResult): {
  model?: string;
  provider?: string;
} | null {
  const steps = safeSerializableFieldRead(result, "steps");
  if (Array.isArray(steps) && steps.length > 0) {
    const routing = (steps[0] as { providerMetadata?: any })?.providerMetadata
      ?.gateway?.routing;
    if (routing) {
      return {
        provider: routing.resolvedProvider || routing.finalProvider,
        model: routing.resolvedProviderApiModelId,
      };
    }
  }

  const providerMetadata = safeSerializableFieldRead(
    result,
    "providerMetadata",
  );
  const routing = (providerMetadata as { gateway?: any } | undefined)?.gateway
    ?.routing;
  if (routing) {
    return {
      provider: routing.resolvedProvider || routing.finalProvider,
      model: routing.resolvedProviderApiModelId,
    };
  }

  return null;
}

/**
 * Parse a JSON path string into an array of keys.
 */
function parsePath(path: string): (string | number)[] {
  const keys: (string | number)[] = [];
  let current = "";

  for (let i = 0; i < path.length; i++) {
    const char = path[i];

    if (char === ".") {
      if (current) {
        keys.push(current);
        current = "";
      }
    } else if (char === "[") {
      if (current) {
        keys.push(current);
        current = "";
      }
      let bracketContent = "";
      i++;
      while (i < path.length && path[i] !== "]") {
        bracketContent += path[i];
        i++;
      }
      if (bracketContent === "") {
        keys.push("[]");
      } else {
        const index = parseInt(bracketContent, 10);
        keys.push(isNaN(index) ? bracketContent : index);
      }
    } else {
      current += char;
    }
  }

  if (current) {
    keys.push(current);
  }

  return keys;
}

/**
 * Omit a value at a specific path in an object.
 */
function omitAtPath(
  obj: Record<string, unknown> | unknown[] | undefined,
  keys: (string | number)[],
  deleteLeaf = false,
): void {
  if (keys.length === 0) return;

  const firstKey = keys[0];
  const remainingKeys = keys.slice(1);

  if (firstKey === "[]") {
    if (Array.isArray(obj)) {
      obj.forEach((item) => {
        if (remainingKeys.length > 0) {
          omitAtPath(
            item as Record<string, unknown> | unknown[] | undefined,
            remainingKeys,
            deleteLeaf,
          );
        }
      });
    }
  } else if (remainingKeys.length === 0) {
    if (obj && typeof obj === "object" && firstKey in obj) {
      if (deleteLeaf) {
        delete (obj as Record<string | number, unknown>)[firstKey];
      } else {
        (obj as Record<string | number, unknown>)[firstKey] = "<omitted>";
      }
    }
  } else {
    if (obj && typeof obj === "object" && firstKey in obj) {
      omitAtPath(
        (obj as Record<string | number, unknown>)[firstKey] as
          | Record<string, unknown>
          | unknown[]
          | undefined,
        remainingKeys,
        deleteLeaf,
      );
    }
  }
}

/**
 * Omit specified paths from an object.
 */
export function omit<T extends Record<string, unknown> | unknown[]>(
  obj: T,
  paths: string[],
  deletePaths: string[] = [],
): T {
  const result = deepCopyEvent({ output: obj }).output;
  const deletePathSet = new Set(deletePaths);

  for (const path of paths) {
    const keys = parsePath(path);
    omitAtPath(result, keys, deletePathSet.has(path));
  }

  return result;
}

let aiSDKInstrumentationConsumer: AISDKInstrumentationConsumer | undefined;

export function registerAISDKInstrumentation(
  config: AISDKInstrumentationConfig = {},
): void {
  aiSDKInstrumentationConsumer ??= new AISDKInstrumentationConsumer(config);
  aiSDKInstrumentationConsumer.register();
}
