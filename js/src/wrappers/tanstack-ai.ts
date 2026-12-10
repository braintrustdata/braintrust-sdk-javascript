import { debugLogger } from "../debug-logger";
import { tanStackAIChannels } from "../instrumentation/providers/tanstack-ai-interceptors";
import { registerInstrumentation } from "../instrumentation/registrations/tanstackAI";
import type { TanStackAI } from "../vendor-sdk-types/tanstack-ai";

/**
 * Wrap the `@tanstack/ai` module so `chat` and `embed` calls are traced.
 *
 * @example
 * ```ts
 * import * as ai from "@tanstack/ai";
 * import { wrapTanStackAI } from "braintrust";
 *
 * const { chat } = wrapTanStackAI(ai);
 * ```
 */
export function wrapTanStackAI<T>(ai: T): T;
export function wrapTanStackAI(ai: unknown): unknown {
  registerInstrumentation();
  if (!isTanStackAI(ai)) {
    debugLogger.notice.warn("Unsupported TanStack AI module. Not wrapping.");
    return ai;
  }

  const { chat, embed } = ai;
  const wrapped: Partial<TanStackAI> = {
    chat: (options) =>
      tanStackAIChannels.chat.invoke(chat, undefined, [options], {}),
    ...(typeof embed === "function"
      ? {
          embed: (options) =>
            tanStackAIChannels.embed.invoke(embed, undefined, [options], {}),
        }
      : {}),
  };

  // Module namespace properties are not configurable, so a proxy cannot
  // return other values for them. Copy the exports into a plain object, which
  // keeps them as own enumerable properties.
  const target =
    Object.prototype.toString.call(ai) === "[object Module]" ? { ...ai } : ai;
  return new Proxy(target, {
    get(target, property, receiver) {
      return Reflect.get(
        Object.hasOwn(wrapped, property) ? wrapped : target,
        property,
        receiver,
      );
    },
  });
}

function isTanStackAI(value: unknown): value is TanStackAI {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "chat") === "function"
  );
}
