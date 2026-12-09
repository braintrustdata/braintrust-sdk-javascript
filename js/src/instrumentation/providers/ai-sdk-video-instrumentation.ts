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
import { debugLogger } from "../../debug-logger";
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
  captureAttachments = _internalCaptureAttachmentsEnabled(),
) {
  const url = remote == null ? undefined : new URL(remote);
  const external =
    url && (url.protocol === "https:" || url.protocol === "http:")
      ? url.origin + url.pathname
      : undefined;
  const image = direction === "USER" && mediaType.startsWith("image/");
  // Generated videos and non-image references need their own consent flag.
  const capture =
    captureAttachments &&
    (image ||
      isEnvFlagEnabled(
        direction === "AGENT"
          ? "BRAINTRUST_CAPTURE_AGENT_VIDEO_ATTACHMENTS"
          : "BRAINTRUST_CAPTURE_USER_AUDIO_ATTACHMENTS",
      ));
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

type VideoContext = { span: string; captureAttachments: boolean };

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
    if (span === NOOP_SPAN) return;
    // Completion can run under another logger or process, so keep the
    // attachment setting that applied when the job was submitted.
    const context: VideoContext = {
      span: await span.export(),
      captureAttachments: _internalCaptureAttachmentsEnabled(span),
    };
    return JSON.stringify(context);
  })?.catch(() => undefined);
}

export function captureAISDKVideoCompletion(
  { context, result, endTime }: CompleteAISDKVideoTraceArgs,
  denyOutputPaths: string[],
): void {
  if (result.status === "pending") return;
  runInstrumentation(() => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(context);
    } catch {}
    if (
      !isObject(parsed) ||
      typeof parsed.span !== "string" ||
      typeof parsed.captureAttachments !== "boolean"
    ) {
      // Never include the serialized context in diagnostics.
      debugLogger.debug("Invalid AI SDK video trace context");
      return;
    }
    const { captureAttachments } = parsed;
    const span = _internalResumeSpan({ exported: parsed.span });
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
                      captureAttachments,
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
