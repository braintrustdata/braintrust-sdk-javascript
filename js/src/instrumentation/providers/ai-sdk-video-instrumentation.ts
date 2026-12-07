import { isObject, SpanTypeAttribute } from "../../../util";
import {
  _internalCaptureAttachmentsEnabled,
  _internalResumeSpan,
  NOOP_SPAN,
  startSpan,
} from "../../logger/core";
import {
  INSTRUMENTATION_NAMES,
  withSpanInstrumentationName,
} from "../../span-origin";
import type {
  AISDKVideoParams,
  CompleteAISDKVideoTraceArgs,
  StartAISDKVideoTraceArgs,
} from "../../vendor-sdk-types/ai-sdk-video";
import {
  getExtensionFromMediaType,
  inferImageMediaType,
  isEnvFlagEnabled,
} from "../../wrappers/attachment-utils";
import { runInstrumentation } from "../core/observe-result";
import {
  convertDataToAttachment,
  extractBaseMetadata,
  omit,
} from "./ai-sdk-instrumentation";

// Keep access credentials out of remote references. Read generated file bytes
// only after checking attachment settings because AI SDK files have lazy getters.
export function videoMediaPart(
  direction: "USER" | "AGENT",
  mediaType: string,
  readData: () => unknown,
  remote?: string | URL,
) {
  const url = remote == null ? undefined : new URL(remote);
  const external =
    url && (url.protocol === "https:" || url.protocol === "http:")
      ? url.origin + url.pathname
      : undefined;
  const image = direction === "USER" && mediaType.startsWith("image/");
  const capture =
    _internalCaptureAttachmentsEnabled() &&
    (image ||
      isEnvFlagEnabled(`BRAINTRUST_CAPTURE_${direction}_AUDIO_ATTACHMENTS`));
  const filename = `file.${getExtensionFromMediaType(mediaType)}`;
  const reference =
    external ??
    (capture
      ? convertDataToAttachment(readData(), mediaType, filename)
      : undefined) ??
    "<omitted>";
  return image
    ? { type: "image_url", purpose: "reference", image_url: { url: reference } }
    : { type: "file", file: { filename, file_data: reference } };
}

export function prepareAISDKVideoInput(params: AISDKVideoParams) {
  const references = [
    ...(typeof params.prompt === "string"
      ? []
      : [
          {
            data: params.prompt.image,
            mediaType: inferImageMediaType(params.prompt.image) ?? "image/png",
          },
        ]),
    ...(params.frameImages ?? []).map((frame) => ({
      data: frame.image,
      mediaType: inferImageMediaType(frame.image) ?? "image/png",
    })),
    ...(params.inputReferences ?? []).map((ref) =>
      isObject(ref) && "data" in ref ? ref : { data: ref },
    ),
  ];
  const content = references.map((ref) => {
    const data = ref.data;
    const value =
      typeof data === "string" || data instanceof URL
        ? String(data)
        : undefined;
    const mime =
      value?.match(/^data:([^;,]+)/i)?.[1] ??
      ((data instanceof Blob && data.type) || undefined) ??
      (typeof ref.mediaType === "string"
        ? ref.mediaType
        : "application/octet-stream");
    return videoMediaPart(
      "USER",
      mime,
      () => data,
      value && /^https?:\/\//i.test(value) ? value : undefined,
    );
  });
  return {
    input: {
      operation: "generate",
      prompt:
        typeof params.prompt === "string" ? params.prompt : params.prompt.text,
      ...(content.length > 0 && { content }),
      parameters: {
        duration: params.duration,
        size: params.resolution,
        aspect_ratio: params.aspectRatio,
        seed: params.seed,
      },
    },
    metadata: {
      ...extractBaseMetadata(params.model),
      ...(params.frameImages?.length && {
        "contrib.ai-sdk.frame_types": params.frameImages.map(
          (frame) => frame.frameType,
        ),
      }),
    },
  };
}

export async function captureAISDKVideoStart({
  params,
  startTime,
}: StartAISDKVideoTraceArgs): Promise<string | undefined> {
  return runInstrumentation(async () => {
    const span = startSpan(
      withSpanInstrumentationName(
        {
          name: "generateVideo",
          spanAttributes: { type: SpanTypeAttribute.LLM },
          startTime,
          event: prepareAISDKVideoInput(params),
        },
        INSTRUMENTATION_NAMES.AI_SDK,
      ),
    );
    return span === NOOP_SPAN ? undefined : span.export();
  })?.catch(() => undefined);
}

export function captureAISDKVideoCompletion(
  { context, result, endTime }: CompleteAISDKVideoTraceArgs,
  denyOutputPaths: string[],
): void {
  if (result.status === "pending") return;
  runInstrumentation(() => {
    const span = _internalResumeSpan({ exported: context });
    if (result.status === "error") {
      span.log({ error: result.error });
    } else {
      span.log({
        output: omit(
          {
            content: result.videos.flatMap((video) =>
              video.type === "uploaded"
                ? []
                : [
                    videoMediaPart(
                      "AGENT",
                      video.mediaType,
                      () => (video.type === "url" ? undefined : video.data),
                      video.type === "url" ? video.url : undefined,
                    ),
                  ],
            ),
          },
          denyOutputPaths,
        ),
      });
    }
    span.end({ endTime });
  });
}
