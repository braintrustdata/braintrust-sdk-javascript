import { audioAttachment } from "../../audio-attachments";
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/consistent-type-assertions -- vendored LiveKit boundaries. */
import type {
  AgentSession,
  AgentActivity,
  AudioFrame,
  AudioRecognition,
  AudioOutput,
  ChatMessage,
  EndOfTurnInfo,
  FunctionTool,
  JobContext,
  LiveKitSpan,
  PlaybackFinishedEvent,
  PipelineOptions,
  PlaybackProgressedEvent,
  RealtimeGenerationOptions,
  RealtimeLLMSession,
  SpanTime,
  SpeechEvent,
  SpeechEndEvent,
  VadInferenceEvent,
  EouWaitOptions,
  TraceOptions,
} from "../../vendor-sdk-types/livekit";
import iso from "#braintrust-platform";
import { serviceTierMetadata } from "../core/service-tier";
import { observeResult, runInstrumentation } from "../core/observe-result";
import { livekitChannels, livekitOpenAIChannels } from "./livekit-interceptors";
import {
  REDACTED_EXCEPTION_MESSAGE,
  REDACTION_ENABLED,
  isPiiEvent,
  livekitPiiAllowed,
  withoutPii,
} from "./livekit-pii";
import { v4 as uuidv4 } from "uuid";
import { isAutoInstrumentationSuppressed } from "../auto-instrumentation-suppression";
import {
  withInstrumentationContentPolicy,
  type InstrumentationContentPolicy,
} from "../../instrumentation-content-policy";
import { isAsyncIterable, patchStreamIfNeeded } from "../core/stream-patcher";
import {
  wrapLiveKitModels,
  wrapLiveKitModelWorker,
  wrapLiveKitModelQueue,
} from "./livekit-wrapping";
import {
  liveKitUsesCoveredClient,
  recordLiveKitOpenAIClient,
} from "./livekit-client-ownership";
import type { OpenAIAdapterOptions } from "../../vendor-sdk-types/livekit";
import type { ModelService } from "../../vendor-sdk-types/livekit";
import {
  Attachment,
  _internalAttachmentCapturePermitted,
  startSpan,
  withCurrent,
  type Span,
} from "../../logger/core";
import {
  withSpanInstrumentationName,
  INSTRUMENTATION_NAMES,
} from "../../span-origin";
import { isObject } from "../../../util";
import { zodToJsonSchema } from "../../zod/utils";
import { debugLogger } from "../../debug-logger";
import { isEnvFlagEnabled } from "../../wrappers/attachment-utils";
import {
  DEFAULT_STREAMING_ATTACHMENT_BUFFER_BYTES,
  type AudioEncodingConfig,
} from "../config";
import { pcmBytesToMs, msToSamples, samplesToMs } from "../../pcm-buffer";
import {
  AudioSessionRecorder,
  type AudioMember,
} from "../../audio-session-recorder";
import { audioSelections, type AudioInterval } from "../../audio-selections";
import {
  audioEncodingStack,
  type AudioEncodingDefaults,
} from "../../audio-compression";
import type { AudioMiddlewareStack } from "../../audio-middleware";

// Bounds on per-session observation state, independent of the attachment threshold.
const MAX_ROWS = 8192;
const MAX_EVENTS = 256;
const MAX_RANGES = 100_000;
const MAX_RECORDING_MS = 30 * 60 * 1000;
const SAMPLE_RATE = 24000;
// The OTel API shares its context key through Symbol.for, including across copies.
const OTEL_SPAN_KEY = Symbol.for("OpenTelemetry Context Key SPAN");
// SpeechEventType values.
const FINAL_TRANSCRIPT = 2;
// Voice audio is personal data, so each direction has its own explicit flag rather
// than the shared BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS, which also enables other media.
const CAPTURE_USER_AUDIO = "BRAINTRUST_CAPTURE_USER_AUDIO_ATTACHMENTS";
const CAPTURE_AGENT_AUDIO = "BRAINTRUST_CAPTURE_AGENT_AUDIO_ATTACHMENTS";
/** Speech compresses well as Opus, and Ogg is its standard file format. */
const AUDIO_DEFAULTS: AudioEncodingDefaults = {
  codec: { name: "opus" },
  container: { name: "ogg" },
};

// Native spans with a Braintrust name. Other session spans export as `livekit.<name>`.
const SPANS = new Map<string, { name: string; type: "task" | "llm" | "tool" }>([
  ["agent_session", { name: "session", type: "task" }],
  ["eou_wait", { name: "eou_wait", type: "task" }],
  ["user_turn", { name: "user_turn", type: "task" }],
  ["agent_turn", { name: "agent_turn", type: "task" }],
  ["user_speaking", { name: "user_speech", type: "task" }],
  ["agent_speaking", { name: "agent_speech", type: "task" }],
  ["llm_node", { name: "llm_response", type: "task" }],
  // A realtime response's framework wrapper; its `livekit.llm_response` child owns usage.
  ["realtime_inference", { name: "llm_response", type: "task" }],
  ["tts_node", { name: "tts", type: "task" }],
  ["function_tool", { name: "function_tool", type: "tool" }],
]);

const METRICS = {
  prompt_tokens: "gen_ai.usage.input_tokens",
  completion_tokens: "gen_ai.usage.output_tokens",
  completion_audio_tokens: "gen_ai.usage.audio.output_tokens",
  prompt_cached_tokens: "gen_ai.usage.cache_read.input_tokens",
  prompt_cache_creation_tokens: "gen_ai.usage.cache_write.input_tokens",
  completion_reasoning_tokens: "gen_ai.usage.reasoning.output_tokens",
  prompt_audio_tokens: "gen_ai.usage.audio.input_tokens",
  time_to_first_token: "contrib.livekit.response.ttft",
} as const;
// Native spans exported as `llm_response`.
const MODEL_RESPONSES = new Set(["llm_node", "realtime_inference"]);
// Native realtime usage and response identity, retained on the model span that owns them.
const REALTIME_USAGE_FIELDS = new Set([
  "contrib.livekit.realtime_model_metrics",
  "gen_ai.response.id",
]);

class LiveKitInstrumentationConsumer {
  public register(
    streamingAttachmentBufferBytes: number,
    audio?: false | AudioEncodingConfig,
  ): void {
    const tracing = new LiveKitTracing(
      streamingAttachmentBufferBytes,
      () =>
        audioEncodingStack(audio === false ? undefined : audio, AUDIO_DEFAULTS),
      audio !== false,
      audio === false ? undefined : audio,
    );
    const observeActive =
      <T>(fn: (span: LiveKitSpan) => T, options: TraceOptions) =>
      (span: LiveKitSpan) => {
        runInstrumentation(() => tracing.observeSpan(span, options));
        return tracing.scope(span, () => fn(span));
      };
    for (const kind of ["llm", "stt", "tts"] as const)
      livekitOpenAIChannels[kind].intercept((target, self, args) => {
        const service = Reflect.apply(target, self, args);
        runInstrumentation(() =>
          recordLiveKitOpenAIClient(
            service as ModelService,
            self as { prototype?: ModelService },
            args[0] as OpenAIAdapterOptions | undefined,
            kind,
          ),
        );
        return service;
      });
    livekitChannels.startSpan.intercept((target, self, args) => {
      const span = Reflect.apply(target, self, args);
      runInstrumentation(() => tracing.observeSpan(span, args[0]));
      return span;
    });
    livekitChannels.startActiveSpan.intercept((target, self, [fn, options]) =>
      Reflect.apply(target, self, [observeActive(fn, options), options]),
    );
    livekitChannels.startActiveSpanSync.intercept(
      (target, self, [fn, options]) =>
        Reflect.apply(target, self, [observeActive(fn, options), options]),
    );
    livekitChannels.model.intercept(
      (target, self, args, { kind, method, activity }) =>
        tracing.model(
          () => Reflect.apply(target, self, args),
          self as ModelService,
          kind,
          method,
          args,
          activity,
          target,
        ),
    );
    livekitChannels.modelEnqueue.intercept((target, self, args, { stream }) => {
      const result = Reflect.apply(target, self, args);
      runInstrumentation(() => tracing.modelEnqueue(stream, args[0]));
      return result;
    });
    livekitChannels.modelRun.intercept((target, self, args) =>
      tracing.modelRun(self as object, () => Reflect.apply(target, self, args)),
    );
    livekitChannels.start.intercept((target, self, args) =>
      tracing.scope((self as AgentSession).sessionSpan, () =>
        Reflect.apply(target, self, args),
      ),
    );
    livekitChannels.activity.intercept((target, self, args) => {
      runInstrumentation(() => wrapLiveKitModels(self as AgentActivity));
      const session = (self as AgentActivity).agentSession;
      runInstrumentation(() => tracing.output(session));
      return tracing.scope(session.sessionSpan, () =>
        Reflect.apply(target, self, args),
      );
    });
    livekitChannels.realtimeGeneration.intercept((target, self, args) => {
      runInstrumentation(() =>
        tracing.observeRealtimeUsage(self as AgentActivity, args[0]),
      );
      // The response's speech and tool calls are produced within its generation.
      return tracing.scope(args[0]?.inferenceSpan, () =>
        Reflect.apply(target, self, args),
      );
    });
    livekitChannels.pipeline.intercept((target, self, args) => {
      runInstrumentation(() => {
        wrapLiveKitModels(self as AgentActivity);
        tracing.output((self as AgentActivity).agentSession);
        tracing.reply(args[0]);
      });
      return tracing.scope(
        args[0].span,
        () => Reflect.apply(target, self, args),
        runInstrumentation(() => requestMetadata(args[0])) ?? {},
      );
    });
    livekitChannels.sessionEvent.intercept((target, self, args) => {
      const event = args[1];
      if (args[0] === "conversation_item_added" && isObject(event))
        runInstrumentation(() =>
          tracing.conversation(self as AgentSession, event.item as ChatMessage),
        );
      return Reflect.apply(target, self, args);
    });
    livekitChannels.input.intercept((target, self, args) => {
      runInstrumentation(() => tracing.input(self as AgentActivity, args[0]));
      return Reflect.apply(target, self, args);
    });
    livekitChannels.userTurn.intercept((target, self, args) => {
      runInstrumentation(() =>
        tracing.userTurn(self as AgentActivity, args[0]),
      );
      return Reflect.apply(target, self, args);
    });
    livekitChannels.speechStart.intercept((target, self, args) => {
      runInstrumentation(() => tracing.vadSpeech(self as AgentActivity));
      return tracing.scope(
        (self as AgentActivity).audioRecognition?.userTurnSpan,
        () => Reflect.apply(target, self, args),
      );
    });
    livekitChannels.stt.intercept((target, self, args) => {
      return tracing.processSTT(self as AudioRecognition, args[0], () =>
        tracing.scope((self as AudioRecognition).userTurnSpan, () =>
          Reflect.apply(target, self, args),
        ),
      );
    });
    livekitChannels.vadInference.intercept((target, self, args) => {
      runInstrumentation(() =>
        tracing.vadSpeech(self as AgentActivity, args[0]),
      );
      return Reflect.apply(target, self, args);
    });
    livekitChannels.speechEnd.intercept((target, self, args) => {
      const result = Reflect.apply(target, self, args);
      runInstrumentation(() =>
        tracing.speechEnd(self as AgentActivity, args[0]),
      );
      return result;
    });
    livekitChannels.recognitionClose.intercept((target, self, args) => {
      runInstrumentation(() =>
        tracing.recognitionClose(self as AudioRecognition),
      );
      return Reflect.apply(target, self, args);
    });
    livekitChannels.eouWait.intercept((target, self, args) => {
      const span = tracing.waitFactory(self as AudioRecognition, () =>
        Reflect.apply(target, self, args),
      );
      runInstrumentation(() =>
        tracing.eouWait(self as AudioRecognition, span, args[1]),
      );
      return span;
    });
    livekitChannels.eouEvaluation.intercept((target, self, args) => {
      const result = Reflect.apply(target, self, args);
      runInstrumentation(() => tracing.eouEvaluation(self as AudioRecognition));
      return result;
    });
    livekitChannels.eouEnd.intercept((target, self, args) => {
      runInstrumentation(() =>
        tracing.eouEnd(self as AudioRecognition, args[0], args[1]),
      );
      return Reflect.apply(target, self, args);
    });
    livekitChannels.userCompleted.intercept((target, self, args) =>
      tracing.scope(args[0].userTurnSpan, () =>
        Reflect.apply(target, self, args),
      ),
    );
    livekitChannels.jobContext.intercept((target, self, args) => {
      // Read the job context as LiveKit's own redaction does, without requiring one.
      tracing.jobContext ??= () =>
        Reflect.apply(target, self, [false]) as JobContext | undefined;
      return Reflect.apply(target, self, args);
    });
    livekitChannels.close.intercept((target, self, args) =>
      tracing.close(self as AgentSession, () =>
        Reflect.apply(target, self, args),
      ),
    );
  }
}

