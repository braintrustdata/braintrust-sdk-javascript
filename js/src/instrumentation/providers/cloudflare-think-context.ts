import { runInstrumentation } from "../core/observe-result";
import type { AISDKCallParams } from "../../vendor-sdk-types/ai-sdk";
import { _internalGetGlobalState, type Span } from "../../logger/core";

export type CloudflareThinkRun = {
  span: Span;
  startTelemetry: (
    input: unknown,
    metadata: Record<string, unknown>,
  ) => boolean;
  finishTelemetry: (
    output: unknown,
    metrics: Record<string, number>,
    error?: unknown,
  ) => void;
};

const THINK_SPANS = Symbol.for("braintrust.cloudflare-think.spans.v1");

// The AI SDK and Think consumers may be registered by different bundled copies.
// Keep their active spans together, just like the global instrumentation registry.
function getThinkSpans(): Map<string, CloudflareThinkRun> {
  const root = globalThis as typeof globalThis & {
    [THINK_SPANS]?: Map<string, CloudflareThinkRun>;
  };
  return (root[THINK_SPANS] ??= new Map());
}

export function registerCloudflareThinkSpan(run: CloudflareThinkRun): void {
  if (run.span.spanId) {
    getThinkSpans().set(run.span.spanId, run);
  }
}

export function unregisterCloudflareThinkSpan(span: Span): void {
  if (span.spanId) {
    getThinkSpans().delete(span.spanId);
  }
}

export function currentCloudflareThinkRun(): CloudflareThinkRun | undefined {
  const parentSpanIds =
    _internalGetGlobalState()?.contextManager.getParentSpanIds()?.spanParents ??
    [];
  for (const parentSpanId of parentSpanIds) {
    const span = getThinkSpans().get(parentSpanId);
    if (span) {
      return span;
    }
  }
  return undefined;
}

export function cloudflareThinkSpanCountForTesting(): number {
  return getThinkSpans().size;
}

const HARNESS_TURNS = Symbol.for("braintrust.cloudflare-think.harness-turns");
export function cloudflareThinkHarnessTurns(): Map<string, CloudflareThinkRun> {
  const root = globalThis as typeof globalThis & {
    [HARNESS_TURNS]?: Map<string, CloudflareThinkRun>;
  };
  return (root[HARNESS_TURNS] ??= new Map());
}

export function cloudflareThinkHarnessRun(
  params: AISDKCallParams | undefined,
): CloudflareThinkRun | undefined {
  const turns = cloudflareThinkHarnessTurns();
  if (!turns.size) return undefined;
  return runInstrumentation(() => {
    const context = params?.runtimeContext;
    if (
      !context ||
      typeof context !== "object" ||
      !("cloudflare.agents.turn.request_id" in context) ||
      !("conversationId" in context)
    )
      return undefined;
    const id = context["cloudflare.agents.turn.request_id"];
    const conversation = context.conversationId;
    if (typeof id === "string" && typeof conversation === "string") {
      return turns.get(JSON.stringify([conversation, id]));
    }
  });
}
