import type { VercelGatewayMetadata } from "./vercel-ai-gateway";
/**
 * Vendored types for the OpenAI SDK which our wrapper and instrumentation consume.
 *
 * Should never be exposed to users of the SDK!
 */

// Promises

export interface OpenAIAPIPromise<T> extends Promise<T> {
  withResponse(): Promise<OpenAIWithResponse<T>>;
  asResponse(): Promise<Response>;
}

export interface OpenAIWithResponse<T> {
  data: T;
  response: Response;
  request_id?: string | null;
}

// Requests

export interface OpenAIChatCreateParams {
  service_tier?: string | null;
  messages: unknown;
  stream?: boolean | null;
  audio?: { format: string; [key: string]: unknown } | null;
  [key: string]: unknown;
}

export interface OpenAIEmbeddingCreateParams {
  input: unknown;
  [key: string]: unknown;
}

export interface OpenAIModerationCreateParams {
  input: unknown;
  [key: string]: unknown;
}

export interface OpenAIResponseCreateParams {
  service_tier?: string | null;
  input?: unknown;
  stream?: boolean | null;
  [key: string]: unknown;
}

export interface OpenAIResponseCompactParams {
  input: unknown;
  [key: string]: unknown;
}

// Responses

export interface OpenAIUsage {
  total_tokens?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  cached?: number;
  input_tokens_details?: Record<string, number>;
  output_tokens_details?: Record<string, number>;
  [key: string]: number | Record<string, number> | undefined;
}

interface OpenAIChatToolFunction {
  arguments: string;
  name?: string;
  [key: string]: unknown;
}

interface OpenAIChatToolFunctionDelta {
  arguments?: string;
  name?: string;
  [key: string]: unknown;
}

interface OpenAIChatToolCall {
  id?: string;
  type?: string;
  function: OpenAIChatToolFunction;
  [key: string]: unknown;
}

interface OpenAIChatToolCallDelta {
  index: number;
  id?: string;
  type?: string;
  function?: OpenAIChatToolFunctionDelta;
  [key: string]: unknown;
}

interface OpenAIChatAudio {
  id?: string;
  data?: string;
  expires_at?: number;
  transcript?: string;
  [key: string]: unknown;
}

export interface OpenAIChatMessage {
  provider_metadata?: { gateway?: VercelGatewayMetadata };
  role?: string;
  content?: unknown;
  reasoning_content?: string | null;
  refusal?: string;
  audio?: OpenAIChatAudio | null;
  tool_calls?: OpenAIChatToolCall[];
  [key: string]: unknown;
}

export interface OpenAIChatTokenLogprob {
  token?: string;
  logprob?: number;
  bytes?: number[] | null;
  top_logprobs?: OpenAIChatTokenLogprob[];
  [key: string]: unknown;
}

export interface OpenAIChatLogprobs {
  content?: OpenAIChatTokenLogprob[] | null;
  refusal?: OpenAIChatTokenLogprob[] | null;
  [key: string]: unknown;
}

export interface OpenAIChatChoice {
  index: number;
  message: OpenAIChatMessage;
  finish_reason?: string | null;
  logprobs?: OpenAIChatLogprobs | null;
  [key: string]: unknown;
}

export interface OpenAIChatCompletion {
  service_tier?: string | null;
  choices: OpenAIChatChoice[];
  usage?: OpenAIUsage;
  [key: string]: unknown;
}

interface OpenAIChatDelta {
  provider_metadata?: { gateway?: VercelGatewayMetadata };
  role?: string;
  content?: string;
  reasoning_content?: string | null;
  refusal?: string;
  audio?: OpenAIChatAudio | null;
  tool_calls?: OpenAIChatToolCallDelta[];
  finish_reason?: string | null;
  [key: string]: unknown;
}

export interface OpenAIChatChunkChoice {
  index: number;
  delta?: OpenAIChatDelta;
  finish_reason?: string | null;
  logprobs?: OpenAIChatLogprobs | null;
  [key: string]: unknown;
}

