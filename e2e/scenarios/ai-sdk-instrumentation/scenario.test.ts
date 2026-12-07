import { describe } from "vite-plus/test";
import { describeVariant } from "../../helpers/describe-variant";
import {
  prepareScenarioDir,
  readInstalledPackageVersion,
  resolveScenarioDir,
} from "../../helpers/scenario-harness";
import { defineAISDKInstrumentationAssertions } from "./assertions";
import {
  AI_SDK_SCENARIO_SPECS,
  AI_SDK_SCENARIO_TIMEOUT_MS,
} from "./scenario.impl.mjs";

const originalScenarioDir = resolveScenarioDir(import.meta.url);
const scenarioDir = await prepareScenarioDir({
  scenarioDir: originalScenarioDir,
});
const aiSDKScenarios = await Promise.all(
  AI_SDK_SCENARIO_SPECS.map(async (scenario) => ({
    ...scenario,
    version: await readInstalledPackageVersion(
      scenarioDir,
      scenario.dependencyName,
    ),
  })),
);

function parseMajorVersion(version: string): number {
  const major = Number.parseInt(version.split(".")[0] ?? "", 10);
  return Number.isFinite(major) ? major : 0;
}

const describeVariants =
  process.env.BRAINTRUST_E2E_CASSETTE_MODE === "record" ||
  process.env.BRAINTRUST_E2E_CASSETTE_MODE === "record-missing"
    ? describe
    : describe.concurrent;

