import type { InstrumentationConfig } from "../orchestrion-js";
import {
  isInstrumentationIntegrationDisabled,
  readDisabledInstrumentationEnvConfig,
  type InstrumentationIntegrationsConfig,
} from "../../instrumentation/config";
import { aiSDKConfigs } from "./ai-sdk";
import { anthropicConfigs } from "./anthropic";
import { bedrockRuntimeConfigs } from "./bedrock-runtime";
import { claudeAgentSDKConfigs } from "./claude-agent-sdk";
import { cloudflareAIChatConfigs } from "./cloudflare-ai-chat";
import { cloudflareAgentsConfigs } from "./cloudflare-agents";
import { cloudflareThinkConfigs } from "./cloudflare-think";
import { cohereConfigs } from "./cohere";
import { cursorSDKConfigs } from "./cursor-sdk";
import { genkitConfigs } from "./genkit";
import { gitHubCopilotConfigs } from "./github-copilot";
import { googleADKConfigs } from "./google-adk";
import { googleGenerativeAIConfigs } from "./google-generative-ai";
import { googleGenAIConfigs } from "./google-genai";
import { groqConfigs } from "./groq";
import { huggingFaceConfigs } from "./huggingface";
import { huggingFaceTransformersConfigs } from "./huggingface-transformers";
import { langchainConfigs } from "./langchain";
import { langSmithConfigs } from "./langsmith";
import { livekitConfigs } from "./livekit";
import { mistralConfigs } from "./mistral";
import { langGraphSDKConfigs } from "./langgraph-sdk";
import { ollamaConfigs } from "./ollama";
import { openAIAgentsCoreConfigs } from "./openai-agents";
import { openaiConfigs } from "./openai";
import { openAICodexConfigs } from "./openai-codex";
import { openRouterConfigs } from "./openrouter";
import { openRouterAgentConfigs } from "./openrouter-agent";
import { piCodingAgentConfigs } from "./pi-coding-agent";
import { strandsAgentSDKConfigs } from "./strands-agent-sdk";
import { tanStackAIConfigs } from "./tanstack-ai";
import { deepgramConfigs } from "./deepgram";
import { falConfigs } from "./fal";
import { elevenLabsConfigs } from "./elevenlabs";
import { voyageAIConfigs } from "./voyageai";
import { mcpConfigs } from "./mcp";
import { fastMCPConfigs } from "./fastmcp";
import { mcpHandlerConfigs } from "./mcp-handler";
import { typeSafeConfigs } from "./typesafe";

interface InstrumentationConfigGroup {
  integrations: readonly (keyof InstrumentationIntegrationsConfig)[];
  configs: readonly InstrumentationConfig[];
}

const defaultInstrumentationConfigGroups: readonly InstrumentationConfigGroup[] =
  [
    { integrations: ["openai"], configs: openaiConfigs },
    {
      integrations: ["openaiCodexSDK"],
      configs: openAICodexConfigs,
    },
    { integrations: ["anthropic"], configs: anthropicConfigs },
    {
      integrations: ["awsBedrockRuntime"],
      configs: bedrockRuntimeConfigs,
    },
    {
      integrations: ["aisdk"],
      configs: aiSDKConfigs,
    },
    {
      integrations: ["claudeAgentSDK"],
      configs: claudeAgentSDKConfigs,
    },
    {
      integrations: ["cloudflareAIChat"],
      configs: cloudflareAIChatConfigs,
    },
    {
      integrations: ["cloudflareAgents"],
      configs: cloudflareAgentsConfigs,
    },
    {
      integrations: ["cloudflareThink"],
      configs: cloudflareThinkConfigs,
    },
    { integrations: ["cursorSDK"], configs: cursorSDKConfigs },
    {
      integrations: ["openAIAgents"],
      configs: openAIAgentsCoreConfigs,
    },
    {
      integrations: ["googleGenerativeAI"],
      configs: googleGenerativeAIConfigs,
    },
    {
      integrations: ["googleGenAI"],
      configs: googleGenAIConfigs,
    },
    {
      integrations: ["huggingface"],
      configs: [...huggingFaceConfigs, ...huggingFaceTransformersConfigs],
    },
    {
      integrations: ["langchain", "langgraph"],
      configs: langchainConfigs,
    },
    { integrations: ["langsmith"], configs: langSmithConfigs },
    { integrations: ["openrouter"], configs: openRouterConfigs },
    {
      integrations: ["openrouterAgent"],
      configs: openRouterAgentConfigs,
    },
    { integrations: ["mistral"], configs: mistralConfigs },
    { integrations: ["langgraphSDK"], configs: langGraphSDKConfigs },
    { integrations: ["ollama"], configs: ollamaConfigs },
    { integrations: ["googleADK"], configs: googleADKConfigs },
    { integrations: ["fal"], configs: falConfigs },
    { integrations: ["cohere"], configs: cohereConfigs },
    { integrations: ["groq"], configs: groqConfigs },
    {
      integrations: ["genkit"],
      configs: genkitConfigs,
    },
    {
      integrations: ["gitHubCopilot"],
      configs: gitHubCopilotConfigs,
    },
    {
      integrations: ["piCodingAgent"],
      configs: piCodingAgentConfigs,
    },
    {
      integrations: ["strandsAgentSDK"],
      configs: strandsAgentSDKConfigs,
    },
    {
      integrations: ["tanstackAI"],
      configs: tanStackAIConfigs,
    },
    {
      integrations: ["livekit"],
      configs: livekitConfigs,
    },
    {
      integrations: ["deepgram"],
      configs: deepgramConfigs,
    },
    {
      integrations: ["elevenlabs"],
      configs: elevenLabsConfigs,
    },
    {
      integrations: ["voyageai"],
      configs: voyageAIConfigs,
    },
    {
      integrations: ["mcp"],
      configs: mcpConfigs,
    },
    {
      integrations: ["fastmcp"],
      configs: fastMCPConfigs,
    },
    {
      integrations: ["mcpHandler"],
      configs: mcpHandlerConfigs,
    },
    {
      integrations: ["typesafe"],
      configs: typeSafeConfigs,
    },
    // Note: `@mastra/core` is not listed here because its instrumentation
    // doesn't go through the AST `code-transformer` matcher — Mastra's
    // content-hashed chunks make `filePath`-based matching too brittle.
    // Instead it's handled by the source-replacement entry in
    // `loader/special-case-patches.ts`, which both the runtime loader
    // (`hook.mjs` → `module-hooks.mts`/`cjs-patch.ts`) and the bundler plugin
    // (`bundler/plugin.ts`) call. The `mastra` env-var disable still works.
  ];

export function getDefaultInstrumentationConfigs({
  disabledIntegrationConfig,
}: {
  disabledIntegrationConfig?: InstrumentationIntegrationsConfig;
} = {}): InstrumentationConfig[] {
  return defaultInstrumentationConfigGroups.flatMap(
    ({ configs, integrations }) =>
      isInstrumentationIntegrationDisabled(
        disabledIntegrationConfig,
        ...integrations,
      )
        ? []
        : configs,
  );
}

export function getDefaultAutoInstrumentationConfigs(): InstrumentationConfig[] {
  return getDefaultInstrumentationConfigs({
    disabledIntegrationConfig: readDisabledInstrumentationEnvConfig(
      process.env.BRAINTRUST_DISABLE_INSTRUMENTATION,
    ).integrations,
  });
}
