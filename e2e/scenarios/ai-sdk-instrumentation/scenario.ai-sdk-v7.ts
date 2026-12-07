const aiPackageName = process.env.AI_SDK_PACKAGE_NAME ?? "ai-sdk-v7-latest";
const anthropicPackageName =
  process.env.AI_SDK_ANTHROPIC_PACKAGE_NAME ?? "ai-sdk-anthropic-v7-latest";
const coherePackageName =
  process.env.AI_SDK_COHERE_PACKAGE_NAME ?? "ai-sdk-cohere-v7-latest";
const openaiPackageName =
  process.env.AI_SDK_OPENAI_PACKAGE_NAME ?? "ai-sdk-openai-v7-latest";
const workflowV2PackageName = process.env.AI_SDK_WORKFLOW_V2_PACKAGE_NAME;
import { braintrustAISDKTelemetry, wrapAISDK } from "braintrust";
import {
  getInstalledPackageVersion,
  runMain,
} from "../../helpers/scenario-runtime";
import { runAutoAISDKInstrumentation } from "./scenario.impl.mjs";

runMain(async () => {
  const ai = await import(aiPackageName);
  const { anthropic, createAnthropic } = await import(anthropicPackageName);
  const { cohere, createCohere } = await import(coherePackageName);
  const { createOpenAI, openai } = await import(openaiPackageName);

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