type Row = {
  privacy: { redacted: boolean; job?: JobContext };
  id: string;
  name: string;
  span: Span;
  /**
   * The `llm` child of a framework response wrapper. It owns the response's
   * usage, model identity, and native usage; the wrapper records only timing.
   * Realtime usage arrives on `realtime_inference`, or on a `realtime_metrics`
   * child when that span has already ended.
   */
  model?: Span;
  /** Set when this native span folds into an exported ancestor. */
  owner?: Row;
  parent?: Row;
  session: string;
  turn?: string;
  replyTo?: string;
  start: number;
  end?: number;
  ended: boolean;
  attributes: Map<string, unknown>;
  events: {
    name: string;
    time: number;
    attributes?: Record<string, unknown>;
  }[];
  status: { code: number; message?: string };
  /**
   * An interrupted playout of this speech came without the sink's transcript
   * of what was heard, so LiveKit's text for it may include unplayed words.
   */
  unheard?: boolean;
  /** A wait is canonical only with independently observed speech-end evidence. */
  speechEnd?: { at: number; source?: "vad" | "stt" };
  incomplete?: string;
  /** Explicit native resume time; retained even if diagnostic events hit their cap. */
  resumedAt?: number;
  recognitionClosing?: boolean;
  /** Present only once a native wait is associated with this pause. Seconds. */
  nativeWaitStart?: number;
  /** Observed wait completion when LiveKit skipped its native span. */
  waitOutcome?: string;
  /** Confirmed playout on the session timeline, for this speech's selections. */
  played?: AudioInterval[];
  messages?: Map<string, string | undefined>;
};
type SessionState = {
  root: Row;
  operations: Set<() => void>;
  /** Exported rows. Folded rows resolve through their owner. */
  rows: Map<string, Row>;
  rowLimitWarned: boolean;
  relationships: Relationships;
  speech: SpeechTracker;
  /** STT spans per user turn, for context links to the turn's message. */
  transcripts: Map<string, { span: Span; end: number }[]>;
  /** The session clock's epoch, shared with the audio session's timeline. */
  origin: number;
  /**
   * Whether LiveKit times user speech with a local VAD on the input audio. The
   * STT provider's speech events otherwise time it, as received over the network.
   */
  localVad?: boolean;
  /** Describes the session's audio, and records it when capture is enabled. */
  audio: AudioSessionRecorder;
  /** Captures audio into `audio`; only when attachment capture is enabled. */
  recording?: Recording;
  playback?: Playback;
  closing?: Promise<void>;
  closed: boolean;
};

// Native no-op spans all share one OTel ID. Keep our observation identity
// separately without altering the application's span context or provider.
const observedRows = new WeakMap<object, Row>();
const receiptTurns = new WeakMap<object, { turn?: Row }>();
const recognizedEvents = new WeakMap<
  object,
  { span: Span; parent: Row; continuous: boolean }
>();
const observedId = (span: LiveKitSpan | undefined) =>
  span && observedRows.get(span)?.id;

class LiveKitTracing {
  private modelChunks = new WeakMap<object, (value: unknown) => void>();
  modelEnqueue(worker: object, value: unknown): void {
    this.modelChunks.get(worker)?.(value);
  }
  private modelWorkers = new WeakMap<object, <T>(call: () => T) => T>();
  modelRun<T>(worker: object, call: () => T): T {
    const trace = this.modelWorkers.get(worker);
    return trace ? trace(call) : call();
  }
  // No-op OTel spans still need parent propagation across LiveKit's async work.
  // `inference` is shared by a scope and its unobserved children; it holds the
  // latest model response started there, which generated later speech.
  private context = iso.newAsyncLocalStorage<{
    native: LiveKitSpan;
    row?: Row;
    inference: { model?: Row; tts?: Row[]; speaking?: Row };
    /** Tool configuration of the enclosing pipeline reply, for its llm spans. */
    request?: Record<string, unknown>;
  }>();
  readonly sessions = new Map<string, SessionState>();
  /** LiveKit's current job context, which carries its project redaction setting. */
  jobContext?: () => JobContext | undefined;
  // Callbacks already handed to LiveKit can outlive interceptor unsubscription.
  private disabled = false;
  private speechEnds = new WeakMap<
    AudioRecognition,
    { source: "vad" } | { at: number; source?: "stt" }
  >();
  // processSTTEvent synchronously calls onEndOfSpeech with a synthetic VAD event.
  private processingSTT = new WeakMap<
    AudioRecognition,
    { waits: Map<LiveKitSpan, EouWaitOptions>; evaluated: boolean }
  >();
  private pauses = new WeakMap<AudioRecognition, Row>();
  private realtimeActivities = new WeakMap<RealtimeLLMSession, AgentActivity>();
  private creatingWait = iso.newAsyncLocalStorage<AudioRecognition>();

  constructor(
    private streamingAttachmentBufferBytes: number,
    private audioMiddleware?: () => AudioMiddlewareStack,
    private captureAudio = true,
    private audioConfig?: AudioEncodingConfig,
  ) {}

  private rowOf(span: LiveKitSpan | undefined): Row | undefined {
    const row = span && observedRows.get(span);
    return row &&
      this.sessions.get(row.session)?.rows.has((row.owner ?? row).id)
      ? row
      : undefined;
  }
  /**
   * The session's audio recorder. Audio is recorded only when capture is
   * enabled; each segment uploads as an attachment on the session span.
   */
  private audioSession(
    span: Span,
    origin: number,
    capturing: boolean,
    allowed: () => boolean = () => true,
  ): AudioSessionRecorder {
    // Each recording builds its own stack, so plugin state is never shared.
    let middleware: AudioMiddlewareStack = [];
    let failed = false;
    if (capturing)
      try {
        middleware = this.audioMiddleware?.() ?? [];
      } catch (error) {
        failed = true;
        debugLogger.notice.warn(
          "LiveKit audio middleware failed to start.",
          error,
        );
      }
    const audio = new AudioSessionRecorder({
      origin,
      sources: SOURCES,
      ...(capturing && {
        audio: {
          sampleRate: SAMPLE_RATE,
          segmentBytes: this.streamingAttachmentBufferBytes,
          maxDurationMs: MAX_RECORDING_MS,
          middleware,
        },
      }),
      onFile: async ({ id, data, mimeType, metadata }) => {
        if (!allowed()) return;
        if (!data || !mimeType) return span.log({ metadata });
        const attachment = new Attachment({
          data: data.slice().buffer,
          filename: `${id}.${fileExtension(mimeType)}`,
          contentType: mimeType,
        });
        const status = await attachment.upload();
        if (status.upload_status !== "done")
          throw new Error(status.error_message ?? "attachment_upload_failed");
        // The file and the entry that describes it land in one write.
        span.log({
          input: { audio: { [id]: attachment.reference } },
          metadata,
        });
      },
    });
    if (failed) audio.stop("recording_transform_failed");
    return audio;
  }

  private sessionOf(session: AgentSession): SessionState | undefined {
    return this.sessions.get(this.rowOf(session.sessionSpan)?.id ?? "");
  }

  observeRealtimeUsage(
    activity: AgentActivity,
    { span, inferenceSpan }: RealtimeGenerationOptions,
  ): void {
    const realtime = activity.realtimeLLMSession;
    if (
      !realtime ||
      typeof realtime.on !== "function" ||
      !this.sessionOf(activity.agentSession)
    )
      return;
    this.observeSpan(inferenceSpan, {
      name: "realtime_inference",
      context: { getValue: () => span },
    });
    if (!this.realtimeActivities.has(realtime)) {
      // The normalized LiveKit metric defaults a missing audio count to zero.
      realtime.on("openai_server_event_received", (event) =>
        runInstrumentation(() => this.realtimeUsage(realtime, event)),
      );
    }
    this.realtimeActivities.set(realtime, activity);
  }

  private realtimeUsage(realtime: RealtimeLLMSession, event: unknown): void {
    if (this.disabled || !isObject(event) || event.type !== "response.done")
      return;
    const response = event.response;
    if (!isObject(response) || typeof response.id !== "string") return;
    const usage = response.usage;
    const input = isObject(usage) ? usage.input_token_details : undefined;
    const cache = isObject(input) ? input.cached_tokens_details : undefined;
    const audio =
      isObject(cache) && Object.hasOwn(cache, "audio_tokens")
        ? cache.audio_tokens
        : undefined;
    if (typeof audio !== "number" || !Number.isFinite(audio) || audio < 0)
      return;

    // LiveKit emits the raw event before the normalized metric consumes this mapping.
    const activity = this.realtimeActivities.get(realtime);
    const row = this.rowOf(activity?.realtimeSpans?.get(response.id));
    if (row?.name === "realtime_inference")
      row.model?.log({ metrics: { prompt_cached_audio_tokens: audio } });
  }

  /** Observe LiveKit's span API without installing or changing an OTel provider. */
  observeSpan(span: LiveKitSpan, options: TraceOptions): void {
    if (this.disabled || observedRows.has(span)) return;
    // LiveKit passes explicit OTel contexts for long-lived session/turn spans.
    const parent =
      (options.context?.getValue(OTEL_SPAN_KEY) as LiveKitSpan | undefined) ??
      this.context.getStore()?.native;
    // LiveKit's span processors stamp its session metadata when a span starts.
    // Honor its redaction flag before starting publishes any of the span's content.
    const stamped = span.attributes?.[REDACTION_ENABLED] === true;
    const recognition = this.creatingWait.getStore();
    const pause = recognition && this.pauses.get(recognition);
    // A transcript-delayed pause may already have an exported row. Associate
    // the native span before observing its children, without exporting a duplicate.
    const pending =
      options.name === "eou_wait" &&
      pause &&
      !pause.ended &&
      pause.nativeWaitStart === undefined
        ? pause
        : undefined;
    const row =
      pending ??
      this.start(
        stamped
          ? {
              ...options,
              attributes: { ...options.attributes, [REDACTION_ENABLED]: true },
            }
          : options,
        this.rowOf(parent),
      );
    if (!row) return;
    if (options.name === "eou_wait") {
      row.nativeWaitStart = spanTimeSeconds(options.startTime);
      if (pending) {
        for (const [key, value] of Object.entries(options.attributes ?? {}))
          row.attributes.set(key, value);
        if (stamped) row.attributes.set(REDACTION_ENABLED, true);
      }
    }
    observedRows.set(span, row);
    this.observeRedaction(row);
    // Only cascade model requests contribute usage to their exported owner.
    if (
      row.owner &&
      row.name === "llm_request" &&
      row.owner.name !== "llm_node"
    )
      return;
    const finish = () => this.end(row);
    const piiAllowed = () => this.piiAllowed(row);
    const observeRedaction = () => this.observeRedaction(row);
    const {
      isRecording,
      recordException,
      setAttribute,
      setAttributes,
      setStatus,
      addEvent,
      end,
    } = span;
    Object.assign(span, {
      // LiveKit only produces content and metrics for recording spans. Record its
      // lifecycle locally even when its OTel provider is a no-op or samples it out.
      isRecording(this: LiveKitSpan) {
        return !row.ended || isRecording.call(this);
      },
      recordException(this: LiveKitSpan, error: unknown, time?: SpanTime) {
        recordException.call(this, error, time);
        if (!row.ended) {
          const logged = {
            error: piiAllowed() ? error : REDACTED_EXCEPTION_MESSAGE,
          };
          row.span.log(logged);
          // A failed model request is also visible on the model span.
          row.model?.log(logged);
        }
      },
      setAttribute(this: LiveKitSpan, key: string, value: unknown) {
        const result = setAttribute.call(this, key, value);
        if (!row.ended) {
          row.attributes.set(key, value);
          observeRedaction();
        }
        return result;
      },
      setAttributes(this: LiveKitSpan, attributes: Record<string, unknown>) {
        const result = setAttributes.call(this, attributes);
        if (!row.ended) {
          for (const [key, value] of Object.entries(attributes))
            row.attributes.set(key, value);
          observeRedaction();
        }
        return result;
      },
      setStatus(this: LiveKitSpan, status: { code: number; message?: string }) {
        const result = setStatus.call(this, status);
        if (!row.ended) row.status = { ...status };
        return result;
      },
      addEvent(
        this: LiveKitSpan,
        name: string,
        attributesOrTime?: Record<string, unknown> | SpanTime,
        time?: SpanTime,
      ) {
        const result = addEvent.call(this, name, attributesOrTime, time);
        if (!row.ended) {
          const attributes =
            isObject(attributesOrTime) && !(attributesOrTime instanceof Date)
              ? attributesOrTime
              : undefined;
          const at =
            time ?? (attributes ? undefined : (attributesOrTime as SpanTime));
          if (
            row.name === "eou_wait" &&
            name === "user_resumed" &&
            at !== undefined
          )
            row.resumedAt = spanTimeSeconds(at);
          if (row.events.length < MAX_EVENTS)
            row.events.push({
              name,
              attributes,
              time: spanTimeSeconds(at),
            });
        }
        return result;
      },
      end(this: LiveKitSpan, time?: SpanTime) {
        const result = end.call(this, time);
        if (!row.ended) {
          row.ended = true;
          row.end = spanTimeSeconds(time);
          runInstrumentation(finish);
        }
        return result;
      },
    });
  }

