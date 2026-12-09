import { registerInstrumentation } from "./instrumentation/registrations/aisdk";
import { aiSDKVideoChannels } from "./instrumentation/providers/ai-sdk-video-interceptors";
import type {
  CompleteAISDKVideoTraceArgs,
  StartAISDKVideoTraceArgs,
} from "./vendor-sdk-types/ai-sdk-video";

/**
 * Capture the input after `experimental_startVideo` succeeds. This does not
 * submit the job or call any provider API. To include submission time, pass
 * the Unix timestamp in seconds from before submission.
 *
 * Persist the returned opaque context with the job and flush the logger before
 * handing off the work. Treat it as trusted application state. Returns
 * undefined if tracing is disabled or the capture fails.
 */
export function startAISDKVideoTrace(
  args: StartAISDKVideoTraceArgs,
): Promise<string | undefined> {
  registerInstrumentation();
  return aiSDKVideoChannels.start.invoke(
    async () => undefined,
    undefined,
    [args],
    {},
  );
}

/**
 * Pass the trusted context saved at submission and the result returned by
 * `experimental_getVideoStatus`. A pending result leaves the span open.
 * A completed or failed result finishes the same span, including in another
 * process. Attachment capture follows the setting that applied at submission,
 * and generated video bytes also require BRAINTRUST_CAPTURE_AGENT_VIDEO_ATTACHMENTS.
 * An optional endTime specifies the Unix timestamp in seconds.
 */
export function completeAISDKVideoTrace(
  args: CompleteAISDKVideoTraceArgs,
): Promise<void> {
  registerInstrumentation();
  return aiSDKVideoChannels.complete.invoke(
    async () => undefined,
    undefined,
    [args],
    {},
  );
}
