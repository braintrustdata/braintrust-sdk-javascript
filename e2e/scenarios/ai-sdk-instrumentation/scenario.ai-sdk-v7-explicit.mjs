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
import { braintrustAISDKTelemetry, wrapAISDK } from "braintrust";
import {
  getInstalledPackageVersion,
  runMain,
} from "../../helpers/provider-runtime.mjs";
import { runAutoAISDKInstrumentation } from "./scenario.impl.mjs";

runMain(async () => {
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

  ai.registerTelemetry(braintrustAISDKTelemetry());

  await runAutoAISDKInstrumentation({
    agentClassExport: "ToolLoopAgent",
    codeModeModes: ["wrapped"],
    ai,
    anthropic,
    createAnthropic,
    cohere,
    createCohere,
    createOpenAI,
    directModelWrapping: true,
    explicitTelemetry: true,
    maxTokensKey: "maxOutputTokens",
    openai,
    sdkVersion: await getInstalledPackageVersion(
      import.meta.url,
      aiPackageName,
    ),
    supportsDenyOutputOverrideScenario: false,
    supportsAgentToolLoop: true,
    supportsEmbedMany: true,
    supportsEvaluate: true,
    supportsEvaluateStringModel:
      process.env.AI_SDK_SUPPORTS_EVALUATE_STRING_MODEL !== "false",
    evaluate: ai.experimental_decide ?? wrapAISDK(ai).experimental_evaluate,
    supportsGenerateObject: true,
    supportsGenerateImage: false,
    supportsOpenAICacheScenario: false,
    supportsOutputObjectScenario: true,
    supportsProviderCacheAssertions: true,
    supportsStreamObject: true,
    supportsToolExecution: true,
    ...(workflow && workflowPackageName
      ? {
          workflow: wrapAISDK(workflow),
          workflowAI,
          workflowVersion: await getInstalledPackageVersion(
            import.meta.url,
            workflowPackageName,
          ),
        }
      : {}),
    ...(workflowV2PackageName
      ? {
          workflowV2: wrapAISDK(await import(workflowV2PackageName)),
          workflowV2Version: await getInstalledPackageVersion(
            import.meta.url,
            workflowV2PackageName,
          ),
        }
      : {}),
    toolSchemaKey: "inputSchema",
  });
});
