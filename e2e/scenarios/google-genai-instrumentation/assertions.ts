import {
  EMBEDDING_DIMENSIONS,
  GOOGLE_MULTIMODAL_EMBEDDING_MODEL,
} from "./embeddings.mjs";
import { beforeAll, describe, expect, test } from "vite-plus/test";
import type { Json } from "../../helpers/normalize";
import type { CapturedLogEvent } from "../../helpers/mock-braintrust-server";
import { resolveFileSnapshotPath } from "../../helpers/file-snapshot";
import {
  effectiveScenarioTimeoutMs,
  withScenarioHarness,
  type ScenarioRunContext,
} from "../../helpers/scenario-harness";
import {
  matchSpanTreeSnapshot,
  spanTreeFields,
  type SpanTreeEntry,
} from "../../helpers/span-tree";
import {
  findChildSpans,
  findLatestChildSpan,
  findLatestSpan,
} from "../../helpers/trace-selectors";

import {
  GOOGLE_EDIT_IMAGE_MODEL,
  GOOGLE_EMBEDDING_MODEL,
  GOOGLE_IMAGE_MODEL,
  GOOGLE_INTERACTIONS_MODEL,
  GOOGLE_LEGACY_IMAGE_MODEL,
  GOOGLE_MODEL,
  GOOGLE_VIDEO_MODEL,
  GOOGLE_VEO_MODEL,
  ROOT_NAME,
  SCENARIO_NAME,
} from "./scenario.impl.mjs";

type RunGoogleGenAIScenario = (harness: {
  runNodeScenarioDir: (options: {
    entry: string;
    env?: Record<string, string>;
    nodeArgs: string[];
    runContext?: ScenarioRunContext;
    scenarioDir: string;
    timeoutMs: number;
  }) => Promise<unknown>;
  runScenarioDir: (options: {
    entry: string;
    env?: Record<string, string>;
    runContext?: ScenarioRunContext;
    scenarioDir: string;
    timeoutMs: number;
  }) => Promise<unknown>;
}) => Promise<void>;

function findGoogleSpan(
  events: CapturedLogEvent[],
  parentId: string | undefined,
  names: string[],
) {
  for (const name of names) {
    const span =
      findLatestChildSpan(events, name, parentId) ??
      findChildSpans(events, name, parentId)[0];
    if (span) {
      return span;
    }
  }

  return undefined;
}

function pickMetadata(
  metadata: Record<string, unknown> | undefined,
  keys: string[],
): Json {
  if (!metadata) {
    return null;
  }

  const picked = Object.fromEntries(
    keys.flatMap((key) =>
      key in metadata ? [[key, metadata[key] as Json]] : [],
    ),
  );

  return Object.keys(picked).length > 0 ? (picked as Json) : null;
}

function isRecord(value: Json | undefined): value is Record<string, Json> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractGroundingMetadataFromOutput(
  output: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!output) {
    return undefined;
  }

  if (isRecord(output.groundingMetadata as Json)) {
    return output.groundingMetadata as Record<string, unknown>;
  }

  const candidates = output.candidates;
  if (!Array.isArray(candidates)) {
    return undefined;
  }

  for (const candidate of candidates) {
    if (!isRecord(candidate)) {
      continue;
    }

    if (isRecord(candidate.groundingMetadata as Json)) {
      return candidate.groundingMetadata as Record<string, unknown>;
    }
  }

  return undefined;
}

function expectNormalizedGenerateContentUsage(
  event: CapturedLogEvent | undefined,
  options: {
    reasoning: boolean;
    toolUse: boolean;
  },
): void {
  const output = event?.output as Json;
  const metrics = event?.metrics as Json;
  if (
    !isRecord(output) ||
    !isRecord(output.usageMetadata) ||
    !isRecord(metrics)
  ) {
    throw new Error("Missing Google GenAI usage metadata or metrics");
  }

  const usage = output.usageMetadata;
  const promptTokenCount = usage.promptTokenCount;
  const toolUsePromptTokenCount = usage.toolUsePromptTokenCount;
  const candidatesTokenCount = usage.candidatesTokenCount;
  const thoughtsTokenCount = usage.thoughtsTokenCount;
  const totalTokenCount = usage.totalTokenCount;

  if (
    typeof promptTokenCount !== "number" ||
    typeof totalTokenCount !== "number" ||
    (typeof candidatesTokenCount !== "number" &&
      typeof thoughtsTokenCount !== "number") ||
    (options.reasoning && typeof thoughtsTokenCount !== "number") ||
    (options.toolUse && typeof toolUsePromptTokenCount !== "number")
  ) {
    throw new Error("Google GenAI response is missing expected token buckets");
  }

  const normalizedPromptTokens =
    promptTokenCount +
    (typeof toolUsePromptTokenCount === "number" ? toolUsePromptTokenCount : 0);
  const normalizedCompletionTokens =
    (typeof candidatesTokenCount === "number" ? candidatesTokenCount : 0) +
    (typeof thoughtsTokenCount === "number" ? thoughtsTokenCount : 0);

  expect(metrics.prompt_tokens).toBe(normalizedPromptTokens);
  expect(metrics.completion_tokens).toBe(normalizedCompletionTokens);
  expect(metrics.tokens).toBe(totalTokenCount);
  expect(totalTokenCount).toBe(
    normalizedPromptTokens + normalizedCompletionTokens,
  );

  if (options.reasoning) {
    expect(thoughtsTokenCount).toBeGreaterThan(0);
    expect(metrics.completion_reasoning_tokens).toBe(thoughtsTokenCount);
  }
  if (options.toolUse) {
    expect(toolUsePromptTokenCount).toBeGreaterThan(0);
  }
}

