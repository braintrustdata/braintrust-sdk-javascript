import { processOpenAIInputAttachments } from "./openai-audio";
import { vercelAutoRoutingMetadata } from "./vercel-ai-gateway";
import type { OpenAIResponse } from "../../vendor-sdk-types/openai";
import { serviceTierMetadata } from "../core/service-tier";
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  _internalCaptureAttachmentsEnabled,
  Attachment,
} from "../../logger/core";
import { omitMediaData } from "../../wrappers/attachment-utils";
import { isObject } from "../../../util/index";
import { pickExtractionProperties } from "./extraction-properties";

const OPENAI_METADATA_KEYS = [
  "model",
  "temperature",
  "top_p",
  "max_tokens",
  "frequency_penalty",
  "presence_penalty",
  "stop",
  "response_format",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "max_tool_calls",
] as const;

// Chat Completions request settings. Omit the caller's free-form metadata map.
const OPENAI_CHAT_METADATA_KEYS = [
  ...OPENAI_METADATA_KEYS,
  "audio",
  "function_call",
  "functions",
  "logit_bias",
  "logprobs",
  "max_completion_tokens",
  "modalities",
  "moderation",
  "n",
  "prediction",
  "prompt_cache_key",
  "prompt_cache_options",
  "prompt_cache_retention",
  "reasoning_effort",
  "safety_identifier",
  "seed",
  "service_tier",
  "store",
  "stream",
  "stream_options",
  "thinking", // DeepSeek's OpenAI-compatible Chat Completions API.
  "top_logprobs",
  "user",
  "verbosity",
  "web_search_options",
] as const;

function batchMetadata(params: Record<string, unknown>) {
  const metadata: Record<string, unknown> = { provider: "openai" };
  for (const key of OPENAI_METADATA_KEYS) {
    try {
      const value = Reflect.get(params, key);
      if (value !== undefined) {
        metadata[key] = value;
      }
    } catch {
      // Ignore hostile getters in provider input.
    }
  }
  return {
    ...metadata,
    ...serviceTierMetadata({ requested: params.service_tier }),
  };
}

export function extractOpenAIBatchInput(
  endpoint: string,
  params: Record<string, unknown>,
): { input: unknown; metadata: Record<string, unknown> } {
  if (endpoint === "/v1/embeddings") {
    const inputs =
      Array.isArray(params.input) && typeof params.input[0] !== "number"
        ? params.input
        : [params.input];
    return {
      input: {
        inputs: inputs.map((content) => ({ content })),
        ...(params.dimensions !== undefined
          ? { output_dimensions: params.dimensions }
          : {}),
      },
      metadata: { provider: "openai", model: params.model },
    };
  }
  const input =
    endpoint === "/v1/chat/completions" ? params.messages : params.input;
  return {
    input: processOpenAIInputAttachments(
      input,
      _internalCaptureAttachmentsEnabled(),
    ),
    metadata: batchMetadata(params),
  };
}

export function extractOpenAIChatInput(params: Record<string, unknown>): {
  input: unknown;
  metadata: Record<string, unknown>;
} {
  const metadata = pickExtractionProperties(params, OPENAI_CHAT_METADATA_KEYS);
  return {
    input: processOpenAIInputAttachments(
      params.messages,
      _internalCaptureAttachmentsEnabled(),
    ),
    metadata: {
      ...metadata,
      provider: "openai",
      ...serviceTierMetadata({ requested: metadata.service_tier }),
    },
  };
}

export function extractOpenAIResponsesInput(params: Record<string, unknown>): {
  input: unknown;
  metadata: Record<string, unknown>;
} {
  const { input, ...metadata } = params;
  return {
    input: processOpenAIInputAttachments(
      input,
      _internalCaptureAttachmentsEnabled(),
    ),
    metadata: {
      ...metadata,
      provider: "openai",
      ...serviceTierMetadata({ requested: params.service_tier }),
    },
  };
}

const tracedUsageKey = Symbol.for("braintrust.openai.responsesWithTracedUsage");
const shared: typeof globalThis & {
  [tracedUsageKey]?: WeakSet<object>;
} = globalThis;

/**
 * Responses API results whose usage was recorded on an `openai.responses.create`
 * span. Frameworks that log the same response object (such as the OpenAI Agents
 * trace processor) omit usage for these so tokens and cost are counted once.
 */
export const openAIResponsesWithTracedUsage = (shared[tracedUsageKey] ??=
  new WeakSet<object>());

export function extractOpenAIResponsesMetadata(
  result: OpenAIResponse | undefined,
  requestedModel?: unknown,
): Record<string, unknown> | undefined {
  if (!result) {
    return undefined;
  }
  const { output: _output, usage: _usage, ...metadata } = result;
  const routed = vercelAutoRoutingMetadata(
    result.provider_metadata?.gateway,
    requestedModel,
  );
  if (routed) {
    delete metadata.provider_metadata;
    Object.assign(metadata, routed);
  }
  Object.assign(metadata, serviceTierMetadata({ served: result.service_tier }));
  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

/** Convert Responses API base64 image outputs to Braintrust attachments. */
export function processImagesInOutput(
  output: any,
  captureAttachments: boolean = _internalCaptureAttachmentsEnabled(),
): any {
  if (Array.isArray(output)) {
    return output
      .map((item) => processImagesInOutput(item, captureAttachments))
      .filter((item) => item !== undefined);
  }

  if (
    isObject(output) &&
    output.type === "image_generation_call" &&
    typeof output.result === "string" &&
    output.result
  ) {
    if (!captureAttachments) {
      return omitMediaData(output, "result");
    }
    const fileExtension = output.output_format || "png";
    const contentType = `image/${fileExtension}`;
    const baseFilename =
      typeof output.revised_prompt === "string"
        ? output.revised_prompt.slice(0, 50).replace(/[^a-zA-Z0-9]/g, "_")
        : "generated_image";
    let binaryString: string;
    try {
      binaryString = atob(output.result);
    } catch {
      return output;
    }
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    return {
      ...output,
      result: new Attachment({
        data: new Blob([bytes], { type: contentType }),
        filename: `${baseFilename}.${fileExtension}`,
        contentType,
      }),
    };
  }

  return output;
}
