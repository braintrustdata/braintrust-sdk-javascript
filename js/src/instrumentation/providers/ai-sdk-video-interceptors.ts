import { channel, defineInterceptor } from "../core/interceptor-definitions";
import type {
  CompleteAISDKVideoTraceArgs,
  StartAISDKVideoTraceArgs,
} from "../../vendor-sdk-types/ai-sdk-video";

/** Explicit capture hooks only; no provider lifecycle methods invoke these. */
export const aiSDKVideoChannels = defineInterceptor("ai", {
  start: channel<[StartAISDKVideoTraceArgs], Promise<string | undefined>>({
    channelName: "video.startTrace",
  }),
  complete: channel<[CompleteAISDKVideoTraceArgs], Promise<void>>({
    channelName: "video.completeTrace",
  }),
});