function normalizeGoogleVariableTokenCounts(value: Json): Json {
  if (Array.isArray(value)) {
    return value.map((entry) =>
      normalizeGoogleVariableTokenCounts(entry as Json),
    );
  }

  if (!isRecord(value)) {
    return value;
  }

  const normalized = structuredClone(value);

  for (const [key, entry] of Object.entries(normalized)) {
    if (
      typeof entry === "number" &&
      [
        "candidatesTokenCount",
        "completion_tokens",
        "tokens",
        "total_output_tokens",
        "totalTokenCount",
        "total_tokens",
      ].includes(key)
    ) {
      normalized[key] = "<number>";
      continue;
    }

    normalized[key] = normalizeGoogleVariableTokenCounts(entry as Json);
  }

  return normalized;
}

function normalizeGooglePromptTokenCounts(value: Json): Json {
  if (Array.isArray(value)) {
    return value.map((entry) =>
      normalizeGooglePromptTokenCounts(entry as Json),
    );
  }

  if (!isRecord(value)) {
    return value;
  }

  const normalized = structuredClone(value);

  for (const [key, entry] of Object.entries(normalized)) {
    if (
      typeof entry === "number" &&
      [
        "prompt_tokens",
        "prompt_cached_tokens",
        "promptTokenCount",
        "tokenCount",
        "total_cached_tokens",
        "total_input_tokens",
      ].includes(key)
    ) {
      normalized[key] = "<number>";
      continue;
    }

    normalized[key] = normalizeGooglePromptTokenCounts(entry as Json);
  }

  return normalized;
}

function normalizeGoogleMetrics(metrics: Json): Json {
  if (!isRecord(metrics)) {
    return metrics;
  }

  const normalized = structuredClone(metrics);
  delete normalized.prompt_cached_tokens;
  return normalizeGooglePromptTokenCounts(
    normalizeGoogleVariableTokenCounts(normalized),
  );
}

function normalizeGoogleDynamicOutput(value: Json): Json {
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeGoogleDynamicOutput(entry as Json));
  }

  if (!isRecord(value)) {
    return value;
  }

  const normalized = structuredClone(value);
  for (const [key, entry] of Object.entries(normalized)) {
    if (key === "thoughtSignature") {
      normalized[key] = "<google-thought-signature>";
      continue;
    }

    if (key === "renderedContent") {
      normalized[key] = "<google-grounding-rendered-content>";
      continue;
    }

    if (key === "uri" && typeof entry === "string") {
      normalized[key] = entry.startsWith(
        "https://vertexaisearch.cloud.google.com/grounding-api-redirect/",
      )
        ? "<google-grounding-uri>"
        : entry;
      continue;
    }

    normalized[key] = normalizeGoogleDynamicOutput(entry as Json);
  }

  return normalized;
}

function normalizeGoogleOutput(event: CapturedLogEvent): Json {
  const output = event.output as Json;
  if (!isRecord(output)) {
    return output;
  }

  const normalized = structuredClone(output);
  const usageMetadata = normalized.usageMetadata;
  if (isRecord(usageMetadata)) {
    delete usageMetadata.cachedContentTokenCount;
    delete usageMetadata.cacheTokensDetails;
    delete usageMetadata.serviceTier;

    const promptTokensDetails = usageMetadata.promptTokensDetails;
    if (Array.isArray(promptTokensDetails)) {
      promptTokensDetails.sort((left, right) =>
        String(isRecord(left) ? (left.modality ?? "") : "").localeCompare(
          String(isRecord(right) ? (right.modality ?? "") : ""),
        ),
      );
    }
  }

  const input = event.input as Json;
  const hasAttachmentInput =
    Array.isArray(input) &&
    input.some(
      (message) =>
        isRecord(message) &&
        Array.isArray(message.content) &&
        message.content.some(
          (block) =>
            isRecord(block) &&
            isRecord(block.inlineData) &&
            block.inlineData.mimeType === "image/png",
        ),
    );

  if (!hasAttachmentInput) {
    return normalizeGoogleDynamicOutput(
      normalizeGoogleVariableTokenCounts(normalized),
    );
  }

  const candidates = normalized.candidates;
  if (Array.isArray(candidates)) {
    for (const candidate of candidates) {
      if (!isRecord(candidate) || !isRecord(candidate.content)) {
        continue;
      }

      const parts = candidate.content.parts;
      if (!Array.isArray(parts)) {
        continue;
      }

      for (const part of parts) {
        if (isRecord(part) && typeof part.text === "string") {
          part.text = "<google-attachment-description>";
        }
      }
    }
  }

  if (typeof normalized.text === "string") {
    normalized.text = "<google-attachment-description>";
  }

  return normalizeGoogleDynamicOutput(
    normalizeGoogleVariableTokenCounts(normalized),
  );
}

function summarizeGooglePayload(event: CapturedLogEvent): Json {
  return {
    input: event.input as Json,
    metadata: pickMetadata(
      event.row.metadata as Record<string, unknown> | undefined,
      ["model", "operation", "scenario"],
    ),
    metrics: normalizeGoogleMetrics(event.metrics as Json),
    name: event.span.name ?? null,
    output: normalizeGoogleOutput(event),
    type: event.span.type ?? null,
  } satisfies Json;
}

