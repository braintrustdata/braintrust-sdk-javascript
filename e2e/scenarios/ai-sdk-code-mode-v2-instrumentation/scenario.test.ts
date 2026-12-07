import { resolveFileSnapshotPath } from "../../helpers/file-snapshot";
import { matchSpanTreeSnapshot } from "../../helpers/span-tree";
import { test } from "vite-plus/test";
import {
  prepareScenarioDir,
  resolveScenarioDir,
  withScenarioHarness,
} from "../../helpers/scenario-harness";
import { assertAISDKCodeModeInstrumentation } from "../ai-sdk-instrumentation/assertions";

const originalScenarioDir = resolveScenarioDir(import.meta.url);
const scenarioDir = await prepareScenarioDir({
  scenarioDir: originalScenarioDir,
});

for (const variantKey of ["code-mode-v2", "code-mode-v2-latest"]) {
  for (const modes of [["wrapped"], ["auto-hook", "combined"]]) {
    test(`${variantKey} traces ${modes.join(" and ")} execution`, async ({
      expect,
    }) => {
      await withScenarioHarness(async (harness) => {
        await harness.runNodeScenarioDir({
          entry: "scenario.mjs",
          nodeArgs: modes.includes("auto-hook")
            ? ["--import", "braintrust/hook.mjs"]
            : [],
          scenarioDir,
          env: {
            AI_SDK_CODE_MODE_PACKAGE_NAME: variantKey,
            AI_SDK_CODE_MODE_MODES: modes.join(","),
          },
          runContext: {
            variantKey,
            originalScenarioDir,
            cassette: modes.includes("auto-hook"),
          },
        });
        const events = harness.events();
        for (const mode of modes) {
          assertAISDKCodeModeInstrumentation(
            events,
            mode,
            "ai-sdk-code-mode-v2-instrumentation",
          );
        }
        await matchSpanTreeSnapshot(
          events,
          resolveFileSnapshotPath(
            import.meta.url,
            `${variantKey}-${modes[0]}.span-tree.json`,
          ),
          {
            snapshotExpect: expect,
            normalize: {
              additionalProviderIdKeys: ["callId"],
              omittedKeys: ["id", "performance", "prompt_cache_key"],
            },
          },
        );
      });
    }, 120_000);
  }
}
