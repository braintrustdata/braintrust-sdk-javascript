import type {
  AISDKSteer,
  AISDKLowMemoryResult,
  AISDKRealtimeSession,
  AISDKVideoParams,
  AISDKVideoStatus,
  AISDKStreamAudioResult,
  AISDKStreamAudioParams,
} from "../../vendor-sdk-types/ai-sdk-common";
import type { AISDKRunCodeModeInput } from "../../vendor-sdk-types/ai-sdk-code-mode";
import { channel, defineInterceptor } from "../core/interceptor-definitions";

import type {
  AISDK,
  AISDKCallParams,
  AISDKEmbedParams,
  AISDKEmbeddingResult,
  AISDKExtractParams,
  AISDKExtractionResult,
  AISDKEvaluateParams,
  AISDKEvaluationResult,
  AISDKGenerateImageParams,
  AISDKGenerateSpeechParams,
  AISDKSpeechResult,
  AISDKTranscribeParams,
  AISDKTranscriptionResult,
  AISDKHarnessAgentCallParams,
  AISDKHarnessAgentCreateSessionParams,
  AISDKHarnessAgentSession,
  AISDKLanguageModel,
  AISDKModelStreamChunk,
  AISDKRerankParams,
  AISDKRerankResult,
  AISDKResult,
} from "../../vendor-sdk-types/ai-sdk";
import type {
  AISDKV7CreateTelemetryDispatcherArgs,
  AISDKV7TelemetryDispatcher,
} from "../../vendor-sdk-types/ai-sdk-v7-telemetry";
import type { ChannelSpanInfo } from "../core/types";

type AISDKStreamResult = AISDKResult | AsyncIterable<unknown>;
export type AISDKChannelContext = {
  aiSDK?: AISDK;
  denyOutputPaths?: string[];
  self?: unknown;
  span_info?: ChannelSpanInfo;
};

type AISDKModelChannelContext = {
  denyOutputPaths?: string[];
  model: AISDKLanguageModel;
};

export const BRAINTRUST_WRAPPED_AI_SDK_MODEL = Symbol.for(
  "braintrust.ai-sdk.wrapped-model",
);

