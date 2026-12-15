import type { InstrumentationConfig } from "../orchestrion-js";
import { cloudflareThinkChannels } from "../../instrumentation/providers/cloudflare-think-interceptors";

export const cloudflareThinkConfigs: InstrumentationConfig[] = [
  {
    channelName: cloudflareThinkChannels.runInferenceLoop.channelName,
    module: {
      name: "@cloudflare/think",
      versionRange: ">=0.13.0 <0.25.0",
      filePath: "dist/think.js",
    },
    functionQuery: {
      className: "Think",
      methodName: "_runInferenceLoop",
    },
  },
  {
    channelName: cloudflareThinkChannels.construct.channelName,
    module: {
      name: "@cloudflare/think",
      versionRange: ">=0.25.0 <0.26.0",
      filePath: "dist/think.js",
    },
    functionQuery: {
      className: "Think",
      methodName: "constructor",
    },
  },
];
