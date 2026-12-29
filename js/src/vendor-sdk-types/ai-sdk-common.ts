import type { AISDKVideoParams } from "./ai-sdk-video";

/**
 * Vendored AI SDK types used internally by the wrapper and auto-instrumentation.
 *
 * These are intentionally small and only model the surface Braintrust reads.
 */

interface AISDKTokenBucket {
  total?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  [key: string]: unknown;
}

type AISDKTokenCount = number | AISDKTokenBucket;

export interface AISDKUsage {
  inputTokens?: AISDKTokenCount;
  inputTokenDetails?: {
    noCacheTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    [key: string]: unknown;
  };
  outputTokens?: AISDKTokenCount;
  outputTokenDetails?: Record<string, unknown>;
  totalTokens?: number;
  tokens?: number;
  total_tokens?: number;
  promptTokens?: number;
  prompt_tokens?: number;
  completionTokens?: number;
  completion_tokens?: number;
  cachedInputTokens?: number;
  promptCachedTokens?: number;
  prompt_cached_tokens?: number;
  promptCacheCreationTokens?: number;
  prompt_cache_creation_tokens?: number;
  promptReasoningTokens?: number;
  prompt_reasoning_tokens?: number;
  completionCachedTokens?: number;
  completion_cached_tokens?: number;
  reasoningTokens?: number;
  completionReasoningTokens?: number;
  completion_reasoning_tokens?: number;
  reasoning_tokens?: number;
  thinkingTokens?: number;
  thinking_tokens?: number;
  completionAudioTokens?: number;
  completion_audio_tokens?: number;
}

interface AISDKGatewayRouting {
  resolvedProvider?: string;
  finalProvider?: string;
  resolvedProviderApiModelId?: string;
}

interface AISDKGatewayMetadata {
  routing?: AISDKGatewayRouting;
  cost?: number | string;
  marketCost?: number | string;
}

export interface AISDKProviderMetadata {
  gateway?: AISDKGatewayMetadata;
  [key: string]: unknown;
}

export interface AISDKStepResult {
  providerMetadata?: AISDKProviderMetadata;
  [key: string]: unknown;
}

export interface AISDKGeneratedFile {
  mediaType?: string;
  base64?: string;
  uint8Array?: Uint8Array;
  [key: string]: unknown;
}

export interface AISDKExtractionInput {
  state: unknown;
  fields: Record<string, unknown>;
  referenceDate?: string;
}

export interface AISDKExtractParams extends AISDKExtractionInput {
  model: string | { modelId: string; provider: string };
  telemetry?: AISDKEvaluateParams["telemetry"];
}

export interface AISDKExtractionResult extends AISDKResult {
  answers: Record<string, unknown>;
}

