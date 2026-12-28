import type { InstrumentationConfig } from "../orchestrion-js";
import {
  smithyClientChannels,
  smithyCoreChannels,
} from "../../instrumentation/providers/bedrock-runtime-interceptors";

export const bedrockRuntimeConfigs: InstrumentationConfig[] = [
  {
    channelName: smithyCoreChannels.clientSend.channelName,
    module: {
      name: "@smithy/core",
      versionRange: ">=3.0.0 <4.0.0",
      filePath: "dist-cjs/submodules/client/index.js",
    },
    functionQuery: {
      className: "Client",
      methodName: "send",
    },
  },
  {
    channelName: smithyCoreChannels.clientSend.channelName,
    module: {
      name: "@smithy/core",
      versionRange: ">=3.0.0 <4.0.0",
      filePath: "dist-es/submodules/client/smithy-client/client.js",
    },
    functionQuery: {
      className: "Client",
      methodName: "send",
    },
  },
  {
    // Starting in 4.13.0, @smithy/smithy-client re-exports Client from @smithy/core.
    channelName: smithyClientChannels.clientSend.channelName,
    module: {
      name: "@smithy/smithy-client",
      versionRange: ">=3.0.0 <4.13.0",
      filePath: "dist-cjs/index.js",
    },
    functionQuery: {
      className: "Client",
      methodName: "send",
    },
  },
  {
    channelName: smithyClientChannels.clientSend.channelName,
    module: {
      name: "@smithy/smithy-client",
      versionRange: ">=3.0.0 <4.13.0",
      filePath: "dist-es/client.js",
    },
    functionQuery: {
      className: "Client",
      methodName: "send",
    },
  },
];
