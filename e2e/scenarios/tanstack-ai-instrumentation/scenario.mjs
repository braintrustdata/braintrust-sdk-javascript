import { runMain } from "../../helpers/provider-runtime.mjs";
import { runTanStackAIInstrumentationScenario } from "./scenario.impl.mjs";

const variant = process.env.TANSTACK_AI_VARIANT ?? "v1-latest";
const ai = await import(`tanstack-ai-${variant}`);
const openai = await import(`tanstack-ai-openai-${variant}`);

runMain(async () => runTanStackAIInstrumentationScenario({ ai, openai }));
