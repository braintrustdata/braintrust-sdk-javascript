import { expect, test } from "vite-plus/test";
import {
  prepareScenarioDir,
  resolveScenarioDir,
  withScenarioHarness,
} from "../../helpers/scenario-harness";
import { findAllSpans } from "../../helpers/trace-selectors";

const originalScenarioDir = resolveScenarioDir(import.meta.url);
const scenarioDir = await prepareScenarioDir({
  scenarioDir: originalScenarioDir,
});
for (const variantKey of ["code-mode-v2", "code-mode-v2-latest"]) {
  for (const mode of ["wrapped", "auto", "combined"]) {
    test(`${variantKey} ${mode} traces host tools inside code mode`, async () => {
      await withScenarioHarness(async (harness) => {
        await harness.runNodeScenarioDir({
          scenarioDir,
          entry: "scenario.mjs",
          nodeArgs:
            mode === "wrapped" ? [] : ["--import", "braintrust/hook.mjs"],
          env: { AI_SDK_MODE: mode, AI_SDK_CODE_MODE_PACKAGE_NAME: variantKey },
          runContext: { variantKey, originalScenarioDir, cassette: false },
        });
        const events = harness.events();
        const execution = findAllSpans(events, "codeMode");
        const tool = findAllSpans(events, "double");
        expect(execution).toHaveLength(1);
        expect(tool).toHaveLength(1);
        expect(tool[0].span.parentIds).toEqual([execution[0].span.id]);
        expect(tool[0].input).toEqual({ value: 4 });
        expect(tool[0].output).toBe(8);
      });
    }, 120_000);
  }
}
