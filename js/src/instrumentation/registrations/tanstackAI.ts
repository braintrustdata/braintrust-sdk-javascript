import { registerTanStackAIInstrumentation } from "../providers/tanstack-ai-instrumentation";
import { registry } from "../registry";

/** Enable this provider once across compatible SDK copies. */
export function registerInstrumentation(): void {
  registry.register("tanstackAI", () => {
    registerTanStackAIInstrumentation();
  });
}
