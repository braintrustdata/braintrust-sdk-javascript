import { debugLogger } from "../../debug-logger";
import { startSpan, withCurrent, type Span } from "../../logger/core";
import {
  INSTRUMENTATION_NAMES,
  withSpanInstrumentationName,
} from "../../span-origin";
import { getCurrentUnixTimestamp } from "../../util";
import { SpanTypeAttribute } from "../../../util/index";
import { processInputAttachments } from "../../wrappers/attachment-utils";
import { zodToJsonSchema } from "../../zod/utils";
import type {
  TanStackAIChatMiddleware,
  TanStackAIChatMiddlewareConfig,
  TanStackAIChatMiddlewareContext,
  TanStackAIChatOptions,
  TanStackAIChatResult,
  TanStackAIContentPart,
  TanStackAIEmbedOptions,
  TanStackAIMessage,
  TanStackAIStreamChunk,
  TanStackAISystemPrompt,
  TanStackAITokenUsage,
  TanStackAITool,
  TanStackAIToolChoice,
  TanStackAIToolExecutionContext,
} from "../../vendor-sdk-types/tanstack-ai";
import {
  isAutoInstrumentationSuppressed,
  runWithAutoInstrumentationAllowed,
  runWithAutoInstrumentationSuppressed,
} from "../auto-instrumentation-suppression";
import { observeResult, runInstrumentation } from "../core/observe-result";
import { serviceTierMetadata } from "../core/service-tier";
import { isAsyncIterable, patchStreamIfNeeded } from "../core/stream-patcher";
import { traceAsyncCall } from "../core/tracing";
import { tanStackAIChannels } from "./tanstack-ai-interceptors";

// Marks the middleware injected into a traced chat() call. A nested
// invocation of the same call (manual wrapper plus auto-instrumentation)
// sees it and does not trace again.
const BRAINTRUST_MIDDLEWARE = Symbol.for("braintrust.tanstack-ai.middleware");

const wrappedTools = new WeakMap<TanStackAITool, TanStackAITool>();

// Provider-native model options that are logged, keyed by the canonical
// metadata field. TanStack adapters pass `modelOptions` to the provider
// as-is, so the names differ per provider.
const MODEL_OPTION_FIELDS: Record<string, readonly string[]> = {
  temperature: ["temperature"],
  top_p: ["top_p", "topP"],
  max_tokens: [
    "max_tokens",
    "max_output_tokens",
    "max_completion_tokens",
    "maxOutputTokens",
    "maxTokens",
  ],
  frequency_penalty: ["frequency_penalty", "frequencyPenalty"],
  presence_penalty: ["presence_penalty", "presencePenalty"],
  stop: ["stop", "stop_sequences", "stopSequences"],
  response_format: ["response_format"],
  parallel_tool_calls: ["parallel_tool_calls"],
  max_tool_calls: ["max_tool_calls"],
};

export function registerTanStackAIInstrumentation(): void {
  tanStackAIChannels.chat.intercept((target, receiver, args) =>
    traceTanStackAIChat(
      (options) => Reflect.apply(target, receiver, [options]),
      args[0],
    ),
  );
  tanStackAIChannels.embed.intercept((target, receiver, args, additional) =>
    traceAsyncCall<typeof tanStackAIChannels.embed>(
      () =>
        runWithAutoInstrumentationSuppressed(() =>
          Reflect.apply(target, receiver, args),
        ),
      { ...additional, arguments: args, self: receiver },
      {
        instrumentationName: INSTRUMENTATION_NAMES.TANSTACK_AI,
        name: "embed",
        type: SpanTypeAttribute.LLM,
        extractInput: ([options]) => ({
          input: embeddingInput(options),
          metadata: {
            model: options.adapter?.model,
            provider: options.adapter?.name,
          },
        }),
        extractOutput: (result) => ({ count: result.embeddings?.length ?? 0 }),
        extractMetadata: (result) =>
          result.model ? { model: result.model } : undefined,
        extractMetrics: (result) => {
          const { prompt_tokens, tokens } = usageMetrics(result.usage);
          return {
            ...(prompt_tokens !== undefined ? { prompt_tokens } : {}),
            ...(tokens !== undefined ? { tokens } : {}),
          };
        },
      },
    ),
  );
}

/**
 * Trace one chat() call. A root span covers the whole run, the injected
 * middleware adds one span per model call, and wrapped tools add tool spans.
 */