  private start(options: TraceOptions, parent?: Row): Row | undefined {
    const name = options.name;
    const parentState = parent && this.sessions.get(parent.session);
    if (name !== "agent_session") {
      if (!parentState) return;
      if (parentState.rows.size >= MAX_ROWS) {
        if (!parentState.rowLimitWarned)
          debugLogger.warn(
            "LiveKit session exceeded its span limit; later native spans are not traced.",
          );
        parentState.rowLimitWarned = true;
        return;
      }
    }
    // A native wait can start at notification time when no speech-end anchor exists.
    // Retain it as a framework diagnostic until evidence permits normalization at end.
    if (name === "eou_wait" && parentState) {
      const turn = parentState.rows.get(parent?.turn ?? "");
      parent = turn?.name === "user_turn" ? turn : parentState.root;
    }
    const kind = (name === "eou_wait" ? undefined : SPANS.get(name)) ?? {
      name: `livekit.${name}`,
      type: "task" as const,
    };
    const start = spanTimeSeconds(options.startTime);
    // Fold cascade requests and delayed realtime usage into their model spans.
    // Cascade attempts (llm_request_run) still export to show retries and failures.
    const owner =
      name === "llm_request"
        ? (parent!.owner ?? parent!)
        : name === "realtime_metrics" && parent?.name === "realtime_inference"
          ? parent
          : undefined;
    const args =
      !owner &&
      withSpanInstrumentationName(
        { name: kind.name, type: kind.type, startTime: start },
        INSTRUMENTATION_NAMES.LIVEKIT,
      );
    const id = uuidv4();
    // Keep our own data, without retaining LiveKit's span or historical chat context.
    const row: Row = {
      privacy: parent?.privacy ?? {
        redacted: options.attributes?.[REDACTION_ENABLED] === true,
        job: this.jobContext?.(),
      },
      id,
      name,
      span: !args
        ? owner!.span
        : withInstrumentationContentPolicy(
            this.policy(() => row),
            () => (parent ? parent.span.startSpan(args) : startSpan(args)),
          ),
      owner,
      parent,
      session: name === "agent_session" ? id : parent!.session,
      turn: name === "user_turn" || name === "agent_turn" ? id : parent?.turn,
      replyTo: parent?.replyTo,
      start,
      ended: false,
      attributes: new Map(Object.entries(options.attributes ?? {})),
      events: [],
      status: { code: 0 },
    };
    if (name === "realtime_inference" && args)
      row.model = withInstrumentationContentPolicy(
        this.policy(() => row),
        () =>
          row.span.startSpan(
            withSpanInstrumentationName(
              {
                name: "livekit.llm_response",
                type: "llm" as const,
                startTime: start,
              },
              INSTRUMENTATION_NAMES.LIVEKIT,
            ),
          ),
      );
    if (name === "agent_session") {
      const rows = new Map<string, Row>();
      const relationships = new Relationships();
      const captures = {
        input:
          this.captureAudio &&
          _internalAttachmentCapturePermitted() &&
          isEnvFlagEnabled(CAPTURE_USER_AUDIO),
        output:
          this.captureAudio &&
          _internalAttachmentCapturePermitted() &&
          isEnvFlagEnabled(CAPTURE_AGENT_AUDIO),
      };
      const capturing = captures.input || captures.output;
      const origin = Date.now();
      const audio = this.audioSession(row.span, origin, capturing, () =>
        this.piiAllowed(row),
      );
      row.span.log({
        metadata: audio.session(),
      });
      const transcripts: SessionState["transcripts"] = new Map();
      this.sessions.set(id, {
        root: row,
        operations: new Set(),
        rows,
        rowLimitWarned: false,
        relationships,
        speech: new SpeechTracker(relationships, (turn) =>
          (transcripts.get(turn) ?? []).map((t) => t.span),
        ),
        transcripts,
        origin,
        audio,
        recording: capturing
          ? new Recording(audio, origin, captures, () => this.piiAllowed(row))
          : undefined,
        closed: false,
      });
    }
    if (owner) return row;
    const state = this.sessions.get(row.session)!;
    state.rows.set(id, row);
    if (name === "agent_speaking") {
      row.span.log({ metadata: { "audio.source_id": "agent-output" } });
      state.playback?.speechStarted(id);
    }
    const scope = this.context.getStore();
    if (name === "llm_node" && scope) {
      scope.inference.model = row;
      if (scope.request)
        row.span.log({
          metadata: this.piiAllowed(row)
            ? scope.request
            : // LiveKit treats tool definitions as PII; the choice is configuration.
              { tool_choice: scope.request.tool_choice },
        });
    }
    // Played audio comes from every synthesis in the reply (one per segment
    // when the app splits its text), otherwise directly from its model
    // response; synthesis comes from the model response.
    const inference = scope?.inference;
    if (inference && name === "tts_node") {
      (inference.tts ??= []).push(row);
      if (inference.model)
        state.relationships.link(
          row.span,
          inference.model.span,
          "generated_by",
        );
      // A later segment of speech that is already playing.
      if (inference.speaking)
        state.relationships.link(
          inference.speaking.span,
          row.span,
          "generated_by",
        );
    }
    if (inference && name === "agent_speaking") {
      inference.speaking = row;
      for (const generator of inference.tts ??
        (inference.model ? [inference.model] : []))
        state.relationships.link(row.span, generator.span, "generated_by");
    }
    const current = scope?.row?.session === row.session ? scope.row : undefined;
    if (
      name === "function_tool" &&
      current &&
      MODEL_RESPONSES.has(current.name)
    )
      state.relationships.link(row.span, current.span, "requested_by");
    if (name === "agent_turn" && current?.name === "user_turn")
      row.replyTo = current.span.spanId;
    if (row.turn || row.replyTo)
      row.span.log({
        metadata: {
          ...(row.turn
            ? { "turn.id": state.rows.get(row.turn)?.span.spanId }
            : {}),
          ...(row.replyTo ? { "turn.reply_to": row.replyTo } : {}),
        },
      });
    return row;
  }

  private end(row: Row): void {
    // Native close() also labels an undecided wait "dropped". Teardown alone
    // establishes no abandonment; preserve that outcome only as a diagnostic.
    if (
      row.recognitionClosing &&
      row.attributes.get("lk.eou.outcome") === "dropped"
    ) {
      row.incomplete = "recognition_closed";
      row.span.log({
        metadata: {
          "contrib.livekit.incomplete": true,
          "contrib.livekit.termination": row.incomplete,
        },
      });
    }
    // Native identities resolve links in memory; only redacted values are logged.
    const identities = nativeFields(row.attributes);
    const native = this.redact(row);
    const attrs = nativeFields(native);
    const events = this.redactEvents(row);
    if (row.status.message && !this.piiAllowed(row))
      row.status = { ...row.status, message: REDACTED_EXCEPTION_MESSAGE };
    const state = this.sessions.get(row.session);
    if (!row.owner) {
      if (row.model) {
        row.model.log({ ...modelEvent(attrs), ...statusError(row) });
        row.model.end({ endTime: row.end });
      }
      row.span.log(endEvent(row, attrs, events));
      if (state && row.name === "eou_wait") {
        const wait = this.waitEvent(row, native);
        if (wait) row.span.log(wait);
      }
      if (state)
        state.relationships.batch(row.span, () =>
          correlate(row, identities, state.relationships),
        );
      if (state && row.name === "user_speaking")
        row.span.log({
          metadata: {
            "audio.source_id": "session-input",
            ...participantIds(state, native),
            ...(state.localVad && row.end !== undefined
              ? userSelections(state, row.start * 1000, row.end * 1000)
              : {}),
          },
        });
      if (state && row.name === "agent_speaking")
        row.span.log({ metadata: participantIds(state, native) });
      row.span.end({ endTime: this.waitEnd(row) ?? row.end });
    } else if (row.name === "realtime_metrics") {
      // Late reports belong to the model span that incurred the usage.
      row.owner.model?.log(modelEvent(attrs));
    }
    row.attributes = new Map();
    row.events = [];
    if (row.name === "agent_session") void this.closeSession(row.id);
    if (
      state?.closed &&
      (!row.incomplete || row.incomplete === "recognition_closed")
    )
      this.clearSession(row.session);
  }

  /**
   * Whether LiveKit's configuration allows PII in a row's telemetry: neither
   * the environment, the job, nor LiveKit's redaction flag on the row's span or
   * session disallows it.
   */
  private piiAllowed(row: Row): boolean {
    return (
      row.attributes.get(REDACTION_ENABLED) !== true &&
      !row.privacy.redacted &&
      livekitPiiAllowed(row.privacy.job)
    );
  }

  /** Remembers LiveKit's redaction flag for the session, once a span carries it. */
  private observeRedaction(row: Row): void {
    if (row.attributes.get(REDACTION_ENABLED) === true)
      row.privacy.redacted = true;
  }

  /** Native attributes as LiveKit would export them: without PII when it's not allowed. */
  private redact(row: Row): Map<string, unknown> {
    return this.piiAllowed(row) ? row.attributes : withoutPii(row.attributes);
  }

  private redactEvents(row: Row): Row["events"] {
    const { events } = row;
    if (this.piiAllowed(row)) return events;
    return events
      .filter((event) => !isPiiEvent(event.name))
      .map((event) => ({
        ...event,
        ...(event.attributes && {
          attributes: Object.fromEntries(
            withoutPii(Object.entries(event.attributes)),
          ),
        }),
      }));
  }

  /** Invalidate pause evidence before VAD writes a speech-activity clock value. */
  vadSpeech(activity: AgentActivity, event?: VadInferenceEvent): void {
    if (activity.audioRecognition && (!event || event.rawAccumulatedSpeech > 0))
      this.speechEnds.delete(activity.audioRecognition);
  }

  /**
   * In 1.9.1/1.10.0 the VAD loop writes its corrected lastSpeakingTime immediately
   * after this callback. Keep provenance, then read that exact value at the wait
   * factory. STT and VAD speech-activity writes invalidate or replace it below.
   */
  speechEnd(activity: AgentActivity, event?: SpeechEndEvent): void {
    const recognition = activity.audioRecognition;
    if (!recognition || this.processingSTT.has(recognition)) return;
    this.speechEnds.delete(recognition);
    if (
      !event ||
      event.type !== 2 ||
      !Number.isFinite(event.silenceDuration) ||
      event.silenceDuration < 0 ||
      !Number.isFinite(event.inferenceDuration) ||
      event.inferenceDuration < 0
    )
      return;
    this.speechEnds.set(recognition, { source: "vad" });
  }

  processSTT<T>(
    recognition: AudioRecognition,
    event: SpeechEvent,
    fn: () => T,
  ): T {
    // Manual wrapping can surround an already transformed method. Observe the
    // outer invocation once; its synchronous callback owns provenance tracking.
    if (this.processingSTT.has(recognition)) return fn();
    runInstrumentation(() => this.stt(recognition, event));
    const observation = runInstrumentation(() => {
      const alternative = event.alternatives?.[0];
      // Match the supported framework's assignment conditions, including explicit
      // STT timestamps taking precedence over VAD only in STT turn detection.
      const hasTime =
        event.speechEndTime !== undefined ||
        (alternative?.endTime !== undefined &&
          alternative.endTime > 0 &&
          recognition.inputStartedAt !== undefined);
      const updates =
        event.type === 0
          ? recognition.turnDetectionMode === "stt"
          : event.type === 3
            ? recognition.turnDetectionMode === "stt"
            : (event.type === 2 || event.type === 5) &&
              !!alternative?.text &&
              (recognition.vad === undefined ||
                recognition.lastSpeakingTime === undefined ||
                (recognition.turnDetectionMode === "stt" && hasTime));
      const at =
        event.speechEndTime ??
        (alternative?.endTime !== undefined &&
        alternative.endTime > 0 &&
        recognition.inputStartedAt !== undefined
          ? recognition.inputStartedAt + alternative.endTime * 1000
          : undefined);
      // StreamAdapter can supply a VAD-derived speechEndTime on STT events.
      // That absolute timestamp is a valid anchor, but its origin is unknown
      // here. Only an unaugmented provider-relative end establishes STT origin.
      const source =
        event.speechEndTime === undefined ? ("stt" as const) : undefined;
      return { updates, at, source };
    });
    const invocation = {
      waits: new Map<LiveKitSpan, EouWaitOptions>(),
      evaluated: false,
    };
    this.processingSTT.set(recognition, invocation);
    let completed = false;
    try {
      const result = fn();
      completed = true;
      return result;
    } finally {
      this.processingSTT.delete(recognition);
      runInstrumentation(() => {
        if (!completed) {
          this.speechEnds.delete(recognition);
          return;
        }
        if (observation?.updates) {
          this.speechEnds.delete(recognition);
          // START_OF_SPEECH sets a clock value, but does not observe speech end.
          const { at } = observation;
          // Reject the framework's notification-time and future-clock fallbacks.
          if (
            event.type !== 0 &&
            validSpeechEnd(at) &&
            recognition.lastSpeakingTime === at
          )
            this.speechEnds.set(recognition, {
              at,
              source: observation.source,
            });
        }
        // 1.9.1 creates the native wait synchronously inside processSTTEvent;
        // 1.10.0 defers creation. Trust the anchor only after the callback adopts it.
        for (const [span, options] of invocation.waits)
          this.eouWait(recognition, span, options);
        if (invocation.evaluated) this.eouEvaluation(recognition);
      });
    }
  }

  recognitionClose(recognition: AudioRecognition): void {
    const row =
      this.rowOf(recognition.eouWaitSpan) ?? this.pauses.get(recognition);
    if (row && !row.ended) row.recognitionClosing = true;
  }

  waitFactory<T>(recognition: AudioRecognition, fn: () => T): T {
    return this.creatingWait.run(recognition, fn);
  }

  /** Observe the framework's actual no-transcript guard, after its VAD clock write. */
  eouEvaluation(recognition: AudioRecognition): void {
    const invocation = this.processingSTT.get(recognition);
    if (invocation) {
      invocation.evaluated = true;
      return;
    }
    const pause = this.pauses.get(recognition);
    if (
      recognition.closed ||
      (pause && !pause.ended) ||
      recognition.eouWaitSpan?.isRecording() ||
      !recognition.stt ||
      recognition.audioTranscript !== "" ||
      recognition.turnDetectionMode === "manual"
    )
      return;
    // 1.10.0 allows a first evaluation to flush a manual-flush STT pipeline.
    // That path did not take the missing-transcript guard; let its native factory run.
    if (
      recognition.vadBaseTurnDetection &&
      recognition.sttPipeline?.manualFlush === true &&
      !recognition.sttFlushRequested
    )
      return;
    const at = recognition.lastSpeakingTime;
    const evidence = this.speechEnds.get(recognition);
    if (
      !validSpeechEnd(at) ||
      !evidence ||
      (evidence.source !== "vad" && evidence.at !== at)
    )
      return;
    const parent =
      this.openTurn(recognition) ??
      this.rowOf(
        recognition.rootSpanContext?.getValue(OTEL_SPAN_KEY) as
          | LiveKitSpan
          | undefined,
      );
    const row = this.start({ name: "eou_wait", startTime: at }, parent);
    if (!row) return;
    row.speechEnd = { at, source: evidence.source };
    row.span.log({
      metadata: { "contrib.livekit.eou.transcription_pending": true },
    });
    this.pauses.set(recognition, row);
  }

