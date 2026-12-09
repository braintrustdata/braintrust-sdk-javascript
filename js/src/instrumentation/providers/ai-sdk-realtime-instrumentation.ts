import { SpanTypeAttribute } from "../../../util";
import { AUDIO_SCHEMA_VERSION } from "../../audio-session-recorder";
import { startSpan, withCurrent, type Span } from "../../logger/core";
import {
  INSTRUMENTATION_NAMES,
  withSpanInstrumentationName,
} from "../../span-origin";
import type {
  AISDKRealtimeEvent,
  AISDKRealtimeMessage,
  AISDKRealtimeSession,
} from "../../vendor-sdk-types/ai-sdk-common";
import { observeResult, runInstrumentation } from "../core/observe-result";
import { extractBaseMetadata, omit } from "./ai-sdk-instrumentation";
import { aiSDKChannels } from "./ai-sdk-interceptors";
import { extractTokenMetrics } from "./ai-sdk-metrics";
import { traceAISDKTool } from "./ai-sdk-tool-tracing";

type RealtimeTrace = {
  sessionSpan: Span;
  modelSpan: Span;
  response?: { span: Span; firstMessage: number };
  /** Messages already recorded as the input of a response. */
  recordedMessages: number;
  /** Token usage summed over all responses of the session. */
  usage: Record<string, number>;
  denyOutputPaths: string[];
};

const realtimeTraces = new WeakMap<AISDKRealtimeSession, RealtimeTrace>();
const observedSessions = new WeakSet<AISDKRealtimeSession>();

const span = (parent: Span, name: string, type: SpanTypeAttribute) =>
  parent.startSpan(
    withSpanInstrumentationName(
      { name, spanAttributes: { type } },
      INSTRUMENTATION_NAMES.AI_SDK,
    ),
  );

function loggedMessage({ role, parts }: AISDKRealtimeMessage) {
  const toolCalls = parts.flatMap((part) =>
    "toolCallId" in part
      ? [
          {
            id: part.toolCallId,
            type: "function",
            function: {
              name: part.toolName,
              arguments: JSON.stringify(part.input ?? {}),
            },
          },
        ]
      : [],
  );
  return {
    role,
    content: parts.map((part) => ("text" in part ? part.text : "")).join(""),
    ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
  };
}

function endResponse(trace: RealtimeTrace, messages: AISDKRealtimeMessage[]) {
  const response = trace.response;
  if (!response) return;
  trace.response = undefined;
  response.span.log({
    output: omit(
      messages
        .slice(response.firstMessage)
        .filter((message) => message.role === "assistant")
        .map(loggedMessage),
      trace.denyOutputPaths,
    ),
  });
  response.span.end();
}

// Model turns map to `llm_response` spans and user audio transcripts map to
// `transcript_received` spans, as specified for audio traces. The session
// model span owns the usage of all responses.
function recordRealtimeEvent(
  session: AISDKRealtimeSession,
  trace: RealtimeTrace,
  event: AISDKRealtimeEvent,
) {
  const { messages } = session.state;
  switch (event.type) {
    case "response-created": {
      endResponse(trace, messages);
      const responseSpan = span(
        trace.sessionSpan,
        "llm_response",
        SpanTypeAttribute.TASK,
      );
      responseSpan.log({
        input: messages
          .slice(trace.recordedMessages)
          .filter((message) => message.role === "user")
          .map(loggedMessage),
        metadata: { "contrib.ai-sdk.response_id": event.responseId },
      });
      trace.recordedMessages = messages.length;
      trace.response = { span: responseSpan, firstMessage: messages.length };
      break;
    }
    case "response-done": {
      trace.response?.span.log({
        metadata: { "contrib.ai-sdk.response_status": event.status },
      });
      endResponse(trace, messages);
      for (const [key, value] of Object.entries(
        extractTokenMetrics({ usage: event.usage }),
      ))
        trace.usage[key] = (trace.usage[key] ?? 0) + value;
      trace.modelSpan.log({ metrics: trace.usage });
      break;
    }
    case "input-transcription-completed": {
      const transcriptSpan = span(
        trace.sessionSpan,
        "transcript_received",
        SpanTypeAttribute.TASK,
      );
      transcriptSpan.log({
        output: omit(
          [{ role: "user", content: event.transcript }],
          trace.denyOutputPaths,
        ),
        metadata: { "contrib.ai-sdk.item_id": event.itemId },
      });
      transcriptSpan.end();
      break;
    }
  }
}