export interface AISDKEvaluateParams {
  telemetry?: {
    isEnabled?: boolean;
    recordInputs?: boolean;
    recordOutputs?: boolean;
  };
  model: string | { modelId: string; provider: string };
  state: unknown;
  questions: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AISDKEvaluationResult extends AISDKResult {
  answers: Record<string, unknown>;
  response?: Record<string, unknown> & { modelId?: string };
  providerMetadata?: AISDKProviderMetadata & {
    typesafe?: { confidence?: Record<string, number> };
  };
}

export type AISDKEvaluateFunction = (
  params: AISDKEvaluateParams,
) => Promise<AISDKEvaluationResult>;

export interface AISDKGenerateImageParams extends Omit<
  AISDKCallParams,
  "prompt"
> {
  prompt?: string | Record<string, unknown>;
  n?: number;
  size?: string;
  aspectRatio?: string;
  seed?: number;
  maxImagesPerCall?: number;
}

export interface AISDKLanguageModel {
  specificationVersion?: string;
  modelId?: string;
  provider?: string;
  supportsStructuredOutputs?: boolean;
  doGenerate?: (options: AISDKCallParams) => Promise<AISDKResult>;
  doStream?: (
    options: AISDKCallParams,
  ) => Promise<AISDKResult & { stream: ReadableStream<AISDKModelStreamChunk> }>;
  _braintrustWrapped?: boolean;
  [key: string]: unknown;
  [key: symbol]: unknown;
}

export type AISDKModel = string | AISDKLanguageModel;

export interface AISDKOutputResponseFormat {
  type?: unknown;
  schema?: unknown;
  [key: string]: unknown;
}

export interface AISDKSyncOutputObject {
  type?: string;
  responseFormat:
    | AISDKOutputResponseFormat
    | ((args: { model: AISDKLanguageModel }) => AISDKOutputResponseFormat);
  [key: string]: unknown;
}

export interface AISDKAsyncOutputObject {
  type?: string;
  responseFormat:
    | Promise<AISDKOutputResponseFormat>
    | ((args: {
        model: AISDKLanguageModel;
      }) => AISDKOutputResponseFormat | Promise<AISDKOutputResponseFormat>);
  [key: string]: unknown;
}

export type AISDKOutputObject = AISDKSyncOutputObject | AISDKAsyncOutputObject;

export interface AISDKMessage {
  content?: unknown;
  [key: string]: unknown;
}

export interface AISDKModelStreamChunk {
  type: string;
  textDelta?: string;
  delta?: string;
  text?: string;
  content?: string;
  object?: unknown;
  rawValue?: {
    delta?: { content?: string };
    choices?: Array<{ delta?: { content?: string } }>;
    text?: string;
    content?: string;
    [key: string]: unknown;
  };
  finishReason?: string;
  usage?: AISDKUsage;
  [key: string]: unknown;
}

export interface AISDKTool {
  name?: string;
  toolName?: string;
  id?: string;
  inputSchema?: unknown;
  parameters?: unknown;
  execute?: unknown;
  render?: unknown;
  [key: string]: unknown;
  [key: symbol]: unknown;
}

export type AISDKTools = AISDKTool[] | Record<string, AISDKTool>;

export interface AISDKEmbedParams {
  model?: AISDKModel;
  value?: unknown;
  values?: unknown[];
  [key: string]: unknown;
}

export interface AISDKRerankParams {
  model?: AISDKModel;
  documents?: unknown[];
  query?: string;
  topN?: number;
  maxRetries?: number;
  abortSignal?: AbortSignal;
  headers?: Record<string, string>;
  providerOptions?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AISDKCallParams {
  telemetry?: { isEnabled?: boolean; integrations?: unknown };
  experimental_telemetry?: { isEnabled?: boolean; integrations?: unknown };
  model?: AISDKModel;
  instructions?: unknown;
  prompt?: string | AISDKMessage[] | Record<string, unknown>;
  system?: unknown;
  messages?: AISDKMessage[];
  tools?: AISDKTools;
  schema?: unknown;
  output?: unknown;
  callOptionsSchema?: unknown;
  onChunk?: (chunk: AISDKModelStreamChunk) => unknown;
  onFinish?: (event: AISDKResult) => unknown;
  onError?: (error: unknown) => unknown;
  [key: string]: unknown;
}

type AISDKGeneratedFiles = AISDKGeneratedFile[] & Promise<AISDKGeneratedFile[]>;

export interface AISDKResult {
  usage?: AISDKUsage;
  totalUsage?: AISDKUsage;
  providerMetadata?: AISDKProviderMetadata;
  experimental_providerMetadata?: AISDKProviderMetadata;
  steps?: AISDKStepResult[];
  text?: string;
  object?: unknown;
  finishReason?: string;
  toolCalls?: unknown[];
  toolResults?: unknown[];
  warnings?: unknown[];
  rawResponse?: Record<string, unknown>;
  response?: Record<string, unknown>;
  request?: Record<string, unknown>;
  files?: AISDKGeneratedFiles;
  baseStream?: ReadableStream<unknown>;
  stream?: ReadableStream<AISDKModelStreamChunk>;
  [key: string]: unknown;
}

export interface AISDKEmbeddingResult extends AISDKResult {
  embedding?: number[];
  embeddings?: number[][];
  value?: unknown;
  values?: unknown[];
  responses?: unknown[];
}

export interface AISDKRerankEntry {
  originalIndex?: number;
  score?: number;
  document?: unknown;
  [key: string]: unknown;
}

export interface AISDKRerankResponse {
  id?: string;
  timestamp?: Date;
  modelId?: string;
  headers?: Record<string, string>;
  body?: unknown;
  [key: string]: unknown;
}

export interface AISDKRerankResult {
  originalDocuments?: unknown[];
  rerankedDocuments?: unknown[];
  ranking?: AISDKRerankEntry[];
  providerMetadata?: AISDKProviderMetadata;
  experimental_providerMetadata?: AISDKProviderMetadata;
  response?: AISDKRerankResponse;
  usage?: AISDKUsage;
  totalUsage?: AISDKUsage;
  warnings?: unknown[];
  [key: string]: unknown;
}

export type AISDKEmbedFunction = (
  params: AISDKEmbedParams,
) => Promise<AISDKEmbeddingResult>;

export type AISDKRerankFunction = (
  params: AISDKRerankParams,
) => Promise<AISDKRerankResult>;

export type AISDKGenerateFunction = (
  params: AISDKCallParams,
) => Promise<AISDKResult>;

export type AISDKGenerateImageFunction = (
  params: AISDKGenerateImageParams,
) => Promise<AISDKResult>;

export type AISDKStreamFunction = (params: AISDKCallParams) => AISDKResult;

export interface AISDKAgentInstance {
  settings?: AISDKCallParams;
  generate: AISDKGenerateFunction;
  stream: AISDKStreamFunction;
  constructor: {
    name: string;
  };
  [key: string]: unknown;
}

export interface AISDKHarnessAgentSession {
  detach?: (...args: unknown[]) => Promise<unknown>;
  sessionId?: string;
  stop?: (...args: unknown[]) => Promise<unknown>;
  suspendTurn?: (...args: unknown[]) => Promise<unknown>;
  [key: string]: unknown;
}

export interface AISDKHarnessAgentCreateSessionParams {
  continueFrom?: unknown;
  resumeFrom?: unknown;
  sessionId?: string;
  [key: string]: unknown;
}

export interface AISDKHarnessAgentCallParams extends AISDKCallParams {
  session?: AISDKHarnessAgentSession;
  toolApprovalContinuations?: unknown;
}

export interface AISDKHarnessAgentSettings {
  telemetry?: {
    isEnabled?: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export type AISDKHarnessAgentGenerateFunction = (
  params: AISDKHarnessAgentCallParams,
) => Promise<AISDKResult>;

export type AISDKHarnessAgentStreamFunction = (
  params: AISDKHarnessAgentCallParams,
) => Promise<AISDKResult>;

export type AISDKHarnessAgentCreateSessionFunction = (
  params?: AISDKHarnessAgentCreateSessionParams,
) => Promise<AISDKHarnessAgentSession>;

export interface AISDKHarnessAgentInstance {
  harnessId?: string;
  permissionMode?: string;
  settings?: AISDKHarnessAgentSettings;
  tools?: AISDKTools;
  createSession: AISDKHarnessAgentCreateSessionFunction;
  generate: AISDKHarnessAgentGenerateFunction;
  stream: AISDKHarnessAgentStreamFunction;
  experimental_steer?: (options: {
    session: AISDKHarnessAgentSession;
    text: string;
  }) => Promise<void>;
  continueGenerate: AISDKHarnessAgentGenerateFunction;
  continueStream: AISDKHarnessAgentStreamFunction;
  constructor: {
    name: string;
  };
  [key: string]: unknown;
}

export interface AISDKAgentClass {
  new (...args: unknown[]): AISDKAgentInstance;
}

export interface AISDKWorkflowAgentInstance {
  stream: AISDKStreamFunction;
  constructor: {
    name: string;
  };
  [key: string]: unknown;
}

export interface AISDKWorkflowAgentClass {
  new (...args: unknown[]): AISDKWorkflowAgentInstance;
}

export interface AISDKProviderResolver {
  languageModel?: (modelId: string) => AISDKLanguageModel;
  [key: string]: unknown;
}

// Speech and transcription are experimental exports in ai 4.3.6–6 and
// stable exports (with deprecated aliases) in ai 7.
interface AISDKAudioParams {
  model: string | { modelId?: string; provider?: string };
  providerOptions?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AISDKGenerateSpeechParams extends AISDKAudioParams {
  text: string;
  voice?: string;
  outputFormat?: string;
  instructions?: string;
  speed?: number;
  language?: string;
}

export interface AISDKSpeechResult {
  audio: AISDKGeneratedFile & { mimeType?: string };
}

export interface AISDKTranscribeParams extends AISDKAudioParams {
  timestampGranularities?: string[];
  audio: string | Uint8Array | ArrayBuffer | URL;
}

export interface AISDKTranscriptionResult {
  text: string;
  segments: Array<{ text: string; startSecond: number; endSecond: number }>;
  words?: Array<{ text: string; startSecond: number; endSecond: number }>;
  language?: string;
  durationInSeconds?: number;
}

type AISDKGenerateSpeechFunction = (
  params: AISDKGenerateSpeechParams,
) => PromiseLike<AISDKSpeechResult>;
type AISDKTranscribeFunction = (
  params: AISDKTranscribeParams,
) => PromiseLike<AISDKTranscriptionResult>;

export type AISDKSteer = (
  message: string | AISDKMessage,
  options?: { id?: string; interrupt?: boolean },
) => Promise<unknown>;

/** A server event, as normalized by the AI SDK realtime provider. */
export interface AISDKRealtimeEvent {
  type: string;
  responseId?: string;
  status?: string;
  usage?: AISDKUsage & {
    cachedInputTokens?: number;
    inputAudioTokens?: number;
    outputAudioTokens?: number;
    cachedInputAudioTokens?: number;
  };
  itemId?: string;
  transcript?: string;
}

export interface AISDKRealtimeMessage {
  role: string;
  parts: Array<
    | { type: "text"; text: string }
    | {
        type: "dynamic-tool";
        toolCallId: string;
        toolName: string;
        input?: unknown;
      }
    | { type: string }
  >;
}

export interface AISDKRealtimeToolCallOptions {
  toolCall: { toolCallId: string; toolName: string; args: unknown };
}

export interface AISDKRealtimeSession {
  connect(options?: { capture?: boolean; stream?: unknown }): Promise<void>;
  disconnect(): void;
  options: { model: AISDKModel; sessionConfig?: { instructions?: string } };
  /** Set from the constructor options and read on every server event. */
  onEvent?: (event: AISDKRealtimeEvent) => unknown;
  /** Set from the constructor options and read on every tool call. */
  onToolCall?: (options: AISDKRealtimeToolCallOptions) => unknown;
  state: {
    status: string;
    messages: AISDKRealtimeMessage[];
    session?: {
      usage?: { seconds: number };
      finalization?: string;
      terminationReason?: string;
      sessionId?: string;
    };
  };
  attempt?: { cause?: Error };
}

export interface AISDKStreamAudioParams {
  model: AISDKModel;
  /** Text to synthesize; a text stream is read by the provider. */
  text?: unknown;
  voice?: string;
  outputFormat?: string | { type: string; rate?: number };
  speed?: number;
  language?: string;
  /** Audio to transcribe or translate. */
  audio?: unknown;
  inputAudioFormat?: { type: string; rate?: number };
  targetLanguage?: string;
  sourceLanguage?: string;
  telemetry?: { isEnabled?: boolean };
}

/** A `streamSpeech().fullStream` part. */
export interface AISDKSpeechStreamPart {
  type: string;
  audio?: Uint8Array;
  audioFormat?: { type: string; rate?: number };
}

export interface AISDKStreamAudioResult {
  usage?: PromiseLike<AISDKUsage | undefined>;
  sourceText?: PromiseLike<string>;
  text?: PromiseLike<string>;
  translationText?: PromiseLike<string>;
  language?: PromiseLike<string | undefined>;
  segments?: PromiseLike<unknown[]>;
  durationInSeconds?: PromiseLike<number | undefined>;
}

export interface AISDKLowMemoryResult {
  totalUsage: PromiseLike<AISDKUsage>;
  finishReason: PromiseLike<string>;
}

export interface AISDKNamespaceBase {
  experimental_createSteering?: () => { steer: AISDKSteer; queue: AISDKSteer };
  experimental_streamTextLowMemory?: (
    params: AISDKCallParams,
  ) => AISDKLowMemoryResult;
  experimental_generateVideo?: (params: AISDKVideoParams) => PromiseLike<{
    videos: { mediaType: string; uint8Array: Uint8Array }[];
    uploadedVideos?: number;
  }>;
  experimental_streamSpeech?: (
    params: AISDKStreamAudioParams,
  ) => AISDKStreamAudioResult;
  streamTranscription?: (
    params: AISDKStreamAudioParams,
  ) => AISDKStreamAudioResult;
  experimental_streamTranscribe?: (
    params: AISDKStreamAudioParams,
  ) => AISDKStreamAudioResult;
  streamSpeechTranslation?: (
    params: AISDKStreamAudioParams,
  ) => AISDKStreamAudioResult;
  experimental_streamTranslate?: (
    params: AISDKStreamAudioParams,
  ) => AISDKStreamAudioResult;
  generateSpeech?: AISDKGenerateSpeechFunction;
  experimental_generateSpeech?: AISDKGenerateSpeechFunction;
  transcribe?: AISDKTranscribeFunction;
  experimental_transcribe?: AISDKTranscribeFunction;
  Agent?: AISDKAgentClass;
  Experimental_Agent?: AISDKAgentClass;
  ToolLoopAgent?: AISDKAgentClass;
  experimental_extract?: (
    params: AISDKExtractParams,
  ) => Promise<AISDKExtractionResult>;
  experimental_evaluate?: AISDKEvaluateFunction;
  experimental_decide?: AISDKEvaluateFunction;
  generateText: AISDKGenerateFunction;
  generateImage?: AISDKGenerateImageFunction;
  experimental_generateImage?: AISDKGenerateImageFunction;
  streamText: AISDKStreamFunction;
  generateObject: AISDKGenerateFunction;
  streamObject: AISDKStreamFunction;
  embed: AISDKEmbedFunction;
  embedMany: AISDKEmbedFunction;
  rerank?: AISDKRerankFunction;
  gateway?: AISDKProviderResolver;
  [key: string]: unknown;
}
