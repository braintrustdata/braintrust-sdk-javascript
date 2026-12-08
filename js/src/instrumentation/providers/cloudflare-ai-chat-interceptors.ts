import { channel, defineInterceptor } from "../core/interceptor-definitions";

import type {
  CloudflareAIChatAgent,
  CloudflareAIChatResponseResult,
  CloudflareAIChatTurnCallback,
  CloudflareAIChatTurnOptions,
} from "../../vendor-sdk-types/cloudflare-ai-chat";

type CloudflareAIChatChannelContext = {
  self?: unknown;
};

export const cloudflareAIChatChannels = defineInterceptor(
  "@cloudflare/ai-chat",
  {
    runExclusiveChatTurn: channel<
      [string, CloudflareAIChatTurnCallback, CloudflareAIChatTurnOptions?],
      PromiseLike<unknown>,
      CloudflareAIChatChannelContext
    >({
      channelName: "AIChatAgent._runExclusiveChatTurn",
    }),

    forTurns: channel<[], unknown, CloudflareAIChatChannelContext>({
      channelName: "AIChatAgent._forTurns",
    }),
    onChatMessage: channel<
      Parameters<CloudflareAIChatAgent["onChatMessage"]>,
      Promise<unknown>,
      CloudflareAIChatChannelContext
    >({
      channelName: "AIChatAgent.onChatMessage",
    }),

    onChatResponse: channel<
      [CloudflareAIChatResponseResult],
      unknown,
      CloudflareAIChatChannelContext
    >({
      channelName: "AIChatAgent.onChatResponse",
    }),
  },
);