  /** Native endEouWaitSpan is called on resume/abandonment even without a native wait. */
  eouEnd(
    recognition: AudioRecognition,
    outcome: string,
    endTime?: number,
  ): void {
    const row = this.pauses.get(recognition);
    if (!row || row.ended || row.nativeWaitStart !== undefined) return;
    row.ended = true;
    row.end = (endTime ?? Date.now()) / 1000;
    if (row.recognitionClosing || recognition.closed) {
      row.incomplete = "recognition_closed";
      row.span.log({
        metadata: {
          "contrib.livekit.incomplete": true,
          "contrib.livekit.termination": row.incomplete,
        },
      });
    } else {
      row.waitOutcome = outcome;
      if (outcome === "user_resumed") row.resumedAt = row.end;
    }
    this.end(row);
  }

  /** Called after ensureEouWaitSpan: rearms update evidence on the same row. */
  eouWait(
    recognition: AudioRecognition,
    span: LiveKitSpan,
    options: EouWaitOptions,
  ): void {
    const row = this.rowOf(span);
    if (!row || row.ended || row.name !== "eou_wait") return;
    this.pauses.set(recognition, row);
    this.processingSTT.get(recognition)?.waits.set(span, options);
    row.recognitionClosing ||= recognition.closed === true;
    const evidence = this.speechEnds.get(recognition);
    const state = this.sessions.get(row.session)!;
    const turn = state.rows.get(row.turn ?? "");
    if (turn)
      row.span.log({ metadata: participantIds(state, turn.attributes) });
    row.speechEnd =
      validSpeechEnd(options.lastSpeakingTime) &&
      evidence &&
      (evidence.source === "vad" || evidence.at === options.lastSpeakingTime)
        ? { at: options.lastSpeakingTime, source: evidence.source }
        : undefined;
  }

  private waitEnd(row: Row): number | undefined {
    if (row.name !== "eou_wait" || !row.speechEnd) return;
    const start = row.speechEnd.at / 1000;
    if (row.end === undefined || !Number.isFinite(row.end) || row.end < start)
      return;
    if (
      !row.incomplete &&
      (row.waitOutcome ?? row.attributes.get("lk.eou.outcome")) ===
        "user_resumed"
    ) {
      const resumed = row.resumedAt;
      return resumed !== undefined &&
        Number.isFinite(resumed) &&
        resumed >= start &&
        resumed <= row.end
        ? resumed
        : undefined;
    }
    return row.end;
  }

  private waitEvent(row: Row, native: Map<string, unknown>) {
    // waitEnd needs the native outcome even after the row's attributes are released.
    const outcome = row.waitOutcome ?? native.get("lk.eou.outcome");
    const end = this.waitEnd(row);
    if (end === undefined || !row.speechEnd)
      return {
        metadata: {
          "contrib.livekit.eou.canonical_omitted": !row.speechEnd
            ? "unobserved_speech_end"
            : "unobserved_wait_end",
        },
      };
    const state = this.sessions.get(row.session)!;
    const turn = state.rows.get(row.turn ?? "");
    return {
      span_attributes: SPANS.get("eou_wait")!,
      metrics: { start: row.speechEnd.at / 1000 },
      metadata: {
        "audio.source_id": "session-input",
        ...participantIds(
          state,
          turn?.name === "user_turn" ? turn.attributes : native,
        ),
        ...(row.speechEnd.source
          ? { "eou.speech_end_source": row.speechEnd.source }
          : {}),
        ...(!row.incomplete &&
        ["committed", "user_resumed", "dropped"].includes(outcome as string)
          ? { "eou.outcome": outcome }
          : {}),
        ...(row.nativeWaitStart !== undefined
          ? {
              "contrib.livekit.eou.native_start_unix_ms":
                row.nativeWaitStart * 1000,
              "contrib.livekit.eou.native_end_unix_ms": row.end! * 1000,
            }
          : {}),
      },
    };
  }

  scope<T>(
    native: LiveKitSpan | undefined,
    fn: () => T,
    request?: Record<string, unknown>,
  ): T {
    if (!native) return fn();
    const found = this.rowOf(native);
    // Unobserved spans keep parenting local but inherit the enclosing session row.
    const outer = this.context.getStore();
    const row = found ? (found.owner ?? found) : outer?.row;
    // A model response starts its own inference; its synthesis belongs to the reply's.
    const inference =
      found && found.name !== "tts_node"
        ? { model: MODEL_RESPONSES.has(found.name) ? found : undefined }
        : (outer?.inference ?? (found ? { tts: [found] } : {}));
    return this.context.run(
      { native, row, inference, request: request ?? outer?.request },
      () =>
        found
          ? withInstrumentationContentPolicy(
              this.policy(() => row!),
              () => withCurrent(this.operationParent(row!).span, fn),
            )
          : fn(),
    );
  }

  private operationParent(row: Row): Row {
    let parent = row.owner ?? row;
    while (
      parent.parent &&
      [
        "llm_request",
        "llm_request_run",
        "tts_request",
        "tts_request_run",
      ].includes(parent.name)
    )
      parent = parent.parent.owner ?? parent.parent;
    return parent;
  }

  private policy(row: () => Row): InstrumentationContentPolicy {
    return {
      allowed: () => this.piiAllowed(row()),
      filterFramework: (data) => {
        const { input: _input, output: _output, error: _error, ...safe } = data;
        if (data.error !== undefined) safe.error = REDACTED_EXCEPTION_MESSAGE;
        if (isObject(data.metadata)) {
          const metadata = Object.fromEntries(
            Object.entries(data.metadata).filter(
              ([key]) =>
                ![
                  "audio.participants",
                  "audio.speakers",
                  "audio.participant_ids",
                  "audio.speaker_ids",
                  "tools",
                  "tool_choice",
                ].includes(key),
            ),
          );
          // Native fields use their contributed namespace at this point.
          safe.metadata = Object.fromEntries(
            withoutPii(
              Object.entries(metadata).map(([key, value]) => [
                key.replace(/^contrib\.livekit\./, "lk."),
                value,
              ]),
            ),
          ) as Record<string, unknown>;
          safe.metadata = Object.fromEntries(
            Object.entries(safe.metadata as Record<string, unknown>).map(
              ([key, value]) => [
                key.replace(/^lk\./, "contrib.livekit."),
                value,
              ],
            ),
          );
          const events = (safe.metadata as Record<string, unknown>)[
            "contrib.livekit.events"
          ];
          if (Array.isArray(events))
            (safe.metadata as Record<string, unknown>)[
              "contrib.livekit.events"
            ] = events
              .filter((ev) => !isPiiEvent(ev.name))
              .map((ev) => ({
                ...ev,
                ...(ev.attributes
                  ? {
                      attributes: Object.fromEntries(
                        withoutPii(Object.entries(ev.attributes)),
                      ),
                    }
                  : {}),
              }));
          delete (safe.metadata as Record<string, unknown>)[
            "contrib.livekit.playback_events"
          ];
        }
        return safe;
      },
    };
  }