function traceTanStackAIChat(
  call: (options: TanStackAIChatOptions) => TanStackAIChatResult,
  options: TanStackAIChatOptions,
): TanStackAIChatResult {
  if (
    isAutoInstrumentationSuppressed() ||
    typeof options !== "object" ||
    options === null ||
    (options.middleware !== undefined && !Array.isArray(options.middleware)) ||
    options.middleware?.some(isBraintrustMiddleware)
  ) {
    return call(options);
  }

  const traced = runInstrumentation(() => {
    const span = startSpan(
      withSpanInstrumentationName(
        {
          name: "chat",
          spanAttributes: { type: SpanTypeAttribute.TASK },
          event: {
            input: normalizeMessages(options.systemPrompts, options.messages),
            metadata: {
              model: options.adapter?.model,
              provider: options.adapter?.name,
            },
          },
        },
        INSTRUMENTATION_NAMES.TANSTACK_AI,
      ),
    );
    const tracedOptions: TanStackAIChatOptions = {
      ...options,
      middleware: [...(options.middleware ?? []), createChatMiddleware(span)],
    };
    if (Array.isArray(options.tools)) {
      tracedOptions.tools = options.tools.map(wrapTool);
    }
    return { span, tracedOptions };
  });
  if (!traced) return call(options);
  const { span, tracedOptions } = traced;

  const fail = (error: unknown) => {
    span.log({ error });
    span.end();
  };
  const finish = (output: unknown) => {
    span.log({ output });
    span.end();
  };
  const runTraced = <T>(callback: () => T) =>
    withCurrent(span, () => runWithAutoInstrumentationSuppressed(callback));

  let result: TanStackAIChatResult;
  try {
    result = runTraced(() => call(tracedOptions));
  } catch (error) {
    fail(error);
    throw error;
  }

  if (isAsyncIterable(result)) {
    // The stream body runs while it is consumed. Keep each step inside the
    // chat span, with provider SDK spans suppressed.
    patchStreamIfNeeded<TanStackAIStreamChunk>(result, {
      shouldCollect: (chunk) =>
        chunk.type === "TEXT_MESSAGE_CONTENT" ||
        (chunk.type === "CUSTOM" &&
          chunk.name === "structured-output.complete"),
      onComplete: (chunks) => finish(chatStreamOutput(chunks)),
      onCancel: () => {
        const error = new Error("Stream cancelled before completion");
        error.name = "AbortError";
        fail(error);
      },
      onError: fail,
      aroundNext: runTraced,
    });
    return result;
  }

  return observeResult(
    result,
    (value) =>
      finish(
        options.outputSchema === undefined ? chatTextOutput(value) : value,
      ),
    fail,
  );
}

function chatStreamOutput(chunks: TanStackAIStreamChunk[]): unknown {
  let text = "";
  for (const chunk of chunks) {
    if (chunk.type === "CUSTOM") return chunk.value?.object;
    text += chunk.delta ?? "";
  }
  return text;
}

function chatTextOutput(value: unknown): unknown {
  // Text runs return a string in 0.x and `{ text, chunks }` in 1.x.
  if (
    typeof value === "object" &&
    value !== null &&
    "text" in value &&
    typeof value.text === "string" &&
    "chunks" in value &&
    Array.isArray(value.chunks)
  ) {
    return value.text;
  }
  return value;
}

type ToolCallOutput = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

type ModelCall = {
  span: Span;
  startTime: number;
  text: string;
  toolCalls: Map<string, ToolCallOutput>;
  finishReason?: string | null;
  firstTokenTime?: number;
  done: boolean;
};