// AbstractRealtimeSession reports server events and tool calls only through
// the callbacks it was constructed with, so observe them on the instance.
function observeRealtimeCallbacks(session: AISDKRealtimeSession) {
  if (observedSessions.has(session)) return;
  observedSessions.add(session);
  const { onEvent, onToolCall } = session;
  session.onEvent = function (event) {
    runInstrumentation(() => {
      const trace = realtimeTraces.get(session);
      if (trace) recordRealtimeEvent(session, trace, event);
    });
    return onEvent?.call(this, event);
  };
  if (onToolCall)
    session.onToolCall = function (options) {
      const trace = realtimeTraces.get(session);
      const call = () => onToolCall.call(this, options);
      return trace
        ? traceAISDKTool(call, {
            name: options.toolCall.toolName,
            input: options.toolCall.args,
            toolCallId: options.toolCall.toolCallId,
            parent: trace.sessionSpan,
          })
        : call();
    };
}

function endRealtimeSession(
  session: AISDKRealtimeSession,
  trace: RealtimeTrace,
  error: unknown,
) {
  endResponse(trace, session.state.messages);
  const state = session.state.session;
  trace.modelSpan.log({
    output: omit(
      {
        status: session.state.status,
        finalization: state?.finalization,
        reason: state?.terminationReason,
      },
      trace.denyOutputPaths,
    ),
    metadata: { "contrib.ai-sdk.session_id": state?.sessionId },
    metrics: state?.usage ? { usage_seconds: state.usage.seconds } : undefined,
    error,
  });
  if (error) trace.sessionSpan.log({ error });
  trace.modelSpan.end();
  trace.sessionSpan.end();
}

export function interceptAISDKRealtimeSession(
  defaultDenyOutputPaths: string[],
): void {
  aiSDKChannels.realtimeConnect.intercept(
    (target, receiver, args, additional) => {
      const session = receiver as AISDKRealtimeSession;
      if (realtimeTraces.has(session))
        return Reflect.apply(target, receiver, args);
      const sessionSpan = startSpan(
        withSpanInstrumentationName(
          {
            name: "session",
            spanAttributes: { type: SpanTypeAttribute.TASK },
            event: {
              metadata: { "audio.schema.version": AUDIO_SCHEMA_VERSION },
            },
          },
          INSTRUMENTATION_NAMES.AI_SDK,
        ),
      );
      const modelSpan = span(
        sessionSpan,
        "RealtimeSession",
        SpanTypeAttribute.LLM,
      );
      const trace: RealtimeTrace = {
        sessionSpan,
        modelSpan,
        recordedMessages: session.state.messages.length,
        usage: {},
        denyOutputPaths: additional.denyOutputPaths ?? defaultDenyOutputPaths,
      };
      realtimeTraces.set(session, trace);
      runInstrumentation(() => {
        observeRealtimeCallbacks(session);
        modelSpan.log({
          input: session.options.sessionConfig?.instructions,
          metadata: {
            ...extractBaseMetadata(session.options.model),
            "audio.scope": "session",
          },
        });
      });
      // A failed connect usually disconnects first, which ends the spans.
      const fail = (error: unknown) => {
        if (realtimeTraces.get(session) !== trace) return;
        realtimeTraces.delete(session);
        runInstrumentation(() => endRealtimeSession(session, trace, error));
      };
      try {
        return observeResult(
          withCurrent(modelSpan, () => Reflect.apply(target, receiver, args)),
          () => {},
          fail,
        );
      } catch (error) {
        fail(error);
        throw error;
      }
    },
  );
  aiSDKChannels.realtimeDisconnect.intercept((target, receiver, args) => {
    const session = receiver as AISDKRealtimeSession;
    const trace = realtimeTraces.get(session);
    if (!trace) return Reflect.apply(target, receiver, args);
    realtimeTraces.delete(session);
    try {
      return Reflect.apply(target, receiver, args);
    } finally {
      runInstrumentation(() =>
        endRealtimeSession(session, trace, session.attempt?.cause),
      );
    }
  });
}
