import { registerInstrumentation } from "../instrumentation/registrations/cohere";
import { debugLogger } from "../debug-logger";
import { cohereChannels } from "../instrumentation/providers/cohere-interceptors";
import type {
  CohereChatRequest,
  CohereChatResponse,
  CohereChatStreamResult,
  CohereClient,
  CohereEmbedRequest,
  CohereEmbedResponse,
  CohereRerankRequest,
  CohereRerankResponse,
} from "../vendor-sdk-types/cohere";

/**
 * Wrap a Cohere client so method calls emit diagnostics-channel events that
 * Braintrust plugins can consume.
 */
export function wrapCohere<T>(cohere: T): T {
  registerInstrumentation();
  if (isSupportedCohereClient(cohere)) {
    return cohereProxy(cohere) as T;
  }

  debugLogger.notice.warn("Unsupported Cohere library. Not wrapping.");
  return cohere;
}

const cohereProxyCache = new WeakMap<CohereClient, CohereClient>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasFunction(value: unknown, methodName: string): boolean {
  return (
    isRecord(value) &&
    methodName in value &&
    typeof value[methodName] === "function"
  );
}

function isSupportedCohereClient(value: unknown): value is CohereClient {
  if (!isRecord(value)) {
    return false;
  }

  return (
    hasFunction(value, "chat") ||
    hasFunction(value, "chatStream") ||
    hasFunction(value, "embed") ||
    hasFunction(value, "rerank")
  );
}

function cohereProxy(cohere: CohereClient): CohereClient {
  const cached = cohereProxyCache.get(cohere);
  if (cached) {
    return cached;
  }

  const proxy = new Proxy(cohere, {
    get(target, prop, receiver) {
      switch (prop) {
        case "chat":
          return typeof target.chat === "function"
            ? wrapChat(target.chat.bind(target))
            : target.chat;
        case "chatStream":
          return typeof target.chatStream === "function"
            ? wrapChatStream(target.chatStream.bind(target))
            : target.chatStream;
        case "embed":
          return typeof target.embed === "function"
            ? wrapEmbed(target.embed.bind(target))
            : target.embed;
        case "rerank":
          return typeof target.rerank === "function"
            ? wrapRerank(target.rerank.bind(target))
            : target.rerank;
        default: {
          const value = Reflect.get(target, prop, receiver);
          return isSupportedCohereClient(value) ? cohereProxy(value) : value;
        }
      }
    },
  });

  cohereProxyCache.set(cohere, proxy);
  // Getters run with the proxy as receiver, so a namespace cached on the
  // client (e.g. v7's `client.v2`) is read back already wrapped. Map the proxy
  // to itself so it is not wrapped again, which would trace each call twice.
  cohereProxyCache.set(proxy, proxy);
  return proxy;
}

function wrapChat(
  chat: (
    request: CohereChatRequest,
    options?: unknown,
  ) => Promise<CohereChatResponse>,
): NonNullable<CohereClient["chat"]> {
  return (request, options) =>
    cohereChannels.chat.invoke(chat, undefined, [request, options], {});
}

function wrapChatStream(
  chatStream: (
    request: CohereChatRequest,
    options?: unknown,
  ) => Promise<CohereChatStreamResult>,
): NonNullable<CohereClient["chatStream"]> {
  return (request, options) =>
    cohereChannels.chatStream.invoke(
      chatStream,
      undefined,
      [request, options],
      {},
    );
}

function wrapEmbed(
  embed: (
    request: CohereEmbedRequest,
    options?: unknown,
  ) => Promise<CohereEmbedResponse>,
): NonNullable<CohereClient["embed"]> {
  return (request, options) =>
    cohereChannels.embed.invoke(embed, undefined, [request, options], {});
}

function wrapRerank(
  rerank: (
    request: CohereRerankRequest,
    options?: unknown,
  ) => Promise<CohereRerankResponse>,
): NonNullable<CohereClient["rerank"]> {
  return (request, options) =>
    cohereChannels.rerank.invoke(rerank, undefined, [request, options], {});
}
