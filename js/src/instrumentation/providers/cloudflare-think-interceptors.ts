import { channel, defineInterceptor } from "../core/interceptor-definitions";

import type {
  CloudflareThinkInstance,
  CloudflareThinkHarnessInstance,
  CloudflareThinkStreamableResult,
  CloudflareThinkTurnInput,
} from "../../vendor-sdk-types/cloudflare-think";

type CloudflareThinkChannelContext = {
  self?: CloudflareThinkInstance;
  moduleVersion?: string;
};

export const cloudflareThinkChannels = defineInterceptor("@cloudflare/think", {
  construct: channel<unknown[], CloudflareThinkHarnessInstance, object>({
    channelName: "Think.construct",
  }),
  runInferenceLoop: channel<
    [CloudflareThinkTurnInput, historyLeafId?: string | null],
    PromiseLike<CloudflareThinkStreamableResult>,
    CloudflareThinkChannelContext
  >({
    channelName: "Think.runInferenceLoop",
  }),
});
