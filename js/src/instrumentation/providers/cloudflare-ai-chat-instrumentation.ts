import { debugLogger } from "../../debug-logger";
import type {
  CloudflareAIChatAgent,
  CloudflareAIChatResponseResult,
  CloudflareAIChatTurnHost,
} from "../../vendor-sdk-types/cloudflare-ai-chat";
import { cloudflareAIChatChannels } from "./cloudflare-ai-chat-interceptors";

const wrappedTurnRunners = new WeakSet<object>();
const wrappedResponseHooks = new WeakSet<object>();

export function instrumentCloudflareAIChatAgent(
  agent: CloudflareAIChatAgent,
): CloudflareAIChatAgent {
  try {
    const original = Reflect.get(agent, "_runExclusiveChatTurn");
    if (typeof original !== "function") {
      // 0.12.4+ replaced the turn runner with a queued turn host. The base
      // constructor already handed it the `_forTurns` facade.
      const host = agent._turns?.agent;
      if (host) {
        instrumentCloudflareAIChatTurnHost(host);
      }
      return agent;
    }
    if (wrappedTurnRunners.has(original)) {
      return agent;
    }

    const wrapped = async function (
      this: CloudflareAIChatAgent,
      ...args: Parameters<CloudflareAIChatAgent["_runExclusiveChatTurn"]>
    ): Promise<unknown> {
      return cloudflareAIChatChannels.runExclusiveChatTurn.invoke(
        original,
        this,
        args,
        {},
      );
    };
    wrappedTurnRunners.add(wrapped);

    defineWrappedMethod(agent, "_runExclusiveChatTurn", original, wrapped);
  } catch (error) {
    debugLogger.debug("Failed to wrap @cloudflare/ai-chat turn runner:", error);
  }
  return agent;
}

/**
 * Wraps the facade's onChatMessage instead of the agent's. The facade looks up
 * `agent.onChatMessage` on every call, so this also covers subclasses that
 * define it as a class field, which only exists after the base constructor.
 */
export function instrumentCloudflareAIChatTurnHost(
  host: CloudflareAIChatTurnHost,
): void {
  try {
    const original = host.onChatMessage;
    if (typeof original !== "function" || wrappedTurnRunners.has(original)) {
      return;
    }

    const wrapped = function (
      ...args: Parameters<CloudflareAIChatTurnHost["onChatMessage"]>
    ): Promise<unknown> {
      return cloudflareAIChatChannels.onChatMessage.invoke(
        original,
        host.self,
        args,
        {},
      );
    };
    wrappedTurnRunners.add(wrapped);

    defineWrappedMethod(host, "onChatMessage", original, wrapped);
  } catch (error) {
    debugLogger.debug("Failed to wrap @cloudflare/ai-chat turn host:", error);
  }
}

export function instrumentCloudflareAIChatResponseHook(
  agent: CloudflareAIChatAgent,
): void {
  try {
    const original = Reflect.get(agent, "onChatResponse");
    if (typeof original !== "function" || wrappedResponseHooks.has(original)) {
      return;
    }

    const wrapped = function (
      this: CloudflareAIChatAgent,
      result: CloudflareAIChatResponseResult,
    ): unknown {
      const args: [CloudflareAIChatResponseResult] = [result];
      return cloudflareAIChatChannels.onChatResponse.invoke(
        original,
        this,
        args,
        {},
      );
    };
    wrappedResponseHooks.add(wrapped);

    defineWrappedMethod(agent, "onChatResponse", original, wrapped);
  } catch (error) {
    debugLogger.debug(
      "Failed to wrap @cloudflare/ai-chat response hook:",
      error,
    );
  }
}

function defineWrappedMethod(
  target: object,
  property: string,
  original: CallableFunction,
  wrapped: CallableFunction,
): void {
  const ownDescriptor = Object.getOwnPropertyDescriptor(target, property);
  Object.defineProperty(target, property, {
    configurable: ownDescriptor?.configurable ?? true,
    enumerable: ownDescriptor?.enumerable ?? false,
    value: wrapped,
    writable:
      ownDescriptor && "writable" in ownDescriptor
        ? ownDescriptor.writable
        : true,
  });

  // Preserve the original function's name where the runtime permits it. This
  // is observability-only and must never make wrapping fail.
  try {
    Object.defineProperty(wrapped, "name", {
      configurable: true,
      value: original.name,
    });
  } catch {
    // Ignore non-configurable function metadata.
  }
}
