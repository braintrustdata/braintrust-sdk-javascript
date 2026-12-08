import type { InstrumentationConfig } from "../orchestrion-js";
import { cloudflareAIChatChannels } from "../../instrumentation/providers/cloudflare-ai-chat-interceptors";

const cloudflareAIChatVersionRange = ">=0.9.0 <0.10.0 || >=0.12.0 <0.12.4";

export const cloudflareAIChatConfigs: InstrumentationConfig[] = [
  {
    // 0.12.4 replaced the exclusive runner with a queued turn host. The host
    // calls onChatMessage through the facade that _forTurns returns, so wrap
    // the facade's onChatMessage.
    channelName: cloudflareAIChatChannels.forTurns.channelName,
    module: {
      name: "@cloudflare/ai-chat",
      versionRange: ">=0.12.4 <0.13.0",
      filePath: "dist/index.js",
    },
    functionQuery: { className: "AIChatAgent", methodName: "_forTurns" },
  },
  {
    // AIChatAgent subclasses replace onChatMessage, so there is no stable
    // public implementation for the transformer to target. This runner is
    // the narrowest shared boundary around every chat turn; keep the version
    // range tight because it is an internal method.
    channelName: cloudflareAIChatChannels.runExclusiveChatTurn.channelName,
    module: {
      name: "@cloudflare/ai-chat",
      versionRange: cloudflareAIChatVersionRange,
      filePath: "dist/index.js",
    },
    functionQuery: {
      className: "AIChatAgent",
      methodName: "_runExclusiveChatTurn",
    },
  },
];
