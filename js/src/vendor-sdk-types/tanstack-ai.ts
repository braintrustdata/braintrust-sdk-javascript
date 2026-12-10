// Narrow structural types for @tanstack/ai 0.54+ and 1.x. Only the fields the
// instrumentation reads are declared.

export interface TanStackAIAdapter {
  name?: string;
  provider?: string;
  model?: string;
}

export interface TanStackAIContentSource {
  type?: "data" | "url" | string;
  value?: string;
  mimeType?: string;
}

export interface TanStackAIContentPart {
  type?: string;
  content?: unknown;
  source?: TanStackAIContentSource;
  [key: string]: unknown;
}

export interface TanStackAIToolCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

export interface TanStackAIMessage {
  role?: string;
  content?: string | null | TanStackAIContentPart[];
  parts?: TanStackAIContentPart[];
  toolCalls?: TanStackAIToolCall[];
  toolCallId?: string;
  name?: string;
}

export type TanStackAISystemPrompt = string | { content?: string };

export interface TanStackAIToolExecutionContext {
  toolCallId?: string;
}

export interface TanStackAITool {
  name?: string;
  description?: string;
  inputSchema?: unknown;
  execute?: (
    args: unknown,
    context?: TanStackAIToolExecutionContext,
  ) => unknown;
}

export interface TanStackAIPromptTokensDetails {
  cachedTokens?: number;
  cacheWriteTokens?: number;
}

export interface TanStackAICompletionTokensDetails {
  reasoningTokens?: number;
}

export interface TanStackAITokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  promptTokensDetails?: TanStackAIPromptTokensDetails;
  completionTokensDetails?: TanStackAICompletionTokensDetails;
}

export interface TanStackAIStreamChunk {
  type?: string;
  delta?: string;
  messageId?: string;
  toolCallId?: string;
  toolCallName?: string;
  toolName?: string;
  args?: string;
  input?: unknown;
  finishReason?: string | null;
  model?: string;
  message?: string;
  code?: string;
  name?: string;
  value?: { object?: unknown };
  error?: { message?: string };
}

export type TanStackAIChatMiddlewarePhase =
  | "init"
  | "beforeModel"
  | "afterModel"
  | "modelStream"
  | "beforeTools"
  | "afterTools"
  | "structuredOutput"
  | string;

export interface TanStackAIChatMiddlewareContext {
  phase?: TanStackAIChatMiddlewarePhase;
  provider?: string;
  model?: string;
}

export type TanStackAIToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "tool"; name: string };

export interface TanStackAIChatMiddlewareConfig {
  messages?: TanStackAIMessage[];
  providerMessages?: TanStackAIMessage[];
  systemPrompts?: TanStackAISystemPrompt[];
  tools?: TanStackAITool[];
  modelOptions?: Record<string, unknown>;
  /** Set in 0.71 and later. */
  toolChoice?: TanStackAIToolChoice;
}

export interface TanStackAIErrorInfo {
  error?: unknown;
}

export interface TanStackAIChatMiddleware {
  name?: string;
  onConfig?: (
    ctx: TanStackAIChatMiddlewareContext,
    config: TanStackAIChatMiddlewareConfig,
  ) => void;
  onChunk?: (
    ctx: TanStackAIChatMiddlewareContext,
    chunk: TanStackAIStreamChunk,
  ) => void;
  onUsage?: (
    ctx: TanStackAIChatMiddlewareContext,
    usage: TanStackAITokenUsage,
  ) => void;
  onBeforeToolCall?: (ctx: TanStackAIChatMiddlewareContext) => void;
  onFinish?: (ctx: TanStackAIChatMiddlewareContext) => void;
  onAbort?: (ctx: TanStackAIChatMiddlewareContext) => void;
  onError?: (
    ctx: TanStackAIChatMiddlewareContext,
    info: TanStackAIErrorInfo,
  ) => void;
}

export interface TanStackAIChatOptions {
  adapter?: TanStackAIAdapter;
  messages?: TanStackAIMessage[];
  systemPrompts?: TanStackAISystemPrompt[];
  tools?: TanStackAITool[];
  outputSchema?: unknown;
  stream?: boolean;
  middleware?: unknown[];
  modelOptions?: Record<string, unknown>;
  threadId?: string;
}

/** Text results are strings in 0.x and `{ text, chunks }` in 1.x. */
export type TanStackAIChatResult =
  | AsyncIterable<TanStackAIStreamChunk>
  | PromiseLike<unknown>;

export type TanStackAIEmbeddingInputItem =
  | string
  | TanStackAIContentPart
  | TanStackAIContentPart[];

export interface TanStackAIEmbedOptions {
  adapter?: TanStackAIAdapter;
  input: TanStackAIEmbeddingInputItem | TanStackAIEmbeddingInputItem[];
  dimensions?: number;
}

export interface TanStackAIEmbeddingResult {
  model?: string;
  embeddings?: unknown[];
  usage?: TanStackAITokenUsage;
}

export interface TanStackAI {
  chat: (options: TanStackAIChatOptions) => TanStackAIChatResult;
  embed?: (
    options: TanStackAIEmbedOptions,
  ) => PromiseLike<TanStackAIEmbeddingResult>;
}