  /** Service execution, before provider work; independent of provider activation. */
  model<T>(
    call: () => T,
    service: ModelService,
    kind: "llm" | "stt" | "tts",
    method: string,
    args: unknown[],
    activity: AgentActivity,
    implementation?: (...args: unknown[]) => unknown,
  ): T {
    // A model service may be shared by multiple activities. Its idempotent
    // method wrapper retains the first activity; the live operation scope is
    // authoritative when a different session is executing it.
    const outer = this.context.getStore()?.row;
    const activityState = this.sessionOf(activity.agentSession);
    const state =
      (outer ? this.sessions.get(outer.session) : undefined) ?? activityState;
    if (!state || state.closed || isAutoInstrumentationSuppressed())
      return call();
    const nativeParent =
      outer?.session === state.root.id
        ? this.operationParent(outer)
        : state.root;
    const recognition =
      state === activityState ? activity.audioRecognition : undefined;
    // A recognition stream spans the listening session, potentially many turns.
    // Discrete recognize() requests retain their framework task wrapper.
    const sessionModel = kind === "stt" && method === "stream";
    const sttTask = kind === "stt" && !sessionModel;
    const parent = sessionModel
      ? state.root
      : kind === "stt"
        ? (this.openTurn(recognition ?? {}) ?? nativeParent)
        : nativeParent;
    const wrapper = sttTask
      ? withInstrumentationContentPolicy(
          this.policy(() => parent),
          () =>
            parent.span.startSpan(
              withSpanInstrumentationName(
                { name: "stt", type: "task" as const },
                INSTRUMENTATION_NAMES.LIVEKIT,
              ),
            ),
        )
      : parent.span;
    const run = <R>(fn: () => R) =>
      withInstrumentationContentPolicy(
        this.policy(() => parent),
        () => withCurrent(wrapper, fn),
      );
    let started = Date.now() / 1000;
    let model: Span | undefined;
    let modelEnded = false;
    let attempts = 0;
    let ended = false;
    let text = kind === "tts" && typeof args[0] === "string" ? args[0] : "";
    let transcript = "";
    let first = false;
    const recognitionTokens: Record<string, number> = {};
    const audio: Blob[] = [];
    let audioBytes = 0;
    let audioOffset = 0;
    let audioFormat: { sampleRate: number; channels: number } | undefined;
    const mediaParts: unknown[] = [];
    const mediaSegments: unknown[] = [];
    const calls = new Map<string, NonNullable<Message["tool_calls"]>[number]>();
    const audioPermitted = run(() => _internalAttachmentCapturePermitted());
    const capture = () =>
      !sessionModel &&
      this.captureAudio &&
      audioPermitted &&
      this.piiAllowed(parent) &&
      isEnvFlagEnabled(
        kind === "stt" ? CAPTURE_USER_AUDIO : CAPTURE_AGENT_AUDIO,
      );
    const metadata = {
      ...(runInstrumentation(() => ({
        model: service.model,
        provider: service.provider,
      })) ?? {}),
      ...(sessionModel
        ? { "audio.scope": "session", "audio.source_id": "session-input" }
        : {}),
    };
    const flushAudio = () => {
      if (!audioBytes || !audioFormat || !model) return;
      if (capture()) {
        const filename = `${kind === "stt" ? "input" : "speech"}-${mediaParts.length}.pcm`;
        mediaParts.push({
          type: "file",
          file: {
            filename,
            byte_size: audioBytes,
            file_data: audioAttachment(
              new Blob(audio, { type: "audio/pcm" }),
              filename,
              this.audioConfig,
              {
                sampleRate: audioFormat.sampleRate,
                channels: audioFormat.channels,
              },
            ),
          },
        });
        mediaSegments.push({
          content_index: mediaParts.length - 1,
          byte_offset: audioOffset,
          sample_rate_hz: audioFormat.sampleRate,
          channel_count: audioFormat.channels,
          sample_format: "s16le",
        });
        model.log({
          ...(kind === "stt"
            ? { input: { operation: "transcribe", content: [...mediaParts] } }
            : { output: { content: [...mediaParts] } }),
          metadata: { "contrib.livekit.audio.segments": [...mediaSegments] },
        });
      }
      audioOffset += audioBytes;
      audioBytes = 0;
      audio.length = 0;
    };
    const capturePcm = (frame: AudioFrame) => {
      if (
        !model ||
        !capture() ||
        !(frame?.data instanceof Int16Array) ||
        !frame.data.length
      )
        return;
      if (
        audioFormat &&
        (audioFormat.sampleRate !== frame.sampleRate ||
          audioFormat.channels !== frame.channels)
      )
        flushAudio();
      audioFormat = { sampleRate: frame.sampleRate, channels: frame.channels };
      audio.push(
        new Blob([new Int16Array(frame.data).buffer], { type: "audio/pcm" }),
      );
      audioBytes += frame.data.byteLength;
      if (audioBytes >= this.streamingAttachmentBufferBytes) flushAudio();
    };
    if (!sessionModel) wrapper.log({ metadata });
    if (sttTask)
      wrapper.log({
        metadata: {
          ...metadata,
          "audio.source_id": "session-input",
          ...(parent.turn
            ? { "turn.id": state.rows.get(parent.turn)?.span.spanId }
            : {}),
        },
      });
    const startModel = () => {
      modelEnded = false;
      model = run(() =>
        wrapper.startSpan(
          withSpanInstrumentationName(
            {
              name: `livekit.${sessionModel ? "stt.stream" : kind === "llm" ? "llm_response" : kind}`,
              type: "llm" as const,
              startTime: started,
            },
            INSTRUMENTATION_NAMES.LIVEKIT,
          ),
        ),
      );
      model.log({ metadata });
      if (kind === "tts")
        model.log({
          input: { operation: "speech", ...(text ? { prompt: text } : {}) },
        });
      if (kind === "stt") {
        model.log({ input: { operation: "transcribe" } });
        if (method === "recognize")
          for (const frame of Array.isArray(args[0]) ? args[0] : [args[0]])
            capturePcm(frame as AudioFrame);
      }
      if (kind === "llm") {
        const chat = isObject(args[0]) ? args[0].chatCtx : undefined;
        const input =
          isObject(chat) && typeof chat.toJSON === "function"
            ? messages(chat.toJSON())
            : undefined;
        if (input) model.log({ input });
        if (isObject(args[0]))
          model.log({
            metadata: requestMetadata({
              toolCtx: args[0].toolCtx as PipelineOptions["toolCtx"],
              modelSettings: { toolChoice: args[0].toolChoice },
            }),
          });
      }
    };
    const chunk = (value: any) => {
      if (ended || !value) return;
      const delta = typeof value === "string" ? value : value.delta?.content;
      const alternative =
        value.type === FINAL_TRANSCRIPT ? value.alternatives?.[0] : undefined;
      const frame: AudioFrame | undefined = value.frame;
      const toolCalls = value.delta?.toolCalls;
      if (Array.isArray(toolCalls))
        for (const call of toolCalls) {
          if (typeof call.callId === "string" && typeof call.name === "string")
            calls.set(call.callId, {
              id: call.callId,
              type: "function",
              function: { name: call.name, arguments: stringify(call.args) },
            });
        }
      if (
        !first &&
        (delta || calls.size || alternative?.text || frame?.data.length)
      ) {
        first = true;
        model?.log({
          metrics: { time_to_first_token: Date.now() / 1000 - started },
        });
      }
      if (typeof delta === "string") transcript += delta;
      if (alternative?.text)
        transcript += (transcript ? " " : "") + alternative.text;
      if (frame) capturePcm(frame);
      if (value.usage && model) {
        const metrics: Record<string, number> = {};
        for (const [from, to] of [
          ["promptTokens", "prompt_tokens"],
          ["completionTokens", "completion_tokens"],
          ["totalTokens", "tokens"],
          ["promptCachedTokens", "prompt_cached_tokens"],
          ["cacheCreationTokens", "prompt_cache_creation_tokens"],
          ["reasoningTokens", "completion_reasoning_tokens"],
        ])
          if (typeof value.usage[from] === "number")
            metrics[to] = value.usage[from];
        model.log({
          metrics,
          metadata: serviceTierMetadata({ served: value.usage.serviceTier }),
        });
      }
      if (kind === "stt" && value.recognitionUsage && model) {
        for (const [from, to] of [
          ["inputTokens", "prompt_tokens"],
          ["outputTokens", "completion_tokens"],
        ]) {
          const count = value.recognitionUsage[from];
          if (typeof count === "number")
            recognitionTokens[to] = (recognitionTokens[to] ?? 0) + count;
        }
        if (
          recognitionTokens.prompt_tokens !== undefined &&
          recognitionTokens.completion_tokens !== undefined
        )
          recognitionTokens.tokens =
            recognitionTokens.prompt_tokens +
            recognitionTokens.completion_tokens;
        model.log({ metrics: { ...recognitionTokens } });
      }
      if (kind === "stt" && alternative?.text) {
        recognizedEvents.set(value, {
          span: wrapper,
          parent,
          continuous: sessionModel,
        });
        if (!sessionModel)
          wrapper.log({
            output: [{ role: "user", content: transcript }],
            metadata: {
              "audio.source_id": "session-input",
              ...(parent.turn
                ? { "turn.id": state.rows.get(parent.turn)?.span.spanId }
                : {}),
              ...speakerIds(
                state,
                recognition ?? service,
                alternative.speakerId || undefined,
              ),
            },
          });
      }
    };
    const endModel = (error?: unknown) => {
      if (model && !modelEnded) {
        if (kind === "llm" && (transcript || calls.size))
          model.log({
            output: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: transcript || null,
                  ...(calls.size ? { tool_calls: [...calls.values()] } : {}),
                },
              },
            ],
          });
        if (kind === "stt")
          model.log({
            output: {
              content: transcript ? [{ type: "text", text: transcript }] : [],
            },
          });
        flushAudio();
        if (kind === "tts")
          model.log({
            input: { operation: "speech", ...(text ? { prompt: text } : {}) },
            output: { content: capture() ? [...mediaParts] : [] },
          });
        if (error !== undefined) model.log({ error });
        if (!modelEnded) {
          modelEnded = true;
          model.end();
        }
      }
    };
    const finish = (error?: unknown) => {
      if (ended) return;
      ended = true;
      state.operations.delete(finish);
      endModel(error);
      audio.length = 0;
      if (sttTask) {
        if (error !== undefined) wrapper.log({ error });
        wrapper.end();
      }
    };
    state.operations.add(finish);
    if (
      !(
        runInstrumentation(() =>
          liveKitUsesCoveredClient(service, kind, method, implementation),
        ) ?? false
      )
    )
      startModel();
    const observe = (value: any) => {
      if (isAsyncIterable(value)) {
        const stream = value as any;
        // run() and queue are declared protected adapter extension points, not
        // public observer APIs. LiveKit has no public attempt/delta event. Keep
        // this qualified bridge here so delayed consumer reads cannot attribute
        // an earlier attempt's buffered output to the current retry.
        this.modelChunks.set(stream, chunk);
        const producerObserved =
          !!model &&
          (runInstrumentation(() => wrapLiveKitModelQueue(stream)) ?? false);
        patchStreamIfNeeded(value, {
          shouldCollect: (value) => {
            if (!producerObserved) runInstrumentation(() => chunk(value));
            return false;
          },
          onComplete: () => finish(),
          onCancel: () => finish(),
          onError: finish,
          aroundNext: run,
        });
        if (model && typeof stream.run === "function") {
          this.modelWorkers.set(stream, <R>(call: () => R): R => {
            if (ended) return call();
            // ChunkedStream installs a fresh queue for each attempt before run().
            if (producerObserved)
              runInstrumentation(() => wrapLiveKitModelQueue(stream));
            if (attempts++) {
              started = Date.now() / 1000;
              transcript = "";
              first = false;
              audio.length = 0;
              audioBytes = 0;
              audioOffset = 0;
              mediaParts.length = 0;
              mediaSegments.length = 0;
              calls.clear();
              for (const key of Object.keys(recognitionTokens))
                delete recognitionTokens[key];
              startModel();
            }
            try {
              return run(() =>
                observeResult(
                  call(),
                  () => {
                    if (producerObserved) endModel();
                  },
                  endModel,
                ),
              );
            } catch (error) {
              endModel(error);
              throw error;
            }
          });
          wrapLiveKitModelWorker(stream);
        }
        if (kind === "stt" && typeof stream.pushFrame === "function") {
          const push = stream.pushFrame;
          stream.pushFrame = function (frame: AudioFrame) {
            runInstrumentation(() => capturePcm(frame));
            return Reflect.apply(push, this, [frame]);
          };
        }
        if (kind === "tts" && typeof stream.pushText === "function") {
          const push = stream.pushText;
          stream.pushText = function (part: string) {
            text += part;
            return Reflect.apply(push, this, [part]);
          };
        }
        if (typeof stream.close === "function") {
          const close = stream.close;
          stream.close = function (...closeArgs: unknown[]) {
            try {
              return Reflect.apply(close, this, closeArgs);
            } finally {
              finish();
            }
          };
        }
      } else {
        chunk(value);
        finish();
      }
    };
    try {
      return run(() => observeResult(call(), observe, finish));
    } catch (error) {
      finish(error);
      throw error;
    }
  }

  /** Decorate observed recognition, or record receipt without inferring duration. */
  stt(recognition: AudioRecognition, event: SpeechEvent): void {
    const at = event.createdAt ?? Date.now();
    const alternative = event.alternatives?.[0];
    if (event.type !== FINAL_TRANSCRIPT) {
      if (
        (event.type === 0 || alternative?.text) &&
        !receiptTurns.has(recognition)
      )
        receiptTurns.set(recognition, { turn: this.openTurn(recognition) });
      return;
    }
    if (!alternative?.text) return;
    const turn =
      receiptTurns.get(recognition)?.turn ?? this.openTurn(recognition);
    receiptTurns.delete(recognition);
    const observed = recognizedEvents.get(event);
    const operation = observed?.continuous ? undefined : observed;
    const parent =
      operation?.parent ??
      turn ??
      observed?.parent ??
      this.rowOf(
        recognition.rootSpanContext?.getValue(OTEL_SPAN_KEY) as
          | LiveKitSpan
          | undefined,
      );
    const state = parent && this.sessions.get(parent.session);
    if (!parent || !state) return;
    const end = at;
    const start = end;
    const { model = recognition.sttModel, provider = recognition.sttProvider } =
      recognition.sttIdentity?.() ?? {};
    const span =
      operation?.span ??
      withInstrumentationContentPolicy(
        this.policy(() => parent),
        () =>
          parent.span.startSpan(
            withSpanInstrumentationName(
              {
                name: "transcript_received",
                type: "task" as const,
                startTime: start / 1000,
              },
              INSTRUMENTATION_NAMES.LIVEKIT,
            ),
          ),
      );
    span.log({
      ...(this.piiAllowed(parent)
        ? { output: [{ role: "user", content: alternative.text }] }
        : {}),
      metadata: {
        "audio.source_id": "session-input",
        // The room participant LiveKit linked to this turn's input, if any.
        ...(turn ? participantIds(state, turn.attributes) : {}),
        ...speakerIds(state, recognition, alternative.speakerId || undefined),
        ...(model ? { model } : {}),
        ...(provider ? { provider } : {}),
        ...(alternative.confidence !== undefined
          ? { "contrib.livekit.transcript_confidence": alternative.confidence }
          : {}),
        ...(alternative.language
          ? { "contrib.livekit.language": alternative.language }
          : {}),
        ...(event.requestId
          ? { "contrib.livekit.provider_request_id": event.requestId }
          : {}),
        ...(parent.turn
          ? { "turn.id": state.rows.get(parent.turn)?.span.spanId }
          : {}),
      },
    });
    if (!operation) span.end({ endTime: end / 1000 });
    if (!turn) return;
    const transcripts = state.transcripts.get(turn.id) ?? [];
    if (transcripts.length >= MAX_EVENTS) return;
    transcripts.push({ span, end });
    state.transcripts.set(turn.id, transcripts);
  }

  /** The user turn LiveKit has open for this recognizer, if any. */
  private openTurn(recognition: AudioRecognition): Row | undefined {
    const turn = this.rowOf(recognition.userTurnSpan);
    return turn && !turn.ended ? turn : undefined;
  }

  conversation(session: AgentSession, item: ChatMessage): void {
    const state = this.sessionOf(session);
    if (item?.type !== "message" || !state) return;
    const current = this.context.getStore()?.row;
    const scoped =
      current?.session === state.root.id
        ? state.rows.get(current.turn ?? "")
        : undefined;
    if (item.role === "user") {
      // LiveKit commits a user turn with that turn's native start, or in its scope.
      const turn =
        state.speech.turnOf(item) ??
        (scoped?.name === "user_turn" ? scoped.id : undefined);
      state.speech.user(item, turn);
      if (turn)
        state.rows.get(turn)?.span.log({ metadata: messageMetadata(item) });
      return;
    }
    if (item.role !== "assistant") return;
    const turn =
      scoped?.name === "agent_turn"
        ? scoped.id
        : this.rowOf(session.activity?.currentSpeech?._agentTurnSpan)?.id;
    // LiveKit commits a reply before it leaves the speaking state, so the speech
    // that played it is still current. Otherwise, use the turn's only speech.
    const playing = this.rowOf(session.agentSpeakingSpan);
    const speeches = [...state.rows.values()].filter(
      (row) => row.name === "agent_speaking" && turn && row.turn === turn,
    );
    const speaking =
      playing && (!turn || playing.turn === turn)
        ? playing
        : speeches.length === 1
          ? speeches[0]
          : undefined;
    // LiveKit builds an interrupted reply's text from the sink's transcript of
    // what was heard, or, when the sink has none, from all the text it sent to
    // be spoken. Only the former describes the speech.
    const textContent =
      item.interrupted && (!speaking || speaking.unheard)
        ? undefined
        : item.textContent;
    state.speech.assistant(
      {
        ...item,
        textContent: this.piiAllowed(state.root) ? textContent : undefined,
      },
      speaking,
    );
  }

  input(activity: AgentActivity, stream: ReadableStream<AudioFrame>): void {
    const state = this.sessionOf(activity.agentSession);
    if (!state) return;
    state.localVad =
      activity.vad !== undefined && activity.turnDetectionMode !== "stt";
    if (state.recording?.captures.input) state.recording.attachInput(stream);
  }

  output(session: AgentSession): void {
    const state = this.sessionOf(session);
    const sink = session.output?.audio ?? undefined;
    if (!state || state.closing || state.playback?.sink === sink) return;
    state.playback?.close();
    state.playback = sink
      ? new Playback(
          sink,
          session,
          state.origin,
          (id) => state.rows.get(id),
          () => this.piiAllowed(state.root),
          state.recording?.captures.output ? state.recording : undefined,
        )
      : undefined;
  }

  /**
   * LiveKit starts a reply within the user turn it answers, preemptively while
   * the user speaks or when the turn completes, handing it the turn's message.
   */
  reply({ newMessage }: PipelineOptions): void {
    const row = this.context.getStore()?.row;
    if (!newMessage || row?.name !== "user_turn") return;
    this.sessions.get(row.session)?.speech.answers(newMessage, row.id);
  }

  userTurn(activity: AgentActivity, info: EndOfTurnInfo): void {
    const state = this.sessionOf(activity.agentSession);
    const turn = this.rowOf(info.userTurnSpan)?.id;
    const { startedSpeakingAt, stoppedSpeakingAt } = info;
    if (!state || !turn || startedSpeakingAt === undefined) return;
    state.speech.recognize(turn, startedSpeakingAt);
    // First to last speech, including pauses; not the processing that follows.
    if (state.localVad && stoppedSpeakingAt !== undefined)
      state.rows.get(turn)?.span.log({
        metadata: userSelections(state, startedSpeakingAt, stoppedSpeakingAt),
      });
  }

  /**
   * Runs LiveKit's close, then waits for the session's recording to upload and
   * publish. LiveKit's job process exits right after shutdown, so work left
   * running past close is lost. LiveKit's result and errors are unchanged.
   */
  async close(
    session: AgentSession,
    close: () => Promise<void>,
  ): Promise<void> {
    // closeImpl clears sessionSpan, so resolve the session before calling it.
    const span = session.sessionSpan;
    try {
      return await close();
    } finally {
      await this.closeSession(span);
    }
  }

  closeSession(session: LiveKitSpan | string | undefined): Promise<void> {
    const state = this.sessions.get(
      typeof session === "string" ? session : (this.rowOf(session)?.id ?? ""),
    );
    if (!state) return Promise.resolve();
    if (!state.closing) {
      for (const finish of state.operations) finish();
      state.playback?.close();
      state.playback = undefined;
      const done = () => {
        state.closed = true;
        this.clearSession(state.root.id);
      };
      state.closing = (async () => {
        try {
          await state.audio.finish();
          if (state.recording)
            state.root.span.log({ metadata: state.recording.metadata() });
        } finally {
          done();
        }
      })();
    }
    return state.closing;
  }

  private clearSession(id: string) {
    const state = this.sessions.get(id);
    // Native children (notably tools) can outlive session end. Retain ownership until
    // every mapped operation finishes, even after the recording has finalized.
    // Waits and other native diagnostics don't hold the session: LiveKit can
    // leave them open. Finalize their exported rows as incomplete on cleanup.
    if (
      !state ||
      [...state.rows.values()].some(
        (row) => !row.ended && SPANS.has(row.name) && row.name !== "eou_wait",
      )
    )
      return;
    for (const row of state.rows.values()) {
      if (!row.ended) this.endIncomplete(row, state.root.end, "session_closed");
    }
    state.speech.finish(state.root.span);
    this.sessions.delete(id);
  }

  private endIncomplete(
    row: Row,
    end: number | undefined,
    termination: string,
  ): void {
    row.ended = true;
    row.end = Math.max(row.start, end ?? Date.now() / 1000);
    row.incomplete = termination;
    row.span.log({
      metadata: {
        [row.turn === row.id
          ? "turn.incomplete"
          : "contrib.livekit.incomplete"]: true,
        "contrib.livekit.termination": termination,
      },
    });
    this.end(row);
  }

  async shutdown(): Promise<void> {
    this.disabled = true;
    await Promise.all(
      [...this.sessions.keys()].map((id) => this.closeSession(id)),
    );
    for (const state of this.sessions.values()) {
      for (const row of state.rows.values()) {
        if (row.ended) continue;
        this.endIncomplete(row, undefined, "processor_shutdown");
      }
      state.speech.finish(state.root.span);
    }
    this.sessions.clear();
  }
}

