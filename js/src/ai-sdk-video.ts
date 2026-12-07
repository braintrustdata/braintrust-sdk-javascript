import { registerInstrumentation } from "./instrumentation/registrations/aisdk";
import { aiSDKChannels } from "./instrumentation/providers/ai-sdk-interceptors";
import type {
  AISDKVideoParams,
  AISDKVideoStatus,
} from "./vendor-sdk-types/ai-sdk-common";

/**
 * Capture the input after `experimental_startVideo` succeeds. To include
 * submission time, pass the Unix timestamp in seconds from before submission.
 * Persist the returned context with the job and flush the logger before handoff.
 * Returns undefined when tracing is disabled.
 */
export function startAISDKVideoTrace(
  params: AISDKVideoParams & { startTime?: number },
): Promise<string | undefined> {
  registerInstrumentation();
  return aiSDKChannels.startVideoTrace.invoke(
    async () => undefined,
    undefined,
    [params],
    {},
  );
}

/**
 * Pass the trusted context saved at submission and the result returned by
 * `experimental_getVideoStatus`. A pending result leaves the span open.
 * A completed or failed result finishes the same span, including in another
 * process. An optional endTime specifies the Unix timestamp in seconds.
 */
export function completeAISDKVideoTrace(args: {
  context: string;
  result: AISDKVideoStatus;
  endTime?: number;
}): Promise<void> {
  registerInstrumentation();
  return aiSDKChannels.completeVideoTrace.invoke(
    async () => undefined,
    undefined,
    [args],
    {},
  );
}
