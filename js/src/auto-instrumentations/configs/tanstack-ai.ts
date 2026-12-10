import type { InstrumentationConfig } from "../orchestrion-js";
import { tanStackAIChannels } from "../../instrumentation/providers/tanstack-ai-interceptors";

// @tanstack/ai ships ESM only, with each activity in its own module.
export const tanStackAIConfigs: InstrumentationConfig[] = (
  ["chat", "embed"] as const
).map((functionName) => ({
  channelName: tanStackAIChannels[functionName].channelName,
  module: {
    name: "@tanstack/ai",
    versionRange: ">=0.54.0 <2.0.0",
    filePath: `dist/esm/activities/${functionName}/index.js`,
  },
  functionQuery: { functionName },
}));