function buildRelevantEvents(events: CapturedLogEvent[]): CapturedLogEvent[] {
  const generateOperation = findLatestSpan(events, "google-generate-operation");
  const imageGenerateOperation = findLatestSpan(
    events,
    "google-image-generate-operation",
  );
  const imageGenerateStreamOperation = findLatestSpan(
    events,
    "google-image-generate-stream-operation",
  );
  const nativeImageEditOperation = findLatestSpan(
    events,
    "google-native-image-edit-operation",
  );
  const editImageOperation = findLatestSpan(
    events,
    "google-edit-image-operation",
  );
  const generateVideosOperation = findLatestSpan(
    events,
    "google-generate-videos-operation",
  );
  const legacyImageGenerateOperation = findLatestSpan(
    events,
    "google-legacy-image-generate-operation",
  );
  const systemInstructionOperation = findLatestSpan(
    events,
    "google-system-instruction-operation",
  );
  const multiTurnOperation = findLatestSpan(
    events,
    "google-multi-turn-operation",
  );
  const embedOperation = findLatestSpan(events, "google-embed-operation");
  const interactionOperation = findLatestSpan(
    events,
    "google-interaction-operation",
  );
  const videoGenerateOperation = findLatestSpan(
    events,
    "google-video-generate-operation",
  );
  const interactionStreamOperation = findLatestSpan(
    events,
    "google-interaction-stream-operation",
  );
  const interactionStatefulFirstOperation = findLatestSpan(
    events,
    "google-interaction-stateful-first-operation",
  );
  const interactionStatefulSecondOperation = findLatestSpan(
    events,
    "google-interaction-stateful-second-operation",
  );
  const interactionBackgroundOperation = findLatestSpan(
    events,
    "google-interaction-background-operation",
  );
  const attachmentOperation = findLatestSpan(
    events,
    "google-attachment-operation",
  );
  const streamOperation = findLatestSpan(events, "google-stream-operation");
  const streamReturnOperation = findLatestSpan(
    events,
    "google-stream-return-operation",
  );
  const toolOperation = findLatestSpan(events, "google-tool-operation");
  const multiToolOperation = findLatestSpan(
    events,
    "google-multi-tool-operation",
  );

  return [
    findLatestSpan(events, ROOT_NAME),
    generateOperation,
    findGoogleSpan(events, generateOperation?.span.id, [
      "generate_content",
      "google-genai.generateContent",
    ]),
    imageGenerateOperation,
    findGoogleSpan(events, imageGenerateOperation?.span.id, [
      "generate_content",
      "google-genai.generateContent",
    ]),
    imageGenerateStreamOperation,
    findGoogleSpan(events, imageGenerateStreamOperation?.span.id, [
      "generate_content_stream",
      "google-genai.generateContentStream",
    ]),
    nativeImageEditOperation,
    findGoogleSpan(events, nativeImageEditOperation?.span.id, [
      "generate_content",
      "google-genai.generateContent",
    ]),
    editImageOperation,
    findGoogleSpan(events, editImageOperation?.span.id, ["edit_image"]),
    generateVideosOperation,
    findGoogleSpan(events, generateVideosOperation?.span.id, [
      "generate_videos",
    ]),
    legacyImageGenerateOperation,
    findGoogleSpan(events, legacyImageGenerateOperation?.span.id, [
      "generate_images",
    ]),
    systemInstructionOperation,
    findGoogleSpan(events, systemInstructionOperation?.span.id, [
      "generate_content",
      "google-genai.generateContent",
    ]),
    multiTurnOperation,
    findGoogleSpan(events, multiTurnOperation?.span.id, [
      "generate_content",
      "google-genai.generateContent",
    ]),
    findLatestSpan(events, "google-multimodal-embed-operation"),
    findGoogleSpan(
      events,
      findLatestSpan(events, "google-multimodal-embed-operation")?.span.id,
      ["embed_content"],
    ),
    embedOperation,
    findGoogleSpan(events, embedOperation?.span.id, [
      "embed_content",
      "google-genai.embedContent",
    ]),
    videoGenerateOperation,
    findGoogleSpan(events, videoGenerateOperation?.span.id, ["generate_video"]),
    interactionOperation,
    findGoogleSpan(events, interactionOperation?.span.id, [
      "create_interaction",
      "google-genai.interactionsCreate",
    ]),
    interactionStreamOperation,
    findGoogleSpan(events, interactionStreamOperation?.span.id, [
      "create_interaction",
      "google-genai.interactionsCreate",
    ]),
    interactionStatefulFirstOperation,
    findGoogleSpan(events, interactionStatefulFirstOperation?.span.id, [
      "create_interaction",
      "google-genai.interactionsCreate",
    ]),
    interactionStatefulSecondOperation,
    findGoogleSpan(events, interactionStatefulSecondOperation?.span.id, [
      "create_interaction",
      "google-genai.interactionsCreate",
    ]),
    interactionBackgroundOperation,
    attachmentOperation,
    findGoogleSpan(events, attachmentOperation?.span.id, [
      "generate_content",
      "google-genai.generateContent",
    ]),
    streamOperation,
    findGoogleSpan(events, streamOperation?.span.id, [
      "generate_content_stream",
      "google-genai.generateContentStream",
    ]),
    streamReturnOperation,
    findGoogleSpan(events, streamReturnOperation?.span.id, [
      "generate_content_stream",
      "google-genai.generateContentStream",
    ]),
    toolOperation,
    findGoogleSpan(events, toolOperation?.span.id, [
      "generate_content",
      "google-genai.generateContent",
    ]),
    multiToolOperation,
    findGoogleSpan(events, multiToolOperation?.span.id, [
      "generate_content",
      "google-genai.generateContent",
    ]),
  ].filter((event): event is CapturedLogEvent => event !== undefined);
}

