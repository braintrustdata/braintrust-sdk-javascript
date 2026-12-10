import { channel, defineInterceptor } from "../core/interceptor-definitions";
import type {
  TanStackAIChatOptions,
  TanStackAIChatResult,
  TanStackAIEmbeddingResult,
  TanStackAIEmbedOptions,
} from "../../vendor-sdk-types/tanstack-ai";

export const tanStackAIChannels = defineInterceptor("@tanstack/ai", {
  chat: channel<[TanStackAIChatOptions], TanStackAIChatResult>({
    channelName: "chat",
  }),
  embed: channel<
    [TanStackAIEmbedOptions],
    PromiseLike<TanStackAIEmbeddingResult>
  >({ channelName: "embed" }),
});