function validSpeechEnd(at: number | undefined): at is number {
  return at !== undefined && Number.isFinite(at) && at > 0 && at <= Date.now();
}

function spanTimeSeconds(time: SpanTime = Date.now()): number {
  if (Array.isArray(time)) return time[0] + time[1] / 1e9;
  return (time instanceof Date ? time.getTime() : time) / 1000;
}
function nativeFields(fields: Iterable<[string, unknown]>) {
  return Object.fromEntries(
    [...fields].map(([key, value]) => [
      key.startsWith("lk.") ? `contrib.livekit.${key.slice(3)}` : key,
      value,
    ]),
  );
}
/** Drops content and duplicate vendor keys from native attributes. */
function metadataFields(fields: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([key]) =>
        !key.includes(".pii.") &&
        !key.startsWith("langfuse.") &&
        !key.startsWith("gen_ai.usage.") &&
        key !== "contrib.livekit.response.ttft" &&
        key !== "gen_ai.response.time_to_first_chunk" &&
        !/^gen_ai\.(input\.|output\.|system_instructions|tool\.(definitions|call\.(arguments|result)|description))/.test(
          key,
        ),
    ),
  );
}

function endEvent(
  row: Row,
  attrs: Record<string, unknown>,
  events: Row["events"],
) {
  const { metadata: model } = modelFields(attrs);
  const toolName = attrs["contrib.livekit.function_tool.name"];
  return {
    metadata: {
      ...Object.fromEntries(
        Object.entries(metadataFields(attrs)).filter(
          ([key]) => !row.model || !REALTIME_USAGE_FIELDS.has(key),
        ),
      ),
      ...(events.length
        ? {
            "contrib.livekit.events": events.map((event) => ({
              name: event.name,
              time_unix_ms: event.time * 1000,
              attributes: metadataFields(
                nativeFields(Object.entries(event.attributes ?? {})),
              ),
            })),
          }
        : {}),
      ...model,
    },
    ...(typeof toolName === "string"
      ? { span_attributes: { name: toolName, type: "tool" as const } }
      : {}),
    ...statusError(row),
    ...content(row.name, attrs),
  };
}

// LiveKit's native OTel payloads are JSON values, not OpenAI message objects.
// Normalize just the conversational surface; audio bytes are handled by Recording.
function content(name: string, attrs: Record<string, unknown>) {
  if (name === "llm_node") {
    const input = messages(attrs["contrib.livekit.pii.chat_ctx"]);
    const text = attrs["contrib.livekit.pii.response.text"];
    const calls = parse(attrs["contrib.livekit.pii.response.function_calls"]);
    const output = messages([
      ...(typeof text === "string" && text
        ? [{ role: "assistant", content: text }]
        : []),
      ...(Array.isArray(calls)
        ? calls.map((call) => ({ ...call, type: "function_call" }))
        : []),
    ]);
    return {
      ...(input ? { input } : {}),
      ...(output?.length ? { output } : {}),
    };
  }
  if (name === "user_turn" || name === "agent_turn") {
    // A user turn's final transcripts as LiveKit joins them, or the user
    // message (spoken or typed) that prompted an agent turn.
    const text =
      attrs[
        name === "user_turn"
          ? "contrib.livekit.pii.user_transcript"
          : "contrib.livekit.pii.user_input"
      ];
    return typeof text === "string" && text
      ? { input: [{ role: "user", content: text }] }
      : {};
  }
  if (name === "tts_node") {
    const text = attrs["contrib.livekit.pii.input_text"];
    return typeof text === "string"
      ? { input: { text }, output: [{ role: "assistant", content: text }] }
      : {};
  }
  if (name === "function_tool")
    return {
      input: parse(attrs["contrib.livekit.pii.function_tool.arguments"]),
      output: parse(attrs["contrib.livekit.pii.function_tool.output"]),
    };
  return {};
}

/** LiveKit's record of a committed user turn: its message ID and speaking times. */
function messageMetadata(item: ChatMessage) {
  const metrics = item.metrics ?? {};
  return {
    "contrib.livekit.message_id": item.id,
    ...(metrics.startedSpeakingAt !== undefined
      ? { "contrib.livekit.started_speaking_at": metrics.startedSpeakingAt }
      : {}),
    ...(metrics.stoppedSpeakingAt !== undefined
      ? { "contrib.livekit.stopped_speaking_at": metrics.stoppedSpeakingAt }
      : {}),
    ...(metrics.onUserTurnCompletedDelay !== undefined
      ? {
          "contrib.livekit.on_user_turn_completed_delay":
            metrics.onUserTurnCompletedDelay,
        }
      : {}),
  };
}

// Tools are long-lived, so convert each parameter schema once.
const toolParameters = new WeakMap<FunctionTool, unknown>();

/** The tools and tool choice LiveKit makes available to one pipeline reply. */
function requestMetadata({ toolCtx, modelSettings }: Partial<PipelineOptions>) {
  const tools = Object.entries(toolCtx?.functionTools ?? {}).map(
    ([name, tool]) => {
      if (!toolParameters.has(tool))
        toolParameters.set(
          tool,
          // LiveKit accepts zod object schemas or raw JSON schemas.
          isObject(tool.parameters) && "_def" in tool.parameters
            ? zodToJsonSchema(tool.parameters as any)
            : tool.parameters,
        );
      const parameters = toolParameters.get(tool);
      return {
        type: "function",
        function: {
          name,
          ...(tool.description ? { description: tool.description } : {}),
          ...(parameters ? { parameters } : {}),
        },
      };
    },
  );
  const toolChoice = modelSettings?.toolChoice;
  return {
    ...(tools.length ? { tools } : {}),
    ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
  };
}

function parse(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
function stringify(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}
function text(value: unknown): string {
  if (typeof value === "string") return value;
  return Array.isArray(value) ? value.map(text).join("") : "";
}

type Message = {
  role: string;
  content: string | null;
  tool_calls?: {
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }[];
  tool_call_id?: string;
};
function messages(value: unknown): Message[] | undefined {
  const parsed = parse(value);
  const items = isObject(parsed) ? parsed.items : parsed;
  if (!Array.isArray(items)) return;
  return items.flatMap((item): Message[] => {
    if (!isObject(item)) return [];
    const callId = item.call_id ?? item.callId;
    if (item.type === "function_call")
      return typeof callId === "string" && typeof item.name === "string"
        ? [
            {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: callId,
                  type: "function",
                  function: {
                    name: item.name,
                    arguments: stringify(item.arguments ?? item.args),
                  },
                },
              ],
            },
          ]
        : [];
    if (item.type === "function_call_output")
      return typeof callId === "string"
        ? [
            {
              role: "tool",
              content: stringify(item.output),
              tool_call_id: callId,
            },
          ]
        : [];
    return typeof item.role === "string"
      ? [{ role: item.role, content: text(item.content) || null }]
      : [];
  });
}

/** The error a native span's failed status reports, if any. */
function statusError(row: Row) {
  return row.status.code === 2
    ? { error: row.status.message ?? "LiveKit operation failed" }
    : {};
}

/** A model span's usage, identity, and native usage fields. */
function modelEvent(attrs: Record<string, unknown>) {
  const { metrics, metadata } = modelFields(attrs);
  return {
    metrics,
    metadata: {
      ...metadata,
      ...Object.fromEntries(
        Object.entries(attrs).filter(([key]) => REALTIME_USAGE_FIELDS.has(key)),
      ),
    },
  };
}

function modelFields(attrs: Record<string, unknown>) {
  const metrics: Record<string, number> = {};
  for (const [target, source] of Object.entries(METRICS)) {
    const value = attrs[source];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0)
      metrics[target] = value;
  }
  if (
    metrics.prompt_tokens !== undefined &&
    metrics.completion_tokens !== undefined
  )
    metrics.tokens = metrics.prompt_tokens + metrics.completion_tokens;
  const model = attrs["gen_ai.response.model"] ?? attrs["gen_ai.request.model"];
  const provider = attrs["gen_ai.provider.name"];
  return {
    metrics,
    metadata: {
      ...(typeof model === "string" ? { model } : {}),
      ...(typeof provider === "string" ? { provider } : {}),
    },
  };
}

/** Links native call, message, and tool identities between exported spans. */
function correlate(
  row: Row,
  attrs: Record<string, unknown>,
  relationships: Relationships,
) {
  const calls = parse(attrs["contrib.livekit.pii.response.function_calls"]);
  if (Array.isArray(calls))
    for (const call of calls)
      if (typeof call?.call_id === "string")
        relationships.register(`request:${call.call_id}`, row.span);
  const callId = attrs["gen_ai.tool.call.id"];
  if (row.name === "function_tool" && typeof callId === "string") {
    relationships.register(`tool:${callId}`, row.span);
    relationships.reference(row.span, `request:${callId}`, "requested_by");
  }
  if (row.name !== "llm_node") return;
  const context = parse(attrs["contrib.livekit.pii.chat_ctx"]);
  const items = isObject(context) ? context.items : undefined;
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (
      item?.type === "function_call_output" &&
      typeof item.call_id === "string"
    )
      relationships.reference(
        row.span,
        `tool:${item.call_id}`,
        "consumes_tool_result",
      );
    else if (item?.type === "message" && typeof item.id === "string")
      relationships.reference(row.span, `speech:${item.id}`, "uses_context");
  }
}

type Relationship =
  | "uses_context"
  | "requested_by"
  | "consumes_tool_result"
  | "generated_by";
type Link = {
  context: { traceId: string; spanId: string; traceFlags: number };
  attributes: { "braintrust.relationship.type": Relationship };
};

/**
 * Session-local identity resolution. A native identity can name several spans,
 * such as a user message's transcripts, and a late target still resolves an
 * earlier reference.
 */
class Relationships {
  private warned = false;
  private targets = new Map<string, Span[]>();
  private waiting = new Map<string, Map<Span, Relationship>>();
  private links = new Map<Span, Map<string, Link>>();
  /** A source whose new links publish together, and whether it has any. */
  private batched?: { source: Span; changed: boolean };

  /** Publishes the links `fn` adds from `source` once, as one complete list. */
  batch(source: Span, fn: () => void): void {
    const batched = (this.batched = { source, changed: false });
    try {
      fn();
    } finally {
      this.batched = undefined;
      if (batched.changed) this.publish(source);
    }
  }

