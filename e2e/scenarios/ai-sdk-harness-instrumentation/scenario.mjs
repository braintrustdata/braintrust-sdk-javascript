import {
  runHarnessAgentScenario,
  runHarnessSteerScenario,
} from "./scenario.impl.mjs";

const harnessPackageName =
  process.env.AI_SDK_HARNESS_PACKAGE_NAME ?? "ai-sdk-harness-v1-latest";
const { HarnessAgent } = await import(`${harnessPackageName}/agent`);

const runScenario =
  process.env.AI_SDK_HARNESS_SCENARIO === "steer"
    ? runHarnessSteerScenario
    : runHarnessAgentScenario;
await runScenario(HarnessAgent);