function createChatMiddleware(root: Span): TanStackAIChatMiddleware {
  let current: ModelCall | undefined;
  const totals = { prompt_tokens: 0, completion_tokens: 0, tokens: 0 };

  const endModelCall = () => {
    if (!current) return;
    const { span } = current;
    current = undefined;
    span.end();
  };

  const logModelOutput = (call: ModelCall) => {
    const toolCalls = [...call.toolCalls.values()];
    call.span.log({
      output: [
        {
          index: 0,
          finish_reason: call.finishReason ?? null,
          message: {
            role: "assistant",
            content: call.text || null,
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          },
        },
      ],
      ...(call.firstTokenTime !== undefined
        ? {
            metrics: {
              time_to_first_token: call.firstTokenTime - call.startTime,
            },
          }
        : {}),
    });
  };

  const guarded =
    <TArgs extends unknown[]>(name: string, hook: (...args: TArgs) => void) =>
    (...args: TArgs): undefined => {
      try {
        hook(...args);
      } catch (error) {
        debugLogger.error(`Error in TanStack AI ${name} hook:`, error);
      }
      return undefined;
    };

  const middleware: TanStackAIChatMiddleware & {
    [BRAINTRUST_MIDDLEWARE]: true;
  } = {
    name: "braintrust",
    [BRAINTRUST_MIDDLEWARE]: true,
    onConfig: guarded(
      "onConfig",
      (
        ctx: TanStackAIChatMiddlewareContext,
        config: TanStackAIChatMiddlewareConfig,
      ) => {
        if (ctx.phase !== "beforeModel" && ctx.phase !== "structuredOutput") {
          return;
        }
        endModelCall();
        current = {
          span: root.startSpan(
            withSpanInstrumentationName(
              {
                name:
                  ctx.phase === "structuredOutput"
                    ? "structuredOutput"
                    : "chatStream",
                spanAttributes: { type: SpanTypeAttribute.LLM },
                event: {
                  input: normalizeMessages(
                    config.systemPrompts,
                    config.providerMessages ?? config.messages,
                  ),
                  metadata: modelCallMetadata(ctx, config),
                },
              },
              INSTRUMENTATION_NAMES.TANSTACK_AI,
            ),
          ),
          startTime: getCurrentUnixTimestamp(),
          text: "",
          toolCalls: new Map(),
          done: false,
        };
      },
    ),
    onChunk: guarded(
      "onChunk",
      (_ctx: TanStackAIChatMiddlewareContext, chunk: TanStackAIStreamChunk) => {
        const call = current;
        if (!call || call.done) return;
        const toolCall =
          chunk.toolCallId !== undefined
            ? call.toolCalls.get(chunk.toolCallId)
            : undefined;
        switch (chunk.type) {
          case "TEXT_MESSAGE_CONTENT":
            if (typeof chunk.delta === "string") {
              call.firstTokenTime ??= getCurrentUnixTimestamp();
              call.text += chunk.delta;
            }
            return;
          case "TOOL_CALL_START":
            if (chunk.toolCallId !== undefined) {
              call.firstTokenTime ??= getCurrentUnixTimestamp();
              call.toolCalls.set(chunk.toolCallId, {
                id: chunk.toolCallId,
                type: "function",
                function: {
                  name: chunk.toolCallName ?? chunk.toolName ?? "",
                  arguments: "",
                },
              });
            }
            return;
          case "TOOL_CALL_ARGS":
            if (toolCall && typeof chunk.delta === "string") {
              toolCall.function.arguments += chunk.delta;
            }
            return;
          case "TOOL_CALL_END":
            if (!toolCall) return;
            if (typeof chunk.args === "string") {
              toolCall.function.arguments = chunk.args;
            } else if (
              toolCall.function.arguments === "" &&
              chunk.input !== undefined
            ) {
              toolCall.function.arguments = JSON.stringify(chunk.input);
            }
            return;
          case "RUN_FINISHED":
            // Usage arrives in onUsage right after this chunk.
            call.done = true;
            call.finishReason = chunk.finishReason;
            logModelOutput(call);
            if (chunk.model)
              call.span.log({ metadata: { model: chunk.model } });
            return;
          case "RUN_ERROR":
            call.done = true;
            call.span.log({
              error: new Error(
                chunk.message ?? chunk.error?.message ?? "Model call failed",
              ),
            });
            return;
        }
      },
    ),
    onUsage: guarded(
      "onUsage",
      (_ctx: TanStackAIChatMiddlewareContext, usage: TanStackAITokenUsage) => {
        const metrics = usageMetrics(usage);
        totals.prompt_tokens += metrics.prompt_tokens ?? 0;
        totals.completion_tokens += metrics.completion_tokens ?? 0;
        totals.tokens += metrics.tokens ?? 0;
        // Log the running totals so an aborted run keeps what it used.
        root.log({ metrics: totals });
        if (!current) return;
        current.span.log({ metrics });
        if (current.done) endModelCall();
      },
    ),
    onBeforeToolCall: guarded("onBeforeToolCall", endModelCall),
    onFinish: guarded("onFinish", endModelCall),
    onAbort: guarded("onAbort", endModelCall),
    onError: guarded(
      "onError",
      (_ctx: TanStackAIChatMiddlewareContext, info: { error?: unknown }) => {
        if (current && !current.done) {
          current.span.log({ error: info.error });
        }
        endModelCall();
        root.log({ error: info.error });
      },
    ),
  };
  return middleware;
}