  register(id: string, target: Span): void {
    const targets = this.targets.get(id) ?? [];
    if (targets.includes(target) || targets.length >= MAX_EVENTS) return;
    targets.push(target);
    this.targets.set(id, targets);
    for (const [source, relationship] of this.waiting.get(id) ?? [])
      this.link(source, target, relationship);
  }

  reference(source: Span, id: string, relationship: Relationship): void {
    for (const target of this.targets.get(id) ?? [])
      this.link(source, target, relationship);
    // Later targets for this identity still link to this source.
    if (this.waiting.size < MAX_ROWS || this.waiting.has(id)) {
      const waiting = this.waiting.get(id) ?? new Map();
      waiting.set(source, relationship);
      this.waiting.set(id, waiting);
    }
  }

  link(source: Span, target: Span, relationship: Relationship): void {
    if (source.spanId === target.spanId) return;
    // Legacy UUID ID generators cannot be represented as OTel contexts. Do not
    // fabricate an identity that would point at a different exported span.
    if (
      !/^[0-9a-f]{32}$/.test(target.rootSpanId) ||
      !/^[0-9a-f]{16}$/.test(target.spanId) ||
      /^0+$/.test(target.rootSpanId) ||
      /^0+$/.test(target.spanId)
    ) {
      if (!this.warned)
        debugLogger.warn(
          "LiveKit span links require OpenTelemetry-compatible Braintrust IDs; disable BRAINTRUST_LEGACY_IDS.",
        );
      this.warned = true;
      return;
    }
    const links = this.links.get(source) ?? new Map<string, Link>();
    const key = `${relationship}:${target.rootSpanId}:${target.spanId}`;
    if (links.has(key)) return;
    links.set(key, {
      context: {
        traceId: target.rootSpanId,
        spanId: target.spanId,
        traceFlags: 1,
      },
      attributes: { "braintrust.relationship.type": relationship },
    });
    this.links.set(source, links);
    if (this.batched?.source === source) this.batched.changed = true;
    else this.publish(source);
  }

  private publish(source: Span): void {
    // Native rows have no top-level links field, and OTel ingestion does not keep
    // links yet. Metadata carries them until links are first-class.
    const links = [...(this.links.get(source)?.values() ?? [])];
    source.log({ metadata: { links } });
  }
}

/**
 * Associates committed messages with the spans they describe, using only native
 * identities and structure, never timing. A user message is the transcript of
 * its user turn, so it resolves to that turn's STT spans. An assistant message
 * is committed while LiveKit still holds the speech that played it.
 */
class SpeechTracker {
  /** User turns by the messages LiveKit replied to within them. */
  private answered = new Map<string, string>();
  /** User turns by LiveKit's native turn start, which its messages carry. */
  private turns = new Map<number, string | undefined>();
  private owners = new Map<string, Row>();
  private pending = new Map<string, ChatMessage>();

  constructor(
    private relationships: Relationships,
    /** A user turn's STT spans, in arrival order. */
    private transcripts: (turn: string) => Span[],
  ) {}

  /** Keys a user turn by the native start time LiveKit also stamps on its message. */
  recognize(turn: string, startedAt: number): void {
    if (!Number.isFinite(startedAt)) return;
    const start = startedAt / 1000;
    // Two turns with one native key are ambiguous; neither resolves.
    this.turns.set(
      start,
      !this.turns.has(start) || this.turns.get(start) === turn
        ? turn
        : undefined,
    );
  }

  /** Records that LiveKit replied to this message within this user turn. */
  answers(item: ChatMessage, turn: string): void {
    if (this.answered.size >= MAX_ROWS) return;
    this.answered.set(item.id, turn);
    this.user(item, turn);
  }

  /**
   * The user turn a committed user message belongs to: the turn LiveKit replied
   * to it within, or else the turn whose native start the message carries.
   */
  turnOf(item: ChatMessage): string | undefined {
    const answered = this.answered.get(item.id);
    if (answered) return answered;
    const start = item.metrics?.startedSpeakingAt;
    return start === undefined ? undefined : this.turns.get(start);
  }

  /** Makes a user message's transcripts the target of model context links. */
  user(item: ChatMessage, turn: string | undefined): void {
    if (!turn) return;
    for (const span of this.transcripts(turn))
      this.relationships.register(`speech:${item.id}`, span);
  }

  /** Records an assistant message as the played text of the speech that produced it. */
  assistant(item: ChatMessage, row: Row | undefined): void {
    // Keep only transcript observations, never ChatMessage audio/context payloads.
    item = {
      type: item.type,
      id: item.id,
      role: item.role,
      textContent: item.textContent,
      interrupted: item.interrupted,
    };
    row = this.owners.get(item.id) ?? row;
    if (!row) {
      if (this.pending.size < MAX_ROWS) this.pending.set(item.id, item);
      return;
    }
    this.pending.delete(item.id);
    this.owners.set(item.id, row);
    this.relationships.register(`speech:${item.id}`, row.span);
    const messages = (row.messages ??= new Map());
    messages.set(item.id, item.textContent);
    row.span.log({
      ...(item.textContent !== undefined
        ? {
            output: [...messages.values()]
              .filter((content) => content !== undefined)
              .map((content) => ({ role: "assistant", content })),
          }
        : {}),
      metadata: {
        "contrib.livekit.message_ids": [...messages.keys()],
        ...(item.interrupted ? { "contrib.livekit.interrupted": true } : {}),
      },
    });
  }

  /** Keeps assistant text that LiveKit committed without played speech. */
  finish(root: Span): void {
    if (this.pending.size)
      root.log({
        metadata: {
          "contrib.livekit.unassociated_messages": [
            ...this.pending.values(),
          ].map((item) => ({
            id: item.id,
            role: item.role,
            text: item.textContent,
          })),
        },
      });
  }
}

/** LiveKit's native audio boundaries, published as the session's source IDs. */
type Source = "session-input" | "agent-output";
const SOURCES: Record<Source, { label: string }> = {
  "session-input": { label: "Agent input audio" },
  "agent-output": { label: "Agent audio" },
};
type Packet = {
  pcm: Int16Array;
  rate: number;
  channels: number;
  source: Source;
  /** Session-clock offset in milliseconds; relative to its run while staged. */
  at: number;
};

const inputs = new WeakMap<object, Recording>();
/** Recognition in progress per recognizer: when it began, and in which turn. */

const sinks = new WeakMap<object, Playback>();
/**
 * Each recognizer labels its speakers independently: the same label from two
 * recognizers need not be the same voice. Opaque per-recognizer scope keys.
 */
const labelingScopes = new WeakMap<object, number>();
const labelingScope = (recognition: object) => {
  let scope = labelingScopes.get(recognition);
  if (scope === undefined)
    labelingScopes.set(recognition, (scope = nextLabelingScope++));
  return scope;
};
let nextLabelingScope = 1;

/**
 * Captures a session's LiveKit audio into its AudioSessionRecorder: validates
 * frames, keeps the input and playout clocks, and decides when it is safe to cut.
 */
class Recording {
  /** Session-clock playout that each pending output run may still add audio before. */
  readonly holds = new Map<object, number>();
  private formats: Record<
    Source,
    Map<string, { sample_rate_hz: number; channel_count: number }>
  > = { "session-input": new Map(), "agent-output": new Map() };
  private inputStream?: object;
  private inputEnd?: number;

  constructor(
    private audio: AudioSessionRecorder,
    /** The session clock's epoch, shared with the audio session's timeline. */
    readonly origin: number,
    /** Which directions this recording captures: caller input, agent output. */
    readonly captures = { input: true, output: true },
    private allowed: () => boolean = () => true,
  ) {}

  get active(): boolean {
    return this.allowed() && this.audio.active;
  }
  get closed(): boolean {
    return this.audio.closed;
  }
  get reason(): string | undefined {
    return this.audio.reason;
  }
  stop(reason: string): void {
    this.audio.stop(reason);
  }

  /** Validates a LiveKit frame, returning its samples while capture continues. */
  private samples(frame: AudioFrame): Int16Array | undefined {
    if (!this.active) return;
    if (
      !(frame?.data instanceof Int16Array) ||
      !Number.isInteger(frame.sampleRate) ||
      frame.sampleRate < 8000 ||
      frame.sampleRate > 96000 ||
      ![1, 2].includes(frame.channels) ||
      frame.data.length % frame.channels
    ) {
      this.stop("unsupported_frame_format");
      return;
    }
    return frame.data.length ? frame.data : undefined;
  }

  record(packet: Packet): boolean {
    if (
      !this.audio.record(packet.source, packet.pcm, {
        sampleRate: packet.rate,
        channelCount: packet.channels,
        offsetMs: packet.at,
      })
    )
      return false;
    this.formats[packet.source].set(`${packet.rate}:${packet.channels}`, {
      sample_rate_hz: packet.rate,
      channel_count: packet.channels,
    });
    return true;
  }

  /** Copies an output frame until playout confirms or discards it. */
  stage(frame: AudioFrame): Int16Array | undefined {
    const data = this.samples(frame);
    if (!data || !this.audio.reserve(data.byteLength)) return;
    // LiveKit may reuse the frame while captureFrame is awaiting the sink.
    return data.slice();
  }
  unstage(pcm: Int16Array): void {
    this.audio.release(pcm.byteLength);
  }

  attachInput(stream: ReadableStream<AudioFrame>): void {
    if (!this.active || typeof stream?.getReader !== "function") return;
    if (this.inputStream && this.inputStream !== stream) {
      this.stop("input_source_change_unsupported");
      return;
    }
    const previous = inputs.get(stream);
    if (previous && previous !== this && !previous.closed) {
      previous.stop("shared_input_unsupported");
      this.stop("shared_input_unsupported");
      return;
    }
    this.inputStream = stream;
    inputs.set(stream, this);
    tapInput(stream);
  }

  recordInput(frame: AudioFrame): void {
    const pcm = this.samples(frame);
    if (!pcm) return;
    const duration = pcmBytesToMs(
      pcm.byteLength,
      frame.sampleRate,
      frame.channels,
    );
    // This input is an ordered PCM stream, including silent samples. Anchor
    // once to the session epoch; scheduler jitter is not missing audio.
    // Source replacement is rejected rather than joining unrelated clocks.
    const at =
      this.inputEnd ?? Math.max(0, Date.now() - this.origin - duration);
    if (
      !this.record({
        pcm,
        rate: frame.sampleRate,
        channels: frame.channels,
        source: "session-input",
        at,
      })
    )
      return;
    this.inputEnd = at + duration;
    this.advance();
  }

  /**
   * Records the staged frames that confirmed playout covers, then releases
   * frames that can no longer play. Only confirmed output advances a run's
   * hold; generated or queued audio never does.
   */
  confirm(
    run: Run,
    ranges: PlaybackProgressedEvent[],
    unmapped: boolean,
  ): void {
    if (!this.active) return this.drop(run);
    if (unmapped && run.duration) {
      this.stop("output_playout_mapping_unavailable");
      return this.drop(run);
    }
    for (const range of ranges) {
      if (
        ![range.startedAt, range.offset, range.duration].every(
          Number.isFinite,
        ) ||
        range.offset < run.processed - samplesToMs(1) ||
        range.duration < 0
      ) {
        this.stop("invalid_playout_range");
        break;
      }
      const end = range.offset + range.duration;
      for (const frame of run.frames) {
        const frameEnd =
          frame.at +
          pcmBytesToMs(frame.pcm.byteLength, frame.rate, frame.channels);
        const from = Math.max(frame.at, range.offset);
        const to = Math.min(frameEnd, end);
        if (to <= from) continue;
        const pcm = frame.pcm.subarray(
          Math.round(msToSamples(from - frame.at, frame.rate)) * frame.channels,
          Math.round(msToSamples(to - frame.at, frame.rate)) * frame.channels,
        );
        const at = Math.max(
          0,
          range.startedAt - this.origin + from - range.offset,
        );
        this.record({ ...frame, pcm, at });
      }
      run.processed = end;
      this.holds.set(
        run,
        Math.max(0, range.startedAt - this.origin + range.duration),
      );
    }
    run.frames = run.frames.filter((frame) => {
      const consumed =
        run.finished ||
        !this.active ||
        frame.at +
          pcmBytesToMs(frame.pcm.byteLength, frame.rate, frame.channels) <=
          run.processed + samplesToMs(1);
      if (consumed) this.unstage(frame.pcm);
      return !consumed;
    });
    if (run.finished) this.holds.delete(run);
    this.advance();
  }

  /** Releases a run's staged frames and its hold. */
  drop(run: Run): void {
    for (const frame of run.frames.splice(0)) this.unstage(frame.pcm);
    this.holds.delete(run);
  }

  /** Only cut where neither input nor a queued playback run can still add audio. */
  advance(): void {
    const wall = Date.now() - this.origin - 1000;
    this.audio.advance(
      Math.min(
        wall,
        this.inputStream ? (this.inputEnd ?? 0) : wall,
        ...this.holds.values(),
      ),
    );
  }

  /** LiveKit's native capture details for the session span. */
  metadata(): Record<string, unknown> {
    return {
      "contrib.livekit.audio.input_formats": [
        ...this.formats["session-input"].values(),
      ],
      "contrib.livekit.audio.output_formats": [
        ...this.formats["agent-output"].values(),
      ],
      // The schema has no recording-level outcome; keep LiveKit's reason natively.
      ...(this.reason
        ? { "contrib.livekit.audio.stop_reason": this.reason }
        : {}),
    };
  }
}

/** The schema's role for LiveKit's native participant kinds. */
const PARTICIPANT_TYPES: Record<string, AudioMember["type"]> = {
  STANDARD: "user",
  SIP: "user",
  // Bridges an outside user, e.g. from a messaging platform, into the room.
  CONNECTOR: "user",
  AGENT: "agent",
  INGRESS: "other",
  EGRESS: "other",
};