function buildSpanTree(events: CapturedLogEvent[]): SpanTreeEntry[] {
  return buildRelevantEvents(events).map((event) => {
    const summary = (
      event.span.name === "embed_content"
        ? { ...spanTreeFields(event), context: event.row.context }
        : summarizeGooglePayload(event)
    ) as Record<string, Json>;
    const { name: _name, type: _type, ...fields } = summary;

    return {
      event,
      fields: {
        span_attributes: spanTreeFields(event).span_attributes,
        ...fields,
      },
      name: typeof summary.name === "string" ? summary.name : event.span.name,
    };
  });
}

function outputHasFunctionCall(
  output:
    | {
        candidates?: Array<{
          content?: {
            parts?: Array<{
              functionCall?: { name?: string };
            }>;
          };
        }>;
        functionCalls?: Array<{ name?: string }>;
      }
    | undefined,
  name: string,
): boolean {
  return (
    output?.functionCalls?.some((call) => call.name === name) ||
    output?.candidates?.some((candidate) =>
      candidate.content?.parts?.some(
        (part) => part.functionCall?.name === name,
      ),
    ) ||
    false
  );
}

export function defineGoogleGenAIInstrumentationAssertions(options: {
  name: string;
  runScenario: RunGoogleGenAIScenario;
  snapshotName: string;
  testFileUrl: string;
  timeoutMs: number;
}): void {
  const spanSnapshotPath = resolveFileSnapshotPath(
    options.testFileUrl,
    `${options.snapshotName}.span-tree.json`,
  );
  const timeoutMs = effectiveScenarioTimeoutMs(options.timeoutMs);
  const testConfig = {
    timeout: timeoutMs,
  };

  describe(options.name, () => {
    let events: CapturedLogEvent[] = [];

    beforeAll(async () => {
      await withScenarioHarness(async (harness) => {
        await options.runScenario(harness);
        events = harness.events();
      });
    }, timeoutMs);

    test("captures the root trace for the scenario", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);

      expect(root).toBeDefined();
      expect(root?.row.metadata).toMatchObject({
        scenario: SCENARIO_NAME,
      });
    });

    test(
      "captures trace for client.models.generateContent()",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(events, "google-generate-operation");
        const span = findGoogleSpan(events, operation?.span.id, [
          "generate_content",
          "google-genai.generateContent",
        ]);

        expect(operation).toBeDefined();
        expect(span).toBeDefined();
        expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span?.row.metadata).toMatchObject({
          model: GOOGLE_MODEL,
          provider: "google",
        });
      },
    );

    test("captures generated image output as an attachment", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const operation = findLatestSpan(
        events,
        "google-image-generate-operation",
      );
      const span = findGoogleSpan(events, operation?.span.id, [
        "generate_content",
        "google-genai.generateContent",
      ]);
      const output = span?.output as
        | {
            candidates?: Array<{
              content?: {
                parts?: Array<{
                  image_url?: {
                    url?: {
                      content_type?: string;
                      type?: string;
                    };
                  };
                }>;
              };
            }>;
          }
        | undefined;
      const image = output?.candidates?.[0]?.content?.parts?.find(
        (part) => part.image_url,
      )?.image_url?.url;

      expect(operation).toBeDefined();
      expect(span).toBeDefined();
      expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
      expect(span?.row.metadata).toMatchObject({ model: GOOGLE_IMAGE_MODEL });
      expect(image).toMatchObject({
        content_type: "image/png",
        type: "braintrust_attachment",
      });
      expect(JSON.stringify(output)).not.toContain("inlineData");
    });

    test(
      "captures streamed generated image output as an attachment",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(
          events,
          "google-image-generate-stream-operation",
        );
        const span = findGoogleSpan(events, operation?.span.id, [
          "generate_content_stream",
          "google-genai.generateContentStream",
        ]);
        const output = span?.output as
          | {
              candidates?: Array<{
                content?: {
                  parts?: Array<{
                    image_url?: {
                      url?: {
                        content_type?: string;
                        type?: string;
                      };
                    };
                  }>;
                };
              }>;
            }
          | undefined;
        const image = output?.candidates?.[0]?.content?.parts?.find(
          (part) => part.image_url,
        )?.image_url?.url;

        expect(operation).toBeDefined();
        expect(span).toBeDefined();
        expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span?.row.metadata).toMatchObject({ model: GOOGLE_IMAGE_MODEL });
        expect(image).toMatchObject({
          content_type: "image/png",
          type: "braintrust_attachment",
        });
        expect(span?.metrics).toMatchObject({
          time_to_first_token: expect.any(Number),
        });
        expect(JSON.stringify(output)).not.toContain("inlineData");
      },
    );

    test(
      "captures native image editing input and output attachments",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(
          events,
          "google-native-image-edit-operation",
        );
        const span = findGoogleSpan(events, operation?.span.id, [
          "generate_content",
          "google-genai.generateContent",
        ]);
        const input = span?.input as
          | {
              contents?: Array<{
                parts?: Array<{
                  image_url?: {
                    url?: { content_type?: string; type?: string };
                  };
                }>;
              }>;
            }
          | undefined;
        const output = span?.output as
          | {
              candidates?: Array<{
                content?: {
                  parts?: Array<{
                    image_url?: {
                      url?: { content_type?: string; type?: string };
                    };
                  }>;
                };
              }>;
            }
          | undefined;
        const inputImage = input?.contents?.[0]?.parts?.find(
          (part) => part.image_url,
        )?.image_url?.url;
        const outputImage = output?.candidates?.[0]?.content?.parts?.find(
          (part) => part.image_url,
        )?.image_url?.url;

        expect(operation).toBeDefined();
        expect(span).toBeDefined();
        expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span?.row.metadata).toMatchObject({
          model: GOOGLE_IMAGE_MODEL,
        });
        expect(inputImage).toMatchObject({
          content_type: "image/png",
          type: "braintrust_attachment",
        });
        expect(outputImage).toMatchObject({
          content_type: "image/png",
          type: "braintrust_attachment",
        });
        expect(JSON.stringify({ input, output })).not.toContain("inlineData");
      },
    );

    test(
      "captures the client.models.editImage() surface canonically",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(events, "google-edit-image-operation");
        const span = findGoogleSpan(events, operation?.span.id, ["edit_image"]);

        expect(operation).toBeDefined();
        expect(span).toBeDefined();
        expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span?.row.metadata).toMatchObject({
          model: GOOGLE_EDIT_IMAGE_MODEL,
          provider: "google",
        });
        expect(span?.input).toMatchObject({
          operation: "edit",
          prompt: "Change the blue circle to green.",
          content: [
            {
              type: "image_url",
              image_url: {
                url: {
                  content_type: "image/png",
                  type: "braintrust_attachment",
                },
              },
              purpose: "reference",
            },
          ],
          parameters: {
            aspect_ratio: "1:1",
            n: 1,
            output_format: "image/png",
          },
        });
        expect(span?.row.error).toBeDefined();
      },
    );

    test(
      "captures client.models.generateVideos() submission without polling",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(
          events,
          "google-generate-videos-operation",
        );
        const span = findGoogleSpan(events, operation?.span.id, [
          "generate_videos",
        ]);

        expect(operation).toBeDefined();
        expect(span).toBeDefined();
        expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span?.row.metadata).toMatchObject({
          model: GOOGLE_VEO_MODEL,
          provider: "google",
        });
        expect(span?.input).toEqual({
          operation: "generate",
          prompt:
            "A blue circle moves slowly from left to right on a white background.",
          parameters: {
            aspect_ratio: "16:9",
            duration: 4,
            size: "720p",
          },
        });
        if (span?.row.error === undefined) {
          expect(span?.output).toEqual({ content: [] });
        }
      },
    );

    test(
      "captures the deprecated client.models.generateImages() surface",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(
          events,
          "google-legacy-image-generate-operation",
        );
        const span = findGoogleSpan(events, operation?.span.id, [
          "generate_images",
        ]);

        expect(operation).toBeDefined();
        expect(span).toBeDefined();
        expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span?.row.metadata).toMatchObject({
          model: GOOGLE_LEGACY_IMAGE_MODEL,
          provider: "google",
        });
        expect(span?.input).toEqual({
          operation: "generate",
          prompt:
            "Create a small solid blue circle centered on a white background.",
          parameters: {
            aspect_ratio: "1:1",
            n: 1,
            output_format: "image/png",
          },
        });
        expect(
          findChildSpans(events, "generate_images", operation?.span.id),
        ).toHaveLength(1);
        expect(span?.output).toBeUndefined();
        const error = span?.row.error;
        expect(error).toEqual(expect.any(String));
        if (typeof error === "string" && error.startsWith("{")) {
          expect(JSON.parse(error)).toMatchObject({
            error: {
              code: 404,
              status: "NOT_FOUND",
              message: expect.stringContaining(GOOGLE_LEGACY_IMAGE_MODEL),
            },
          });
        } else {
          // New SDKs reject Imagen on the Gemini API before sending a request.
          expect(error).toBe(
            "This method is only supported by the Gemini Enterprise Agent Platform (previously known as Vertex AI).",
          );
        }
      },
    );

    test("captures system instruction metadata and input", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const operation = findLatestSpan(
        events,
        "google-system-instruction-operation",
      );
      const span = findGoogleSpan(events, operation?.span.id, [
        "generate_content",
        "google-genai.generateContent",
      ]);

      expect(operation).toBeDefined();
      expect(span).toBeDefined();
      expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
      expect(span?.row.metadata).toMatchObject({
        model: GOOGLE_MODEL,
        systemInstruction: "You are a pirate. Always respond in pirate speak.",
      });
      expect(span?.input).toMatchObject({
        config: expect.objectContaining({
          systemInstruction:
            "You are a pirate. Always respond in pirate speak.",
        }),
      });
    });

    test("captures multi-turn conversation input", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const operation = findLatestSpan(events, "google-multi-turn-operation");
      const span = findGoogleSpan(events, operation?.span.id, [
        "generate_content",
        "google-genai.generateContent",
      ]);
      const input = span?.input as { contents?: unknown[] } | undefined;

      expect(operation).toBeDefined();
      expect(span).toBeDefined();
      expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
      expect(input?.contents).toHaveLength(3);
      expect(span?.metrics).toMatchObject({
        prompt_tokens: expect.any(Number),
      });
    });

    test("captures trace for client.models.embedContent()", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const operation = findLatestSpan(events, "google-embed-operation");
      const span = findGoogleSpan(events, operation?.span.id, [
        "embed_content",
        "google-genai.embedContent",
      ]);

      expect(operation).toBeDefined();
      expect(span).toBeDefined();
      expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
      expect(span?.row.metadata).toMatchObject({
        model: GOOGLE_EMBEDDING_MODEL,
      });
      expect(span?.output).toMatchObject({
        count: 1,
      });
      expect(span?.metrics).toMatchObject({
        end: expect.any(Number),
        start: expect.any(Number),
      });
    });

    test(
      "captures multimodal embedding batches without vectors",
      testConfig,
      () => {
        const operation = findLatestSpan(
          events,
          "google-multimodal-embed-operation",
        );
        const spans = findChildSpans(
          events,
          "embed_content",
          operation?.span.id,
        );
        expect(spans).toHaveLength(1);
        const span = spans[0];
        expect(span?.row.metadata).toEqual({
          provider: "google",
          model: GOOGLE_MULTIMODAL_EMBEDDING_MODEL,
        });
        expect(span?.output).toEqual({ count: 4 });
        expect(span?.metrics).toMatchObject({
          prompt_tokens: 699,
          tokens: 699,
          prompt_audio_tokens: 45,
        });
        expect(span?.input).toMatchObject({
          output_dimensions: EMBEDDING_DIMENSIONS,
          inputs: [
            {
              content: [
                { type: "text", text: "A sailing ship in a storm" },
                {
                  type: "image_url",
                  image_url: {
                    url: {
                      type: "braintrust_attachment",
                      content_type: "image/png",
                    },
                  },
                },
              ],
            },
            ...["audio/wav", "video/mp4", "application/pdf"].map(
              (content_type) => ({
                content: [
                  {
                    type: "file",
                    file: {
                      file_data: {
                        type: "braintrust_attachment",
                        content_type,
                      },
                    },
                  },
                ],
              }),
            ),
          ],
        });
        expect(span?.metrics).not.toHaveProperty("completion_tokens");
        expect(span?.metrics).not.toHaveProperty("time_to_first_token");
      },
    );

    test(
      "captures each foreground interaction exactly once",
      testConfig,
      () => {
        const operations = events.filter(
          (event) =>
            (event.span.name?.startsWith("google-interaction-") &&
              event.span.name !== "google-interaction-background-operation") ||
            event.span.name === "google-video-generate-operation",
        );
        for (const operation of operations) {
          const name =
            operation.span.name === "google-video-generate-operation"
              ? "generate_video"
              : "create_interaction";
          const spans = findChildSpans(events, name, operation.span.id);
          expect(spans).toHaveLength(1);
          expect(spans[0]?.span.type).toBe("llm");
          expect(spans[0]?.row.context).toMatchObject({
            span_origin: {
              instrumentation: { name: "google-genai" },
            },
          });
        }
      },
    );

    test("captures trace for client.interactions.create()", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const operation = findLatestSpan(events, "google-interaction-operation");
      if (!operation) {
        return;
      }

      const span = findGoogleSpan(events, operation.span.id, [
        "create_interaction",
        "google-genai.interactionsCreate",
      ]);

      expect(span).toBeDefined();
      expect(operation.span.parentIds).toEqual([root?.span.id ?? ""]);
      expect(span?.row.metadata).toMatchObject({
        model: GOOGLE_INTERACTIONS_MODEL,
      });
      expect(span?.input).toMatchObject({
        generation_config: expect.objectContaining({
          max_output_tokens: 256,
          thinking_level: "low",
          temperature: 0,
        }),
        input: {
          text: "Reply with exactly ROME.",
          type: "text",
        },
        model: GOOGLE_INTERACTIONS_MODEL,
      });
      expect(span?.output).toMatchObject({
        output_text: expect.any(String),
        status: "completed",
      });
      expect(span?.metrics).toMatchObject({
        completion_reasoning_tokens: expect.any(Number),
        completion_tokens: expect.any(Number),
        prompt_tokens: expect.any(Number),
        tokens: expect.any(Number),
      });
      const metrics = span?.metrics as Record<string, number>;
      expect(metrics.tokens).toBe(
        metrics.prompt_tokens + metrics.completion_tokens,
      );
    });

    test(
      "captures direct video generation as a file attachment",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(
          events,
          "google-video-generate-operation",
        );
        if (!operation) {
          return;
        }

        const span = findGoogleSpan(events, operation.span.id, [
          "generate_video",
        ]);
        const output = span?.output as
          | {
              content?: Array<{
                file?: {
                  file_data?: {
                    content_type?: string;
                    type?: string;
                  };
                  filename?: string;
                };
                type?: string;
              }>;
            }
          | undefined;

        expect(span).toBeDefined();
        expect(operation.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span?.row.metadata).toMatchObject({
          model: GOOGLE_VIDEO_MODEL,
          provider: "google",
        });
        expect(span?.input).toEqual({
          operation: "generate",
          parameters: { aspect_ratio: "16:9", size: "360p" },
          prompt:
            "A solid blue circle rotates once on a plain white background.",
        });
        expect(output?.content).toHaveLength(1);
        expect(output?.content?.[0]).toMatchObject({
          file: {
            file_data: {
              content_type: "video/mp4",
              type: "braintrust_attachment",
            },
            filename: "generated-video-1.mp4",
          },
          type: "file",
        });
      },
    );

    test(
      "captures trace for streaming client.interactions.create()",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(
          events,
          "google-interaction-stream-operation",
        );
        if (!operation) {
          return;
        }

        const span = findGoogleSpan(events, operation.span.id, [
          "create_interaction",
          "google-genai.interactionsCreate",
        ]);

        expect(span).toBeDefined();
        expect(operation.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span?.row.metadata).toMatchObject({
          model: GOOGLE_INTERACTIONS_MODEL,
        });
        expect(span?.input).toMatchObject({
          generation_config: expect.objectContaining({
            max_output_tokens: 256,
            thinking_level: "low",
            temperature: 0,
          }),
          input: {
            text: "Count from 1 to 3 and include the words one two three.",
            type: "text",
          },
          model: GOOGLE_INTERACTIONS_MODEL,
          stream: true,
        });
        expect(span?.output).toMatchObject({
          output_text: expect.any(String),
          status: "completed",
        });
        expect(span?.metrics).toMatchObject({
          completion_reasoning_tokens: expect.any(Number),
          completion_tokens: expect.any(Number),
          prompt_tokens: expect.any(Number),
          time_to_first_token: expect.any(Number),
          tokens: expect.any(Number),
        });
        const metrics = span?.metrics as Record<string, number>;
        expect(metrics.tokens).toBe(
          metrics.prompt_tokens + metrics.completion_tokens,
        );
      },
    );

    test(
      "captures stateful client.interactions.create() conversation",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const firstOperation = findLatestSpan(
          events,
          "google-interaction-stateful-first-operation",
        );
        const secondOperation = findLatestSpan(
          events,
          "google-interaction-stateful-second-operation",
        );
        if (!firstOperation || !secondOperation) {
          return;
        }

        const firstSpan = findGoogleSpan(events, firstOperation.span.id, [
          "create_interaction",
          "google-genai.interactionsCreate",
        ]);
        const secondSpan = findGoogleSpan(events, secondOperation.span.id, [
          "create_interaction",
          "google-genai.interactionsCreate",
        ]);
        const firstOutput = firstSpan?.output as
          | { id?: string; status?: string }
          | undefined;

        expect(firstSpan).toBeDefined();
        expect(secondSpan).toBeDefined();
        expect(firstOperation.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(secondOperation.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(firstOutput?.id).toEqual(expect.any(String));
        expect(firstSpan?.output).toMatchObject({
          status: "completed",
        });
        expect(secondSpan?.input).toMatchObject({
          generation_config: expect.objectContaining({
            max_output_tokens: 256,
            thinking_level: "low",
            temperature: 0,
          }),
          input: {
            text: "What is my name? Reply with exactly AMIR.",
            type: "text",
          },
          model: GOOGLE_INTERACTIONS_MODEL,
          previous_interaction_id: firstOutput?.id,
        });
        expect(secondSpan?.output).toMatchObject({
          output_text: expect.any(String),
          status: "completed",
        });
      },
    );

    test(
      "does not trace background client.interactions.create() tasks",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(
          events,
          "google-interaction-background-operation",
        );
        if (!operation) {
          return;
        }

        const span = findGoogleSpan(events, operation.span.id, [
          "create_interaction",
          "google-genai.interactionsCreate",
        ]);

        expect(operation.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span).toBeUndefined();
      },
    );

    // TODO(lforst): Gotta figure out why google rejects a normal ai studio api key for this call
    // test("captures trace for chat.sendMessage()", testConfig, () => {
    //   const root = findLatestSpan(events, ROOT_NAME);
    //   const operation = findLatestSpan(events, "google-chat-operation");
    //   const span = findGoogleSpan(events, operation?.span.id, [
    //     "generate_content",
    //     "google-genai.generateContent",
    //   ]);

    //   expect(operation).toBeDefined();
    //   expect(span).toBeDefined();
    //   expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
    //   expect(span?.row.metadata).toMatchObject({
    //     model: GOOGLE_MODEL,
    //   });
    //   expect(span?.metrics).toMatchObject({
    //     duration: expect.any(Number),
    //     end: expect.any(Number),
    //     start: expect.any(Number),
    //   });
    // });

    // TODO(lforst): Gotta figure out why google rejects a normal ai studio api key for this call
    // test("captures trace for chat.sendMessageStream()", testConfig, () => {
    //   const root = findLatestSpan(events, ROOT_NAME);
    //   const operation = findLatestSpan(events, "google-chat-stream-operation");
    //   const span = findGoogleSpan(events, operation?.span.id, [
    //     "generate_content_stream",
    //     "google-genai.generateContentStream",
    //   ]);

    //   expect(operation).toBeDefined();
    //   expect(span).toBeDefined();
    //   expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
    //   expect(span?.row.metadata).toMatchObject({
    //     model: GOOGLE_MODEL,
    //   });
    //   expect(span?.metrics).toMatchObject({
    //     time_to_first_token: expect.any(Number),
    //     prompt_tokens: expect.any(Number),
    //     completion_tokens: expect.any(Number),
    //   });
    // });

    test("captures trace for sending an attachment", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const operation = findLatestSpan(events, "google-attachment-operation");
      const span = findGoogleSpan(events, operation?.span.id, [
        "generate_content",
        "google-genai.generateContent",
      ]);

      expect(operation).toBeDefined();
      expect(span).toBeDefined();
      expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
      expect(span?.row.metadata).toMatchObject({
        model: GOOGLE_MODEL,
      });
      expect(JSON.stringify(span?.input)).toContain("file.png");
    });

    test(
      "captures trace for client.models.generateContentStream()",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(events, "google-stream-operation");
        const span = findGoogleSpan(events, operation?.span.id, [
          "generate_content_stream",
          "google-genai.generateContentStream",
        ]);

        expect(operation).toBeDefined();
        expect(span).toBeDefined();
        expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span?.row.metadata).toMatchObject({
          model: GOOGLE_MODEL,
          provider: "google",
        });
        expect(span?.metrics).toMatchObject({
          duration: expect.any(Number),
          end: expect.any(Number),
          start: expect.any(Number),
        });
      },
    );

    test.each([
      {
        operationName: "google-generate-operation",
        reasoning: true,
        spanNames: ["generate_content", "google-genai.generateContent"],
        toolUse: false,
      },
      {
        operationName: "google-grounded-generate-operation",
        reasoning: true,
        spanNames: ["generate_content", "google-genai.generateContent"],
        toolUse: true,
      },
      {
        operationName: "google-grounded-stream-operation",
        reasoning: true,
        spanNames: [
          "generate_content_stream",
          "google-genai.generateContentStream",
        ],
        toolUse: true,
      },
    ])(
      "normalizes reasoning and tool-use usage for $operationName",
      testConfig,
      ({ operationName, reasoning, spanNames, toolUse }) => {
        const operation = findLatestSpan(events, operationName);
        const span = findGoogleSpan(events, operation?.span.id, spanNames);

        expectNormalizedGenerateContentUsage(span, {
          reasoning,
          toolUse,
        });
      },
    );

    test(
      "captures trace for the early-return streaming path",
      testConfig,
      () => {
        const root = findLatestSpan(events, ROOT_NAME);
        const operation = findLatestSpan(
          events,
          "google-stream-return-operation",
        );
        const span = findGoogleSpan(events, operation?.span.id, [
          "generate_content_stream",
          "google-genai.generateContentStream",
        ]);

        expect(operation).toBeDefined();
        expect(span).toBeDefined();
        expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
        expect(span?.row.metadata).toMatchObject({
          model: GOOGLE_MODEL,
        });
        expect(span?.metrics).toMatchObject({
          time_to_first_token: expect.any(Number),
          prompt_tokens: expect.any(Number),
        });
      },
    );

    test("captures grounding metadata for generateContent", testConfig, () => {
      const operation = findLatestSpan(
        events,
        "google-grounded-generate-operation",
      );
      const span = findGoogleSpan(events, operation?.span.id, [
        "generate_content",
        "google-genai.generateContent",
      ]);
      const metadata = span?.row.metadata as
        | Record<string, unknown>
        | undefined;
      const output = span?.output as Record<string, unknown> | undefined;
      const metadataGrounding = metadata?.groundingMetadata as
        | Record<string, unknown>
        | undefined;
      const outputGrounding = extractGroundingMetadataFromOutput(output);

      expect(operation).toBeDefined();
      expect(span).toBeDefined();
      expect(metadataGrounding).toBeDefined();
      expect(outputGrounding).toBeDefined();
    });

    test(
      "captures grounding metadata for generateContentStream",
      testConfig,
      () => {
        const operation = findLatestSpan(
          events,
          "google-grounded-stream-operation",
        );
        const span = findGoogleSpan(events, operation?.span.id, [
          "generate_content_stream",
          "google-genai.generateContentStream",
        ]);
        const metadata = span?.row.metadata as
          | Record<string, unknown>
          | undefined;
        const output = span?.output as Record<string, unknown> | undefined;
        const metadataGrounding = metadata?.groundingMetadata as
          | Record<string, unknown>
          | undefined;
        const outputGrounding = extractGroundingMetadataFromOutput(output);

        expect(operation).toBeDefined();
        expect(span).toBeDefined();
        expect(metadataGrounding).toBeDefined();
        expect(outputGrounding).toBeDefined();
      },
    );

    test("captures trace for tool calling", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const operation = findLatestSpan(events, "google-tool-operation");
      const span = findGoogleSpan(events, operation?.span.id, [
        "generate_content",
        "google-genai.generateContent",
      ]);
      const output = span?.output as
        | {
            candidates?: Array<{
              content?: {
                parts?: Array<{
                  functionCall?: { name?: string };
                }>;
              };
            }>;
            functionCalls?: Array<{ name?: string }>;
          }
        | undefined;

      expect(operation).toBeDefined();
      expect(span).toBeDefined();
      expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
      expect(span?.row.metadata).toMatchObject({
        model: GOOGLE_MODEL,
      });
      expect(outputHasFunctionCall(output, "get_weather")).toBe(true);
    });

    test("captures trace for multi-tool calling", testConfig, () => {
      const root = findLatestSpan(events, ROOT_NAME);
      const operation = findLatestSpan(events, "google-multi-tool-operation");
      const span = findGoogleSpan(events, operation?.span.id, [
        "generate_content",
        "google-genai.generateContent",
      ]);
      const output = span?.output as
        | {
            candidates?: Array<{
              content?: {
                parts?: Array<{
                  functionCall?: { name?: string };
                }>;
              };
            }>;
            functionCalls?: Array<{ name?: string }>;
          }
        | undefined;

      expect(operation).toBeDefined();
      expect(span).toBeDefined();
      expect(operation?.span.parentIds).toEqual([root?.span.id ?? ""]);
      expect(span?.row.metadata).toMatchObject({
        model: GOOGLE_MODEL,
      });
      expect(JSON.stringify(span?.row.metadata)).toContain("get_weather");
      expect(JSON.stringify(span?.row.metadata)).toContain("get_time");
    });

    test("matches the span tree snapshot", testConfig, async ({ expect }) => {
      await matchSpanTreeSnapshot(
        events.map((event) => ({
          event,
          fields: { ...spanTreeFields(event), context: event.row.context },
        })),
        spanSnapshotPath,
        { snapshotExpect: expect },
      );
    });
  });
}
