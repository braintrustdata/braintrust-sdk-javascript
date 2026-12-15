import { registerInstrumentation } from "../instrumentation/registrations/cloudflareThink";
import { cloudflareThinkChannels } from "../instrumentation/providers/cloudflare-think-interceptors";
import type {
  CloudflareThinkConstructor,
  CloudflareThinkInstance,
  CloudflareThinkModule,
} from "../vendor-sdk-types/cloudflare-think";

const wrappedHarnessClasses = new WeakMap<
  CloudflareThinkConstructor,
  CloudflareThinkConstructor
>();

const WRAPPED_THINK = Symbol.for("braintrust.cloudflare-think.wrapped");

/**
 * Adds Braintrust tracing to an `@cloudflare/think` module when build-time
 * auto-instrumentation is unavailable.
 *
 * @example
 * ```ts
 * import * as cloudflareThink from "@cloudflare/think";
 * import { wrapCloudflareThink } from "braintrust";
 *
 * const { Think } = wrapCloudflareThink(cloudflareThink);
 * ```
 */
export function wrapCloudflareThink<T>(sdk: T): T {
  registerInstrumentation();
  if (!sdk || typeof sdk !== "object") {
    return sdk;
  }

  const thinkModule = sdk as T & CloudflareThinkModule;
  if (typeof thinkModule.Think !== "function") {
    return sdk;
  }

  const Think = thinkModule.Think;
  if (
    !Think.prototype?._runInferenceLoop &&
    typeof Think.prototype?.runTurn === "function"
  ) {
    let wrapped = wrappedHarnessClasses.get(Think);
    if (!wrapped) {
      wrapped = new Proxy(Think, {
        construct(target, args, newTarget) {
          return cloudflareThinkChannels.construct.invoke(
            (...forwarded) => Reflect.construct(target, forwarded, newTarget),
            target,
            args,
            {},
          );
        },
      });
      wrappedHarnessClasses.set(Think, wrapped);
      wrappedHarnessClasses.set(wrapped, wrapped);
    }
    return { ...sdk, Think: wrapped };
  }
  patchThinkClass(Think);
  return sdk;
}

function patchThinkClass(Think: CloudflareThinkConstructor): void {
  const prototype = Think.prototype;
  if (!prototype || prototype[WRAPPED_THINK]) {
    return;
  }

  const descriptor = Object.getOwnPropertyDescriptor(
    prototype,
    "_runInferenceLoop",
  );
  if (!descriptor || typeof descriptor.value !== "function") {
    return;
  }

  const original = descriptor.value as NonNullable<
    CloudflareThinkInstance["_runInferenceLoop"]
  >;
  Object.defineProperty(prototype, "_runInferenceLoop", {
    ...descriptor,
    value: function wrappedCloudflareThinkRunInferenceLoop(
      this: CloudflareThinkInstance,
      ...args: Parameters<typeof original>
    ) {
      return cloudflareThinkChannels.runInferenceLoop.invoke(
        original,
        this,
        args,
        {},
      );
    },
  });
  Object.defineProperty(prototype, WRAPPED_THINK, {
    configurable: false,
    enumerable: false,
    value: true,
  });
}
