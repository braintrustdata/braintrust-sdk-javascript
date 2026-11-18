import type { InstrumentationConfig } from "../orchestrion-js";
import {
  livekitChannels,
  livekitOpenAIChannels,
} from "../../instrumentation/providers/livekit-interceptors";

// Private lifecycle hooks: widen only after validating the supported release matrix.
const versionRange = ">=1.9.1 <1.12.0";
const targets: [
  keyof typeof livekitChannels,
  string,
  InstrumentationConfig["functionQuery"],
][] = [
  [
    "start",
    "voice/agent_session",
    { className: "AgentSession", methodName: "_startImpl" },
  ],
  [
    "close",
    "voice/agent_session",
    { className: "AgentSession", methodName: "closeImpl" },
  ],
  [
    "sessionEvent",
    "voice/agent_session",
    { className: "AgentSession", methodName: "emit" },
  ],
  [
    "activity",
    "voice/agent_activity",
    { className: "AgentActivity", methodName: "_startSessionImpl" },
  ],
  [
    "realtimeGeneration",
    "voice/agent_activity",
    { className: "AgentActivity", methodName: "_realtimeGenerationTaskImpl" },
  ],
  [
    "input",
    "voice/agent_activity",
    { className: "AgentActivity", methodName: "attachAudioInput" },
  ],
  [
    "pipeline",
    "voice/agent_activity",
    { className: "AgentActivity", methodName: "_pipelineReplyTaskImpl" },
  ],
  [
    "speechStart",
    "voice/agent_activity",
    { className: "AgentActivity", methodName: "onStartOfSpeech" },
  ],
  [
    "userTurn",
    "voice/agent_activity",
    { className: "AgentActivity", methodName: "onEndOfTurn" },
  ],
  [
    "userCompleted",
    "voice/agent_activity",
    { className: "AgentActivity", methodName: "userTurnCompleted" },
  ],
  [
    "vadInference",
    "voice/agent_activity",
    { className: "AgentActivity", methodName: "onVADInferenceDone" },
  ],
  [
    "speechEnd",
    "voice/agent_activity",
    { className: "AgentActivity", methodName: "onEndOfSpeech" },
  ],
  [
    "recognitionClose",
    "voice/audio_recognition",
    { className: "AudioRecognition", methodName: "close" },
  ],
  [
    "eouWait",
    "voice/audio_recognition",
    { className: "AudioRecognition", methodName: "ensureEouWaitSpan" },
  ],
  [
    "eouEvaluation",
    "voice/audio_recognition",
    { className: "AudioRecognition", methodName: "runEOUDetection" },
  ],
  [
    "eouEnd",
    "voice/audio_recognition",
    { className: "AudioRecognition", methodName: "endEouWaitSpan" },
  ],
  [
    "stt",
    "voice/audio_recognition",
    { className: "AudioRecognition", methodName: "processSTTEvent" },
  ],
  // LiveKit reads its project redaction setting from the job context.
  ["jobContext", "job", { functionName: "getJobContext" }],
  // These factories create the async inference workers inside the scoped call.
  // Suppressing here leaves tool execution and other session work instrumented.
  ["inference", "voice/generation", { functionName: "performLLMInference" }],
  ["inference", "voice/generation", { functionName: "performTTSInference" }],
  // Observe the native tracer at its stable function boundary; preserve providers.
  [
    "startSpan",
    "telemetry/traces",
    { className: "DynamicTracer", methodName: "startSpan" },
  ],
  [
    "startActiveSpan",
    "telemetry/traces",
    { className: "DynamicTracer", methodName: "startActiveSpan" },
  ],
  [
    "startActiveSpanSync",
    "telemetry/traces",
    { className: "DynamicTracer", methodName: "startActiveSpanSync" },
  ],
];

export const livekitConfigs: InstrumentationConfig[] = targets.map(
  ([channel, file, functionQuery]) => ({
    channelName: livekitChannels[channel].channelName,
    module: {
      name: "@livekit/agents",
      versionRange,
      filePath: `dist/${file}.js`,
    },
    functionQuery,
  }),
);

// Observe the public client injection boundary even when OpenAI tracing is off.
for (const [kind, className] of [
  ["llm", "LLM"],
  ["stt", "STT"],
  ["tts", "TTS"],
] as const)
  for (const extension of ["js", "cjs"])
    livekitConfigs.push({
      channelName: livekitOpenAIChannels[kind].channelName,
      module: {
        name: "@livekit/agents-plugin-openai",
        versionRange,
        filePath: `dist/${kind}.${extension}`,
      },
      functionQuery: {
        className,
        methodName: "constructor",
        isExportAlias: true,
      },
    });
