import { wrapTanStackAI } from "braintrust";
import { runMain } from "../../helpers/provider-runtime.mjs";
import { runTanStackAIInstrumentationScenario } from "./scenario.impl.mjs";

const variant = process.env.TANSTACK_AI_VARIANT ?? "v1-latest";

runMain(async () => {
  const ai = await import(`tanstack-ai-${variant}`);
  const openai = await import(`tanstack-ai-openai-${variant}`);
  await runTanStackAIInstrumentationScenario({
    ai: wrapTanStackAI(ai),
    openai,
  });
});
