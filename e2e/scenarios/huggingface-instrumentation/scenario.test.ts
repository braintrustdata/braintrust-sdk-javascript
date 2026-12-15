import { describe } from "vite-plus/test";
import { describeVariant } from "../../helpers/describe-variant";
import {
  prepareScenarioDir,
  readInstalledPackageVersion,
  resolveScenarioDir,
} from "../../helpers/scenario-harness";
import { defineHuggingFaceInstrumentationAssertions } from "./assertions";
import {
  HUGGINGFACE_SCENARIO_SPECS,
  HUGGINGFACE_SCENARIO_TIMEOUT_MS,
} from "./scenario.impl.mjs";

const originalScenarioDir = resolveScenarioDir(import.meta.url);
const scenarioDir = await prepareScenarioDir({
  scenarioDir: originalScenarioDir,
});

const huggingFaceScenarios = await Promise.all(
  HUGGINGFACE_SCENARIO_SPECS.map(async (scenario) => ({
    ...scenario,
    version: await readInstalledPackageVersion(
      scenarioDir,
      scenario.dependencyName,
    ),
  })),
);

describe.concurrent("variants", () => {
  for (const scenario of huggingFaceScenarios) {
    describeVariant(`huggingface inference sdk ${scenario.version}`, () => {
      defineHuggingFaceInstrumentationAssertions({
        name: "wrapped instrumentation",
        runScenario: async ({ runScenarioDir }) => {
          await runScenarioDir({
            entry: scenario.wrapperEntry,
            env: { HUGGINGFACE_PACKAGE_NAME: scenario.dependencyName },
            runContext: {
              variantKey: scenario.snapshotName,
              originalScenarioDir,
            },
            scenarioDir,
            timeoutMs: HUGGINGFACE_SCENARIO_TIMEOUT_MS,
          });
        },
        snapshotName: `${scenario.snapshotName}-wrapped`,
        supportsToolCalls: scenario.supportsToolCalls,
        testFileUrl: import.meta.url,
        timeoutMs: HUGGINGFACE_SCENARIO_TIMEOUT_MS,
      });

      defineHuggingFaceInstrumentationAssertions({
        name: "auto-hook instrumentation",
        runScenario: async ({ runNodeScenarioDir }) => {
          await runNodeScenarioDir({
            entry: scenario.autoEntry,
            env: { HUGGINGFACE_PACKAGE_NAME: scenario.dependencyName },
            nodeArgs: ["--import", "braintrust/hook.mjs"],
            runContext: {
              variantKey: scenario.snapshotName,
              originalScenarioDir,
            },
            scenarioDir,
            timeoutMs: HUGGINGFACE_SCENARIO_TIMEOUT_MS,
          });
        },
        snapshotName: `${scenario.snapshotName}-auto-hook`,
        supportsToolCalls: scenario.supportsToolCalls,
        testFileUrl: import.meta.url,
        timeoutMs: HUGGINGFACE_SCENARIO_TIMEOUT_MS,
      });
    });
  }
});