function modelCallMetadata(
  ctx: TanStackAIChatMiddlewareContext,
  config: TanStackAIChatMiddlewareConfig,
): Record<string, unknown> {
  const modelOptions = config.modelOptions ?? {};
  const metadata: Record<string, unknown> = {
    model: ctx.model,
    provider: ctx.provider,
  };
  for (const [field, names] of Object.entries(MODEL_OPTION_FIELDS)) {
    const name = names.find((name) => modelOptions[name] !== undefined);
    if (name) metadata[field] = modelOptions[name];
  }
  // The structured output call sends no tools.
  if (ctx.phase !== "structuredOutput") {
    const tools = serializeTools(config.tools);
    if (tools) metadata.tools = tools;
    // A provider value in `modelOptions` wins over the chat() option.
    const toolChoice =
      modelOptions.tool_choice ?? normalizeToolChoice(config.toolChoice);
    if (tools && toolChoice !== undefined) metadata.tool_choice = toolChoice;
  }
  return {
    ...metadata,
    ...serviceTierMetadata({
      requested: modelOptions.service_tier ?? modelOptions.serviceTier,
    }),
  };
}

function normalizeToolChoice(
  toolChoice: TanStackAIToolChoice | undefined,
): unknown {
  return typeof toolChoice === "object"
    ? { type: "function", function: { name: toolChoice.name } }
    : toolChoice;
}

function isBraintrustMiddleware(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.get(value, BRAINTRUST_MIDDLEWARE) === true
  );
}

/** Wrap a server tool so its execution gets a span in the active context. */
function wrapTool(tool: TanStackAITool): TanStackAITool {
  const original = tool?.execute;
  if (typeof original !== "function") return tool;
  const cached = wrappedTools.get(tool);
  if (cached) return cached;

  const execute = (input: unknown, context?: TanStackAIToolExecutionContext) =>
    traceTanStackAITool(
      () => Reflect.apply(original, tool, [input, context]),
      tool.name,
      input,
      context?.toolCallId,
    );
  // Copy every own property, including symbol brands and the enumerable
  // fields that the engine spreads into adapter requests. A proxy over the
  // tool cannot return another `execute` when the tool is frozen.
  const wrapped: TanStackAITool = Object.create(Object.getPrototypeOf(tool), {
    ...Object.getOwnPropertyDescriptors(tool),
    execute: {
      value: execute,
      writable: true,
      configurable: true,
      enumerable:
        Object.getOwnPropertyDescriptor(tool, "execute")?.enumerable ?? false,
    },
  });
  wrappedTools.set(tool, wrapped);
  return wrapped;
}

function traceTanStackAITool(
  execute: () => unknown,
  name: string | undefined,
  input: unknown,
  toolCallId: string | undefined,
): unknown {
  const span = runInstrumentation(() =>
    startSpan(
      withSpanInstrumentationName(
        {
          name: name || "tool",
          spanAttributes: { type: SpanTypeAttribute.TOOL },
          event: {
            input,
            ...(toolCallId ? { metadata: { tool_call_id: toolCallId } } : {}),
          },
        },
        INSTRUMENTATION_NAMES.TANSTACK_AI,
      ),
    ),
  );
  // Calls inside a tool are user code, so provider SDK spans are allowed.
  if (!span) return runWithAutoInstrumentationAllowed(execute);

  let result: unknown;
  try {
    result = withCurrent(span, () =>
      runWithAutoInstrumentationAllowed(execute),
    );
  } catch (error) {
    span.log({ error });
    span.end();
    throw error;
  }
  return observeResult(
    result,
    (output) => {
      span.log({ output });
      span.end();
    },
    (error) => {
      span.log({ error });
      span.end();
    },
  );
}

