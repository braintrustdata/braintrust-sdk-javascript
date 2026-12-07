const aiPackageName = process.env.AI_SDK_PACKAGE_NAME ?? "ai-sdk-v7-latest";
const anthropicPackageName =
  process.env.AI_SDK_ANTHROPIC_PACKAGE_NAME ?? "ai-sdk-anthropic-v7-latest";
const coherePackageName =
  process.env.AI_SDK_COHERE_PACKAGE_NAME ?? "ai-sdk-cohere-v7-latest";
const openaiPackageName =
  process.env.AI_SDK_OPENAI_PACKAGE_NAME ?? "ai-sdk-openai-v7-latest";
const workflowPackageName = process.env.AI_SDK_WORKFLOW_PACKAGE_NAME;
const workflowAIPackageName = process.env.AI_SDK_WORKFLOW_AI_PACKAGE_NAME;
const workflowV2PackageName = process.env.AI_SDK_WORKFLOW_V2_PACKAGE_NAME;
import * as pinnedWorkflowAI from "ai";
import * as pinnedWorkflow from "ai-sdk-workflow-v1";
const ai = await import(aiPackageName);
const { anthropic, createAnthropic } = await import(anthropicPackageName);
const { cohere, createCohere } = await import(coherePackageName);
const { createOpenAI, openai } = await import(openaiPackageName);
const workflow = workflowPackageName
  ? workflowPackageName === "ai-sdk-workflow-v1"
    ? pinnedWorkflow
    : await import(workflowPackageName)
  : undefined;
const workflowAI = workflowAIPackageName
  ? workflowAIPackageName === "ai"
    ? pinnedWorkflowAI
    : await import(workflowAIPackageName)
  : undefined;
import { getInstalledPackageVersion } from "../../helpers/provider-runtime.mjs";
import { runAutoAISDKInstrumentationOrExit } from "./scenario.impl.mjs";

runAutoAISDKInstrumentationOrExit({
  agentClassExport: "ToolLoopAgent",
  codeModeModes: ["auto-hook", "combined"],
  ai,
  anthropic,
  createAnthropic,
  cohere,
  createCohere,
  createOpenAI,
  directModelWrapping: true,
  maxTokensKey: "maxOutputTokens",
  openai,
  sdkVersion: await getInstalledPackageVersion(import.meta.url, aiPackageName),
  supportsAgentToolLoop: true,
  supportsDenyOutputOverrideScenario: false,
  supportsEmbedMany: true,
  supportsEvaluate: true,
  supportsEvaluateStringModel:
    process.env.AI_SDK_SUPPORTS_EVALUATE_STRING_MODEL !== "false",
  supportsGenerateObject: true,
  supportsGenerateImage: false,
  supportsOpenAICacheScenario: false,
  supportsOutputObjectScenario: true,
  supportsProviderCacheAssertions: true,
  supportsStreamObject: true,
  supportsToolExecution: true,
  ...(workflow && workflowPackageName
    ? {
        workflow,
        workflowAI,
        workflowVersion: await getInstalledPackageVersion(
          import.meta.url,
          workflowPackageName,
        ),
      }
    : {}),
  ...(workflowV2PackageName
    ? {
        workflowV2: await import(workflowV2PackageName),
        workflowV2Version: await getInstalledPackageVersion(
          import.meta.url,
          workflowV2PackageName,
        ),
      }
    : {}),
  toolSchemaKey: "inputSchema",
});