/**
 * The room connection LiveKit stamped on a span: the caller whose audio it
 * heard, or the agent's own connection. Published on first sight; a session
 * without a room has no participants.
 */
function participantIds(
  state: SessionState,
  native: Map<string, unknown>,
): { "audio.participant_ids"?: string[] } {
  const sid = native.get("lk.participant_id");
  if (typeof sid !== "string" || !sid) return {};
  const kind = native.get("lk.participant_kind");
  const { id, added } = state.audio.participant(sid, {
    type: (typeof kind === "string" && PARTICIPANT_TYPES[kind]) || "unknown",
    attributes: {
      "contrib.livekit.participant_id": sid,
      ...(typeof kind === "string"
        ? { "contrib.livekit.participant_kind": kind }
        : {}),
    },
  });
  if (added) state.root.span.log({ metadata: added });
  return { "audio.participant_ids": [id] };
}

/**
 * The voice a diarizing STT identified in the session's input, by its native
 * label within the recognizer that assigned it. Published on first sight; the
 * label is an index, not a name.
 */
function speakerIds(
  state: SessionState,
  recognition: object,
  label: string | undefined,
): Record<string, unknown> {
  if (!label) return {};
  const key = JSON.stringify([labelingScope(recognition), label]);
  const { id, added } = state.audio.speaker("session-input", key, {
    type: "user",
    attributes: { "contrib.livekit.speaker_id": label },
  });
  if (added) state.root.span.log({ metadata: added });
  return { "audio.speaker_ids": [id], "contrib.livekit.speaker_id": label };
}

/** A user interval, in unix milliseconds, as `audio.selections` on the session timeline. */
function userSelections(state: SessionState, from: number, to: number) {
  const selections = audioSelections([
    { start: from - state.origin, end: to - state.origin },
  ]);
  return selections ? { "audio.selections": selections } : {};
}

/** Extends a speech's confirmed playout; contiguous frames grow one interval. */
function played(row: Row, interval: AudioInterval): void {
  const list = (row.played ??= []);
  const last = list.at(-1);
  if (
    last &&
    interval.start >= last.start &&
    interval.start <= last.end + samplesToMs(1)
  )
    last.end = Math.max(last.end, interval.end);
  else if (list.length < MAX_RANGES) list.push(interval);
}

function fileExtension(mimeType: string): string {
  return mimeType.split(";")[0].split("/")[1]?.trim() || "bin";
}

// Tap the reader already requested by LiveKit. No tee, prefetch, or extra consumer.
// Keeping the original stream lets LiveKit release/reacquire its lock on handoff.
function tapInput(stream: any) {
  const marker = Symbol.for("braintrust.livekit.input");
  if (stream[marker]) return;
  Object.defineProperty(stream, marker, { value: true });
  const getReader = stream.getReader;
  stream.getReader = function (this: unknown, ...args: unknown[]) {
    const reader: ReadableStreamDefaultReader<AudioFrame> = Reflect.apply(
      getReader,
      this,
      args,
    );
    const read = reader.read;
    reader.read = async function (this: unknown, ...readArgs: unknown[]) {
      const result: ReadableStreamReadResult<AudioFrame> = await Reflect.apply(
        read,
        this,
        readArgs,
      );
      if (!result.done)
        runInstrumentation(() => inputs.get(stream)?.recordInput(result.value));
      return result;
    };
    return reader;
  };
}

// The sink keeps its patch for later sessions and routes to its current owner.
function patchSink(sink: any) {
  const marker = Symbol.for("braintrust.livekit.output");
  if (sink[marker]) return;
  Object.defineProperty(sink, marker, { value: true });
  const { captureFrame, flush, clearBuffer } = sink;
  sink.captureFrame = function (this: unknown, ...args: [AudioFrame]) {
    const call = (): Promise<void> => Reflect.apply(captureFrame, this, args);
    const playback = sinks.get(sink);
    return playback ? playback.capture(args[0], call) : call();
  };
  sink.flush = function (this: unknown, ...args: []) {
    sinks.get(sink)?.endRun();
    return Reflect.apply(flush, this, args);
  };
  sink.clearBuffer = function (this: unknown, ...args: []) {
    sinks.get(sink)?.endRun();
    return Reflect.apply(clearBuffer, this, args);
  };
}

type Run = {
  /** Accepted frames awaiting playout confirmation, positioned within the run. */
  frames: Packet[];
  duration: number;
  /** The agent_turn and agent_speaking rows this playout belongs to. */
  owner?: string;
  speaking?: string;
  /** Played intervals seen before the speaking row is known. */
  unclaimed: AudioInterval[];
  started?: number;
  ranges: PlaybackProgressedEvent[];
  finished?: PlaybackFinishedEvent;
  inFlight: number;
  processed: number;
  hadProgress: boolean;
};

/**
 * One session's audio sink. Its playback events always place played speech on
 * the timeline and report heard text; when recording, confirmed frames are
 * also recorded.
 */
class Playback {
  private runs: Run[] = [];
  private current?: Run;
  private listeners: [string, (event: any) => void][];
  private recording?: Recording;
  private playbackEvents = new Map<string, unknown[]>();

  constructor(
    readonly sink: AudioOutput,
    private session: AgentSession,
    /** The session clock's epoch, shared with the audio session's timeline. */
    private origin: number,
    private resolve: (id: string) => Row | undefined,
    /** Whether heard text may be kept in native playback events. */
    private piiAllowed: () => boolean,
    recording?: Recording,
  ) {
    this.listeners = [
      [
        "playbackStarted",
        (event) => runInstrumentation(() => this.started(event)),
      ],
      [
        "playbackProgressed",
        (event) => runInstrumentation(() => this.progressed(event)),
      ],
      [
        "playbackFinished",
        (event) => runInstrumentation(() => this.finished(event)),
      ],
    ];
    const previous = recording && sinks.get(sink);
    if (previous?.recording) {
      previous.recording.stop("shared_output_unsupported");
      recording!.stop("shared_output_unsupported");
    } else if (recording) {
      this.recording = recording;
      sinks.set(sink, this);
      patchSink(sink);
    }
    for (const [event, listener] of this.listeners)
      sink.on(event as "playbackFinished", listener);
  }

  close(): void {
    for (const [event, listener] of this.listeners)
      this.sink.off(event, listener);
    if (!this.recording) return;
    if (this.runs.some((run) => run.frames.length))
      this.recording.stop("unfinished_output_segment");
    for (const run of this.runs.splice(0)) this.discard(run);
    this.current = undefined;
    sinks.delete(this.sink);
  }

  endRun(): void {
    this.current = undefined;
  }

  /**
   * LiveKit starts agent speech in response to its first playback, after the
   * sink reports it. Claim that playout for the new speech now, so it keeps its
   * selections even if playback finishes after the speech span ends.
   */
  speechStarted(id: string): void {
    const run = this.runs.find((r) => !r.speaking);
    if (!run) return;
    run.speaking = id;
    this.claim(run);
  }

  async capture(frame: AudioFrame, call: () => Promise<void>): Promise<void> {
    const recording = this.recording!;
    let run: Run | undefined;
    let pcm: Int16Array | undefined;
    let queued = false;
    runInstrumentation(() => {
      if (!recording.active) return;
      run = this.current ??= this.startRun();
      run.inFlight++;
      pcm = recording.stage(frame);
    });
    try {
      const result = await call();
      runInstrumentation(() => {
        if (!run || !pcm || !recording.active) return;
        queued = true;
        run.frames.push({
          pcm,
          rate: frame.sampleRate,
          channels: frame.channels,
          source: "agent-output",
          at: run.duration,
        });
        run.duration += pcmBytesToMs(
          pcm.byteLength,
          frame.sampleRate,
          frame.channels,
        );
      });
      return result;
    } catch (error) {
      runInstrumentation(() => recording.stop("output_capture_failed"));
      throw error;
    } finally {
      runInstrumentation(() => {
        if (run) {
          run.inFlight--;
          this.settle(run);
        }
        if (pcm && !queued) recording.unstage(pcm);
      });
    }
  }

  private startRun(): Run {
    const run: Run = {
      frames: [],
      duration: 0,
      owner: observedId(this.session.activity?.currentSpeech?._agentTurnSpan),
      // A later segment of speech already in progress.
      speaking: observedId(this.session.agentSpeakingSpan),
      unclaimed: [],
      ranges: [],
      inFlight: 0,
      processed: 0,
      hadProgress: false,
    };
    this.runs.push(run);
    this.recording?.holds.set(
      run,
      Math.max(0, Date.now() - this.origin - 1000),
    );
    return run;
  }

  private started(event: { createdAt: number }): void {
    // Captured frames start a run; otherwise playback is the first sign of one.
    // A repeated start while a run is still playing is not a new run.
    const run =
      this.runs.find((r) => r.started === undefined) ??
      (this.runs.length ? undefined : this.startRun());
    if (run) run.started = event.createdAt;
  }

  private progressed(event: PlaybackProgressedEvent): void {
    const run = this.runs[0];
    if (!run) return;
    if (run.ranges.length >= MAX_RANGES) {
      this.recording?.stop("playout_range_limit");
      return;
    }
    run.hadProgress = true;
    run.ranges.push({
      startedAt: event.startedAt,
      offset: event.offset,
      duration: event.duration,
    });
    this.settle(run);
  }

  private finished(event: PlaybackFinishedEvent): void {
    const run = this.runs.find((r) => !r.finished);
    // The playout's own speech; sinks that never report a start have no run.
    const speaking = run
      ? (run.speaking ??= observedId(this.session.agentSpeakingSpan))
      : observedId(this.session.agentSpeakingSpan);
    const row = speaking ? this.resolve(speaking) : undefined;
    if (
      row &&
      event.interrupted &&
      typeof event.synchronizedTranscript !== "string"
    )
      row.unheard = true;
    if (!run) return;
    run.finished = event;
    this.settle(run);
  }

  private discard(run: Run): void {
    this.recording?.drop(run);
  }

  /** Confirmed playout: speech selections always; heard frames when recording. */
  private settle(run: Run): void {
    const { finished } = run;
    if (
      run.inFlight ||
      (!finished && !run.ranges.length) ||
      !this.runs.includes(run)
    )
      return;
    if (finished) {
      this.runs.splice(this.runs.indexOf(run), 1);
      if (this.current === run) this.current = undefined;
    }
    run.speaking ??= observedId(this.session.agentSpeakingSpan);
    const ranges = run.ranges.splice(0);
    // Sinks without progress events confirm one contiguous run from its start.
    const contiguous =
      finished &&
      !run.hadProgress &&
      run.started !== undefined &&
      !finished.interrupted &&
      // LiveKit can pause a sink that supports it mid-playout.
      !this.sink.canPause;
    if (contiguous)
      ranges.push({
        startedAt: run.started!,
        offset: 0,
        duration: this.recording
          ? Math.min(run.duration, finished.playbackPosition * 1000)
          : finished.playbackPosition * 1000,
      });
    const valid = ranges.filter(
      (range) =>
        [range.startedAt, range.offset, range.duration].every(
          Number.isFinite,
        ) && range.duration >= 0,
    );
    for (const range of valid) {
      const start = range.startedAt - this.origin;
      this.play(run, { start, end: start + range.duration });
    }
    this.recording?.confirm(
      run,
      ranges,
      !!finished && !run.hadProgress && !contiguous,
    );
    if (finished) this.publish(run, finished);
  }

  /** Places played speech on its speech row once that row is known. */
  private play(run: Run, interval: AudioInterval): void {
    if (run.unclaimed.length < MAX_RANGES) run.unclaimed.push(interval);
    this.claim(run);
  }

  private claim(run: Run): void {
    const row = run.speaking && this.resolve(run.speaking);
    if (!row || row.owner || row.name !== "agent_speaking") return;
    for (const interval of run.unclaimed.splice(0)) played(row, interval);
  }

  /** Publishes a finished run's selections and native playback event. */
  private publish(run: Run, finished: PlaybackFinishedEvent): void {
    if (run.owner) {
      const events = this.playbackEvents.get(run.owner) ?? [];
      if (events.length < MAX_EVENTS)
        events.push({
          name: "playbackFinished",
          time_unix_ms: Date.now(),
          attributes: {
            playbackPosition: finished.playbackPosition,
            interrupted: finished.interrupted,
            ...(finished.synchronizedTranscript !== undefined &&
            this.piiAllowed()
              ? { synchronizedTranscript: finished.synchronizedTranscript }
              : {}),
          },
        });
      this.playbackEvents.set(run.owner, events);
    }
    for (const id of [run.owner, run.speaking]) {
      const row = id ? this.resolve(id) : undefined;
      if (!row || row.owner) continue;
      const events = this.playbackEvents.get(id!);
      const selections = row.played && audioSelections(row.played);
      if (events || selections)
        row.span.log({
          metadata: {
            ...(selections ? { "audio.selections": selections } : {}),
            ...(events ? { "contrib.livekit.playback_events": events } : {}),
          },
        });
    }
  }
}

export const _exportsForTestingOnly = {
  LiveKitTracing,
  Recording,
  Playback,
  requestMetadata,
};

export function registerLiveKitInstrumentation(
  streamingAttachmentBufferBytes = DEFAULT_STREAMING_ATTACHMENT_BUFFER_BYTES,
  audio?: false | AudioEncodingConfig,
): void {
  new LiveKitInstrumentationConsumer().register(
    streamingAttachmentBufferBytes,
    audio,
  );
}