export const aiSDKChannels = defineInterceptor("ai", {
  streamTextLowMemory: channel<
    [AISDKCallParams],
    AISDKLowMemoryResult,
    AISDKChannelContext
  >({ channelName: "streamTextLowMemory" }),
  steer: channel<
    Parameters<AISDKSteer>,
    ReturnType<AISDKSteer>,
    AISDKChannelContext
  >({ channelName: "Steering.steer" }),
  queue: channel<
    Parameters<AISDKSteer>,
    ReturnType<AISDKSteer>,
    AISDKChannelContext
  >({ channelName: "Steering.queue" }),
  realtimeConnect: channel<
    Parameters<AISDKRealtimeSession["connect"]>,
    Promise<void>
  >({ channelName: "RealtimeSession.connect" }),
  realtimeDisconnect: channel<[], void>({
    channelName: "RealtimeSession.disconnect",
  }),
  modelGenerate: channel<
    [AISDKCallParams],
    PromiseLike<AISDKResult>,
    AISDKModelChannelContext
  >({
    channelName: "model.doGenerate",
  }),
  modelStream: channel<
    [AISDKCallParams],
    PromiseLike<
      AISDKResult & { stream: ReadableStream<AISDKModelStreamChunk> }
    >,
    AISDKModelChannelContext
  >({
    channelName: "model.doStream",
  }),
  extract: channel<
    [AISDKExtractParams],
    PromiseLike<AISDKExtractionResult>,
    AISDKChannelContext
  >({ channelName: "extract" }),
  evaluate: channel<
    [AISDKEvaluateParams],
    PromiseLike<AISDKEvaluationResult>,
    AISDKChannelContext
  >({
    channelName: "evaluate",
  }),
  generateText: channel<
    [AISDKCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "generateText",
  }),
  generateVideo: channel<
    [AISDKVideoParams],
    PromiseLike<{
      videos: { mediaType: string; uint8Array: Uint8Array }[];
      uploadedVideos?: number;
    }>,
    AISDKChannelContext
  >({ channelName: "generateVideo" }),
  startVideoTrace: channel<
    [AISDKVideoParams & { startTime?: number }],
    Promise<string | undefined>
  >({ channelName: "video.startTrace" }),
  completeVideoTrace: channel<
    [{ context: string; result: AISDKVideoStatus; endTime?: number }],
    Promise<void>
  >({ channelName: "video.completeTrace" }),
  streamSpeech: channel<
    [AISDKStreamAudioParams],
    AISDKStreamAudioResult,
    AISDKChannelContext
  >({ channelName: "streamSpeech" }),
  streamTranscription: channel<
    [AISDKStreamAudioParams],
    AISDKStreamAudioResult,
    AISDKChannelContext
  >({ channelName: "streamTranscription" }),
  streamSpeechTranslation: channel<
    [AISDKStreamAudioParams],
    AISDKStreamAudioResult,
    AISDKChannelContext
  >({ channelName: "streamSpeechTranslation" }),
  generateSpeech: channel<
    [AISDKGenerateSpeechParams],
    PromiseLike<AISDKSpeechResult>,
    AISDKChannelContext
  >({ channelName: "generateSpeech" }),
  transcribe: channel<
    [AISDKTranscribeParams],
    PromiseLike<AISDKTranscriptionResult>,
    AISDKChannelContext
  >({ channelName: "transcribe" }),
  generateImage: channel<
    [AISDKGenerateImageParams],
    PromiseLike<AISDKResult>,
    AISDKChannelContext
  >({
    channelName: "generateImage",
  }),
  streamText: channel<
    [AISDKCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "streamText",
  }),
  streamTextSync: channel<
    [AISDKCallParams],
    AISDKResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "streamText.sync",
  }),
  streamTextV7: channel<[AISDKCallParams], AISDKResult, AISDKChannelContext>({
    channelName: "streamText.v7",
  }),
  generateObject: channel<
    [AISDKCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "generateObject",
  }),
  streamObject: channel<
    [AISDKCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "streamObject",
  }),
  streamObjectSync: channel<
    [AISDKCallParams],
    AISDKResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "streamObject.sync",
  }),
  embed: channel<
    [AISDKEmbedParams],
    PromiseLike<AISDKEmbeddingResult>,
    AISDKChannelContext
  >({
    channelName: "embed",
  }),
  embedMany: channel<
    [AISDKEmbedParams],
    PromiseLike<AISDKEmbeddingResult>,
    AISDKChannelContext
  >({
    channelName: "embedMany",
  }),
  rerank: channel<
    [AISDKRerankParams],
    PromiseLike<AISDKRerankResult>,
    AISDKChannelContext
  >({
    channelName: "rerank",
  }),
  agentGenerate: channel<
    [AISDKCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "Agent.generate",
  }),
  agentStream: channel<
    [AISDKCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "Agent.stream",
  }),
  agentStreamSync: channel<
    [AISDKCallParams],
    AISDKResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "Agent.stream.sync",
  }),
  toolLoopAgentGenerate: channel<
    [AISDKCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "ToolLoopAgent.generate",
  }),
  toolLoopAgentStream: channel<
    [AISDKCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "ToolLoopAgent.stream",
  }),
  v7CreateTelemetryDispatcher: channel<
    [AISDKV7CreateTelemetryDispatcherArgs],
    AISDKV7TelemetryDispatcher
  >({
    channelName: "createTelemetryDispatcher",
  }),
});

export const harnessAgentChannels = defineInterceptor("@ai-sdk/harness", {
  steer: channel<
    [{ session: AISDKHarnessAgentSession; text: string }],
    Promise<void>,
    AISDKChannelContext
  >({ channelName: "HarnessAgent.steer" }),
  createSession: channel<
    [AISDKHarnessAgentCreateSessionParams?],
    PromiseLike<AISDKHarnessAgentSession>,
    AISDKChannelContext
  >({
    channelName: "HarnessAgent.createSession",
  }),
  generate: channel<
    [AISDKHarnessAgentCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "HarnessAgent.generate",
  }),
  stream: channel<
    [AISDKHarnessAgentCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "HarnessAgent.stream",
  }),
  continueGenerate: channel<
    [AISDKHarnessAgentCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "HarnessAgent.continueGenerate",
  }),
  continueStream: channel<
    [AISDKHarnessAgentCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({
    channelName: "HarnessAgent.continueStream",
  }),
});

export const codeModeChannels = defineInterceptor("@ai-sdk/code-mode", {
  run: channel<[AISDKRunCodeModeInput], Promise<unknown>>({
    channelName: "runCodeMode",
  }),
});

export const workflowAgentChannels = defineInterceptor("@ai-sdk/workflow", {
  generate: channel<
    [AISDKCallParams],
    PromiseLike<AISDKResult>,
    AISDKChannelContext,
    unknown
  >({ channelName: "WorkflowAgent.generate" }),
  stream: channel<
    [AISDKCallParams],
    PromiseLike<AISDKStreamResult> | AISDKStreamResult,
    AISDKChannelContext,
    unknown
  >({ channelName: "WorkflowAgent.stream" }),
});