export interface OpenAIChatCompletionChunk {
  service_tier?: string | null;
  choices?: OpenAIChatChunkChoice[];
  usage?: OpenAIUsage;
  [key: string]: unknown;
}

export type OpenAIChatStream = AsyncIterable<OpenAIChatCompletionChunk>;

export interface OpenAIEmbeddingResponse {
  data?: Array<{
    embedding?: number[];
    [key: string]: unknown;
  }>;
  usage?: OpenAIUsage;
  [key: string]: unknown;
}

export interface OpenAIModerationResponse {
  results?: unknown[];
  usage?: OpenAIUsage;
  [key: string]: unknown;
}

export interface OpenAIResponse {
  provider_metadata?: { gateway?: VercelGatewayMetadata };
  service_tier?: string | null;
  output?: unknown;
  usage?: OpenAIUsage;
  error?: { code: string; message: string } | null;
  [key: string]: unknown;
}

export interface OpenAIResponseTerminalEvent {
  type: "response.completed" | "response.incomplete" | "response.failed";
  response: OpenAIResponse;
}

export type OpenAIResponseStreamEvent =
  | OpenAIResponseTerminalEvent
  | {
      type: string;
      response?: OpenAIResponse;
      [key: string]: unknown;
    };

export type OpenAIResponseStream = AsyncIterable<OpenAIResponseStreamEvent>;

export interface OpenAISyncStream {
  [key: string]: unknown;
}

// Resources

export interface OpenAIChatCompletions {
  create: (
    params: OpenAIChatCreateParams,
    options?: unknown,
  ) => OpenAIAPIPromise<OpenAIChatCompletion | OpenAIChatStream>;
  parse?: (
    params: OpenAIChatCreateParams,
    options?: unknown,
  ) => OpenAIAPIPromise<OpenAIChatCompletion>;
  stream?: (
    params: OpenAIChatCreateParams,
    options?: unknown,
  ) => OpenAISyncStream;
}

export interface OpenAIChatCompletionsWithParsing extends OpenAIChatCompletions {
  parse: (
    params: OpenAIChatCreateParams,
    options?: unknown,
  ) => OpenAIAPIPromise<OpenAIChatCompletion>;
  stream: (
    params: OpenAIChatCreateParams,
    options?: unknown,
  ) => OpenAISyncStream;
}

export interface OpenAIChat {
  completions: OpenAIChatCompletions;
}

export interface OpenAIChatWithParsing {
  completions: OpenAIChatCompletionsWithParsing;
}

export interface OpenAIBeta {
  chat: OpenAIChatWithParsing;
}

export interface OpenAIEmbeddings {
  create: (
    params: OpenAIEmbeddingCreateParams,
    options?: unknown,
  ) => OpenAIAPIPromise<OpenAIEmbeddingResponse>;
}

export interface OpenAIModerations {
  create: (
    params: OpenAIModerationCreateParams,
    options?: unknown,
  ) => OpenAIAPIPromise<OpenAIModerationResponse>;
}

export interface OpenAIResponses {
  create: (
    params: OpenAIResponseCreateParams,
    options?: unknown,
  ) => OpenAIAPIPromise<OpenAIResponse | OpenAIResponseStream>;
  compact?: (
    params: OpenAIResponseCompactParams,
    options?: unknown,
  ) => OpenAIAPIPromise<OpenAIResponse>;
  parse?: (
    params: OpenAIResponseCreateParams,
    options?: unknown,
  ) => OpenAIAPIPromise<OpenAIResponse>;
  stream?: (
    params: OpenAIResponseCreateParams,
    options?: unknown,
  ) => OpenAISyncStream;
}

export interface OpenAIResponsesWithParsing extends OpenAIResponses {
  parse: (
    params: OpenAIResponseCreateParams,
    options?: unknown,
  ) => OpenAIAPIPromise<OpenAIResponse>;
  stream: (
    params: OpenAIResponseCreateParams,
    options?: unknown,
  ) => OpenAISyncStream;
}
