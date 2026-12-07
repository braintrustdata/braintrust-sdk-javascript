import iso from "#braintrust-platform";
import type { AISDKDurableContext } from "../../vendor-sdk-types/ai-sdk-v7-telemetry";
import {
  INSTRUMENTATION_NAMES,
  withSpanInstrumentationName,
} from "../../span-origin";
import { SpanTypeAttribute } from "../../../util";
import {
  _internalGetGlobalState,
  NOOP_SPAN,
  startSpan,
  type Span,
} from "../../logger/core";

const workflowAgentWrapperSpans = new Map<string, Span>();

export function registerWorkflowAgentWrapperSpan(span: Span): void {
  if (span.spanId) {
    workflowAgentWrapperSpans.set(span.spanId, span);
  }
}

export function unregisterWorkflowAgentWrapperSpan(span: Span): void {
  if (span.spanId) {
    workflowAgentWrapperSpans.delete(span.spanId);
  }
}

export function workflowAgentWrapperSpanCountForTesting(): number {
  return workflowAgentWrapperSpans.size;
}

export function currentWorkflowAgentWrapperSpan(): Span | undefined {
  const parentSpanIds =
    _internalGetGlobalState().contextManager.getParentSpanIds()?.spanParents ??
    [];
  for (const parentSpanId of parentSpanIds) {
    const span = workflowAgentWrapperSpans.get(parentSpanId);
    if (span) {
      return span;
    }
  }

  return undefined;
}

function signWorkflowParent(
  parent: string,
  callId: string,
): string | undefined {
  const secret =
    _internalGetGlobalState()._internalGetTraceContextSigningSecret();
  return secret
    ? iso.hmacSha256?.(
        secret,
        JSON.stringify(["ai-sdk.workflow", callId, parent]),
      )
    : undefined;
}

/** Replayed contexts are trusted only when they carry a valid signature. */
export function canSignWorkflowContext(): boolean {
  return (
    !!iso.hmacSha256 &&
    !!_internalGetGlobalState()._internalGetTraceContextSigningSecret()
  );
}

export async function captureWorkflowContext(
  event: { callId: string },
  name: string,
): Promise<AISDKDurableContext | undefined> {
  // A wrapper span in this process already owns the run. Use it as the
  // durable root so that the run does not get a second root span.
  const wrapperSpan = currentWorkflowAgentWrapperSpan();
  const span =
    wrapperSpan ??
    startSpan(
      withSpanInstrumentationName(
        { name, spanAttributes: { type: SpanTypeAttribute.FUNCTION } },
        INSTRUMENTATION_NAMES.AI_SDK,
      ),
    );
  if (span === NOOP_SPAN) return;
  const parent = await span.export();
  const signature = signWorkflowParent(parent, event.callId);
  if (!signature) {
    if (!wrapperSpan) span.end();
    return;
  }
  return {
    traceId: span.rootSpanId,
    rootSpanId: span.spanId,
    traceFlags: 1,
    samplingDecision: 2,
    rootAttributes: { parent, signature },
  };
}

export function workflowParentFromContext(
  run: AISDKDurableContext,
  callId: string,
): string | undefined {
  const attributes = run?.rootAttributes;
  if (
    typeof attributes?.parent !== "string" ||
    typeof attributes.signature !== "string"
  )
    return;
  const expected = signWorkflowParent(attributes.parent, callId);
  if (expected && iso.timingSafeEqual?.(expected, attributes.signature))
    return attributes.parent;
}