function usageMetrics(
  usage: TanStackAITokenUsage | undefined,
): Partial<Record<string, number>> {
  const metrics: Record<string, number> = {};
  const add = (key: string, value: number | undefined) => {
    if (typeof value === "number" && Number.isFinite(value)) {
      metrics[key] = value;
    }
  };
  add("prompt_tokens", usage?.promptTokens);
  add("completion_tokens", usage?.completionTokens);
  add("tokens", usage?.totalTokens);
  add("prompt_cached_tokens", usage?.promptTokensDetails?.cachedTokens);
  add(
    "prompt_cache_creation_tokens",
    usage?.promptTokensDetails?.cacheWriteTokens,
  );
  add(
    "completion_reasoning_tokens",
    usage?.completionTokensDetails?.reasoningTokens,
  );
  return metrics;
}

/** Build OpenAI-style messages that the Braintrust UI renders. */
function normalizeMessages(
  systemPrompts: TanStackAISystemPrompt[] | undefined,
  messages: TanStackAIMessage[] | undefined,
): unknown[] {
  const normalized: unknown[] = [];
  for (const prompt of systemPrompts ?? []) {
    const content = typeof prompt === "string" ? prompt : prompt?.content;
    if (typeof content === "string") {
      normalized.push({ role: "system", content });
    }
  }
  for (const message of messages ?? []) {
    normalized.push(normalizeMessage(message));
  }
  return processInputAttachments(normalized);
}

function normalizeMessage(message: TanStackAIMessage): unknown {
  // UI messages carry `parts` instead of `content`.
  const parts = message.parts ?? message.content;
  return {
    role: message.role,
    content: Array.isArray(parts) ? parts.map(normalizeContentPart) : parts,
    // Tool calls also carry adapter metadata. Keep the OpenAI fields only.
    ...(message.toolCalls?.length
      ? {
          tool_calls: message.toolCalls.map(({ id, function: fn }) => ({
            id,
            type: "function",
            function: { name: fn?.name, arguments: fn?.arguments },
          })),
        }
      : {}),
    ...(message.toolCallId !== undefined
      ? { tool_call_id: message.toolCallId }
      : {}),
    ...(message.name !== undefined ? { name: message.name } : {}),
  };
}

function normalizeContentPart(part: TanStackAIContentPart): unknown {
  switch (part.type) {
    case "text":
      return typeof part.content === "string"
        ? { type: "text", text: part.content }
        : part;
    case "image": {
      const url = sourceUrl(part);
      return url === undefined
        ? part
        : { type: "image_url", image_url: { url } };
    }
    case "document": {
      const url = sourceUrl(part);
      return url === undefined
        ? part
        : { type: "file", file: { file_data: url } };
    }
    case "audio":
    case "video":
      // Recordings need their own capture consent. Keep only references.
      return part.source?.type === "data"
        ? { type: part.type, mime_type: part.source.mimeType }
        : part;
    default:
      return part;
  }
}

function sourceUrl(part: TanStackAIContentPart): string | undefined {
  const { source } = part;
  if (typeof source?.value !== "string") return undefined;
  if (source.type === "url") return source.value;
  if (source.type === "data" && typeof source.mimeType === "string") {
    return source.value.startsWith("data:")
      ? source.value
      : `data:${source.mimeType};base64,${source.value}`;
  }
  return undefined;
}

function embeddingInput(options: TanStackAIEmbedOptions): unknown {
  const items = Array.isArray(options.input) ? options.input : [options.input];
  return processInputAttachments({
    inputs: items.map((item) => ({
      // A text part is text-only input. A nested array fuses its parts.
      content:
        typeof item === "string"
          ? item
          : !Array.isArray(item) &&
              item?.type === "text" &&
              typeof item.content === "string"
            ? item.content
            : (Array.isArray(item) ? item : [item]).map(normalizeContentPart),
    })),
    ...(options.dimensions !== undefined
      ? { output_dimensions: options.dimensions }
      : {}),
  });
}

function serializeTools(
  tools: TanStackAITool[] | undefined,
): unknown[] | undefined {
  if (!tools?.length) return undefined;
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      ...(tool.description !== undefined
        ? { description: tool.description }
        : {}),
      ...serializeSchema(tool.inputSchema),
    },
  }));
}

function serializeSchema(schema: unknown): { parameters?: unknown } {
  if (typeof schema !== "object" || schema === null) return {};
  if ("_def" in schema || "_zod" in schema) {
    try {
      return { parameters: zodToJsonSchema(schema as never) };
    } catch (error) {
      debugLogger.error("Error converting TanStack AI tool schema:", error);
      return {};
    }
  }
  // Other Standard Schema libraries are not JSON; plain objects are.
  return "~standard" in schema ? {} : { parameters: schema };
}