describeVariants("variants", () => {
  for (const scenario of aiSDKScenarios) {
    const sdkMajorVersion = parseMajorVersion(scenario.version);
    const supportsRichInputScenarios = sdkMajorVersion >= 5;
    const supportsDenyOutputOverrideScenario =
      scenario.supportsDenyOutputOverrideScenario ?? supportsRichInputScenarios;
    const supportsOpenAICacheAssertions =
      (scenario.supportsOpenAICacheScenario ?? supportsRichInputScenarios) &&
      sdkMajorVersion >= 5;
    const supportsOutputObjectScenario =
      scenario.supportsOutputObjectScenario ?? supportsRichInputScenarios;

    describeVariant(`ai sdk ${scenario.version}`, () => {
      defineAISDKInstrumentationAssertions({
        agentSpanName: scenario.agentSpanName,
        autoHook: false,
        name: scenario.wrapperTestName ?? "wrapped instrumentation",
        codeModeModes: scenario.codeModeModuleName ? ["wrapped"] : [],
        runScenario: async ({ runScenarioDir }) => {
          await runScenarioDir({
            entry: scenario.wrapperEntry,
            env: {
              BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS: "true",
              AI_SDK_PACKAGE_NAME: scenario.packageName,
              ...(scenario.codeModeModuleName
                ? {
                    AI_SDK_CODE_MODE_PACKAGE_NAME: scenario.codeModeModuleName,
                  }
                : {}),
              BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS: "true",
              AI_SDK_OPENAI_PACKAGE_NAME: scenario.openaiModuleName,
              AI_SDK_SUPPORTS_EVALUATE_STRING_MODEL: String(
                scenario.supportsEvaluateStringModel !== false,
              ),
              ...(scenario.anthropicModuleName
                ? {
                    AI_SDK_ANTHROPIC_PACKAGE_NAME: scenario.anthropicModuleName,
                  }
                : {}),
              ...(scenario.cohereModuleName
                ? { AI_SDK_COHERE_PACKAGE_NAME: scenario.cohereModuleName }
                : {}),
              ...(scenario.workflowModuleName
                ? { AI_SDK_WORKFLOW_PACKAGE_NAME: scenario.workflowModuleName }
                : {}),
              ...(scenario.workflowAIModuleName
                ? {
                    AI_SDK_WORKFLOW_AI_PACKAGE_NAME:
                      scenario.workflowAIModuleName,
                  }
                : {}),
              ...(scenario.workflowV2ModuleName
                ? {
                    AI_SDK_WORKFLOW_V2_PACKAGE_NAME:
                      scenario.workflowV2ModuleName,
                  }
                : {}),
            },
            runContext: {
              variantKey: scenario.snapshotName,
              originalScenarioDir,
            },
            scenarioDir,
            timeoutMs: AI_SDK_SCENARIO_TIMEOUT_MS,
          });
        },
        snapshotName: `${scenario.snapshotName}-${scenario.wrapperSnapshotSuffix ?? "wrapped"}`,
        supportsAgentToolLoop: scenario.supportsAgentToolLoop === true,
        supportsOpenAICacheAssertions,
        supportsProviderCacheAssertions:
          scenario.supportsProviderCacheAssertions,
        supportsDenyOutputOverrideScenario,
        supportsEmbedMany: scenario.supportsEmbedMany !== false,
        supportsEvaluate: scenario.supportsEvaluate === true,
        supportsEvaluateStringModel:
          scenario.supportsEvaluateStringModel !== false,
        supportsGenerateObject: scenario.supportsGenerateObject,
        supportsGenerateImage:
          scenario.supportsGenerateImage ?? sdkMajorVersion >= 5,
        supportsOutputObjectScenario,
        supportsRerank: scenario.supportsRerank !== false,
        supportsStreamObject: scenario.supportsStreamObject,
        supportsToolExecution: scenario.supportsToolExecution,
        supportsWorkflowAgent: scenario.supportsWorkflowAgent,
        supportsWorkflowAgentV2: !!scenario.workflowV2ModuleName,
        sdkMajorVersion,
        testFileUrl: import.meta.url,
        timeoutMs: AI_SDK_SCENARIO_TIMEOUT_MS,
      });

      defineAISDKInstrumentationAssertions({
        agentSpanName: scenario.agentSpanName,
        autoHook: true,
        name: "auto-hook instrumentation",
        codeModeModes: scenario.codeModeModuleName
          ? ["auto-hook", "combined"]
          : [],
        runScenario: async ({ runNodeScenarioDir }) => {
          await runNodeScenarioDir({
            entry: scenario.autoEntry,
            env: {
              BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS: "true",
              AI_SDK_PACKAGE_NAME: scenario.packageName,
              ...(scenario.codeModeModuleName
                ? {
                    AI_SDK_CODE_MODE_PACKAGE_NAME: scenario.codeModeModuleName,
                  }
                : {}),
              BRAINTRUST_AUTO_CAPTURE_ATTACHMENTS: "true",
              AI_SDK_OPENAI_PACKAGE_NAME: scenario.openaiModuleName,
              AI_SDK_SUPPORTS_EVALUATE_STRING_MODEL: String(
                scenario.supportsEvaluateStringModel !== false,
              ),
              ...(scenario.anthropicModuleName
                ? {
                    AI_SDK_ANTHROPIC_PACKAGE_NAME: scenario.anthropicModuleName,
                  }
                : {}),
              ...(scenario.cohereModuleName
                ? { AI_SDK_COHERE_PACKAGE_NAME: scenario.cohereModuleName }
                : {}),
              ...(scenario.workflowModuleName
                ? { AI_SDK_WORKFLOW_PACKAGE_NAME: scenario.workflowModuleName }
                : {}),
              ...(scenario.workflowAIModuleName
                ? {
                    AI_SDK_WORKFLOW_AI_PACKAGE_NAME:
                      scenario.workflowAIModuleName,
                  }
                : {}),
              ...(scenario.workflowV2ModuleName
                ? {
                    AI_SDK_WORKFLOW_V2_PACKAGE_NAME:
                      scenario.workflowV2ModuleName,
                  }
                : {}),
            },
            nodeArgs: ["--import", "braintrust/hook.mjs"],
            runContext: {
              variantKey: scenario.snapshotName,
              originalScenarioDir,
            },
            scenarioDir,
            timeoutMs: AI_SDK_SCENARIO_TIMEOUT_MS,
          });
        },
        snapshotName: `${scenario.snapshotName}-auto-hook`,
        supportsAgentToolLoop: scenario.supportsAgentToolLoop === true,
        supportsOpenAICacheAssertions,
        supportsProviderCacheAssertions:
          scenario.supportsProviderCacheAssertions,
        supportsDenyOutputOverrideScenario,
        supportsEmbedMany: scenario.supportsEmbedMany !== false,
        supportsEvaluate: scenario.supportsEvaluate === true,
        supportsEvaluateStringModel:
          scenario.supportsEvaluateStringModel !== false,
        supportsGenerateObject: scenario.supportsGenerateObject,
        supportsGenerateImage:
          scenario.supportsGenerateImage ?? sdkMajorVersion >= 5,
        supportsOutputObjectScenario,
        supportsRerank: scenario.supportsRerank !== false,
        supportsStreamObject: scenario.supportsStreamObject,
        supportsToolExecution: scenario.supportsToolExecution,
        supportsWorkflowAgent: scenario.supportsWorkflowAgent,
        supportsWorkflowAgentV2: !!scenario.workflowV2ModuleName,
        sdkMajorVersion,
        testFileUrl: import.meta.url,
        timeoutMs: AI_SDK_SCENARIO_TIMEOUT_MS,
      });
    });
  }
});
