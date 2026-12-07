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
import {
  hasValidTraceContextSignature,
  signTraceContext,
} from "./trace-context-signature";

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

// Replayed contexts are trusted only when they carry a valid signature.
const workflowParentPayload = (parent: string, callId: string) => [
  "ai-sdk.workflow",
  callId,
  parent,
];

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
  const signature = signTraceContext(
    workflowParentPayload(parent, event.callId),
  );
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
  if (
    hasValidTraceContextSignature(
      workflowParentPayload(attributes.parent, callId),
      attributes.signature,
    )
  )
    return attributes.parent;
}
