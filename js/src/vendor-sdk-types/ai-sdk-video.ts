/** The experimental video API in ai >=7.1.0 <8. */
export interface AISDKVideoParams {
  model: string | { modelId: string; provider: string };
  prompt: string | { text?: string; image: unknown };
  duration?: number;
  seed?: number;
  resolution?: string;
  aspectRatio?: string;
  frameImages?: { frameType: string; image: unknown }[];
  inputReferences?: unknown[];
}

/** The result of `experimental_getVideoStatus`. */
export type AISDKVideoStatus =
  | { status: "pending" }
  | { status: "error"; error: string }
  | {
      status: "completed";
      videos: Array<
        {
          mediaType: string;
        } & (
          | { type: "uploaded" }
          | { type: "url"; url: string }
          | { type: "binary" | "base64"; data: string | Uint8Array }
        )
      >;
    };

export interface StartAISDKVideoTraceArgs {
  /** The generation parameters passed to `experimental_startVideo`. */
  params: AISDKVideoParams;
  /** Unix timestamp in seconds, captured by the caller before submission. */
  startTime?: number;
}

export interface CompleteAISDKVideoTraceArgs {
  /** The context returned by `startAISDKVideoTrace`. */
  context: string;
  /** The result returned by `experimental_getVideoStatus`. */
  result: AISDKVideoStatus;
  /** Unix timestamp in seconds. */
  endTime?: number;
}
