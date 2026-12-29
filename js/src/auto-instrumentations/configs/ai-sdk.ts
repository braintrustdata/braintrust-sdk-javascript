import type { InstrumentationConfig } from "../orchestrion-js";
import {
  aiSDKChannels,
  codeModeChannels,
  harnessAgentChannels,
  workflowAgentChannels,
} from "../../instrumentation/providers/ai-sdk-interceptors";

// Starting in 7.1.14, the entrypoint re-exports core and realtime APIs
// from separate chunks with content hashes in their filenames.
const coreModule = {
  name: "ai",
  versionRange: ">=7.1.14 <8.0.0",
  filePath: "dist/core-*.js",
};

const v71EntryModule = {
  name: "ai",
  versionRange: ">=7.1.0 <7.1.14",
  filePath: "dist/index.js",
};

/**
 * Instrumentation configurations for the Vercel AI SDK.
 *
 * These configs define which functions to instrument and what channel
 * to emit events on. They are used by orchestrion-js to perform AST
 * transformation at build-time or load-time.
 *
 * NOTE: Channel names should NOT include the braintrust: prefix. The code-transformer
 * will prepend "orchestrion:ai-sdk:" to these names, resulting in final channel names like:
 * "orchestrion:ai-sdk:generateText"
 */
export const aiSDKConfigs: InstrumentationConfig[] = [
  ...(
    [
      ["experimental_generateVideo", aiSDKChannels.generateVideo.channelName],
      ["streamSpeech", aiSDKChannels.streamSpeech.channelName],
      ["streamTranscription", aiSDKChannels.streamTranscription.channelName],
      [
        "streamSpeechTranslation",
        aiSDKChannels.streamSpeechTranslation.channelName,
      ],
    ] as const
  ).flatMap(([functionName, channelName]) =>
    [v71EntryModule, coreModule].map((module) => ({
      channelName,
      module,
      functionQuery: { functionName },
    })),
  ),
  ...(["generate", "stream"] as const).map((methodName) => ({
    channelName: workflowAgentChannels[methodName].channelName,
    module: {
      name: "@ai-sdk/workflow",
      versionRange: ">=2.0.0 <3.0.0",
      filePath: "dist/index.js",
    },
    functionQuery: { className: "WorkflowAgent", methodName, index: 0 },
  })),
  ...(
    [
      ["connect", aiSDKChannels.realtimeConnect.channelName],
      ["disconnect", aiSDKChannels.realtimeDisconnect.channelName],
    ] as const
  ).flatMap(([methodName, channelName]) =>
    [v71EntryModule, { ...coreModule, filePath: "dist/realtime-*.js" }].map(
      (module) => ({
        channelName,
        module,
        functionQuery: {
          className: "AbstractRealtimeSession",
          methodName,
          index: 0,
        },
      }),
    ),
  ),
  ...(["steer", "queue"] as const).flatMap((methodName) =>
    [v71EntryModule, coreModule].map((module) => ({
      channelName: aiSDKChannels[methodName].channelName,
      module,
      functionQuery: { className: "DefaultSteering", methodName, index: 0 },
    })),
  ),
  // Think needs the synchronous invocation boundary to keep its task open
  // until v7's asynchronous telemetry callbacks take over.
  ...[
    { name: "ai", versionRange: ">=7.0.0 <7.1.14", filePath: "dist/index.js" },
    coreModule,
  ].map((module) => ({
    channelName: aiSDKChannels.streamTextV7.channelName,
    module,
    functionQuery: { functionName: "streamText" },
  })),
  {
    channelName: codeModeChannels.run.channelName,
    module: {
      name: "@ai-sdk/code-mode",
      versionRange: ">=1.0.100 <3.0.0",
      filePath: "dist/run-code-mode.js",
    },
    functionQuery: { functionName: "runCodeMode" },
  },
  // Extraction gained telemetry callbacks in 7.0.178.
  {
    channelName: aiSDKChannels.extract.channelName,
    module: {
      name: "ai",
      versionRange: ">=7.0.176 <7.0.178",
      filePath: "dist/index.js",
    },
    functionQuery: {
      functionName: "experimental_extract",
      isExportAlias: true,
    },
  },
  // Older evaluation releases have no telemetry callbacks. Newer versions use
  // the telemetry dispatcher below, including the renamed decision API.
  {
    channelName: aiSDKChannels.evaluate.channelName,
    module: {
      name: "ai",
      versionRange: ">=7.0.103 <7.0.111",
      filePath: "dist/index.js",
    },
    functionQuery: {
      functionName: "experimental_evaluate",
      isExportAlias: true,
    },
  },
  // HarnessAgent turn methods are published only from the package's ESM
  // `./agent` entrypoint. Target the class binding so similarly named getters
  // on stream result classes are not mistaken for agent turn methods.
  ...[
    ["experimental_steer", harnessAgentChannels.steer.channelName],
    ["createSession", harnessAgentChannels.createSession.channelName],
    ["generate", harnessAgentChannels.generate.channelName],
    ["stream", harnessAgentChannels.stream.channelName],
    ["continueGenerate", harnessAgentChannels.continueGenerate.channelName],
    ["continueStream", harnessAgentChannels.continueStream.channelName],
  ].map(([methodName, channelName]) => ({
    channelName,
    module: {
      name: "@ai-sdk/harness",
      versionRange: ">=1.0.0 <3.0.0",
      filePath: "dist/agent/index.js",
    },
    functionQuery: {
      className: "HarnessAgent",
      methodName,
      index: 0,
    },
  })),

  // A v6 string model resolves against the SDK's private default Gateway.
  // The public generation functions only receive the string in hook mode.
  ...["dist/index.mjs", "dist/index.js"].map((filePath) => ({
    channelName: aiSDKChannels.resolveLanguageModel.channelName,
    module: { name: "ai", versionRange: ">=6.0.0 <7.0.0", filePath },
    functionQuery: { functionName: "resolveLanguageModel" },
  })),

  // Async generation and embedding functions supported by AI SDK v4-v6.
  ...[
    ["generateText", aiSDKChannels.generateText.channelName],
    ["generateObject", aiSDKChannels.generateObject.channelName],
    ["embed", aiSDKChannels.embed.channelName],
    ["embedMany", aiSDKChannels.embedMany.channelName],
  ].flatMap(([functionName, channelName]) =>
    ["dist/index.mjs", "dist/index.js"].map((filePath) => ({
      channelName,
      module: {
        name: "ai",
        versionRange: ">=4.0.0 <7.0.0",
        filePath,
      },
      functionQuery: {
        functionName,
      },
    })),
  ),

  // Public bindings are shared by the experimental and stable export names.
  ...(
    [
      ["generateSpeech", "4.3.6"],
      ["transcribe", "4.3.6"],
      ["generateImage", "6.0.0"],
    ] as const
  ).flatMap(([functionName, minVersion]) =>
    [
      ...["dist/index.mjs", "dist/index.js"].map((filePath) => ({
        name: "ai",
        versionRange: `>=${minVersion} <7.1.14`,
        filePath,
      })),
      coreModule,
    ].map((module) => ({
      channelName: aiSDKChannels[functionName].channelName,
      module,
      functionQuery: { functionName },
    })),
  ),

  // In v5, image generation was only exposed via the experimental alias.
  ...["dist/index.mjs", "dist/index.js"].map((filePath) => ({
    channelName: aiSDKChannels.generateImage.channelName,
    module: { name: "ai", versionRange: ">=5.0.0 <6.0.0", filePath },
    functionQuery: {
      functionName: "experimental_generateImage",
      isExportAlias: true,
    },
  })),

  // Streaming functions are synchronous starting in AI SDK v4.
  ...[
    ["streamText", aiSDKChannels.streamTextSync.channelName],
    ["streamObject", aiSDKChannels.streamObjectSync.channelName],
  ].flatMap(([functionName, channelName]) =>
    ["dist/index.mjs", "dist/index.js"].map((filePath) => ({
      channelName,
      module: {
        name: "ai",
        versionRange: ">=4.0.0 <7.0.0",
        filePath,
      },
      functionQuery: {
        functionName,
      },
    })),
  ),

  // rerank - async function
  {
    channelName: aiSDKChannels.rerank.channelName,
    module: {
      name: "ai",
      versionRange: ">=5.0.0 <7.0.0",
      filePath: "dist/index.mjs",
    },
    functionQuery: {
      functionName: "rerank",
    },
  },
  {
    channelName: aiSDKChannels.rerank.channelName,
    module: {
      name: "ai",
      versionRange: ">=5.0.0 <7.0.0",
      filePath: "dist/index.js",
    },
    functionQuery: {
      functionName: "rerank",
    },
  },

  // AI SDK v7 exposes its telemetry lifecycle through a dispatcher created for
  // each operation. Through 7.0.177 it was bundled in the entrypoints.
  // Patching the dispatcher also captures operations without explicit telemetry.
  ...["dist/index.js", "dist/internal/index.js"].map((filePath) => ({
    channelName: aiSDKChannels.v7CreateTelemetryDispatcher.channelName,
    module: {
      name: "ai",
      versionRange: ">=7.0.0-0 <7.0.178",
      filePath,
    },
    functionQuery: {
      functionName: "createTelemetryDispatcher",
    },
  })),

  // Starting in 7.0.178, both entrypoints import the same dispatcher.
  ...[
    {
      name: "ai",
      versionRange: ">=7.0.178 <7.1.14",
      filePath: "dist/default-stop-condition-*.js",
    },
    coreModule,
  ].map((module) => ({
    channelName: aiSDKChannels.v7CreateTelemetryDispatcher.channelName,
    module,
    functionQuery: {
      functionName: "createTelemetryDispatcher",
    },
  })),

  // Agent.generate - async method (v5 only)
  // The compiled AI SDK bundle emits this as an anonymous class method, so we
  // target the first async `generate` method in the file instead of a class name.
  {
    channelName: aiSDKChannels.agentGenerate.channelName,
    module: {
      name: "ai",
      versionRange: ">=5.0.0 <6.0.0",
      filePath: "dist/index.mjs",
    },
    functionQuery: {
      methodName: "generate",
      index: 0,
    },
  },
  {
    channelName: aiSDKChannels.agentGenerate.channelName,
    module: {
      name: "ai",
      versionRange: ">=5.0.0 <6.0.0",
      filePath: "dist/index.js",
    },
    functionQuery: {
      methodName: "generate",
      index: 0,
    },
  },

  // Agent.stream - sync method (v5 only)
  // The compiled AI SDK bundle emits this as an anonymous class method, so we
  // target the first sync `stream` method in the file instead of a class name.
  {
    channelName: aiSDKChannels.agentStreamSync.channelName,
    module: {
      name: "ai",
      versionRange: ">=5.0.0 <6.0.0",
      filePath: "dist/index.mjs",
    },
    functionQuery: {
      methodName: "stream",
      index: 0,
    },
  },
  {
    channelName: aiSDKChannels.agentStreamSync.channelName,
    module: {
      name: "ai",
      versionRange: ">=5.0.0 <6.0.0",
      filePath: "dist/index.js",
    },
    functionQuery: {
      methodName: "stream",
      index: 0,
    },
  },

  // ToolLoopAgent.generate - async method (v6 only, Experimental_Agent is an alias)
  // The compiled AI SDK bundle emits this as an anonymous class method, so we
  // target the first async `generate` method in the file instead of a class name.
  {
    channelName: aiSDKChannels.toolLoopAgentGenerate.channelName,
    module: {
      name: "ai",
      versionRange: ">=6.0.0 <7.0.0",
      filePath: "dist/index.mjs",
    },
    functionQuery: {
      methodName: "generate",
      index: 0,
    },
  },
  {
    channelName: aiSDKChannels.toolLoopAgentGenerate.channelName,
    module: {
      name: "ai",
      versionRange: ">=6.0.0 <7.0.0",
      filePath: "dist/index.js",
    },
    functionQuery: {
      methodName: "generate",
      index: 0,
    },
  },

  // ToolLoopAgent.stream - async method (v6 only, Experimental_Agent is an alias)
  // The compiled AI SDK bundle emits this as an anonymous class method, so we
  // target the first async `stream` method in the file instead of a class name.
  {
    channelName: aiSDKChannels.toolLoopAgentStream.channelName,
    module: {
      name: "ai",
      versionRange: ">=6.0.0 <7.0.0",
      filePath: "dist/index.mjs",
    },
    functionQuery: {
      methodName: "stream",
      index: 0,
    },
  },
  {
    channelName: aiSDKChannels.toolLoopAgentStream.channelName,
    module: {
      name: "ai",
      versionRange: ">=6.0.0 <7.0.0",
      filePath: "dist/index.js",
    },
    functionQuery: {
      methodName: "stream",
      index: 0,
    },
  },
];
