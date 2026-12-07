import * as ai from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { runAISDKCodeMode } from "../../helpers/ai-sdk-code-mode.mjs";
import { runTracedScenario } from "../../helpers/provider-runtime.mjs";

const namespace = await import(process.env.AI_SDK_CODE_MODE_PACKAGE_NAME);
const scenario = "ai-sdk-code-mode-v2-instrumentation";
await runTracedScenario({
  projectNameBase: scenario,
  rootName: scenario,
  metadata: { scenario },
  async callback() {
    for (const mode of process.env.AI_SDK_CODE_MODE_MODES.split(",")) {
      await runAISDKCodeMode(mode, namespace, ai, createOpenAI);
    }
  },
});
